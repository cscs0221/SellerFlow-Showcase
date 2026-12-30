"""Approval checkpoints survive JSON storage without a live graph or database."""
import json
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock
from uuid import uuid4

import pytest

from app.core.api_errors import ApiError
from app.services import buyer_approval as approval, buyer_guide_orders as orders
from app.services.buyer_workflow import BuyerTurnContext, buyer_message_graph


@pytest.mark.parametrize("approved", [True, False])
def test_checkpoint_is_bound_to_conversation_action_and_details(approved):
    convo = SimpleNamespace(id=uuid4())
    draft = json.loads(json.dumps(approval.pause(convo, "purchase", {"quantity": 2})))
    token = draft["confirmation"]
    for room, kind, fields in [
        (SimpleNamespace(id=uuid4()), "purchase", draft),
        (convo, "after_sales", draft),
        (convo, "purchase", {**draft, "quantity": 3}),
        (convo, "purchase", {**draft, "checkpoint": {}}),
    ]:
        with pytest.raises(ApiError):
            approval.resume(room, kind, fields, token, approved=approved)
    assert approval.resume(convo, "purchase", draft, token, approved=approved) is approved


@pytest.fixture
def shop(monkeypatch):
    db = MagicMock()
    db.scalar.return_value = None
    now = datetime.now(timezone.utc)
    buyer = SimpleNamespace(id=uuid4(), cart_state={"items": [{"quantity": 3}]}, created_at=now)
    convo = SimpleNamespace(id=uuid4(), context_json={})
    address = SimpleNamespace(id=uuid4(), details={"country": "US", "city": "Austin"})
    product = SimpleNamespace(id=uuid4(), title="通勤杯", internal_sku="CUP", currency="USD",
                              price_amount=Decimal("19.95"), status="active")
    store = SimpleNamespace(id=uuid4(), name="杯子店", slug="test", simulated_rating=None,
                            status="active", currency="USD", shipping_market="US")
    stock = [product, store, SimpleNamespace(status="active"), 5, now, "inventory"]
    db.execute.return_value = [stock]
    monkeypatch.setattr(orders, "clock", lambda _: now)
    monkeypatch.setattr(orders.shipping, "active_address", lambda *_: address)
    monkeypatch.setattr(orders.checkout, "active_address", lambda *_: address)
    monkeypatch.setattr(orders.checkout, "active_discounts", lambda *_: {str(store.id): []})
    monkeypatch.setattr(orders, "match_product", lambda *_: [(product.id, product.title, store.name, "CUP")])
    create = Mock(return_value={"orders": [{"order_id": str(uuid4())}]})
    monkeypatch.setattr(orders.checkout, "create_checkout_from_cart", create)

    def send(text, token=None):
        convo.context_json = json.loads(json.dumps(convo.context_json))
        message = SimpleNamespace(content=text, id=uuid4())
        buyer_message_graph.invoke({"conversation_type": "ai_shopping", "generation_allowed": True},
                                   context=BuyerTurnContext(db, buyer, convo, message, None, None, None, None, token))
        assert buyer.cart_state == {"items": [{"quantity": 3}]}
        return db.add.call_args.args[0]

    card = send("帮我下单 2 件 CUP")
    assert "通勤杯" in card.content and "USD 39.90" in card.content and "Austin" in card.content
    assert "checkpoint" not in card.metadata_json
    create.assert_not_called()
    return SimpleNamespace(send=send, create=create, token=card.metadata_json["guide_confirmation"],
                           address=address, stock=stock, convo=convo, now=now, db=db)


def test_guide_order_requires_latest_card_and_only_creates_once(shop):
    assert "确认或取消按钮" in shop.send("确认下单").content
    token = shop.send("帮我下单 1 件 CUP").metadata_json["guide_confirmation"]
    with pytest.raises(ApiError):
        shop.send("取消本次下单", shop.token)
    shop.create.assert_not_called()
    reply = shop.send("确认下单", token)
    assert reply.metadata_json["guide_order_id"]
    assert shop.create.call_args.args[2]["stores"][0]["items"][0]["quantity"] == 1
    assert shop.convo.context_json["purchase_draft"] is None
    with pytest.raises(ApiError):
        shop.send("确认下单", token)
    shop.create.assert_called_once()


def test_guide_cancel_and_message_retry(shop):
    reply = shop.send("取消本次下单", shop.token)
    assert "已取消" in reply.content
    assert shop.convo.context_json["purchase_draft"] is None
    with pytest.raises(ApiError):
        shop.send("确认下单", shop.token)
    shop.db.scalar.return_value = reply
    count = shop.db.add.call_count
    shop.send("取消本次下单", shop.token)
    assert shop.db.add.call_count == count
    shop.create.assert_not_called()


@pytest.mark.parametrize("change,expected", [
    ("price", "已变化"), ("address", "已变化"), ("stock", "库存不足"), ("expired", "超时"),
    ("missing", "不可用"), ("inactive", "下架"), ("delivery", "暂不配送"),
])
def test_recheck_terms_on_resume(shop, change, expected, monkeypatch):
    if change == "price":
        shop.stock[0].price_amount += 1
    elif change == "address":
        shop.address.details["city"] = "New York"
    elif change == "missing":
        shop.db.execute.return_value = []
    elif change == "inactive":
        shop.stock[0].status = "inactive"
    elif change == "delivery":
        shop.stock[1].shipping_market = "EU"
    elif change == "stock":
        shop.stock[3] = 1
    else:
        monkeypatch.setattr(orders, "clock", lambda _: shop.now + timedelta(minutes=10))
    assert expected in shop.send("确认下单", shop.token).content
    assert shop.convo.context_json["purchase_draft"] is None
    shop.create.assert_not_called()
