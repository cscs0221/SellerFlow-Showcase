from collections import defaultdict
from datetime import datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

import sqlalchemy as sa

from app.core.api_errors import ApiError
from app.models.accounts import Store
from app.models.commerce import Checkout, Payment, SalesOrder, SalesOrderItem
from app.models.catalog import Product
from app.services.auth_limits import clock
from app.services.buyer_catalog import product_query, store_ref
from app.services.store_discounts import active_discounts, applicable_products, discount_amount, public_offer
from app.services.buyer_common import conflict, digest, missing, money
from app.services.buyer_shipping import active_address, checkout_address, market_for_country

CANCELLABLE = ("pending_payment", "paid", "processing")
ZERO = Decimal("0")
MAX_LINES = 100


def get_cart_rows(buyer):
    return buyer.cart_state.get("items", [])


def save_cart(db, buyer, entries):
    buyer.cart_state = {"items": entries, "updated_at": clock(db).isoformat()}


def listed_product(db, product_id, quantity, market):
    query, _ = product_query()
    row = db.execute(query.where(Product.id == product_id)).first()
    if row is None:
        raise conflict("商品或店铺已下架，请移除此商品")
    if market is not None and row[1].shipping_market != market:
        raise conflict("商品暂不配送到当前地址", "ADDRESS_UNAVAILABLE")
    if quantity > row[3]:
        raise ApiError(409, "INSUFFICIENT_STOCK", "库存不足，请调整数量后重试")
    return row


def cart(db, buyer, *, selected=None, validate=False, entries=None):
    if entries is None:
        entries = get_cart_rows(buyer)
    if selected:
        if len(set(selected)) != len(selected):
            raise ApiError(422, "VALIDATION_ERROR", "购物车商品不能重复选择")
        entries = [entry for entry in entries if UUID(entry["id"]) in selected]
        if len(entries) != len(selected):
            raise missing("存在不属于当前购物车的商品")
    if validate and not entries:
        raise conflict("购物车中没有可结算商品")
    groups = {}
    if entries:
        address = active_address(db, buyer.id)
        market = market_for_country(address.details["country"]) if address else None
        query, _ = product_query(include_unavailable=True)
        rows = {str(row[0].id): row for row in db.execute(query.where(
            Product.id.in_([UUID(entry["product_id"]) for entry in entries]),
        ))}
        for entry in entries:
            if entry["product_id"] not in rows:
                raise conflict("商品已不可用，请重新选择商品")
            product, store, category, available, as_of, _ = rows[entry["product_id"]]
            quantity = entry["quantity"]
            is_active = product.status == store.status == category.status == "active"
            currency_valid = product.currency == store.currency
            if not is_active or not currency_valid:
                state = "unavailable"
            elif market is not None and store.shipping_market != market:
                state = "not_deliverable"
            elif available < quantity:
                state = "insufficient"
            else:
                state = "available"
            if validate and state == "unavailable":
                raise conflict("商品下架或币种已变更，请刷新购物车")
            if validate and state == "not_deliverable":
                raise conflict("部分商品暂不配送到当前地址", "ADDRESS_UNAVAILABLE")
            if validate and state == "insufficient":
                raise conflict(f"{product.title} 库存不足，请调整数量", "INSUFFICIENT_STOCK")
            store_id = str(store.id)
            group = groups.setdefault(store_id, {"store": store_ref(store), "items": [], "currency": store.currency})
            current = money(product.price_amount, product.currency)
            line = money(product.price_amount * quantity, product.currency)
            group["items"].append({
                "id": entry["id"], "product_id": str(product.id),
                "product": {"id": str(product.id), "store_id": store_id, "store_name": store.name,
                            "internal_sku": product.internal_sku, "title": product.title, "status": product.status},
                "quantity": quantity, "unit_price": current, "line_total": line, "stock_status": state,
                "price_changed": entry["price"] is not None and current != entry["price"],
                "data_as_of": as_of.isoformat() if as_of else None,
            })
        attach_totals(db, groups, validate=validate)
    return {"cart_id": str(buyer.id), "stores": list(groups.values()),
            "updated_at": buyer.cart_state.get("updated_at", buyer.created_at.isoformat()),
            "simulated": True}


def public_cart_receipt(receipt):
    # Requests retried with an older idempotency key can replay a stored receipt.
    for store in receipt["stores"]:
        for item in store["items"]:
            item.pop("available_qty", None)
    return receipt


