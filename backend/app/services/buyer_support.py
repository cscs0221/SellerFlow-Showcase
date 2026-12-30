from collections import defaultdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from uuid import UUID

import sqlalchemy as sa

from app.core.api_errors import ApiError, forbidden
from app.models.accounts import BuyerAccount, EmployeeAccount, Store, StorePolicy
from app.models.after_sales import AfterSalesEvent, AfterSalesItem, RefundRecord, ReturnRecord, ServiceTicket
from app.models.commerce import SalesOrder, SalesOrderItem
from app.models.conversations import Conversation, ConversationMessage
from app.services import agent_trace as trace, guide_memory, guide_suggestions
from app.services import buyer_guide_orders, buyer_chat_after_sales
from app.services import buyer_guide as guide, buyer_knowledge as knowledge, buyer_store_assistant as store_assistant
from app.services.buyer_workflow import BuyerTurnContext, buyer_message_graph
from app.services.auth_limits import clock
from app.services.buyer_catalog import find_product, public_store, store_ref
from app.services.buyer_checkout import order_items, own_order, summarize_order
from app.services.buyer_common import conflict, digest, missing, money
from app.services.ops_policies import effective_policy, ticket_deadlines, ticket_sla_view

ISSUE_OPTIONS = {
    "damaged": ["refund", "return_refund", "replacement", "repair", "other"],
    "missing": ["refund", "replacement", "other"],
    "not_fit": ["refund", "return_refund", "other"],
    "usage": ["repair", "other"],
    "refund": ["refund", "return_refund", "other"],
    "return": ["return_refund", "other"],
}
REFUND_OR_RETURN = ("refund", "return_refund")
FINISHED_TICKETS = ("closed", "resolved")
HUMAN_SERVICE_PROMPT_DELAY = timedelta(minutes=10)
HUMAN_SERVICE_RESPONSE_WINDOW = timedelta(minutes=20)
CASE_ORDER_STATES = ("shipped", "completed", "after_sales")
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def ticket_number(ticket):
    prefix = "SF-AFS-" if ticket.ticket_type == "after_sales" else "SF-CS-"
    return prefix + ticket.id.hex.upper()


def case_eligibility(db, order, lines):
    if order.status not in CASE_ORDER_STATES:
        return {"eligible": False, "reason": "已发货或已完成的订单可申请售后", "items": []}
    existing = db.execute(sa.select(AfterSalesItem, ServiceTicket.status).join(ServiceTicket).where(
        AfterSalesItem.sales_order_item_id.in_([line.id for line in lines])
    )).all()
    refund_totals = dict(db.execute(
        sa.select(AfterSalesItem.sales_order_item_id, sa.func.sum(RefundRecord.amount))
        .join(RefundRecord, RefundRecord.after_sales_item_id == AfterSalesItem.id)
        .where(AfterSalesItem.sales_order_item_id.in_([line.id for line in lines]),
               RefundRecord.status.in_(("pending", "executing", "unknown", "succeeded")))
        .group_by(AfterSalesItem.sales_order_item_id)
    ).all())
    item_ids = [item.id for item, _ in existing]
    refunded_items = set(db.scalars(sa.select(RefundRecord.after_sales_item_id).where(
        RefundRecord.after_sales_item_id.in_(item_ids),
        RefundRecord.status.in_(("pending", "executing", "unknown", "succeeded")),
    )))
    return_quantities = dict(db.execute(
        sa.select(ReturnRecord.after_sales_item_id, sa.func.sum(ReturnRecord.quantity))
        .where(ReturnRecord.after_sales_item_id.in_(item_ids), ReturnRecord.status != "cancelled")
        .group_by(ReturnRecord.after_sales_item_id)
    ).all())
    by_item = defaultdict(list)
    for item, state in existing:
        by_item[item.sales_order_item_id].append((item, state))
    results = []
    for line in lines:
        prior = by_item[line.id]
        active = {item.issue_type for item, state in prior if state not in FINISHED_TICKETS
                  and item.status not in ("closed", "rejected")}
        reserved = 0
        for item, state in prior:
            pending = (item.requested_resolution in REFUND_OR_RETURN
                       and state not in FINISHED_TICKETS
                       and item.status not in ("closed", "rejected"))
            consumed = item.status in ("refunded", "returned") or item.id in refunded_items
            reserved += max(
                return_quantities.get(item.id, 0),
                item.quantity if pending or consumed else 0,
            )
        available = max(0, line.quantity - reserved)
        balance = max(Decimal(0), line.line_total - refund_totals.get(line.id, Decimal(0)))
        options = []
        for issue, resolutions in ISSUE_OPTIONS.items():
            if issue in active or not available:
                continue
            compatible = [value for value in resolutions if value not in REFUND_OR_RETURN or balance > 0]
            if compatible:
                options.append({"issue_type": issue, "requested_resolutions": compatible,
                                "max_quantity": available, "refundable_amount": money(balance, line.currency)})
        results.append({"order_item_id": str(line.id), "max_quantity": available,
                        "eligible": bool(options), "options": options})
    return {"eligible": any(item["eligible"] for item in results), "items": results}


