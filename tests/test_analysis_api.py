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
    for _ in range(state["limit"] + 3):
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
    assert len(result["steps"]) == state["limit"] == 48
    assert len(calls) == 5 and result["phase"] == "error"
    _, state, _ = setup_run(
        client, monkeypatch, lambda *_: reply(("clarify", {"topic": "account"}))
    )
    result = run(client, state)
    assert result["phase"] == "clarification" and "科目" in result["note"]


def test_stops_after_deadline_and_no_fallback_to_text(client, monkeypatch):
    clock = [1]
    monkeypatch.setattr("beancount_ui.analysis.session.monotonic", lambda: clock[0])
    _, state, calls = setup_run(client, monkeypatch, lambda *_: reply(("get_ledger_info", {})))
    assert state["time_limit"] == 300
    state = step(client, state).json()
    clock[0] = 302
    assert step(client, state).status_code == 409
    assert len(calls) == 1
    _, state, _ = setup_run(client, monkeypatch, lambda *_: reply(text="虚构支出 5000 元"))
    result = run(client, state)
    assert result["phase"] == "error" and "5000" not in str(result)


def test_long_analysis_can_finish_chart_after_twenty_tools(client, monkeypatch):
    def model(body, n):
        if n == 1:
            return reply(("get_statistics", {"group": "month"}))
        key = json.loads(body["messages"][3]["content"])["id"]
        if n == 2:
            return reply(
                *[
                    ("calculate", {"dataset": key, "operation": op, "field": field})
                    for field in ("income", "expenses", "net")
                    for op in ("sum", "max", "min", "mean", "compare", "difference", "growth")
                ][:20]
            )
        return reply(("add_chart", {"dataset": key, "chart": "line"}), ("finish_report", {}))

    _, preview, calls = setup_run(client, monkeypatch, model)
    state = run(client, preview)
    assert len(state["steps"]) == 23 and state["phase"] == "ready"
    assert state["report"]["turns"][0]["blocks"][0]["kind"] == "line"
    assert len(calls) == 3 and "25.50" not in str(calls)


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


def test_advice_report_advice_and_saved_history(client, monkeypatch):
    advice = "先标出不常用的订阅，再决定哪些可以暂停。"
    followup = "建议从刚才标出的订阅开始，先关闭自动续费。"

    def model(body, n):
        if n == 1:
            assert "finish_answer" in {t["function"]["name"] for t in body["tools"]}
            return reply(text=advice)
        if n == 2:
            prior = json.loads(body["messages"][-1]["content"])["previous"][0]
            assert prior["answer"] == advice.replace("，", ",")
            return reply(("get_statistics", {"group": "month"}))
        if n == 3:
            key = json.loads(body["messages"][-1]["content"])["id"]
            return reply(("add_chart", {"dataset": key, "chart": "line"}), ("finish_report", {}))
        return reply(("finish_answer", {"text": followup}))

    data, preview, calls = setup_run(client, monkeypatch, model, question="怎么节省开支？")
    first = run(client, preview)
    answer = first["report"]["turns"][0]
    assert answer["answer"] == advice and not answer["blocks"] and not answer["warnings"]
    second = run(client, follow(client, data, first, "画张收支趋势图").json())
    third = run(client, follow(client, data, second, "具体怎么做？").json())
    turns = third["report"]["turns"]
    assert turns[:2] == second["report"]["turns"]
    assert turns[1]["blocks"][0]["kind"] == "line"
    assert turns[2]["answer"] == followup and not turns[2]["blocks"]
    assert len(calls) == 4
    saved = client.post(BASE + "/save", json={"ticket": third["ticket"], "title": "建议"}).json()
    assert client.get(BASE + "/history/" + saved["id"]).json()["report"]["turns"] == turns


