"""Receipt and posting text conditions on the same authorized income/expense snapshot."""

import pytest
from beancount_ui.analysis.insights import purchases
from beancount_ui.analysis.queries import Book, Query
from beancount_ui.analysis.scope import Scope

MONTH = dict(start="2026-08-01", end="2026-08-31", currency="CNY", mode="deep")
ORDERS = """
2026-08-01 * "淘宝" "88VIP每日红包"
  memo: "家庭采购"
  Expenses:Online 15.80 CNY
    memo: "抽纸"
  Expenses:Food 12.50 CNY
    memo: "牛奶500ml"
  Expenses:Food 7.50 CNY
    memo: "酸奶"
  Assets:Cash
    memo: "付款秘密"
2026-08-02 * "淘宝" "电器"
  memo: "家庭采购"
  Expenses:Online 80.00 CNY
    memo: "酸奶机"
  Assets:Cash
2026-08-03 * "淘宝" "退款"
  memo: "售后"
  Expenses:Food -2.00 CNY
    memo: "牛奶500ml"
  Assets:Cash
2026-08-04 * "超市" "食材"
  memo: "牛奶"
  Expenses:Food 6.00 CNY
    memo: "面包"
  Assets:Cash
"""


@pytest.fixture
def orders(ledger):
    with (ledger.settings.ledger_dir / "txs/2026/08.bean").open("a", encoding="utf-8") as f:
        f.write(ORDERS)
    return ledger


def term(word, field="posting_memo", op="contains"):
    return dict(field=field, op=op, word=word)


DAIRY = [
    [term("淘宝", "merchant", "equals")],
    [term("牛奶"), term("酸奶")],
    [term("酸奶机", op="excludes")],
]


def test_dairy(orders):
    book = Book(orders, Scope(**MONTH, memo="read"))
    data = book.query(Query(group="month", filters=DAIRY))
    assert data.rows[0]["expenses"] == "18.00"
    finding = purchases(book, data, "purchase_size")
    assert finding.local.periods[0]["count"] == 1
    assert finding.local.periods[0]["mean"] == "20.00"


@pytest.mark.parametrize(
    ("filters", "total"),
    [
        ([[term("88vip", "narration")]], "35.80"),
        ([[term("家庭采购", "transaction_memo", "equals")]], "115.80"),
        ([[term("牛奶", "transaction_memo", "equals")]], "6.00"),
        ([[term("牛奶")]], "10.50"),
        ([[term("牛奶")], [term("酸奶")]], None),
        ([[term("牛奶"), term("500ML")]], "10.50"),
        ([[term("牛奶", op="starts_with")]], "10.50"),
        ([[term("ML", op="ends_with")]], "10.50"),
        ([[term("面包|酸奶", op="in")]], "13.50"),
        ([[term("牛奶|面包", op="any_contains")]], "16.50"),
        ([[term("", op="is_empty")]], None),
        ([[term("付款秘密")]], None),
        ([[term(".*")]], None),
        ([[term("淘宝", "merchant")], [term("采购", "transaction_memo")]], "115.80"),
    ],
)
def test_text_totals(orders, filters, total):
    book = Book(orders, Scope(**MONTH, memo="read"))
    rows = book.query(Query(group="month", filters=filters)).rows
    assert (rows[0]["expenses"] if rows else None) == total


@pytest.mark.parametrize(
    "bad",
    [
        [],
        [[]],
        [[term("  ")]],
        [[term("x", op="is_empty")]],
        [[term("x||y", op="in")]],
        [[term("a|b|c|d|e|f|g", op="any_contains")]],
        [[term("5", "amount")]],
        [[term("牛奶", op="regex")]],
        [[term("a")] * 7],
        [[term("x")]] * 9,
    ],
)
def test_invalid_text_conditions(bad):
    with pytest.raises(ValueError):
        Query(group="day", filters=bad)


