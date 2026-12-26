"""Explicit CI target. Running the application or ordinary pytest does not need Lean."""

import json
import re
import shutil
import subprocess
from pathlib import Path
from typing import get_args

import pytest
from beancount_ui.analysis.calculations import Field, Operation
from beancount_ui.analysis.queries import Book
from beancount_ui.analysis.scope import Scope
from beancount_ui.analysis.tools import Tools
from beancount_ui.config import Settings
from beancount_ui.ledger import Ledger

FORMAL = Path(__file__).parent
REQUIRED = {
    "threshold_leaks",
    "equality_leaks",
    "interval_leaks",
    "rounding_leaks",
    "numeric_text_leaks",
    "hidden_search_leaks",
    "raw_memo_leaks",
    "matched_row_leaks",
    "blocked_requires_grant",
    "deep_limit_free",
    "metadata_trace_scale",
    "baseline_leaks",
    "matched_not_whole",
    "guessed_price_leaks",
    "confirm_scale",
    "text_selected_scale",
    "confirmed_trace_scale",
    "canonical_scale",
    "rankPreserved",
    "reconstruct",
    "query_scale",
    "calculation_scale",
    "insight_scale",
    "selected_scale",
    "expense_scale",
    "net_scale",
    "period_share_scale",
    "scenario_scale",
    "mean_direction_scale",
    "decisions_scale",
    "step_safe",
    "trace_scale",
    "L1_unbounded",
    "L1_bounded",
    "protectedPosting",
    "noDecoder",
    "postProcessing",
}


def lake(*args):
    return subprocess.check_output(
        ["lake", *args], cwd=FORMAL, text=True, encoding="utf-8", timeout=180
    )


@pytest.fixture(scope="module")
def built():
    print(lake("build"))


def check_dependencies(output):
    verified = set(re.findall(r"'L1\.(\w+)' does not depend on any axioms", output))
    for name, deps in re.findall(r"'L1\.(\w+)' depends on axioms: \[([^\]]*)\]", output):
        assert set(deps.split(", ")) <= {"propext", "Quot.sound", "Classical.choice"}, name
        verified.add(name)
    assert REQUIRED <= verified


def test_theorems(built):
    for path in [*FORMAL.glob("*.lean"), *(FORMAL / "L1").rglob("*.lean")]:
        assert not re.search(r"\b(sorry|admit|axiom|unsafe)\b", path.read_text("utf-8")), path
    output = lake("env", "lean", "L1.lean")
    print(output)
    check_dependencies(output)
    with pytest.raises(AssertionError):
        check_dependencies(output.replace("propext", "sorryAx"))
    with pytest.raises(AssertionError):
        check_dependencies(output.replace("L1.noDecoder", "L1.unrelated"))


def sample(tmp_path):
    # Same transaction structure as L1.Examples.sample, including the split refund.
    root = tmp_path / "sample"
    shutil.copytree(FORMAL.parent / "examples/ledger", root)
    with (root / "txs/2026/08.bean").open("a", encoding="utf-8") as out:
        for month, amounts in [
            (1, [100, -20]),
            (2, [80]),
            (3, [80]),
            (4, [800]),
            (5, [40]),
            (5, [40]),
        ]:
            note = "88VIP" if month == 3 else "午饭"
            out.write(f'\n2026-{month:02}-01 * "Cafe" "{note}"\n  memo: "采购"\n')
            for amount in amounts:
                memo = "牛奶500ml" if month == 1 else "面包"
                out.write(f'  Expenses:Food {amount} CNY\n    memo: "{memo}"\n')
            out.write("  Assets:Cash\n")
        for day in ("01", "31"):
            out.write(f'\n2026-07-{day} * "lunch"\n  Expenses:Food 80 CNY\n  Assets:Cash\n')
    return Ledger(Settings(root, tmp_path / "state"))


def projection(result):
    def label(text):
        return str(int(text[-2:])) if text.startswith("2026-") else text

    slot = "absent"
    if result["value"] is not None:
        slot = "percent" if result["unit"] == "%" else "money"
        prefix = "p" if slot == "percent" else "m"
        assert re.fullmatch(r"\{\{" + prefix + r"_[a-z]{8}\}\}", result["value"])
    return [
        result["observation"],
        list(map(label, result["labels"])),
        result["fastest_growth"],
        slot,
    ]


