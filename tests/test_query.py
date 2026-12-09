from datetime import date
from uuid import uuid4

from beancount_ui.app import create_app
from beancount_ui.query import daily_view, transactions
from fastapi.testclient import TestClient


def test_search_and_create_independent_copy(ledger):
    client = TestClient(create_app(ledger.settings))
    endpoint = "/api/transactions/search"
    params = {"q": "套餐 assets:cash 2026-09"}
    (source,) = client.get(endpoint, params=params).json()["transactions"]
    assert source["narration"] == "午饭"
    form = source["posting_form"]
    form.update(date="2026-10-01", narration="晚饭")
    for posting in form["postings"]:
        posting.pop("source_index")
    request = {
        "request_id": str(uuid4()),
        "revision": ledger.refresh().revision,
        "operation": "create",
        "business": "ordinary",
        "posting_entry": form,
    }
    preview = client.post("/api/preview", json=request)
    assert preview.status_code == 200, preview.text
    assert client.post("/api/commit", json={"request_id": request["request_id"]}).is_success
    (original,) = client.get(endpoint, params=params).json()["transactions"]
    assert original["id"] == source["id"] and original["raw"] == source["raw"]
    (copy,) = client.get(endpoint, params={"q": "晚饭 套餐"}).json()["transactions"]
    assert copy["date"] == "2026-10-01" and copy["id"] != source["id"]


def test_search_paging_and_empty_matches(ledger):
    with (ledger.settings.ledger_dir / "main.beancount").open("a", encoding="utf-8") as stream:
        for day in range(1, 15):
            stream.write(
                f'\n2026-10-{day:02d} * "重复消费"\n  Expenses:Food 1 CNY\n  Assets:Cash\n'
            )
    client = TestClient(create_app(ledger.settings))
    endpoint = "/api/transactions/search"
    first = client.get(endpoint, params={"q": "重复消费"}).json()
    second = client.get(endpoint, params={"q": "重复消费", "page": 2}).json()
    assert first["has_more"] and not second["has_more"]
    rows = first["transactions"] + second["transactions"]
    assert [r["date"] for r in rows] == [f"2026-10-{day:02d}" for day in range(14, 0, -1)]
    assert client.get(endpoint, params={"q": "未匹配"}).json() == {
        "transactions": [], "has_more": False,
    }


def test_daily_repayment_with_income_posting(ledger):
    path = ledger.settings.ledger_dir / "main.beancount"
    with path.open("a", encoding="utf-8") as stream:
        stream.write(
            "\n2020-01-01 open Income:Gift CNY\n"
            '2026-11-19 * "信用账户还款"\n'
            "  Liabilities:Card 4772.99 CNY\n"
            "  Assets:Bank -4772.81 CNY\n"
            "  Income:Gift -0.18 CNY\n"
        )
    view = daily_view(ledger, date(2026, 11, 19))
    (row,) = view["transactions"]
    assert row["kind"] == "还款"
    assert view["income"] == {"CNY": "0.18"}
    assert view["expenses"] == {}


def test_daily_aggregation_and_filters(ledger):
    view = daily_view(ledger, date(2026, 9, 30))
    assert len(view["transactions"]) == view["day_count"] == 4
    none = daily_view(ledger, date(2026, 9, 30), payee="不存在的商户")
    assert none["transactions"] == []
    assert none["day_count"] == 4
    assert none["expenses"] == view["expenses"]
    assert view["expenses"] == {"CNY": "25.50"}
    assert view["income"] == {"CNY": "100.12"}
    assert len(daily_view(ledger, date(2026, 9, 30), payee="食堂")["transactions"]) == 1
    assert len(daily_view(ledger, date(2026, 9, 30), narration="收益")["transactions"]) == 1
    assert len(daily_view(ledger, date(2026, 9, 30), account="Yuebao")["transactions"]) == 1
    assert daily_view(ledger)["date"]


def test_external_change_and_stale_view(ledger):
    original = daily_view(ledger, date(2026, 9, 30))
    path = ledger.settings.ledger_dir / "txs/2026/08.bean"
    path.write_bytes(path.read_bytes().replace(b"25.50", b"35.50"))
    changed = daily_view(ledger, date(2026, 9, 30))
    assert changed["expenses"] == {"CNY": "35.50"}
    assert changed["revision"] != original["revision"]
    path.write_bytes(path.read_bytes() + b'\n2026-09-30 * "broken"\n  Assets:Missing 1 CNY\n')
    stale = daily_view(ledger, date(2026, 9, 30))
    assert stale["stale"] and stale["errors"]
    assert stale["view_revision"] == changed["revision"]
    assert stale["expenses"] == changed["expenses"]


def test_identity_not_line_number_and_complex_flag(ledger):
    rows = transactions(ledger.refresh())
    path = ledger.settings.ledger_dir / "txs/2026/08.bean"
    path.write_bytes(b"; inserted comment\n" + path.read_bytes())
    after = transactions(ledger.refresh())
    assert [r["id"] for r in rows] == [r["id"] for r in after]
    assert not next(r for r in after if r["narration"] == "证券成本")["simple"]
    assert next(r for r in after if r["narration"] == "午饭")["simple"]


def test_account_close_date(ledger):
    path = ledger.settings.ledger_dir / "gnucash/gnucash.beancount"
    path.write_bytes(path.read_bytes() + b"\n2026-10-01 close Expenses:Food\n")
    assert "Expenses:Food" not in {
        a["name"] for a in daily_view(ledger, date(2026, 10, 1))["accounts"]
    }


def test_completions_include_history_outside_selected_day_and_filters(ledger):
    day = date(2026, 10, 25)
    original = daily_view(ledger, day, payee="does-not-exist")
    assert original["transactions"] == []
    assert "街角食堂" in original["completions"]["payees"]
    assert "午饭" in original["completions"]["narrations"]
    path = ledger.settings.ledger_dir / "main.beancount"
    with path.open("a", encoding="utf-8") as stream:
        stream.write(
            '\n2026-10-24 * "Bitcash" "充值" #topup ^receipt\n'
            "  Expenses:Food 1 CNY\n  Assets:Cash -1 CNY\n"
        )
    changed = daily_view(ledger, day)
    assert changed["completions"]["payees"][0] == "Bitcash"
    assert "topup" in changed["completions"]["tags"]
    assert "receipt" in changed["completions"]["links"]
    assert len(changed["completions"]["currencies"]) == len(
        set(changed["completions"]["currencies"])
    )
    path.write_bytes(path.read_bytes() + b'\n2026-10-25 * "broken"\n  Assets:Missing 1 CNY\n')
    stale = daily_view(ledger, day)
    assert stale["stale"]
    assert stale["completions"] == changed["completions"]