@pytest.mark.parametrize("query", [True, False])
def test_followup_text_beside_finish_without_layout_does_not_create_table(
    client, monkeypatch, query
):
    advice = "先把八月的大额支出分成偶发和每月都会发生的两组，再看哪一组值得调整。"

    def model(body, n):
        if n == 1:
            return reply(("get_statistics", {"group": "month"}), ("finish_report", {}))
        if n == 2 and query:
            return reply(("get_statistics", {"group": "month"}), text="中间消息")
        return reply(("finish_report", {}), text=advice)

    data, preview, calls = setup_run(client, monkeypatch, model, question="八月结余为什么偏低")
    first = run(client, preview)
    state = run(client, follow(client, data, first, "给点建议").json())
    turn = state["report"]["turns"][-1]
    assert turn["answer"] == advice and turn["blocks"] == []
    assert "中间消息" not in str(state) and "中间消息" not in str(calls)


def test_process_is_local_per_response_and_saved_only_as_timed_steps(client, monkeypatch):
    clock = [10.0]
    monkeypatch.setattr("beancount_ui.analysis.session.monotonic", lambda: clock[0])
    progress = "我先核对商家和支出科目。"

    def model(body, n):
        clock[0] += 1.25
        if n == 1:
            response = reply(
                ("list_accounts", {}),
                ("get_statistics", {"group": "merchant", "account": "Expenses"}),
                text=progress,
            ).json()
            response["choices"][0]["message"]["reasoning_content"] = "私有推理"
            return httpx.Response(200, json=response)
        if n == 2:
            dataset = json.loads(body["messages"][-1]["content"])
            row = dataset["rows"][0]
            return reply(
                ("calculate", {"dataset": dataset["id"], "operation": "share"}),
                text=f"正在核对{row['label']}的支出{row['expenses']}和占比。",
            )
        if n == 3:
            return reply(("finish_answer", {"text": "可按商家核对。"}), text="重复草稿")
        return reply(text="留意月度变化。")

    data, preview, calls = setup_run(
        client, monkeypatch, model, SCOPE | {"mode": "deep", "hide_merchant": True}
    )
    clock[0] += 30  # Time spent reviewing the preview is not analysis time.
    first = step(client, preview).json()
    details = first["activity"]
    assert details["0"]["message"] == progress
    assert details["1"]["name"] == "get_statistics"
    assert details["1"]["arguments"] == {"group": "merchant", "account": "Expenses"}
    assert "私有推理" not in str(first) and MODEL["api_key"] not in str(first)
    assert "街角食堂" not in str(details) and "25.50" not in str(details)
    second = step(client, first).json()
    assert details["1"]["result"] == json.loads(calls[1]["messages"][-1]["content"])
    assert list(second["activity"]) == ["2"]
    message = second["activity"]["2"]["message"]
    assert "街角食堂" in message and "25.50 CNY" in message
    assert "商家_" not in message and "{{" not in message
    final = step(client, second).json()
    assert not final["activity"] and "重复草稿" not in str(final)
    turn = final["report"]["turns"][0]
    assert turn["elapsed_ms"] == 3750 and len(turn["steps"]) == 4
    assert all(s["duration_ms"] >= 0 for s in turn["steps"])
    again = run(client, follow(client, data, final, "还有呢？").json())
    assert again["report"]["turns"][1]["elapsed_ms"] == 1250
    assert not again["report"]["turns"][1]["steps"]
    saved = client.post(BASE + "/save", json={"ticket": again["ticket"], "title": "过程"}).json()
    report = client.get(BASE + "/history/" + saved["id"]).json()["report"]
    assert report["turns"][0] == turn
    for private in (progress, message, "私有推理", "重复草稿", MODEL["api_key"]):
        assert private not in str(report) and private not in str(calls)
    assert "activity" not in str(report) and "arguments" not in str(report)
    assert "街角食堂" not in str(calls) and "25.50" not in str(calls)


