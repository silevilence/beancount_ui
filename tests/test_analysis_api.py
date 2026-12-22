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
            assert (
                client.post(
                    BASE + "/save", json={"ticket": state["ticket"], "title": "未完成"}
                ).status_code
                == 409
            )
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
            return reply(("get_statistics", {"group": "account", "threshold": 500}))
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


def test_report_uses_local_numbers_and_rejects_invented_text(client, monkeypatch):
    def model(body, n):
        if n == 1:
            return reply(
                ("get_statistics", {"group": "month"}),
                ("get_statistics", {"group": "account", "account": "Expenses"}),
            )
        if n == 2:
            month, group = [json.loads(m["content"])["id"] for m in body["messages"][-2:]]
            return reply(
                ("add_metric", {"dataset": month}),
                ("add_chart", {"dataset": month, "chart": "line", "field": "both"}),
                ("add_chart", {"dataset": group, "chart": "pie", "field": "expenses"}),
                ("add_table", {"dataset": group}),
                ("calculate", {"dataset": month, "operation": "difference", "field": "expenses"}),
            )
        if n == 3:
            result = json.loads(body["messages"][-1]["content"])
            return reply(
                ("add_section", {"finding": result["id"], "advice": "核对餐饮"}),
                ("add_section", {"finding": result["id"], "advice": "建议花 9999.99 元"}),
                ("add_chart", {"dataset": "foreign", "chart": "line"}),
                ("finish_report", {}),
            )

    _, preview, calls = setup_run(client, monkeypatch, model)
    state = run(client, preview)
    report = state["report"]
    last = report["turns"][0]
    assert [block["kind"] for block in last["blocks"]] == [
        "metric",
        "line",
        "pie",
        "table",
        "section",
    ]
    assert last["blocks"][-1]["finding"]["value"] == "25.50"
    assert last["blocks"][-1]["advice"] == "建议核对餐饮明细。"
    source = last["sources"][last["blocks"][0]["dataset"]]
    assert source["totals"] == {"income": "100.12", "expenses": "25.50", "net": "74.62"}
    assert source["spec"]["group"] == "month" and report["revision"] == preview["revision"]
    assert last["warnings"] and "9999.99" not in str(report)
    assert "25.50" not in str(calls)


def test_empty_and_invalid_shapes_do_not_become_fabricated_charts(client, monkeypatch):
    def model(body, n):
        if n == 1:
            return reply(("get_statistics", {"group": "month"}))
        data = json.loads(body["messages"][-1]["content"])
        return reply(
            ("add_chart", {"dataset": data["id"], "chart": "pie", "field": "net"}),
            ("finish_report", {}),
        )

    for where, empty in [(SCOPE, False), (SCOPE | {"end": "2026-08-31"}, True)]:
        _, preview, _ = setup_run(client, monkeypatch, model, where)
        turn = run(client, preview)["report"]["turns"][0]
        assert turn["empty"] is empty
        assert turn["blocks"][0]["kind"] == "table" and turn["warnings"]
        if empty:
            assert all(x["totals"] is None for x in turn["sources"].values())


def test_partial_report_preserves_valid_blocks_without_model_prose(client, monkeypatch):
    def model(body, n):
        if n == 1:
            return reply(("get_statistics", {"group": "transactions", "account": "Expenses"}))
        if n == 2:
            dataset = json.loads(body["messages"][-1]["content"])["id"]
            return reply(
                ("add_table", {"dataset": dataset}),
                ("add_metric", {"dataset": dataset, "field": "invented", "amount": 900}),
            )
        return httpx.Response(502, text="untrusted")

    scope = SCOPE | {"mode": "deep", "hide_note": True, "hide_merchant": True}
    _, preview, calls = setup_run(client, monkeypatch, model, scope)
    state = run(client, preview)
    assert state["phase"] == "error" and state["report"]
    assert "街角食堂" not in str(state) and "午饭" not in str(calls)
    assert "untrusted" not in str(state)
    assert "25.50" in str(state["report"]) and "25.50" not in str(calls)
    assert len(state["report"]["turns"][0]["blocks"]) == 1


