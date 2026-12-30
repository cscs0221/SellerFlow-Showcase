from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
import sqlalchemy as sa

from app.cli.seed_buyer_catalog import seed_catalog
from app.models.accounts import Store, StorePolicy
from app.models.after_sales import AfterSalesEvent, RefundRecord, ServiceTicket
from app.models.catalog import Product
from app.models.commerce import FbaInventorySnapshot, Payment, SalesOrder
from app.models.conversations import Conversation, ConversationMessage
from test_auth import make_employee
from test_auth_http import bearer, data, evidence, login, qa, register

API = "/api/v1"
ADDR = {
    "name": "QA Buyer", "phone": "5550110", "line1": "10 Demo Road",
    "city": "Demo City", "state": "Demo State", "postal_code": "00001", "country": "US",
}


def write(http, method, url, headers, payload=None, key=None):
    request_headers = {**headers, "Idempotency-Key": key or str(uuid4())}
    return http.request(method, API+url, headers=request_headers, json=payload)


def get(http, url, headers=None, **kwargs):
    return http.get(API+url, headers=headers, **kwargs)


def buyer_login(http, run, suffix, *, save_address=True):
    handle = f"buy_{run}_{suffix}"
    account_id = register(http, handle)["buyer_id"]
    headers = bearer(data(login(http, "buyer", handle))["access_token"])
    if save_address:
        data(write(http, "POST", "/buyer/shipping-addresses", headers, ADDR), 201)
    return account_id, handle, headers


def shops(factory, run, name, markets=("US", "US")):
    employee_id, employee_name, ids = make_employee(factory, shop_count=2)
    with factory.begin() as db:
        stores = [db.get_one(Store, id_) for id_ in ids]
        for store, market, (suffix, currency) in zip(stores, markets, [("US", "USD"), ("EU", "EUR")]):
            store.name = f"QA {name} {suffix} {run}"
            store.currency = currency
            store.shipping_market = market
        seed_catalog(db, stores)
        db.flush()
        products = [
            db.scalar(sa.select(Product.id).where(Product.store_id == id_).order_by(Product.internal_sku).limit(1))
            for id_ in ids
        ]
    return employee_id, employee_name, ids, products


def place_order(http, headers, products, key=None):
    for product in products:
        data(write(http, "POST", "/buyer/cart/items", headers, {"product_id": str(product), "quantity": 1}))
    quote = data(write(http, "POST", "/buyer/checkouts/preview", headers, {"shipping_address": ADDR}))
    payload = {"checkout_token": quote["checkout_token"], "shipping_address": ADDR, "payment_method": "demo"}
    receipt = data(write(http, "POST", "/buyer/checkouts", headers, payload, key), 201)
    return quote, receipt, payload


def test_catalog_cart_checkout_and_multicurrency_payment(qa):
    http, factory, run = qa
    buyer, handle, headers = buyer_login(http, run, "cart")
    _, _, other = buyer_login(http, run, "other")
    employee_id, _, store_ids, products = shops(factory, run, "checkout")
    with factory.begin() as db:
        db.add(StorePolicy(store_id=store_ids[0], policy_type="discount", version_no=1,
                           status="active", created_by_employee_id=employee_id,
                           config={"type": "fixed", "value": "3", "currency": "USD"}))
    assert data(get(http, "/buyer/home"))["products"]
    lookup = data(get(http, "/buyer/search", headers, params={"q": "QA checkout", "store_id": str(store_ids[0])}))
    assert lookup["total"] == 3
    assert "QA checkout" in data(get(http, "/buyer/home", headers))["recent_searches"]
    data(http.delete(API+"/buyer/recent-searches", headers=headers))
    assert not data(get(http, "/buyer/home", headers))["recent_searches"]
    listing = data(get(http, f"/buyer/products/{products[0]}"))
    assert listing["stock_status"] == "in_stock" and "available_qty" not in listing
    assert data(get(http, f"/buyer/stores/{store_ids[0]}"))["products"]["total"] == 3

    assert not data(get(http, "/buyer/cart", headers))["stores"]
    invalid = write(http, "POST", "/buyer/cart/items", headers, {"product_id": str(products[0]), "quantity": 5000})
    data(invalid, 409, "INSUFFICIENT_STOCK")
    assert invalid.json()["message"] == "库存不足，请调整数量后重试"
    add_key = str(uuid4())
    body = {"product_id": str(products[0]), "quantity": 1}
    with ThreadPoolExecutor(max_workers=2) as pool:
        calls = [pool.submit(write, http, "POST", "/buyer/cart/items", headers, body, add_key) for _ in range(2)]
        assert data(calls[0].result()) == data(calls[1].result())
    cart = data(get(http, "/buyer/cart", headers))
    line = cart["stores"][0]["items"][0]
    assert line["quantity"] == 1
    assert "available_qty" not in line
    data(write(http, "PATCH", f"/buyer/cart/items/{line['id']}", other, {"quantity": 1}), 404, "NOT_FOUND")
    data(write(http, "PATCH", f"/buyer/cart/items/{line['id']}", headers, {"quantity": 2}))
    data(write(http, "DELETE", f"/buyer/cart/items/{line['id']}", headers))
    assert not data(get(http, "/buyer/cart", headers))["stores"]
    data(write(http, "POST", "/buyer/cart/items", headers, body))
    data(http.post(API + "/buyer/auth/logout", headers=headers))
    data(get(http, "/buyer/cart", headers), 401, "AUTH_INVALID")
    headers = bearer(data(login(http, "buyer", handle))["access_token"])
    restored = data(get(http, "/buyer/cart", headers))
    assert restored["stores"][0]["items"][0]["quantity"] == 1
    assert not data(get(http, "/buyer/cart", other))["stores"]
    data(write(http, "DELETE", "/buyer/cart/items/" + restored["stores"][0]["items"][0]["id"], headers))

    key = str(uuid4())
    trial, receipt, request = place_order(http, headers, products, key)
    assert {item["currency"] for item in trial["currencies"]} == {"USD", "EUR"}
    assert {shop["discount"]["amount"] for shop in trial["stores"]} == {"3.0000", "0.0000"}
    assert data(write(http, "POST", "/buyer/checkouts", headers, request, key), 201) == receipt
    assert len(receipt["orders"]) == 2
    checkout_id = receipt["checkout_id"]
    usd = f"/buyer/checkouts/{checkout_id}/payments"
    pay_key = str(uuid4())
    result = data(write(http, "POST", usd, headers, {"currency": "USD"}, pay_key))
    assert result["status"] == "succeeded" and result["simulated"]
    assert data(write(http, "POST", usd, headers, {"currency": "USD"}, pay_key)) == result
    data(write(http, "POST", usd, headers, {"currency": "USD"}), 409, "STATE_CONFLICT")
    data(write(http, "POST", usd, other, {"currency": "EUR"}), 404, "NOT_FOUND")

    orders = data(get(http, "/buyer/orders", headers))["items"]
    assert len(orders) == 2 and all(order["simulated"] for order in orders)
    assert data(get(http, "/buyer/orders", other))["total"] == 0
    paid = next(order for order in orders if order["status"] == "paid")
    data(get(http, f"/buyer/orders/{paid['id']}", other), 404, "NOT_FOUND")
    cancel = f"/buyer/orders/{paid['id']}/cancel"
    data(write(http, "POST", cancel, headers, {"reason": "cancel QA"}))
    assert any(row["title"] == "模拟退款已记录"
               for row in data(get(http, f"/buyer/orders/{paid['id']}", headers))["timeline"])
    with factory() as db:
        scoped = db.scalars(sa.select(SalesOrder).filter_by(checkout_id=UUID(checkout_id))).all()
        assert {row.status for row in scoped} == {"cancelled", "pending_payment"}
        assert db.get_one(SalesOrder, UUID(paid["id"])).simulated_cancel_refund > 0
        assert db.scalar(sa.select(sa.func.count()).select_from(Payment).filter_by(checkout_id=UUID(checkout_id))) == 2
        assert db.scalar(sa.select(sa.func.count()).select_from(FbaInventorySnapshot).where(
            FbaInventorySnapshot.store_id.in_(store_ids),
        )) == 6
    evidence("BUYER-HTTP-01", buyer_id=buyer, checkout_id=checkout_id)


