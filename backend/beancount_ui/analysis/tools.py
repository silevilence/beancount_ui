"""Model-facing tools. No ledger files, network handles or credentials reach this layer."""

import json
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from .answers import AnswerIssue, one_preset
from .calculations import Calculation, calculate
from .conditions import Filters, Term
from .insights import (
    REDUCTIONS,
    budget_excluded,
    exclude_expense,
    period_analysis,
    purchases,
)
from .privacy import QueryBudget, Visibility, monthly_extremes, opaque
from .queries import GROUPS, Book, Query, StatsRequest
from .report import Chart, Layout, Section, Table


class Empty(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Compute(Calculation):
    dataset: str


class Budget(Table):
    reduction: Literal[*REDUCTIONS]


class Exclusion(Table):
    month: str = Field(default="", pattern=r"^(?:\d{4}-(?:0[1-9]|1[0-2]))?$")
    receipt: str = Field(default="", pattern=r"^(?:tx_[a-z]{8})?$")


ANALYSES = {
    "calculate": Compute,
    "purchase_frequency": Table,
    "purchase_size": Table,
    "expense_share": Table,
    "simulate_budget": Budget,
    "exclude_expense": Exclusion,
}


class Bql(Empty):
    query: str = Field(min_length=1, max_length=20000)


class Answer(Empty):
    text: str = Field(min_length=1, max_length=4000)


class Clarify(Empty):
    topic: Literal["period", "account", "goal", "detail"]


CLARIFICATIONS = {
    "period": "请补充完整年月（如 2026 年 8 月）。如需更换日期范围，请重新分析。",
    "account": "请补充希望分析的科目或收支类别。",
    "goal": "请补充需要比较的对象或希望了解的变化。",
    "detail": "这需要商家或流水权限。请核对分析设置，或改问分类汇总。",
}

LABELS = {
    "get_ledger_info": "读取报告范围",
    "list_accounts": "查找收支科目",
    "get_statistics": "汇总账本收支",
    "calculate": "计算统计量与变化",
    "purchase_frequency": "比较消费笔数和频率",
    "purchase_size": "比较单次消费和中位数",
    "expense_share": "计算匹配支出占同期全部支出的比例",
    "simulate_budget": "模拟调减预算和结余",
    "exclude_expense": "模拟排除支出并复算结余",
    "query_bql": "查询授权分录",
    "clarify": "需要补充条件",
    "finish_report": "完成分析",
    "finish_answer": "直接回答",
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


FILTERS = TypeAdapter(Filters)


def locked_out(book: Book):
    if not book.scope.conditions:
        return set()
    denied = {"list_accounts", "query_bql"}
    if not book.scope.compare_period:
        denied.update(("simulate_budget", "exclude_expense", "expense_share"))
    return denied


def definitions(book: Book):
    stats = tool(
        "get_statistics",
        "本地查询。group 为分组，month 分组包含空月。account 可填 Expenses、Income 或实际科目；"
        "month 筛选范围内的单个 YYYY-MM。可省略筛选。返回收入、支出、结余。",
        StatsRequest,
    )
    fields = stats["function"]["parameters"]["properties"]
    fields["group"]["enum"] = [g for g in GROUPS if book.scope.permits(g)]
    if not book.scope.deep:
        del fields["merchant"]
    if book.scope.conditions:
        for field_name in ("merchant", "account", "month"):
            fields.pop(field_name)
        fields["condition"] = {"type": "string", "description": "原样使用 scope.condition"}
        stats["function"]["parameters"]["required"].append("condition")
        stats["function"]["description"] = (
            "只按已授权的本地条件汇总。传入 scope.condition 与 group，禁止增加筛选。"
        )
    elif allowed := book.scope.text_fields():
        schema = FILTERS.json_schema()
        schema.pop("$defs")
        term = Term.model_json_schema()
        term["properties"]["field"]["enum"] = sorted(allowed)
        schema["items"]["items"] = term
        schema["description"] = (
            "只匹配可见原文。equals 也可用同字段已返回的完整代号。"
            "is_empty 不填 word。in 等于任一、any_contains 包含任一，用 | 分隔至多六个字面词。"
            "外层各组为且，组内各条件为或。最多八组六项，逐字匹配。"
        )
        fields["filters"] = schema
    exclude = tool(
        "exclude_expense",
        "假设排除指定月某一具体支出科目的全部净支出，用按该科目筛选的 dataset 和 month。"
        "重算当月结余、排名和异常，不修改账本。"
        + ("单笔须用 transactions 的 dataset 和其中的 receipt。" if book.scope.deep else ""),
        Exclusion,
    )
    if not book.scope.deep:
        del exclude["function"]["parameters"]["properties"]["receipt"]
    if book.scope.conditions:
        exclude["function"]["parameters"]["properties"] = {
            "dataset": Exclusion.model_json_schema()["properties"]["dataset"]
        }
        exclude["function"]["description"] = "只排除已确认条件匹配的支出分录，按授权时段复算。"
    else:
        exclude["function"]["description"] += "按文字或商家筛选时只传 dataset，排除匹配支出分录。"
    result = [
        tool(
            "expense_share",
            "计算筛选结果净支出占同期同币种全部净支出的比例。"
            "传已筛选文字、商家或具体支出科目的 dataset。",
            Table,
        ),
        tool("get_ledger_info", "查看报告允许的账本日期范围和币种"),
        tool("list_accounts", "查看范围内的实际收支科目。过滤科目请使用这里的完整名称"),
        stats,
        exclude,
        tool(
            "calculate",
            "用 dataset 查询编号计算指定列。month 序列可选 trend、anomaly、growth（首末增幅）、"
            "mom、yoy；分类或商家用 contribution 对比首末月（labels 按增量，"
            "fastest_growth 为增幅最高项）。recurring 找连续出现项。"
            "rank 降序。share 一次返回总额 total、前五项 breakdown（标签、金额、占比）。"
            "sum 合计全部行，未筛选商家时不能代表某一家。按商家分组后用 max 查最高商家合计。",
            Compute,
        ),
        tool(
            "purchase_frequency",
            "用按月、周或日分组的 dataset 比较首末期账本消费笔数和按天折算的频率。"
            "同一交易的支出合并，退款不算购买。不可据此推断实际就餐次数。",
            Table,
        ),
        tool(
            "purchase_size",
            "用按月、周或日分组的 dataset 比较首末期笔均支出与中位数，同时核对消费笔数和频率。"
            "只统计正支出交易。另给出含退款的净支出方向和时段天数是否相同。不能推断单价。",
            Table,
        ),
        tool(
            "simulate_budget",
            "用按文字、商家或单个具体支出科目筛选的 dataset 模拟降低预算，其他收支不变。"
            "仅选未被用户排除的科目和一个预设比例。本地显示节省额和同期完整结余。",
            Budget,
        ),
        tool("clarify", "确实需要补充信息或未获授权时提出追问", Clarify),
        tool("add_metric", "根据 dataset 编号自动合计收入、支出和净结余。", Table),
        tool("add_chart", "用 dataset 编号绘图。line 可用 both；pie 仅适合单列正数。", Chart),
        tool("add_table", "为指定的 dataset 添加结果表。", Table),
        tool(
            "add_section",
            "用计算或模拟工具返回的 id 作为 finding，自动写入有依据的结论。"
            "可从 advice 枚举中选择合适的行动建议。不能填写自由文本。",
            Section,
        ),
        tool(
            "finish_answer",
            "直接用自然语言回答问题、解释或给出建议，无需创建报告。可复用上文或先查询。"
            "正文用查询和计算给出的原始代号引用金额、占比和商家，本地自动还原。不要猜测或手写数值。",
            Answer,
        ),
        tool("finish_report", "仅在生成报告或追加图表时调用，结束本轮"),
    ]
    if book.scope.conditions:
        result = [t for t in result if t["function"]["name"] not in locked_out(book)]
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
    def __init__(self, book: Book, question: str = ""):
        self.book = book
        self.condition = opaque("filter_") if book.scope.conditions else ""
        self.focus_month = ""
        self.questions = [question]
        self.view = Visibility(book)
        self.budget = QueryBudget()
        self.layout = Layout(self.view, self.view.question(question.strip()))

    def resume(self, previous: "Tools", context: list[dict]):
        # Keep references within the same authorization. A cancelled branch must
        # never clear the parent's aliases or reset the shared drill-down budget.
        self.budget = previous.budget
        self.condition = previous.condition
        # Local exclusions last until explicitly revised. The model still receives
        # only the bounded, redacted context assembled for this follow-up.
        self.questions = previous.questions + self.questions
        self.view.names = previous.view.names.copy()
        self.view.originals = previous.view.originals.copy()
        self.layout.resume(previous.layout, context)
        # Restore only references that survived the bounded, redacted history.
        # Copy into the child so cancelling the parent cannot invalidate them.
        for key, token in previous.view.tokens.items():
            if key[0] in self.layout.prior:
                self.view.tokens[key] = token
                self.view.values[token] = previous.view.resolve(token)

    def context(self, turn):
        # Re-project from server-owned datasets, never use the restored report as a message.
        sources = []
        keys = dict.fromkeys(turn["sources"])
        facts = [b["finding"] for b in turn["blocks"] if b["kind"] == "section"]
        if turn.get("answer"):
            facts = turn["facts"]
            keys.update(
                dict.fromkeys(k for k in self.layout.datasets if k not in self.layout.prior)
            )
            keys.update(dict.fromkeys(f["dataset"] for f in facts))
        for key in keys:
            dataset = self.layout.datasets[key]
            spec = dataset.spec
            item = {"id": key, "group": spec.group, "month": spec.month}
            item.update(monthly_extremes(dataset))
            if self.condition:
                item["condition"] = self.condition
            elif spec.filters:
                item["filters"] = FILTERS.dump_python(spec.filters, mode="json")
            if dataset.receipts:
                # Reuse only the returned handles with their authorized metadata.
                # Do not replay local details, amounts or snapshot row numbers.
                item["receipts"] = [
                    {field: row[field] for field in ("receipt", "label", "account", "merchant")}
                    for row in self.view.dataset(dataset)["rows"]
                ]
            for field in ("account", "merchant"):
                if value := getattr(spec, field):
                    item[field] = self.view.name(field, value)
            sources.append(item)
        findings = []
        for fact in facts:
            result = self.layout.findings[fact["id"]]
            findings.append(result.visible(self.view))
        return {
            "question": self.view.question(turn["question"]),
            **(
                {"answer": self.view.question(self.layout.answer_template)}
                if self.layout.answer_template
                else {}
            ),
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
            **self.layout.calendar,
            "mode": scope.mode,
            "transactions_allowed": scope.permits("transactions"),
            **({"condition": self.condition} if self.condition else {}),
            "merchant_aliases": scope.deep and scope.hide_merchant,
            "protected": scope.protect,
            "stale": self.book.stale,
        }

    def dispatch(self, name: str, args: dict):
        if name in locked_out(self.book):
            raise ValueError("本地条件只允许汇总")
        if name in {"add_metric", "add_chart", "add_table", "add_section"}:
            return Outcome(self.layout.add(name, args))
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
        if name in ANALYSES:
            params = ANALYSES[name].model_validate(args)
            if params.dataset not in self.layout.datasets:
                raise ValueError("无效查询编号")
            data = self.layout.datasets[params.dataset]
            if self.focus_month and not data.spec.month:
                raise AnswerIssue("不能用全期汇总代表刚才的月份，请按 focus_month 查询。")
            if name in {"purchase_frequency", "purchase_size"}:
                return self.record(purchases(self.book, data, name))
            if name == "expense_share":
                return self.record(period_analysis(self.book, data, name))
            if name == "exclude_expense":
                if self.condition and set(args) != {"dataset"}:
                    raise ValueError("不可扩展本地条件")
                if not self.book.scope.deep and "receipt" in args:
                    raise ValueError("汇总分析不支持单笔模拟")
                scenario = exclude_expense(
                    self.book,
                    data,
                    self.budget,
                    params.month,
                    params.receipt,
                    user_mentioned_once=any("一次性" in q for q in self.questions[-4:]),
                )
                return self.record(scenario)
            if name == "simulate_budget":
                accounts = {data.spec.account}
                if data.spec.matched:
                    accounts.update(
                        e.account
                        for e in self.book.matching(data.spec)[2]
                        if e.account.startswith("Expenses:")
                    )
                if any(budget_excluded(account, self.questions) for account in accounts):
                    raise AnswerIssue("用户已排除该科目，请尊重限制，改用允许的科目或直接回答。")
                if one_preset(self.layout.question) and any(
                    f.operation == name and f.id not in self.layout.prior
                    for f in self.layout.findings.values()
                ):
                    return Outcome({"unavailable": "本轮只选一个档位，请直接说明已选方案。"})
                return self.record(period_analysis(self.book, data, name, params.reduction))
            if params.field == "net" and data.spec.matched:
                result = calculate(self.book, data, params)
                result.matched_net = True
                return self.record(result)
            if params.field == "net" and data.spec.account:
                if data.spec.group != "month":
                    raise AnswerIssue("结余需同时包含收支。请使用不筛选科目和商家的月度查询。")
                # Never treat a single side of the ledger as net income. Reuse
                # only a previously authorized full series for the same period.
                target = Query(group="month", month=data.spec.month)
                full = next(
                    (d for d in self.layout.datasets.values() if d.spec == target and not d.query),
                    None,
                )
                if full is None:
                    return Outcome(
                        {"unavailable": "请先查询不筛选科目及商家的月度数据，再算结余。"}
                    )
                data = full
            result = calculate(self.book, data, params)
            if data.id != params.dataset:
                result.observation = "按同期间全部收支计算结余 " + result.observation
            return self.record(result)
        if name == "clarify":
            topic = Clarify.model_validate(args).topic
            return Outcome({}, "clarification", CLARIFICATIONS[topic])
        if name == "finish_answer":
            self.layout.answer_directly(Answer.model_validate(args).text)
            return Outcome({}, "ready")
        if name == "finish_report":
            Empty.model_validate(args)
            return Outcome({}, "ready")
        raise ValueError("未开放的工具")

    def record(self, result):
        if result.id in self.layout.findings:
            raise ValueError("计算编号重复")
        visible = result.visible(self.view)
        self.layout.findings[result.id] = result
        return Outcome(visible)

    def query(self, name, args):
        if name == "query_bql":
            result = self.book.bql(Bql.model_validate(args).query)
        elif self.condition:
            if set(args) != {"condition", "group"} or args["condition"] != self.condition:
                raise ValueError("须使用完整的本地条件")
            spec = Query(group=args["group"], filters=self.book.scope.conditions)
            self.budget.admit(self.book, spec)
            result = self.book.query(spec)
        else:
            request = args.copy()
            filters = (
                FILTERS.validate_python(request.pop("filters")) if "filters" in request else None
            )
            blocked = self.view.blocked_labels(filters) if filters else frozenset()
            references = frozenset(
                (t.field, t.word, value)
                for clause in filters or ()
                for t in clause
                if t.op == "equals"
                and (value := self.view.originals.get((t.field, t.word)))
                and (t.field, value) in blocked
            )
            spec = Query(
                **StatsRequest.model_validate(request).model_dump(),
                filters=filters,
                blocked=blocked,
                references=references,
            )
            if not self.book.scope.permits(spec.group) or (
                not self.book.scope.deep and "merchant" in args
            ):
                return Outcome({}, "clarification", CLARIFICATIONS["detail"])
            spec = spec.model_copy(
                update={
                    "month": spec.month or self.focus_month,
                    "account": self.view.filter("account", spec.account),
                    "merchant": self.view.filter("merchant", spec.merchant),
                }
            )
            self.budget.admit(self.book, spec)
            result = self.book.query(spec)
        if result.id in self.layout.datasets:
            raise ValueError("查询编号重复")
        visible = self.view.dataset(result)
        if result.spec.filters and not self.condition:
            visible["match_scope"] = (
                "仅匹配可见文字或已返回的完整代号。如需完整匹配请在文字筛选与备注中确认条件。"
            )
        if result.spec.month:
            visible["month"] = result.spec.month
        self.layout.datasets[result.id] = result
        return Outcome(visible)