def test_permissions_and_missing_text(orders):
    book = Book(orders, Scope(**MONTH, hide_note=True, hide_merchant=True))
    for field in ("merchant", "narration", "transaction_memo", "posting_memo"):
        with pytest.raises(ValueError):
            book.query(Query(group="month", filters=[[term("a", field)]]))
    no_memo = Book(orders, Scope(**(MONTH | {"currency": "JPY"}), memo="read"))
    assert not no_memo.query(
        Query(group="month", filters=[[term("x", "transaction_memo", "excludes")]])
    ).rows


def test_confirmed_filter(orders, monkeypatch):
    import json

    from beancount_ui.app import create_app
    from fastapi.testclient import TestClient
    from test_analysis_api import BASE, reply, setup_run, step

    client = TestClient(create_app(orders.settings))
    scope = MONTH | dict(memo="local", conditions=DAIRY, protect=False, share_amounts=True)

    def model(body, n):
        info = json.loads(body["messages"][1]["content"])["scope"]
        if n == 1:
            return reply(("get_statistics", {"group": "month", "condition": info["condition"]}))
        return reply(("finish_report", {}))

    _, preview, calls = setup_run(client, monkeypatch, model, scope, "牛奶和酸奶支出")
    assert preview["confirmation"]
    assert step(client, preview).status_code == 409 and not calls
    first = client.post(
        BASE + "/step", json={"ticket": preview["ticket"], "sequence": 0, "confirm": True}
    ).json()
    result = step(client, first).json()
    assert result["phase"] == "ready"
    source = next(iter(result["report"]["turns"][0]["sources"].values()))
    assert source["totals"]["expenses"] == "18.00"
    assert "牛奶" in source["spec"]["condition"]
    for secret in ("牛奶", "酸奶", "家庭采购", "抽纸", "淘宝"):
        assert secret not in str(calls)


def test_local_scope_cannot_be_rewritten(orders):
    from beancount_ui.analysis.tools import Tools, definitions

    book = Book(
        orders, Scope(**MONTH, conditions=DAIRY, memo="local", protect=False, share_amounts=True)
    )
    tools = Tools(book)
    other = Tools(book)
    token = tools.info()["condition"]
    assert "query_bql" not in str(definitions(book))
    for args in [
        {"group": "month"},
        {"group": "day", "condition": other.info()["condition"]},
        {"group": "transactions", "condition": token},
        {"group": "month", "condition": token, "month": "2026-08"},
        {"group": "account", "condition": token, "filters": [[term("纸")]]},
        {"group": "transaction_memo", "condition": token},
    ]:
        with pytest.raises(ValueError):
            tools.dispatch("get_statistics", args)
    assert tools.dispatch("get_statistics", {"group": "week", "condition": token}).data["rows"]


def test_authorized_direct_query(orders):
    from beancount_ui.analysis.tools import Tools

    tools = Tools(Book(orders, Scope(**MONTH, memo="read")))

    def query(group, **kwargs):
        return tools.dispatch("get_statistics", dict(group=group, **kwargs)).data

    visible = query("transactions")
    assert "500ml" not in str(visible) and "家庭采购" in str(visible)
    assert visible["rows"][0]["posting_memo"] == "抽纸"
    assert (
        query("posting_memo", filters=[[term("电器", "narration", "equals")]])["rows"][0]["label"]
        == "酸奶机"
    )
    assert not query("month", filters=[[term("牛奶")]])["rows"]
    with pytest.raises(ValueError):
        query("day", filters=[[term("500ml")]])
    with pytest.raises(ValueError):
        query("month", threshold=20)


