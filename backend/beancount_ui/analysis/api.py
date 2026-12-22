"""Web-only analysis tickets. MCP authorization never grants access to these routes."""

from threading import Lock, Timer
from uuid import UUID

from fastapi import APIRouter
from pydantic import Field

from ..advanced_query import query_snapshot
from ..ai_query import ModelService
from ..ledger import LedgerError
from ..record_template import current_day
from ..statistics import account_kind
from .history import History
from .queries import Book
from .session import Analyze, Session
from .tools import Empty

IDLE_SECONDS = 1800


class Ticket(Empty):
    ticket: str = Field(min_length=1, max_length=128)


class Step(Ticket):
    sequence: int = Field(ge=0, strict=True)


class Save(Ticket):
    title: str = Field(min_length=1, max_length=80)


class Sessions:
    def __init__(self):
        self.items: dict[str, tuple[Session, Timer]] = {}
        self.lock = Lock()

    def keep(self, session: Session):
        key = session.ticket
        with self.lock:
            if len(self.items) >= 16:
                raise LedgerError("打开的分析较多，请关闭旧分析后重试")
            self.arm(key, session)

    def arm(self, key, session):
        timer = Timer(IDLE_SECONDS, self.drop, args=(key,))
        timer.daemon = True
        self.items[key] = (session, timer)
        timer.start()

    def get(self, key):
        with self.lock:
            if key not in self.items:
                raise LedgerError("分析已结束或过期，请重新开始")
            session, timer = self.items[key]
            timer.cancel()
            self.arm(key, session)
            return session

    def drop(self, key):
        with self.lock:
            item = self.items.pop(key, None)
        if item:
            session, timer = item
            timer.cancel()
            session.cancelled.set()
            # An in-flight request discards its own references in advance()'s finally.
            if session.lock.acquire(blocking=False):
                try:
                    session.tools.view.clear()
                finally:
                    session.lock.release()


def analysis_router(get_ledger):
    router = APIRouter(prefix="/api/ai/analysis")
    sessions = Sessions()

    @router.get("/options")
    def options():
        ledger = get_ledger()
        snapshot, status = query_snapshot(ledger)
        currencies = set(snapshot.operating_currencies)
        currencies.update(
            p.units.currency
            for e in snapshot.entries
            for p in getattr(e, "postings", [])
            if account_kind(p.account)
        )
        return {
            "model": ModelService(ledger).status(),
            "currencies": sorted(currencies),
            "currency": next(iter(snapshot.operating_currencies or sorted(currencies)), ""),
            "today": str(current_day()),
            "stale": status["stale"],
            "revision": snapshot.revision,
        }

    @router.post("/preview")
    def preview(request: Analyze):
        ledger = get_ledger()
        if request.parent:
            session = sessions.get(request.parent).followup(request)
        else:
            session = Session(request, Book(ledger, request.scope))
        result = session.preview(ModelService(ledger))
        sessions.keep(session)
        return result

    @router.post("/step")
    def step(request: Step):
        session = sessions.get(request.ticket)
        return session.advance(ModelService(get_ledger()), request.sequence)

    @router.post("/cancel")
    def cancel(request: Ticket):
        sessions.drop(request.ticket)
        return {"ok": True}

    @router.post("/save")
    def save(request: Save):
        session = sessions.get(request.ticket)
        if not session.lock.acquire(blocking=False):
            raise LedgerError("请等待当前分析完成")
        try:
            if (
                session.cancelled.is_set()
                or not session.report
                or session.phase not in {"ready", "clarification"}
            ):
                raise LedgerError("仅能保存已生成的报告")
            return History(get_ledger().settings).save(request.title, session.report)
        finally:
            session.lock.release()

    @router.get("/history")
    def history():
        return History(get_ledger().settings).list()

    @router.get("/history/{key}")
    def read_report(key: UUID):
        return History(get_ledger().settings).read(key.hex)

    @router.delete("/history/{key}")
    def delete_report(key: UUID):
        History(get_ledger().settings).delete(key.hex)
        return {"ok": True}

    return router
