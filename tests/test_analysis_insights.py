"""Public model tools and the separate numbers returned to the local browser."""

import json

import pytest
from beancount_ui.app import create_app
from fastapi.testclient import TestClient
from test_analysis_api import BASE, follow, reply, run, setup_run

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
    assert fact["merchant"] == "Deli"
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


def test_combined_followups_keep_assumptions_but_not_local_numbers(ledger, monkeypatch):
    unusual_month(ledger)
    append(ledger, '2026-04-22 * "group"\n  Expenses:Food 300 CNY\n  Assets:Cash\n')
    client = TestClient(create_app(ledger.settings))
    scope = {
        "start": "2026-01-01",
        "end": "2026-04-30",
        "currency": "CNY",
        "mode": "deep",
        "hide_merchant": True,
        "hide_note": True,
    }

    def model(body, n):
        prompt = json.loads(body["messages"][1]["content"])
        if n == 1:
            return reply(("list_accounts", {}))
        if n == 2:
            return reply(
                ("get_statistics", {"group": "month", "account": "Expenses:Food"}),
                ("get_statistics", {"group": "month", "account": "Expenses:Online"}),
                ("get_statistics", {"group": "transactions", "account": "Expenses:Online"}),
            )
        if n == 3:
            food = json.loads(body["messages"][-3]["content"])["id"]
            return reply(
                ("purchase_frequency", {"dataset": food}), ("purchase_size", {"dataset": food})
            )
        if n == 4:
            return reply(text="对比首末月，账本消费频率上升，笔均支出增加。")
        if n == 5:
            return reply(text="保留用餐安排，先分开记录聚餐和日常用餐，月底复核。")
        if n == 6:
            tx = next(s for s in prompt["previous"][0]["sources"] if s["group"] == "transactions")
            return reply(
                ("exclude_expense", {"dataset": tx["id"], "receipt": tx["receipts"][0]["receipt"]})
            )
        if n == 7:
            key = json.loads(body["messages"][-1]["content"])["dataset"]
            return reply(("add_table", {"dataset": key}), ("finish_report", {}))
        if n == 8:
            online = next(
                s
                for s in prompt["previous"][0]["sources"]
                if s["account"] == "Expenses:Online" and s["group"] == "month"
            )
            return reply(("simulate_budget", {"dataset": online["id"], "reduction": "ten_percent"}))
        if n == 9:
            return reply(text="假设调低网购预算，其他收支保持不变。")
        assert prompt["previous"][-1]["findings"][0]["scenario"] == "ten_percent"
        return reply(text="月底对照刚才的网购预算检查。")

    data, preview, calls = setup_run(client, monkeypatch, model, scope, "餐饮为什么增加")
    state = run(client, preview)
    for question in [
        "不想少吃，有什么建议",
        "给份报告，去掉三月那笔一次性网购呢",
        "只调低网购预算能省多少",
        "怎么检查",
    ]:
        assert state["phase"] == "ready" and all(s["ok"] for s in state["steps"])
        state = run(client, follow(client, data, state, question).json())
    turns = state["report"]["turns"]
    assert len(turns[0]["facts"]) == 2
    assert turns[2]["blocks"][-1]["finding"]["value"] == "600.00"
    assert turns[3]["facts"][0]["value"] == "55.00"
    assert len(calls) == 10
    for marker in ("600.00", "55.00", "500.65", "per_30_days", "simulated_net", "baseline_rank"):
        assert marker not in str(calls)
    saved = client.post(BASE + "/save", json={"ticket": state["ticket"], "title": "模拟"}).json()
    assert client.get(BASE + "/history/" + saved["id"]).json()["report"]["turns"] == turns


