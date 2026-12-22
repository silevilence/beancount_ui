import os
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, Query, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.openapi.docs import (
    get_redoc_html,
    get_swagger_ui_html,
    get_swagger_ui_oauth2_redirect_html,
)
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from filelock import Timeout
from pydantic import BaseModel, Field, StrictBool
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .access import Access
from .advanced_query import QueryInput, advanced_query
from .ai_query import ModelInput, ModelService, Question
from .analysis.api import analysis_router
from .config import Settings
from .finance import FinanceInput, compose_finance
from .fulfillment import Fulfillment
from .fulfillment_models import ClaimInput, ReceiptBatchInput, ReceiptInput
from .git_network import ProxyInput
from .github_auth import GithubAuthInput
from .grocy import Grocy, GrocyInput
from .grocy_master import EntityChange, MasterData
from .income import income_days
from .layout_config import LayoutInput, activate_layout, configuration, preview_layout
from .ledger import Ledger, LedgerError
from .manual_stock import ManualStock, StockAction
from .mcp_service import MCPService
from .models import BatchMutation, CommitInput, Mutation
from .order_corrections import CorrectionInput, OrderCorrections
from .orders import orders
from .query import daily_view, search_transactions
from .receipt_batch import ReceiptBatch
from .receipt_flow import ReceiptFlow
from .scheduler import ScheduleInput, Scheduler, configure
from .statistics import Granularity, StatisticsFilter, statistics, statistics_details
from .stock_operations import StockOperations, StockReconciler
from .sync import BackupInput, ConnectInput, Sync
from .templates import recommendations
from .writer import Writer


class CancelStockPreviewInput(CommitInput):
    confirmed_preview_only: StrictBool = False


class RetryStockInput(BaseModel):
    reason: str = Field(min_length=10, max_length=2000)
    original_stopped: bool
    no_effect: bool


class ResolveStockInput(BaseModel):
    reason: str = Field(min_length=10, max_length=2000)
    original_stopped: bool
    applied: bool