def test_checkout_revalidates_price_and_case_is_owned(qa):
    http, factory, run = qa
    buyer, _, headers = buyer_login(http, run, "case")
    _, _, outsider = buyer_login(http, run, "no_case")
    _, employee_name, stores, products = shops(factory, run, "case")
    line = {"product_id": str(products[0]), "quantity": 1}
    data(write(http, "POST", "/buyer/cart/items", headers, line))
    quote = data(write(http, "POST", "/buyer/checkouts/preview", headers, {"shipping_address": ADDR}))
    with factory.begin() as db:
        db.get_one(Product, products[0]).price_amount += 2
    body = {"checkout_token": quote["checkout_token"], "shipping_address": ADDR, "payment_method": "demo"}
    data(write(http, "POST", "/buyer/checkouts", headers, body), 409, "DATA_STALE")
    quote = data(write(http, "POST", "/buyer/checkouts/preview", headers, {"shipping_address": ADDR}))
    body["checkout_token"] = quote["checkout_token"]
    receipt = data(write(http, "POST", "/buyer/checkouts", headers, body), 201)
    order_id = receipt["orders"][0]["order_id"]
    order = data(get(http, f"/buyer/orders/{order_id}", headers))
    item_id = order["items"][0]["id"]

    case_payload = {"order_id": order_id, "order_item_id": item_id,
                    "quantity": 1, "issue_type": "damaged", "requested_resolution": "return_refund",
                    "description": "QA 订单商品有损坏"}
    route = "/buyer/after-sales"
    data(write(http, "POST", route, headers, case_payload), 409, "STATE_CONFLICT")
    with factory.begin() as db:
        db.get_one(SalesOrder, UUID(order_id)).status = "shipped"
    data(write(http, "POST", route, outsider, case_payload), 404, "NOT_FOUND")
    data(write(http, "POST", route, headers, {**case_payload, "quantity": 2}), 409, "STATE_CONFLICT")
    key = str(uuid4())
    ticket = data(write(http, "POST", route, headers, case_payload, key), 201)
    assert data(write(http, "POST", route, headers, case_payload, key), 201) == ticket
    duplicate = write(http, "POST", route, headers, case_payload)
    assert data(duplicate, 409, "DUPLICATE_ACTIVE_TICKET")["ticket_id"] == ticket["id"]
    suffix = f"{route}/{ticket['id']}"
    data(get(http, suffix, outsider), 404, "NOT_FOUND")
    data(write(http, "POST", suffix+"/supplements", headers, {"message": "QA 补充"}))
    with factory.begin() as db:
        db.add(AfterSalesEvent(ticket_id=UUID(ticket["id"]), actor_type="system",
                               event_type="internal_check", visibility="internal",
                               payload={"buyer_visible_summary": "SERVER_INTERNAL_NOTE"}))
        assert not db.scalar(sa.select(sa.func.count()).select_from(RefundRecord).filter_by(ticket_id=UUID(ticket["id"])))
    result = get(http, suffix, headers)
    assert "SERVER_INTERNAL_NOTE" not in result.text
    assert [event["event_type"] for event in data(result)["events"]] == ["submitted", "supplemented"]
    assert data(get(http, route, headers))["total"] == 1
    assert data(get(http, route, outsider))["total"] == 0
    employee = bearer(data(login(http, "employee", employee_name))["access_token"])
    for i, store in enumerate(stores):
        data(http.post(API+"/employee/session/store", headers=employee, json={"store_id": str(store)}))
        assert data(get(http, "/ops/after-sales", employee))["total"] == (1 if i == 0 else 0)
    evidence("BUYER-HTTP-02", buyer_id=buyer, ticket_id=ticket["id"])


@pytest.mark.parametrize("method", ["仅退款", "退货退款"])
def test_store_chat_after_sales_fulfillment(qa, method):
    http, factory, run = qa
    suffix = "rt" if method == "退货退款" else "rf"
    _, _, buyer = buyer_login(http, run, f"chat_{suffix}")
    _, _, other = buyer_login(http, run, f"out_{suffix}")
    _, employee_name, stores, products = shops(factory, run, f"chat {suffix}")
    _, receipt, _ = place_order(http, buyer, products)
    orders = {entry["store"]["id"]: entry["order_id"] for entry in receipt["orders"]}
    order_id, other_store_order = (orders[str(store)] for store in stores)
    with factory.begin() as db:
        db.get_one(SalesOrder, UUID(order_id)).status = "shipped"

    base = "/buyer/conversations"
    convo = data(write(http, "POST", base, buyer, {"conversation_type": "store_consultation", "store_id": str(stores[0])}), 201)
    chat = f"{base}/{convo['id']}/messages"
    shared = f"{base}/{convo['id']}/shareable-orders"
    assert [order["id"] for order in data(get(http, shared, buyer))["items"]] == [order_id]
    data(get(http, shared, other), 404, "NOT_FOUND")

    def message(content, context=None, key=None):
        return write(http, "POST", chat, buyer, {"client_message_id": key or str(uuid4()),
                                               "content": content, "context": context}, key)

    data(message(method, {"shared_order_id": other_store_order}), 404, "NOT_FOUND")
    data(message(method, {"shared_order_id": order_id}), 202)
    assert "申请数量" in data(get(http, chat, buyer))["items"][-1]["content"]
    data(message("1 件"), 202)
    assert "补充售后原因" in data(get(http, chat, buyer))["items"][-1]["content"]
    data(message("收到时有划痕"), 202)
    confirmation = data(get(http, chat, buyer))["after_sales_confirmation"]
    assert confirmation and data(get(http, "/buyer/after-sales", buyer))["total"] == 0
    data(message("确认申请", {"after_sales_confirmation": str(uuid4())}), 409, "STATE_CONFLICT")
    key = str(uuid4())
    assert data(message("确认申请", {"after_sales_confirmation": confirmation}, key), 202) == data(
        message("确认申请", {"after_sales_confirmation": confirmation}, key), 202)
    data(write(http, "POST", chat, buyer, {"client_message_id": key, "content": "确认申请",
                                           "context": {"after_sales_confirmation": confirmation}}), 202)
    cases = data(get(http, "/buyer/after-sales", buyer))["items"]
    assert len(cases) == 1 and cases[0]["status"] == "waiting_assignment"
    ticket_id = cases[0]["id"]
    assert data(get(http, chat, buyer))["items"][-1]["after_sales_ticket_id"] == ticket_id

    employee = bearer(data(login(http, "employee", employee_name))["access_token"])
    path = f"/ops/after-sales/{ticket_id}/progress"
    data(http.post(API+"/employee/session/store", headers=employee, json={"store_id": str(stores[1])}))
    data(write(http, "POST", path, employee, {"action": "approve"}), 404, "NOT_FOUND")
    data(http.post(API+"/employee/session/store", headers=employee, json={"store_id": str(stores[0])}))
    approved = data(write(http, "POST", path, employee, {"action": "approve"}))
    assert approved["status"] == "processing"
    if method == "退货退款":
        data(write(http, "POST", path, employee, {"action": "refund"}), 409, "STATE_CONFLICT")
        received = data(write(http, "POST", path, employee, {"action": "receive"}))
        assert received["return_status"] == "received"
    refund_key = str(uuid4())
    refunded = data(write(http, "POST", path, employee, {"action": "refund"}, refund_key))
    assert refunded["status"] == "resolved" and refunded["refund_status"] == "succeeded"
    replay = data(write(http, "POST", path, employee, {"action": "refund"}, refund_key))
    assert len(refunded["refunds"]) == len(replay["refunds"]) == 1
    events = data(get(http, chat, buyer))["items"]
    assert sum("模拟退款处理完成" in item["content"] for item in events) == 1
    data(message("售后退款进度到哪了"), 202)
    assert "模拟退款记录" in data(get(http, chat, buyer))["items"][-1]["content"]


