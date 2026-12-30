"""Resolve explicit guide orders against public listings and the buyer's cart."""

import json
import re
from datetime import datetime, timedelta
from unicodedata import normalize
from uuid import UUID

import sqlalchemy as sa

from app.core.api_errors import ApiError
from app.models.accounts import Store
from app.models.catalog import Product
from app.models.commerce import SalesOrder
from app.models.conversations import ConversationMessage
from app.services import agent_trace as trace, buyer_approval, guide_memory
from app.services import buyer_catalog as catalog, buyer_checkout as checkout, buyer_guide as guide
from app.services import buyer_shipping as shipping
from app.services.auth_limits import clock
from app.services.buyer_common import conflict, digest, missing, money

Message = ConversationMessage
COMMAND = re.compile(
    r"^(?:那(?:么)?[\s,，]*)?(?:请\s*)?"
    r"(?:(?:帮我|给我|替我|我要|我就)\s*(?:下单|买|购买|创建(?:一个|一笔)?订单|生成订单|订购)"
    r"|我想(?:下单|订购)|(?:直接)?下单|(?:创建|生成)(?:一个|一笔)?订单|(?:please\s+)?(?:order\b|place an order(?: for)?\b))"
    r"\s*(.*)$", re.I,
)
QUESTION = re.compile(r"怎么|如何|哪里|能不能|是否|别下单|先不|不要|暂不|取消|[?？]|\bhow\b", re.I)
ITEM_COUNT = re.compile(r"(?<![\d.])(\d+|[零〇一二两三四五六七八九十百千]+)\s*(?:件|个|只|套|款|items?\b|units?\b)", re.I)
LEADING_EN_COUNT = re.compile(r"^(\d+)\s+(?=[a-z])", re.I)
CAPACITY = re.compile(r"\d+(?:\.\d+)?(?:ml|毫升|l|升)", re.I)
CHINESE_COUNT = dict(zip("零一二三四五六七八九", range(10))) | {"两": 2}
REFERENCES = {"", "它", "这个", "这款", "这件", "那款", "那个", "刚才这款", "刚才那款", "刚才推荐的", "this", "it"}
MARKET_MESSAGE = "请先设置收货地址，再发送一次下单指令。"


def intent(question):
    text = normalize("NFKC", question).strip().strip("。！!")
    if QUESTION.search(text):
        return None
    if match := COMMAND.fullmatch(text):
        return match[1]
    if match := re.fullmatch(r"(.+?)[\s,，]*(?:请)?帮我(?:下单|创建订单)", text):
        return match[1]
    return None


def quantity_value(value):
    if value.isdecimal():
        return int(value) if len(value) <= 6 else 0
    if value in CHINESE_COUNT:
        return CHINESE_COUNT[value]
    if re.fullmatch(r"[一二两三四五六七八九]?十[一二三四五六七八九]?", value):
        tens, units = value.split("十")
        return CHINESE_COUNT.get(tens, 1) * 10 + CHINESE_COUNT.get(units, 0)
    return 0


def requested_item(text):
    # An ordinal is a reference, not the number of items to buy.
    counts = []

    def count(match):
        if text[:match.start()].rstrip().endswith("第"):
            return match[0]
        counts.append(match[1])
        return ""

    label = ITEM_COUNT.sub(count, text)
    if match := LEADING_EN_COUNT.match(label):
        counts.append(match[1])
        label = label[match.end():]
    quantity = quantity_value(counts[0]) if len(counts) == 1 else 0 if counts else 1
    label = label.strip(" ,，:：。.！!")
    label = re.sub(r"^(?:商品|产品)\s*[:：]?\s*|\s*(?:的订单|谢谢)$", "", label).strip()
    return label, quantity


def recent_recommendations(db, convo, user_message, market):
    reply = db.scalar(guide.generation_query(convo.id).where(
        Message.created_at < user_message.created_at, Message.visibility == "buyer",
    ).order_by(Message.created_at.desc(), Message.id.desc()).limit(1))
    if not reply or guide.state(reply) != "succeeded" or reply.metadata_json.get("market") != market:
        return []
    result = guide.recommendation_result(db, [reply], market)
    return [item["product"] for item in result.get(reply.id, {}).get("products", [])]


