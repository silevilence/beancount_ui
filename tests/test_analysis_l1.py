"""Differential tests at the public tool and Chat Completions boundaries."""

import json
import random
import re
import shutil
from pathlib import Path
from types import SimpleNamespace
from typing import get_args

import pytest
from beancount_ui.analysis import privacy, queries
from beancount_ui.analysis.answers import PRESET_RATE
from beancount_ui.analysis.calculations import Field, Insight, Operation
from beancount_ui.analysis.conditions import Operator, TextField
from beancount_ui.analysis.queries import Book, Group
from beancount_ui.analysis.scope import Scope
from beancount_ui.analysis.tools import ANALYSES, Tools, definitions
from beancount_ui.app import create_app
from beancount_ui.config import Settings
from beancount_ui.ledger import Ledger
from fastapi.testclient import TestClient
from test_analysis_api import follow, reply, run, setup_run, step

SCOPE = {"start": "2026-01-01", "end": "2026-05-31", "currency": "CNY"}
PRESETS = ["five_percent", "ten_percent", "twenty_percent"]
FIELDS = {
    "get_ledger_info": set(),
    "list_accounts": set(),
    "get_statistics": {"group", "month", "account"},
    "calculate": {"dataset", "operation", "field"},
    "purchase_frequency": {"dataset"},
    "purchase_size": {"dataset"},
    "expense_share": {"dataset"},
    "simulate_budget": {"dataset", "reduction"},
    "exclude_expense": {"dataset", "month"},
    "add_table": {"dataset"},
    "add_metric": {"dataset"},
    "add_chart": {"dataset", "field", "chart"},
    "add_section": {"finding", "advice"},
    "finish_answer": {"text"},
    "finish_report": set(),
    "clarify": {"topic"},
}


def variants(module, name):
    source = Path(f"formal/L1/{module}.lean").read_text(encoding="utf-8")
    body = source.split(f"inductive {name} where", 1)[1].split("deriving", 1)[0]
    return set(re.findall(r"\|\s*(\w+)", body))


def check_contract(schema, mode, hide):
    deep = mode == "deep"
    expected = {key: fields.copy() for key, fields in FIELDS.items()}
    groups = {"day", "week", "month", "account"}
    if deep:
        expected["get_statistics"].update({"merchant", "filters"})
        expected["exclude_expense"].add("receipt")
        groups.update({"merchant", "transactions"})
        if not hide:
            groups.add("narration")
    functions = {t["function"]["name"]: t["function"]["parameters"] for t in schema}
    assert len(schema) == len(functions)
    assert {k: set(v["properties"]) for k, v in functions.items()} == expected
    assert all(v["additionalProperties"] is False for v in functions.values())
    stats = functions["get_statistics"]["properties"]
    assert set(stats["group"]["enum"]) == groups
    if deep:
        term = stats["filters"]["items"]["items"]
        assert not term["additionalProperties"]
        assert set(term["properties"]) == {"field", "op", "word"}
        assert (
            set(term["properties"]["op"]["enum"])
            == variants("Basic", "TextOp")
            == set(get_args(Operator))
        )
        assert set(get_args(TextField)) == variants("Basic", "TextField")
        assert set(term["properties"]["field"]["enum"]) == (
            {"merchant"} if hide else {"merchant", "narration"}
        )
    compute = functions["calculate"]["properties"]
    assert set(compute["operation"]["enum"]) == variants("Basic", "Op") == set(get_args(Operation))
    assert set(compute["field"]["enum"]) == variants("Basic", "Field") == set(get_args(Field))
    assert set(get_args(Group)) == variants("Basic", "Group")
    assert functions["simulate_budget"]["properties"]["reduction"]["enum"] == PRESETS
    assert set(PRESET_RATE) == set(PRESETS)
    assert {f"{n}_percent" for n in variants("Insights", "Preset")} == set(PRESETS)
    insights = variants("Insights", "Insight")
    assert set(get_args(Insight)) == insights
    actions = variants("Session", "Action") - {"invalid", "stop", "followup", "analyze"}
    assert insights | actions == set(expected)
    assert set(ANALYSES) == insights | {"calculate"}