def test_guide_history_is_separate_and_handoff_reply_is_persisted(qa):
    http, factory, run = qa
    buyer, _, headers = buyer_login(http, run, "chat")
    _, _, outsider = buyer_login(http, run, "no_chat")
    _, ops_name, stores, products = shops(factory, run, "chat")
    path = "/buyer/conversations"
    guide = data(write(http, "POST", path, headers, {"conversation_type": "ai_shopping"}), 201)
    guide_messages = f"{path}/{guide['id']}/messages"
    msg_payload = {"client_message_id": str(uuid4()), "content": "QA 我想找一款太阳能商品"}
    first = data(write(http, "POST", guide_messages, headers, msg_payload), 202)
    assert first["generation_available"] is False and first["stream_url"] is None
    assert data(write(http, "POST", guide_messages, headers, msg_payload), 202) == first
    data(write(http, "POST", guide_messages, headers, {**msg_payload, "content": "different"}), 409, "IDEMPOTENCY_CONFLICT")
    assert data(get(http, guide_messages, headers))["total"] == 1
    assert data(get(http, path, headers, params={"type": "ai_shopping"}))["total"] == 1
    assert data(get(http, path, headers))["total"] == 0
    data(get(http, guide_messages, outsider), 404, "NOT_FOUND")

    handoff = f"{path}/{guide['id']}/handoff"
    body = {"store_id": str(stores[0]), "product_id": str(products[1]), "reason": "请人工确认参数"}
    data(write(http, "POST", handoff, headers, body), 404, "NOT_FOUND")
    body["product_id"] = str(products[0])
    ticket = data(write(http, "POST", handoff, headers, body), 201)
    assert data(write(http, "POST", handoff, headers, body))["ticket_id"] == ticket["ticket_id"]
    assert ticket["conversation_id"] != guide["id"]
    assert data(get(http, path, headers))["total"] == 1
    employee = bearer(data(login(http, "employee", ops_name))["access_token"])
    data(http.post(API+"/employee/session/store", headers=employee, json={"store_id": str(stores[1])}))
    data(get(http, f"/ops/service/tickets/{ticket['ticket_id']}", employee), 404, "NOT_FOUND")
    data(http.post(API+"/employee/session/store", headers=employee, json={"store_id": str(stores[0])}))
    assert data(get(http, "/ops/service/tickets", employee))["total"] == 1
    reply = f"/ops/service/tickets/{ticket['ticket_id']}/messages"
    key = str(uuid4())
    body = {"client_message_id": key, "content": "QA 已由人工确认参数"}
    sent = data(write(http, "POST", reply, employee, body, key))
    assert data(write(http, "POST", reply, employee, body, key))["id"] == sent["id"]
    data(write(http, "POST", reply, employee,
               {"client_message_id": str(uuid4()), "content": "不同回复"}, key),
         409, "IDEMPOTENCY_CONFLICT")
    consultation = f"{path}/{ticket['conversation_id']}"
    history = data(get(http, consultation+"/messages", headers))
    assert [row["content"] for row in history["items"]] == ["请人工确认参数", "QA 已由人工确认参数"]
    assert data(get(http, path, headers))["items"][0]["unread_count"] == 1
    assert data(write(http, "POST", consultation+"/read", headers, {"last_message_id": sent["id"]}))["unread_count"] == 0

    detail = reply.removesuffix("/messages")
    assert data(get(http, detail, employee))["status"] == "waiting_buyer"
    assert data(get(http, "/ops/service/tickets", employee, params={"status": "waiting_buyer"}))["total"] == 1
    follow_up = {"client_message_id": str(uuid4()), "content": "还想确认一下保修期限"}
    data(write(http, "POST", consultation+"/messages", headers, follow_up), 202)
    assert data(get(http, detail, employee))["status"] == "processing"
    assert data(write(http, "POST", reply, employee, body, key))["id"] == sent["id"]
    assert data(get(http, detail, employee))["status"] == "processing"
    reply_again = {"client_message_id": str(uuid4()), "content": "可以在订单详情查看保修说明"}
    data(write(http, "POST", reply, employee, reply_again))
    data(write(http, "POST", consultation+"/messages", headers, follow_up), 202)
    assert data(get(http, detail, employee))["status"] == "waiting_buyer"
    with factory() as db:
        assert db.get_one(ServiceTicket, UUID(ticket["ticket_id"])).store_id == stores[0]
        assert db.get_one(Conversation, UUID(guide["id"])).store_id is None
        assert db.get_one(ConversationMessage, UUID(sent["id"])).sender_type == "employee"
    guide_url = API + path + "/" + guide["id"]
    data(http.delete(guide_url, headers=outsider), 404, "NOT_FOUND")
    data(http.delete(API + consultation, headers=headers), 404, "NOT_FOUND")
    assert data(http.delete(guide_url, headers=headers)) == {"deleted": True}
    assert data(http.delete(guide_url, headers=headers)) == {"deleted": True}
    assert data(get(http, path, headers, params={"type": "ai_shopping"}))["items"] == []
    data(get(http, guide_messages, headers), 404, "NOT_FOUND")
    data(write(http, "POST", guide_messages, headers, msg_payload), 404, "NOT_FOUND")
    assert data(get(http, consultation + "/messages", headers))["total"] == 4
    evidence("BUYER-HTTP-03", buyer_id=buyer, guide_id=guide["id"], ticket_id=ticket["ticket_id"])