@pytest.mark.parametrize(
    "text",
    ["支出 987654.32 元", "错误商家_abcdefgh", "<think>内部说明</think>", "占比{{p_abcdefgh}}"],
)
def test_invalid_progress_does_not_block_or_leak_into_valid_tools(client, monkeypatch, text):
    def model(body, n):
        if n == 1:
            return reply(("list_accounts", {}), text=text)
        if n == 2:
            return reply(
                ("list_accounts", {"raw": "非法工具参数"}),
                ("not_a_tool", {}),
                text="不可显示的草稿",
            )
        return reply(text="先按科目对照。")

    _, preview, calls = setup_run(client, monkeypatch, model)
    first = step(client, preview).json()
    assert first["activity"]["0"]["result"]["accounts"]
    assert "message" not in first["activity"]["0"] and text not in str(first)
    second = step(client, first).json()
    assert not second["activity"] and not second["steps"][-1]["ok"]
    final = run(client, second)
    assert final["phase"] == "ready"
    for content in (text, "非法工具参数", "不可显示的草稿", "not_a_tool"):
        assert content not in str([second, final, calls])


def test_direct_answer_retries_without_unverified_figures(client, monkeypatch):
    def model(body, n):
        if n == 1:
            return reply(text="支出 12345.67 元")
        if n == 2:
            return reply(("finish_answer", {"text": "消费翻倍，已达{{m_fake}}元"}))
        return reply(("finish_answer", {"text": "1. 核对八月的账单。\n2. 试记 7 天再复盘。"}))

    _, preview, calls = setup_run(client, monkeypatch, model)
    state = run(client, preview)
    assert len(calls) == 3
    assert "试记 7 天" in state["report"]["turns"][0]["answer"]
    for secret in ("12345.67", "m_fake", "消费翻倍"):
        assert secret not in str(calls) and secret not in str(state)


@pytest.mark.parametrize("detail", ["merchant", "value", "omitted"])
def test_inline_local_answer(client, monkeypatch, detail):
    def model(body, n):
        if n == 1:
            return reply(
                ("get_statistics", {"group": "merchant", "month": "2026-09", "account": "Expenses"})
            )
        result = json.loads(body["messages"][-1]["content"])
        if n == 2:
            row = result["rows"][0]
            if detail == "merchant":
                return reply(text=f"主要商家是{row['label']}。")
            if detail == "value":
                return reply(text=f"这家支出{row['expenses']}元。")
            return reply(("calculate", {"dataset": result["id"], "operation": "share"}))
        return reply(text="主要支出见下方计算结果。")

    scope = SCOPE | {"mode": "deep", "hide_merchant": True, "hide_note": True}
    _, preview, calls = setup_run(client, monkeypatch, model, scope, "九月支出分布")
    turn = run(client, preview)["report"]["turns"][0]
    assert "街角食堂" not in str(calls) and "25.50" not in str(calls)
    if detail == "merchant":
        assert turn["answer"].startswith("主要商家是街角食堂。")
    elif detail == "value":
        assert turn["answer"].startswith("这家支出25.50元。")
    assert "25.50" in turn["answer"] and "100.00%" in turn["answer"]
    assert "商家_" not in turn["answer"]


@pytest.mark.parametrize("invalid", ["商家_zzzzzzzz", "{{m_zzzzzzzz}}", "wrong_unit", "raw"])
def test_unknown_or_mixed_references_are_not_displayed_or_replayed(client, monkeypatch, invalid):
    def model(body, n):
        if n == 1:
            return reply(("get_statistics", {"group": "merchant", "account": "Expenses"}))
        row = json.loads(body["messages"][3]["content"])["rows"][0]
        if n == 2:
            text = {
                "wrong_unit": row["expenses"] + "%",
                "raw": row["expenses"] + "另有123456.78元",
            }.get(invalid, invalid)
            return reply(("finish_answer", {"text": text}))
        return reply(("finish_answer", {"text": f"{row['label']}支出{row['expenses']}元。"}))

    scope = SCOPE | {"mode": "deep", "hide_merchant": True, "hide_note": True}
    _, preview, calls = setup_run(client, monkeypatch, model, scope)
    state = run(client, preview)
    assert state["phase"] == "ready" and len(calls) == 3
    assert state["report"]["turns"][0]["answer"] == "街角食堂支出25.50元。"
    assert state["steps"][1]["reason"] == (
        "回答含未经核验的数字" if invalid == "raw" else "数值或名称代号无效"
    )
    assert not any(x in str(calls) for x in ("123456.78", "zzzzzzzz", "25.50", "街角食堂"))


