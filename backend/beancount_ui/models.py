from datetime import date
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .amounts import normalize_amount
from .fulfillment_models import ItemInput


class SplitInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    category: str = Field(pattern=r"^Expenses:[^\s\";]+$")
    amount: Decimal = Field(max_digits=24, decimal_places=8)
    note: str = Field(default="", max_length=2000)

    @field_validator("amount", mode="before")
    @classmethod
    def exact_amount(cls, value):
        if not isinstance(value, str):
            raise ValueError("金额必须以十进制字符串提交")
        return normalize_amount(value)


class EntryInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    date: date
    payee: str = Field(default="", max_length=200)
    narration: str = Field(default="", max_length=500)
    amount: Decimal = Field(ge=0, max_digits=24, decimal_places=8)
    currency: str = Field(default="CNY", pattern=r"^[A-Z][A-Z0-9._-]{0,23}$")
    category: str = Field(pattern=r"^(Expenses|Income):[^\s\";]+$")
    payment: str = Field(pattern=r"^(Assets|Liabilities):[^\s\";]+$")
    note: str = Field(default="", max_length=2000)
    splits: list[SplitInput] = Field(default_factory=list, max_length=100)

    @field_validator("amount", mode="before")
    @classmethod
    def exact_amount(cls, value):
        if not isinstance(value, str):
            raise ValueError("金额必须以十进制字符串提交")
        return normalize_amount(value)


class PostingPrice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["unit", "total"]
    amount: Decimal = Field(ge=0, max_digits=24, decimal_places=8)
    currency: str = Field(pattern=r"^[A-Z][A-Z0-9._-]{0,23}$")

    @field_validator("amount", mode="before")
    @classmethod
    def exact_amount(cls, value):
        return EntryInput.exact_amount(value)


class PostingInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    account: str = Field(pattern=r"^(Assets|Liabilities|Expenses|Income|Equity):[^\s\";]+$")
    amount: Decimal | None = Field(default=None, max_digits=24, decimal_places=8)
    currency: str = Field(default="", pattern=r"^([A-Z][A-Z0-9._-]{0,23})?$")
    note: str = Field(default="", max_length=2000)
    source_index: int | None = Field(default=None, ge=0)
    price: PostingPrice | None = None

    @field_validator("amount", mode="before")
    @classmethod
    def exact_amount(cls, value):
        return None if value is None else EntryInput.exact_amount(value)

    @model_validator(mode="after")
    def priced_units(self):
        if self.price is not None and (self.amount is None or not self.currency):
            raise ValueError("价格换算需要填写分录金额和币种，不能自动推导")
        return self


class PostingEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")
    date: date
    payee: str = Field(default="", max_length=200)
    narration: str = Field(default="", max_length=500)
    note: str = Field(default="", max_length=2000)
    postings: list[PostingInput] = Field(min_length=2, max_length=100)


class OrderInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["paid", "deferred", "settle", "refund_paid", "refund_unpaid"]
    purchase: EntryInput | None = None
    source_id: str = ""
    date: date
    amount: Decimal = Field(ge=0, max_digits=24, decimal_places=8)
    account: str = Field(pattern=r"^(Assets|Liabilities):[^\s\";]+$")
    category: str = ""
    note: str = Field(default="", max_length=2000)
    items: list[ItemInput] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def allocated_prices(self):
        if self.kind not in ("paid", "deferred") and self.amount == 0:
            raise ValueError("结算与退款金额必须大于 0")
        if any(item.allocated_amount is not None for item in self.items):
            if any(item.allocated_amount is None for item in self.items):
                raise ValueError("请为每个商品填写分配金额")
            total = sum((item.allocated_amount for item in self.items), Decimal(0))
            if total != self.amount:
                raise ValueError("商品分配金额合计必须等于订单金额")
            if self.purchase and any(
                item.currency != self.purchase.currency for item in self.items
            ):
                raise ValueError("商品分配金额必须使用账本币种")
        return self

    @field_validator("amount", mode="before")
    @classmethod
    def exact_amount(cls, value):
        return EntryInput.exact_amount(value)


class Mutation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: UUID
    revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    operation: Literal["create", "edit", "delete"] = "create"
    business: str = Field(default="ordinary", pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    transaction_id: str | None = None
    entry: EntryInput | None = None
    posting_entry: PostingEntry | None = None
    raw: str | None = Field(default=None, max_length=100000)
    order: OrderInput | None = None
    values: dict[str, str] | None = Field(default=None, max_length=100)
    layout_version: str | None = None
    claim_order: Literal["paid", "deferred"] | None = None
    claim_items: list[ItemInput] | None = None
    delete_order_id: str | None = Field(default=None, exclude_if=lambda value: value is None)


class CommitInput(BaseModel):
    request_id: UUID


class BatchItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    business: str = Field(default="ordinary", pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    entry: EntryInput | None = None
    posting_entry: PostingEntry | None = None
    raw: str | None = Field(default=None, max_length=100000)
    order: OrderInput | None = None
    values: dict[str, str] | None = Field(default=None, max_length=100)
    layout_version: str | None = None


class BatchMutation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: UUID
    revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    items: list[BatchItem] = Field(min_length=1, max_length=100)