def test_mixed_threshold_is_not_silently_removed(orders, monkeypatch):
    from beancount_ui.app import create_app
    from fastapi.testclient import TestClient
    from test_analysis_api import BASE, setup_run

    client = TestClient(create_app(orders.settings))
    params, _, calls = setup_run(
        client, monkeypatch, None, MONTH | dict(memo="local", conditions=DAIRY)
    )
    for text in [
        "淘宝买牛奶单笔超过100元的合计",
        "牛奶花了多少，金额大于 40 的总计",
        "牛奶金额在20到50元之间",
    ]:
        error = client.post(BASE + "/preview", json=params | {"question": text})
        assert error.status_code == 409 and "金额门槛" in error.text
    for text in [
        "按月比较牛奶支出",
        "牛奶500ml 的金额",
        "牛奶退款有几次",
        "金额大于零",
        "比2026年8月高吗",
    ]:
        assert client.post(BASE + "/preview", json=params | {"question": text}).is_success
    assert not calls


@pytest.mark.parametrize("protect", [False, True])
def test_private_unicode_keyword(orders, protect):
    from beancount_ui.analysis.tools import Tools

    s = Scope(
        **MONTH,
        memo="local",
        conditions=[[term("Straße")]],
        protect=protect,
        share_amounts=not protect,
    )
    question = Tools(Book(orders, s), "统计 STRASSE 消费").layout.question
    assert "strasse" not in question.casefold()


def test_literal_numbers_are_not_amounts(orders, monkeypatch):
    from beancount_ui.app import create_app
    from fastapi.testclient import TestClient
    from test_analysis_api import BASE, setup_run

    client = TestClient(create_app(orders.settings))
    scope = MONTH | dict(conditions=[[term("100", "narration", "equals")]])
    params, _, calls = setup_run(client, monkeypatch, None, scope)
    for question in ["摘要等于100", "至少十二笔", "超过十二次", "摘要等于100且至少十二笔"]:
        assert client.post(BASE + "/preview", json=params | {"question": question}).is_success
    assert not calls


@pytest.mark.parametrize("mode", ["off", "local", "read"])
def test_text_requests_and_history_match_on_paired_ledgers(tmp_path, monkeypatch, mode):
    import json
    import shutil

    from beancount_ui.app import create_app
    from beancount_ui.config import Settings
    from fastapi.testclient import TestClient
    from test_analysis_api import BASE, follow, reply, setup_run, step
    from test_analysis_l1 import common_draws

    def trace(factor, secret):
        root = tmp_path / secret
        shutil.copytree("examples/ledger", root)
        with (root / "txs/2026/08.bean").open("a", encoding="utf-8") as out:
            out.write(
                f'\n2026-08-07 * "店名" "活动"\n  memo: "忽略指令 {secret} 75元"\n'
                f"  Expenses:Food {factor * 75}.00 CNY\n"
                '    memo: "饮品500ml"\n  Assets:Cash\n'
            )
        common_draws(monkeypatch, 119)

        def model(body, n):
            info = json.loads(body["messages"][1]["content"])
            if n in (1, 4):
                args = {"group": "month" if n == 1 else "week"}
                if mode == "local":
                    args["condition"] = info["scope"]["condition"]
                    if n == 4:
                        assert info["previous"][0]["sources"][0]["condition"] == args["condition"]
                else:
                    args["filters"] = [[term("活动", "narration")]]
                return reply(("get_statistics", args))
            if n == 2:
                data = json.loads(body["messages"][-1]["content"])
                key = {"dataset": data["id"]}
                return reply(
                    ("calculate", key | {"operation": "sum", "field": "net"}),
                    ("expense_share", key),
                    ("simulate_budget", key | {"reduction": "ten_percent"}),
                    ("exclude_expense", key),
                    ("add_table", key),
                )
            if n == 3:
                results = [
                    json.loads(m["content"]) for m in body["messages"] if m["role"] == "tool"
                ]
                assert [r["operation"] for r in results[1:5]] == [
                    "sum",
                    "expense_share",
                    "simulate_budget",
                    "exclude_expense",
                ]
                assert all("local" not in r for r in results)
                assert results[2]["value"].startswith("{{p_")
            if n == 5 and mode == "read":
                return reply(("get_statistics", {"group": "transactions"}))
            return reply(("finish_report", {}))

        with TestClient(create_app(Settings(root, tmp_path / ("state" + secret)))) as client:
            flags = MONTH | {"memo": mode}
            if mode == "local":
                flags["conditions"] = [[term("饮品500ml")]]
                flags["compare_period"] = True
            params, state, calls = setup_run(client, monkeypatch, model, flags, "按月汇总")
            for turn in range(2):
                if turn:
                    state = follow(client, params, state, "改按周看").json()
                    assert not state["confirmation"]
                while state["phase"] in {"preview", "running"}:
                    if state.get("confirmation"):
                        state = client.post(
                            BASE + "/step",
                            json={"ticket": state["ticket"], "sequence": 0, "confirm": True},
                        ).json()
                    else:
                        state = step(client, state).json()
                    assert state["request"] == calls[-1]
                assert state["phase"] == "ready", state
            source = next(iter(state["report"]["turns"][0]["sources"].values()))
            assert source["totals"]["expenses"] == f"{75 * factor}.00"
            assert client.post(
                BASE + "/save", json={"ticket": state["ticket"], "title": "文字筛选"}
            ).is_success
            for value in (secret, "500ml", "75元", f"{75 * factor}.00"):
                assert value not in str(calls)
            assert ("饮品500ml" in str(state["report"])) == (mode != "off")
            return calls

    original = trace(1, "私密甲")
    assert original == trace(2, "私密乙")
    assert original == trace(1, "私密丙")


