"""Read-only analyses. Only Finding.visible may cross the model boundary."""

import re
from calendar import monthrange
from collections import defaultdict
from datetime import date
from decimal import Decimal, localcontext
from statistics import median

from ..statistics import account_kind, periods
from .answers import AnswerIssue
from .calculations import Finding, Insight, anomaly_indices, rounded
from .evidence import (
    BudgetDetails,
    Direction,
    ExclusionDetails,
    MatchedBudgetDetails,
    PurchaseDetails,
    Receipt,
    mentions_account,
)
from .privacy import QueryBudget, opaque
from .queries import TIME, Book, Dataset, Query, period_label


def direction(first, last) -> Direction:
    return "增加" if last > first else "减少" if last < first else "持平"


def expense_finding(book: Book, data: Dataset, name: Insight):
    book.require_complete(data)
    if data.query:
        raise ValueError("需要完整、已授权的统计查询")
    return Finding(opaque("f_"), data.id, data.spec.group, name, "expenses", data.currency)


def purchases(book: Book, data: Dataset, name: Insight) -> Finding:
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
        result.local = PurchaseDetails(rows)
        a, b = samples[0], samples[-1]
        if len(rows) == 1:
            result.observation = "只有一个时段，无法比较"
        elif not a or not b:
            result.observation = "首期或末期没有正支出记录，无法比较"
        else:
            result.labels = [data.rows[0]["label"], data.rows[-1]["label"]]
            changes = result.local.changes
            changes["count"] = direction(len(a), len(b))
            changes["frequency"] = direction(len(a) * days[-1], len(b) * days[0])
            result.observation = (
                f"首末期消费笔数{changes['count']}，按天折算频率{changes['frequency']}"
            )
            if name == "purchase_size":
                first, last = (Decimal(data.rows[i]["expenses"]) for i in (0, -1))
                changes["mean"] = direction(sum(a) * len(b), sum(b) * len(a))
                changes["median"] = direction(median(a), median(b))
                changes["expenses"] = direction(first, last)
                result.observation += (
                    f"，笔均支出{changes['mean']}，中位数{changes['median']}"
                    f"，同期净支出{changes['expenses']}"
                    + ("，首末期天数相同" if days[0] == days[-1] else "，首末期天数不同")
                )
        if partial:
            result.observation += "，含非完整时段"
        return result


REDUCTIONS = {"five_percent": 5, "ten_percent": 10, "twenty_percent": 20}


def budget_excluded(account: str, questions: list[str]) -> bool:
    """Honor explicit exclusions, including ordinary names for example accounts."""
    for question in reversed(questions):
        for clause in reversed(re.split(r"[。！？,，;；\n]", question.casefold())):
            if not mentions_account(clause, account):
                continue
            if re.search(
                r"(?:不想|不要|不允许|不能|不可|不|别)(?:再)?(?:动|压缩|减少|降低|下调|调低|削减|调整|砍|省)|"
                r"保留.+(?:不动|不变)|排除",
                clause,
            ):
                return True
            if re.search(
                r"(?:改为|改成|允许|可以|只)(?:再)?(?:动|压缩|减少|降低|下调|调低|削减|调整|砍|省)",
                clause,
            ):
                return False
    return False


def period_analysis(book: Book, data: Dataset, name: Insight, reduction: str = "") -> Finding:
    """Use a fixed denominator locally. Never register the baseline as a dataset."""
    result = expense_finding(book, data, name)
    spec = data.spec
    if book.scope.conditions and not book.scope.compare_period:
        raise ValueError("未授权同期对照")
    if not spec.matched and account_kind(spec.account) != "expenses":
        raise AnswerIssue("请选择具体支出科目或匹配条件")
    start, end, items = book.matching(spec)
    period = [e for e in book.entries if start <= e.day <= end]

    def expenses(entries):
        return sum((e.number for e in entries if account_kind(e.account) == "expenses"), Decimal(0))

    with localcontext(prec=book.precision):
        expense = expenses(items)
        if name == "expense_share":
            result.unit = "%"
            total = expenses(period)
            if total <= 0 or expense < 0:
                result.observation = "同期净支出非正或匹配净支出为负，无法计算占比"
            else:
                result.value = rounded(expense * 100 / total)
                result.observation = "匹配净支出占同期全部净支出的比例，含退款"
            return result
        if expense <= 0:
            result.observation = (
                "匹配净支出非正，无法模拟" if spec.matched else "所选科目没有正的净支出，无法模拟"
            )
            return result
        baseline = -sum(e.number for e in period)
        if name == "simulate_budget":
            percent = REDUCTIONS[reduction]
            result.scenario = reduction
            result.value = rounded(expense * percent / 100)
            result.observation = (
                "仅调低匹配净支出，其余收支不变"
                if spec.matched
                else "模拟下调所选科目，其余收支不变，预计节省额见本地"
            )
        elif name == "exclude_expense":
            percent = 100
            result.value = format(expense, "f")
            result.observation = "仅排除匹配支出分录，含匹配退款，其余收支不变"
        else:
            raise ValueError("不支持的模拟")
        details = MatchedBudgetDetails if spec.matched else BudgetDetails
        result.local = details(
            start=str(start),
            end=str(end),
            reduction=percent,
            expense=format(expense, "f"),
            baseline_net=format(baseline, "f"),
            simulated_net=format(baseline + Decimal(result.value), "f"),
        )
        return result