def follow(client, data, parent, question="再计算支出总额", **changes):
    return client.post(
        BASE + "/preview",
        json={**data, "question": question, "parent": parent["ticket"], **changes},
    )


def test_followup_uses_authorized_references_but_never_replays_report(client, ledger, monkeypatch):
    def model(body, n):
        if n == 1:
            return reply(("get_statistics", {"group": "account"}))
        if n == 2:
            return reply(("finish_report", {}))
        if n == 3:
            context = json.loads(body["messages"][-1]["content"])["previous"][-1]
            assert context["question"] == "上次查了〔数字〕"
            dataset = context["sources"][0]["id"]
            return reply(("calculate", {"operation": "sum", "dataset": dataset}))
        if n == 4:
            finding = json.loads(body["messages"][-1]["content"])
            return reply(("add_section", {"finding": finding["id"]}), ("finish_report", {}))
        if n == 5:
            return reply(("get_statistics", {"group": "merchant"}))
        return reply(
            ("add_table", {"dataset": json.loads(body["messages"][-1]["content"])["id"]}),
            ("finish_report", {}),
        )

    data, preview, calls = setup_run(
        client,
        monkeypatch,
        model,
        {**SCOPE, "mode": "deep", "hide_merchant": True},
        "上次查了25.50",
    )
    first = run(client, preview)
    path = ledger.settings.ledger_dir / "txs/2026/08.bean"
    path.write_text(path.read_text(encoding="utf-8").replace("25.50", "33.33"), encoding="utf-8")
    again = follow(client, data, first)
    assert again.is_success, again.text
    second = run(client, again.json())
    assert second["report"]["turns"][0] == first["report"]["turns"][0]
    assert second["report"]["turns"][1]["blocks"][0]["finding"]["value"] == "25.50"
    assert len(second["report"]["turns"][1]["blocks"]) == 1
    client.post(BASE + "/cancel", json={"ticket": first["ticket"]})
    third = run(client, follow(client, data, second, "商家支出排行").json())
    assert third["report"]["turns"][:2] == second["report"]["turns"]
    assert "商家_" in str(third["report"]["turns"][2]) and "33.33" not in str(third["report"])
    assert third["report"]["revision"] == first["report"]["revision"]
    for word in ("25.50", "100.12", "街角食堂", "午饭", "33.33", "blocks", "details"):
        assert word not in str(calls)


def test_followup_blocks_new_permissions_expiry_and_unfinished_parent(client, monkeypatch):
    def model(body, n):
        if n == 1:
            return reply(("get_statistics", {"group": "month"}), ("finish_report", {}))
        if n == 2:
            return reply(("get_statistics", {"group": "merchant"}))
        if n == 3:
            prompt = json.loads(body["messages"][-1]["content"])
            assert "商家" in prompt["pending"][0]["clarify"]
            return reply(("finish_report", {}))
        return reply(("get_statistics", {"group": "account"}), ("finish_report", {}))

    data, preview, calls = setup_run(client, monkeypatch, model)
    assert follow(client, data, preview).status_code == 409
    first = run(client, preview)
    for extra in [{"mode": "deep"}, {"protect": False, "share_amounts": True}, {"currency": "JPY"}]:
        assert follow(client, data, first, scope=SCOPE | extra).status_code == 409
    assert follow(client, data, first, version="new").status_code == 409
    denied = run(client, follow(client, data, first, "哪些商家增长最快？").json())
    assert denied["phase"] == "clarification" and "权限" in denied["note"]
    failed = run(client, follow(client, data, denied, "仅看分类").json())
    assert failed["phase"] == "error" and not failed["report"]
    assert follow(client, data, failed).status_code == 409
    retry = run(client, follow(client, data, denied, "仅看分类").json())
    assert len(retry["report"]["turns"]) == 2
    client.post(BASE + "/cancel", json={"ticket": retry["ticket"]})
    assert follow(client, data, retry).status_code == 409
    assert len(calls) == 4