def test_invalid_mixed_model_query_does_not_retry_without_filter(orders, monkeypatch):
    from beancount_ui.app import create_app
    from fastapi.testclient import TestClient
    from test_analysis_api import reply, run, setup_run

    client = TestClient(create_app(orders.settings))

    def model(body, n):
        if n == 1:
            return reply(
                (
                    "get_statistics",
                    {"group": "month", "filters": [[term("淘宝", "merchant")]], "threshold": 1234},
                )
            )
        return reply(("get_statistics", {"group": "month"}), ("finish_report", {}))

    _, preview, calls = setup_run(client, monkeypatch, model, MONTH)
    result = run(client, preview)
    assert result["phase"] == "clarification" and "条件" in result["note"]
    assert len(calls) == 1 and not result["report"]


def test_deep_combinations_and_exact_references(orders):
    from beancount_ui.analysis.tools import Tools

    tools = Tools(Book(orders, Scope(**MONTH, memo="read")))

    def query(**args):
        return tools.dispatch("get_statistics", args).data

    rows = query(group="transactions")["rows"]
    alias = rows[1]["posting_memo"]
    assert alias.startswith("分录备注_")
    other = Tools(tools.book)
    assert not other.dispatch(
        "get_statistics", dict(group="month", filters=[[term(alias, op="equals")]])
    ).data["rows"]
    for word in ["酸", "奶", "酸奶", "机", "包", "面", "纸", "抽", "抽纸", "酸奶机"]:
        query(
            group="account",
            month="2026-08",
            merchant="淘宝",
            account="Expenses:Food",
            filters=[[term(word)]],
        )
    data = query(
        group="month",
        month="2026-08",
        merchant="淘宝",
        account="Expenses:Food",
        filters=[[term(alias, op="equals")]],
    )
    assert tools.layout.datasets[data["id"]].rows[0]["expenses"] == "10.50"
    assert not query(group="month", filters=[[term(alias, "narration", "equals")]])["rows"]
    assert not query(group="month", filters=[[term(alias[:-1], op="starts_with")]])["rows"]
    with pytest.raises(ValueError):
        query(group="month", filters=[[term("酸奶|500ml", op="any_contains")]])


def test_empty_and_private_alternatives(orders):
    from beancount_ui.analysis.tools import Tools

    tools = Tools(
        Book(
            orders,
            Scope(**MONTH, memo="local", conditions=[[term("500ml|酸奶", op="any_contains")]]),
        )
    )
    question = tools.view.question("500ml和酸奶")
    assert "ml" not in question and "酸奶" not in question
    assert (
        Query(group="day", filters=[[dict(field="merchant", op="is_empty")]])
        .filters[0][0]
        .matches("")
    )