def test_public_decisions_match_lean(built, tmp_path):
    expected = json.loads(lake("env", "lean", "--run", "Parity.lean"))
    ledger = sample(tmp_path)
    scope = Scope(start="2026-01-01", end="2026-05-31", currency="CNY", mode="deep")
    tools = Tools(Book(ledger, scope))

    def call(name, **args):
        return tools.dispatch(name, args).data

    monthly = call("get_statistics", group="month")
    actual = {"months": [str(int(r["label"][-2:])) for r in monthly["rows"]]}
    actual["extrema"] = [
        [str(int(pair[k][-2:])) for k in ("highest", "lowest")] if pair else None
        for field in get_args(Field)
        for pair in [monthly["monthly_extremes"].get(field)]
    ]
    accounts = call("get_statistics", group="account")
    for op in get_args(Operation):
        data = accounts if op in {"recurring", "contribution"} else monthly
        for field in get_args(Field):
            result = call("calculate", dataset=data["id"], field=field, operation=op)
            actual[f"{op}.{field}"] = projection(result)
    food = call("get_statistics", group="month", account="Expenses:Food")["id"]
    for name, args in {
        "purchase_frequency": {},
        "purchase_size": {},
        "simulate_budget": {"reduction": "ten_percent"},
        "exclude_expense": {"month": "2026-04"},
    }.items():
        actual[name] = projection(call(name, dataset=food, **args))
    details = call("get_statistics", group="transactions")
    receipts = [r["receipt"] for r in details["rows"]]
    actual["receipts"] = [receipts.index(key) for key in receipts]
    actual["single"] = projection(
        call("exclude_expense", dataset=details["id"], receipt=receipts[4])
    )
    summer = Scope(start="2026-06-01", end="2026-08-02", currency="CNY")
    weeks = Tools(Book(ledger, summer))
    data = weeks.dispatch("get_statistics", {"group": "week", "month": "2026-07"}).data
    frequency = weeks.dispatch("purchase_frequency", {"dataset": data["id"]})
    actual["julyWeeks"] = frequency.data["observation"]
    locked = Scope(
        **(
            scope.model_dump()
            | {
                "memo": "local",
                "conditions": [
                    [{"field": "merchant", "op": "equals", "word": "Cafe"}],
                    [
                        {"field": "posting_memo", "op": "contains", "word": "500ml"},
                        {"field": "narration", "op": "contains", "word": "88VIP"},
                    ],
                    [{"field": "transaction_memo", "op": "excludes", "word": "取消"}],
                ],
            }
        )
    )
    local = Tools(Book(ledger, locked.model_copy(update={"compare_period": True})))
    dataset = local.dispatch(
        "get_statistics", {"group": "account", "condition": local.info()["condition"]}
    ).data
    from beancount_ui.analysis.report import source

    evidence = source(local.view, local.layout.datasets[dataset["id"]])
    actual["textSelection"] = [int(row["label"][5:7]) for row in evidence["details"]]
    for key, name, args in [
        ("matchedNet", "calculate", dict(field="net", operation="sum")),
        ("matchedShare", "expense_share", {}),
        ("matchedBudget", "simulate_budget", dict(reduction="ten_percent")),
        ("matchedExclude", "exclude_expense", {}),
    ]:
        actual[key] = projection(local.dispatch(name, dict(dataset=dataset["id"], **args)).data)
    assert actual == expected