def order_detail(db, order, store):
    lines = order_items(db, order.id)
    summary = summarize_order(db, order, store, lines)
    address = order.shipping_address
    timeline = [{"title": "订单已创建", "status": "pending_payment", "created_at": order.created_at.isoformat()}]
    payment_at = db.scalar(sa.select(sa.func.max(SalesOrder.updated_at)).where(
        SalesOrder.id == order.id, SalesOrder.status == "paid",
    ))
    if payment_at:
        timeline.append({"title": "演示支付已完成", "status": "paid", "source": "demo",
                         "created_at": payment_at.isoformat()})
    if order.cancelled_at:
        timeline.append({"title": "订单已取消", "status": "cancelled", "description": order.cancel_reason,
                         "created_at": order.cancelled_at.isoformat()})
        if order.simulated_cancel_refund:
            timeline.append({"title": "模拟退款已记录", "status": "succeeded", "source": "demo",
                             "description": f"{order.currency} {order.simulated_cancel_refund:.4f}",
                             "created_at": order.cancelled_at.isoformat()})
    return {
        **summary, "timeline": timeline, "after_sales_entry": case_eligibility(db, order, lines),
        "shipping_address": {**{key: address.get(key) for key in ("phone", "city", "state", "postal_code", "country")},
                             "recipient": address.get("name", address.get("recipient")),
                             "address_line1": address.get("line1", address.get("address_line1")),
                             "address_line2": address.get("line2", address.get("address_line2"))},
    }


def case_query(buyer_id=None, store_id=None):
    query = sa.select(ServiceTicket, SalesOrder, Store).join(
        SalesOrder, sa.and_(SalesOrder.id == ServiceTicket.sales_order_id,
                            SalesOrder.store_id == ServiceTicket.store_id,
                            SalesOrder.buyer_account_id == ServiceTicket.buyer_account_id)
    ).join(Store, Store.id == ServiceTicket.store_id).where(ServiceTicket.ticket_type == "after_sales")
    if buyer_id is not None:
        query = query.where(ServiceTicket.buyer_account_id == buyer_id)
    if store_id is not None:
        query = query.where(ServiceTicket.store_id == store_id)
    return query