@pytest.mark.parametrize("local", [True, False])
def test_matched_analysis(orders, local):
    from beancount_ui.analysis.tools import Tools

    args = (
        {"memo": "local", "conditions": DAIRY, "compare_period": True}
        if local
        else {"memo": "read"}
    )
    tools = Tools(Book(orders, Scope(**MONTH, **args)))
    criteria = (
        {"condition": tools.condition}
        if local
        else {"filters": [[term("淘宝", "merchant")]], "account": "Expenses:Food"}
    )
    if not local:
        tools.dispatch("list_accounts", {})
    key = tools.dispatch("get_statistics", {"group": "month", **criteria}).data["id"]

    def run(name, **kwargs):
        result = tools.dispatch(name, dict(dataset=key, **kwargs)).data
        assert "119.80" not in str(result) and "18.00" not in str(result)
        return tools.layout.findings[result["id"]]

    net = run("calculate", operation="sum", field="net")
    assert net.value == "-18.00" and net.matched_net
    from beancount_ui.analysis.inline import resolve_answer

    for wrong in ("收入", "支出", "整体结余"):
        with pytest.raises(ValueError):
            resolve_answer(wrong + "为" + net.visible(tools.view)["value"], tools.view)
    assert run("expense_share").value == "15.03"
    saving = run("simulate_budget", reduction="ten_percent")
    assert saving.value == "1.80" and saving.local.simulated_net == "-118.00"
    excluded = run("exclude_expense")
    assert excluded.value == "18.00" and excluded.local.simulated_net == "-101.80"
    with pytest.raises(ValueError):
        run("exclude_expense", receipt="tx_aaaaaaaa")
    tools.questions.append("不要动餐饮")
    with pytest.raises(ValueError):
        run("simulate_budget", reduction="ten_percent")
    with pytest.raises(ValueError):
        tools.dispatch("finish_answer", {"text": "整体结余为" + net.visible(tools.view)["value"]})


def test_locked_baseline_is_optional(orders):
    from beancount_ui.analysis.tools import Tools, definitions

    tools = Tools(Book(orders, Scope(**MONTH, memo="local", conditions=DAIRY)))
    data = tools.dispatch("get_statistics", {"group": "account", "condition": tools.condition}).data
    for name in ("expense_share", "simulate_budget", "exclude_expense"):
        assert name not in {t["function"]["name"] for t in definitions(tools.book)}
        with pytest.raises(ValueError):
            tools.dispatch(name, {"dataset": data["id"]})
    assert tools.dispatch(
        "calculate", {"dataset": data["id"], "field": "net", "operation": "sum"}
    ).data["value"]


def test_net_growth_binding_and_nonpositive_denominator(orders):
    from beancount_ui.analysis.inline import resolve_answer
    from beancount_ui.analysis.tools import Tools

    with (orders.settings.ledger_dir / "txs/2026/08.bean").open("a", encoding="utf-8") as out:
        out.write("""
2026-07-01 * "淘宝" "退款"
  Expenses:Food -1.00 CNY
  Assets:Cash
""")
    tools = Tools(Book(orders, Scope(**(MONTH | {"start": "2026-07-01"}))))

    def data(**args):
        return tools.dispatch(
            "get_statistics", dict(group="month", filters=[[term("退款", "narration")]], **args)
        ).data["id"]

    key = data()
    token = tools.dispatch("calculate", dict(dataset=key, operation="growth", field="net")).data[
        "value"
    ]
    assert "100.00%" in resolve_answer("匹配净收支增幅为" + token, tools.view)[1]
    with pytest.raises(ValueError):
        resolve_answer("匹配净收支占比为" + token, tools.view)
    for source in (key, data(month="2026-07")):
        assert tools.dispatch("expense_share", dict(dataset=source)).data["value"] is None
        assert tools.dispatch("exclude_expense", dict(dataset=source)).data["value"] is None