# Inventory keyed by the *excluded operation*. One witness may cover multiple
# lowerings to the same predicate, but a note cannot replace a known witness.
EXCLUDED = {
    "threshold": ("threshold_leaks", {"gt": 40}),
    "equality": ("equality_leaks", {"amount": 30}),
    "interval": ("interval_leaks", {"between": [20, 40]}),
    "rounded": ("rounding_leaks", {"round": 2}),
    "numeric_text": (
        "numeric_text_leaks",
        {"filters": [[{"field": "number", "op": "contains", "word": "3"}]]},
    ),
    "hidden_search": (
        "hidden_search_leaks",
        {"filters": [[{"field": "posting_memo", "op": "contains", "word": "奶"}]]},
    ),
    "raw_memo": ("raw_memo_leaks", None),
    "matched_row": ("matched_row_leaks", None),
    "rewrite": ("hidden_search_leaks", None),
    "bql": ("threshold_leaks", None),
    "arbitrary": ("备注", {"filters": [[{"field": "merchant", "op": "regex", "word": ".*"}]]}),
    "baseline": ("baseline_leaks", None),
    "local_net": ("matched_not_whole", None),
    "guessed_label": (
        "guessed_price_leaks",
        {"filters": [[{"field": "merchant", "op": "contains", "word": "500ml"}]]},
    ),
    "overlap": ("备注", None),
}


def check_exclusions(text):
    rows = [line.strip("|").split("|") for line in text.splitlines() if line.startswith("| ")]
    assert len(rows) == len(EXCLUDED) + 1
    found = {}
    for row in rows[1:]:
        code, operation, reason, explanation, alternative, dimension = map(str.strip, row)
        assert dimension in {"金额保护", "内容隐私", "行为隐私", "计算正确性", "系统资源"}
        assert operation and explanation and alternative
        if reason == "备注":
            assert len(explanation) >= 15
        assert reason == "备注" or reason in REQUIRED
        found[code] = reason
    assert found == {key: value[0] for key, value in EXCLUDED.items()}


def test_exclusions_inventory():
    text = (FORMAL / "exclusions.md").read_text("utf-8")
    check_exclusions(text)
    for broken in (
        text.replace("threshold_leaks", "备注"),
        text.replace("| overlap |", "| other |"),
        re.sub(r"备注 \|[^|]+\|", "备注 | |", text),
    ):
        with pytest.raises(AssertionError):
            check_exclusions(broken)


@pytest.mark.parametrize("code", EXCLUDED)
def test_excluded_operations(code, tmp_path):
    from beancount_ui.analysis.privacy import QueryBudget
    from beancount_ui.analysis.queries import Query

    ledger = sample(tmp_path)
    scope = Scope(start="2026-01-01", end="2026-05-31", currency="CNY", mode="deep")
    tools = Tools(Book(ledger, scope))
    if args := EXCLUDED[code][1]:
        with pytest.raises(ValueError):
            tools.dispatch("get_statistics", {"group": "month", **args})
    elif code == "bql":
        with pytest.raises(ValueError):
            tools.dispatch(
                "query_bql",
                {
                    "query": "SELECT date, account, payee, narration, number, currency "
                    "WHERE number > 40"
                },
            )
    elif code == "raw_memo":
        read = Tools(Book(ledger, scope.model_copy(update={"memo": "read"})))
        value = read.dispatch("get_statistics", {"group": "transactions"}).data
        assert "500ml" not in str(value)
        assert value["rows"][0]["posting_memo"].startswith("分录备注_")
    elif code == "overlap":
        tools = Tools(Book(ledger, scope.model_copy(update={"mode": "summary"})))
        budget = QueryBudget()
        budget.admit(tools.book, Query(group="account", month="2026-02"))
        with pytest.raises(ValueError):
            budget.admit(tools.book, Query(group="month", account="Expenses:Food", month="2026-02"))
    else:
        locked = Scope(
            **(
                scope.model_dump()
                | {
                    "memo": "local",
                    "conditions": [[{"field": "posting_memo", "op": "contains", "word": "500ml"}]],
                }
            )
        )
        tools = Tools(Book(ledger, locked))
        args = {"condition": tools.info()["condition"], "group": "month"}
        data = tools.dispatch("get_statistics", args).data
        assert data["rows"]
        with pytest.raises(ValueError):
            if code == "local_net":
                token = tools.dispatch(
                    "calculate", dict(dataset=data["id"], field="net", operation="sum")
                ).data["value"]
                tools.dispatch("finish_answer", {"text": "整体结余为" + token})
            elif code == "baseline":
                tools.dispatch("expense_share", dict(dataset=data["id"]))
            elif code == "rewrite":
                tools.dispatch("get_statistics", args | {"month": "2026-01"})
            else:
                assert code == "matched_row"
                tools.dispatch("get_statistics", args | {"group": "transactions"})