def test_no_cross_session_references_even_with_identical_scope(client, monkeypatch):
    stolen = None

    def model(body, n):
        if n == 1:
            return reply(("get_statistics", {"group": "month"}), ("finish_report", {}))
        return reply(("add_table", {"dataset": stolen}), ("finish_report", {}))

    data, preview, calls = setup_run(client, monkeypatch, model)
    first = run(client, preview)
    stolen = next(iter(first["report"]["turns"][0]["sources"]))
    separate = client.post(BASE + "/preview", json=data).json()
    invalid = run(client, separate)
    assert invalid["phase"] == "error" and not invalid["report"]
    assert not invalid["steps"][0]["ok"]
    assert stolen not in str(calls[1])


def test_save_reopen_delete_isolated_from_model_and_ledger(client, ledger, monkeypatch, tmp_path):
    from beancount_ui.access import Access
    from beancount_ui.config import Settings

    def model(body, n):
        return reply(("get_statistics", {"group": "month"}), ("finish_report", {}))

    data, preview, calls = setup_run(client, monkeypatch, model)
    form = {"ticket": preview["ticket"], "title": "  秋季日常开销  "}
    assert client.post(BASE + "/save", json=form).status_code == 409
    ready = run(client, preview)
    assert client.post(BASE + "/save", json=form | {"title": " "}).status_code == 422
    assert client.post(BASE + "/save", json=form | {"report": ready}).status_code == 422
    result = client.post(BASE + "/save", json=form)
    assert result.is_success, result.text
    info = result.json()
    assert info["title"] == "秋季日常开销"
    assert info["saved_at"] and "report" not in info
    client.post(BASE + "/cancel", json={"ticket": form["ticket"]})
    assert client.post(BASE + "/save", json=form).status_code == 409
    client.post("/api/ai/config", json={**MODEL, "api_key": "", "clear_key": True})
    path = ledger.settings.ledger_dir / "txs/2026/08.bean"
    path.write_text(path.read_text(encoding="utf-8").replace("25.50", "22.20"), encoding="utf-8")
    url = BASE + "/history/" + info["id"]
    other = TestClient(create_app(Settings(tmp_path / "another", ledger.settings.state_dir)))
    assert other.get(BASE + "/history").json() == []
    assert other.get(url).status_code == other.delete(url).status_code == 404
    private = TestClient(create_app(ledger.settings, Access("private", "x" * 32, ("*",))))
    assert private.get(url).status_code == 401
    assert private.delete(url).status_code == 401
    assert client.get(url, headers={"Authorization": "Bearer bcm_mock"}).status_code == 401
    restarted = TestClient(create_app(ledger.settings))
    assert restarted.get(BASE + "/history").json() == [info]
    stored = restarted.get(url).json()
    assert stored["report"] == ready["report"]
    assert stored["report"]["generated_at"]
    assert "25.50" in str(stored) and "22.20" not in str(stored)
    options = restarted.get(BASE + "/options").json()
    assert not options["model"]["configured"]
    assert options["revision"] != stored["report"]["revision"]
    filename = "analysis-reports.sqlite3"
    raw = (ledger.settings.state_dir / filename).read_bytes()
    for term in (
        form["ticket"],
        data["version"],
        MODEL["api_key"],
        MODEL["base_url"],
        "messages",
        "{{m_",
        "tool_calls",
    ):
        assert term.encode() not in raw
    assert not list(ledger.settings.ledger_dir.rglob(filename))
    assert restarted.delete(url).is_success
    assert restarted.get(BASE + "/history").json() == []
    assert restarted.get(url).status_code == 404
    assert len(calls) == 1


