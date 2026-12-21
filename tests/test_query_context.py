from datetime import date

import pytest
from beancount_ui.advanced_query import (
    QUERY_REFERENCE,
    QueryInput,
    advanced_query,
    query_context,
)
from beancount_ui.ledger import LedgerError
from beancount_ui.statistics import statistics


def test_context_and_reference_match_reports(ledger):
    ctx = query_context(ledger)
    assert ctx["start"] == "2020-01-02" and ctx["end"] == "2026-09-30"
    assert {"CNY", "JPY"} <= set(ctx["currencies"])
    assert "Expenses:Food" in ctx["accounts"]
    assert "街角食堂" not in str(ctx)
    result = advanced_query(ledger, QueryInput(query=QUERY_REFERENCE["monthly_expenses"]))
    report = statistics(ledger, date(2026, 9, 1), date(2026, 9, 30), "month", "CNY")
    assert result["view_revision"] == report["view_revision"] == ctx["view_revision"]
    assert ["2026", "9", "CNY", report["totals"]["expenses"]] in result["rows"]
    path = ledger.settings.ledger_dir / ledger.entry
    path.write_text("invalid directive", encoding="utf-8")
    assert query_context(ledger)["stale"]
    with pytest.raises(LedgerError):
        query_context(type(ledger)(ledger.settings))