def test_buyer_address_drives_catalog_and_checkout(qa):
    http, factory, run = qa
    _, handle, buyer = buyer_login(http, run, "dest", save_address=False)
    _, _, other = buyer_login(http, run, "dest2", save_address=False)
    _, _, store_ids, products = shops(factory, run, "market", markets=("US", "EU"))
    addresses = "/buyer/shipping-addresses"
    data(get(http, addresses), 401, "AUTH_REQUIRED")
    assert data(get(http, addresses, buyer))["items"] == []
    assert data(get(http, "/buyer/home", buyer))["products"]
    assert data(get(http, "/buyer/home", buyer, params={"browse_country": "CN"}))["catalog_market"] is None
    assert data(get(http, "/buyer/search", buyer, params={"store_id": str(store_ids[1])}))["total"] == 3
    located = data(get(http, "/buyer/home", buyer, params={"browse_country": "US"}))
    assert located["catalog_market"] == "US"
    assert str(store_ids[1]) not in {row["id"] for row in located["stores"]}
    data(get(http, f"/buyer/products/{products[1]}", buyer,
             params={"browse_country": "US"}), 404, "NOT_FOUND")
    data(get(http, f"/buyer/products/{products[1]}", buyer,
             params={"browse_country": "DE"}))
    payload = {"product_id": str(products[0]), "quantity": 1}
    cart = data(write(http, "POST", "/buyer/cart/items", buyer, payload))
    item_id = cart["stores"][0]["items"][0]["id"]
    data(write(http, "POST", "/buyer/checkouts/preview", buyer, {"shipping_address": ADDR}), 409, "DATA_STALE")

    us = data(write(http, "POST", addresses, buyer, ADDR), 201)["selected_id"]
    assert data(write(http, "POST", addresses, buyer, ADDR), 201)["selected_id"] == us
    assert data(get(http, "/buyer/home", buyer))["products"]
    data(get(http, f"/buyer/products/{products[0]}", buyer))
    data(get(http, f"/buyer/products/{products[1]}", buyer), 404, "NOT_FOUND")
    data(get(http, f"/buyer/stores/{store_ids[1]}", buyer), 404, "NOT_FOUND")
    assert data(get(http, "/buyer/search", buyer, params={"store_id": str(store_ids[1])}))["total"] == 0
    assert all(row["id"] != str(store_ids[1]) for row in data(get(http, "/buyer/stores", buyer))["items"])

    preview = data(write(http, "POST", "/buyer/checkouts/preview", buyer, {"shipping_address": ADDR}))
    germany = {**ADDR, "country": "DE", "city": "Berlin"}
    de = data(write(http, "POST", addresses, buyer, germany), 201)["selected_id"]
    data(write(http, "PUT", f"{addresses}/{de}/selection", other), 404, "NOT_FOUND")
    assert data(get(http, addresses, other))["items"] == []
    assert data(get(http, "/buyer/home", buyer, params={"browse_country": "US"}))["catalog_market"] == "EU"
    data(get(http, f"/buyer/products/{products[1]}", buyer, params={"browse_country": "US"}))
    data(get(http, f"/buyer/products/{products[0]}", buyer, params={"browse_country": "US"}), 404, "NOT_FOUND")
    assert data(get(http, "/buyer/cart", buyer))["stores"][0]["items"][0]["stock_status"] == "not_deliverable"
    data(write(http, "POST", "/buyer/cart/items", buyer, payload), 409, "ADDRESS_UNAVAILABLE")
    data(write(http, "POST", "/buyer/checkouts/preview", buyer,
               {"shipping_address": germany, "cart_item_ids": [item_id]}), 409, "ADDRESS_UNAVAILABLE")
    body = {"checkout_token": preview["checkout_token"], "shipping_address": ADDR, "payment_method": "demo"}
    data(write(http, "POST", "/buyer/checkouts", buyer, body), 409, "DATA_STALE")
    assert data(write(http, "PUT", f"{addresses}/{us}/selection", buyer))["selected_id"] == us
    reopened = bearer(data(login(http, "buyer", handle))["access_token"])
    book = data(get(http, addresses, reopened))
    assert len(book["items"]) == 2 and book["selected_id"] == us
    evidence("BUYER-HTTP-04", us_address_id=us, eu_address_id=de)


def test_guided_reply_sends_only_approved_fields_and_replays(qa, monkeypatch):
    import json

    import httpx
    from fastapi.testclient import TestClient
    from app.main import app
    from app.services import buyer_guide

    http, factory, run = qa
    _, _, headers = buyer_login(http, run, "reply")
    _, _, outsider = buyer_login(http, run, "rival")
    _, _, stores, _ = shops(factory, run, "reply", markets=("US", "EU"))
    with factory.begin() as db:
        matched_ids = {}
        for store_id, title in zip(stores, ("验收太阳能板 本地在售", "验收太阳能板 其他市场")):
            product = db.scalar(sa.select(Product).filter_by(store_id=store_id).limit(1))
            product.title = title
            matched_ids[store_id] = str(product.id)

    path = "/buyer/conversations"
    guide = data(write(http, "POST", path, headers, {"conversation_type": "ai_shopping"}), 201)
    messages = f"{path}/{guide['id']}/messages"
    old = {"client_message_id": str(uuid4()), "content": "PREVIOUS_PRIVATE_TURN"}
    assert data(write(http, "POST", messages, headers, old), 202)["assistant_message_id"] is None

    provider_inputs = []

    def reply(sent):
        provider_inputs.append(sent)
        yield "这是"
        yield "验收太阳能板 本地在售。验收太阳能板 其他市场。"

    monkeypatch.setenv("DEEPSEEK_API_KEY", "offline-fixture")
    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "1")
    monkeypatch.setattr(buyer_guide, "model_deltas", reply)
    with TestClient(app) as local:
        payload = {"client_message_id": str(uuid4()), "content": "推荐验收太阳能板", "browse_country": "DE"}
        accepted = data(write(local, "POST", messages, headers, payload), 202)
        assert accepted["generation_available"] and accepted["assistant_message_id"]
        assert data(write(local, "POST", messages, headers, payload), 202) == accepted
        assert len(provider_inputs) == 1
        system, user = provider_inputs[0]
        assert user == {"role": "user", "content": payload["content"]}
        products = json.loads(system["content"].split("本次候选商品目录：", 1)[1])
        assert products and all(set(product) == {"name", "price", "stock"} for product in products)
        assert all(product["stock"] in ("in_stock", "out_of_stock", "unknown") for product in products)
        names = {product["name"] for product in products}
        assert "验收太阳能板 本地在售" in names
        assert "验收太阳能板 其他市场" not in names
        assert "PREVIOUS_PRIVATE_TURN" not in json.dumps(provider_inputs)
        assert "10 Demo Road" not in json.dumps(provider_inputs)

        stream_url = accepted["stream_url"]
        forbidden = local.get(stream_url, headers=outsider)
        data(forbidden, 404, "NOT_FOUND")
        reply_id = accepted["assistant_message_id"]
        stream = local.get(stream_url, headers=headers)
        assert stream.headers["content-type"].startswith("text/event-stream")
        assert "这是验收太阳能板 本地在售。验收太阳能板 其他市场。" in stream.text and '"status": "succeeded"' in stream.text
        tail = local.get(stream_url, headers={**headers, "Last-Event-ID": f"{reply_id}:3"})
        assert '"delta": "验收太阳能板 本地在售。验收太阳能板 其他市场。"' in tail.text
        saved = data(get(local, messages, headers))["items"]
        assert saved[-1]["id"] == reply_id and saved[-1]["content"] == "这是验收太阳能板 本地在售。验收太阳能板 其他市场。"
        assert saved[-1]["status"] == "succeeded"
        available_id = matched_ids[stores[0]]
        assert [item["product"]["id"] for item in saved[-1]["result"]["products"]] == [available_id]
        with factory.begin() as db:
            message = db.get_one(ConversationMessage, UUID(reply_id))
            assert message.metadata_json["guide_product_ids"] == [available_id]
            message.metadata_json = {key: value for key, value in message.metadata_json.items()
                                     if key != "guide_product_ids"}
        legacy = data(get(local, messages, headers))["items"][-1]
        assert [item["product"]["id"] for item in legacy["result"]["products"]] == [available_id]

        def provider_rejects(_):
            request = httpx.Request("POST", "https://api.deepseek.com/chat/completions")
            raise httpx.HTTPStatusError("provider rejected", request=request, response=httpx.Response(401))
            yield  # This test double fails when the response iterator is first read.

        monkeypatch.setattr(buyer_guide, "model_deltas", provider_rejects)
        failed = data(write(local, "POST", messages, headers, {
            "client_message_id": str(uuid4()), "content": "新的导购问题",
        }), 202)
        failure = local.get(failed["stream_url"], headers=headers)
        assert '"status": "failed"' in failure.text and '"code": "MODEL_AUTH"' in failure.text
        assert data(get(local, messages, headers))["items"][-1]["status"] == "failed"

        monkeypatch.setattr(buyer_guide, "generate", lambda _reply_id: None)
        pending = data(write(local, "POST", messages, headers, {
            "client_message_id": str(uuid4()), "content": "还想了解容量",
        }), 202)
        assert data(local.delete(API + path + "/" + guide["id"], headers=headers))["deleted"]
        with factory() as db:
            reply = db.get_one(ConversationMessage, UUID(pending["assistant_message_id"]))
            assert reply.metadata_json["guide_state"] == "cancelled"
        data(local.get(pending["stream_url"], headers=headers), 404, "NOT_FOUND")
    evidence("BUYER-HTTP-MODEL", conversation_id=guide["id"])


