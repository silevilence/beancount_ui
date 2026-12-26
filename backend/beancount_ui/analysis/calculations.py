"""Calculations select a fixed column of a complete result, never model-supplied numbers."""

from dataclasses import dataclass
from dataclasses import field as list_field
from decimal import ROUND_HALF_UP, Decimal, localcontext
from fractions import Fraction
from statistics import median, pstdev
from typing import Literal

from pydantic import BaseModel, ConfigDict

from .evidence import BudgetDetails, ExclusionDetails, PurchaseDetails
from .privacy import Visibility, opaque
from .queries import TIME, Book, Dataset, Entry, aggregate

Field = Literal["income", "expenses", "net"]
Insight = Literal[
    "purchase_frequency", "purchase_size", "expense_share", "simulate_budget", "exclude_expense"
]
Operation = Literal[
    "sum",
    "difference",
    "mean",
    "median",
    "min",
    "max",
    "stddev",
    "share",
    "growth",
    "mom",
    "yoy",
    "compare",
    "rank",
    "trend",
    "anomaly",
    "contribution",
    "concentration",
    "volatility",
    "recurring",
]


class Calculation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation: Operation
    field: Field = "expenses"


@dataclass
class Finding:
    id: str
    dataset: str
    group: str
    operation: Operation | Insight
    field: Field
    unit: str
    observation: str = ""
    value: str | None = None
    # Local display only. Never include this amount in the model projection.
    top_amount: str | None = None
    labels: list[str] = list_field(default_factory=list)
    fastest_growth: list[str] = list_field(default_factory=list)
    rows: list[dict] = list_field(default_factory=list)
    total: str | None = None
    breakdown: list[dict] = list_field(default_factory=list)

    # Browser-only evidence, never projected by visible().
    local: PurchaseDetails | BudgetDetails | ExclusionDetails | None = None
    matched_net: bool = False
    scenario: str = ""  # Public preset chosen by the model, never a measured ratio.

    def visible(self, view: Visibility):
        labels = [view.label(self.group, s) for s in self.labels[:5]]

        def number(index, field, value, unit, label=""):
            return view.number(
                self.id, index, field, value, unit, label, matched_net=self.matched_net
            )

        single = self.operation in {"min", "max", "share", "concentration"}
        result = {
            "id": self.id,
            "dataset": self.dataset,
            "operation": self.operation,
            **({"scenario": self.scenario} if self.scenario else {}),
            "field": self.field,
            "group": self.group,
            "observation": ("匹配净收支 · " if self.matched_net else "") + self.observation,
            "labels": labels,
            "fastest_growth": [view.label(self.group, s) for s in self.fastest_growth[:5]],
            "value": (
                number(
                    0,
                    self.operation,
                    self.value,
                    self.unit,
                    labels[0] if single and labels else "",
                )
                if self.value is not None
                else None
            ),
            "unit": "%" if self.unit == "%" else view.currency,
        }
        if self.total is not None:
            result["total"] = number(0, "total", self.total, view.scope.currency)
            result["breakdown"] = []
            for i, row in enumerate(self.breakdown):
                label = view.label(self.group, row["label"])
                result["breakdown"].append(
                    {
                        "label": label,
                        "amount": number(i, "amount", row["amount"], view.scope.currency, label),
                        "share": result["value"]
                        if i == 0
                        else number(i, "share", row["share"], "%", label),
                    }
                )
        if self.operation == "contribution" and self.labels:
            result["changes"] = []
            for i, label in enumerate(labels):
                row = self.rows[i]
                change = {
                    "label": label,
                    "difference": number(i, "difference", row["difference"], self.unit, label),
                }
                for field in ("growth", "contribution"):
                    if row[field] is not None:
                        change[field] = number(i, "change_" + field, row[field], "%", label)
                result["changes"].append(change)
        return result


def rounded(value: Decimal):
    return format(value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), "f")


def rate(change: Decimal, base: Decimal):
    return rounded(100 * change / base) if base > 0 else None


def category_history(book: Book, result: Dataset, finding: Finding):
    """Compare the two calendar endpoints, including missing categories as zero."""
    spec = result.spec
    if (
        spec.group not in {"account", "merchant", "narration", "transaction_memo", "posting_memo"}
        or spec.month
        or result.query
    ):
        finding.observation = "需要跨月的分类或商家汇总"
        return
    start, end, items = book.matching(spec)
    first_month, last_month = str(start)[:7], str(end)[:7]
    if first_month == last_month:
        finding.observation = "需要至少两个月"
        return
    by_month: dict[str, list[Entry]] = {}
    for item in items:
        by_month.setdefault(str(item.day)[:7], []).append(item)
    if finding.operation == "recurring":
        # At least three consecutive calendar months with nonzero net activity.
        runs = {}
        matches = set()
        for month, entries in sorted(by_month.items()):
            index = int(month[:4]) * 12 + int(month[-2:])
            for row in aggregate(entries, spec, start, end):
                if not Decimal(row[finding.field]):
                    continue
                name = row["label"]
                previous, count = runs.get(name, (-1, 0))
                count = count + 1 if index == previous + 1 else 1
                runs[name] = (index, count)
                if count >= 3:
                    matches.add(name)
        finding.labels = sorted(matches)
        finding.observation = "连续至少三个月有记录" if matches else "未发现连续三个月的记录"
        return

    def month_values(month):
        return {
            r["label"]: Decimal(r[finding.field])
            for r in aggregate(by_month.get(month, []), spec, start, end)
        }

    first, last = month_values(first_month), month_values(last_month)
    difference = sum(last.values(), Decimal(0)) - sum(first.values(), Decimal(0))
    finding.value = format(difference, "f")
    growth_rates = {}
    for row in result.rows:
        name = row["label"]
        a, b = first.get(name, Decimal(0)), last.get(name, Decimal(0))
        if not a and not b:
            continue
        if b > a > 0:
            growth_rates[name] = Fraction(b - a) / Fraction(a)
        finding.rows.append(
            {
                "label": name,
                "first": format(a, "f"),
                "last": format(b, "f"),
                "difference": format(b - a, "f"),
                "growth": rate(b - a, a),
                "contribution": rate(b - a, difference),
            }
        )
    finding.rows.sort(key=lambda row: Decimal(row["difference"]), reverse=True)
    if growth_rates:
        fastest = max(growth_rates.values())
        finding.fastest_growth = [
            name for name, growth in growth_rates.items() if growth == fastest
        ]
    finding.labels = [r["label"] for r in finding.rows if Decimal(r["difference"]) > 0]
    finding.observation = "按首末月增量从高到低" if finding.labels else "首末月无增长项"
    if difference <= 0:
        finding.observation += "，总增量非正，不计算贡献比例"


