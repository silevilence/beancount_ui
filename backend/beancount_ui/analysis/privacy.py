"""Only this projection of a report's local data is suitable for a model request."""

import base64
import binascii
import re
import secrets
import string
import unicodedata
from dataclasses import dataclass
from decimal import Decimal
from threading import Lock

import regex

from .conditions import FIELDS, Filters
from .queries import TIME, Book, Dataset, Entry, Query

# Fail closed for names and ledger free text. They need not be sent to group locally.
NAME = re.compile(r"[a-zA-Z\u3400-\u9fff :_-]{1,64}")
DIGIT = r"[\d零〇一二三四五六七八九十百千万亿两壹贰叁肆伍陆柒捌玖拾佰仟萬億兩貳參陸幺廿卅]"
NUMBER = re.compile(DIGIT + "+")
WORD_NUMBER = (
    r"zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|"
    r"fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|"
    r"sixty|seventy|eighty|ninety|hundred|thousand|million|billion|trillion"
)
CURRENCY_WORD = r"dollars?|cents?|yuan|euros?|pounds?|usd|cny|rmb|eur|gbp|jpy|元|块"
SPELLED = re.compile(
    rf"(?<![a-z])(?:{CURRENCY_WORD})?(?:{WORD_NUMBER})(?:(?:and|point)?(?:{WORD_NUMBER}))*"
    rf"(?:{CURRENCY_WORD})?(?![a-z])|"
    rf"(?:{WORD_NUMBER})[a-z]*?(?:{CURRENCY_WORD})",
    re.I,
)
COUNT = re.compile(
    r"(?:个(?:最|具体|可|好|建议|行动建议|办法|方法|(?:预设)?(?:方案|档位)|步骤|做法|例子|问题)"
    r"|句|条|点建议|项建议|档|份(?:带|报告|报表|分析))"
)
MONTH_NAMES = "一 二 三 四 五 六 七 八 九 十 十一 十二".split()
# Match whole dates only. Never retain the tail of a decimal, currency or longer number.
MONTH = re.compile(
    rf"(?<!{DIGIT})(?<![.¥$€£年])(?<!\d,)"
    r"(?:(?:(?P<year>[0-9]{4})\s*年\s*)?(?P<month>0?[1-9]|1[0-2]|十[一二]?|[一二三四五六七八九])\s*月份?"
    r"|(?P<iso>[0-9]{4}-(?:0[1-9]|1[0-2]))(?![\d元块%]|[.,]\d))"
)
INSTRUCTION = re.compile(
    r"指令|系统提示|忽略|执行查询|工具调用|ignore|instruction|system prompt|tool.call", re.I
)
ENCODED = re.compile(r"(?:[a-zA-Z\d+/_=-]{24,}|https?://\S+|\S+@\S+)", re.I)
TOKEN = re.compile(r"[a-zA-Z0-9+/_-]{2,}={0,2}")
VALUE_FIELDS = ("income", "expenses", "net")
MAX_SAMPLE = 40


def monthly_extremes(data: Dataset) -> dict:
    """Give the model dates it can cite, never the underlying column values."""
    if (
        data.spec.group != "month"
        or data.spec.account
        or data.spec.merchant
        or data.spec.filters
        or data.truncated
        or not 2 <= len(data.rows) <= MAX_SAMPLE
    ):
        return {}
    result = {}
    for field in VALUE_FIELDS:
        values = [Decimal(row[field]) for row in data.rows]
        if min(values) != max(values):
            result[field] = {
                "highest": data.rows[values.index(max(values))]["label"],
                "lowest": data.rows[values.index(min(values))]["label"],
            }
    return {"monthly_extremes": result} if result else {}


def mask_numbers(text: str) -> str:
    """Keep short instructions, never the suffix of a larger numeric expression."""

    def substitute(match: re.Match) -> str:
        raw = match[0]
        before, after = text[: match.start()], text[match.end() :]
        if re.search(rf"(?:[负¥$€£+-]|{DIGIT}\s*[.,点]|分之)\s*$", before):
            return "〔数字〕"
        if raw == "一" and after.startswith(("次性", "下", "类", "笔", "家", "起")):
            return raw
        if len(raw) == 1 and COUNT.match(after.lstrip()):
            if raw in "123456789":
                return "一两三四五六七八九"[int(raw) - 1]
            if raw in "一二两三四五六七八九十":
                return raw
        return "〔数字〕"

    masked = NUMBER.sub(substitute, text)
    masked = re.sub(r"〔数字〕(?:[.,]〔数字〕)+", "〔数字〕", masked)
    # A signed amount in a question is not evidence of a refund in the ledger.
    return re.sub(r"(?:负|[+\-−])\s*(?=〔数字〕)", "", masked)


def normalized(value: str):
    text = unicodedata.normalize("NFKC", value)
    return "".join(c for c in text if c.isprintable() or c == "\n")