def compact(text):
    return guide.compact_guide_text(normalize("NFKC", text)).replace("毫升", "ml")


@trace.span("match_product")
def match_product(db, convo, user_message, label, market):
    shop, sep, product_label = label.partition(":")
    token = compact(product_label if sep else label)
    variant = re.sub(r"^(?:这款|这个|那款|那个)", "", token)
    if not sep and guide_memory.ORDINAL.fullmatch(token):
        refs = guide_memory.resolve_reference(db, user_message, market, label=token)
        if not refs:
            return []
        query, _ = catalog.product_query()
        rows = db.execute(query.where(shipping.shipping_filter(market), Product.id == refs[0])).all()
        return [(product.id, product.title, store.name, product.internal_sku) for product, store, *_ in rows]
    if not sep and (token in REFERENCES or CAPACITY.fullmatch(variant)):
        options = recent_recommendations(db, convo, user_message, market)
        if token not in REFERENCES:
            options = [product for product in options if variant in CAPACITY.findall(compact(product["title"]))]
        return [(UUID(item["id"]), item["title"], item["store"]["name"], item["internal_sku"])
                for item in options]
    if len(token) < 2 or len(token) > 128:
        return []
    query, _ = catalog.product_query()
    title = sa.func.regexp_replace(sa.func.lower(Product.title), r"[[:space:]*`]+", "", "g")
    sku = sa.func.lower(Product.internal_sku)
    if sep:
        query = query.where(sa.func.lower(Store.name) == shop.strip().lower())
    rows = db.execute(query.where(shipping.shipping_filter(market), sa.or_(
        sku == token, sa.func.strpos(title, token) > 0,
    )).order_by(sa.case((sku == token, 0), (title == token, 1), else_=2), Product.id).limit(8)).all()
    exact = [row for row in rows if token in (compact(row[0].title), compact(row[0].internal_sku))]
    return [(row[0].id, row[0].title, row[1].name, row[0].internal_sku) for row in exact or rows]


def already_replied(db, convo, user_message):
    replay = db.scalar(guide.generation_query(convo.id).where(
        Message.metadata_json["reply_to"].astext == str(user_message.id),
    ))
    if replay:
        return True
    previous = guide.find_reply(db, convo)
    if previous and guide.state(previous) in guide.RUNNING:
        raise conflict("请等上一条导购回复完成后再下单")
    return False


def respond(db, convo, user_message, content, **extra):
    now = clock(db)
    db.add(Message(
        conversation_id=convo.id, sender_type="ai", message_type="text", visibility="buyer",
        source="ai_draft", content=content, created_at=now,
        metadata_json={"guide_state": "succeeded", "reply_to": str(user_message.id),
                       "guide_product_ids": [], **extra},
    ))
    convo.last_message_at = now
    db.flush()


def quote_key(data, address):
    group = data["stores"][0]
    return digest(json.dumps([checkout.commercial_terms(data), group["applied_discount_id"],
                              group["items"][0]["product"], str(address.id), address.details], sort_keys=True))


def pause_purchase(db, buyer, convo, message, product_id, quantity, address):
    data = checkout.guide_quote(db, buyer, product_id, quantity, message.id)
    group = data["stores"][0]
    product = group["items"][0]["product"]
    draft = buyer_approval.pause(convo, "purchase", {
        "product_id": str(product_id), "quantity": quantity, "request_id": str(message.id),
        "quote_key": quote_key(data, address), "expires_at": (clock(db) + timedelta(minutes=10)).isoformat(),
    })
    convo.context_json = {**convo.context_json, "purchase_draft": draft}
    total = group["payable"]
    content = (
        f"请核对下单信息\n\n店铺：{product['store_name']}\n商品：{product['title']}（{product['internal_sku']}）"
        f"\n数量：{quantity} 件\n应付：{total['currency']} {total['amount']}"
        f"\n配送地区：{address.details['country']} · {address.details['city']}"
        "\n\n请在 10 分钟内确认。确认后只创建待付款订单，模拟付款需另行操作。"
    )
    respond(db, convo, message, content, guide_confirmation=draft["confirmation"])