def anomaly_indices(values: list[Decimal]) -> list[int]:
    center = median(values)
    spread = median([abs(v - center) for v in values])
    threshold = max(3 * spread, abs(center) * Decimal(".3"))
    return [i for i, v in enumerate(values) if abs(v - center) > threshold]


def calculate(book: Book, source: Dataset, request: Calculation) -> Finding:
    book.require_complete(source)
    op, key = request.operation, request.field
    group = source.spec.group
    result = Finding(opaque("f_"), source.id, group, op, key, source.currency)
    if not source.rows:
        result.observation = "没有匹配的收支"
        return result
    with localcontext(prec=book.precision):
        if op in {"contribution", "recurring"}:
            category_history(book, source, result)
            return result
        values = [Decimal(row[key]) for row in source.rows]
        labels = [row["label"] for row in source.rows]
        first, last = values[0], values[-1]
        total = sum(values)
        ordered = sorted(range(len(values)), key=values.__getitem__, reverse=True)
        if op in {"difference", "growth", "compare", "mom", "yoy", "trend", "anomaly"} and (
            group not in TIME or len(values) < 2
        ):
            result.observation = "需要至少两个时段的汇总"
            return result
        if op in {"sum", "mean", "min", "max", "median", "stddev"}:
            if op == "sum" and group == "merchant" and not source.spec.merchant:
                result.observation = "全部商家合计"
            exact = {
                "sum": lambda: total,
                "min": lambda: min(values),
                "max": lambda: max(values),
                "median": lambda: median(values),
            }
            if op in exact:
                result.value = format(exact[op](), "f")
            else:
                result.value = rounded(total / len(values) if op == "mean" else pstdev(values))
            if op in {"max", "min"}:
                result.labels = [labels[values.index(Decimal(result.value))]]
        elif op == "difference":
            result.value = format(last - first, "f")
        elif op in {"growth", "mom", "yoy"}:
            result.unit = "%"
            if op != "growth":
                lag = 1 if op == "mom" else 12
                if group != "month" or len(values) <= lag:
                    result.observation = "缺少可比较的基期月份"
                    return result
                first = values[-1 - lag]
                result.labels = [labels[-1 - lag], labels[-1]]
            result.value = rate(last - first, first)
            result.observation = (
                ("增加" if last > first else "减少" if last < first else "持平")
                if first > 0
                else "基期非正，不计算增幅"
            )
        elif op == "compare":
            result.observation = (
                "末期高于首期" if last > first else "末期低于首期" if last < first else "首末持平"
            )
        elif op == "rank":
            result.labels = [labels[i] for i in ordered[:5]]
            result.observation = "从高到低，最多五项"
        elif op in {"share", "concentration"}:
            result.unit = "%"
            if total <= 0 or min(values) < 0:
                result.observation = "存在负值或合计非正，不计算占比"
                return result
            result.labels = [labels[ordered[0]]]
            result.top_amount = format(max(values), "f")
            result.value = rate(max(values), total)
            result.total = format(total, "f")
            result.breakdown = [
                {
                    "label": labels[i],
                    "amount": format(values[i], "f"),
                    "share": rate(values[i], total),
                }
                for i in ordered[:5]
            ]
            result.observation = "最高项占比"
            if op == "concentration":
                result.observation = (
                    "最高项占比过半" if max(values) * 2 > total else "最高项占比不超过一半"
                )
        elif op == "trend":
            slopes = [b - a for a, b in zip(values[:-1], values[1:], strict=True)]
            if not any(slopes):
                result.observation = "持平"
            elif min(slopes) >= 0:
                result.observation = "持续上升" if min(slopes) > 0 else "稳中有升"
            elif max(slopes) <= 0:
                result.observation = "持续下降" if max(slopes) < 0 else "稳中有降"
            else:
                result.observation = (
                    "波动上升" if last > first else "波动下降" if last < first else "波动后持平"
                )
        elif op == "anomaly":
            if len(values) < 4:
                result.observation = "少于四个时段，样本不足"
                return result
            result.labels = [labels[i] for i in anomaly_indices(values)]
            result.observation = "偏离中位数，建议核对" if result.labels else "未发现明显异常"
        elif op == "volatility":
            if len(values) < 3 or not total:
                result.observation = "样本不足或均值为零"
                return result
            # 2 * population standard deviation > |mean|, without a
            # rounded square root or a rounded division near the boundary.
            square = total * total
            variance = len(values) * sum(v * v for v in values) - square
            result.observation = "波动较大" if 4 * variance > square else "波动较小"
    return result
