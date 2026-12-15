from uuid import uuid4

import pytest
from beancount_ui.app import create_app
from beancount_ui.fulfillment import Fulfillment
from beancount_ui.grocy import Grocy, GrocyInput
from beancount_ui.ledger import LedgerError
from beancount_ui.models import OrderInput
from beancount_ui.order_corrections import CorrectionInput, OrderCorrections
from beancount_ui.writer import Writer
from fastapi.testclient import TestClient
from test_fulfillment import receipt
from test_writer import mutation


@pytest.fixture
def linked_purchase(ledger, monkeypatch):
    grocy = Grocy(ledger.settings.state_dir)
    grocy.save(GrocyInput(url="http://nas", api_key="secret", enabled=True))
    data = {
        "instance_id": grocy.status()["instance_id"],
        "currency": "CNY",
        "products": [{"id": 1, "name": "水", "qu_id_stock": 1, "qu_id_purchase": 2}],
        "conversions": [{"product_id": 1, "from_qu_id": 2, "to_qu_id": 1, "factor": "12"}],
    }
    monkeypatch.setattr(Grocy, "inventory", lambda self: data)
    monkeypatch.setattr(
        Grocy,
        "receipt_options",
        lambda self: (
            data
            | {
                "locations": [{"id": 1, "name": "厨房"}, {"id": 2, "name": "储物间"}],
                "default_location_id": None,
                "default_best_before_days": None,
            }
        ),
    )
    request = mutation(ledger)
    entry = request.entry.model_dump(mode="json") | {"amount": "120"}
    request.entry = None
    request.order = OrderInput(
        kind="paid",
        purchase=entry,
        date=entry["date"],
        amount="120",
        account=entry["payment"],
        items=[
            {
                "id": str(uuid4()),
                "name": "水",
                "quantity": "2",
                "unit": "箱",
                "product_id": 1,
                "instance_id": data["instance_id"],
                "factor": "12",
                "stock_unit": "瓶",
                "purchase_unit_id": 2,
                "stock_unit_id": 1,
                "unit_price": "5",
                "currency": "CNY",
                "price_confirmed": True,
            }
        ],
    )
    return request, data


def test_purchase_snapshot_only_after_commit(ledger, linked_purchase):
    request, data = linked_purchase
    writer = Writer(ledger)
    result = writer.preview(request)
    assert not Fulfillment(writer).list()
    assert not (writer.state / "grocy-bindings.locked").exists()
    writer.commit(result["request_id"])
    item = Fulfillment(writer).list()[0]["items"][0]
    assert item["quantity"] == "2" and item["factor"] == "12" and item["unit_price"] == "5"
    assert item["received"] == "0"
    assert (writer.state / "grocy-bindings.locked").exists()


def test_delete_only_unlinked_duplicate(ledger, linked_purchase):
    request, _ = linked_purchase
    writer = Writer(ledger)
    plain = mutation(ledger, entry=None, order=request.order.model_copy(update={"items": []}))
    writer.commit(writer.preview(plain)["request_id"])
    request.revision = ledger.refresh().revision
    duplicate = writer.preview(request)
    assert "可能重复记账" in duplicate["warnings"][0]
    writer.commit(duplicate["request_id"])
    service = Fulfillment(writer)
    rows = service.list()
    assert len(rows) == 2
    original = next(row for row in rows if not row["items"][0].get("product_id"))
    client = TestClient(create_app(ledger.settings))
    assert client.get("/api/fulfillment/orders", params={"order_id": original["id"]}).json() == [
        original
    ]
    journal = client.get("/api/journal?day=2026-09-30").json()
    assert {
        row["metadata"]["order-id"]: row["grocy_product_ids"]
        for row in journal["transactions"]
        if "order-id" in row["metadata"]
    } == {row["id"]: [row["items"][0]["product_id"]] for row in rows}
    deletion = delete_order(ledger, original)
    with pytest.raises(LedgerError, match="不一致"):
        writer.preview(deletion.model_copy(update={"delete_order_id": rows[0]["id"]}))
    preview = writer.preview(deletion)
    assert len(service.list()) == 2
    assert preview["deleted_order"]["id"] == original["id"]
    assert "未关联 Grocy" in preview["warnings"][0]
    writer.commit(preview["request_id"])
    Writer(ledger).commit(preview["request_id"])
    (remaining,) = service.list()
    assert remaining["items"][0]["product_id"] == 1 and not remaining["source_changed"]
    assert service.purchase_quantities(request.order.items[0].instance_id)["1"]["pending"] == "24"


def delete_order(ledger, doc):
    return mutation(
        ledger,
        operation="delete",
        transaction_id=doc["source"]["id"],
        delete_order_id=doc["id"],
        entry=None,
    )