def case_details(db, ticket, order, store, *, detail=False):
    pairs = db.execute(sa.select(AfterSalesItem, SalesOrderItem).join(SalesOrderItem).where(
        AfterSalesItem.ticket_id == ticket.id,
    ).order_by(AfterSalesItem.created_at, AfterSalesItem.id)).all()
    items = []
    for item, line in pairs:
        items.append({"id": str(item.id), "order_item_id": str(line.id),
                      "title": line.product_snapshot.get("title"), "quantity": item.quantity,
                      "issue_type": item.issue_type, "requested_resolution": item.requested_resolution,
                      "status": item.status, "policy_version": item.policy_version})
    refunds = list(db.scalars(sa.select(RefundRecord).filter_by(ticket_id=ticket.id)
                              .order_by(RefundRecord.created_at.desc(), RefundRecord.id)))
    returns = list(db.scalars(sa.select(ReturnRecord).filter_by(ticket_id=ticket.id)
                              .order_by(ReturnRecord.created_at.desc(), ReturnRecord.id)))
    info = {
        "id": str(ticket.id), "ticket_no": ticket_number(ticket), "application_no": ticket_number(ticket),
        "store": store_ref(store), "order_id": str(order.id), "order_no": order.order_no,
        "items": items, "status": ticket.status, "created_at": ticket.created_at.isoformat(),
        "updated_at": ticket.updated_at.isoformat(), "simulated": order.simulated,
        "refund_status": refunds[0].status if refunds else "none",
        "return_status": returns[0].status if returns else "none",
        "product_handling_status": next((row.inspection_result for row in returns if row.inspection_result), "none"),
        "reconciliation_required": any(row.status == "unknown" for row in refunds),
        "allowed_actions": ["supplement"] if ticket.status in ("waiting_assignment", "waiting_buyer", "processing") else [],
    }
    if detail:
        policy_version = next((item.policy_version for item, _ in pairs if item.policy_version), None)
        if policy_version and policy_version.removeprefix("v").isdecimal():
            policy = db.scalar(sa.select(StorePolicy).filter_by(
                store_id=store.id, policy_type="after_sales", version_no=int(policy_version.removeprefix("v")),
            ))
            if policy is not None:
                info["policy"] = {**{key: policy.config.get(key) for key in (
                    "title", "terms", "application_days", "refund_limit", "currency",
                )}, "version": policy_version}
        info.update(ticket_sla_view(ticket, clock(db)))
        events = db.scalars(sa.select(AfterSalesEvent).filter_by(ticket_id=ticket.id, visibility="buyer")
                            .order_by(AfterSalesEvent.created_at, AfterSalesEvent.id))
        info.update(
            events=[{"id": str(row.id), "event_type": row.event_type, "visibility": "buyer",
                     "summary": row.payload.get("buyer_visible_summary"),
                     "created_at": row.created_at.isoformat(), "source": "demo" if order.simulated else None}
                    for row in events],
            refunds=[{"id": str(row.id), "amount": money(row.amount, row.currency), "status": row.status,
                      "simulated": order.simulated, "updated_at": row.updated_at.isoformat()} for row in refunds],
            returns=[{"id": str(row.id), "quantity": row.quantity, "status": row.status,
                      "received_at": row.received_at.isoformat() if row.received_at else None,
                      "simulated": order.simulated, "updated_at": row.updated_at.isoformat()} for row in returns],
            product_handling=[{"id": str(row.id), "status": row.inspection_result or "inspecting",
                               "quantity": row.sellable_qty + row.unsellable_qty, "simulated": order.simulated}
                              for row in returns if row.inspection_result],
        )
    return info


def find_case(db, buyer, ticket_id, *, lock=False):
    query = case_query(buyer.id).where(ServiceTicket.id == ticket_id)
    if lock:
        query = query.with_for_update(of=ServiceTicket)
    result = db.execute(query).first()
    if result is None:
        raise missing("售后工单不存在或无权访问")
    return result


def check_attachments(items):
    if items:
        raise ApiError(422, "VALIDATION_ERROR", "当前支持文字说明，附件上传尚未接入")


def buyer_case_event(db, buyer, ticket, type_, summary):
    db.add(AfterSalesEvent(ticket_id=ticket.id, event_type=type_, actor_type="buyer",
                           actor_id=buyer.id, visibility="buyer",
                           payload={"buyer_visible_summary": summary}))


