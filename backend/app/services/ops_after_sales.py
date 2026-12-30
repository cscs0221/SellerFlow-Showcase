from decimal import Decimal, ROUND_DOWN
from typing import Literal
from uuid import uuid4

import sqlalchemy as sa
from pydantic import Field

from app.models.accounts import BuyerAccount
from app.models.after_sales import AfterSalesEvent, AfterSalesItem, RefundRecord, ReturnRecord, ServiceTicket
from app.models.commerce import SalesOrderItem
from app.models.conversations import Conversation
from app.schemas.buyer import RequestBody
from app.services import buyer_support as support
from app.services.auth_limits import clock
from app.services.buyer_common import conflict, digest, missing, money
from app.services.ops_policies import effective_policy


class ProgressUpdate(RequestBody):
    action: Literal["start", "request_info", "approve", "reject", "receive", "refund", "close"]
    note: str = Field(default="", max_length=500)


def intake(db, ticket):
    item = db.scalars(sa.select(AfterSalesItem).where(AfterSalesItem.ticket_id == ticket.id)
                      .limit(2)).all()
    if len(item) != 1 or item[0].requested_resolution not in support.REFUND_OR_RETURN:
        return None
    return item[0]


def actions(item, case):
    state = case["status"]
    if not item or state == "closed":
        return []
    if state == "resolved":
        return [] if case["reconciliation_required"] else ["close"]
    if state not in ("waiting_assignment", "processing", "waiting_buyer", "waiting_confirmation", "transferred"):
        return []
    if item.status == "pending":
        result = ["approve", "reject"]
        if state != "processing":
            result.insert(0, "start")
        if state != "waiting_buyer":
            result.append("request_info")
        return result
    if case["refund_status"] not in ("none", "failed"):
        return []
    if item.requested_resolution == "return_refund" and case["return_status"] == "none":
        return ["receive"] if item.status == "confirmed" else []
    if case["simulated"] and item.status in ("confirmed", "returned") and (
        item.requested_resolution == "refund" or case["return_status"] == "received"
    ):
        return ["refund"]
    return []


def detail(db, row):
    ticket, order, store = row
    data = support.case_details(db, ticket, order, store, detail=True)
    item = intake(db, ticket)
    data["allowed_actions"] = []
    data["progress_actions"] = actions(item, data)
    buyer = db.get(BuyerAccount, ticket.buyer_account_id)
    data["buyer"] = {"id": str(buyer.id), "display_name": buyer.display_name or buyer.username} if buyer else None
    submitted = next((event for event in data["events"] if event["event_type"] == "submitted"), None)
    data["buyer_visible_summary"] = submitted["summary"] if submitted else None
    for entry in data["items"]:
        if entry["title"]:
            entry["product"] = {"title": entry["title"]}
    return data


def notify_buyer(db, ticket, summary):
    query = sa.select(Conversation).where(
        Conversation.id == ticket.conversation_id, Conversation.store_id == ticket.store_id,
        Conversation.buyer_account_id == ticket.buyer_account_id, Conversation.status == "active",
        Conversation.conversation_type == "store_consultation",
    ).with_for_update()
    convo = db.scalar(query) if ticket.conversation_id else None
    if convo is None:
        convo = Conversation(store_id=ticket.store_id, buyer_account_id=ticket.buyer_account_id,
                             conversation_type="store_consultation", context_json={
                                 "order_id": str(ticket.sales_order_id), "after_sales_id": str(ticket.id),
                             })
        db.add(convo)
        db.flush()
        ticket.conversation_id = convo.id
    support.record_chat(db, convo, actor_type="system", actor_id=None, client_id=None,
                        content=f"售后进度更新 · {support.ticket_number(ticket)}\n{summary}",
                        context={"after_sales_ticket_id": str(ticket.id)})