def allocate_discount(items, amount, currency):
    remaining = sum((Decimal(item["line_total"]["amount"]) for item in items), ZERO)
    for item in items:
        gross = Decimal(item["line_total"]["amount"])
        share = min(gross, amount, Decimal(money(amount * gross / remaining, currency)["amount"])) if remaining else ZERO
        item["discount"] = money(share, currency)
        remaining -= gross
        amount -= share


def attach_totals(db, groups, *, validate):
    grouped = active_discounts(db, [UUID(id_) for id_ in groups])
    for store_id, group in groups.items():
        currency = group.pop("currency")
        lines = [line for line in group["items"] if line["line_total"]["currency"] == currency]
        purchasable = [line for line in lines if line["stock_status"] == "available"]
        subtotal = sum((Decimal(line["line_total"]["amount"]) for line in lines), ZERO)
        offers = []
        winner, reduction, eligible, note = None, ZERO, [], None
        try:
            for policy in grouped[store_id]:
                matched = [line for line in purchasable if applicable_products(policy.config, (line["product_id"],))]
                if not matched:
                    continue
                offer = public_offer(policy, currency)
                amount = discount_amount(matched, offer, currency)
                offers.append({**offer, "estimated_discount": money(amount, currency)})
                if amount > reduction:
                    winner, reduction, eligible = policy, amount, matched
        except ApiError as exc:
            if validate:
                raise
            winner, reduction, offers, note = None, ZERO, [], exc.message
        if winner:
            allocate_discount(eligible, reduction, currency)
            note = f"已应用{winner.config.get('name') or '本店优惠'}"
        elif offers:
            note = "尚未达到适用优惠的门槛"
        group.update(subtotal=money(subtotal, currency), discount=money(reduction, currency),
                     payable=money(subtotal - reduction, currency), discount_note=note,
                     policy_version=winner.version_no if winner else None,
                     applied_discount_id=str(winner.id) if winner else None,
                     discount_offers=offers,
                     discount_valid_to=winner.effective_to.isoformat() if winner and winner.effective_to else None)


def change_cart(db, buyer, action, resource_id, quantity=None):
    entries = [dict(item) for item in get_cart_rows(buyer)]
    field = "product_id" if action == "add" else "id"
    entry = next((item for item in entries if item[field] == str(resource_id)), None)
    if action != "add" and entry is None:
        raise missing("购物车商品不存在")
    if action == "remove":
        entries.remove(entry)
    else:
        count = quantity + (entry["quantity"] if entry and action == "add" else 0)
        product_id = UUID(entry["product_id"]) if entry else resource_id
        address = active_address(db, buyer.id)
        market = market_for_country(address.details["country"]) if address else None
        product, store, *_ = listed_product(db, product_id, count, market)
        if product.currency != store.currency:
            raise conflict("商品与所属店铺币种不一致")
        if entry is None:
            if len(entries) >= MAX_LINES:
                raise conflict("购物车已达商品种类上限")
            entry = {"id": str(uuid4()), "product_id": str(product_id)}
            entries.append(entry)
        entry.update(quantity=count, price=money(product.price_amount, product.currency))
    save_cart(db, buyer, entries)
    return cart(db, buyer)


def totals_by_currency(groups):
    totals = defaultdict(Decimal)
    for group in groups:
        amount = group["payable"]
        totals[amount["currency"]] += Decimal(amount["amount"])
    return [money(total, currency) for currency, total in sorted(totals.items())]


def commercial_terms(data):
    return [{
        "store_id": group["store"]["id"], "payable": group["payable"], "policy_version": group["policy_version"],
        "discount": group["discount"],
        "items": [{field: line[field] for field in ("id", "product_id", "quantity", "unit_price")}
                  for line in group["items"]],
    } for group in data["stores"]]


def preview(db, buyer, session, payload):
    address = checkout_address(db, buyer.id, payload.shipping_address.model_dump())
    data = cart(db, buyer, selected=payload.cart_item_ids, validate=True)
    now = clock(db)
    expires = min(now + timedelta(minutes=10), session.expires_at)
    id_ = str(uuid4())
    entries = {key: value for key, value in session.checkout_state.get("previews", {}).items()
               if datetime.fromisoformat(value["expires_at"]) > now}
    terms = commercial_terms(data)
    entries[id_] = {
        "expires_at": expires.isoformat(), "terms": terms,
        "address": payload.shipping_address.model_dump(), "address_id": str(address.id),
    }
    session.checkout_state = {**session.checkout_state, "previews": dict(list(entries.items())[-10:])}
    db.commit()
    return {"checkout_token": id_, "stores": data["stores"], "currencies": totals_by_currency(data["stores"]),
            "expires_at": expires.isoformat(), "simulated": True}