@pytest.mark.parametrize("change", ["receive", "link", "cancel_remaining", "release"])
def test_delete_rechecks_order_after_preview(ledger, linked_purchase, change):
    request, _ = linked_purchase
    writer = Writer(ledger)
    plain = mutation(ledger, entry=None, order=request.order.model_copy(update={"items": []}))
    writer.commit(writer.preview(plain)["request_id"])
    service = Fulfillment(writer)
    (order,) = service.list()
    preview = writer.preview(delete_order(ledger, order))
    before = ledger.refresh().revision
    if change == "receive":
        service.receive(receipt(order))
    else:
        item_id = order["items"][0]["id"]
        replacement = request.order.items[0].model_dump(mode="json") | {"id": item_id}
        OrderCorrections(writer).apply(
            CorrectionInput(
                request_id=uuid4(),
                order_id=order["id"],
                item_id=item_id,
                reason="核对订单后更正",
                action="replace_unreceived" if change == "link" else change,
                replacement=replacement if change == "link" else None,
            )
        )
    with pytest.raises(LedgerError, match="预览后"):
        writer.commit(preview["request_id"])
    assert ledger.refresh().revision == before
    if change == "link":
        (updated,) = service.list()
        assert updated["items"][0]["product_id"] == 1 and not updated["operations"]
        assert "Grocy #1" in writer.preview(delete_order(ledger, updated))["warnings"][0]
        with pytest.raises(LedgerError, match="状态已变化"):
            OrderCorrections(writer).apply(
                CorrectionInput(
                    request_id=uuid4(),
                    order_id=order["id"],
                    item_id=item_id,
                    items_version=order["items_version"],
                    action="cancel_remaining",
                    reason="旧页面取消待收",
                )
            )
    if change in ("receive", "cancel_remaining"):
        with pytest.raises(LedgerError, match="收货|取消"):
            writer.preview(delete_order(ledger, order))


def test_pending_order_deletion_recovers_after_ledger_write(ledger, linked_purchase, monkeypatch):
    request, _ = linked_purchase
    writer = Writer(ledger)
    writer.commit(writer.preview(request)["request_id"])
    (order,) = Fulfillment(writer).list()
    preview = writer.preview(delete_order(ledger, order))
    write = writer.write_part

    def interrupted(*args):
        write(*args)
        raise OSError("interrupted")

    monkeypatch.setattr(writer, "write_part", interrupted)
    with pytest.raises(OSError, match="interrupted"):
        writer.commit(preview["request_id"])
    recovered = Writer(ledger)
    assert not Fulfillment(recovered).list()
    assert recovered.commit(preview["request_id"])["status"] == "done"
    assert ledger.refresh().revision == preview["revision"]


def test_product_conversion_or_disappearance_blocks_commit(ledger, linked_purchase):
    request, data = linked_purchase
    writer = Writer(ledger)
    result = writer.preview(request)
    data["conversions"][0]["factor"] = "10"
    with pytest.raises(ValueError, match="换算"):
        writer.commit(result["request_id"])
    assert not Fulfillment(writer).list()
    data["conversions"][0]["factor"] = "12"
    data["products"] = []
    with pytest.raises(ValueError, match="失效"):
        writer.commit(result["request_id"])


def test_grocy_currency_is_ignored_and_allocation_calculates_price(ledger, linked_purchase):
    request, data = linked_purchase
    data["currency"] = "USD"
    body = request.order.model_dump(mode="json")
    body["items"][0].update(allocated_amount="120", unit_price="999", price_confirmed=False)
    request.order = OrderInput.model_validate(body)
    assert request.order.items[0].unit_price == 5
    writer = Writer(ledger)
    preview = writer.preview(request)
    writer.commit(preview["request_id"])
    item = Fulfillment(writer).list()[0]["items"][0]
    assert item["currency"] == "CNY"
    assert item["unit_price"] == "5.00000000"


@pytest.mark.parametrize("field,value", [("no_own_stock", "1"), ("active", "0")])
def test_unstockable_or_inactive_product_rejected(ledger, linked_purchase, field, value):
    request, data = linked_purchase
    data["products"][0][field] = value
    with pytest.raises(ValueError, match="无自有库存|停用"):
        Writer(ledger).preview(request)


def test_multi_product_allocation_must_equal_order_total(linked_purchase):
    request, _ = linked_purchase
    body = request.order.model_dump(mode="json")
    body["items"][0]["allocated_amount"] = "80"
    body["items"].append(body["items"][0] | {"id": str(uuid4()), "allocated_amount": "40"})
    result = OrderInput.model_validate(body)
    assert str(result.items[0].unit_price) == "3.33333333"
    body["items"][1]["allocated_amount"] = "41"
    with pytest.raises(ValueError, match="合计"):
        OrderInput.model_validate(body)
    body["items"][1]["allocated_amount"] = None
    with pytest.raises(ValueError, match="每个商品"):
        OrderInput.model_validate(body)


def test_legacy_items_keep_serialized_request_shape(linked_purchase):
    request, _ = linked_purchase
    item = request.order.items[0]
    assert "allocated_amount" not in item.model_dump(mode="json")
    assert "allocated_amount" not in request.model_dump(mode="json")["order"]["items"][0]
