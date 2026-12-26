"""Literal conditions: every clause must match, any term within a clause may match."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

TextField = Literal["merchant", "narration", "transaction_memo", "posting_memo"]
Operator = Literal[
    "equals", "contains", "excludes", "starts_with", "ends_with", "is_empty", "in", "any_contains"
]
FIELDS = {
    "merchant": "商家",
    "narration": "摘要",
    "transaction_memo": "交易备注",
    "posting_memo": "分录备注",
}
OPS = {
    "equals": "等于",
    "contains": "包含",
    "excludes": "不含",
    "starts_with": "开头是",
    "ends_with": "结尾是",
    "is_empty": "未填写",
    "in": "等于任一",
    "any_contains": "包含任一",
}


class Term(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    field: TextField
    op: Operator
    word: Annotated[str, StringConstraints(strip_whitespace=True, max_length=80)] = ""

    @property
    def words(self):
        return self.word.split("|") if self.op in {"in", "any_contains"} else [self.word]

    @model_validator(mode="after")
    def validate_words(self):
        if self.op == "is_empty":
            if self.word:
                raise ValueError("未填写条件不能指定关键词")
        elif len(self.words) > 6 or any(not w or w.strip() != w for w in self.words):
            raise ValueError("请输入一至六个非空关键词，分隔符两侧不留空格")
        return self

    def matches(self, value: str) -> bool:
        if not value.strip():
            return self.op == "is_empty"
        text, word = value.casefold(), self.word.casefold()
        if self.op == "equals":
            return text == word
        if self.op == "contains":
            return word in text
        if self.op == "excludes":
            return word not in text
        if self.op == "starts_with":
            return text.startswith(word)
        if self.op == "ends_with":
            return text.endswith(word)
        if self.op == "in":
            return any(text == w.casefold() for w in self.words)
        if self.op == "any_contains":
            return any(w.casefold() in text for w in self.words)
        return False

    @property
    def key(self):
        return self.field, self.op, self.word.casefold()


Clause = Annotated[tuple[Term, ...], Field(min_length=1, max_length=6)]
Filters = Annotated[tuple[Clause, ...], Field(min_length=1, max_length=8)]


def describe(filters: Filters) -> str:
    def label(term):
        return f"{FIELDS[term.field]}{OPS[term.op]}" + (f"「{term.word}」" if term.word else "")

    return " 且 ".join("（" + " 或 ".join(map(label, clause)) + "）" for clause in filters)


def memo_text(item):
    value = (item.meta or {}).get("memo")
    return value if isinstance(value, str) and value.strip() else ""
