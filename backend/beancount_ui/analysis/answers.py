"""Checks on direct replies. Only fixed correction messages may be sent back."""

import re
from datetime import date

from .evidence import CATEGORY_ALIASES, PurchaseDetails, mentions_account
from .privacy import DIGIT, MONTH, MONTH_NAMES, Visibility, monthly_extremes, normalized


class AnswerIssue(ValueError):
    """A local instruction, with no text copied from the rejected response."""

    def __init__(self, message: str, reason: str = "回答依据或格式需核对"):
        super().__init__(message)
        self.reason = reason


def calendar_months(today: date):
    year, month = today.year, today.month
    return {
        "current_month": today.isoformat()[:7],
        "next_month": f"{year + (month == 12):04d}-{month % 12 + 1:02d}",
    }


ONE_SENTENCE = "只输出一句待办，行动与检查方法合成一句。不加标题、换行、解释或编号。"
ONE_ACTION = (
    "只写一个可执行的行动，说明理由和验证方法，尽量合成简短的一段。"
    "遵守用户限制，用上文已核实的事实，不追加无关查询。"
    "餐饮笔数上升而用户不愿少吃时，可建议标记拆单或加购，核对金额变化。"
    "按实际交易保留原始记录，仅标记或核对，不建议拆分或合并记账。笔数回落本身不会省钱。"
)
HIDDEN_CHECK = (
    "用户在核实已隐藏的数字。用一句话说明无法确认或否定，请用户自行对照本地结果。"
    "不要回答是或否，不复述上文数据，也不要要求提供金额。"
)


def checking_hidden_number(question):
    return ("〔数字〕" in question or "〔已隐藏〕" in question) and re.search(
        r"确认|核实|猜对|对不对|对吗|没错|正确|(?:是|等于|超过).{0,30}(?:吗|么|[?？])",
        question,
    )


def one_preset(question: str) -> bool:
    return bool(re.search(rf"(?<!{DIGIT})[一1]\s*(?:档|个(?:预设档位|档位|预设方案))", question))


def reply_format(question):
    if checking_hidden_number(question):
        return HIDDEN_CHECK
    if re.search(rf"(?<!{DIGIT})[一1]\s*句", question):
        return ONE_SENTENCE
    if one_preset(question):
        return "只选一个预设档位，只做一次 simulate_budget，直接回答并说明选择的理由。"
    if re.search(
        rf"(?<!{DIGIT})[一1]\s*(?:个(?:最|办法|方法|做法|方案|(?:具体)?(?:可执行的?)?"
        r"(?:行动)?建议)|条建议)|只说最推荐|别再罗列",
        question,
    ):
        return ONE_ACTION
    return ""


MEASURES = {
    "频率": "frequency",
    "频次": "count",
    "笔数": "count",
    "笔均": "mean",
    "笔均支出": "mean",
    "中位数": "median",
}
CLAIM = re.compile(
    r"(频率|频次|笔数|笔均支出|笔均|中位数)(?:有所|明显|反而|都|均|也)?(上升|增加|减少|下降|持平)"
)
MEAN = r"(?:笔均(?:支出|金额)?|每笔平均支出|平均值|均值)"
MEDIAN = r"(?:中位数|中位值)"
LEVELS = re.compile(
    rf"(?:{MEAN}|{MEDIAN})(?:仍然?|明显|略微?|远远?|大致|基本)?"
    rf"(?:[高低大等小]于|超过|接近)(?:{MEAN}|{MEDIAN})|"
    rf"(?:{MEAN}|{MEDIAN})(?:和|与|跟|比)(?:{MEAN}|{MEDIAN})(?:相比)?"
    r"(?:更|略|基本|大致)?(?:相等|一样|相同|接近|高|低|大|小)"
)


def named_accounts(text: str, view: Visibility) -> set[str]:
    # Match only public labels. Recognize a different common category even
    # when the model never requested that category in the current session.
    named = {
        value: label
        for (field, value), label in view.names.items()
        if field == "account" and (label in text or mentions_account(text, label))
    }
    missing = {
        "Expenses:" + key
        for key, aliases in CATEGORY_ALIASES.items()
        if mentions_account(text, "Expenses:" + key)
        and not any(mentions_account(aliases[0], label) for label in named.values())
    }
    return set(named) | missing


