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


def unusual_month(ledger, extra=0):
    for month in range(1, 5):
        append(
            ledger,
            f"""
2026-{month:02d}-02 * "salary"
  Income:Salary -1000 CNY
  Assets:Bank
2026-{month:02d}-03 * "lunch"
  Expenses:Food 100 CNY
  Assets:Cash
""",
        )
    append(
        ledger,
        f"""
2026-03-05 * "Shop" "split order"
  Expenses:Online 500.65 CNY
  Expenses:Online 99.35 CNY
  Assets:Cash
2026-03-06 * "Shop" "refund"
  Expenses:Online -50 CNY
  Assets:Cash
2026-03-07 * "other"
  Expenses:Food {extra} CNY
  Assets:Cash
""",
    )


@pytest.mark.parametrize(
    "deep,extra,amount,after,flag",
    [
        (False, 0, "550.00", "900.00", False),
        (True, 0, "600.00", "950.00", False),
        (True, 400, "600.00", "550.00", True),
    ],
)
def test_counterfactual_recomputes_net_rank_and_anomaly_without_writing(
    ledger, monkeypatch, deep, extra, amount, after, flag
):
    unusual_month(ledger, extra)
    path = ledger.settings.ledger_dir / "txs/2026/08.bean"
    before = path.read_bytes()
    client = TestClient(create_app(ledger.settings))

    def model(body, n):
        if n == 1:
            return reply(("list_accounts", {}))
        if n == 2:
            return reply(
                (
                    "get_statistics",
                    {
                        "group": "transactions" if deep else "month",
                        "account": "Expenses:Online",
                    },
                )
            )
        if n == 3:
            source = json.loads(body["messages"][-1]["content"])
            if deep:
                rows = source["rows"]
                assert rows[0]["receipt"] == rows[1]["receipt"] != rows[2]["receipt"]
                select = {"receipt": rows[0]["receipt"]}
            else:
                assert "receipt" not in str(source)
                select = {"month": "2026-03"}
            return reply(("exclude_expense", {"dataset": source["id"], **select}))
        return reply(text="这是假设排除后的结余对比。")

    scope = {
        "start": "2026-01-01",
        "end": "2026-04-30",
        "currency": "CNY",
        "mode": "deep" if deep else "summary",
        "hide_note": True,
        "hide_merchant": True,
    }
    _, preview, calls = setup_run(
        client, monkeypatch, model, scope, "三月那笔网购是一次性的，去掉呢"
    )
    state = run(client, preview)
    assert state["phase"] == "ready", state["note"]
    fact = state["report"]["turns"][0]["facts"][0]
    assert fact["value"] == amount
    details = fact["local"]
    assert details["selection"] == ("receipt" if deep else "category")
    assert details["user_mentioned_once"] is True
    assert details["simulated_net"] == after
    assert details["baseline_anomaly"] is True and details["simulated_anomaly"] == flag
    assert details["baseline_rank"] == 4
    assert details["simulated_rank"] == (4 if flag else 1)
    assert path.read_bytes() == before
    for value in ("Shop", "split order", "500.65", "99.35", amount, after, "baseline_rank"):
        assert value not in str(calls)


def test_exclusion_does_not_expand_a_receipt_to_a_whole_category(ledger, monkeypatch):
    unusual_month(ledger)
    client = TestClient(create_app(ledger.settings))
    scope = {"start": "2026-02-01", "end": "2026-03-31", "currency": "CNY", "mode": "deep"}

    def model(body, n):
        if n == 1:
            return reply(("list_accounts", {}))
        if n == 2:
            return reply(
                ("get_statistics", {"group": "transactions", "account": "Expenses:Online"})
            )
        if n == 3:
            source = json.loads(body["messages"][-1]["content"])
            default = {"dataset": source["id"], "month": "2026-03"}
            return reply(
                ("exclude_expense", default),
                ("exclude_expense", default | {"receipt": "tx_expireda"}),
                ("exclude_expense", default | {"receipt": source["rows"][0]["receipt"]}),
            )
        return reply(text="仅按该笔模拟，月份不足以判断是否异常。")

    _, preview, calls = setup_run(client, monkeypatch, model, scope)
    result = run(client, preview)
    assert [s["ok"] for s in result["steps"][2:5]] == [False, False, True]
    (fact,) = result["report"]["turns"][0]["facts"]
    assert fact["local"]["simulated_anomaly"] is None
    assert fact["local"]["user_mentioned_once"] is False
    assert "tx_expireda" not in str(calls)


def test_summary_exclusion_cannot_select_a_receipt(ledger, monkeypatch):
    purchases(ledger)
    client = TestClient(create_app(ledger.settings))

    def model(body, n):
        if n == 1:
            schema = next(
                t["function"] for t in body["tools"] if t["function"]["name"] == "exclude_expense"
            )
            assert "receipt" not in schema["parameters"]["properties"]
            return reply(("get_statistics", {"group": "month"}))
        if n == 2:
            source = json.loads(body["messages"][-1]["content"])
            return reply(("exclude_expense", {"dataset": source["id"], "receipt": "tx_expireda"}))
        return reply(text="单笔模拟需要深度分析。")

    _, preview, calls = setup_run(client, monkeypatch, model, SCOPE)
    state = run(client, preview)
    assert not state["steps"][1]["ok"]
    assert "tx_expireda" not in str(calls)