@pytest.mark.parametrize(("mode", "hide"), [("summary", False), ("deep", True), ("deep", False)])
def test_protected_inventory(ledger, mode, hide):
    schema = definitions(Book(ledger, Scope(**SCOPE, mode=mode, hide_note=hide)))
    check_contract(schema, mode, hide)
    with pytest.raises(AssertionError):
        check_contract(
            schema + [{"function": {"name": "unproved", "parameters": {"properties": {}}}}],
            mode,
            hide,
        )
    stats = next(t["function"] for t in schema if t["function"]["name"] == "get_statistics")
    stats["parameters"]["properties"]["threshold"] = {"type": "number"}
    with pytest.raises(AssertionError):
        check_contract(schema, mode, hide)


def generated(tmp_path, seed, factor):
    """Build two independent, balanced journals. Fix all public metadata."""
    rng = random.Random(seed)
    root = tmp_path / str(factor)
    shutil.copytree("examples/ledger", root)
    with (root / "txs/2026/08.bean").open("a", encoding="utf-8") as out:
        for month in (1, 2, 4, 5):  # include an empty month
            for category in ("Expenses:Food", "Expenses:Online", "Income:Salary"):
                for _ in range(rng.randint(1, 4)):
                    ticks = rng.choice([0, 4, 100, 100, -30, rng.randrange(-70, 5000)])
                    if category.startswith("Income"):
                        ticks = -abs(ticks)
                    day = rng.randrange(1, 27)
                    out.write(f'\n2026-{month:02}-{day:02} * "Five dollars" "账款９１８元"\n')
                    out.write(f"  {category} {factor * ticks}.000 CNY\n")
                    if category == "Expenses:Food":
                        out.write(f"  {category} 0.{factor * 4:03} CNY\n")
                    out.write("  Assets:Cash\n")
    return Ledger(Settings(root, tmp_path / f"state-{factor}"))


def common_draws(monkeypatch, seed):
    # Pair randomness at its source. Never erase identifiers or numbers in the transcript.
    draws = random.Random(seed)
    monkeypatch.setattr(privacy, "secrets", SimpleNamespace(choice=draws.choice))
    monkeypatch.setattr(
        queries, "secrets", SimpleNamespace(token_hex=lambda n: draws.randbytes(n).hex())
    )


def check_visible(obj):
    """Check parsed user/tool payloads, including re-projected turn history."""
    if isinstance(obj, list):
        for item in obj:
            check_visible(item)
    if isinstance(obj, dict):
        assert obj.keys().isdisjoint(
            {
                "local",
                "top_amount",
                "baseline_net",
                "simulated_net",
                "per_30_days",
                "periods",
                "baseline_rank",
                "simulated_rank",
                "revision",
                "details",
            }
        )
        for field, value in obj.items():
            if field in {"id", "dataset"} and re.fullmatch("[0-9a-f]{8}", str(value)):
                continue
            if (
                field
                in {
                    "income",
                    "expenses",
                    "net",
                    "value",
                    "amount",
                    "total",
                    "share",
                    "difference",
                    "growth",
                    "contribution",
                }
                and value is not None
            ):
                if isinstance(value, dict):
                    assert set(value) == {"highest", "lowest"}
                else:
                    assert re.fullmatch(r"\{\{[mp]_[a-z]{8}\}\}", value)
            check_visible(value)
    if isinstance(obj, str):
        assert "９１８" not in obj and "Five dollars" not in obj
        assert not re.search(r"\d", re.sub(r"\d{4}-\d\d(?:-\d\d)?", "", obj))
    assert type(obj) not in (float, int)


def compare(left, right):
    check_visible(left)
    check_visible(right)
    assert left == right


def test_comparison_rejects_leaks_and_broken_reference_reuse():
    token = "{{m_abcdefgh}}"
    good = [{"value": token}, {"value": token, "observation": "持平"}]
    for changed in (
        [{"value": "23.75"}, good[1]],
        [good[0], {"value": token, "observation": "超过固定上限"}],
        [good[0], {"error": "额度不足"}],
        [good[0], good[1] | {"value": "{{m_ijklmnop}}"}],
    ):
        with pytest.raises(AssertionError):
            compare(good, changed)
    with pytest.raises(AssertionError):
        compare({"value": "23"}, {"value": "23"})