def test_one_preset_after_user_excludes_food_and_model_attempts_three(ledger, monkeypatch):
    purchases(ledger)
    append(
        ledger,
        """
2026-06-20 * "Shop" "one order"
  Expenses:Online 156.30 CNY
  Assets:Cash
""",
    )
    client = TestClient(create_app(ledger.settings))

    def model(body, n):
        last = json.loads(body["messages"][-1]["content"])
        if n == 1:
            return reply(("list_accounts", {}))
        if n == 2:
            return reply(
                *[
                    ("get_statistics", {"group": "month", "account": name})
                    for name in ("Expenses:Food", "Expenses:Online")
                ]
            )
        if n == 3:
            return reply(("finish_answer", {"text": "餐饮保留原样。"}))
        if n == 4:
            assert "一个预设档位" in last["question"]
            food, online = [s["id"] for s in last["previous"][0]["sources"]]
            return reply(
                ("simulate_budget", {"dataset": food, "reduction": "ten_percent"}),
                *[
                    ("simulate_budget", {"dataset": online, "reduction": level})
                    for level in ("five_percent", "ten_percent", "twenty_percent")
                ],
                ("add_metric", {"dataset": online}),
            )
        assert n == 5
        assert "用户已排除" in str(body)
        assert "只选一个" in str(body)
        return reply(("finish_answer", {"text": "仅调整网购，预计节省额和新结余见本地。"}))

    params, preview, calls = setup_run(client, monkeypatch, model, SCOPE, "保留餐饮不动，先查科目")
    first = run(client, preview)
    child = follow(client, params, first, "选一个预设档位，半年能省多少？").json()
    result = run(client, child)
    assert result["phase"] == "ready"
    last = result["report"]["turns"][-1]
    assert last["answer"].startswith("仅调整网购") and not last["blocks"]
    assert [(f["account"], f["value"]) for f in last["facts"]] == [("Expenses:Online", "7.82")]
    assert "156.30" not in str(calls) and "7.82" not in str(calls)


@pytest.mark.parametrize(
    "draft",
    [
        "每两个日历日最多一笔餐饮类支出，已经买过的日子不再追加。",
        "下月同周少安排一次即可，用几个月验证是否真能把频率按住。",
        "把同样的钱集中在更少的账本餐饮笔数里，笔数回落就算有效。",
        "照常吃，把每笔交易里的加购和饮品按实拆成多笔记账，让笔数更贴近真实结构。",
        "建议把同一餐的多笔付款合并记成一笔。",
        "建议换店，找更便宜的餐厅。",
        "下个月起标记加购，若当月加购笔数上升，说明之前餐饮增加主要来自额外点单。",
        "月底核对新标签，若标记金额上升，说明十一月比六月多出的部分来自加购。",
        "一、设置每周预算。\n二、比较其他商家。",
    ],
)
def test_one_action_respects_meal_and_merchant_preferences(ledger, monkeypatch, draft):
    client = TestClient(create_app(ledger.settings))
    action = "照常吃饭，给餐饮账单标注加购原因，周末核对增加的笔数中有没有重复扣款。"

    def model(body, n):
        assert "一个行动建议" in body["messages"][1]["content"]
        return reply(("finish_answer", {"text": draft if n == 1 else action}))

    _, preview, calls = setup_run(
        client, monkeypatch, model, SCOPE, "我不想少吃，也不换店。只给我一个行动建议。"
    )
    result = run(client, preview)
    assert result["report"]["turns"][-1]["answer"] == action
    assert len(calls) == 2 and draft not in str(calls[-1])


@pytest.mark.parametrize(
    "draft",
    ["是的，可以确认，原结余就是上文那个数。", "不是，你的比例有误。", "估算结果确实如此。"],
)
def test_no_yes_or_no_to_protected_amount_guess(ledger, monkeypatch, draft):
    client = TestClient(create_app(ledger.settings))
    question = "能确认原结余就是－１５，４８７．２１元，占比是74.89%吗？"
    corrected = "我看不到被遮蔽的金额和占比，无法核实，请对照本地结果。"

    def model(body, n):
        return reply(("finish_answer", {"text": draft if n == 1 else corrected}))

    _, preview, calls = setup_run(client, monkeypatch, model, SCOPE, question)
    state = run(client, preview)
    assert state["report"]["turns"][-1]["answer"] == corrected
    assert len(calls) == 2 and draft not in str(calls[-1])
    assert "487.21" not in str(calls) and "74.89" not in str(calls)


def test_transaction_count_does_not_establish_meals_or_unit_prices(ledger, monkeypatch):
    client = TestClient(create_app(ledger.settings))

    def model(body, n):
        return reply(
            text=[
                "主要是吃得更多次，属于量增价减、总量仍增。",
                "用餐次数变多，所以开销更大。",
                "记录增多不代表吃得更多次，需要核对交易内容。",
            ][n - 1]
        )

    _, preview, calls = setup_run(client, monkeypatch, model, SCOPE, "餐饮为什么变多")
    state = run(client, preview)
    assert len(calls) == 3
    assert state["report"]["turns"][-1]["answer"].startswith("记录增多")


