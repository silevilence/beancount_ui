import json
from datetime import date

import pytest
from beancount_ui.analysis.privacy import Visibility
from beancount_ui.analysis.queries import Book, Query
from beancount_ui.analysis.scope import Scope
from beancount_ui.analysis.tools import Tools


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


def test_random_reference_collision_never_rebinds_a_slot(ledger, monkeypatch):
    view = Visibility(book_with_amounts(ledger))
    letters = iter("a" * 16 + "b" * 8)
    monkeypatch.setattr("secrets.choice", lambda _: next(letters))
    first = view.number("a", 0, "expenses", "1.10", "CNY")
    second = view.number("a", 1, "expenses", "9.90", "CNY")
    assert first != second
    assert view.resolve(first).value == "1.10" and view.resolve(second).value == "9.90"


def test_inline_references_cannot_cross_an_analysis_or_change_fields(ledger):
    from beancount_ui.analysis.answers import AnswerIssue

    book = book_with_amounts(ledger, hide_merchant=True)
    tools = Tools(book)
    row = tools.dispatch("get_statistics", {"group": "merchant", "account": "Expenses"}).data[
        "rows"
    ][0]
    alias = row["label"]
    token = row["expenses"]
    for text in (alias, token):
        with pytest.raises(AnswerIssue):
            Tools(book).layout.answer_directly(text)
    other = tools.view.name("merchant", "Other")
    for draft in (
        f"{other}支出{token}。",
        f"{alias}收入{token}。",
        f"{alias}支出占比{token}。",
        f"{alias}支出{token} USD。",
        f"{alias}支出{token}，另有{{{{m_bad}}}}。",
    ):
        with pytest.raises(AnswerIssue):
            tools.layout.answer_directly(draft)
    tools.layout.answer_directly(f"{alias}支出{token}，合计{token}。")
    turn = tools.layout.build("查商家", [])
    assert "街角 ７７８９.８９ 元" in turn["answer"] and turn["answer"].count("7789.89") == 2
    context = str(tools.context(turn))
    assert "街角" not in context and "7789.89" not in context and token in context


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


def test_spelled_amounts_in_authorized_metadata_are_not_sent(ledger):
    path = ledger.settings.ledger_dir / "txs/2026/08.bean"
    path.write_text(
        path.read_text(encoding="utf-8")
        .replace("街角食堂", "ThirtyFiveDollars")
        .replace("午饭", "Paid exactly fifty yuan"),
        encoding="utf-8",
    )
    book = Book(ledger, Scope(start="2026-09-01", end="2026-09-30", currency="CNY", mode="deep"))
    view = Visibility(book)
    result = book.query(Query(group="transactions", account="Expenses"))
    row = view.dataset(result)["rows"][0]
    assert row["merchant"].startswith("商家_")
    assert row["narration"].startswith("摘要_")
    assert view.name("account", "Expenses:Phone") == "Expenses:Phone"
    assert view.name("account", "Expenses:FiftyYuan").startswith("科目_")
    for field, name in (
        ("merchant", "RMBTwenty"),
        ("narration", "TwentyFive CNY"),
        ("narration", "USDOneHundredAndSix"),
        ("account", "Expenses:CNYTwenty"),
    ):
        assert name not in view.name(field, name)
        assert "已隐藏" in view.question(name)
    assert "fifty" not in view.question("是 fifty yuan 还是 fifty dollars？")
    assert "已隐藏" in view.question("Paid exactly fifty yuan，ThirtyFiveDollars")
    assert result.rows[0]["narration"] == "Paid exactly fifty yuan"
    summary = Visibility(Book(ledger, book.scope.model_copy(update={"mode": "summary"})))
    assert summary.name("account", "Expenses:CNYTwenty").startswith("科目_")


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
