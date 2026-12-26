"""Bind report components to evidence. Only the local response contains restored values."""

from dataclasses import asdict
from decimal import Decimal, localcontext
from typing import Literal

from pydantic import BaseModel, ConfigDict

from ..statistics import totals
from .answers import AnswerIssue, calendar_months, check_answer, check_evidence
from .calculations import Finding
from .conditions import describe
from .evidence import ExclusionDetails, PurchaseDetails
from .inline import distribution, resolve_answer, supplement
from .privacy import Visibility
from .queries import TIME, Dataset, Query


class Table(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dataset: str


class Chart(Table):
    chart: Literal["line", "bar", "pie"]
    field: Literal["income", "expenses", "net", "both"] = "expenses"


ADVICE = {
    "": "",
    "核对餐饮": "建议核对餐饮明细。",
    "餐饮预算": "建议按月核对餐饮账单，设置预算提醒。",
    "核对购物": "建议核对异常月份的购物与退货记录。",
    "检查分类": "建议核对分类和入账日期，检查是否有漏记或重复记账。",
    "检查固定开支": "建议检查固定开支，确认是否还有不常用的订阅。",
    "对比月份": "建议逐月核对差异，把偶发的大额支出和日常开销分开看。",
    "核对收入": "建议核对收入来源及入账时间，区分固定收入和偶发收入。",
    "分类预算": "建议为主要支出类别设置月度预算，月底对照实际支出。",
    "跟踪结余": "建议按月跟踪结余变化，留意固定开支占比。",
    "核对商家": "建议查看相关商家流水，区分消费频次和单次开支的影响。",
}


class Section(BaseModel):
    model_config = ConfigDict(extra="forbid")
    finding: str
    advice: Literal[*ADVICE] = ""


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
    return min(values) >= 0 and max(values) > 0


def local_conditions(view: Visibility, spec: Query):
    conditions = spec.model_dump(exclude={"filters"})
    if spec.filters:
        conditions["condition"] = describe(spec.filters)
    if spec.merchant and view.scope.hide_merchant:
        conditions["merchant"] = view.name("merchant", spec.merchant)
    return conditions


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

    total = None
    if rows and not data.truncated:
        with localcontext(prec=view.book.precision):
            total = totals(
                sum(Decimal(r["income"]) for r in rows), sum(Decimal(r["expenses"]) for r in rows)
            )
    details = []
    more = False
    if scope.deep and spec.group != "transactions":
        _, _, entries = view.book.matching(spec)
        for entry in entries[:100]:
            detail = local_row(entry.detail())
            if scope.memo != "off":
                detail.update(
                    transaction_memo=entry.transaction_memo, posting_memo=entry.posting_memo
                )
            details.append(detail)
        more = len(entries) > 100
    return {
        "spec": local_conditions(view, spec),
        "query": data.query,
        "truncated": data.truncated,
        "rows": [local_row(row) for row in rows],
        "totals": total,
        "details": details,
        "more_details": more,
    }


def local_finding(view: Visibility, finding: Finding, *, direct=False):
    item = asdict(finding)
    item.pop("breakdown")
    item.pop("total")
    if isinstance(finding.local, PurchaseDetails):
        item["local"].pop("changes")
    if finding.top_amount is not None:
        item["top_currency"] = view.scope.currency
    if direct:
        return item
    if isinstance(finding.local, ExclusionDetails) and view.scope.hide_merchant:
        receipt = finding.local.receipt
        if receipt:
            item["local"]["receipt"]["merchant"] = view.name("merchant", receipt.merchant)
    if finding.group == "merchant" and view.scope.hide_merchant:
        item["labels"] = [view.name("merchant", label) for label in finding.labels]
        item["fastest_growth"] = [view.name("merchant", label) for label in finding.fastest_growth]
        for row in item["rows"]:
            row["label"] = view.name("merchant", row["label"])
    return item


class Layout:
    def __init__(self, view: Visibility, question: str = ""):
        self.view = view
        self.question = question
        self.calendar = calendar_months(view.book.today)
        self.answer_template = ""
        self.display_answer = ""
        self.local_only = False
        self.datasets: dict[str, Dataset] = {}
        self.findings: dict[str, Finding] = {}
        self.prior: set[str] = set()
        self.blocks = []
        self.warnings = []

    def resume(self, previous: "Layout", context: list[dict]):
        for item in context:
            for entry in item["sources"]:
                key = entry["id"]
                self.datasets[key] = previous.datasets[key]
            for finding in item["findings"]:
                key = finding["id"]
                self.findings[key] = previous.findings[key]
        self.prior = set(self.datasets) | set(self.findings)

    @property
    def has_results(self):
        return bool(
            self.display_answer
            or self.blocks
            or self.datasets.keys() - self.prior
            or self.findings.keys() - self.prior
        )

    def keep_local_results(self) -> bool:
        """Display completed analyses without accepting any rejected model text."""
        if self.blocks or not any(
            f.id not in self.prior and (f.local is not None or f.value is not None)
            for f in self.findings.values()
        ):
            return False
        self.local_only = True
        self.display_answer = "本轮 AI 解读未通过核验，仅显示本地计算。请核对所选范围和条件。"
        return True

    def progress_text(self, text: str) -> str:
        """Validate optional public commentary without committing an answer or new findings."""
        text = text.strip()
        if not text or len(text) > 4000 or "<" in text or ">" in text:
            return ""
        try:
            checked, rendered, _ = resolve_answer(text, self.view)
            check_evidence(checked, self.findings.values(), self.datasets, self.view, self.question)
            # Formatting requirements for the final answer do not apply to progress.
            check_answer(checked, "", self.calendar, False, False, self.view)
        except AnswerIssue:
            return ""
        return rendered

    def answer_directly(self, text: str):
        # Only the unrendered template may be used in follow-up requests.
        text = text.strip()
        if not text or len(text) > 4000:
            raise ValueError("直接回答需要简短正文")
        current = [
            f for f in self.findings.values() if f.id not in self.prior and f.value is not None
        ]
        # A budget card already includes the complete balance. An incidental
        # metric on that category alone must not force an incomplete report.
        budgets = [f for f in current if f.operation == "simulate_budget"]
        categories = {f.dataset for f in budgets}
        if any(b["kind"] != "metric" or b["dataset"] not in categories for b in self.blocks):
            raise AnswerIssue("已经添加报告组件，请用 finish_report 结束，不再调用 finish_answer。")
        merchant_amount = any(
            (f.group == "merchant" and (f.operation == "max" or f.top_amount is not None))
            or (f.operation == "sum" and self.datasets[f.dataset].spec.merchant)
            for f in current
        )
        has_share = any(f.top_amount is not None for f in current)
        checked, rendered, cited = resolve_answer(text, self.view)
        extra = None
        if not has_share and "{{p_" not in text:
            extra = distribution(
                self.view,
                self.question,
                [d for key, d in self.datasets.items() if key not in self.prior],
            )
            if extra and extra.top_amount is not None:
                has_share = True
                merchant_amount |= extra.group == "merchant"
        check_evidence(checked, self.findings.values(), self.datasets, self.view, self.question)
        check_answer(
            checked,
            self.question,
            self.calendar,
            merchant_amount,
            has_share,
            self.view,
            budget=(budgets[0].scenario, self.datasets[budgets[0].dataset].spec.account)
            if len(budgets) == 1
            else None,
        )
        self.answer_template = text
        self.display_answer = rendered
        if extra and extra.top_amount is not None:
            self.findings[extra.id] = extra
            current.append(extra)
        self.display_answer += supplement(self.question, current, self.datasets, cited)

    def add(self, name, args):
        if name == "add_section":
            request = Section.model_validate(args)
            finding = self.findings.get(request.finding)
            if not finding:
                raise ValueError("结论必须引用本次计算")
            # The model selects an action. Factual prose only comes from local evidence.
            block = {
                "kind": "section",
                "dataset": finding.dataset,
                "finding": local_finding(self.view, finding),
                "advice": ADVICE[request.advice],
            }
        else:
            request = (Chart if name == "add_chart" else Table).model_validate(args)
            data = self.datasets.get(request.dataset)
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

    def build(self, question, steps):
        blocks = list(self.blocks)
        warnings = list(self.warnings)
        if self.display_answer:
            facts = []
            sums = set()
            for key, finding in self.findings.items():
                if key in self.prior:
                    continue
                data = self.datasets[finding.dataset]
                if finding.operation == "sum" and finding.value is not None:
                    # Grouping the same postings by month or merchant does not change a sum.
                    spec = data.spec
                    identity = (
                        finding.field,
                        spec.account,
                        spec.merchant,
                        spec.month,
                        spec.filters,
                        data.query,
                    )
                    if identity in sums:
                        continue
                    sums.add(identity)
                fact = local_finding(self.view, finding, direct=True)
                fact["rows"] = []
                fact.update(data.spec.model_dump(exclude={"filters"}))
                if data.spec.filters:
                    fact["condition"] = describe(data.spec.filters)
                facts.append(fact)
            if any(not step["ok"] and step["label"] != "直接回答" for step in steps):
                warnings.append("部分查询或工具请求未通过校验，回答可能不完整。")
            return {
                "question": question,
                "steps": steps.copy(),
                "answer": self.display_answer,
                **({"local_only": True} if self.local_only else {}),
                "facts": facts,
                "blocks": [],
                "sources": {},
                "empty": False,
                "warnings": warnings,
            }
        if any(not step["ok"] for step in steps):
            warnings.append("部分工具请求未通过校验，报告只使用核实过的数据。")
        if not blocks:
            warnings.append("模型没有指定有效的报告布局，已保留可核对的查询结果。")
            blocks = [
                {"kind": "table", "dataset": d.id}
                for d in self.datasets.values()
                if d.id not in self.prior
            ]
            blocks.extend(
                {
                    "kind": "section",
                    "dataset": f.dataset,
                    "finding": local_finding(self.view, f),
                    "advice": "",
                }
                for f in self.findings.values()
                if f.id not in self.prior
            )
        # A plain table omits local comparisons and simulations. Preserve them
        # even if the model didn't explicitly add a section.
        shown = {b["finding"]["id"] for b in blocks if b["kind"] == "section"}
        for f in self.findings.values():
            if (
                f.id not in self.prior
                and f.id not in shown
                and (f.top_amount is not None or f.local is not None)
            ):
                blocks.append(
                    {
                        "kind": "section",
                        "dataset": f.dataset,
                        "finding": local_finding(self.view, f),
                        "advice": "",
                    }
                )
        sources = {
            key: source(self.view, self.datasets[key])
            for key in dict.fromkeys(b["dataset"] for b in blocks)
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
