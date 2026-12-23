"""Checks on direct replies. Only fixed correction messages may be sent back."""

import re
from datetime import date

from .privacy import DIGIT, MONTH, MONTH_NAMES, monthly_extremes, normalized


class AnswerIssue(ValueError):
    """A local instruction, with no text copied from the rejected response."""


def calendar_months(today: date):
    year, month = today.year, today.month
    return {
        "current_month": today.isoformat()[:7],
        "next_month": f"{year + (month == 12):04d}-{month % 12 + 1:02d}",
    }


ONE_SENTENCE = "只输出一句待办，行动与检查方法合成一句。不加标题、换行、解释或编号。"


def reply_format(question):
    if re.search(rf"(?<!{DIGIT})[一1]\s*句", question):
        return ONE_SENTENCE
    if re.search(
        rf"(?<!{DIGIT})[一1]\s*(?:个(?:最|办法|方法|做法|方案)|条建议)|只说最推荐|别再罗列",
        question,
    ):
        return (
            "只写一个行动和理由，合成百字以内的一段。先看用户排除了什么，避开这些建议。"
            "直接利用上文依据，不要追加无关查询或推导原因。"
        )
    return ""


def check_evidence(text, findings, datasets, view, question):
    measures = {
        "频率": "按天折算频率",
        "频次": "消费笔数",
        "笔数": "消费笔数",
        "笔均支出": "笔均支出",
    }
    for match in re.finditer(
        r"(频率|频次|笔数|笔均支出)(?:有所|明显)?(上升|增加|减少|下降|持平)", text
    ):
        direction = {"上升": "增加", "下降": "减少"}.get(match[2], match[2])
        if not any(
            f.operation in {"purchase_frequency", "purchase_size"}
            and measures[match[1]] + direction in f.observation
            for f in findings
        ):
            raise AnswerIssue(
                "请用相同范围的 purchase_size 核对笔数、折算频率和笔均方向，或删去无依据的判断。"
            )
    if view.scope.deep and re.search(r"(?:没有|缺少|未获).{0,8}明细权限|需要你开放授权", text):
        raise AnswerIssue("深度模式允许查询明细。请区分未查询与无权限，商家可能仅显示代号。")
    if re.search(r"(?:收入|支出|结余).{0,12}最[高低]", text):
        month = view.unique_month(normalized(question)) or view.unique_month(normalized(text))
        if month:
            for data in datasets.values():
                for field, ranks in monthly_extremes(data).get("monthly_extremes", {}).items():
                    label = {"income": "收入", "expenses": "支出", "net": "结余"}[field]
                    if month not in ranks.values():
                        continue
                    opposite = "最低" if ranks["highest"] == month else "最高"
                    if re.search(label + r"[^，。,、；\n收入支出结余]{0,14}" + opposite, text):
                        raise AnswerIssue(
                            "月份排名冲突。只使用 verified 和 monthly_extremes 核实的排名。"
                        )
    if re.search(r"收入(?:端|侧)?(?:不高|偏低|较低|很低|下滑)", text):
        if not any(
            "income" in monthly_extremes(data).get("monthly_extremes", {})
            for data in datasets.values()
        ) or not any(
            f.field == "income" and f.operation in {"min", "rank", "trend", "mom"} for f in findings
        ):
            raise AnswerIssue("请核对月度收入排名，未确认前不要声称收入偏低。")
    if re.search(
        r"收入(?:端|侧)?(?:没|未|并未|没有)(?:有|出现)?(?:对应的?|同步|明显)?(?:增加|上涨|跟上)",
        text,
    ):
        if not any(
            f.field == "income" and f.operation in {"mom", "compare", "trend", "growth"}
            for f in findings
        ):
            raise AnswerIssue("没有收入变化的计算依据。请只解释已经核实的支出，不要判断收入变化。")
    if re.search(r"(?:全期|整个期间|半年内)占比最高", text) and not any(
        f.top_amount is not None and not datasets[f.dataset].spec.month for f in findings
    ):
        raise AnswerIssue("单月占比不能代表整个期间，请说明具体月份。")
    if (view.scope.end - view.scope.start).days < 364 and re.search(
        r"从全年|全年(?:来看|情况|里|中|最低|最高|最大|最小)", text
    ):
        raise AnswerIssue("授权不足全年，请只描述所选期间。")
    if re.search(r"(?:没有|未见|并未|不存在)(?:出现)?(?:趋势性|逐月|持续)(?:上升|上涨|走高)", text):
        if not any(
            f.operation == "trend" and f.observation not in ("持续上升", "稳中有升")
            for f in findings
        ):
            raise AnswerIssue(
                "不能用没有异常来否定上涨趋势。去掉趋势断言，或先查相同科目的月度 trend。"
            )
    if not re.search(
        r"(?:这家|该店|该商|那家|此店).{0,35}(?:增量|增长|上涨).{0,15}(?:最大|第一|主要来源|最多)",
        text,
    ):
        return
    # The top merchant by spend need not be the leader by change. Match on
    # original labels only in memory; never include either label in a rejection.
    leaders = {}
    for finding in findings:
        if finding.group != "merchant" or not finding.labels:
            continue
        spec = datasets[finding.dataset].spec
        key = spec, finding.field
        if finding.operation in {"max", "share", "concentration", "rank"}:
            leaders[key] = finding.labels[0]
    if not any(
        f.operation == "contribution"
        and f.group == "merchant"
        and f.labels
        and leaders.get((datasets[f.dataset].spec, f.field)) == f.labels[0]
        for f in findings
    ):
        raise AnswerIssue(
            "总额排名不能代替增量排名。请删除这家商户增量第一的说法，只引用已核实的占比。"
        )


