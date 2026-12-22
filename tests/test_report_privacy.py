import json
from datetime import date

import pytest
from beancount_ui.analysis.privacy import Visibility
from beancount_ui.analysis.queries import Book, Query
from beancount_ui.analysis.scope import Scope


def book_with_amounts(ledger, **flags):
    path = ledger.settings.ledger_dir / "txs/2026/08.bean"
    path.write_text(
        path.read_text(encoding="utf-8")
        .replace("街角食堂", "街角 ７７８９.８９ 元")
        .replace("午饭", "午饭负一千五百元，找零 -1,247.65")
        .replace("25.50", "7789.89"),
        encoding="utf-8",
    )
    return Book(
        ledger,
        Scope(start=date(2026, 9, 1), end=date(2026, 9, 30), currency="CNY", mode="deep", **flags),
    )


def test_visibility_preserves_local_precision_and_only_exposes_opaque_references(ledger):
    book = book_with_amounts(ledger)
    view = Visibility(book)
    result = book.query(Query(group="transactions", account="Expenses"))
    item = view.dataset(result)["rows"][0]
    token = item["expenses"]
    assert token.startswith("{{m_") and view.resolve(token).value == "7789.89"
    assert view.resolve(token).dataset == result.id
    assert result.rows[0]["merchant"] == "街角 ７７８９.８９ 元"
    question = view.question("有无超过 -1,247.65 或一千五百元的消费？比较７７８９.８９元")
    text = json.dumps([item, question], ensure_ascii=False)
    for leak in ["７７８９", "7789", "247", "一千", "五百", "89", "1247", "65"]:
        assert leak not in text
    assert "消费" in question
    assert view.dataset(result)["rows"][0]["expenses"] == token
    another = Visibility(book)
    with pytest.raises(ValueError):
        another.resolve(token)
    assert another.dataset(result)["rows"][0]["expenses"] != token
    result.rows[0]["balance"] = "7789.89"
    with pytest.raises(ValueError):
        view.dataset(result)
    view.clear()
    with pytest.raises(ValueError):
        view.resolve(token)


def test_hidden_fields_stay_hidden_with_amount_disclosure(ledger):
    book = book_with_amounts(
        ledger, protect=False, share_amounts=True, hide_merchant=True, hide_note=True
    )
    view = Visibility(book)
    item = view.dataset(book.query(Query(group="transactions", account="Expenses")))["rows"][0]
    assert item["expenses"] == "7789.89"
    assert "街角" not in item["merchant"] and "narration" not in item
    assert view.filter("merchant", item["merchant"]) == "街角 ７７８９.８９ 元"
    with pytest.raises(ValueError):
        view.filter("merchant", "街角 ７７８９.８９ 元")
    assert "街角" not in view.question("分析街角 ７７８９.８９ 元的消费")


def test_normalize_hidden_text_before_replacing_aliases_and_short_encoded_amounts(ledger):
    path = ledger.settings.ledger_dir / "txs/2026/08.bean"
    path.write_text(
        path.read_text(encoding="utf-8").replace("街角食堂", "ABC").replace("午饭", "MTIzLjQw"),
        encoding="utf-8",
    )
    book = Book(
        ledger,
        Scope(
            start=date(2026, 9, 1),
            end=date(2026, 9, 30),
            currency="CNY",
            mode="deep",
            hide_merchant=True,
        ),
    )
    view = Visibility(book)
    prompt = view.question("请核对 ＡＢＣ 的支出 MTIzLjQw、MTIzLjQ1 和 MjUuNTA=")
    assert "ABC" not in prompt and "MTIz" not in prompt and "MjUu" not in prompt
    assert "MTIz" not in view.name("narration", "MTIzLjQw")
    assert "abc" not in view.name("narration", "abc消费").lower()
    assert view.name("account", "Expenses:Food") == "Expenses:Food"
    assert "ＡＢＣ" not in Visibility(
        Book(ledger, book.scope.model_copy(update={"protect": False, "share_amounts": True}))
    ).question("ＡＢＣ消费")