def create_app(settings: Settings | None = None, access: Access | None = None):
    access = access or Access.from_env()

    @asynccontextmanager
    async def lifespan(app):
        if settings or os.environ.get("BEANCOUNT_LEDGER_DIR"):
            app.state.scheduler = Scheduler(get_sync())
            app.state.scheduler.start()
            app.state.stock_reconciler = StockReconciler(get_writer())
            app.state.stock_reconciler.start()
        try:
            async with mcp.server.session_manager.run():
                yield
        finally:
            if app.state.scheduler:
                app.state.scheduler.stop()
            if app.state.stock_reconciler:
                app.state.stock_reconciler.stop()

    app = FastAPI(
        title="日用账本", version="0.10.0", lifespan=lifespan, docs_url=None, redoc_url=None
    )
    app.state.scheduler = None
    app.state.stock_reconciler = None
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=access.hosts)
    app.middleware("http")(access.protect)

    @app.get("/docs", include_in_schema=False)
    def swagger_ui(request: Request):
        root = request.scope.get("root_path", "").rstrip("/")
        return get_swagger_ui_html(
            openapi_url=f"{root}{app.openapi_url}",
            title=f"{app.title} - Swagger UI",
            oauth2_redirect_url=f"{root}/docs/oauth2-redirect",
            swagger_favicon_url=f"{root}/favicon.ico",
        )

    @app.get("/docs/oauth2-redirect", include_in_schema=False)
    def swagger_redirect():
        return get_swagger_ui_oauth2_redirect_html()

    @app.get("/redoc", include_in_schema=False)
    def redoc_ui(request: Request):
        root = request.scope.get("root_path", "").rstrip("/")
        return get_redoc_html(
            openapi_url=f"{root}{app.openapi_url}",
            title=f"{app.title} - ReDoc",
            redoc_favicon_url=f"{root}/favicon.ico",
        )

    @app.get("/api/access")
    def access_status(request: Request):
        return {
            "required": access.mode == "private",
            "authenticated": access.mode == "local" or access.authenticated(request),
        }

    app.state.ledger = Ledger(settings) if settings else None
    app.state.writer = None

    def get_ledger():
        if app.state.ledger is None:
            app.state.ledger = Ledger(Settings.from_env())
        return app.state.ledger

    def get_writer():
        if app.state.writer is None:
            app.state.writer = Writer(get_ledger())
        return app.state.writer

    def get_sync():
        return Sync(get_writer())

    mcp = MCPService(get_ledger)
    app.include_router(analysis_router(get_ledger))
    app.add_route("/mcp", mcp, methods=["POST", "GET", "DELETE"], include_in_schema=False)
    app.get("/api/mcp/config")(mcp.status)
    app.post("/api/mcp/config")(mcp.save)

    @app.get("/api/ai/config")
    def ai_config():
        return ModelService(get_ledger()).status()

    @app.post("/api/ai/config")
    def save_model(request: ModelInput):
        return ModelService(get_ledger()).save(request)

    @app.post("/api/ai/check")
    def check_model(request: ModelInput):
        return ModelService(get_ledger()).check(request)

    @app.post("/api/ai/check-tools")
    def check_tools(request: ModelInput):
        return ModelService(get_ledger()).check_tools(request)

    @app.post("/api/ai/generate")
    def generate(request: Question):
        return ModelService(get_ledger()).generate(request.question, request.version)

    def get_grocy():
        return Grocy(get_writer().state)

    @app.get("/api/grocy/config")
    def grocy_config():
        return get_grocy().status()

    @app.post("/api/grocy/config")
    def grocy_configure(request: GrocyInput):
        return get_grocy().save(request)

    @app.get("/api/grocy/bindings")
    def grocy_bindings():
        return Fulfillment(get_writer()).bindings()

    @app.post("/api/grocy/check")
    def grocy_check():
        return get_grocy().check()

    @app.get("/api/grocy/inventory")
    def grocy_inventory():
        result = get_grocy().inventory()
        result["purchase_quantities"] = Fulfillment(get_writer()).purchase_quantities(
            result["instance_id"]
        )
        return result

    @app.get("/api/grocy/products/{product_id}")
    def grocy_product(product_id: int):
        return get_grocy().product(product_id)

    @app.get("/api/grocy/stock-log")
    def grocy_stock_log(
        before: int | None = Query(default=None, ge=1),
        product_id: int | None = Query(default=None, ge=1),
    ):
        return get_grocy().stock_log(before, product_id)

    @app.post("/api/grocy/master")
    def grocy_master(request: EntityChange):
        return MasterData(get_writer()).change(request)

    @app.post("/api/grocy/manual/preview")
    def manual_stock_preview(request: StockAction):
        return ManualStock(get_writer()).preview(request)

    @app.post("/api/grocy/manual/cancel")
    def manual_stock_cancel(request: CancelStockPreviewInput):
        return ManualStock(get_writer()).cancel(
            str(request.request_id), confirmed_preview_only=request.confirmed_preview_only
        )

    @app.post("/api/grocy/manual/commit")
    def manual_stock_commit(request: CommitInput):
        return ManualStock(get_writer()).commit(str(request.request_id))

    @app.get("/api/fulfillment/orders")
    def fulfillment_orders(order_id: str | None = None):
        return Fulfillment(get_writer()).list(order_id)

    @app.get("/api/fulfillment/corrections/inspect")
    def inspect_correction(order_id: str, receipt_id: str):
        return OrderCorrections(get_writer()).inspect(order_id, receipt_id)

    @app.post("/api/fulfillment/corrections")
    def correct_order(request: CorrectionInput):
        return OrderCorrections(get_writer()).apply(request)

    @app.post("/api/fulfillment/claim/preview")
    def fulfillment_claim(request: ClaimInput):
        return get_writer().preview(
            Mutation(
                request_id=request.request_id,
                revision=request.revision,
                operation="edit",
                transaction_id=request.source_id,
                raw="",
                claim_order=request.mode,
                claim_items=request.items,
            )
        )

    @app.get("/api/fulfillment/receipt/options")
    def receipt_options():
        return Grocy(get_writer().state).receipt_options()

    @app.post("/api/fulfillment/receipt/batch/preview")
    def receipt_batch_preview(request: ReceiptBatchInput):
        return ReceiptBatch(get_writer()).preview(request)

    @app.post("/api/fulfillment/receipt/batch/commit")
    def receipt_batch_commit(request: CommitInput):
        return ReceiptBatch(get_writer()).commit(str(request.request_id))

    @app.post("/api/fulfillment/receipt/batch/cancel")
    def receipt_batch_cancel(request: CommitInput):
        return ReceiptBatch(get_writer()).cancel(str(request.request_id))

    @app.post("/api/fulfillment/receipt/preview")
    def receipt_preview(request: ReceiptInput):
        return ReceiptFlow(get_writer()).preview(request)

    @app.post("/api/fulfillment/receipt/close-settlement")
    def close_receipt_settlement(request: CommitInput):
        return ReceiptFlow(get_writer()).close_settlement(str(request.request_id))

    @app.post("/api/preview/cancel")
    def cancel_preview(request: CommitInput):
        return get_writer().cancel_preview(str(request.request_id))

    @app.post("/api/fulfillment/receipt/commit")
    def receipt_commit(request: CommitInput):
        return ReceiptFlow(get_writer()).commit(str(request.request_id))

    @app.get("/api/grocy/operations")
    def stock_operations():
        return StockOperations(get_writer()).list()

    @app.post("/api/grocy/operations/{identity}/check")
    def check_stock_operation(identity: str):
        return StockOperations(get_writer()).reconcile(identity)

    @app.post("/api/grocy/operations/{identity}/retry")
    def retry_stock_operation(identity: str, request: RetryStockInput):
        return StockOperations(get_writer()).manual_retry(
            identity, request.reason, request.original_stopped, request.no_effect
        )

    @app.post("/api/grocy/operations/{identity}/resolve")
    def resolve_stock_operation(identity: str, request: ResolveStockInput):
        return StockOperations(get_writer()).resolve(
            identity, request.reason, request.applied, request.original_stopped
        )

    @app.get("/api/layout")
    def layout_config():
        return configuration(get_writer())

    @app.post("/api/layout/preview")
    def layout_preview(request: LayoutInput):
        return preview_layout(get_writer(), request)

    @app.post("/api/layout/activate")
    def layout_activate(request: LayoutInput):
        return activate_layout(get_writer(), request)

    @app.get("/api/sync")
    def sync_status():
        result = get_sync().status()
        if app.state.scheduler:
            result["schedule_reason"] = app.state.scheduler.reason
        return result

    @app.post("/api/sync/schedule")
    def sync_schedule(request: ScheduleInput):
        return configure(get_sync(), request)

    @app.get("/api/sync/history")
    def sync_history():
        return get_sync().history()

    @app.post("/api/sync/proxy")
    def sync_proxy(request: ProxyInput):
        return get_sync().configure_proxy(request)

    @app.post("/api/sync/github-auth")
    def github_auth(request: GithubAuthInput):
        return get_sync().configure_github_auth(request)

    @app.delete("/api/sync/github-auth")
    def delete_github_auth():
        return get_sync().remove_github_auth()

    @app.post("/api/sync/check-connection")
    def check_connection():
        return get_sync().check_connection()

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        if request.url.path.startswith("/api/ai/analysis/"):
            return JSONResponse(status_code=422, content={"detail": "请检查问题、日期和数据授权"})
        if request.url.path.startswith(("/api/mcp/", "/api/ai/")):
            return JSONResponse(
                status_code=422,
                content={"detail": "请检查服务地址、名称和参数，不要在地址中填写凭据"},
            )
        if request.url.path.startswith("/api/layout/"):
            return JSONResponse(
                status_code=422,
                content={
                    "detail": "；".join(
                        error["msg"].removeprefix("Value error, ") for error in exc.errors()
                    )
                },
            )
        if request.url.path in ("/api/sync/github-auth", "/api/grocy/config"):
            # Pydantic's usual validation response includes the rejected input.
            message = (
                "请填写 GitHub 用户名和 Token"
                if "github-auth" in request.url.path
                else "Grocy 配置格式无效，请检查地址、Key 和默认值"
            )
            return JSONResponse(status_code=422, content={"detail": message})
        return await request_validation_exception_handler(request, exc)

    @app.post("/api/sync/preview")
    def sync_preview(request: ConnectInput):
        return get_sync().preview(request.include)

    @app.post("/api/sync/clone")
    def sync_clone():
        return get_sync().clone()

    @app.post("/api/sync/connect")
    def sync_connect(request: ConnectInput):
        return get_sync().connect(request)

    @app.post("/api/sync/backup-preview")
    def backup_preview():
        return get_sync().backup_preview()

    @app.post("/api/sync/backup")
    def backup(request: BackupInput):
        return get_sync().backup(request)

    @app.exception_handler(OSError)
    @app.exception_handler(Timeout)
    def io_error(request: Request, exc: Exception):
        if request.url.path.startswith("/api/sync"):
            return JSONResponse(
                status_code=503,
                content={"detail": "备份暂不可用；本地已保存的记录保留，请稍后重新同步。"},
            )
        if request.method == "GET":
            return JSONResponse(
                status_code=503,
                content={"detail": "账本正在写入、备份或暂不可用；已保存记录保留，请稍后刷新。"},
            )
        return JSONResponse(
            status_code=503,
            content={
                "detail": "文件暂不可用或正被占用；保存结果未确认，请保留原请求重试，不要重复新增。"
            },
        )

    @app.exception_handler(ValueError)
    def value_error(request: Request, exc: ValueError):
        return JSONResponse(status_code=422, content={"detail": str(exc)})

    @app.exception_handler(LedgerError)
    def ledger_error(request: Request, exc: LedgerError):
        return JSONResponse(status_code=409, content={"detail": str(exc)})

    @app.get("/api/ledger")
    def status():
        with get_writer().guard():
            result = get_ledger().status()
            result["git"]["sync"] = get_sync().status().get("sync", "已保存 · 尚未接入")
            return result

    @app.get("/api/journal")
    def journal(day: date | None = None, payee: str = "", narration: str = "", account: str = ""):
        with get_writer().guard():
            result = daily_view(get_ledger(), day, payee, narration, account)
            result["transactions"] = Fulfillment(get_writer()).journal_rows(result["transactions"])
            result["sync"] = get_sync().status().get("sync", "已保存 · 尚未接入")
            return result

    @app.get("/api/transactions/search")
    def history_search(
        q: Annotated[str, Query(max_length=200)] = "",
        page: Annotated[int, Query(ge=1)] = 1,
    ):
        with get_writer().guard():
            return search_transactions(get_ledger().refresh(), q, page)

    @app.get("/api/statistics")
    def report(
        start: date, end: date, filters: Annotated[StatisticsFilter, Depends()],
        grain: Granularity = "day", currency: str = "",
    ):
        with get_writer().guard():
            return statistics(get_ledger(), start, end, grain, currency, filters)

    @app.post("/api/query")
    def query(request: QueryInput):
        return advanced_query(get_ledger(), request)

    @app.get("/api/statistics/details")
    def report_details(
        start: date, end: date, currency: str, revision: str,
        filters: Annotated[StatisticsFilter, Depends()], account: str = "",
    ):
        with get_writer().guard():
            return statistics_details(
                get_ledger(), start, end, currency, revision, account, filters,
            )

    @app.post("/api/finance/compose")
    def finance(request: FinanceInput):
        with get_writer().guard():
            return compose_finance(get_ledger().refresh(), request)

    @app.get("/api/income/days")
    def yields(start: date, end: date):
        with get_writer().guard():
            return income_days(get_ledger().refresh(), start, end)

    @app.get("/api/orders")
    def order_list():
        with get_writer().guard():
            snapshot = get_ledger().refresh()
            if snapshot.errors:
                raise LedgerError("账本有错误，不能关联订单")
            return orders(snapshot)

    @app.get("/api/templates")
    def templates(day: date):
        with get_writer().guard():
            return recommendations(get_ledger().refresh(), day)

    @app.post("/api/preview")
    def preview(mutation: Mutation):
        return get_writer().preview(mutation)

    @app.post("/api/batch/preview")
    def batch_preview(mutation: BatchMutation):
        return get_writer().preview(mutation)

    @app.post("/api/commit")
    def commit(request: CommitInput):
        return get_writer().commit(str(request.request_id))

    @app.get("/api/health")
    def health():
        return {"status": "ok"}

    source_frontend = Path(__file__).resolve().parents[2] / "frontend"
    default_frontend = source_frontend / "dist"
    if not default_frontend.is_dir():
        # Vite serves the page in development; API docs still need the shared icon.
        default_frontend = source_frontend / "public"
    frontend = Path(os.environ.get("BEANCOUNT_FRONTEND_DIR", str(default_frontend)))
    if frontend.is_dir():
        current_settings = settings or (
            Settings.from_env() if os.environ.get("BEANCOUNT_LEDGER_DIR") else None
        )
        if current_settings:
            public = frontend.resolve()
            for private in (
                current_settings.ledger_dir.resolve(),
                current_settings.state_dir.resolve(),
            ):
                if public.is_relative_to(private) or private.is_relative_to(public):
                    raise ValueError("静态资源目录不得与账本或状态目录重叠")
        app.mount("/", StaticFiles(directory=frontend, html=True), name="frontend")

    return app