def create_case(db, buyer, payload, *, conversation_id=None):
    check_attachments(payload.attachments)
    order, store = own_order(db, buyer, payload.order_id, lock=True)
    line = db.scalar(sa.select(SalesOrderItem).filter_by(
        id=payload.order_item_id, sales_order_id=order.id,
    ))
    if line is None:
        raise missing("订单明细不存在")
    duplicate = db.scalar(sa.select(ServiceTicket.id).join(AfterSalesItem).where(
        AfterSalesItem.sales_order_item_id == line.id, AfterSalesItem.issue_type == payload.issue_type,
        ServiceTicket.status.not_in(FINISHED_TICKETS), AfterSalesItem.status.not_in(("closed", "rejected")),
    ).limit(1))
    if duplicate:
        raise ApiError(409, "DUPLICATE_ACTIVE_TICKET", "同一商品已有此类售后申请",
                       details={"ticket_id": str(duplicate)})
    entry = case_eligibility(db, order, [line])["items"]
    options = entry[0]["options"] if entry else []
    option = next((value for value in options if value["issue_type"] == payload.issue_type), None)
    if not option or payload.quantity > option["max_quantity"]:
        raise conflict("订单状态或商品可申请数量已变化")
    if payload.requested_resolution not in option["requested_resolutions"]:
        raise ApiError(422, "VALIDATION_ERROR", "期望处理方式与当前问题或余额不匹配")
    now = clock(db)
    ticket = ServiceTicket(store_id=store.id, buyer_account_id=buyer.id, created_at=now, conversation_id=conversation_id,
                           sales_order_id=order.id, ticket_type="after_sales", **ticket_deadlines(db, store.id, now))
    db.add(ticket)
    db.flush()
    policy = effective_policy(db, store.id, "after_sales")
    db.add(AfterSalesItem(ticket_id=ticket.id, sales_order_item_id=line.id, quantity=payload.quantity,
                           issue_type=payload.issue_type, requested_resolution=payload.requested_resolution,
                           policy_version=f"v{policy.version_no}" if policy else None))
    buyer_case_event(db, buyer, ticket, "submitted", payload.description)
    db.flush()
    return case_details(db, ticket, order, store, detail=True)


def supplement(db, buyer, ticket_id, payload):
    check_attachments(payload.attachments)
    ticket, order, store = find_case(db, buyer, ticket_id, lock=True)
    if ticket.status not in ("waiting_assignment", "waiting_buyer", "processing"):
        raise conflict("当前工单状态不能补充信息")
    if ticket.status == "waiting_buyer":
        ticket.status = "processing"
    ticket.updated_at = clock(db)
    buyer_case_event(db, buyer, ticket, "supplemented", payload.message)
    db.flush()
    return case_details(db, ticket, order, store, detail=True)


def own_conversation(db, buyer, id_, *, lock=False):
    query = sa.select(Conversation).where(
        Conversation.id == id_, Conversation.buyer_account_id == buyer.id,
        Conversation.conversation_type.in_(("ai_shopping", "store_consultation")),
        sa.or_(Conversation.conversation_type != "ai_shopping", Conversation.status != "archived"),
    )
    if lock:
        query = query.with_for_update()
    item = db.scalar(query)
    if item is None:
        raise missing("会话不存在或无权访问")
    return item


def delete_guide_conversation(db, buyer, conversation_id):
    convo = db.scalar(sa.select(Conversation).where(
        Conversation.id == conversation_id, Conversation.buyer_account_id == buyer.id,
        Conversation.conversation_type == "ai_shopping",
    ).with_for_update())
    if convo is None:
        raise missing("导购会话不存在或无权访问")
    if convo.status != "archived":
        guide.cancel(db, convo)
        guide_suggestions.discard(convo)
        convo.status = "archived"
    return {"deleted": True}


def visible_messages(id_):
    return sa.select(ConversationMessage).filter_by(conversation_id=id_, visibility="buyer")


def find_handoff(db, id_):
    return db.scalar(sa.select(ServiceTicket).where(
        ServiceTicket.conversation_id == id_, ServiceTicket.ticket_type != "after_sales",
    ).order_by(ServiceTicket.created_at.desc(), ServiceTicket.id.desc()).limit(1))


def active_handoff(db, conversation_id):
    ticket = find_handoff(db, conversation_id)
    return ticket if ticket and ticket.status not in FINISHED_TICKETS else None


def human_service_view(ticket):
    if ticket is None:
        return None
    return {
        "ticket_id": str(ticket.id), "status": ticket.status,
        "prompted": ticket.status == "waiting_buyer" and ticket.idle_prompted_at is not None,
    }


def finish_human_service(db, convo, ticket, now):
    ticket.status = "resolved"
    ticket.resolved_at = now
    record_chat(db, convo, actor_type="system", actor_id=None, client_id=None,
                content="人工服务已结束，已切回 AI 客服。")


