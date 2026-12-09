from uuid import uuid4

import pytest
from beancount_ui.grocy import Grocy, GrocyError, GrocyInput
from beancount_ui.grocy_master import EntityChange, MasterData
from beancount_ui.writer import Writer


@pytest.mark.parametrize(
    "entity,data",
    [
        ("products", {"name": "水", "location_id": 1, "qu_id_purchase": 1, "qu_id_stock": 1}),
        ("locations", {"name": "冰箱", "is_freezer": 1}),
        ("quantity_units", {"name": "瓶"}),
        ("shopping_locations", {"name": "超市"}),
        ("product_groups", {"name": "日用品"}),
        (
            "quantity_unit_conversions",
            {"product_id": 1, "from_qu_id": 2, "to_qu_id": 1, "factor": "12"},
        ),
        (
            "quantity_unit_conversions",
            {"product_id": 1, "from_qu_id": 1, "to_qu_id": 2, "factor": "0.011111111111111112"},
        ),
    ],
)
def test_master_create_update_delete_deduplicated(ledger, monkeypatch, entity, data):
    service = MasterData(Writer(ledger))
    config = service.grocy.save(GrocyInput(url="http://nas", api_key="secret", enabled=True))
    calls = []
    monkeypatch.setattr(
        Grocy, "request", lambda *args, **kwargs: calls.append(args) or {"created_object_id": 4}
    )
    for delete, entity_id in [(False, None), (False, 4), (True, 4)]:
        request = EntityChange(
            request_id=uuid4(),
            instance_id=config["instance_id"],
            entity=entity,
            entity_id=entity_id,
            data=data,
            delete=delete,
        )
        assert service.change(request)["status"] == "done"
        service.change(request)
    assert len(calls) == 3
    assert [c[2] for c in calls] == ["POST", "PUT", "DELETE"]


def test_unknown_master_change_never_repeated(ledger, monkeypatch):
    service = MasterData(Writer(ledger))
    calls = []

    def fail(*args, **kwargs):
        calls.append(args)
        raise GrocyError("remote_error", "引用删除失败")

    monkeypatch.setattr(Grocy, "request", fail)
    request = EntityChange(
        request_id=uuid4(), instance_id="one", entity="products", entity_id=1, delete=True
    )
    assert service.change(request)["status"] == "unknown"
    assert MasterData(service.writer).change(request)["status"] == "unknown"
    assert len(calls) == 1


def test_unknown_fields_and_entities_rejected(ledger):
    service = MasterData(Writer(ledger))
    with pytest.raises(ValueError):
        service.change(
            EntityChange(
                request_id=uuid4(),
                instance_id="one",
                entity="locations",
                data={"name": "位置", "sql": "delete"},
            )
        )
    with pytest.raises(ValueError):
        EntityChange(request_id=uuid4(), instance_id="one", entity="stock_log", delete=True)


def test_product_hierarchy_fields_and_partial_update_preserved(ledger, monkeypatch):
    calls = []
    monkeypatch.setattr(Grocy, "request", lambda *args, **kwargs: calls.append(args) or {})
    service = MasterData(Writer(ledger))
    data = {
        "name": "洗发水",
        "location_id": 1,
        "qu_id_purchase": 1,
        "qu_id_stock": 1,
        "product_group_id": 2,
        "parent_product_id": 3,
        "no_own_stock": 1,
        "cumulate_min_stock_amount_of_sub_products": 1,
    }
    request = EntityChange(
        request_id=uuid4(), instance_id="one", entity="products", entity_id=4, data=data
    )
    service.change(request)
    assert calls[0][3] == data
    request.data["parent_product_id"] = 4
    request.request_id = uuid4()
    with pytest.raises(ValueError, match="自己"):
        service.change(request)


def test_known_unsent_master_change_can_be_corrected(ledger):
    service = MasterData(Writer(ledger))
    request = EntityChange(
        request_id=uuid4(), instance_id="offline", entity="locations", data={"name": "冰箱"}
    )
    result = service.change(request)
    assert result["status"] == "rejected"
    assert "未发送" in result["message"]


def test_master_delete_with_confirmed_foreign_key_reference(ledger, monkeypatch):
    def blocked(*args, **kwargs):
        raise GrocyError("remote_error", "FOREIGN KEY constraint failed")

    monkeypatch.setattr(Grocy, "request", blocked)
    service = MasterData(Writer(ledger))
    request = EntityChange(
        request_id=uuid4(), instance_id="one", entity="locations", entity_id=3, delete=True
    )
    result = service.change(request)
    assert result["status"] == "rejected"
    assert "引用" in result["message"]