def test_guide_retrieves_and_persists_public_sources_from_the_selected_market(qa, monkeypatch):
    from fastapi.testclient import TestClient

    from app.main import app
    from app.models.conversations import KnowledgeChunk, KnowledgeDocument
    from app.services import buyer_guide, buyer_knowledge
    from app.models.embedding import EMBEDDING_DIMENSIONS

    http, factory, run = qa
    _, _, headers = buyer_login(http, run, "sources", save_address=False)
    _, _, stores, products = shops(factory, run, "sources", markets=("US", "EU"))
    vector = buyer_knowledge.vector_value([1] + [0] * (EMBEDDING_DIMENSIONS - 1))
    far = buyer_knowledge.vector_value([0, 1] + [0] * (EMBEDDING_DIMENSIONS - 2))
    passages = (
        (0, "product_manual", "本地公开说明", "public", "public", vector),
        (0, "faq", "本地公开问答", "public", "public", vector),
        (1, "faq", "其他市场资料", "public", "public", vector),
        (0, "product_manual", "内部说明", "internal", "public", vector),
        (0, "faq", "内部段落", "public", "internal", vector),
        (0, "faq", "无关段落", "public", "public", far),
    )
    with factory.begin() as db:
        for market, doc_type, title, doc_access, text_access, embedding in passages:
            doc = KnowledgeDocument(
                store_id=stores[market], product_id=products[market], title=title, doc_type=doc_type,
                source_type="demo", version="v1.0", visibility=doc_access, status="active",
            )
            db.add(doc)
            db.flush()
            db.add(KnowledgeChunk(
                store_id=stores[market], document_id=doc.id, chunk_index=0,
                content=title, visibility=text_access, embedding=embedding,
                embedding_model=buyer_knowledge.EMBEDDING_MODEL, embedding_version=buyer_knowledge.EMBEDDING_VERSION,
            ))

    def reply(prompt):
        context = prompt[0]["content"]
        assert all(entry[2] in context for entry in passages[:2])
        assert all(entry[2] not in context for entry in passages[2:])
        assert all(str(id_) not in context for id_ in [*stores, *products])
        yield "可按说明清洗 [1] [2]"

    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "1")
    monkeypatch.setenv("DEEPSEEK_API_KEY", "offline-fixture")
    monkeypatch.setattr(buyer_knowledge, "embed", lambda texts: [vector])
    monkeypatch.setattr(buyer_guide, "model_deltas", reply)

    with TestClient(app) as local:
        conversation = data(write(local, "POST", "/buyer/conversations", headers,
                                  {"conversation_type": "ai_shopping"}), 201)
        messages = f"/buyer/conversations/{conversation['id']}/messages"
        posted = data(write(local, "POST", messages, headers, {
            "client_message_id": str(uuid4()), "content": "怎么清洗？", "browse_country": "US",
        }), 202)
        saved = data(get(local, messages, headers))["items"][-1]
        assert saved["id"] == posted["assistant_message_id"] and saved["status"] == "succeeded"
        assert [source["rank"] for source in saved["citations"]] == [1, 2]
        assert {source["snippet"] for source in saved["citations"]} == {entry[2] for entry in passages[:2]}


def test_capacity_variants_share_catalog_entry_and_use_distinct_cart_skus(qa, monkeypatch):
    from app.cli import seed_cup_catalog
    from app.models.embedding import EMBEDDING_DIMENSIONS
    from app.services.buyer_knowledge import vector_value

    http, factory, run = qa
    _, _, headers = buyer_login(http, run, "cups")
    _, _, stores, _ = shops(factory, run, "cups", markets=("US", "EU"))
    embedding = vector_value([1] + [0] * (EMBEDDING_DIMENSIONS - 1))
    monkeypatch.setattr(seed_cup_catalog, "embed", lambda texts: [embedding for _ in texts])
    with factory.begin() as db:
        assert seed_cup_catalog.seed_cups(db, [db.get_one(Store, id_) for id_ in stores]) == (96, 6)

    query = {"q": "通勤保温杯", "page_size": 1}
    grouped = data(get(http, "/buyer/search", params=query))
    assert grouped["total"] == 1
    family = grouped["items"][0]["family"]
    assert family == {"slug": "demo-cup-travel", "title": "通勤保温杯"}
    for country, store_id in zip(("US", "DE"), stores):
        product = data(get(http, f"/buyer/product-families/{family['slug']}", params={"browse_country": country}))
        assert [v["capacity_ml"] for v in product["variants"]] == [350, 480]
        assert {v["store"]["id"] for v in product["variants"]} == {str(store_id)}

    route = f"/buyer/product-families/{family['slug']}"
    us = data(get(http, route, headers, params={"browse_country": "DE"}))
    assert us["store"]["id"] == str(stores[0])
    small, large = us["variants"]
    assert small["price"] != large["price"]
    filtered = data(get(http, "/buyer/search", headers, params={**query, "price_min": "27"}))
    assert [v["id"] for v in filtered["items"][0]["variants"]] == [large["id"]]
    assert data(get(http, route, headers, params={"preferred_variant": large["id"]}))["id"] == large["id"]
    assert data(get(http, f"/buyer/products/{small['id']}", headers))["family"] == family
    for variant in (small, large):
        cart = data(write(http, "POST", "/buyer/cart/items", headers,
                          {"product_id": variant["id"], "quantity": 1}))
    assert {(item["product_id"], item["unit_price"]["amount"]) for item in cart["stores"][0]["items"]} == {
        (small["id"], small["price"]["amount"]), (large["id"], large["price"]["amount"]),
    }
    eu = data(get(http, route, params={"browse_country": "DE"}))
    data(write(http, "POST", "/buyer/cart/items", headers,
               {"product_id": eu["variants"][0]["id"], "quantity": 1}), 409, "ADDRESS_UNAVAILABLE")


