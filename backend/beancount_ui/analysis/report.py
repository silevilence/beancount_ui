"""Bind report components to evidence. Only the local response contains restored values."""

import re
import unicodedata
from dataclasses import asdict
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from ..statistics import totals
from .calculations import Finding
from .privacy import NUMBER, Visibility
from .queries import TIME, Dataset


class Table(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dataset: str


class Chart(Table):
    chart: Literal["line", "bar", "pie"]
    field: Literal["income", "expenses", "net", "both"] = "expenses"


class Section(BaseModel):
    model_config = ConfigDict(extra="forbid")
    finding: str
    advice: str = Field(default="", max_length=160)


def supported(chart: Chart, data: Dataset):
    rows = data.rows
    if not rows or data.truncated or data.spec.group == "transactions":
        return False
    if chart.chart == "line":
        return data.spec.group in TIME and 2 <= len(rows) <= 60
    if chart.field == "both":
        return False
    if chart.chart == "bar":
        return len(rows) <= 60
    if chart.field == "net" or len(rows) > 10:
        return False
    values = [Decimal(r[chart.field]) for r in rows]
    return min(values) >= 0 and sum(values) > 0


def source(view: Visibility, data: Dataset):
    """Local, snapshot-bound data for display, verification and explicit saves."""
    spec = data.spec
    rows = data.rows
    scope = view.scope

    def local_row(row):
        item = row.copy()
        if scope.hide_merchant:
            if spec.group == "merchant" and "merchant" not in item:
                item["label"] = view.name("merchant", item["label"])
            if "merchant" in item:
                item["merchant"] = view.name("merchant", item["merchant"])
        if scope.hide_note:
            item.pop("narration", None)
        return item

    conditions = spec.model_dump()
    if spec.merchant and scope.hide_merchant:
        conditions["merchant"] = view.name("merchant", spec.merchant)
    total = None
    if rows and not data.truncated:
        total = totals(
            sum(Decimal(r["income"]) for r in rows), sum(Decimal(r["expenses"]) for r in rows)
        )
    details = []
    more = False
    if scope.deep and spec.group != "transactions":
        _, _, entries = view.book.matching(spec)
        details = [local_row(e.detail()) for e in entries[:100]]
        more = len(entries) > 100
    return {
        "spec": conditions,
        "query": data.query,
        "truncated": data.truncated,
        "rows": [local_row(row) for row in rows],
        "totals": total,
        "details": details,
        "more_details": more,
    }


def local_finding(view: Visibility, finding: Finding):
    item = asdict(finding)
    if finding.group == "merchant" and view.scope.hide_merchant:
        item["labels"] = [view.name("merchant", label) for label in finding.labels]
        for row in item["rows"]:
            row["label"] = view.name("merchant", row["label"])
    return item


class Layout:
    def __init__(self):
        self.blocks = []
        self.warnings = []

    def add(
        self,
        name,
        args,
        datasets: dict[str, Dataset],
        findings: dict[str, Finding],
        view: Visibility,
    ):
        if name == "add_section":
            request = Section.model_validate(args)
            finding = findings.get(request.finding)
            if not finding:
                raise ValueError("结论必须引用本次计算")
            # All factual sentences are populated locally. Model prose is limited to advice.
            advice = request.advice.strip()
            if advice and (
                not advice.startswith(("建议", "可以", "可考虑"))
                or NUMBER.search(advice)
                or re.search(r"[<>#{}¥$%]|https?://|增长了|下降了", advice)
                or view.question(advice)
                != (unicodedata.normalize("NFKC", advice) if view.scope.protect else advice)
            ):
                raise ValueError("建议不能包含无来源的数字或页面代码")
            block = {
                "kind": "section",
                "dataset": finding.dataset,
                "finding": local_finding(view, finding),
                "advice": advice,
            }
        else:
            request = (Chart if name == "add_chart" else Table).model_validate(args)
            data = datasets.get(request.dataset)
            if not data:
                raise ValueError("图表必须引用本次查询")
            block = {"dataset": data.id, "kind": "table"}
            if isinstance(request, Chart):
                if supported(request, data):
                    block.update(kind=request.chart, field=request.field)
                else:
                    self.warnings.append("图表数据不适用，已改用表格。")
            if name == "add_metric":
                if data.rows and not data.truncated:
                    block["kind"] = "metric"
                else:
                    self.warnings.append("无结果或数据不完整，无法显示总额。")
        if block not in self.blocks:
            self.blocks.append(block)
        return {"added": block["kind"]}

    def build(self, question, steps, view, datasets, findings, prior=None):
        blocks = list(self.blocks)
        warnings = list(self.warnings)
        if any(not step["ok"] for step in steps):
            warnings.append("部分工具请求未通过校验，报告只使用核实过的数据。")
        if not blocks:
            warnings.append("模型没有指定有效的报告布局，已保留可核对的查询结果。")
            blocks = [
                {"kind": "table", "dataset": d.id}
                for d in datasets.values()
                if not prior or d.id not in prior
            ]
            blocks.extend(
                {
                    "kind": "section",
                    "dataset": f.dataset,
                    "finding": local_finding(view, f),
                    "advice": "",
                }
                for f in findings.values()
                if not prior or f.id not in prior
            )
        sources = {
            key: source(view, datasets[key]) for key in dict.fromkeys(b["dataset"] for b in blocks)
        }
        if any(s["truncated"] for s in sources.values()):
            warnings.append("部分查询被截断，仅显示前 1000 行，不参与计算。")
        return {
            "question": question,
            "steps": steps.copy(),
            "blocks": blocks,
            "sources": sources,
            "empty": not any(s["rows"] for s in sources.values()),
            "warnings": list(dict.fromkeys(warnings)),
        }
