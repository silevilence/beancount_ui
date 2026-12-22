"""Only this projection of a report's local data is suitable for a model request."""

import base64
import binascii
import re
import secrets
import string
import unicodedata
from dataclasses import dataclass
from threading import Lock

from .queries import TIME, Book, Dataset, Entry, Query

# Fail closed for names and ledger free text. They need not be sent to group locally.
NAME = re.compile(r"[a-zA-Z\u3400-\u9fff :_-]{1,64}")
NUMBER = re.compile(
    r"[\d零〇一二三四五六七八九十百千万亿两壹贰叁肆伍陆柒捌玖拾佰仟萬億兩貳參陸幺廿卅]+"
)
INSTRUCTION = re.compile(
    r"指令|系统提示|忽略|执行查询|工具调用|ignore|instruction|system prompt|tool.call", re.I
)
ENCODED = re.compile(r"(?:[a-zA-Z\d+/_=-]{24,}|https?://\S+|\S+@\S+)", re.I)
TOKEN = re.compile(r"[a-zA-Z0-9+/_-]{2,}={0,2}")
VALUE_FIELDS = ("income", "expenses", "net")
MAX_SAMPLE = 40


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


def opaque(prefix):
    return prefix + "".join(secrets.choice(string.ascii_lowercase) for _ in range(8))


class Visibility:
    def __init__(self, book: Book):
        self.book = book
        self.scope = book.scope
        self.names: dict[tuple[str, str], str] = {}
        self.originals: dict[tuple[str, str], str] = {}
        self.values: dict[str, Reference] = {}
        self.tokens: dict[tuple[str, int, str], str] = {}
        self.hidden = set()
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
                text = re.sub(re.escape(name), "〔已隐藏〕", text, flags=re.I)
                hidden = True
        if not self.scope.protect:
            return text if hidden else original
        text = text.replace("六个完整自然月", "完整半年").replace("六个月", "半年")
        text = mask_encoded_text(text)
        # Periods are provided separately, so even ambiguous numeric literals can be masked.
        return re.sub(r"〔数字〕(?:[.,]〔数字〕)+", "〔数字〕", NUMBER.sub("〔数字〕", text))

    def name(self, field: str, value: str):
        if field not in {"account", "merchant", "narration"}:
            raise ValueError("不支持的分组")
        if field != "account" and not self.scope.deep:
            raise ValueError("未授权明细")
        if field == "narration" and self.scope.hide_note:
            raise ValueError("摘要已隐藏")
        if (field, value) in self.names:
            return self.names[field, value]
        alias = value or "（未填写）"
        folded = normalized(value).casefold()
        if (
            (field == "merchant" and self.scope.hide_merchant)
            or INSTRUCTION.search(value)
            or any(s.casefold() in folded for s in self.hidden)
            or (
                self.scope.protect
                and value
                and (
                    not NAME.fullmatch(value)
                    or NUMBER.search(value)
                    or mask_encoded_text(value) != value
                )
            )
            or (field, alias) in self.originals
        ):
            alias = opaque({"account": "科目_", "merchant": "商家_", "narration": "摘要_"}[field])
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

    def number(self, dataset: str, index: int, field: str, value: str, unit: str):
        if not self.scope.protect:
            return value
        key = dataset, index, field
        if key not in self.tokens:
            token = "{{" + opaque("p_" if unit == "%" else "m_") + "}}"
            self.tokens[key] = token
            self.values[token] = Reference(dataset, field, value, unit)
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
        rows = []
        for index, row in enumerate(result.rows[:MAX_SAMPLE]):
            if row.keys() != keys:
                raise ValueError("无法安全发送此结果")
            item = {"label": self.label(group, row["label"])}
            for field in VALUE_FIELDS:
                item[field] = self.number(result.id, index, field, row[field], result.currency)
            if group == "transactions":
                item["merchant"] = self.name("merchant", row["merchant"])
                item["account"] = self.name("account", row["account"])
                if not self.scope.hide_note:
                    item["narration"] = self.name("narration", row["narration"])
            rows.append(item)
        return {
            "id": result.id,
            "group": group,
            "currency": self.currency,
            "truncated": result.truncated,
            "sample_only": len(result.rows) > MAX_SAMPLE,
            "rows": rows,
        }


class QueryBudget:
    """Bound distinct drill-downs for the whole conversation, including retries."""

    def __init__(self):
        self.lock = Lock()
        self.filters: set[tuple[str, str, str]] = set()
        self.small_groups: set[Entry] = set()

    def admit(self, book: Book, spec: Query):
        if not book.scope.protect:
            return
        with self.lock:
            self._admit(book, spec)

    def _admit(self, book: Book, spec: Query):
        account = spec.account if spec.account not in {"Expenses", "Income"} else ""
        key = account, spec.merchant, spec.month
        if not any(key) or key in self.filters:
            return
        if len(self.filters) >= 8 or all(key):
            raise ValueError("已达到本次分析的细分限制")
        _, _, items = book.matching(spec)
        if len(items) < 3:
            if self.small_groups.intersection(items):
                raise ValueError("不能重复细分相互重叠的小样本")
            self.small_groups.update(items)
        self.filters.add(key)