def sync_human_service(db, convo, now=None):
    # Callers hold the conversation lock while changing a consultation ticket.
    ticket = active_handoff(db, convo.id)
    if not ticket or ticket.status != "waiting_buyer" or not ticket.last_reply_at or convo.status != "active":
        return ticket
    now = now if now is not None else clock(db)
    continued_at = ticket.buyer_continued_at
    waiting_since = continued_at if continued_at and continued_at >= ticket.last_reply_at else ticket.idle_prompted_at
    if waiting_since is not None:
        if now - waiting_since >= HUMAN_SERVICE_RESPONSE_WINDOW:
            finish_human_service(db, convo, ticket, now)
            return None
    elif now - ticket.last_reply_at >= HUMAN_SERVICE_PROMPT_DELAY:
        message = record_chat(db, convo, actor_type="system", actor_id=None, client_id=None,
                              content="还需要继续人工服务吗？20 分钟内没有回应，人工服务将自动结束。",
                              context={"human_service_prompt": True})
        ticket.idle_prompted_at = message.created_at
    return ticket


def human_service_action(db, convo, payload):
    if convo.conversation_type != "store_consultation" or convo.status != "active":
        raise conflict("该会话没有可操作的人工服务")
    now = clock(db)
    ticket = sync_human_service(db, convo, now)
    if not ticket or ticket.id != payload.ticket_id:
        return {"human_service": human_service_view(ticket)}
    if payload.action == "end":
        finish_human_service(db, convo, ticket, now)
        return {"human_service": None}
    if ticket.status == "waiting_buyer" and ticket.idle_prompted_at is not None:
        message = record_chat(
            db, convo, actor_type="system", actor_id=None, client_id=None,
            content="已继续人工服务。请发送你的问题，20 分钟内没有新消息将自动结束。",
        )
        ticket.buyer_continued_at = message.created_at
        ticket.idle_prompted_at = None
    return {"human_service": human_service_view(ticket)}


def unread(db, convo):
    return db.scalar(sa.select(sa.func.count()).select_from(ConversationMessage).where(
        ConversationMessage.conversation_id == convo.id, ConversationMessage.visibility == "buyer",
        ConversationMessage.sender_type != "buyer",
        sa.or_(
            ConversationMessage.metadata_json["guide_state"].astext.is_(None),
            ConversationMessage.metadata_json["guide_state"].astext == "succeeded",
        ),
        ConversationMessage.created_at > (convo.buyer_read_at or EPOCH),
    ))


def reply_available(convo, ticket=None):
    if convo.status != "active":
        return False
    if convo.conversation_type == "ai_shopping":
        return guide.enabled()
    return ticket is None and store_assistant.enabled()


def conversation_view(db, convo):
    store = db.get(Store, convo.store_id) if convo.store_id else None
    phase = ConversationMessage.metadata_json["guide_state"].astext
    last = db.scalar(visible_messages(convo.id).where(sa.or_(phase.is_(None), phase == "succeeded")).order_by(
        ConversationMessage.created_at.desc(), ConversationMessage.id.desc(),
    ).limit(1))
    ticket = active_handoff(db, convo.id)
    return {"id": str(convo.id), "conversation_type": convo.conversation_type, "store": store_ref(store) if store else None,
            "status": convo.status, "unread_count": unread(db, convo),
            "last_message": guide.display_content(last) if last else None,
            "last_message_at": last.created_at.isoformat() if last else None,
            "product": convo.context_json.get("product"), "ticket_id": str(ticket.id) if ticket else None,
            "handoff_status": ticket.status if ticket else None,
            "after_sales_id": convo.context_json.get("after_sales_id"),
            "generation_available": reply_available(convo, ticket)}


