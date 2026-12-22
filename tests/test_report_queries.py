from datetime import date

import pytest
from beancount_ui.analysis.queries import Book, Query
from beancount_ui.analysis.scope import Scope
from beancount_ui.ledger import LedgerError
from pydantic import ValidationError

PERIOD = {"start": date(2026, 8, 1), "end": date(2026, 9, 30), "currency": "CNY"}


def test_filtered_snapshot_is_stable_across_queries_and_writes(ledger):
    book = Book(ledger, Scope(**PERIOD))
    result = book.query(Query(group="month"))
    assert result.rows == [
        {"label": "2026-08", "income": "0", "expenses": "0", "net": "0"},
        {"label": "2026-09", "income": "100.12", "expenses": "25.50", "net": "74.62"},
    ]
    assert not result.truncated
    path = ledger.settings.ledger_dir / "txs/2026/08.bean"
    path.write_text(path.read_text(encoding="utf-8").replace("25.50", "41.75"), encoding="utf-8")
    changed = Book(ledger, Scope(**PERIOD))
    assert changed.revision != book.revision
    assert changed.query(Query(group="month")).rows[-1]["expenses"] == "41.75"
    food = book.query(Query(group="account", account="Expenses"))
    assert food.id != result.id and food.revision == result.revision
    assert food.rows == [
        {"label": "Expenses:Food", "income": "0", "expenses": "25.50", "net": "-25.50"}
    ]
    assert book.query(Query(group="month", month="2026-08", account="Expenses")).rows == []
    assert (
        Book(ledger, Scope(**(PERIOD | {"currency": "JPY"})))
        .query(Query(group="account"))
        .rows[0]["expenses"]
        == "100"
    )


def test_reject_unauthorized_or_out_of_range_queries(ledger):
    book = Book(ledger, Scope(**PERIOD))
    for bad in ["merchant", "narration", "transactions"]:
        with pytest.raises(ValueError):
            book.query(Query(group=bad))
    for args in [
        {"number": 20},
        {"query": "SELECT *"},
        {"where": "number > 5"},
        {"start": "2026-07-01"},
    ]:
        with pytest.raises(ValidationError):
            Query(group="month", **args)
    with pytest.raises(ValueError):
        book.query(Query(group="account", month="2026-07"))
    with pytest.raises(ValueError):
        book.bql("SELECT date, account, payee, narration, number, currency")


def test_deep_book_and_scoped_bql_only_read_allowed_income_and_expense_postings(ledger):
    scope = Scope(**PERIOD, mode="deep", protect=False, share_amounts=True)
    book = Book(ledger, scope)
    assert book.query(Query(group="merchant", account="Expenses")).rows[0]["label"] == "街角食堂"
    result = book.bql("SELECT date, account, payee, narration, number, currency WHERE number > 0")
    assert len(result.rows) == 1
    assert result.rows[0]["expenses"] == "25.50" and result.rows[0]["merchant"] == "街角食堂"
    for query in ["SELECT number + 1 AS total", "CREATE TABLE foo (a str)", "SELECT *"]:
        with pytest.raises(ValueError):
            book.bql(query)
    with pytest.raises(ValueError):
        Book(ledger, scope.model_copy(update={"hide_note": True})).bql(result.query)


def test_missing_snapshot_refused_and_last_valid_marked(ledger):
    original = Book(ledger, Scope(**PERIOD))
    (ledger.settings.ledger_dir / ledger.entry).write_text("invalid", encoding="utf-8")
    old = Book(ledger, Scope(**PERIOD))
    assert old.stale and old.revision == original.revision
    with pytest.raises(LedgerError):
        Book(type(ledger)(ledger.settings), Scope(**PERIOD))


def test_truncated_results_are_labelled(ledger):
    path = ledger.settings.ledger_dir / "txs/2026/08.bean"
    with path.open("a", encoding="utf-8") as file:
        file.write('\n2026-09-01 * "餐饮"\n  Expenses:Food 1 CNY\n  Assets:Cash -1 CNY\n' * 1001)
    book = Book(ledger, Scope(**PERIOD, mode="deep"))
    detail = book.query(Query(group="transactions"))
    assert detail.truncated and len(detail.rows) == 1000
    assert book.query(Query(group="account", account="Expenses")).rows[0]["expenses"] == "1026.50"


def test_model_cannot_limit_away_evidence_but_handwritten_queries_still_can(ledger):
    from beancount_ui.advanced_query import QueryInput, advanced_query

    book = Book(ledger, Scope(**PERIOD, mode="deep", protect=False, share_amounts=True))
    query = "SELECT date, account, payee, narration, number, currency WHERE number != 0 LIMIT 1"
    assert len(advanced_query(ledger, QueryInput(query=query))["rows"]) == 1
    with pytest.raises(ValueError):
        book.bql(query)
    assert book.bql(query.replace("LIMIT 1", "AND narration != 'LIMIT 1'")).rows