def test_protected_month_answer_keeps_verified_facts_local(client, monkeypatch):
    def model(body, n):
        last = json.loads(body["messages"][-1]["content"])
        if n == 1:
            assert last["question"] == "2026-09支出有〔数字〕元吗?"
            return reply(("get_statistics", {"group": "account", "month": "2026-09"}))
        if n == 2:
            return reply(("calculate", {"dataset": last["id"], "operation": "sum"}))
        if n == 3:
            return reply(text="九月支出合计见下方。建议先核对餐饮。")
        prior = last["previous"][0]
        assert prior["answer"].startswith("2026-09")
        assert prior["sources"][0]["month"] == "2026-09"
        assert prior["findings"][0]["value"].startswith("{{m_")
        return reply(("add_table", {"dataset": prior["sources"][0]["id"]}), ("finish_report", {}))

    data, preview, calls = setup_run(
        client, monkeypatch, model, question="九月份支出有2,345.67元吗？"
    )
    first = run(client, preview)
    turn = first["report"]["turns"][0]
    assert turn["facts"][0]["value"] == "25.50" and not turn["blocks"]
    second = run(client, follow(client, data, first, "用表格展开").json())
    assert second["report"]["turns"][1]["blocks"][0]["kind"] == "table"
    assert "25.50" not in str(calls) and "2,345.67" not in str(calls)


def test_protected_months_are_bounded_and_unambiguous(ledger):
    from beancount_ui.analysis.privacy import Visibility
    from beancount_ui.analysis.queries import Book
    from beancount_ui.analysis.scope import Scope

    view = Visibility(Book(ledger, Scope(**SCOPE)))
    for month in ("八月", "8月份", "０８月", "2026年八月", "2026年 8 月", "2026-08"):
        assert view.question(month + "支出") == "2026-08支出"
    assert view.question("比较八月，九月") == "比较2026-08,2026-09"
    for amount in ("25.8月", "108月", "壹佰八月", "¥8月", "2,008月"):
        assert "2026" not in view.question(amount)
    assert "超出" in view.question("2025年8月")
    across = Visibility(Book(ledger, Scope(**(SCOPE | {"start": "2025-09-01"}))))
    assert "歧义" in across.question("九月")
    assert across.question("八月") == "2026-08"
    assert across.question("2025年9月") == "2025-09"


def test_protected_instructions_preserve_language_but_not_amounts(client, monkeypatch):
    question = "查一下哪一类有一次性消费，给我一个办法、一句待办和2条建议。"
    _, preview, _ = setup_run(
        client,
        monkeypatch,
        lambda *_: reply(text="先检查网购这一块。"),
        question=question + "一块钱、壹万元、1.2条、五十一元、123,456.78元、负一千元、百分之一。",
    )
    assert preview["question"].startswith(
        "查一下哪一类有一次性消费,给我一个办法、一句待办和两条建议。"
    )
    for leak in ("一块钱", "壹万", ".两条", "五十一", "456", "一千", "百分之一"):
        assert leak not in preview["question"]
    assert "负〔数字〕" not in preview["question"]
    assert run(client, preview)["report"]["turns"][0]["answer"] == "先检查网购这一块。"


