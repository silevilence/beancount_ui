"""Literal conditions: every clause must match, any term within a clause may match."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

TextField = Literal["merchant", "narration", "transaction_memo", "posting_memo"]
Operator = Literal["equals", "contains", "excludes"]
FIELDS = {
    "merchant": "商家",
    "narration": "摘要",
    "transaction_memo": "交易备注",
    "posting_memo": "分录备注",
}
OPS = {"equals": "等于", "contains": "包含", "excludes": "不含"}


class Term(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    field: TextField
    op: Operator
    word: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]

    def matches(self, value: str) -> bool:
        if not value.strip():
            return False
        text, word = value.casefold(), self.word.casefold()
        if self.op == "equals":
            return text == word
        return (word in text) == (self.op == "contains")

    @property
    def key(self):
        return self.field, self.op, self.word.casefold()


Clause = Annotated[tuple[Term, ...], Field(min_length=1, max_length=6)]
Filters = Annotated[tuple[Clause, ...], Field(min_length=1, max_length=8)]


def describe(filters: Filters) -> str:
    def label(term):
        return f"{FIELDS[term.field]}{OPS[term.op]}「{term.word}」"

    return " 且 ".join("（" + " 或 ".join(map(label, clause)) + "）" for clause in filters)


def memo_text(item):
    value = (item.meta or {}).get("memo")
    return value if isinstance(value, str) and value.strip() else ""