def create_conversation(db, buyer, payload):
    if payload.conversation_type == "ai_shopping":
        if payload.store_id or payload.product_id or payload.order_id or payload.after_sales_id:
            raise ApiError(400, "BAD_REQUEST", "导购会话无需指定店铺、商品或订单")
        store_id, context = None, {}
    else:
        if payload.store_id is None:
            raise ApiError(400, "BAD_REQUEST", "请选择咨询店铺")
        store_id = public_store(db, payload.store_id).id
        order_id = payload.order_id
        if payload.after_sales_id:
            case, order, _ = find_case(db, buyer, payload.after_sales_id)
            if case.store_id != store_id or (order_id is not None and order_id != order.id):
                raise forbidden("售后工单不属于当前店铺或订单")
            order_id = order.id
        context = conversation_context(db, buyer, store_id, payload.product_id, order_id)
        if payload.after_sales_id:
            context["after_sales_id"] = str(payload.after_sales_id)
        reused = db.scalar(sa.select(Conversation).filter_by(
            store_id=store_id, buyer_account_id=buyer.id,
            conversation_type="store_consultation", status="active",
        ).where(Conversation.context_json.op('-')('shared_order_id').op('-')('after_sales_draft')
                .op('-')('recent_after_sales_id') == context).order_by(Conversation.created_at.desc()).limit(1))
        if reused:
            return {**conversation_view(db, reused), "reused": True}
    convo = Conversation(store_id=store_id, buyer_account_id=buyer.id,
                         conversation_type=payload.conversation_type, context_json=context)
    db.add(convo)
    db.flush()
    return conversation_view(db, convo)


def conversation_context(db, buyer, store_id, product_id, order_id):
    context = {}
    if product_id:
        product, *_ = find_product(db, product_id, store_id=store_id)
        context["product"] = {"id": str(product.id), "title": product.title}
    if order_id:
        order, _ = own_order(db, buyer, order_id)
        if order.store_id != store_id:
            raise forbidden("订单不属于咨询店铺")
        context["order_id"] = str(order.id)
    return context


def chat_projection(message, *, employee_name=None, citations=None, result=None):
    sender_type = "agent" if message.sender_type == "ai" else message.sender_type
    source = "ai" if sender_type == "agent" else "system" if sender_type == "system" else "human"
    content = guide.display_content(message)
    projection = {"id": str(message.id), "conversation_id": str(message.conversation_id),
                  "sender": {"type": sender_type, "display_name": employee_name},
                  "content": content, "visibility": message.visibility,
                  "source": source, "created_at": message.created_at.isoformat()}
    phase = guide.state(message)
    if phase:
        seq = len(content) + (2 if phase in guide.END_STATES else 1)
        projection.update(status="running" if phase in guide.RUNNING else phase,
                          seq=seq, last_event_id=f"{message.id}:{seq}")
        if phase == "failed":
            projection["failure_message"] = guide.ERROR_MESSAGES[guide.failure_code(message)]
    if message.sender_type == "system" and message.metadata_json.get("human_service_prompt"):
        projection["human_service_prompt"] = True
    if message.metadata_json.get("after_sales_ticket_id") and sender_type in ("agent", "system"):
        projection["after_sales_ticket_id"] = message.metadata_json["after_sales_ticket_id"]
    if sender_type == "agent" and phase == "succeeded" and message.metadata_json.get("guide_brief"):
        projection["guide_conditions"] = guide_memory.description(message.metadata_json["guide_brief"])
    if sender_type == "agent" and message.metadata_json.get("guide_confirmation"):
        projection["guide_confirmation"] = message.metadata_json["guide_confirmation"]
    if sender_type == "agent" and message.metadata_json.get("after_sales_confirmation"):
        projection["after_sales_confirmation"] = message.metadata_json["after_sales_confirmation"]
    if citations:
        projection["citations"] = citations
    if result:
        projection["result"] = result
    return projection


def chat_history(db, convo, before, limit, *, market=None, ticket=None):
    query = visible_messages(convo.id)
    total = db.scalar(sa.select(sa.func.count()).select_from(query.subquery()))
    if before:
        cursor = db.scalar(query.where(ConversationMessage.id == before))
        if cursor is None:
            raise missing("会话分页标记已失效")
        query = query.where(sa.tuple_(ConversationMessage.created_at, ConversationMessage.id) <
                            sa.tuple_(cursor.created_at, cursor.id))
    rows = db.scalars(query.order_by(ConversationMessage.created_at.desc(),
                                    ConversationMessage.id.desc()).limit(limit + 1)).all()
    page = rows[:limit]
    citations = knowledge.citations_for(db, [row.id for row in page if row.sender_type == "ai"])
    recommendations = guide.recommendation_result(db, page, market) if convo.conversation_type == "ai_shopping" else {}
    orders = buyer_guide_orders.order_results(db, convo.buyer_account_id, page) if convo.conversation_type == "ai_shopping" else {}
    items = [chat_projection(
        row, citations=citations.get(row.id),
        result={**recommendations.get(row.id, {}), **orders.get(row.id, {}),
                **({"needs_shipping_address": True} if row.metadata_json.get("guide_needs_address") else {})},
    ) for row in reversed(page)]
    return {"items": items, "page": 1, "page_size": limit, "total": total,
            "next_before": str(rows[limit - 1].id) if len(rows) > limit else None,
            "human_service": human_service_view(ticket),
            "guide_confirmation": (convo.context_json.get("purchase_draft") or {}).get("confirmation"),
            "after_sales_confirmation": (convo.context_json.get("after_sales_draft") or {}).get("confirmation")}