def exercise(ledger, monkeypatch, seed, mode):
    common_draws(monkeypatch, seed)
    rng = random.Random(seed)
    tools = Tools(Book(ledger, Scope(**SCOPE, mode=mode)))
    events = []

    def call(name, **args):
        result = tools.dispatch(name, args)
        events.append([name, args, result.phase, result.data])
        return result.data

    call("get_ledger_info")
    assert "Expenses:Food" in call("list_accounts")["accounts"]
    groups = list(get_args(Group))
    rng.shuffle(groups)
    data = {g: call("get_statistics", group=g) for g in groups}
    assert data["day"]["sample_only"]
    jobs = [(op, field) for op in get_args(Operation) for field in get_args(Field)]
    rng.shuffle(jobs)
    for op, field in jobs:
        group = "account" if op in {"contribution", "recurring"} else "month"
        call("calculate", dataset=data[group]["id"], operation=op, field=field)
    month = data["month"]["monthly_extremes"]["expenses"]["highest"]
    food = call("get_statistics", group="month", account="Expenses:Food")["id"]
    for name in ("purchase_frequency", "purchase_size"):
        call(name, dataset=food)
    for preset in rng.sample(PRESETS, len(PRESETS)):
        call("simulate_budget", dataset=food, reduction=preset)
    call("exclude_expense", dataset=food, month=month)
    if mode == "deep":
        row = next(r for r in data["transactions"]["rows"] if r["account"] == "Expenses:Food")
        call("exclude_expense", dataset=data["transactions"]["id"], receipt=row["receipt"])
    call("add_chart", dataset=data["account"]["id"], chart="pie")
    call("finish_report")
    return events


@pytest.mark.parametrize("mode", ["summary", "deep"])
@pytest.mark.parametrize(("seed", "factor"), [(17, 2), (81, 7), (301, 100), (7149, 19)])
def test_generated_pairs(tmp_path, monkeypatch, seed, factor, mode):
    def trace(scale):
        return exercise(generated(tmp_path, seed, scale), monkeypatch, seed, mode)

    compare(trace(1), trace(factor))


def inspect_request(body):
    """Parse every embedded JSON payload, including historical evidence and tool arguments."""
    for message in body["messages"]:
        if message["role"] in {"user", "tool"}:
            text = message["content"]
            check_visible(json.loads(text) if text.startswith("{") else text)
        for call in message.get("tool_calls", []):
            check_visible(json.loads(call["function"]["arguments"]))


def conversation(ledger, monkeypatch, seed, mode):
    common_draws(monkeypatch, seed)
    deep = mode == "deep"

    def model(body, n):
        inspect_request(body)
        text = body["messages"][-1]["content"]
        if n == 1:
            return reply(("get_statistics", {"group": "month"}), ("list_accounts", {}))
        if n == 2:
            account = next(x for x in json.loads(text)["accounts"] if x.endswith(":Food"))
            requests = [("get_statistics", {"group": "month", "account": account})]
            if deep:
                requests.append(("get_statistics", {"group": "transactions", "account": account}))
            return reply(*requests)
        if n == 3:
            food = json.loads(body["messages"][-2 if deep else -1]["content"])["id"]
            return reply(
                ("purchase_size", {"dataset": food}),
                ("simulate_budget", {"dataset": food, "reduction": "ten_percent"}),
            )
        if n == 4:
            result = json.loads(text)
            requests = [
                ("add_chart", {"dataset": result["dataset"], "chart": "pie"}),
                ("add_section", {"finding": result["id"]}),
            ]
            if deep:
                items = [json.loads(m["content"]) for m in body["messages"] if m["role"] == "tool"]
                tx = next(item for item in items if item.get("group") == "transactions")
                requests.append(("add_table", {"dataset": tx["id"]}))
            return reply(*requests)
        if n == 5:
            return reply(("finish_report", {}))
        if n == 6:
            assert json.loads(text)["previous"][0]["findings"]
            return reply(("simulate_budget", {"dataset": "bad", "reduction": "321.98"}))
        if n == 7:
            assert "工具请求无效" in text
            past = json.loads(body["messages"][1]["content"])["previous"][0]
            if deep:
                src = next(s for s in past["sources"] if s.get("receipts"))
                ref = src["receipts"][-1]["receipt"]
                args = {"dataset": src["id"], "receipt": ref}
            else:
                args = {"dataset": past["sources"][0]["id"], "month": "2026-05"}
            return reply(("exclude_expense", args))
        if n == 8:
            assert json.loads(text)["operation"] == "exclude_expense"
            return reply(("finish_answer", {"text": "请对照模拟前后的结余。"}))
        assert json.loads(text)["previous"][-1]["findings"][0]["operation"] == "exclude_expense"
        return reply(("clarify", {"topic": "goal"}))

    with TestClient(create_app(ledger.settings)) as client:
        params, state, calls = setup_run(
            client, monkeypatch, model, SCOPE | {"mode": mode}, "比较餐饮并按预设比例做报告"
        )
        for question, expected in [
            ("", "ready"),
            ("假设去掉那笔支出呢？", "ready"),
            ("再看看 654.79 元", "clarification"),
        ]:
            if question:
                state = follow(client, params, state, question).json()
            preview = state["request"]
            while state["phase"] in {"preview", "running"}:
                state = step(client, state).json()
                assert state["request"] == calls[-1]
                if state["sequence"] == 1:
                    assert calls[-1] == preview
            assert state["phase"] == expected, state["note"]
        assert len(calls) == 9
        assert "321.98" not in str(calls) and "654.79" not in str(calls)
        return calls


