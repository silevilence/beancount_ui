from datetime import date

import pytest
from beancount_ui.analysis.scope import Scope
from pydantic import ValidationError

PERIOD = dict(start=date(2026, 6, 1), end=date(2026, 11, 30), currency="CNY")


def test_summary_is_default_and_disclosure_is_explicit():
    scope = Scope(**PERIOD)
    assert scope.protect and not scope.deep
    assert not scope.allow_bql
    assert not scope.permits("merchant")
    assert scope.permits("account")
    for invalid in [
        {"mode": "admin"},
        {"protect": False},
        {"deep": True},
        {"mode": "deep", "protect": "false", "share_amounts": True},
        {"mode": "deep", "share_amounts": True},
        {"start": date(2027, 1, 1)},
    ]:
        with pytest.raises(ValidationError):
            Scope(**(PERIOD | invalid))
    visible = Scope(**PERIOD, protect=False, share_amounts=True)
    assert not visible.permits("transactions") and not visible.allow_bql
    deep = Scope(**PERIOD, mode="deep", hide_merchant=True, hide_note=True)
    assert deep.permits("transactions") and not deep.allow_bql
    assert not deep.permits("narration")
    assert Scope(**PERIOD, mode="deep", protect=False, share_amounts=True).allow_bql
