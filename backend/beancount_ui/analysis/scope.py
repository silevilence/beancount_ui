"""The user grants a range and visibility once. Model tools cannot change either."""

from datetime import date
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator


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

    @model_validator(mode="after")
    def validate_consent(self) -> Self:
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
        return self.deep and self.share_amounts and not self.hide_merchant and not self.hide_note

    def permits(self, group: str) -> bool:
        if group in {"month", "week", "day", "account"}:
            return True
        if not self.deep:
            return False
        return group in {"merchant", "transactions"} or (
            group == "narration" and not self.hide_note
        )
