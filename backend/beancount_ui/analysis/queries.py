"""A report reads one immutable projection of the user's selected income and expenses."""

import re
import secrets
from calendar import monthrange
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal, localcontext
from typing import Literal

from beancount.core import data
from beancount.core.amount import Amount
from beancount.parser.options import OPTIONS_DEFAULTS
from pydantic import BaseModel, ConfigDict, Field

from ..advanced_query import query_snapshot, run_isolated
from ..ledger import Ledger
from ..record_template import current_day
from ..statistics import account_kind, period_start, periods, totals
from .conditions import Filters, memo_text
from .scope import Scope

MAX_ROWS = 1000
TIME = ("month", "week", "day")
GROUPS = (
    *TIME,
    "account",
    "merchant",
    "narration",
    "transactions",
    "transaction_memo",
    "posting_memo",
)
Group = Literal[
    "month",
    "week",
    "day",
    "account",
    "merchant",
    "narration",
    "transactions",
    "transaction_memo",
    "posting_memo",
]


class StatsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    group: Group
    account: str = Field(default="", max_length=300)
    month: str = Field(default="", pattern=r"^(?:\d{4}-(?:0[1-9]|1[0-2]))?$")
    merchant: str = Field(default="", max_length=500)


class Query(StatsRequest):
    @property
    def matched(self):
        return bool(self.filters or self.merchant)

    filters: Filters | None = None
    references: frozenset[tuple[str, str, str]] = Field(default_factory=frozenset, exclude=True)
    blocked: frozenset[tuple[str, str]] = Field(default_factory=frozenset, exclude=True)


@dataclass(frozen=True)
class Entry:
    day: date
    account: str
    merchant: str
    narration: str
    number: Decimal
    # Internal snapshot identity shared by all the postings of a transaction.
    transaction: int = 0
    transaction_memo: str = ""
    posting_memo: str = ""

    def matches(self, spec: Query) -> bool:
        def matches(term):
            value = getattr(self, term.field)
            if (term.field, value) in spec.blocked:
                return term.op == "equals" and (term.field, term.word, value) in spec.references
            return term.matches(value)

        return all(any(matches(t) for t in clause) for clause in spec.filters or ())

    def detail(self):
        return {
            "label": self.day.isoformat(),
            "account": self.account,
            "merchant": self.merchant,
            "narration": self.narration,
            **(
                totals(-self.number)
                if account_kind(self.account) == "income"
                else totals(expenses=self.number)
            ),
        }


@dataclass
class Dataset:
    id: str
    revision: str
    currency: str
    spec: Query
    rows: list[dict]
    truncated: bool
    query: str = ""
    # Only references actually returned with the first page are selectable.
    receipts: dict[str, int] = field(default_factory=dict)


def period_label(day, grain):
    if grain == "month":
        return str(day)[:7]
    return str(period_start(day, grain))


def work_precision(entries: list[Entry]) -> int:
    """Fit aligned sums and cross-products without context rounding.

    Include every digit down to the smallest input unit, carry digits for
    summing all postings, and space for factors in variance/rate comparisons.
    Only final local display numbers may be rounded to cents.
    """
    left = right = 0
    for e in entries:
        left = max(left, e.number.adjusted() + 1)
        right = max(right, -e.number.as_tuple().exponent)
    width = left + right + len(str(len(entries)))
    return max(60, 2 * width + 16)


def aggregate(entries: list[Entry], spec: Query, start: date, end: date):
    if not entries:
        return []
    if spec.group == "transactions":
        return [entry.detail() for entry in entries[: MAX_ROWS + 1]]
    amounts = {}
    if spec.group in TIME:
        for _, first, _ in periods(start, end, spec.group):
            label = period_label(date.fromisoformat(first), spec.group)
            amounts[label] = [Decimal(0), Decimal(0)]
    for entry in entries:
        label = (
            period_label(entry.day, spec.group)
            if spec.group in TIME
            else getattr(entry, spec.group)
        )
        row = amounts.setdefault(label, [Decimal(0), Decimal(0)])
        if account_kind(entry.account) == "income":
            row[0] -= entry.number
        else:
            row[1] += entry.number
    return [
        {"label": label, **totals(*amounts[label])} for label in sorted(amounts)[: MAX_ROWS + 1]
    ]