def new_checkout(db, buyer, session, payload, key):
    saved = session.checkout_state.get("previews", {}).get(str(payload.checkout_token))
    if saved is None or datetime.fromisoformat(saved["expires_at"]) <= clock(db):
        raise conflict("结算预览已失效，请重新试算", "DATA_STALE")
    address = checkout_address(db, buyer.id, payload.shipping_address.model_dump())
    if saved.get("address_id") != str(address.id) or saved["address"] != payload.shipping_address.model_dump():
        raise conflict("收货地址已修改，请重新试算", "DATA_STALE")
    selected = {UUID(line["id"]) for group in saved["terms"] for line in group["items"]}
    data = cart(db, buyer, selected=selected, validate=True)
    if commercial_terms(data) != saved["terms"]:
        raise conflict("价格、数量或优惠已变化，请重新试算", "DATA_STALE")

    result = create_checkout_from_cart(db, buyer, data, selected, saved["address"], key)
    session.checkout_state = {**session.checkout_state, "previews": {}}
    return result


def create_checkout_from_cart(db, buyer, data, selected, address, key):
    checkout = Checkout(buyer_account_id=buyer.id, shipping_address=address,
                        idempotency_key=digest(f"{buyer.id}:{key}"), simulated=True)
    db.add(checkout)
    db.flush()
    orders = []
    for group in data["stores"]:
        currency = group["payable"]["currency"]
        total = Decimal(group["payable"]["amount"])
        subtotal = Decimal(group["subtotal"]["amount"])
        reduction = Decimal(group["discount"]["amount"])
        store_id = group["store"]["id"]
        selected_coupon = next((offer for offer in group["discount_offers"]
                                if offer["id"] == group["applied_discount_id"]), None)
        discount_snapshot = (
            {"id": selected_coupon["id"], "name": selected_coupon["name"], "version": group["policy_version"]}
            if selected_coupon is not None else None
        )
        order = SalesOrder(checkout_id=checkout.id, store_id=UUID(store_id),
                           buyer_account_id=buyer.id, order_no="SF-" + uuid4().hex[:26],
                           currency=currency, subtotal=subtotal, discount_total=reduction,
                           discount_snapshot=discount_snapshot, total_amount=total, shipping_address=address, simulated=True,
                           idempotency_key=digest(f"{checkout.id}:{store_id}"))
        db.add(order)
        db.flush()
        for line in group["items"]:
            gross = Decimal(line["line_total"]["amount"])
            share = Decimal(line["discount"]["amount"]) if "discount" in line else ZERO
            db.add(SalesOrderItem(
                sales_order_id=order.id, product_id=UUID(line["product_id"]), quantity=line["quantity"],
                unit_price=Decimal(line["unit_price"]["amount"]), discount_amount=share,
                line_total=gross-share, currency=currency, product_snapshot=line["product"],
            ))
        orders.append({"order_id": str(order.id), "order_no": order.order_no, "store_id": store_id,
                       "store": group["store"], "total": group["payable"], "status": order.status})
    payments = []
    for amount in totals_by_currency(data["stores"]):
        currency = amount["currency"]
        payment = Payment(checkout_id=checkout.id, currency=currency, amount=Decimal(amount["amount"]),
                          idempotency_key=digest(f"{checkout.id}:payment:{currency}"))
        db.add(payment)
        db.flush()
        payments.append({"payment_id": str(payment.id), "currency": currency, "amount": amount, "status": payment.status})
    if selected:
        save_cart(db, buyer, [item for item in get_cart_rows(buyer) if UUID(item["id"]) not in selected])
    return {"checkout_id": str(checkout.id), "status": checkout.status,
            "orders": orders, "payments": payments, "simulated": True}


def guide_quote(db, buyer, product_id, quantity, line_id):
    # A transient line uses the same validation and promotions as cart checkout.
    # It never changes the buyer's saved quantities, even when a draft is cancelled.
    picked = {"id": str(line_id), "product_id": str(product_id), "quantity": quantity, "price": None}
    return cart(db, buyer, entries=[picked], validate=True)