def check_purchases(text, findings, datasets, view, question):
    for match in CLAIM.finditer(normalized(text)):
        before = match.string[: match.start()]
        sentence = re.split(r"[。!?;\n]", before)[-1]
        clause = sentence.rsplit(",", 1)[-1]
        if re.search(r"如果|假如|若|是否|假设|未必|不一定", clause):
            continue
        accounts = named_accounts(clause, view) or named_accounts(sentence, view)
        if not accounts:
            accounts = named_accounts(question, view)
        merchants = {
            value
            for (field, value), label in view.names.items()
            if field == "merchant" and label in sentence
        }
        months = {view.month_label(m) for m in MONTH.finditer(sentence)}
        if not months:
            months = {view.month_label(m) for m in MONTH.finditer(question)}
        directions = set()
        for f in findings:
            if not isinstance(f.local, PurchaseDetails):
                continue
            spec = datasets[f.dataset].spec
            if (accounts and spec.account not in accounts) or (
                merchants and spec.merchant not in merchants
            ):
                continue
            if not months.issubset({label[:7] for label in f.labels}):
                continue
            if change := f.local.changes.get(MEASURES[match[1]]):
                directions.add(change)
        direction = {"上升": "增加", "下降": "减少"}.get(match[2], match[2])
        if directions != {direction}:
            raise AnswerIssue(
                "请用相同科目、商家和时段的 purchase_size 核对消费笔数、折算频率和笔均方向，"
                "或删去无依据的判断。"
            )


def check_evidence(text, findings, datasets, view, question):
    check_purchases(text, findings, datasets, view, question)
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


PRESET_RATE = {
    "five_percent": r"5\s*%|百分之五|半成",
    "ten_percent": r"10\s*%|百分之十|一成",
    "twenty_percent": r"20\s*%|百分之二十|两成|二成",
}


def allow_scenario_rate(text: str, preset: str, account: str, view: Visibility):
    """Only exempt a chosen reduction expressed as a simulation in its own clause."""
    boundary = re.compile(r"[。!?,;\n]")

    def replace(match: re.Match) -> str:
        prefix = boundary.split(text[: match.start()])[-1]
        suffix = boundary.split(text[match.end() :], maxsplit=1)[0]
        clause = prefix + suffix
        if (
            not re.search(r"假设|模拟|估算|预设|计划|建议|选择|我选|方案|拟将|如果|若将", clause)
            or re.search(r"实际|真实|占比|环比|同比|已经|账本|历史|上个?月|相比", clause)
            or named_accounts(clause, view) - {account}
        ):
            raise AnswerIssue(
                "只能把选中科目的档位写成模拟假设。请省略比例，用一句话解释选择的理由，"
                "结果见本地，不要再调用计算工具。"
            )
        return "调低预算"

    return re.sub(
        rf"(?:下调|调低|调减|削减|压缩|降低|(?<!下)降|减)\s*(?:{PRESET_RATE[preset]})"
        rf"(?!{DIGIT}|元|块|角|分|倍|[.]\d)",
        replace,
        text,
    )


