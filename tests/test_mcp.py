import asyncio

import httpx
from beancount_ui.access import Access
from beancount_ui.app import create_app
from fastapi.testclient import TestClient
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

HEADERS = {"Accept": "application/json, text/event-stream"}


def test_agent_uses_streamable_http(ledger):
    app = create_app(ledger.settings)

    async def agent():
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://localhost:8000"
            ) as client,
        ):
            response = await client.post("/api/mcp/config", json={"enabled": True})
            client.headers["Authorization"] = "Bearer " + response.json()["token"]
            async with (
                streamable_http_client("http://localhost:8000/mcp", http_client=client) as (
                    read,
                    write,
                    _,
                ),
                ClientSession(read, write) as session,
            ):
                await session.initialize()
                assert len((await session.list_tools()).tools) == 5
                accounts = (await session.call_tool("list_accounts")).structuredContent
                assert "Expenses:Food" in accounts["accounts"]
                ref = (await session.call_tool("get_query_reference")).structuredContent
                query = ref["monthly_expenses"]
                result = await session.call_tool("query_bql", {"query": query})
                assert ["2026", "9", "CNY", "25.50"] in result.structuredContent["rows"]

    asyncio.run(agent())


def rpc(client, token, method, **params):
    return client.post(
        "/mcp",
        headers={**HEADERS, "Authorization": "Bearer " + token},
        json={"jsonrpc": "2.0", "method": method, "params": params, "id": 1},
    )


def test_mcp_access_tools_and_rotation(ledger):
    access = Access("private", "a" * 32, ("https://books.example",))
    admin = {"Authorization": "Bearer " + access.token}
    with TestClient(create_app(ledger.settings, access)) as client:
        assert rpc(client, access.token, "tools/list").status_code == 404
        url = "/api/mcp/config"
        config = client.post(url, headers=admin, json={"enabled": True}).json()
        token = config["token"]
        assert token not in client.get(url, headers=admin).text
        assert rpc(client, access.token, "tools/list").status_code == 401
        assert (
            client.post(
                url, headers={"Authorization": "Bearer " + token}, json={"enabled": False}
            ).status_code
            == 401
        )
        tools = rpc(client, token, "tools/list").json()["result"]["tools"]
        assert {t["name"] for t in tools} == {
            "list_accounts",
            "get_ledger_info",
            "get_query_reference",
            "get_statistics",
            "query_bql",
        }

        def call(name, **args):
            return rpc(client, token, "tools/call", name=name, arguments=args).json()["result"]

        assert "Expenses:Food" in call("list_accounts")["structuredContent"]["accounts"]
        assert "rules" in call("get_query_reference")["structuredContent"]
        assert call("get_ledger_info")["structuredContent"]["end"] == "2026-09-30"
        assert call("query_bql", query="CREATE TABLE x (a str)")["isError"]
        aug, sep = [
            call("get_statistics", start=f"2026-{m}-01", end=f"2026-{m}-30", currency="CNY")[
                "structuredContent"
            ]["totals"]["expenses"]
            for m in ["08", "09"]
        ]
        assert (aug, sep) == ("0", "25.50")
        assert call("query_bql", query="SELECT date LIMIT 1")["structuredContent"]["rows"]
        token2 = client.post(url, headers=admin, json={"enabled": True, "action": "rotate"}).json()[
            "token"
        ]
        assert rpc(client, token, "tools/list").status_code == 401
        client.post(url, headers=admin, json={"enabled": True, "action": "revoke"})
        assert rpc(client, token2, "tools/list").status_code == 401
        client.post(url, headers=admin, json={"enabled": False})
        edited = client.post(url, headers=admin, json={"server": "renamed"}).json()
        assert not edited["enabled"] and not edited["token"]
        assert not client.post(url, headers=admin, json={"action": "rotate"}).json()["enabled"]
        assert rpc(client, token2, "tools/list").status_code == 404