def test_store_assistant_reads_case_and_stops_when_operations_takes_over(qa, monkeypatch):
    from fastapi.testclient import TestClient

    from app.cli.seed_cup_catalog import CUPS, offers, seed_product
    from app.main import app
    from app.services.auth_limits import clock
    from app.services import buyer_store_assistant

    http, factory, run = qa
    _, _, headers = buyer_login(http, run, "svc")
    _, _, outsider = buyer_login(http, run, "rival2")
    _, ops_name, stores, products = shops(factory, run, "service")
    with factory.begin() as db:
        store = db.get_one(Store, stores[0])
        flask = CUPS[-1]
        flask_id = seed_product(db, store, flask, clock(db), offers(store, flask)[1]).id
    _, receipt, _ = place_order(http, headers, [products[0]])
    order_id = receipt["orders"][0]["order_id"]
    order = data(get(http, f"/buyer/orders/{order_id}", headers))
    with factory.begin() as db:
        db.get_one(SalesOrder, UUID(order_id)).status = "shipped"
    case = data(write(http, "POST", "/buyer/after-sales", headers, {
        "order_id": order_id, "order_item_id": order["items"][0]["id"], "quantity": 1,
        "issue_type": "damaged", "requested_resolution": "return_refund", "description": "商品有损坏",
    }), 201)

    store_id = str(stores[0])
    route = "/buyer/conversations"
    payload = {"conversation_type": "store_consultation", "store_id": store_id, "after_sales_id": case["id"]}
    data(write(http, "POST", route, outsider, payload), 404, "NOT_FOUND")
    data(write(http, "POST", route, headers, {**payload, "store_id": str(stores[1])}), 403, "FORBIDDEN")
    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "1")
    monkeypatch.setenv("SELLERFLOW_STORE_AI_ENABLED", "1")

    # Exercise the real SQL for both initial retrieval and the corrective lookup.
    monkeypatch.setenv("SELLERFLOW_EMBEDDING_ENABLED", "0")
    kb = buyer_store_assistant.store_evidence.kb
    recall = kb.recall
    scopes = []

    def local_lookup(db, question, market, *, store_id, product_ids, **options):
        scopes.append((store_id, tuple(product_ids or ())))
        return recall(db, question, market, store_id=store_id, product_ids=product_ids, **options)

    monkeypatch.setattr(kb, "recall", local_lookup)

    with TestClient(app) as local:
        retention = data(write(local, "POST", route, headers, {
            "conversation_type": "store_consultation", "store_id": store_id, "product_id": str(flask_id),
        }), 201)
        retention_messages = f"{route}/{retention['id']}/messages"
        data(write(local, "POST", retention_messages, headers, {
            "client_message_id": str(uuid4()), "content": "这款保温杯的保温效果一般是几个小时呢？",
        }), 202)
        thermal_answer = data(get(local, retention_messages, headers))["items"][-1]["content"]
        assert all(text in thermal_answer for text in ("1200 mL 大容量提环保温壶", "无法确认", "开盖次数", "转人工"))
        assert "补充商品型号" not in thermal_answer
        thread = next(item for item in data(get(local, route, headers))["items"] if item["id"] == retention["id"])
        assert thread["handoff_status"] is None and thread["ticket_id"] is None
        retention_room = retention_messages.removesuffix("/messages")
        manual_ticket = data(write(local, "POST", retention_room + "/handoff", headers, {
            "store_id": store_id, "reason": "请核对商品能保温几小时",
        }), 201)
        retention_ticket_id = manual_ticket["ticket_id"]
        consultation = data(write(local, "POST", route, headers, payload), 201)
        assert consultation["generation_available"] and consultation["after_sales_id"] == case["id"]
        room = f"{route}/{consultation['id']}"

        def send(question):
            return data(write(local, "POST", room + "/messages", headers, {
                "client_message_id": str(uuid4()), "content": question,
            }), 202)

        sent = send("怎么清理这款商品？")
        assert sent["assistant_message_id"] and '"status": "succeeded"' in local.get(sent["stream_url"], headers=headers).text
        assert "转人工" in data(get(local, room + "/messages", headers))["items"][-1]["content"]
        assert set(scopes) == {(stores[0], (flask_id,)), (stores[0], (products[0],))}
        assert send("退款处理进度如何？")["assistant_message_id"] is None
        saved = data(get(local, room + "/messages", headers))["items"]
        assert saved[-1]["after_sales_ticket_id"] == case["id"]
        assert saved[-1]["sender"]["type"] == "agent" and "等待店铺处理" in saved[-1]["content"]
        handoff = data(write(local, "POST", room + "/handoff", headers, {
            "store_id": store_id, "reason": "请运营协助核对售后",
        }), 201)
        assert handoff["conversation_id"] == consultation["id"]
        assert send("我补充一下问题")["assistant_message_id"] is None

    ops = bearer(data(login(http, "employee", ops_name))["access_token"])
    data(http.post(API + "/employee/session/store", headers=ops, json={"store_id": store_id}))
    ticket = data(get(http, f"/ops/service/tickets/{handoff['ticket_id']}", ops))
    agent_path = f"/ops/service/tickets/{retention_ticket_id}/messages"
    from app.services import service_reply

    polish_path = agent_path.removesuffix("/messages") + "/reply-polish"
    original = "这款杯子是480毫升，外出请直立携带。"
    polished = "您好，这款杯子的容量为 480 毫升，外出时请直立携带。"

    def polish_copy(_prompt, payload, _schema):
        assert payload == {"原回复": original}
        return {"content": polished}

    initial_messages = data(get(http, retention_messages, headers))["items"]
    with TestClient(app) as local:
        monkeypatch.setattr(service_reply, "structured_answer", polish_copy)
        data(write(local, "POST", polish_path, ops, {"content": "  "}), 422, "VALIDATION_ERROR")
        assert data(write(local, "POST", polish_path, ops, {"content": original}))["content"] == polished
        monkeypatch.setattr(service_reply, "structured_answer", lambda *_: {"content": "容量为 750 毫升。"})
        data(write(local, "POST", polish_path, ops, {"content": original}), 422, "REPLY_NEEDS_REVIEW")
    assert data(get(http, retention_messages, headers))["items"] == initial_messages

    action_path = retention_room + "/human-service"
    data(write(http, "POST", action_path, outsider, {"ticket_id": retention_ticket_id, "action": "end"}), 404, "NOT_FOUND")
    data(write(http, "POST", agent_path, ops, {
        "client_message_id": str(uuid4()), "content": "公开资料尚无测试结果，已为你核对该规格。",
    }))
    assert data(get(http, agent_path.removesuffix("/messages"), ops))["status"] == "waiting_buyer"
    assert not data(get(http, retention_messages, headers))["human_service"]["prompted"]
    with factory.begin() as db:
        db.get_one(ServiceTicket, UUID(retention_ticket_id)).last_reply_at = clock(db) - timedelta(minutes=10)
    from app.services.shop_monitoring import consultation_cycle
    consultation_cycle()
    first = data(get(http, retention_messages, headers))
    assert first["human_service"]["prompted"]
    assert sum(msg.get("human_service_prompt", False) for msg in first["items"]) == 1
    continued = data(write(http, "POST", action_path, headers, {"ticket_id": retention_ticket_id, "action": "continue"}))
    assert continued["human_service"]["status"] == "waiting_buyer" and not continued["human_service"]["prompted"]
    assert "已继续人工服务" in data(get(http, retention_messages, headers))["items"][-1]["content"]
    with factory.begin() as db:
        db.get_one(ServiceTicket, UUID(retention_ticket_id)).buyer_continued_at = clock(db) - timedelta(minutes=10)
    assert not data(get(http, retention_messages, headers))["human_service"]["prompted"]
    sent = data(write(http, "POST", retention_messages, headers, {
        "client_message_id": str(uuid4()), "content": "可以再核对一下吗？",
    }), 202)
    assert sent["assistant_message_id"] is None
    assert data(get(http, retention_messages, headers))["human_service"]["status"] == "processing"

    data(write(http, "POST", agent_path, ops, {
        "client_message_id": str(uuid4()), "content": "目前可确认的资料已经发给你。",
    }))
    with factory.begin() as db:
        db.get_one(ServiceTicket, UUID(retention_ticket_id)).last_reply_at = clock(db) - timedelta(minutes=40)
    consultation_cycle()
    delayed = data(get(http, retention_messages, headers))
    assert delayed["human_service"]["prompted"]
    assert sum(msg.get("human_service_prompt", False) for msg in delayed["items"]) == 2
    with factory.begin() as db:
        db.get_one(ServiceTicket, UUID(retention_ticket_id)).idle_prompted_at = clock(db) - timedelta(minutes=19)
    consultation_cycle()
    assert data(get(http, retention_messages, headers))["human_service"]["prompted"]
    with factory.begin() as db:
        db.get_one(ServiceTicket, UUID(retention_ticket_id)).idle_prompted_at = clock(db) - timedelta(minutes=20)
    consultation_cycle()
    for _ in range(2):
        ended = data(get(http, retention_messages, headers))
        assert ended["human_service"] is None
        assert sum("人工服务已结束" in msg["content"] for msg in ended["items"]) == 1
    assert data(get(http, agent_path.removesuffix("/messages"), ops))["status"] == "resolved"
    with TestClient(app) as local:
        resumed = data(write(local, "POST", retention_messages, headers, {
            "client_message_id": str(uuid4()), "content": "这款商品多少钱？",
        }), 202)
        assert resumed["assistant_message_id"]

    new_ticket = data(write(http, "POST", retention_room + "/handoff", headers, {
        "store_id": store_id, "reason": "请继续帮我核对商品资料",
    }), 201)["ticket_id"]
    data(write(http, "POST", f"/ops/service/tickets/{new_ticket}/messages", ops, {
        "client_message_id": str(uuid4()), "content": "已经核对了这一款商品。",
    }))
    with factory.begin() as db:
        db.get_one(ServiceTicket, UUID(new_ticket)).last_reply_at = clock(db) - timedelta(minutes=40)
    consultation_cycle()
    assert data(get(http, retention_messages, headers))["human_service"]["prompted"]
    data(write(http, "POST", action_path, headers, {"ticket_id": new_ticket, "action": "continue"}))

    with factory.begin() as db:
        db.get_one(ServiceTicket, UUID(new_ticket)).buyer_continued_at = clock(db) - timedelta(minutes=19)
    consultation_cycle()
    waiting = data(get(http, retention_messages, headers))
    assert waiting["human_service"]["ticket_id"] == new_ticket and not waiting["human_service"]["prompted"]

    with factory.begin() as db:
        db.get_one(ServiceTicket, UUID(new_ticket)).buyer_continued_at = clock(db) - timedelta(minutes=20)
    consultation_cycle()
    assert data(get(http, f"/ops/service/tickets/{new_ticket}", ops))["status"] == "resolved"
    ended = data(get(http, retention_messages, headers))
    assert ended["human_service"] is None
    assert sum("人工服务已结束" in msg["content"] for msg in ended["items"]) == 2

    assert ticket["after_sales_id"] == case["id"]
    assert "等待店铺处理" in [line["content"] for line in ticket["messages"] if line["source"] == "ai"][-1]
    assert "我补充一下问题" in [line["content"] for line in ticket["messages"]]


