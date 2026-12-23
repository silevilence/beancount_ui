from datetime import date

import pytest
from beancount_ui.analysis.calculations import Calculation, calculate
from beancount_ui.analysis.privacy import Visibility
from beancount_ui.analysis.queries import Book, Query
from beancount_ui.analysis.scope import Scope
from pydantic import ValidationError


@pytest.fixture
def book(ledger):
    with (ledger.settings.ledger_dir / "txs/2026/08.bean").open("a", encoding="utf-8") as file:
        for month, amount in [
            ("2025-12", 10),
            ("2026-01", 20),
            ("2026-02", -5),
            ("2026-03", 90),
            ("2026-04", 25),
        ]:
            file.write(
                f'\n{month}-15 * "食堂" "餐饮"\n  Expenses:Food {amount} CNY\n  Assets:Cash\n'
            )
    return Book(ledger, Scope(start=date(2025, 12, 1), end=date(2026, 4, 30), currency="CNY"))


def check(book, op, group="month"):
    source = book.query(Query(group=group, account="Expenses"))
    return calculate(book, source, Calculation(operation=op, field="expenses"))


def test_local_values_and_qualitative_observations(book):
    assert check(book, "sum").value == "140"
    assert check(book, "difference").value == "15"
    assert check(book, "mean").value == "28.00"
    assert check(book, "median").value == "20"
    assert check(book, "min").value == "-5"
    assert check(book, "max").value == "90"
    assert check(book, "stddev").value == "32.65"
    assert check(book, "mom").value == "-72.22"
    assert check(book, "yoy").value is None
    assert check(book, "compare").observation == "末期高于首期"
    assert check(book, "anomaly").labels == ["2026-03"]
    assert check(book, "rank").labels[0] == "2026-03"
    assert check(book, "concentration", "account").value == "100.00"
    assert check(book, "share", "account").value == "100.00"
    assert check(book, "trend").observation == "波动上升"
    assert check(book, "volatility").observation == "波动较大"
    assert check(book, "recurring", "account").labels == ["Expenses:Food"]


def test_no_arbitrary_comparison_or_inference_from_truncated_data(book):
    with pytest.raises(ValidationError):
        Calculation(operation="compare", field="expenses", threshold=30)
    with pytest.raises(ValidationError):
        Calculation(operation="sum", field="number+1")
    source = book.query(Query(group="month"))
    source.truncated = True
    with pytest.raises(ValueError):
        calculate(book, source, Calculation(operation="sum"))


def test_growth_contribution_and_safe_projection(book):
    result = check(book, "contribution", "account")
    assert result.value == "15"
    assert result.rows == [
        {
            "label": "Expenses:Food",
            "first": "10",
            "last": "25",
            "difference": "15",
            "growth": "150.00",
            "contribution": "100.00",
        }
    ]
    visible = result.visible(Visibility(book))
    assert "150.00" not in str(visible) and "100.00" not in str(visible)
    assert "Expenses:Food" in visible["labels"]
    assert not check(book, "mom", "account").value


def test_yoy_missing_months_zero_base_and_refunds(ledger):
    with (ledger.settings.ledger_dir / "txs/2026/08.bean").open("a", encoding="utf-8") as f:
        f.write('\n2025-09-15 * "退款"\n  Expenses:Food 20 CNY\n  Assets:Cash\n')
    book = Book(ledger, Scope(start=date(2025, 9, 1), end=date(2026, 9, 30), currency="CNY"))
    yoy = check(book, "yoy")
    assert yoy.value == "27.50" and yoy.labels == ["2025-09", "2026-09"]
    assert check(book, "mom").value is None
    assert not check(book, "recurring", "account").labels
    assert check(book, "median").value == "0"


@pytest.mark.parametrize(
    ("base", "extra"), [("4" + "0" * 26, "0.1"), ("2" + "0" * 27, "0.5")]
)
def test_scaled_books_keep_subunit_differences_visible_as_direction(ledger, base, extra):
    path = ledger.settings.ledger_dir / "txs/2026/08.bean"
    with path.open("a", encoding="utf-8") as out:
        for day, amount in [("06-01", base), ("07-01", base), ("07-02", extra)]:
            out.write(f'\n2026-{day} * "A"\n  Expenses:Food {amount} CNY\n  Assets:Cash\n')
    book = Book(ledger, Scope(start="2026-06-01", end="2026-07-31", currency="CNY"))
    assert check(book, "trend").observation == "持续上升"
    assert check(book, "difference").value == extra
    assert check(book, "concentration").observation == "最高项占比过半"
    assert check(book, "max").labels == ["2026-07"]


def test_related_filters_cannot_probe_overlapping_small_groups(book):
    from beancount_ui.analysis.privacy import QueryBudget

    budget = QueryBudget()
    query = Query(group="account", month="2026-03")
    budget.admit(book, query)
    budget.admit(book, query)
    with pytest.raises(ValueError):
        budget.admit(book, Query(group="day", account="Expenses:Food", month="2026-03"))
    with pytest.raises(ValueError):
        budget.admit(
            book, Query(group="week", account="Expenses:Food", month="2026-03", merchant="食堂")
        )
