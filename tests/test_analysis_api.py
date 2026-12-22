"""Drive analysis as a browser, with a fake at the external Chat Completions boundary."""

import json

import httpx
import pytest
from beancount_ui.app import create_app
from fastapi.testclient import TestClient

BASE = "/api/ai/analysis"
SCOPE = {"start": "2026-08-01", "end": "2026-09-30", "currency": "CNY"}
MODEL = {
    "provider": "DeepSeek",
    "base_url": "https://api.deepseek.com",
    "model": "deepseek-flash",
    "api_key": "isolated-test-only",
}


def reply(*calls, text=None):
    return httpx.Response(
        200,
        json={
            "choices": [
                {
                    "message": {
                        "content": text,
                        "tool_calls": [
                            {
                                "type": "function",
                                "id": f"call_{i}",
                                "function": {"name": name, "arguments": json.dumps(args)},
                            }
                            for i, (name, args) in enumerate(calls)
                        ],
                    }
                }
            ]
        },
    )


@pytest.fixture
def client(ledger):
    return TestClient(create_app(ledger.settings))


def setup_run(client, monkeypatch, handler, scope=SCOPE, question="收支情况"):
    calls = []

    def respond(request):
        body = json.loads(request.content)
        calls.append(body)
        return handler(body, len(calls))

    monkeypatch.setattr("beancount_ui.ai_query.transport", httpx.MockTransport(respond))
    version = client.post("/api/ai/config", json=MODEL).json()["version"]
    data = {"version": version, "scope": scope, "question": question}
    response = client.post(BASE + "/preview", json=data)
    assert response.status_code == 200, response.text
    assert calls == []
    return data, response.json(), calls


def step(client, state):
    return client.post(
        BASE + "/step", json={"ticket": state["ticket"], "sequence": state["sequence"]}
    )


def run(client, state):
    for _ in range(22):
        response = step(client, state)
        assert response.status_code == 200, response.text
        state = response.json()
        if state["phase"] != "running":
            return state
    pytest.fail("did not finish")


@pytest.mark.parametrize("category", ["Phone", "Food"])
def test_decisions_use_previous_results_and_preview_matches_wire(
    client, ledger, monkeypatch, category
):
    path = ledger.settings.ledger_dir / "txs/2026/08.bean"
    path.write_text(
        path.read_text(encoding="utf-8").replace("Expenses:Food", "Expenses:" + category),
        encoding="utf-8",
    )

    def model(body, n):
        if n == 1:
            assert "query_bql" not in [t["function"]["name"] for t in body["tools"]]
            return reply(("get_statistics", {"group": "account", "account": "Expenses"}))
        result = json.loads(body["messages"][-1]["content"])
        if n == 2:
            return reply(
                ("get_statistics", {"group": "month", "account": result["rows"][0]["label"]})
            )
        if n == 3:
            return reply(
                (
                    "calculate",
                    {"dataset": result["id"], "field": "expenses", "operation": "compare"},
                )
            )
        assert result["observation"] == "末期高于首期"
        return reply(("finish_report", {}))

    _, preview, calls = setup_run(
        client, monkeypatch, model, question="消费有无超过 123,456.78 元？"
    )
    state = run(client, preview)
    assert state["phase"] == "ready" and len(state["steps"]) == 4
    assert preview["request"] == calls[0]
    assert state["request"] == calls[-1]
    assert (
        "Expenses:" + category in calls[2]["messages"][-2]["tool_calls"][0]["function"]["arguments"]
    )
    for private in ["25.50", "123,456", "工作日套餐", "街角食堂", "isolated-test-only", "100.12"]:
        assert private not in str(calls)
    assert step(client, preview).status_code == 409
    assert len(calls) == 4


def test_stop_and_duplicate_step_do_not_wait_for_or_accept_late_result(client, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    started, release = Event(), Event()

    def slow(body, n):
        started.set()
        release.wait(4)
        return reply(("get_statistics", {"group": "transactions"}))

    _, state, calls = setup_run(client, monkeypatch, slow)
    with ThreadPoolExecutor(2) as pool:
        pending = pool.submit(step, client, state)
        try:
            assert started.wait(2)
            assert step(client, state).status_code == 409
            response = pool.submit(client.post, BASE + "/cancel", json={"ticket": state["ticket"]})
            assert response.result(timeout=1).is_success
        finally:
            release.set()
        assert pending.result().status_code == 409
        assert step(client, state).status_code == 409
    assert len(calls) == 1


def test_changing_model_or_scope_stops_the_old_request(client, monkeypatch):
    _, state, calls = setup_run(client, monkeypatch, lambda *_: reply(("get_ledger_info", {})))
    state = step(client, state).json()
    assert (
        client.post(
            BASE + "/step",
            json={"ticket": state["ticket"], "sequence": 1, "scope": SCOPE | {"mode": "deep"}},
        ).status_code
        == 422
    )
    client.post("/api/ai/config", json=MODEL | {"model": "new-model"})
    assert step(client, state).status_code == 409 and len(calls) == 1


def test_refused_tools_and_unknown_arguments_never_reach_next_request(client, monkeypatch):
    def forbidden(body, n):
        if n == 1:
            return reply(("query_bql", {"query": "SELECT number WHERE number > 123456.78"}))
        if n == 2:
            return reply(("get_statistics", {"group": "transactions"}))
        return reply(("write", {"secret": "authorization"}))

    _, state, calls = setup_run(client, monkeypatch, forbidden)
    state = run(client, state)
    assert len(calls) == 3 and state["phase"] == "error"
    assert "123456.78" not in str(calls)
    assert all(not s["ok"] for s in state["steps"])


def test_stop_at_call_limit_and_ask_for_clarification(client, monkeypatch):
    _, state, calls = setup_run(
        client, monkeypatch, lambda *_: reply(*[("get_ledger_info", {})] * 11)
    )
    result = run(client, state)
    assert len(result["steps"]) == 20 and len(calls) == 2 and result["phase"] == "error"
    _, state, _ = setup_run(
        client, monkeypatch, lambda *_: reply(("clarify", {"topic": "account"}))
    )
    result = run(client, state)
    assert result["phase"] == "clarification" and "科目" in result["note"]


def test_stops_after_deadline_and_no_fallback_to_text(client, monkeypatch):
    clock = [1]
    monkeypatch.setattr("beancount_ui.analysis.session.monotonic", lambda: clock[0])
    _, state, calls = setup_run(client, monkeypatch, lambda *_: reply(("get_ledger_info", {})))
    state = step(client, state).json()
    clock[0] = 185
    assert step(client, state).status_code == 409
    assert len(calls) == 1
    _, state, _ = setup_run(client, monkeypatch, lambda *_: reply(text="虚构支出 5000 元"))
    result = run(client, state)
    assert result["phase"] == "error" and "5000" not in str(result)


def test_no_model_for_invalid_scope_or_preview(client, monkeypatch):
    data, state, calls = setup_run(
        client, monkeypatch, lambda *_: pytest.fail("unexpected request")
    )
    for bad in [{"mode": "full"}, {"protect": False}, {"precision": "full"}]:
        invalid = client.post(BASE + "/preview", json=data | {"scope": SCOPE | bad})
        assert invalid.status_code == 422
    options = client.get(BASE + "/options").json()
    assert options["currency"] == "CNY" and {"CNY", "JPY"} <= set(options["currencies"])
    assert "isolated-test-only" not in str(options) and not calls
