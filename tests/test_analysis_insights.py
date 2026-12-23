"""Public model tools and the separate numbers returned to the local browser."""

import json

import pytest
from beancount_ui.app import create_app
from fastapi.testclient import TestClient
from test_analysis_api import reply, run, setup_run

SCOPE = {"start": "2026-06-16", "end": "2026-07-31", "currency": "CNY"}


def append(ledger, text):
    with (ledger.settings.ledger_dir / "txs/2026/08.bean").open("a", encoding="utf-8") as out:
        out.write("\n" + text)


def purchases(ledger):
    append(
        ledger,
        """
2026-06-19 * "Deli" "split receipt"
  Expenses:Food 20.25 CNY
  Expenses:Food 59.75 CNY
  Assets:Cash

2026-06-20 * "Deli" "refund"
  Expenses:Food -12.35 CNY
  Assets:Cash

2026-06-20 * "transfer"
  Assets:Bank 50 CNY
  Assets:Cash

2026-07-02 * "Deli" "same day"
  Expenses:Food 40 CNY
  Assets:Cash

2026-07-02 * "Deli" "same day"
  Expenses:Food 40 CNY
  Assets:Cash
""",
    )


def ask(ledger, monkeypatch, name, *, scope=SCOPE, query=None, params=None):
    client = TestClient(create_app(ledger.settings))
    visible = []

    def model(body, n):
        if n == 1:
            group = query or {"group": "month", "account": "Expenses"}
            return reply(("get_statistics", group))
        result = json.loads(body["messages"][-1]["content"])
        if n == 2:
            return reply((name, {"dataset": result["id"], **(params or {})}))
        visible.append(result)
        return reply(text="请按选定范围核对本地结果。")

    _, preview, calls = setup_run(client, monkeypatch, model, scope)
    state = run(client, preview)
    assert state["phase"] == "ready", state["note"]
    assert len(calls) == 3
    return visible[0], state["report"]["turns"][-1]["facts"][0], str(calls)


def test_frequency_counts_receipts_and_adjusts_for_partial_month(ledger, monkeypatch):
    purchases(ledger)
    visible, fact, wire = ask(ledger, monkeypatch, "purchase_frequency")
    assert visible["observation"] == "首末期消费笔数增加，按天折算频率减少，含非完整时段"
    assert visible["labels"] == ["2026-06", "2026-07"]
    assert fact["local"]["periods"] == [
        {"start": "2026-06-16", "end": "2026-06-30", "count": 1, "per_30_days": "2.00"},
        {"start": "2026-07-01", "end": "2026-07-31", "count": 2, "per_30_days": "1.94"},
    ]
    for secret in ("20.25", "59.75", "12.35", "Deli", "per_30_days", "1.94"):
        assert secret not in wire


def test_frequency_empty_period_does_not_claim_people_stopped_buying(ledger, monkeypatch):
    purchases(ledger)
    visible, fact, _ = ask(
        ledger, monkeypatch, "purchase_frequency", scope=SCOPE | {"end": "2026-08-31"}
    )
    assert "无法比较" in visible["observation"]
    assert fact["local"]["periods"][-1]["count"] == 0


def test_frequency_respects_deep_merchant_alias(ledger, monkeypatch):
    purchases(ledger)
    append(
        ledger,
        """
2026-07-15 * "Other" "another store"
  Expenses:Food 80 CNY
  Assets:Cash
""",
    )
    client = TestClient(create_app(ledger.settings))

    def model(body, n):
        if n == 1:
            return reply(("get_statistics", {"group": "merchant"}))
        result = json.loads(body["messages"][-1]["content"])
        if n == 2:
            alias = result["rows"][0]["label"]
            return reply(("get_statistics", {"group": "month", "merchant": alias}))
        if n == 3:
            return reply(("purchase_frequency", {"dataset": result["id"]}))
        return reply(text="请对照所选商家的变化。")

    scope = SCOPE | {"mode": "deep", "hide_merchant": True, "hide_note": True}
    _, preview, calls = setup_run(client, monkeypatch, model, scope)
    fact = run(client, preview)["report"]["turns"][0]["facts"][0]
    assert fact["merchant"].startswith("商家_")
    assert [row["count"] for row in fact["local"]["periods"]] == [1, 2]
    assert "Deli" not in str(calls) and "Other" not in str(calls)