@pytest.mark.parametrize("mode", ["summary", "deep"])
def test_entire_wire_including_adaptive_history_errors_and_termination(tmp_path, monkeypatch, mode):
    def trace(scale):
        return conversation(generated(tmp_path, 17, scale), monkeypatch, 17, mode)

    assert trace(1) == trace(7)


def test_inline_answer_changes_locally_but_not_in_followup_payload(tmp_path, monkeypatch):
    def model(body, n):
        inspect_request(body)
        last = json.loads(body["messages"][-1]["content"])
        if n == 1:
            return reply(("get_statistics", {"group": "merchant", "account": "Expenses"}))
        if n == 2:
            return reply(("calculate", {"dataset": last["id"], "operation": "share"}))
        if n == 3:
            top = last["breakdown"][0]
            return reply(text=f"{top['label']}支出{top['amount']}，占{top['share']}。")
        assert "{{m_" in last["previous"][0]["answer"]
        return reply(text="建议按月检查。")

    def trace(factor):
        ledger = generated(tmp_path, 17, factor)
        common_draws(monkeypatch, 17)
        with TestClient(create_app(ledger.settings)) as client:
            scope = SCOPE | {"mode": "deep", "hide_merchant": True, "hide_note": True}
            params, preview, calls = setup_run(client, monkeypatch, model, scope)
            first = run(client, preview)
            answer = first["report"]["turns"][0]["answer"]
            assert "Five dollars" in answer and "{{" not in answer
            assert run(client, follow(client, params, first, "给个建议").json())["phase"] == "ready"
            return calls, answer

    left, text1 = trace(1)
    right, text2 = trace(7)
    assert left == right and text1 != text2


@pytest.mark.parametrize("memo", ["off", "local", "read"])
@pytest.mark.parametrize("hide_merchant", [True, False])
@pytest.mark.parametrize("hide_note", [True, False])
def test_text_inventory(ledger, memo, hide_merchant, hide_note):
    conditions = (
        [[{"field": "transaction_memo", "op": "contains", "word": "私密"}]]
        if memo == "local"
        else None
    )
    scope = Scope(
        **SCOPE,
        mode="deep",
        memo=memo,
        hide_merchant=hide_merchant,
        hide_note=hide_note,
        conditions=conditions,
    )
    catalog = {
        t["function"]["name"]: t["function"]["parameters"] for t in definitions(Book(ledger, scope))
    }
    stats = catalog["get_statistics"]
    fields = stats["properties"]
    groups = set(fields["group"]["enum"])
    assert "query_bql" not in catalog
    if conditions:
        assert set(fields) == set(stats["required"]) == {"group", "condition"}
        assert groups == {"day", "week", "month", "account"}
        assert set(catalog) == set(FIELDS) - {
            "list_accounts",
            "simulate_budget",
            "exclude_expense",
            "expense_share",
        }
        granted = scope.model_copy(update={"compare_period": True})
        comparison = {
            t["function"]["name"]: set(t["function"]["parameters"]["properties"])
            for t in definitions(Book(ledger, granted))
        }
        assert comparison == {
            name: params for name, params in FIELDS.items() if name != "list_accounts"
        } | {"get_statistics": {"group", "condition"}, "exclude_expense": {"dataset"}}
        return
    assert groups == variants("Basic", "Group") - ({"narration"} if hide_note else set()) - (
        {"transaction_memo", "posting_memo"} if memo == "off" else set()
    )
    allowed = groups & variants("Basic", "TextField")
    if hide_merchant:
        allowed.discard("merchant")
    assert set(fields) == {"month", "group", "account", "merchant"} | (
        {"filters"} if allowed else set()
    )
    if allowed:
        term = fields["filters"]["items"]["items"]["properties"]
        assert set(term["field"]["enum"]) == allowed
        assert set(term["op"]["enum"]) == variants("Basic", "TextOp")