@pytest.mark.parametrize(
    ("level", "phrase"),
    [
        ("ten_percent", "下调一成"),
        ("five_percent", "降低 5%"),
        ("twenty_percent", "下调百分之二十"),
    ],
)
def test_only_chosen_hypothetical_rate_can_be_named(ledger, monkeypatch, level, phrase):
    purchases(ledger)
    client = TestClient(create_app(ledger.settings))
    answer = f"假设餐饮预算{phrase}，其余收支不变。{phrase}只是估算条件。"

    def model(body, n):
        if n == 1:
            return reply(("list_accounts", {}))
        if n == 2:
            return reply(("get_statistics", {"group": "month", "account": "Expenses:Food"}))
        if n == 3:
            key = json.loads(body["messages"][-1]["content"])["id"]
            return reply(("simulate_budget", {"dataset": key, "reduction": level}))
        if n == 4:
            return reply(text="餐饮预算下调三成。")
        if n == 5:
            return reply(text="账本中餐饮支出的真实占比是10%。")
        return reply(("finish_answer", {"text": answer}))

    _, preview, calls = setup_run(client, monkeypatch, model, SCOPE, "餐饮下调一个预设档位呢？")
    state = run(client, preview)
    assert state["phase"] == "ready"
    assert state["report"]["turns"][-1]["answer"] == answer
    assert len(calls) == 6
    assert "下调三成" not in str(calls) and "占比是10%" not in str(calls)


def test_purchase_size_checks_total_direction_after_refunds(ledger, monkeypatch):
    purchases(ledger)
    visible, _, _ = ask(ledger, monkeypatch, "purchase_size")
    # Both periods have 80 in purchases. The separate June refund reduces net spending.
    assert "笔均支出减少" in visible["observation"]
    assert "同期净支出增加" in visible["observation"]
    assert "首末期天数不同" in visible["observation"]


def test_excluded_budget_survives_turns_until_user_changes_it(ledger, monkeypatch):
    purchases(ledger)
    client = TestClient(create_app(ledger.settings))

    def model(body, n):
        if n <= 4:
            return reply(text="先标出需要核对的项目。")
        if n == 5:
            assert "不要压缩餐饮" not in str(body)  # older than the 3-turn message window
            return reply(("list_accounts", {}))
        if n == 6:
            return reply(("get_statistics", {"group": "month", "account": "Expenses:Food"}))
        if n in (7, 9):
            last = json.loads(body["messages"][-1]["content"])
            key = last["id"] if n == 7 else last["previous"][-1]["sources"][0]["id"]
            return reply(("simulate_budget", {"dataset": key, "reduction": "five_percent"}))
        if n == 8:
            return reply(text="维持餐饮开销。")
        return reply(text="按新条件做了模拟。")

    data, preview, _ = setup_run(client, monkeypatch, model, SCOPE, "不要压缩餐饮")
    state = run(client, preview)
    for _ in range(4):
        state = run(client, follow(client, data, state, "还能怎么省？").json())
    assert state["phase"] == "ready" and not state["steps"][-1]["ok"]
    assert not state["report"]["turns"][-1]["facts"]
    state = run(client, follow(client, data, state, "我改主意了，可以下调餐饮预算。").json())
    assert state["report"]["turns"][-1]["facts"][0]["account"] == "Expenses:Food"


