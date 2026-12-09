"""Date-based views across all included files; amounts stay decimal strings."""

import hashlib
from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal
from itertools import islice
from zoneinfo import ZoneInfo

from beancount.core import data

from .ledger import Ledger, LedgerError, Snapshot, git_info
from .posting_form import read_form


def source_span(snapshot: Snapshot, entry, lines: list[str]) -> tuple[str, int, int, str]:
    name = entry.meta["filename"]
    start = entry.meta["lineno"] - 1
    end = start + 1
    # Stop at a top-level directive/comment; trailing separators are not part of the record.
    for i in range(start + 1, len(lines)):
        if lines[i].strip() and not lines[i][0].isspace():
            break
        if lines[i].strip():
            end = i + 1
    return name, start, end, "".join(lines[start:end])


def transaction_kind(entry: data.Transaction) -> str:
    debits = {p.account.split(":", 1)[0] for p in entry.postings if p.units.number > 0}
    credits = {p.account.split(":", 1)[0] for p in entry.postings if p.units.number < 0}
    # Cash pays down a liability; a fee or rebate can share the transaction.
    if (
        "order-ref" not in entry.meta
        and {"Liabilities"} <= debits <= {"Liabilities", "Expenses"}
        and {"Assets"} <= credits <= {"Assets", "Income"}
    ):
        return "还款"
    if any(p.account.startswith("Expenses:") for p in entry.postings):
        return "消费"
    if any(p.account.startswith("Income:") for p in entry.postings):
        return "收入"
    return "转账 / 还款"


def transactions(snapshot: Snapshot) -> list[dict]:
    if snapshot.records is not None:
        return snapshot.records
    result = []
    lines_by_file = {}
    occurrences: dict[str, int] = defaultdict(int)
    for entry in snapshot.entries:
        if not isinstance(entry, data.Transaction):
            continue
        name = entry.meta["filename"]
        if name not in lines_by_file:
            lines_by_file[name] = snapshot.files[name].decode("utf-8-sig").splitlines(keepends=True)
        name, start, end, raw = source_span(snapshot, entry, lines_by_file[name])
        fingerprint = hashlib.sha256((name + "\0" + raw).encode()).hexdigest()
        ordinal = occurrences[fingerprint]
        occurrences[fingerprint] += 1
        identity = f"{fingerprint}:{ordinal}"
        postings = [
            {
                "account": p.account,
                "amount": str(p.units.number),
                "currency": p.units.currency,
                "note": str((p.meta or {}).get("memo", "")),
            }
            for p in entry.postings
        ]
        simple = (
            len(entry.postings) == 2
            and entry.postings[0].units.number >= 0
            and all(p.cost is None and p.price is None for p in entry.postings)
            and entry.postings[0].units.currency == entry.postings[1].units.currency
            and entry.postings[0].units.number == -entry.postings[1].units.number
            and entry.postings[0].account.startswith("Expenses:")
            and entry.postings[1].account.startswith(("Assets:", "Liabilities:"))
        )
        result.append(
            {
                "id": identity,
                "metadata": {k: str(v) for k, v in entry.meta.items() if k.startswith("order-")},
                "date": str(entry.date),
                "payee": entry.payee or "",
                "narration": entry.narration,
                "tags": sorted(entry.tags),
                "kind": transaction_kind(entry),
                "postings": postings,
                "file": name,
                "line": start + 1,
                "end": end,
                "raw": raw,
                "simple": simple,
                "posting_form": read_form(raw, len(entry.postings), validated_entry=entry),
                "readonly": name.startswith("gnucash/"),
                "note": str(entry.meta.get("memo", "")),
            }
        )
    snapshot.records = result
    return result


def search_transactions(snapshot: Snapshot, keyword: str, page: int) -> dict:
    if snapshot.errors:
        raise LedgerError("账本校验失败，暂时无法搜索历史记录")
    terms = keyword.casefold().split()

    def matches(row):
        if not terms:
            return True
        content = f"{row['date']} {row['payee']} {row['narration']} {row['note']} {row['raw']}"
        content = content.casefold()
        return all(term in content for term in terms)

    size = 12
    records = transactions(snapshot)
    offset = min((page - 1) * size, len(records))
    history = filter(matches, reversed(records))
    rows = list(islice(history, offset, offset + size + 1))
    return {"transactions": rows[:size], "has_more": len(rows) > size}


