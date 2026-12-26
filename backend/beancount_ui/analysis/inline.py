"""Resolve only issued references, without feeding rendered prose back to the model."""

import re

from .answers import AnswerIssue, reply_format
from .calculations import Calculation, Finding, calculate
from .conditions import describe
from .privacy import Reference, Visibility, normalized
from .queries import Dataset

NAMES = {
    "商家": "merchant",
    "科目": "account",
    "摘要": "narration",
    "交易备注": "transaction_memo",
    "分录备注": "posting_memo",
}
REFERENCE = re.compile(
    r"(?P<prefix>[¥￥$€£])?(?P<number>\{\{[mp]_[a-z]{8}\}\})"
    r"(?P<suffix>[ \t]*(?:[%％]|元|[A-Z]{2,12}(?![a-zA-Z])))?"
    r"|(?P<name>(?P<kind>商家|科目|摘要|交易备注|分录备注)_[a-z]{8})(?![a-zA-Z0-9_])"
)
FRAGMENT = re.compile(
    r"\{\{|\}\}|(?:商家|科目|摘要|交易备注|分录备注)\\?_|(?<![a-z])(?:[mp]|tx|f)_[a-z]{5,}", re.I
)
SYMBOLS = {"¥": ("CNY", "JPY"), "￥": ("CNY", "JPY"), "$": ("USD",), "€": ("EUR",), "£": ("GBP",)}
FIELDS = {"income": "收入", "expenses": "支出", "net": "结余"}
DISTRIBUTION = re.compile(r"(支出|收入)(?:的|分类)?(?:分布|构成|结构)")


def invalid_reference():
    return AnswerIssue(
        "代号或单位有误。只原样复制本轮或 previous 中对应项的代号，无需另加单位。"
        "没有可用代号时请省略该数值，不猜测。",
        "数值或名称代号无效",
    )


def check_binding(before: str, ref: Reference):
    # Check explicit public labels only. Neither a rejection nor its message
    # should depend on the value of any masked amount.
    clause = re.split(r"[。\n！？；;!?]", before)[-1]
    if ref.label.startswith(("商家_", "科目_", "摘要_", "交易备注_", "分录备注_")):
        aliases = re.findall(r"(?:商家|科目|摘要|交易备注|分录备注)_[a-z]{8}", clause)
        if aliases and aliases[-1] != ref.label:
            raise invalid_reference()
    measure = re.search(
        r"(收入|支出|结余|占比|增幅|增长率)(?:合计|总额|为|是|约|达|[：:\s])*$", clause
    )
    if ref.matched_net and (
        "结余" in re.split(r"[,，]", clause)[-1] or (measure and measure[1] in ("收入", "支出"))
    ):
        raise AnswerIssue("请将此项表述为匹配净收支，不能用来表示整体结余。")
    if measure:
        if ref.field in FIELDS and measure[1] != FIELDS[ref.field]:
            raise invalid_reference()
        if (ref.unit == "%") != (measure[1] in ("占比", "增幅", "增长率")):
            raise invalid_reference()
        if ref.unit == "%":
            growth = ref.field in {"growth", "mom", "yoy", "change_growth"}
            if growth != (measure[1] in ("增幅", "增长率")):
                raise invalid_reference()