def test_invalid_history_does_not_leak_server_paths(client, ledger):
    assert client.get(BASE + "/history").json() == []
    assert client.get(BASE + "/history/not-an-id").status_code == 422
    file = ledger.settings.state_dir / "analysis-reports.sqlite3"
    file.parent.mkdir(exist_ok=True)
    file.write_bytes(b"not a sqlite file")
    response = client.get(BASE + "/history")
    assert response.status_code == 409
    assert str(file) not in response.text and "报告" in response.text


def test_model_cannot_invent_facts_as_advice(client, monkeypatch):
    def model(body, n):
        if n == 1:
            return reply(("get_statistics", {"group": "month"}))
        key = json.loads(body["messages"][-1]["content"])["id"]
        if n == 2:
            return reply(("calculate", {"dataset": key, "operation": "trend"}))
        return reply(
            ("add_section", {"finding": key, "advice": "建议检查餐饮开支，支出已翻倍"}),
            ("add_section", {"finding": key}),
            ("finish_report", {}),
        )

    _, preview, calls = setup_run(client, monkeypatch, model)
    state = run(client, preview)
    assert state["phase"] == "ready"
    assert "翻倍" not in str(state["report"])
    assert not state["steps"][-3]["ok"] and state["steps"][-2]["ok"]


def test_blocked_before_sending_is_not_in_request_records(client, monkeypatch):
    _, preview, calls = setup_run(
        client, monkeypatch, lambda body, n: reply(("get_statistics", {"group": "month"}))
    )
    monkeypatch.setattr("beancount_ui.analysis.session.MAX_CONTEXT", 8)
    state = run(client, preview)
    assert not calls and state["phase"] == "error"
    assert "过长" in state["note"] and state["request"] is None


def test_budget_reached_after_adding_evidence_keeps_verified_turn(client, monkeypatch):
    monkeypatch.setattr("beancount_ui.analysis.session.CALL_LIMIT", 3)
    monkeypatch.setattr("beancount_ui.analysis.session.TIME_LIMIT", 85)

    def model(body, n):
        if n == 1:
            return reply(("get_statistics", {"group": "month"}))
        key = json.loads(body["messages"][-1]["content"])["id"]
        return reply(
            ("add_metric", {"dataset": key}), ("add_table", {"dataset": key}), ("finish_report", {})
        )

    data, preview, calls = setup_run(client, monkeypatch, model, question="隐藏 7788.99")
    finished = run(client, preview)
    assert len(calls) == 2 and len(finished["steps"]) == 3
    assert finished["phase"] == "ready"
    assert any("上限" in w for w in finished["report"]["turns"][0]["warnings"])
    assert preview["limit"] == 3 and preview["time_limit"] == 85
    assert (
        preview["question"] == json.loads(preview["request"]["messages"][-1]["content"])["question"]
    )
    assert "7788.99" not in str(preview)
    assert client.post(
        BASE + "/save", json={"ticket": preview["ticket"], "title": "本轮结果"}
    ).is_success
    assert follow(client, data, finished).is_success


def test_previous_idle_timer_cannot_expire_a_renewed_ticket(ledger, monkeypatch):
    from beancount_ui.analysis import api
    from beancount_ui.analysis.queries import Book
    from beancount_ui.analysis.session import Analyze, Session
    from beancount_ui.ledger import LedgerError

    request = Analyze(scope=SCOPE, version="test", question="核对半年")
    session = Session(request, Book(ledger, request.scope))
    registry = api.Sessions()
    registry.keep(session)
    previous = registry.items[session.ticket][1]
    registry.get(session.ticket)
    current = registry.items[session.ticket][1]
    monkeypatch.setattr(api, "current_thread", lambda: previous)
    registry.drop(session.ticket, expired=True)
    assert session.ticket in registry.items
    monkeypatch.setattr(api, "current_thread", lambda: current)
    registry.drop(session.ticket, expired=True)
    assert not registry.items and session.cancelled.is_set()
    with pytest.raises(LedgerError):
        session.snapshot()