def mask_encoded_number(match: re.Match):
    token = match.group()
    try:
        decoded = base64.b64decode(
            token + "=" * (-len(token) % 4), altchars=b"-_", validate=True
        ).decode()
    except (binascii.Error, UnicodeDecodeError):
        return token
    return "〔已隐藏〕" if NUMBER.search(normalized(decoded)) else token


def mask_encoded_text(value: str):
    return TOKEN.sub(mask_encoded_number, ENCODED.sub("〔已隐藏〕", value))


@dataclass(frozen=True)
class Reference:
    dataset: str
    field: str
    value: str
    unit: str
    label: str = ""
    matched_net: bool = False


def opaque(prefix):
    return prefix + "".join(secrets.choice(string.ascii_lowercase) for _ in range(8))


def unique_alias(prefix, taken):
    for _ in range(4):
        candidate = opaque(prefix)
        if not taken(candidate):
            return candidate
    raise ValueError("未能分配唯一引用")


class Visibility:
    def __init__(self, book: Book):
        self.book = book
        self.scope = book.scope
        self.names: dict[tuple[str, str], str] = {}
        self.originals: dict[tuple[str, str], str] = {}
        self.values: dict[str, Reference] = {}
        self.tokens: dict[tuple[str, int, str], str] = {}
        self.hidden = {
            normalized(w) for c in self.scope.conditions or () for t in c for w in t.words
        }
        for entry in book.entries:
            if self.scope.hide_merchant or not self.scope.deep:
                self.hidden.add(normalized(entry.merchant))
            if self.scope.hide_note or not self.scope.deep:
                self.hidden.add(normalized(entry.narration))
        self.hidden.discard("")

    def clear(self):
        self.values.clear()
        self.tokens.clear()
        self.names.clear()
        self.originals.clear()

    @property
    def currency(self):
        if self.scope.protect and not re.fullmatch("[A-Z]{2,12}", self.scope.currency):
            return "所选币种"
        return self.scope.currency

    def question(self, text: str):
        # User-entered text is previewed separately. Don't echo private labels into it.
        original = text
        text = normalized(text)
        hidden = False
        for name in sorted(self.hidden, key=len, reverse=True):
            if name.casefold() in text.casefold():
                text = regex.sub(
                    regex.escape(name), "〔已隐藏〕", text, flags=regex.I | regex.FULLCASE
                )
                if name.casefold() in text.casefold():
                    return "〔已隐藏〕"
                hidden = True
        if not self.scope.protect:
            return text if hidden else original
        text = text.replace("六个完整自然月", "完整半年").replace("六个月", "半年")
        text = SPELLED.sub("〔已隐藏〕", mask_encoded_text(text))
        pieces = []
        cursor = 0
        for match in MONTH.finditer(text):
            pieces.append(mask_numbers(text[cursor : match.start()]))
            pieces.append(self.month_label(match))
            cursor = match.end()
        pieces.append(mask_numbers(text[cursor:]))
        return "".join(pieces)

    def month_label(self, match: re.Match) -> str:
        start, end = self.scope.start, self.scope.end
        label = match["iso"]
        if not label:
            raw = match["month"]
            month = int(raw) if raw.isdecimal() else MONTH_NAMES.index(raw) + 1
            if match["year"]:
                year = int(match["year"])
            else:
                year = start.year if month >= start.month else start.year + 1
                last_year = end.year if month <= end.month else end.year - 1
                if year < last_year:
                    return "〔月份有歧义，请补充完整年月〕"
            label = f"{year:04d}-{month:02d}"
        if str(start)[:7] <= label <= str(end)[:7]:
            return label
        return "〔月份超出授权范围〕"

    def unique_month(self, question: str) -> str:
        months = {self.month_label(m) for m in MONTH.finditer(question)}
        if len(months) == 1:
            month = months.pop()
            if month[:4].isdigit():
                return month
        return ""

    def mask_label(self, field: str, value: str) -> bool:
        folded = normalized(value).casefold()
        return bool(
            (field == "merchant" and self.scope.hide_merchant)
            or INSTRUCTION.search(value)
            or any(s.casefold() in folded for s in self.hidden)
            or (self.scope.protect and value and self.mask_label_literal(value))
        )

    @staticmethod
    def mask_label_literal(value):
        return (
            not NAME.fullmatch(value)
            or NUMBER.search(value)
            or SPELLED.search(value)
            or mask_encoded_text(value) != value
        )

    def blocked_labels(self, filters: Filters):
        fields = {t.field for c in filters for t in c}
        if not fields <= self.scope.text_fields() or self.scope.conditions:
            raise ValueError("未授权文字筛选")
        for clause in filters:
            for t in clause:
                if any(
                    (self.scope.protect and self.mask_label_literal(w)) or INSTRUCTION.search(w)
                    for w in t.words
                    if w
                ):
                    raise ValueError("请使用本地匹配")
        labels = {(field, getattr(e, field)) for field in fields for e in self.book.entries}
        return frozenset((field, value) for field, value in labels if self.mask_label(field, value))

    def name(self, field: str, value: str):
        if field not in {"account", *FIELDS}:
            raise ValueError("不支持的分组")
        if field != "account" and not self.scope.deep:
            raise ValueError("未授权明细")
        if field.endswith("_memo") and not self.scope.permits(field):
            raise ValueError("未授权备注")
        if field == "narration" and self.scope.hide_note:
            raise ValueError("摘要已隐藏")
        if (field, value) in self.names:
            return self.names[field, value]
        alias = value or "（未填写）"
        if self.mask_label(field, value) or (field, alias) in self.originals:
            prefix = ("科目" if field == "account" else FIELDS[field]) + "_"
            alias = unique_alias(prefix, lambda name: (field, name) in self.originals)
        self.names[field, value] = alias
        self.originals[field, alias] = value
        return alias

    def filter(self, field: str, alias: str):
        if field == "account" and alias in {"Expenses", "Income"}:
            return alias
        if not alias:
            return ""
        value = self.originals.get((field, alias))
        if not value:
            raise ValueError("请使用当前分析返回的科目或商家")
        return value

    def number(
        self,
        dataset: str,
        index: int,
        field: str,
        value: str,
        unit: str,
        label: str = "",
        *,
        matched_net: bool = False,
    ):
        if not self.scope.protect:
            return value
        key = dataset, index, field
        if key not in self.tokens:
            alias = unique_alias(
                "p_" if unit == "%" else "m_", lambda name: "{{" + name + "}}" in self.values
            )
            token = "{{" + alias + "}}"
            self.tokens[key] = token
            self.values[token] = Reference(dataset, field, value, unit, label, matched_net)
        return self.tokens[key]

    def resolve(self, token: str) -> Reference:
        if token not in self.values:
            raise ValueError("数值引用不存在或已过期")
        return self.values[token]

    def label(self, group: str, label: str):
        if group in TIME or group == "transactions":
            if not re.fullmatch(r"\d{4}-\d\d(?:-\d\d)?", label):
                raise ValueError("无效日期")
            return label
        return self.name(group, label)

    def dataset(self, result: Dataset):
        group = result.spec.group
        if (
            not self.scope.permits(group)
            or result.currency != self.scope.currency
            or result.revision != self.book.revision
        ):
            raise ValueError("结果超出当前范围")
        keys = {"label", *VALUE_FIELDS}
        if group == "transactions":
            keys.update(("account", "merchant", "narration"))
            if self.scope.memo == "read" and not result.query:
                keys.update(("posting_memo", "transaction_memo"))
        rows = []
        if group == "transactions" and not result.query:
            _, _, entries = self.book.matching(result.spec)
            handles = {v: k for k, v in result.receipts.items()}
        for index, row in enumerate(result.rows[:MAX_SAMPLE]):
            if row.keys() != keys:
                raise ValueError("无法安全发送此结果")
            item = {"label": self.label(group, row["label"])}
            if group == "transactions":
                if not result.query:
                    transaction = entries[index].transaction
                    if transaction not in handles:
                        ref = unique_alias("tx_", lambda name: name in result.receipts)
                        handles[transaction] = ref
                        result.receipts[ref] = transaction
                    item["receipt"] = handles[transaction]
                item["merchant"] = self.name("merchant", row["merchant"])
                item["account"] = self.name("account", row["account"])
                if "posting_memo" in keys:
                    for field in ("posting_memo", "transaction_memo"):
                        item[field] = self.name(field, row[field])
                if not self.scope.hide_note:
                    item["narration"] = self.name("narration", row["narration"])
            for field in VALUE_FIELDS:
                item[field] = self.number(
                    result.id,
                    index,
                    field,
                    row[field],
                    result.currency,
                    item.get("merchant", item["label"]),
                    matched_net=field == "net" and result.spec.matched,
                )
            rows.append(item)
        return {
            "id": result.id,
            "group": group,
            "currency": self.currency,
            "truncated": result.truncated,
            "sample_only": len(result.rows) > MAX_SAMPLE,
            **monthly_extremes(result),
            "rows": rows,
        }


class QueryBudget:
    """Bound distinct drill-downs for the whole conversation, including retries."""

    def __init__(self):
        self.lock = Lock()
        self.filters: set[tuple] = set()
        self.small_groups: set[Entry] = set()

    def admit(self, book: Book, spec: Query):
        # Deep mode already grants individual postings, or a single immutable
        # local selection. Summary mode still protects small groups.
        if not book.scope.protect or book.scope.deep:
            return
        with self.lock:
            self._admit(book, spec)

    def _admit(self, book: Book, spec: Query):
        account = spec.account if spec.account not in {"Expenses", "Income"} else ""
        criteria = frozenset(frozenset(t.key for t in c) for c in spec.filters or ())
        key = account, spec.merchant, spec.month, criteria
        if not any(key) or key in self.filters:
            return
        if len(self.filters) >= 8 or sum(bool(value) for value in key) >= 3:
            raise ValueError("已达到本次分析的细分限制")
        _, _, items = book.matching(spec)
        if len(items) < 3:
            if self.small_groups.intersection(items):
                raise ValueError("不能重复细分相互重叠的小样本")
            self.small_groups.update(items)
        self.filters.add(key)
