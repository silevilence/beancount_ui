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