def resolve_answer(text: str, view: Visibility) -> tuple[str, str, set[tuple[str, str]]]:
    """Check prose without private values. Substitute in one pass, never inside a name."""
    checked, rendered = [], []
    cited = set()
    cursor = 0
    for match in REFERENCE.finditer(text):
        raw = text[cursor : match.start()]
        if FRAGMENT.search(normalized(raw)):
            raise invalid_reference()
        checked.append(raw)
        rendered.append(raw)
        cursor = match.end()
        if alias := match["name"]:
            name = view.originals.get((NAMES[match["kind"]], alias))
            if name is None:
                raise invalid_reference()
            checked.append(alias)
            rendered.append(name or "（未填写）")
            continue
        ref = view.values.get(match["number"])
        if ref is None:
            raise invalid_reference()
        check_binding(text[: match.start()], ref)
        cited.add((ref.dataset, ref.field))
        prefix, suffix = match["prefix"], (match["suffix"] or "").strip()
        if prefix and (suffix or ref.unit not in SYMBOLS[prefix]):
            raise invalid_reference()
        if suffix and {"％": "%", "元": "CNY"}.get(suffix, suffix) != ref.unit:
            raise invalid_reference()
        checked.append("〔比例〕" if ref.unit == "%" else "〔金额〕")
        if prefix:
            rendered.append(prefix + ref.value)
        elif ref.unit == "%":
            rendered.append(ref.value + "%")
        else:
            rendered.append(ref.value + ("元" if suffix == "元" else " " + ref.unit))
    if FRAGMENT.search(normalized(text[cursor:])):
        raise invalid_reference()
    checked.append(text[cursor:])
    rendered.append(text[cursor:])
    return "".join(checked), "".join(rendered), cited


def local_summary(finding: Finding, data: Dataset) -> str:
    """A compact, deterministic supplement if a model only describes the ranking."""
    field = "匹配净收支" if finding.matched_net else FIELDS[finding.field]
    spec = data.spec
    scope = " · ".join(
        s
        for s in (
            spec.month,
            spec.account,
            spec.merchant,
            describe(spec.filters) if spec.filters else "",
        )
        if s
    )
    prefix = (scope + " · " if scope else "") + field
    if finding.breakdown:
        lines = [f"{prefix}合计 {finding.total} {data.currency}，按金额从高到低"]
        for row in finding.breakdown:
            label = row["label"] or "未填写"
            lines.append(f"• {label}　{row['amount']} {data.currency}（{row['share']}%）")
        return "\n".join(lines)
    if finding.operation == "contribution" and finding.labels:
        lines = [f"{prefix}首末月差额 {finding.value} {data.currency}，增长项按增量排序"]
        for row in finding.rows[: min(5, len(finding.labels))]:
            line = f"• {row['label'] or '未填写'}　+{row['difference']} {data.currency}"
            if row["growth"] is not None:
                line += f"，增幅 {row['growth']}%"
            if row["contribution"] is not None:
                line += f"，占总增量 {row['contribution']}%"
            lines.append(line)
        return "\n".join(lines)
    return ""


def distribution(view: Visibility, question: str, datasets: list[Dataset]) -> Finding | None:
    """Use one complete grouped query if the assistant forgot the share calculation."""
    match = DISTRIBUTION.search(question)
    if not match or reply_format(question):
        return None
    field = "expenses" if match[1] == "支出" else "income"
    month = view.unique_month(question)
    groups = [
        d
        for d in datasets
        if d.spec.group in {"account", "merchant"}
        and (not month or d.spec.month == month)
        and not d.truncated
        and d.rows
    ]
    if len(groups) != 1:
        return None
    return calculate(view.book, groups[0], Calculation(operation="share", field=field))


def supplement(
    question: str,
    findings: list[Finding],
    datasets: dict[str, Dataset],
    cited: set[tuple[str, str]],
):
    if reply_format(question):
        return ""
    summaries = []
    for finding in findings:
        if finding.breakdown:
            has_ratio = (finding.id, finding.operation) in cited or (finding.id, "share") in cited
            has_amount = (finding.id, "amount") in cited or (
                finding.dataset,
                finding.field,
            ) in cited
            if has_ratio and (has_amount or not DISTRIBUTION.search(question)):
                continue
        elif finding.operation != "contribution" or (finding.id, "difference") in cited:
            continue
        if summary := local_summary(finding, datasets[finding.dataset]):
            if summary not in summaries:
                summaries.append(summary)
    if summaries:
        return "\n\n" + "\n\n".join(summaries[:2])
    return ""