@pytest.mark.parametrize(
    "end_values,counts,means,medians,local",
    [
        ([10, 10, 10], "增加", "持平", "持平", ("10.00", "10.00")),
        ([15, 25], "持平", "增加", "增加", ("20.00", "20.00")),
        ([10, 10, 10000], "增加", "增加", "持平", ("3340.00", "10.00")),
        ([9, 11], "持平", "持平", "持平", ("10.00", "10.00")),
        ([0, -25], None, None, None, (None, None)),
    ],
)
def test_purchase_size_is_per_receipt_not_unit_price(
    ledger, monkeypatch, end_values, counts, means, medians, local
):
    for month, values in [("06", [9, 11]), ("07", end_values)]:
        for amount in values:
            append(
                ledger, f'2026-{month}-25 * "sale"\n  Expenses:Food {amount} CNY\n  Assets:Cash\n'
            )
    visible, fact, wire = ask(ledger, monkeypatch, "purchase_size")
    last = fact["local"]["periods"][-1]
    assert (last["mean"], last["median"]) == local
    observation = visible["observation"]
    if counts:
        assert f"消费笔数{counts}" in observation
        assert f"笔均支出{means}" in observation
        assert f"中位数{medians}" in observation
    else:
        assert "无法比较" in observation
    assert "单价" not in observation
    assert "3340.00" not in wire and "per_30_days" not in wire


def test_budget_keeps_other_expenses_and_income_and_never_returns_numbers(ledger, monkeypatch):
    purchases(ledger)
    append(
        ledger,
        """
2026-07-20 * "Shop" "bill"
  Expenses:Online 100 CNY
  Assets:Cash

2026-07-21 * "salary"
  Income:Salary -200 CNY
  Assets:Bank
""",
    )
    client = TestClient(create_app(ledger.settings))

    def model(body, n):
        if n == 1:
            return reply(("list_accounts", {}))
        if n == 2:
            return reply(("get_statistics", {"group": "month", "account": "Expenses:Food"}))
        if n == 3:
            source = json.loads(body["messages"][-1]["content"])
            return reply(
                *[
                    ("simulate_budget", {"dataset": source["id"], "reduction": level})
                    for level in ["ten_percent", "twenty_percent"]
                ]
            )
        return reply(text="本地结果对比了餐饮预算方案，其他收支保持不变。")

    _, preview, calls = setup_run(client, monkeypatch, model, SCOPE, "不要动网购，只调整餐饮")
    state = run(client, preview)
    assert state["phase"] == "ready"
    facts = state["report"]["turns"][0]["facts"]
    assert [f["value"] for f in facts] == ["14.77", "29.53"]
    assert facts[0]["local"] == {
        "start": "2026-06-16",
        "end": "2026-07-31",
        "reduction": 10,
        "expense": "147.65",
        "baseline_net": "-47.65",
        "simulated_net": "-32.88",
    }
    assert facts[1]["local"]["simulated_net"] == "-18.12"
    for marker in ("147.65", "14.77", "29.53", "-47.65", "-32.88", "simulated_net"):
        assert marker not in str(calls)


@pytest.mark.parametrize(
    ("question", "reduction"),
    [("不要压缩餐饮和手机费", "five_percent"), ("预算", "13.57"), ("预算", "90_percent")],
)
def test_budget_rejects_excluded_category_and_arbitrary_rates(
    ledger, monkeypatch, question, reduction
):
    purchases(ledger)
    client = TestClient(create_app(ledger.settings))

    def model(body, n):
        if n == 1:
            return reply(("list_accounts", {}))
        if n == 2:
            return reply(("get_statistics", {"group": "month", "account": "Expenses:Food"}))
        if n == 3:
            source = json.loads(body["messages"][-1]["content"])
            return reply(("simulate_budget", {"dataset": source["id"], "reduction": reduction}))
        return reply(text="请改用已授权的其他类别。")

    _, preview, calls = setup_run(client, monkeypatch, model, SCOPE, question)
    state = run(client, preview)
    assert not state["steps"][2]["ok"]
    assert not state["report"]["turns"][0]["facts"]
    assert "13.57" not in str(calls) and "90_percent" not in str(calls)


def test_no_budget_for_refund_only_category(ledger, monkeypatch):
    append(ledger, '2026-06-19 * "refund"\n  Expenses:Food -12.35 CNY\n  Assets:Cash\n')
    client = TestClient(create_app(ledger.settings))

    def model(body, n):
        if n == 1:
            return reply(("list_accounts", {}))
        if n == 2:
            return reply(("get_statistics", {"group": "month", "account": "Expenses:Food"}))
        if n == 3:
            source = json.loads(body["messages"][-1]["content"])
            return reply(("simulate_budget", {"dataset": source["id"], "reduction": "ten_percent"}))
        return reply(text="所选期间没有可调减的支出。")

    _, preview, _ = setup_run(client, monkeypatch, model, SCOPE)
    fact = run(client, preview)["report"]["turns"][0]["facts"][0]
    assert "无法模拟" in fact["observation"] and fact["local"] is None