class Book:
    def __init__(self, ledger: Ledger, scope: Scope):
        snapshot, status = query_snapshot(ledger)
        self.revision = snapshot.revision
        self.stale = status["stale"]
        self.scope = scope
        self.today = current_day()
        self.entries = [
            Entry(
                tx.date,
                p.account,
                tx.payee or "",
                tx.narration or "",
                p.units.number,
                index,
                memo_text(tx) if scope.memo != "off" else "",
                memo_text(p) if scope.memo != "off" else "",
            )
            for index, tx in enumerate(snapshot.entries)
            if isinstance(tx, data.Transaction) and scope.start <= tx.date <= scope.end
            for p in tx.postings
            if p.units.currency == scope.currency and account_kind(p.account)
        ]
        self.precision = work_precision(self.entries)
        self.accounts = sorted({e.account for e in self.entries})

    def require_complete(self, data: Dataset):
        if (
            data.truncated
            or data.revision != self.revision
            or data.currency != self.scope.currency
            or not self.scope.permits(data.spec.group)
        ):
            raise ValueError("需要当前报告的完整查询结果")

    def matching(self, spec: Query):
        if not self.scope.permits(spec.group) or (spec.merchant and not self.scope.deep):
            raise ValueError("请先授权相应的数据范围")
        if self.scope.conditions and (
            spec.filters != self.scope.conditions or spec.account or spec.month or spec.merchant
        ):
            raise ValueError("不允许改写已确认的条件")
        if spec.filters and any(
            t.field not in self.scope.text_fields() for c in spec.filters for t in c
        ):
            raise ValueError("文字条件超出授权范围")
        start, end = self.scope.start, self.scope.end
        if spec.month:
            if not str(start)[:7] <= spec.month <= str(end)[:7]:
                raise ValueError("月份超出报告范围")
            first = date.fromisoformat(spec.month + "-01")
            start = max(first, start)
            end = min(end, first.replace(day=monthrange(first.year, first.month)[1]))
        items = [
            e
            for e in self.entries
            if start <= e.day <= end
            and (
                not spec.account
                or e.account == spec.account
                or e.account.startswith(spec.account + ":")
            )
            and (not spec.merchant or e.merchant == spec.merchant)
            and (not spec.filters or e.matches(spec))
        ]
        return start, end, items

    def query(self, spec: Query):
        start, end, entries = self.matching(spec)
        with localcontext(prec=self.precision):
            rows = aggregate(entries, spec, start, end)
            if spec.group == "transactions" and self.scope.memo == "read":
                for row, entry in zip(rows, entries, strict=False):
                    row.update(
                        transaction_memo=entry.transaction_memo, posting_memo=entry.posting_memo
                    )
        return Dataset(
            secrets.token_hex(4),
            self.revision,
            self.scope.currency,
            spec,
            rows[:MAX_ROWS],
            len(rows) > MAX_ROWS,
        )

    def bql(self, query: str):
        """Allow only a fixed posting projection, on a stripped, prefiltered ledger."""
        if (
            not self.scope.allow_bql
            or len(query) > 20000
            or not re.fullmatch(
                r"\s*SELECT\s+date\s*,\s*account\s*,\s*payee\s*,\s*narration\s*,\s*"
                r"number\s*,\s*currency(?:\s+WHERE\s+.+)?\s*",
                query,
                re.I | re.S,
            )
        ):
            raise ValueError("不允许此查询，仅可使用规定的收支分录列")
        currency = self.scope.currency
        entries = [
            data.Transaction(
                {"filename": "", "lineno": i},
                e.day,
                "*",
                e.merchant,
                e.narration,
                frozenset(),
                frozenset(),
                [data.Posting(e.account, Amount(e.number, currency), None, None, None, None)],
            )
            for i, e in enumerate(self.entries)
        ]
        result = run_isolated(entries, OPTIONS_DEFAULTS, query, report=True)
        rows = [
            Entry(
                date.fromisoformat(day), account, merchant or "", note or "", Decimal(value)
            ).detail()
            for day, account, merchant, note, value, _ in result["rows"]
        ]
        return Dataset(
            secrets.token_hex(4),
            self.revision,
            currency,
            Query(group="transactions"),
            rows,
            result["truncated"],
            query,
        )