def test_guide_creates_only_requested_items_and_keeps_pending_order_actions(qa):
    from fastapi.testclient import TestClient
    from app.main import app
    from app.services.auth_limits import clock

    http, factory, run = qa
    with TestClient(app, client=("198.51.100.90", 50000)) as local:
        _, _, buyer = buyer_login(local, run, "gpay")
        _, _, other = buyer_login(local, run, "gout")
        buyer_id, _, no_address = buyer_login(local, run, "gaddr", save_address=False)
    _, _, _, (product_id, _) = shops(factory, run, "guideorders", markets=("US", "EU"))
    with factory() as db:
        product = db.get_one(Product, product_id)
        sku, title = product.internal_sku, product.title
        store_name = db.get_one(Store, product.store_id).name

    def room(headers):
        convo = data(write(http, "POST", "/buyer/conversations", headers, {"conversation_type": "ai_shopping"}), 201)
        return "/buyer/conversations/" + convo["id"]

    url = room(buyer)

    def send(text, url=url, headers=buyer):
        payload = {"content": text, "client_message_id": str(uuid4())}
        return data(write(http, "POST", url + "/messages", headers, payload), 202)

    unaddressed = room(no_address)
    send(f"帮我下单 {sku}", unaddressed, no_address)
    assert data(get(http, unaddressed + "/messages", no_address))["items"][-1]["result"]["needs_shipping_address"]
    with factory() as db:
        assert not db.scalar(sa.select(SalesOrder.id).filter_by(buyer_account_id=UUID(buyer_id)))

    send("怎么下单？")
    send("帮我下单一个不存在的商品")
    assert data(get(http, "/buyer/orders", buyer))["total"] == 0
    data(write(http, "POST", "/buyer/cart/items", buyer, {"product_id": str(product_id), "quantity": 3}))
    request = {"content": f"帮我下单 2 件 {store_name}：{sku}", "client_message_id": str(uuid4())}
    replay_key = str(uuid4())
    sent = data(write(http, "POST", url + "/messages", buyer, request, replay_key), 202)
    assert data(write(http, "POST", url + "/messages", buyer, request, replay_key), 202) == sent
    assert data(write(http, "POST", url + "/messages", buyer, request), 202) == sent

    def confirm():
        history = data(get(http, url + "/messages", buyer))
        token = history["guide_confirmation"]
        assert token and history["items"][-1]["guide_confirmation"] == token
        assert "checkpoint" not in str(history)
        payload = {"content": "确认下单", "client_message_id": str(uuid4()), "context": {"guide_confirmation": token}}
        key = str(uuid4())
        decision = data(write(http, "POST", url + "/messages", buyer, payload, key), 202)
        assert data(write(http, "POST", url + "/messages", buyer, payload, key), 202) == decision
        assert data(write(http, "POST", url + "/messages", buyer, payload), 202) == decision
        assert data(get(http, url + "/messages", buyer))["guide_confirmation"] is None

    assert data(get(http, "/buyer/orders", buyer))["total"] == 0
    confirm()
    history = data(get(http, url + "/messages", buyer))["items"]
    msg = next(row for row in history if row.get("result", {}).get("order"))
    order = msg["result"]["order"]
    assert order["status"] == "pending_payment" and order["items"] == [{"quantity": 2, "title": title}]
    assert data(get(http, "/buyer/orders", buyer))["total"] == 1
    assert data(get(http, "/buyer/cart", buyer))["stores"][0]["items"][0]["quantity"] == 3
    cancel = url + "/guide-orders/" + msg["id"] + "/cancel"
    data(write(http, "POST", cancel, other), 404, "NOT_FOUND")
    assert data(write(http, "POST", cancel, buyer))["status"] == "cancelled"
    assert data(get(http, url + "/messages", buyer))["items"][-1]["result"]["order"]["status"] == "cancelled"

    # A previous, unambiguous recommendation supplies the product for a follow-up.
    with factory.begin() as db:
        db.add(ConversationMessage(
            conversation_id=UUID(url.rsplit("/", 1)[1]), sender_type="ai", message_type="text",
            source="ai_draft", visibility="buyer", content=f"推荐 {title}。", created_at=clock(db),
            metadata_json={"guide_state": "succeeded", "guide_product_ids": [str(product_id)], "market": "US"},
        ))
    send("帮我创建订单")
    confirm()
    msg = data(get(http, url + "/messages", buyer))["items"][-1]
    pending = data(get(http, "/buyer/orders/" + msg["result"]["order"]["id"], buyer))
    assert pending["status"] == "pending_payment" and pending["items"][0]["quantity"] == 1
    payment = f"/buyer/checkouts/{pending['checkout_id']}/payments"
    assert data(write(http, "POST", payment, buyer, {"currency": pending["total"]["currency"]}))["status"] == "succeeded"
    data(write(http, "POST", url + "/guide-orders/" + msg["id"] + "/cancel", buyer), 409, "STATE_CONFLICT")
    assert data(get(http, url + "/messages", buyer))["items"][-1]["result"]["order"]["status"] == "paid"