def own_order(db, buyer, order_id, *, lock=False):
    query = sa.select(SalesOrder, Store).join(Store).where(
        SalesOrder.id == order_id, SalesOrder.buyer_account_id == buyer.id,
    )
    if lock:
        query = query.with_for_update(of=SalesOrder)
    row = db.execute(query).first()
    if row is None:
        raise missing("订单不存在或无权访问")
    return row


def own_checkout(db, buyer, checkout_id):
    result = db.scalar(sa.select(Checkout).where(
        Checkout.id == checkout_id, Checkout.buyer_account_id == buyer.id, Checkout.simulated.is_(True),
    ).with_for_update())
    if result is None:
        raise missing("模拟结算单不存在或无权访问")
    return result


def update_checkout_state(db, checkout):
    states = set(db.scalars(sa.select(SalesOrder.status).filter_by(checkout_id=checkout.id)))
    if states == {"cancelled"}:
        checkout.status = "cancelled"
    elif "cancelled" in states:
        checkout.status = "partially_cancelled"
    elif "pending_payment" in states:
        checkout.status = "pending_payment"
    elif states == {"completed"}:
        checkout.status = "completed"
    else:
        checkout.status = "paid"


def pay(db, buyer, checkout_id, currency):
    checkout = own_checkout(db, buyer, checkout_id)
    payment = db.scalar(sa.select(Payment).filter_by(checkout_id=checkout.id, currency=currency, provider="demo"))
    orders = db.scalars(sa.select(SalesOrder).filter_by(
        checkout_id=checkout.id, currency=currency, status="pending_payment", simulated=True,
    )).all()
    if payment is None or payment.status != "pending" or not orders:
        raise conflict("该币种无待支付的模拟订单")
    payment.amount = sum((order.total_amount for order in orders), ZERO)
    payment.status = "succeeded"
    for order in orders:
        order.status = "paid"
    update_checkout_state(db, checkout)
    return {"payment_id": str(payment.id), "status": "succeeded",
            "amount": money(payment.amount, currency), "simulated": True}


def order_items(db, order_id):
    return db.scalars(sa.select(SalesOrderItem).where(SalesOrderItem.sales_order_id == order_id)
                      .order_by(SalesOrderItem.created_at, SalesOrderItem.id)).all()


def serialize_lines(lines):
    result = []
    for line in lines:
        snapshot = {name: line.product_snapshot.get(name) for name in ("title", "internal_sku", "image_url")}
        result.append({"id": str(line.id), "product_id": str(line.product_id),
                       "title": snapshot["title"] or "订单商品", "quantity": line.quantity,
                       "unit_price": money(line.unit_price, line.currency), "discount": money(line.discount_amount, line.currency),
                       "line_total": money(line.line_total, line.currency), "product_snapshot": snapshot})
    return result


def summarize_order(db, order, store, lines=None):
    rows = order_items(db, order.id) if lines is None else lines
    return {"id": str(order.id), "order_no": order.order_no, "checkout_id": str(order.checkout_id),
            "store": store_ref(store), "status": order.status, "total": money(order.total_amount, order.currency),
            "item_count": sum(row.quantity for row in rows), "items": serialize_lines(rows),
            "created_at": order.created_at.isoformat(), "simulated": order.simulated,
            "cancel_allowed": order.simulated and order.status in CANCELLABLE}


def cancel(db, buyer, order_id, reason, *, pending_only=False):
    order, store = own_order(db, buyer, order_id, lock=True)
    states = ("pending_payment",) if pending_only else CANCELLABLE
    if not order.simulated or order.status not in states:
        raise conflict("此订单已无法取消，请查看售后入口")
    checkout = own_checkout(db, buyer, order.checkout_id)
    payment = db.scalar(sa.select(Payment).filter_by(checkout_id=checkout.id, currency=order.currency))
    order.cancelled_at = clock(db)
    order.cancel_reason = reason
    order.status = "cancelled"
    if payment and payment.status in ("succeeded", "partially_refunded"):
        order.simulated_cancel_refund = order.total_amount
    elif payment and payment.status == "pending":
        remaining = db.scalar(sa.select(sa.func.coalesce(sa.func.sum(SalesOrder.total_amount), 0)).where(
            SalesOrder.checkout_id == checkout.id, SalesOrder.currency == order.currency,
            SalesOrder.status == "pending_payment",
        ))
        payment.amount = remaining
    update_checkout_state(db, checkout)
    return summarize_order(db, order, store)