def simulate_refund(db, ticket, item, order, store, key):
    if not order.simulated:
        raise conflict("当前仅支持演示订单的模拟退款")
    line = db.get_one(SalesOrderItem, item.sales_order_item_id, with_for_update=True)
    allocated = db.scalar(sa.select(sa.func.coalesce(sa.func.sum(RefundRecord.amount), 0))
        .join(AfterSalesItem, AfterSalesItem.id == RefundRecord.after_sales_item_id)
        .where(AfterSalesItem.sales_order_item_id == line.id,
               RefundRecord.status.in_(("pending", "executing", "succeeded", "unknown"))))
    amount = min(line.line_total - allocated, line.line_total * item.quantity / line.quantity)
    amount = amount.quantize(Decimal("0.0001"), rounding=ROUND_DOWN)
    policy = effective_policy(db, store.id, "after_sales")
    limit = policy.config.get("refund_limit") if policy else None
    if limit is not None and (store.currency != line.currency or amount > Decimal(str(limit))):
        raise conflict("退款金额超过当前政策上限或币种不一致，请核对政策")
    if amount <= 0:
        raise conflict("此商品已无可退款余额")
    db.add(RefundRecord(ticket_id=ticket.id, after_sales_item_id=item.id, amount=amount,
                        currency=line.currency, internal_decision=item.requested_resolution,
                        status="succeeded", external_ref=f"DEMO-{uuid4()}", idempotency_key=key))
    item.status = "refunded"
    item.processed_qty = item.quantity
    ticket.status = "resolved"
    return f"模拟退款处理完成，金额 {line.currency} {money(amount, line.currency)['amount']}。"


def update(db, store_id, actor_id, ticket_id, key, payload):
    row = db.execute(support.case_query(store_id=store_id).where(ServiceTicket.id == ticket_id)
                     .with_for_update(of=ServiceTicket)).first()
    if row is None:
        raise missing("本店售后工单不存在")
    ticket, order, store = row
    note = payload.note.strip()
    signature = digest(f"{payload.action}\n{note}")
    request_key = digest(f"after-sales:{ticket.id}:{key}")
    previous = db.scalar(sa.select(AfterSalesEvent).where(
        AfterSalesEvent.ticket_id == ticket.id,
        AfterSalesEvent.payload["request_key"].astext == request_key,
    ))
    if previous is not None:
        if previous.payload.get("signature") != signature:
            raise conflict("请求编号已用于其他操作", "IDEMPOTENCY_CONFLICT")
        return detail(db, row)
    item = intake(db, ticket)
    if payload.action not in actions(item, support.case_details(db, ticket, order, store)):
        raise conflict("工单状态已变化，请刷新后核对可用操作")
    if payload.action in ("reject", "request_info") and not note:
        raise conflict("请填写给买家的说明")

    now = clock(db)
    if payload.action == "start":
        ticket.status, summary = "processing", "店铺已开始处理你的售后申请。"
    elif payload.action == "request_info":
        ticket.status, summary = "waiting_buyer", "店铺需要补充信息，请打开售后详情提交。"
    elif payload.action == "approve":
        item.status, ticket.status = "confirmed", "processing"
        summary = "店铺同意退货退款，等待退货收件。" if item.requested_resolution == "return_refund" else "店铺同意仅退款，等待退款执行。"
    elif payload.action == "reject":
        item.status, ticket.status = "rejected", "resolved"
        summary = "店铺未通过这次售后申请。"
    elif payload.action == "receive":
        db.add(ReturnRecord(ticket_id=ticket.id, after_sales_item_id=item.id, quantity=item.quantity,
                            status="received", received_at=now, idempotency_key=request_key))
        item.status = "returned"
        summary = "店铺已登记收到退货，等待退款执行。"
    elif payload.action == "refund":
        summary = simulate_refund(db, ticket, item, order, store, request_key)
    else:
        ticket.status, summary = "closed", "该售后工单已关闭。"

    ticket.assignee_employee_id = ticket.assignee_employee_id or actor_id
    ticket.first_response_at = ticket.first_response_at or now
    ticket.last_reply_at = ticket.updated_at = now
    if ticket.status == "resolved":
        ticket.resolved_at = now
    if note:
        summary += f"\n店铺说明：{note}"
    event_type = {"start": "processing", "request_info": "info_requested", "approve": "confirmed",
                  "reject": "rejected", "receive": "return_received", "refund": "refund_completed",
                  "close": "closed"}[payload.action]
    db.add(AfterSalesEvent(ticket_id=ticket.id, event_type=event_type,
                           visibility="buyer", actor_type="employee", actor_id=actor_id,
                           payload={"request_key": request_key, "signature": signature,
                                    "buyer_visible_summary": summary, "status": ticket.status}))
    notify_buyer(db, ticket, summary)
    db.flush()
    return detail(db, row)