def accounts_at(snapshot: Snapshot, day: date) -> list[dict]:
    accounts = {}
    for entry in snapshot.entries:
        if entry.date > day:
            continue
        if isinstance(entry, data.Open):
            accounts[entry.account] = {"name": entry.account, "currencies": entry.currencies or []}
        elif isinstance(entry, data.Close):
            accounts.pop(entry.account, None)
    return sorted(accounts.values(), key=lambda account: account["name"])


def daily_view(ledger: Ledger, day: date | None = None, payee="", narration="", account=""):
    day = day or datetime.now(ZoneInfo("Asia/Shanghai")).date()
    latest = ledger.refresh()
    snapshot = ledger.last_valid or latest
    rows = (
        []
        if snapshot.errors
        else [row for row in transactions(snapshot) if row["date"] == str(day)]
    )
    totals: dict[str, Decimal] = defaultdict(Decimal)
    income: dict[str, Decimal] = defaultdict(Decimal)
    for row in rows:
        for posting in row["postings"]:
            if posting["account"].startswith("Expenses:"):
                totals[posting["currency"]] += Decimal(posting["amount"])
            if posting["account"].startswith("Income:"):
                income[posting["currency"]] -= Decimal(posting["amount"])
    filtered = [
        row
        for row in rows
        if payee.casefold() in row["payee"].casefold()
        and narration.casefold() in row["narration"].casefold()
        and any(account.casefold() in p["account"].casefold() for p in row["postings"])
    ]
    references = {
        row["metadata"]["order-ref"] for row in filtered if "order-ref" in row["metadata"]
    }
    if references:
        # Resolve against the whole ledger, not the selected day or visible filters.
        from .orders import orders

        sources = defaultdict(list)
        for order in orders(snapshot):
            if order["key"] in references:
                sources[order["key"]].append(order)
        linked = []
        for row in filtered:
            reference = row["metadata"].get("order-ref")
            if reference is None:
                linked.append(row)
                continue
            matches = sources[reference]
            source = matches[0] if len(matches) == 1 else None
            linked.append(
                row
                | {
                    "related_order": {
                        key: source[key]
                        for key in (
                            "key",
                            "date",
                            "payee",
                            "narration",
                            "note",
                            "total",
                            "currency",
                            "file",
                            "line",
                            "raw",
                        )
                    }
                    if source
                    else None,
                }
            )
        filtered = linked
    return {
        "identity": hashlib.sha256(str(ledger.settings.ledger_dir.resolve()).encode()).hexdigest(),
        "date": str(day),
        "revision": latest.revision,
        "view_revision": snapshot.revision,
        "stale": bool(latest.errors),
        "errors": latest.errors,
        "transactions": filtered,
        "day_count": len(rows),
        "expenses": {k: str(v) for k, v in totals.items()},
        "income": {k: str(v) for k, v in income.items()},
        "accounts": accounts_at(snapshot, day),
        "completions": entry_completions(snapshot),
        "sync": git_info(ledger.settings.ledger_dir)["sync"],
    }


def entry_completions(snapshot: Snapshot) -> dict[str, list[str]]:
    """Distinct history, newest first, independent of the visible day and filters."""
    values = {key: {} for key in ("payees", "narrations", "currencies", "tags", "links")}
    if not snapshot.errors:
        for entry in reversed(snapshot.entries):
            if not isinstance(entry, data.Transaction):
                continue
            for key, items in (
                ("payees", [entry.payee]),
                ("narrations", [entry.narration]),
                ("currencies", [p.units.currency for p in entry.postings]),
                ("tags", sorted(entry.tags)),
                ("links", sorted(entry.links)),
            ):
                for item in items:
                    if item:
                        values[key][item] = None
    return {key: list(items) for key, items in values.items()}
