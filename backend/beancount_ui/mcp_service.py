"""Authenticated, stateless MCP endpoint sharing the application's ledger."""

import hashlib
import hmac
import json
import secrets
from datetime import date
from typing import Any, Literal

from fastapi import Request
from fastapi.responses import JSONResponse
from filelock import FileLock
from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from pydantic import BaseModel, ConfigDict, Field, HttpUrl, field_validator
from starlette.concurrency import run_in_threadpool

from .advanced_query import QUERY_REFERENCE, QueryInput, advanced_query, query_context
from .ledger import LedgerError
from .statistics import Granularity, StatisticsFilter, statistics
from .writer import Writer, atomic_write


class MCPConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool | None = None
    server: str = Field(default="beancount", pattern=r"^[a-zA-Z0-9_-]{1,32}$")
    endpoint: HttpUrl | None = None
    action: Literal["save", "rotate", "revoke"] = "save"

    @field_validator("endpoint")
    @classmethod
    def check_url(cls, value):
        if value and (value.username or value.password or value.query or value.fragment):
            raise ValueError("服务地址中不能包含凭据、查询参数或锚点")
        return value


def digest_token(token):
    return hashlib.sha256(token.encode()).hexdigest()


class MCPService:
    def __init__(self, get_ledger):
        self.ledger = get_ledger
        # Host and Origin are checked by the parent FastAPI access middleware.
        self.server = FastMCP(
            "日用账本", stateless_http=True, json_response=True, host="0.0.0.0", log_level="WARNING"
        )
        self.register_tools()
        self.transport = self.server.streamable_http_app()

    @property
    def path(self):
        return self.ledger().settings.state_dir / "mcp.json"

    def read(self):
        if not self.path.exists():
            return {"enabled": False, "server": "beancount", "endpoint": None, "digest": ""}
        return json.loads(self.path.read_text(encoding="utf-8"))

    def status(self):
        config = self.read()
        config["authorized"] = bool(config.pop("digest"))
        return config

    def save(self, request: MCPConfig):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with FileLock(str(self.path) + ".lock", timeout=10):
            old = self.read()
            config = old | request.model_dump(
                mode="json", include={"server", "endpoint"}, exclude_unset=True
            )
            if request.action == "save" and request.enabled is not None:
                config["enabled"] = request.enabled
            token = None
            if not config["enabled"] or request.action == "revoke":
                config["digest"] = ""
                config["token_version"] = None
            elif request.action == "rotate" or not old["enabled"]:
                token = "bcm_" + secrets.token_urlsafe(32)
                config["digest"] = digest_token(token)
                config["token_version"] = secrets.token_hex(12)
            atomic_write(self.path, json.dumps(config).encode())
            return self.status() | {"token": token}

    async def __call__(self, scope, receive, send):
        config = await run_in_threadpool(self.read)
        auth = Request(scope).headers.get("authorization", "")
        if not config["enabled"]:
            response = JSONResponse({"detail": "MCP 未启用"}, status_code=404)
        elif not (
            auth.startswith("Bearer ")
            and hmac.compare_digest(config["digest"], digest_token(auth[7:]))
        ):
            response = JSONResponse(
                {"detail": "需要独立的 MCP 令牌"},
                status_code=401,
                headers={"WWW-Authenticate": "Bearer"},
            )
        else:
            return await self.transport(scope, receive, send)
        await response(scope, receive, send)

    def register_tools(self):
        tool = self.server.tool
        readonly = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)

        @tool(annotations=readonly)
        async def get_ledger_info() -> dict[str, Any]:
            """获取上海日期、交易日期范围、币种和快照版本。"""
            ctx = await run_in_threadpool(query_context, self.ledger())
            ctx.pop("accounts")
            ctx.pop("errors")
            return ctx

        @tool(annotations=readonly)
        async def list_accounts() -> dict[str, Any]:
            """列出实际账本科目，含无交易的已开立科目。"""
            ctx = await run_in_threadpool(query_context, self.ledger())
            ctx.pop("errors")
            return ctx

        @tool(annotations=readonly)
        def get_query_reference() -> dict[str, Any]:
            """获取 BQL 用法、收支口径和按月汇总示例。"""
            return QUERY_REFERENCE

        @tool(annotations=readonly)
        async def query_bql(query: str) -> dict[str, Any]:
            """执行一条只读 BQL，返回列名、行、截断和快照状态。金额为精确字符串。"""
            result = await run_in_threadpool(advanced_query, self.ledger(), QueryInput(query=query))
            result.pop("errors")
            return result

        @tool(annotations=readonly)
        async def get_statistics(
            start: date,
            end: date,
            currency: str = "",
            grain: Granularity = "month",
            filters: StatisticsFilter | None = None,
        ) -> dict[str, Any]:
            """按原币种统计收支。起止日期均包含；省略币种时采用展示币种。"""

            def report():
                ledger = self.ledger()
                with Writer(ledger).guard():
                    result = statistics(ledger, start, end, grain, currency, filters)
                if not result["available"]:
                    raise LedgerError("账本尚无有效快照")
                result.pop("errors")
                return result

            return await run_in_threadpool(report)