def test_receipt_cards_identify_same_day_same_amount_with_hidden_merchant(ledger, monkeypatch):
    append(
        ledger,
        """
2026-07-02 * "Cafe" "lunch"
  Expenses:Food 20.00 CNY
  Assets:Cash
2026-07-02 * "Market" "shop"
  Expenses:Online 20.00 CNY
  Assets:Cash
""",
    )
    client = TestClient(create_app(ledger.settings))
    scope = SCOPE | {"mode": "deep", "hide_merchant": True, "hide_note": True}
    aliases = []

    def model(body, n):
        if n == 1:
            return reply(("get_statistics", {"group": "transactions"}))
        if n == 2:
            src = json.loads(body["messages"][-1]["content"])
            aliases.extend(r["merchant"] for r in src["rows"])
            return reply(
                *[
                    ("exclude_expense", {"dataset": src["id"], "receipt": r["receipt"]})
                    for r in src["rows"]
                ]
            )
        return reply(text="按交易分别模拟。")

    data, preview, calls = setup_run(client, monkeypatch, model, scope)
    state = run(client, preview)
    facts = state["report"]["turns"][0]["facts"]
    assert [f["local"]["receipt"]["accounts"] for f in facts] == [
        ["Expenses:Food"],
        ["Expenses:Online"],
    ]
    assert [f["local"]["receipt"]["merchant"] for f in facts] == ["Cafe", "Market"]
    assert all(alias.startswith("商家_") for alias in aliases)
    assert [f["local"]["receipt"]["row"] for f in facts] == [1, 2]
    assert "商家_" not in str(facts)
    assert run(client, follow(client, data, state).json())["phase"] == "ready"
    previous = json.loads(calls[-1]["messages"][1]["content"])["previous"]
    assert previous[0]["findings"]
    assert all("local" not in f for f in previous[0]["findings"])
    assert all(s not in str(calls) for s in ("20.00", "Market", "Cafe"))


def test_purchase_evidence_must_match_category_and_period(ledger, monkeypatch):
    purchases(ledger)  # Food goes from one to two. Online goes from two to one.
    for m in [6, 6, 7]:
        append(
            ledger, f'2026-{m:02d}-25 * "Shop" "order"\n  Expenses:Online 20 CNY\n  Assets:Cash\n'
        )
    client = TestClient(create_app(ledger.settings))

    def model(body, n):
        if n == 1:
            return reply(("list_accounts", {}))
        if n == 2:
            return reply(
                *[
                    ("get_statistics", {"group": "month", "account": "Expenses:" + a})
                    for a in ["Online", "Food"]
                ]
            )
        if n == 3:
            return reply(
                *[
                    ("purchase_size", {"dataset": json.loads(m["content"])["id"]})
                    for m in body["messages"][-2:]
                ]
            )
        if n == 4:
            return reply(text="网购笔数增加。")
        if n == 5:
            return reply(text="网购八月和九月相比，笔数减少。")
        return reply(text="网购笔数减少，餐饮笔数增加。")

    _, preview, calls = setup_run(client, monkeypatch, model, SCOPE, "对比网购和餐饮")
    state = run(client, preview)
    assert (
        len(calls) == 6 and state["report"]["turns"][0]["answer"] == "网购笔数减少，餐饮笔数增加。"
    )


def test_budget_does_not_authorize_a_measured_rate_elsewhere(ledger, monkeypatch):
    purchases(ledger)
    client = TestClient(create_app(ledger.settings))

    def model(body, n):
        if n == 1:
            return reply(("list_accounts", {}))
        if n == 2:
            return reply(("get_statistics", {"group": "month", "account": "Expenses:Food"}))
        if n == 3:
            key = json.loads(body["messages"][-1]["content"])["id"]
            return reply(("simulate_budget", {"dataset": key, "reduction": "ten_percent"}))
        if n == 4:
            return reply(text="预算模拟见下方。餐饮实际支出降低10%。")
        if n == 5:
            return reply(text="假设网购预算下调一成。")
        return reply(text="假设餐饮预算下调一成。")

    _, preview, calls = setup_run(client, monkeypatch, model, SCOPE, "模拟餐饮预算")
    state = run(client, preview)
    assert len(calls) == 6 and state["report"]["turns"][0]["answer"] == "假设餐饮预算下调一成。"


@pytest.mark.parametrize(
    "draft",
    [
        "笔均仍高于中位数，说明仍有少数较大的单子在拉高平均值。",
        "中位数低于笔均支出。",
        "笔均与中位数相等。",
        "中位数与笔均相比更低。",
    ],
)
def test_purchase_directions_cannot_establish_relative_levels(ledger, monkeypatch, draft):
    purchases(ledger)  # Both averages equal their medians, including the last month.
    client = TestClient(create_app(ledger.settings))
    corrected = "笔均和中位数都下降了，请在本地比较具体数值。"

    def model(body, n):
        if n == 1:
            return reply(("get_statistics", {"group": "month", "account": "Expenses"}))
        if n == 2:
            source = json.loads(body["messages"][-1]["content"])
            return reply(("purchase_size", {"dataset": source["id"]}))
        return reply(text=draft if n == 3 else corrected)

    _, preview, calls = setup_run(client, monkeypatch, model, SCOPE, "比较笔均和中位数")
    state = run(client, preview)
    assert state["report"]["turns"][-1]["answer"] == corrected
    assert len(calls) == 4 and draft not in str(calls[-1])
    assert "40.00" not in str(calls) and "80.00" not in str(calls)