def prepare(db, buyer, convo, user_message, text):
    if already_replied(db, convo, user_message):
        return
    # A newer purchase request supersedes the previous card, even if ambiguous.
    convo.context_json = {**convo.context_json, "purchase_draft": None}
    address = shipping.active_address(db, buyer.id)
    label, quantity = requested_item(text)
    needs_address = False
    if not address:
        content, needs_address = MARKET_MESSAGE, True
    elif not 1 <= quantity <= 100_000:
        content = "请一次指定一款商品，并写明需要的件数，例如「帮我下单 2 件 SF-DEMO-DG450」。"
    else:
        market = shipping.market_for_country(address.details["country"])
        candidates = match_product(db, convo, user_message, label, market)
        if len(candidates) != 1:
            content = "请告诉我准确的商品名称或 SKU。"
            if candidates:
                choices = "\n".join(f"- {shop}：{sku} · {title}" for _, title, shop, sku in candidates[:5])
                content = f"找到多个可选商品。请按「帮我下单 店铺名：SKU」选择。\n\n{choices}"
        else:
            product_id, *_ = candidates[0]
            try:
                return pause_purchase(db, buyer, convo, user_message, product_id, quantity, address)
            except ApiError as error:
                content = error.message
    respond(db, convo, user_message, content, guide_needs_address=needs_address)


def finalize(db, buyer, draft):
    if clock(db) >= datetime.fromisoformat(draft["expires_at"]):
        raise conflict("下单确认已超时，请重新发送下单指令。")
    address = shipping.active_address(db, buyer.id)
    if not address:
        raise conflict(MARKET_MESSAGE)
    data = checkout.guide_quote(db, buyer, UUID(draft["product_id"]), draft["quantity"], draft["request_id"])
    if quote_key(data, address) != draft["quote_key"]:
        raise conflict("商品、优惠、价格或收货地址已变化，请重新下单并核对。")
    with trace.span("checkout"):
        return checkout.create_checkout_from_cart(db, buyer, data, set(), address.details, "guide:" + draft["request_id"])


def decide(db, buyer, convo, message, token):
    if already_replied(db, convo, message):
        return
    command = message.content.strip()
    if not token or command not in ("确认下单", "取消本次下单"):
        respond(db, convo, message, "请使用最新下单信息下方的确认或取消按钮。如无待确认信息，请重新发送下单指令。")
        return
    draft = convo.context_json.get("purchase_draft")
    approved = buyer_approval.resume(convo, "purchase", draft, token, approved=command == "确认下单")
    convo.context_json = {**convo.context_json, "purchase_draft": None}
    if not approved:
        respond(db, convo, message, "已取消本次下单，没有创建订单。")
        return
    try:
        with db.begin_nested():
            receipt = finalize(db, buyer, draft)
    except ApiError as error:
        respond(db, convo, message, error.message, guide_needs_address=error.message == MARKET_MESSAGE)
        return
    respond(db, convo, message, "已为你创建待付款订单。你可以去结算，或取消这笔订单。",
            guide_order_id=receipt["orders"][0]["order_id"])


def order_results(db, buyer_id, messages):
    links = {row.id: UUID(row.metadata_json["guide_order_id"])
             for row in messages if row.metadata_json.get("guide_order_id")}
    if not links:
        return {}
    order_rows = db.scalars(sa.select(SalesOrder).where(
        SalesOrder.buyer_account_id == buyer_id, SalesOrder.id.in_(links.values()),
    )).all()
    by_id = {order.id: order for order in order_rows}
    results = {}
    for msg, order_id in links.items():
        if order := by_id.get(order_id):
            results[msg] = {"order": {
                "id": str(order.id), "order_no": order.order_no, "status": order.status,
                "total": money(order.total_amount, order.currency),
                "items": [{"title": line.product_snapshot["title"], "quantity": line.quantity}
                          for line in checkout.order_items(db, order.id)],
            }}
    return results


def cancel(db, buyer, convo, message_id):
    if convo.conversation_type != "ai_shopping":
        raise missing("没有找到此导购订单")
    msg = db.scalar(guide.generation_query(convo.id).where(Message.id == message_id))
    if not msg or not msg.metadata_json.get("guide_order_id"):
        raise missing("没有找到此导购订单")
    return checkout.cancel(db, buyer, UUID(msg.metadata_json["guide_order_id"]), "买家在导购对话中取消",
                           pending_only=True)
