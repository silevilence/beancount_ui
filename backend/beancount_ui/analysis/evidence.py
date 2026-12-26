"""Structured evidence kept on the application host. Only public conclusions go to the model."""

from dataclasses import dataclass, field
from typing import Literal

Direction = Literal["增加", "减少", "持平"]
Measure = Literal["count", "frequency", "mean", "median", "expenses"]


@dataclass
class PurchaseDetails:
    periods: list[dict]
    changes: dict[Measure, Direction] = field(default_factory=dict)


@dataclass(frozen=True)
class BalanceChange:
    baseline_net: str
    simulated_net: str


@dataclass(frozen=True)
class BudgetDetails(BalanceChange):
    start: str
    end: str
    reduction: int
    expense: str


@dataclass(frozen=True)
class MatchedBudgetDetails(BudgetDetails):
    matched: bool = True


@dataclass(frozen=True)
class Receipt:
    row: int
    merchant: str
    accounts: list[str]


@dataclass(frozen=True)
class ExclusionDetails(BalanceChange):
    selection: Literal["category", "receipt"]
    date: str
    baseline_rank: int
    simulated_rank: int
    baseline_anomaly: bool | None
    simulated_anomaly: bool | None
    user_mentioned_once: bool
    receipt: Receipt | None


CATEGORY_ALIASES = {
    "food": ("餐饮", "吃饭", "伙食", "饮食"),
    "meal": ("餐饮", "吃饭", "伙食", "饮食"),
    "phone": ("手机", "话费", "通讯"),
    "online": ("网购", "线上消费"),
}


def mentions_account(text: str, account: str) -> bool:
    """Recognize a ledger account or one of its common names in a question or claim."""
    words = account.casefold().split(":")[1:]
    folded = text.casefold()
    return any(
        word in folded or any(alias in folded for alias in CATEGORY_ALIASES.get(word, ()))
        for word in words
    )
