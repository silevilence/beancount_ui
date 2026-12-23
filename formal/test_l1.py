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
    "canonical_scale",
    "rankPreserved",
    "reconstruct",
    "query_scale",
    "calculation_scale",
    "insight_scale",
    "selected_scale",
    "expense_scale",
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
    verified = set()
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
            out.write(f'\n2026-{month:02}-01 * "Cafe" "lunch"\n')
            for amount in amounts:
                out.write(f"  Expenses:Food {amount} CNY\n")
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
    assert actual == expected