def net_position(series: list[Decimal], index: int):
    # Descending competition rank: all ties have the same position.
    rank = 1 + sum(n > series[index] for n in series)
    anomaly = index in anomaly_indices(series) if len(series) >= 4 else None
    return rank, anomaly


def exclude_expense(
    book: Book,
    data: Dataset,
    budget: QueryBudget,
    month: str,
    receipt: str,
    *,
    user_mentioned_once: bool,
) -> Finding:
    result = expense_finding(book, data, "exclude_expense")
    spec = data.spec
    if spec.matched and not receipt:
        if month and month != spec.month:
            raise ValueError("请使用已确认的查询时段")
        return period_analysis(book, data, "exclude_expense")
    if spec.filters:
        raise ValueError("匹配部分商品不能排除整笔交易")
    if month and spec.month and month != spec.month:
        raise ValueError("月份与授权查询不一致")
    month = month or spec.month
    if spec.group == "transactions" and not receipt:
        raise AnswerIssue("流水模拟必须选择返回的 receipt，不能自动扩大为整类支出。")
    source = None
    if receipt:
        if not book.scope.deep or spec.group != "transactions" or receipt not in data.receipts:
            raise ValueError("未授权的交易代号")
        _, _, entries = book.matching(spec)
        transaction = data.receipts[receipt]
        items = [e for e in entries if e.transaction == transaction]
        source = Receipt(
            row=next(i for i, e in enumerate(entries, 1) if e.transaction == transaction),
            merchant=items[0].merchant,
            accounts=sorted({e.account for e in items if account_kind(e.account) == "expenses"}),
        )
        day = str(items[0].day)
        if month and month != day[:7]:
            raise ValueError("交易不在所选月份")
        month = day[:7]
    else:
        if not month or account_kind(spec.account) != "expenses" or spec.merchant:
            raise AnswerIssue("整类模拟需要一个月和一个具体支出科目，不能自动排除全部支出。")
        selected = Query(group="month", month=month, account=spec.account)
        budget.admit(book, selected)
        _, _, items = book.matching(selected)
        day = ""

    with localcontext(prec=book.precision):
        removed = sum(
            (e.number for e in items if account_kind(e.account) == "expenses"), Decimal(0)
        )
        if removed <= 0:
            result.observation = "没有可排除的正支出"
            return result
        baseline = book.query(Query(group="month"))
        if baseline.truncated:
            raise ValueError("无法使用截断的月份序列")
        values = [Decimal(r["net"]) for r in baseline.rows]
        index = [r["label"] for r in baseline.rows].index(month)
        original = values[index]
        rank, anomaly = net_position(values, index)
        values[index] += removed
        new_rank, new_anomaly = net_position(values, index)

    result.group = "month"
    result.field = "net"
    result.labels = [month]
    result.value = format(removed, "f")
    target = "该笔交易中选中的支出" if receipt else "当月该科目全部净支出"
    result.observation = f"假设排除{target}，结余排名" + ("上升" if new_rank < rank else "不变")
    if new_anomaly is None:
        result.observation += "，月份不足，无法判断结余异常"
    else:
        result.observation += "，原结余" + ("异常" if anomaly else "未见异常")
        result.observation += "，模拟后" + ("异常" if new_anomaly else "未见异常")
    result.local = ExclusionDetails(
        selection="receipt" if receipt else "category",
        date=day,
        baseline_net=format(original, "f"),
        simulated_net=format(values[index], "f"),
        baseline_rank=rank,
        simulated_rank=new_rank,
        baseline_anomaly=anomaly,
        simulated_anomaly=new_anomaly,
        user_mentioned_once=user_mentioned_once,
        receipt=source,
    )
    return result