def test_guide_budget_filters_and_carries_forward_product_type(qa, monkeypatch):
    import json
    from decimal import Decimal

    from fastapi.testclient import TestClient
    from app.cli.seed_cup_catalog import CUPS, offers, seed_product
    from app.services.auth_limits import clock
    from app.main import app
    from app.services import buyer_guide

    http, factory, run = qa
    _, _, (us, eu), _ = shops(factory, run, "budget", markets=("US", "EU"))
    with factory.begin() as db:
        now = clock(db)
        for store_id in (us, eu):
            store = db.get_one(Store, store_id)
            for cup in CUPS:
                for offer in offers(store, cup):
                    seed_product(db, store, cup, now, offer)

    inputs = []

    def model(sent):
        products = json.loads(sent[0]["content"].split("本次候选商品目录：", 1)[1])
        inputs.append(products)
        yield "推荐 " + products[0]["name"]

    monkeypatch.setenv("DEEPSEEK_API_KEY", "offline-fixture")
    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "1")
    monkeypatch.setattr(buyer_guide, "model_deltas", model)
    with TestClient(app, client=("198.51.100.14", 50000)) as local:
        _, _, buyer = buyer_login(local, run, "budget", save_address=False)
        guide = data(write(local, "POST", "/buyer/conversations", buyer, {"conversation_type": "ai_shopping"}), 201)
        path = f"/buyer/conversations/{guide['id']}/messages"
        for question, limit in [("我的预算是30以内，有没有推荐的杯子", 30), ("预算在€50以内呢", 50)]:
            data(write(local, "POST", path, buyer, {
                "content": question, "client_message_id": str(uuid4()), "browse_country": "DE",
            }), 202)
            assert inputs[-1] and all(
                "杯" in item["name"] and Decimal(item["price"]["amount"]) <= limit and item["price"]["currency"] == "EUR"
                for item in inputs[-1]
            )
            reply = data(get(local, path, buyer, params={"browse_country": "DE"}))["items"][-1]
            assert reply["status"] == "succeeded" and reply["result"]["products"]
        data(write(local, "POST", path, buyer, {
            "content": "预算在€1以内呢", "client_message_id": str(uuid4()), "browse_country": "DE",
        }), 202)
        assert "暂时没有" in data(get(local, path, buyer))["items"][-1]["content"]
        assert len(inputs) == 2
        for question, expected in [("换成玻璃的呢", "预算 ≤ 1 EUR"), ("改成50欧元", "预算 ≤ 50 EUR"),
                                   ("清空本轮需求", None)]:
            data(write(local, "POST", path, buyer, {
                "content": question, "client_message_id": str(uuid4()), "browse_country": "DE",
            }), 202)
            last = data(get(local, path, buyer, params={"browse_country": "DE"}))["items"][-1]
            if expected:
                assert expected in last["guide_conditions"] and "玻璃" in last["guide_conditions"]
            else:
                assert "guide_conditions" not in last and "已清空" in last["content"]
        assert len(inputs) == 3


def test_real_reply_recovery_and_cancel(qa, monkeypatch):
    """Two dispatchers compete for a queued reply while the HTTP client cancels."""
    import subprocess
    import sys
    from threading import Event

    from app.services import buyer_guide as guide, reply_recovery as recovery
    from app.services.auth_limits import clock

    http, factory, run = qa
    _, _, headers = buyer_login(http, run, "recover", save_address=False)
    convo = data(write(http, "POST", "/buyer/conversations", headers, {"conversation_type": "ai_shopping"}), 201)
    path = f"/conversations/{convo['id']}"
    rid, old = uuid4(), uuid4()
    with factory.begin() as db:
        now = clock(db)
        for mid, phase, age in [(rid, "queued", 9), (old, "running", 90)]:
            db.add(ConversationMessage(
                id=mid, conversation_id=UUID(convo["id"]), sender_type="ai", message_type="text",
                content="", visibility="buyer", source="ai_draft", created_at=now - timedelta(seconds=age),
                metadata_json={"reply_to": str(uuid4()), "guide_state": phase, "public_stock_only": True,
                               "deadline": (now + timedelta(seconds=guide.MAX_SECONDS - age)).isoformat()},
            ))

    started, release = Event(), Event()
    calls, results = [], []

    def delayed_reply(mid):
        calls.append(mid)
        results.append(guide.store_progress(mid, "这款🧊", "running"))
        started.set()
        if release.wait(8):
            results.append(guide.store_progress(mid, "迟到的回复", "succeeded"))

    monkeypatch.setattr(guide, "enabled", lambda: True)
    monkeypatch.setattr(guide, "_generate", delayed_reply)
    with factory.begin() as db:
        expired = db.get_one(ConversationMessage, old, with_for_update=True)
        # Keep the expired row locked while another connection scans for work.
        assert expired.metadata_json["guide_state"] == "running"
        subprocess.run([sys.executable, "-c", "from app.services.reply_recovery import sweep; sweep(0)"],
                       check=True, timeout=12)
        db.refresh(expired)
        assert expired.metadata_json["guide_state"] == "running"
    assert rid in recovery.sweep(3)
    with factory() as db:
        assert db.get_one(ConversationMessage, old).metadata_json["error_code"] == "REPLY_TIMEOUT"
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(guide.generate, rid, recovered=True)
        try:
            assert started.wait(4)
            pool.submit(guide.generate, rid).result(timeout=4)
            assert data(write(http, "POST", path + "/cancel-generation", headers, {"message_id": str(rid)}))["cancelled"]
        finally:
            release.set()
        first.result(timeout=4)
    assert calls == [rid] and results == [True, False]
    with factory() as db:
        row = db.get_one(ConversationMessage, rid)
        assert row.content == "这款🧊" and row.metadata_json["guide_state"] == "cancelled"
    tail = get(http, path + "/events", {**headers, "Last-Event-ID": f"{rid}:3"}, params={"message_id": str(rid)})
    assert tail.status_code == 200 and tail.text.count("event: message.delta") == 1
    assert '"delta": "🧊"' in tail.text and '"status": "cancelled"' in tail.text