def record_chat(db, convo, *, actor_type, actor_id, content, client_id, context=None, request_key=None):
    metadata = dict(context or {})
    previous = None
    if request_key is not None:
        key_hash = digest(request_key)
        metadata["operator_request_key"] = key_hash
        previous = db.scalar(sa.select(ConversationMessage).where(
            ConversationMessage.conversation_id == convo.id,
            ConversationMessage.sender_id == actor_id,
            ConversationMessage.metadata_json["operator_request_key"].astext == key_hash,
        ).limit(1))
    if previous is None and client_id is not None:
        previous = db.scalar(sa.select(ConversationMessage).filter_by(
            conversation_id=convo.id, client_message_id=client_id,
        ))
    if previous is not None:
        visible_context = {key: value for key, value in previous.metadata_json.items()
                           if key not in {"operator_request_key", "after_sales_handled"}}
        if (previous.client_message_id, previous.sender_type, previous.sender_id, previous.content,
                visible_context) != (client_id, actor_type, actor_id, content, context or {}):
            raise conflict("消息编号已用于不同内容", "IDEMPOTENCY_CONFLICT")
        return previous
    if convo.status != "active":
        raise conflict("此会话已关闭")
    message = ConversationMessage(
        conversation_id=convo.id, client_message_id=client_id, sender_type=actor_type,
        sender_id=actor_id, message_type="text", content=content, visibility="buyer",
        metadata_json=metadata, source={"system": "system", "ai": "ai_draft"}.get(actor_type, "human"),
        created_at=clock(db),
    )
    db.add(message)
    convo.last_message_at = message.created_at
    db.flush()
    if actor_type == "buyer" and convo.conversation_type == "ai_shopping":
        guide_suggestions.stage(convo, message)
    return message


def send_buyer(db, buyer, convo, payload):
    check_attachments(payload.attachments)
    context = payload.context.model_dump(mode="json", exclude_none=True) if payload.context else {}
    if payload.context:
        if payload.context.product_id:
            find_product(db, payload.context.product_id, store_id=convo.store_id)
        for entry in payload.context.confirmed_bundle:
            find_product(db, entry.product_id, store_id=convo.store_id)
    ticket = sync_human_service(db, convo) if convo.store_id else None
    shared_order = None
    if context.get("shared_order_id"):
        shared_order = buyer_chat_after_sales.shared_order(db, buyer, convo, payload.context.shared_order_id)
        context["shared_order_id"] = str(shared_order.id)
    if context.get("guide_confirmation") and convo.conversation_type != "ai_shopping":
        raise forbidden("请在导购会话中核对下单信息")
    if context.get("after_sales_confirmation") and convo.conversation_type != "store_consultation":
        raise forbidden("请在订单所属店铺的咨询会话中确认售后")
    item = record_chat(db, convo, actor_type="buyer", actor_id=buyer.id, content=payload.content,
                       client_id=payload.client_message_id, context=context)
    response = {"user_message_id": str(item.id), "assistant_message_id": None,
                "stream_url": None, "generation_available": False}
    # A retry may bring a fresh HTTP key but the same client_message_id.
    # Never apply an old quantity, cancel or confirmation to a newer draft.
    if item.metadata_json.get("after_sales_handled"):
        return response
    if ticket and ticket.status == "waiting_buyer" and (
        ticket.last_reply_at is None or item.created_at > ticket.last_reply_at
    ):
        ticket.status = "processing"
        ticket.buyer_continued_at = ticket.idle_prompted_at = None
    phase = "guide" if convo.conversation_type == "ai_shopping" else "store"
    with trace.capture(item.id, phase):
        turn = buyer_message_graph.invoke({
            "conversation_type": convo.conversation_type, "generation_allowed": reply_available(convo, ticket),
        }, context=BuyerTurnContext(
            db, buyer, convo, item, ticket, payload.browse_country, shared_order, context.get("after_sales_confirmation"),
            context.get("guide_confirmation"),
        ))
        if not (turn.get("generation_allowed") or turn.get("after_sales_handled") or turn.get("deciding")
                or turn.get("preference_command")) and turn.get("purchase") is None:
            trace.mark("human" if ticket else "disabled")
    if turn.get("after_sales_handled"):
        item.metadata_json = {**item.metadata_json, "after_sales_handled": True}
    if reply_id := turn.get("assistant_message_id"):
        response.update(
            assistant_message_id=str(reply_id), generation_available=True,
            stream_url=f"/api/v1/conversations/{convo.id}/events?message_id={reply_id}",
        )
    return response


