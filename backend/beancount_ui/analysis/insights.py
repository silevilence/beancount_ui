"""Read-only analyses. Only Finding.visible may cross the model boundary."""

from calendar import monthrange
from collections import defaultdict
from datetime import date
from decimal import Decimal, localcontext
from statistics import median

from ..statistics import account_kind, periods
from .calculations import Finding, rounded
from .privacy import opaque
from .queries import TIME, Book, Dataset, period_label


def direction(first, last):
    return "增加" if last > first else "减少" if last < first else "持平"


def expense_finding(book: Book, data: Dataset, name: str):
    if (
        data.truncated
        or data.query
        or data.revision != book.revision
        or data.currency != book.scope.currency
        or not book.scope.permits(data.spec.group)
    ):
        raise ValueError("需要完整、已授权的统计查询")
    return Finding(opaque("f_"), data.id, data.spec.group, name, "expenses", data.currency)


def purchases(book: Book, data: Dataset, name: str) -> Finding:
    result = expense_finding(book, data, name)
    grain = data.spec.group
    if grain not in TIME:
        raise ValueError("需要按时间分组")
    start, end, entries = book.matching(data.spec)
    if not data.rows:
        result.observation = "没有匹配记录，无法比较"
        return result
    # Sum the expense side within each filtered receipt first. Refund-only
    # receipts are not purchases, while an in-receipt discount reduces its cost.
    groups = defaultdict(dict)
    with localcontext(prec=book.precision):
        for entry in entries:
            if account_kind(entry.account) == "expenses":
                group = groups[period_label(entry.day, grain)]
                group[entry.transaction] = group.get(entry.transaction, 0) + entry.number

        rows, samples, days = [], [], []
        partial = False
        for _, left, right in periods(start, end, grain):
            day = date.fromisoformat(left)
            span = (date.fromisoformat(right) - day).days + 1
            days.append(span)
            if grain == "month":
                partial |= span != monthrange(day.year, day.month)[1]
            elif grain == "week":
                partial |= span != 7
            amounts = [x for x in groups[period_label(day, grain)].values() if x > 0]
            samples.append(amounts)
            rows.append(
                {
                    "start": left,
                    "end": right,
                    "count": len(amounts),
                    "per_30_days": rounded(Decimal(30 * len(amounts)) / span),
                }
            )
            if name == "purchase_size":
                rows[-1].update(
                    mean=rounded(sum(amounts) / len(amounts)) if amounts else None,
                    median=rounded(median(amounts)) if amounts else None,
                )
        result.local = {"periods": rows}
        a, b = samples[0], samples[-1]
        if len(rows) == 1:
            result.observation = "只有一个时段，无法比较"
        elif not a or not b:
            result.observation = "首期或末期没有正支出记录，无法比较"
        else:
            result.labels = [data.rows[0]["label"], data.rows[-1]["label"]]
            result.observation = (
                "首末期消费笔数"
                + direction(len(a), len(b))
                + "，按天折算频率"
                + direction(len(a) * days[-1], len(b) * days[0])
            )
            if name == "purchase_size":
                result.observation += (
                    "，笔均支出"
                    + direction(sum(a) * len(b), sum(b) * len(a))
                    + "，中位数"
                    + direction(median(a), median(b))
                )
        if partial:
            result.observation += "，含非完整时段"
        return result
