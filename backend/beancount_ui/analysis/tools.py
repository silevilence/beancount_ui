"""Model-facing tools. No ledger files, network handles or credentials reach this layer."""

import json
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from .calculations import Calculation, Finding, calculate
from .privacy import QueryBudget, Visibility
from .queries import GROUPS, Book, Dataset, Query
from .report import Chart, Layout, Section, Table


class Empty(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Compute(Calculation):
    dataset: str


class Bql(Empty):
    query: str = Field(min_length=1, max_length=20000)


class Clarify(Empty):
    topic: Literal["period", "account", "goal", "detail"]


CLARIFICATIONS = {
    "period": "请核对日期范围。需要更换期间时，请重新分析。",
    "account": "请补充希望分析的科目或收支类别。",
    "goal": "请补充需要比较的对象或希望了解的变化。",
    "detail": "这需要商家或流水权限。请核对分析设置，或改问分类汇总。",
}

LABELS = {
    "get_ledger_info": "读取报告范围",
    "list_accounts": "查找收支科目",
    "get_statistics": "汇总账本收支",
    "calculate": "计算统计量与变化",
    "query_bql": "查询授权分录",
    "clarify": "需要补充条件",
    "finish_report": "完成分析",
    "add_metric": "添加汇总指标",
    "add_chart": "绘制图表",
    "add_section": "整理发现与建议",
    "add_table": "添加数据表",
}


def tool(name, description, params=Empty):
    schema = params.model_json_schema()
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": schema,
        },
    }


def definitions(book: Book):
    stats = tool(
        "get_statistics",
        "本地查询。group 为分组，month 分组包含空月。account 可填 Expenses、Income 或实际科目；"
        "month 筛选范围内的单个 YYYY-MM。可省略筛选。返回收入、支出、结余。",
        Query,
    )
    fields = stats["function"]["parameters"]["properties"]
    fields["group"]["enum"] = [g for g in GROUPS if book.scope.permits(g)]
    if not book.scope.deep:
        del fields["merchant"]
    result = [
        tool("get_ledger_info", "查看报告允许的账本日期范围和币种"),
        tool("list_accounts", "查看范围内的实际收支科目。过滤科目请使用这里的完整名称"),
        stats,
        tool(
            "calculate",
            "用 dataset 查询编号计算指定列。month 序列可选 trend、anomaly、growth（首末增幅）、"
            "mom、yoy；分类或商家结果用 contribution 对比各组首末月增量、recurring 找连续出现项。"
            "rank 降序，share 为最大项占比，不要自行估算。",
            Compute,
        ),
        tool("clarify", "确实需要补充信息或未获授权时提出追问", Clarify),
        tool("add_metric", "根据 dataset 编号自动合计收入、支出和净结余。", Table),
        tool("add_chart", "用 dataset 编号绘图。line 可用 both；pie 仅适合单列正数。", Chart),
        tool("add_table", "为指定的 dataset 添加结果表。", Table),
        tool(
            "add_section",
            "用 calculate 返回的 id 作为 finding，自动写入有依据的结论。"
            "可选 advice 是以建议开头的中文建议，勿写数字、金额或引入其他事实。",
            Section,
        ),
        tool("finish_report", "报告完成时调用，结束本轮"),
    ]
    if book.scope.allow_bql:
        result.append(
            tool(
                "query_bql",
                "仅可使用 SELECT date, account, payee, narration, number, currency 加可选 WHERE。"
                "只读已授权收支分录，收入原始数值为负。",
                Bql,
            )
        )
    return result


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


@dataclass
class Outcome:
    data: dict
    phase: str = "running"
    note: str = ""


class Tools:
    def __init__(self, book: Book):
        self.book = book
        self.view = Visibility(book)
        self.budget = QueryBudget()
        self.layout = Layout()
        self.datasets: dict[str, Dataset] = {}
        self.findings: dict[str, Finding] = {}
        self.prior: set[str] = set()

    def resume(self, previous: "Tools", context: list[dict]):
        # Keep references within the same authorization. A cancelled branch must
        # never clear the parent's aliases or reset the shared drill-down budget.
        self.budget = previous.budget
        self.view.names = previous.view.names.copy()
        self.view.originals = previous.view.originals.copy()
        for item in context:
            for source in item["sources"]:
                key = source["id"]
                self.datasets[key] = previous.datasets[key]
            for finding in item["findings"]:
                key = finding["id"]
                self.findings[key] = previous.findings[key]
        self.prior = set(self.datasets) | set(self.findings)

    @property
    def has_results(self):
        return bool(
            self.layout.blocks
            or self.datasets.keys() - self.prior
            or self.findings.keys() - self.prior
        )

    def context(self, turn):
        # Re-project from server-owned datasets, never use the restored report as a message.
        sources = []
        for key in turn["sources"]:
            spec = self.datasets[key].spec
            item = {"id": key, "group": spec.group, "month": spec.month}
            for field in ("account", "merchant"):
                if value := getattr(spec, field):
                    item[field] = self.view.name(field, value)
            sources.append(item)
        findings = []
        for block in turn["blocks"]:
            if block["kind"] == "section":
                result = self.findings[block["finding"]["id"]]
                findings.append(
                    {
                        **result.visible(self.view),
                        "operation": result.operation,
                        "field": result.field,
                    }
                )
        return {
            "question": self.view.question(turn["question"]),
            "sources": sources,
            "findings": findings,
        }

    def info(self):
        scope = self.book.scope
        return {
            "start": str(scope.start),
            "end": str(scope.end),
            "currency": self.view.currency,
            "today": str(self.book.today),
            "mode": scope.mode,
            "protected": scope.protect,
            "stale": self.book.stale,
        }

    def dispatch(self, name: str, args: dict):
        if name in {"add_metric", "add_chart", "add_table", "add_section"}:
            return Outcome(self.layout.add(name, args, self.datasets, self.findings, self.view))
        if name == "get_ledger_info":
            Empty.model_validate(args)
            return Outcome(self.info())
        if name == "list_accounts":
            Empty.model_validate(args)
            return Outcome(
                {
                    "accounts": [self.view.name("account", a) for a in self.book.accounts[:300]],
                    "truncated": len(self.book.accounts) > 300,
                }
            )
        if name in {"get_statistics", "query_bql"}:
            return self.query(name, args)
        if name == "calculate":
            params = Compute.model_validate(args)
            if params.dataset not in self.datasets:
                raise ValueError("无效查询编号")
            result = calculate(self.book, self.datasets[params.dataset], params)
            self.findings[result.id] = result
            return Outcome(result.visible(self.view))
        if name == "clarify":
            topic = Clarify.model_validate(args).topic
            return Outcome({}, "clarification", CLARIFICATIONS[topic])
        if name == "finish_report":
            Empty.model_validate(args)
            return Outcome({}, "ready")
        raise ValueError("未开放的工具")

    def query(self, name, args):
        if name == "query_bql":
            result = self.book.bql(Bql.model_validate(args).query)
        else:
            spec = Query.model_validate(args)
            if not self.book.scope.permits(spec.group) or (
                not self.book.scope.deep and "merchant" in args
            ):
                return Outcome({}, "clarification", CLARIFICATIONS["detail"])
            spec = spec.model_copy(
                update={
                    "account": self.view.filter("account", spec.account),
                    "merchant": self.view.filter("merchant", spec.merchant),
                }
            )
            self.budget.admit(self.book, spec)
            result = self.book.query(spec)
        visible = self.view.dataset(result)
        self.datasets[result.id] = result
        return Outcome(visible)