def handoff(db, buyer, convo, payload):
    if convo.status != "active":
        raise conflict("此会话已关闭")
    store = public_store(db, payload.store_id)
    if convo.store_id and convo.store_id != store.id:
        raise forbidden("请选择当前咨询店铺")
    if convo.store_id is None:
        return handoff_from_guide(db, buyer, convo, store, payload)
    product = payload.product_id
    existing = convo.context_json.get("product")
    if product and existing and str(product) != existing.get("id"):
        raise conflict("转接商品与当前咨询不一致")
    if product:
        find_product(db, product, store_id=store.id)
    return create_handoff_ticket(db, buyer, convo, payload.reason)


def handoff_from_guide(db, buyer, guide, store, payload):
    context = {"guide_id": str(guide.id), **conversation_context(db, buyer, store.id, payload.product_id, None)}
    target = db.scalar(sa.select(Conversation).filter_by(
        store_id=store.id, buyer_account_id=buyer.id, status="active",
        conversation_type="store_consultation",
    ).where(Conversation.context_json == context).limit(1).with_for_update())
    if target is None:
        target = Conversation(store_id=store.id, buyer_account_id=buyer.id,
                              conversation_type="store_consultation", context_json=context)
        db.add(target)
        db.flush()
    # Do not copy cross-store guide messages into the selected shop's queue.
    return create_handoff_ticket(db, buyer, target, payload.reason)


def create_handoff_ticket(db, buyer, convo, reason, *, source_message_id=None):
    old = sync_human_service(db, convo)
    if old:
        return {"ticket_id": str(old.id), "conversation_id": str(convo.id), "status": old.status, "reused": True}
    guide.cancel(db, convo)
    order_id = convo.context_json.get("order_id")
    now = clock(db)
    ticket = ServiceTicket(store_id=convo.store_id, buyer_account_id=convo.buyer_account_id, created_at=now,
                           conversation_id=convo.id, sales_order_id=UUID(order_id) if order_id else None,
                           ticket_type="order" if order_id else "pre_sales", status="waiting_assignment",
                           **ticket_deadlines(db, convo.store_id, now))
    db.add(ticket)
    if source_message_id:
        convo.context_json = {**convo.context_json, "handoff_brief": {
            "reason": reason, "source_message_id": source_message_id,
            "suggestion": "核对买家问题及关联订单或商品资料，再在本工单回复。",
        }}
    else:
        record_chat(db, convo, actor_type="buyer", actor_id=buyer.id, content=reason, client_id=None)
    db.flush()
    return {"ticket_id": str(ticket.id), "conversation_id": str(convo.id), "status": ticket.status}


def mark_read(db, convo, message_id):
    target = db.scalar(visible_messages(convo.id).where(ConversationMessage.id == message_id))
    if target is None:
        raise missing("会话中没有该消息")
    convo.buyer_read_at = max(convo.buyer_read_at or EPOCH, target.created_at)
    return {"unread_count": unread(db, convo)}
