"""The user grants a range and visibility once. Model tools cannot change either."""

from datetime import date
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator

from .conditions import Filters


class Scope(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    start: date
    end: date
    currency: str = Field(min_length=1, max_length=32)
    mode: Literal["summary", "deep"] = "summary"
    protect: StrictBool = True
    share_amounts: StrictBool = False
    hide_merchant: StrictBool = False
    hide_note: StrictBool = False
    memo: Literal["off", "local", "read"] = "off"

    conditions: Filters | None = None
    compare_period: StrictBool = False

    @model_validator(mode="after")
    def validate_consent(self) -> Self:
        if self.memo != "off" and not self.deep:
            raise ValueError("备注需要深度分析")
        if self.memo == "local" and not self.conditions:
            raise ValueError("仅本地匹配需要指定文字条件")
        if self.compare_period and not self.conditions:
            raise ValueError("同期对照授权仅适用于本地条件")
        if self.conditions and any(
            t.field not in self.text_fields() for c in self.conditions for t in c
        ):
            raise ValueError("不允许使用此文字条件")
        if self.start > self.end:
            raise ValueError("开始日期不能晚于结束日期")
        if self.protect == self.share_amounts:
            raise ValueError("请确认是否允许发送真实金额")
        return self

    @property
    def deep(self) -> bool:
        return self.mode == "deep"

    @property
    def allow_bql(self) -> bool:
        return (
            not self.conditions
            and self.deep
            and self.share_amounts
            and not self.hide_merchant
            and not self.hide_note
        )

    def text_fields(self):
        if not self.deep:
            return set()
        fields = set()
        if not self.hide_merchant:
            fields.add("merchant")
        if not self.hide_note:
            fields.add("narration")
        if self.memo != "off":
            fields.update(("transaction_memo", "posting_memo"))
        return fields

    def permits(self, group: str) -> bool:
        if group in {"month", "week", "day", "account"}:
            return True
        if not self.deep or self.conditions:
            return False
        if group in {"transaction_memo", "posting_memo"}:
            return self.memo == "read"
        return group in {"merchant", "transactions"} or (
            group == "narration" and not self.hide_note
        )