@pytest.mark.parametrize(
    "unsupported",
    [
        "这家占比最高，说明你每顿都在这里吃，消费频率很高。",
        "如果外食和买菜差不多，那就是食材本身在涨。",
        "如果单价一致，说明食品花费高只是因为吃得多。",
        "具体占比见下方计算结果。",
        "本地算出的比例并不等于你记的那个百分比。",
        "从全年情况来看，十月结余最低。",
        "餐饮没有趋势性上涨。",
        "收入端没有对应的增加。",
        "当月收入不高，压低了结余。",
        "这个月的最高项也是全期占比最高的类别。",
        "餐饮明细里有几笔退款记录。",
        "由于你看不到具体数字，请确认。",
        "一、先记账。\n二、再换店。",
        "这个月即十一月，下个月是十二月。",
        "下个月 (2026-12) 再看看。",
        "如果少数几家占大头，就是大额偶发。",
        "笔均和小额集中度都下降了。",
        "从十个预设档位里选择即可。",
        "这家商户的合计已经在下方给出。",
    ],
)
def test_answer_guard_retries_without_replaying_claim(client, monkeypatch, unsupported):
    from datetime import date

    monkeypatch.setattr("beancount_ui.analysis.queries.current_day", lambda: date(2026, 12, 23))

    def model(body, n):
        text = unsupported if n == 1 else "记录每次点餐的内容，不能只凭占比判断消费频率。"
        return reply(("finish_answer", {"text": text}))

    _, preview, calls = setup_run(client, monkeypatch, model, question="下个月只给我一个办法")
    state = run(client, preview)
    assert len(calls) == 2 and unsupported not in str(calls[-1])
    assert state["report"]["turns"][0]["answer"].startswith("记录每次")


def test_month_followup_and_net_scope(client, monkeypatch):
    def model(body, n):
        if n == 4:
            return reply(text="请核对当月餐饮账单。")
        last = json.loads(body["messages"][-1]["content"])
        if n == 1:
            return reply(text="可以先从餐饮入手。")
        if n == 2:
            assert last["focus_month"] == "2026-09"
            return reply(("get_statistics", {"group": "merchant", "account": "Expenses"}))
        if n == 3:
            assert last["month"] == "2026-09"
            return reply(
                ("calculate", {"dataset": last["id"], "operation": "mean", "field": "net"})
            )

    data, preview, calls = setup_run(client, monkeypatch, model, SCOPE | {"mode": "deep"}, "九月呢")
    first = run(client, preview)
    second = run(client, follow(client, data, first, "针对刚才这个月给个建议").json())
    turn = second["report"]["turns"][-1]
    assert not turn["facts"] and not turn["steps"][-1]["ok"]
    assert "结余需同时包含收支" in str(calls[-1])


def test_one_sentence_retry_and_money_word_boundary(client, monkeypatch):
    def model(body, n):
        if n == 1:
            return reply(text="先记一块钱。")
        return reply(
            ("finish_answer", {"text": "先记账。再核对。" if n == 2 else "先记账，周末再核对。"})
        )

    _, preview, calls = setup_run(client, monkeypatch, model, question="改成一句待办")
    answer = run(client, preview)["report"]["turns"][0]["answer"]
    assert answer == "先记账，周末再核对。" and len(calls) == 3
    assert "一块钱" not in str(calls)


def test_calendar_is_independent_of_data_end_and_handles_new_year(client, monkeypatch):
    from datetime import date

    monkeypatch.setattr("beancount_ui.analysis.queries.current_day", lambda: date(2026, 12, 23))
    _, preview, _ = setup_run(client, monkeypatch, lambda *_: reply(text="下个月是2027年1月。"))
    scope = json.loads(preview["request"]["messages"][-1]["content"])["scope"]
    assert scope["end"] == SCOPE["end"]
    assert scope["current_month"] == "2026-12" and scope["next_month"] == "2027-01"
    assert run(client, preview)["phase"] == "ready"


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