def check_calendar(text, calendar):
    # Only check explicit identifications, not historical comparisons or plans.
    relative = r"下个?月|本月|这个月|当前月份?"
    for match in MONTH.finditer(text):
        left = re.search(
            rf"({relative})\s*(?:即|是|为|指|按|就是|也就是|[:(])?\s*$", text[: match.start()]
        )
        right = re.match(rf"\s*(?:即|是|为|指|就是|\()\s*({relative})", text[match.end() :])
        anchor = left or right
        if not anchor:
            continue
        expected = calendar["next_month" if anchor[1].startswith("下") else "current_month"]
        if match["iso"]:
            actual = match["iso"]
        else:
            raw = match["month"]
            month = int(raw) if raw.isdecimal() else MONTH_NAMES.index(raw) + 1
            actual = f"{match['year'] or expected[:4]}-{month:02d}"
        if actual != expected:
            raise AnswerIssue("本月和下个月请分别按 scope.current_month 和 scope.next_month 解释。")


def check_answer(text, question, calendar, merchant_amount, has_share, protected):
    text = normalized(text)
    check_calendar(text, calendar)
    if protected and re.search(r"你(?:这边)?(?:看不到|无法看到)(?:具体|真实)?(?:数字|金额)", text):
        raise AnswerIssue("用户能看本地结果，模型看不到受保护的金额。无需解释权限，只回答问题。")
    if protected and re.search(r"(?:那|这|几|有)(?:几)?笔[^。!?]{0,10}退款(?:记录)?", text):
        raise AnswerIssue("受保护的数字不能证实存在退款。删去对退款记录的断言，直接回答主要问题。")
    if protected and re.search(
        r"(?:并?不?等于|不同于|符合|高于|低于|正是|就是)你(?:记|猜|说|填)|"
        r"你(?:记|猜|说|填)[^。!?]{0,12}(?:没错|对了|猜对|正确|记错|相符|一致)",
        text,
    ):
        raise AnswerIssue("你不能比较被遮蔽的数字。只请用户自行核对本地结果，不评价猜测对错。")
    style = reply_format(question)
    if style:
        if style == ONE_SENTENCE and re.search(r"[。!?\n]\s*\S", text):
            raise AnswerIssue(style)
        if re.search(
            r"(?:^|\n)\s*(?:[-•]|[二三四五六七八九2-9][.、)])|第[二三四五六七八九2-9](?:条|个办法|项建议)",
            text,
        ):
            raise AnswerIssue(style)

    for clause in re.split(r"[。！？!?\n;]", text):
        if re.search(
            r"不代表|不等于|无法|不能|未必|不一定|不足以|没有证据|尚不清楚|可能|是否", clause
        ):
            continue
        if re.search(
            r"(?:少数|集中|分散).{0,25}(?:就是|才是|说明).{0,10}(?:偶发|习惯|常态)|"
            r"每顿都|高频(?:消费|购买|、)|(?:频率|频次)(?:很高|偏高|过高|太高)|"
            r"(?:说明|就是|意味着|证明|只是因为|只能是).{0,25}"
            r"(?:吃得多|吃得少|吃饭次数|频次|高频|食材.{0,5}涨|涨价|单价.{0,4}升)",
            clause,
        ):
            raise AnswerIssue(
                "占比和分类金额不能证明消费频率、餐数或价格变动。删去该推断，建议记录后再验证。"
            )

    if not has_share and re.search(r"占比[^。\n]{0,16}(?:下方|下面)", text):
        raise AnswerIssue("本轮没有占比结果。若只引用上文，不要声称下方有占比。")
    if not merchant_amount and re.search(
        r"(?:这家|该商|单店|最高商家|最大商家).{0,12}(?:合计|总额).{0,15}(?:见下|下方|已|给出|列出)",
        text,
    ):
        raise AnswerIssue(
            "本轮没有单店合计。按目标科目查 merchant 后计算 share 或 max，或删去给出金额的说法。"
        )

    check = re.sub(
        r"(?<![\d.])(?:0?[1-9]|1[0-2])\s*[-~–—至到]\s*(?=(?:0?[1-9]|1[0-2])\s*月)", "", text
    )
    check = MONTH.sub("", check)
    check = re.sub(r"(?<![\d.])(?:0?[1-9]|[12]\d|3[01])\s*(?=日)", "", check)
    check = re.sub(r"(?m)^\s*\(?[1-9][.、)](?!\d)", "", check)
    check = re.sub(r"(?<![\d.,])\d{1,2}\s*(?=个?月|天|周|条建议|个步骤)", "", check)
    check = re.sub(r"[这那大]一块(?!钱|多|[零一二三四五六七八九])", "", check)
    if re.search(
        r"\d|[%¥$€£]|\{\{|〔数字〕|百分之|翻倍|减半|"
        rf"{DIGIT}+\s*(?:元|块|角|毛|万|亿|成|倍|圆|人民币|美元|CNY|USD)",
        check,
        re.I,
    ):
        raise AnswerIssue(
            "请用 finish_answer 重写简短文字，省略数字、日期范围、代号和占位符。"
            "保留已有计算，无需补查或新增图表。"
        )