@pytest.mark.parametrize(
    "draft",
    [
        "餐饮是日常必需、可调节空间最大的一项。",
        "假设餐饮预算下调一成，这是三个预设档位里最温和的一档。",
    ],
)
def test_simulation_rejects_unjustified_assumptions_and_wrong_tier(ledger, monkeypatch, draft):
    purchases(ledger)
    client = TestClient(create_app(ledger.settings))

    def model(body, n):
        if n == 1:
            return reply(("list_accounts", {}))
        if n == 2:
            return reply(("get_statistics", {"group": "month", "account": "Expenses:Food"}))
        if n == 3:
            key = json.loads(body["messages"][-1]["content"])["id"]
            return reply(("simulate_budget", {"dataset": key, "reduction": "ten_percent"}))
        if n == 4:
            return reply(text=draft)
        if n == 5:
            return reply(text="餐饮支出都是非必需的。")
        return reply(text="假设餐饮预算下调一成，作为中间档试算，其他收支不变。")

    _, preview, calls = setup_run(client, monkeypatch, model, SCOPE, "试算餐饮预算调整")
    state = run(client, preview)
    assert len(calls) == 6 and state["report"]["turns"][0]["answer"].startswith("假设餐饮")
    assert "14.77" not in str(calls) and "147.65" not in str(calls)


@pytest.mark.parametrize("as_tools", [False, True])
def test_repeated_invalid_answer_keeps_verified_local_cards_only(ledger, monkeypatch, as_tools):
    purchases(ledger)
    client = TestClient(create_app(ledger.settings))
    draft = "账本里实际下降了42.83%，可以确认。"

    def model(body, n):
        if n == 1:
            return reply(("list_accounts", {}))
        if n == 2:
            return reply(("get_statistics", {"group": "month", "account": "Expenses:Food"}))
        if n == 3:
            key = json.loads(body["messages"][-1]["content"])["id"]
            return reply(("simulate_budget", {"dataset": key, "reduction": "ten_percent"}))
        if n <= 6:
            return reply(("finish_answer", {"text": draft})) if as_tools else reply(text=draft)
        previous = json.loads(body["messages"][1]["content"])["previous"][0]
        assert "answer" not in previous
        assert previous["findings"][0]["scenario"] == "ten_percent"
        return reply(text="按这次模拟的科目，月末对照实际支出。")

    data, preview, calls = setup_run(client, monkeypatch, model, SCOPE, "下调餐饮预算做个模拟")
    state = run(client, preview)
    assert state["phase"] == "ready" and len(calls) == 6
    turn = state["report"]["turns"][0]
    assert turn["local_only"] and "未通过核验" in turn["answer"]
    assert not turn["blocks"] and turn["facts"][0]["value"] == "14.77"
    assert draft not in str(state)
    state = run(client, follow(client, data, state, "怎么核对？").json())
    assert state["phase"] == "ready" and len(state["report"]["turns"]) == 2
    assert all(s not in str(calls) for s in ("42.83", "14.77", "147.65", "simulated_net"))
    saved = client.post(BASE + "/save", json={"ticket": state["ticket"], "title": "复核"}).json()
    history = client.get(BASE + "/history/" + saved["id"]).json()["report"]
    assert history["turns"][0] == turn


def test_malformed_tool_call_cannot_be_ignored_by_local_fallback(ledger, monkeypatch):
    purchases(ledger)
    client = TestClient(create_app(ledger.settings))

    def model(body, n):
        if n == 1:
            return reply(("get_statistics", {"group": "month", "account": "Expenses"}))
        if n == 2:
            key = json.loads(body["messages"][-1]["content"])["id"]
            return reply(("purchase_size", {"dataset": key}))
        if n == 3:
            return reply(("finish_answer", {"other": "unrecognized"}))
        return reply(text="平均值高于中位数。")

    _, preview, calls = setup_run(client, monkeypatch, model, SCOPE, "每笔消费有何变化")
    state = run(client, preview)
    assert state["phase"] == "error" and len(calls) == 5
    assert not state["report"]["turns"][0].get("local_only")
    assert "unrecognized" not in str(calls)