def check_answer(text, question, calendar, merchant_amount, has_share, view, budget=None):
    protected = view.scope.protect
    text = normalized(text)
    check_calendar(text, calendar)
    for match in re.finditer(rf"({DIGIT}+)\s*个预设档位", text):
        if match[1] not in {"一", "两", "二", "三", "1", "2", "3"}:
            raise AnswerIssue("预算只有三个预设档位，说明所选的模拟条件即可。")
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
        if (
            style == HIDDEN_CHECK
            and protected
            and (
                re.match(r"^(?:是的?|对的?|没错|不是|不对|可以确认)[,。!: ]", text)
                or not re.search(r"无法|不能|看不到|不可见|没法|无从|不确定|未能核实", text)
            )
        ):
            raise AnswerIssue(HIDDEN_CHECK)
        if one_preset(question) and re.search(r"(?:各|每|多|两|三)(?:个)?档|多个方案", text):
            raise AnswerIssue(style)
        if style in {ONE_ACTION, ONE_SENTENCE} and re.search(
            r"(?:^|\n)\s*(?:[-•]|[二三四五六七八九2-9][.、)])|第[二三四五六七八九2-9](?:条|个办法|项建议)",
            text,
        ):
            raise AnswerIssue(style)

    if style in {ONE_ACTION, ONE_SENTENCE} and re.search(
        r"(?<!不要)(?<!避免)(?:拆(?:分)?成(?:多|几|两)笔(?:记账|记录)|合并记(?:成|为)一笔)", text
    ):
        raise AnswerIssue("人为拆分或合并记账会改变笔数口径。保留原始交易，只建议标注和对照核实。")
    if re.search(r"(?:不想|不要|不愿|不能|别)少吃", question) and re.search(
        r"少安排一次|最多.{0,3}笔餐饮|更少的.{0,8}笔数|限频|"
        r"(?:压|控制|限制|降低|减少)(?:住|购买|消费|餐饮|吃饭)?"
        r"(?:频率|次数|笔数|餐数)|(?:少吃|少去)(?:一|几)次",
        text,
    ):
        raise AnswerIssue("用户不想少吃。不要限制就餐次数或记账笔数，建议核对增加的账单内容。")
    if re.search(r"不(?:想|要|愿)?换店", question) and re.search(
        r"(?:建议|试试|考虑|改为|可以|不妨)(?:你)?(?:换店|换一家)", text
    ):
        raise AnswerIssue("用户希望保留原店。请结合已查到的变化给出符合要求的做法。")

    for clause in re.split(r"[。！？!?\n;]", text):
        if re.search(
            r"不代表|不等于|无法|不能|未必|不一定|不足以|没有证据|尚不清楚|可能|是否", clause
        ):
            continue
        if budget and re.search(
            r"(?:调节|调整|压缩|节省|削减)空间最[大小]|(?:都?是|属于)(?:日常|生活|非)?必[需须]",
            clause,
        ):
            raise AnswerIssue(
                "模拟不能判断消费是否必需或哪个科目最容易节省。请按用户选择与试算幅度解释方案。"
            )
        if re.search(
            rf"(?:若|如果|假如|一旦).{{0,50}}(?:说明|证明|表明|意味着).{{0,15}}"
            rf"(?:过去|之前|上个?月|此前|{DIGIT}+\s*月\s*比|[0-9]{{4}}-[0-9]{{2}}\s*比)",
            clause,
        ):
            raise AnswerIssue(
                "新记录不能证明过去的原因。建议核对当时的账单，或仅用新增标记跟踪今后的变化。"
            )
        # Never consult the unmasked numbers to accept or reject a guess.
        # A failed guess and a lucky hit must receive the same feedback.
        if LEVELS.search(clause):
            raise AnswerIssue(
                "只知道笔均和中位数各自的变化方向，不能判断两者的大小关系或消费分布。"
                "请只说已核实的方向，提醒用户在本地对照。"
            )
        if re.search(
            r"(?:少数|集中|分散).{0,25}(?:就是|才是|说明).{0,10}(?:偶发|习惯|常态)|"
            r"小额集中度|吃得更多次|去得更频繁|量增价减|"
            r"(?:吃饭|用餐|就餐)次数(?:变多|增加|上升|减少|下降)|"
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
    if budget:
        preset, account = budget
        tier_claims = {
            "five_percent": r"最(?:温和|保守)|最低档|最小档",
            "ten_percent": r"中(?:间|等)档",
            "twenty_percent": r"最激进|最高档|最大档",
        }
        if any(key != preset and re.search(claim, check) for key, claim in tier_claims.items()):
            raise AnswerIssue("档位与已选方案不符。请省略档位名和比例，只解释试算的目的。")
        check = allow_scenario_rate(check, preset, account, view)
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
        if budget:
            raise AnswerIssue(
                "预算已算好。请用 finish_answer 写一句话说明只试调所选科目、其余收支不变。"
                "不要重复比例、档位、成数、金额、代号和数字，不要补查。"
            )
        raise AnswerIssue(
            "请用 finish_answer 重写简短文字，省略自行填写的数字，只原样引用已有数值代号。"
            "保留已有计算，无需补查或新增图表。",
            "回答含未经核验的数字",
        )
