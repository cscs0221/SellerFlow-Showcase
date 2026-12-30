from datetime import datetime, timezone
from uuid import UUID

import sqlalchemy as sa

from fastapi import APIRouter
from app.api.auth import Database, Token
from app.api.governance import IdempotencyKey, Keyword, PageNumber, PageSize
from app.models.accounts import BuyerAccount, EmployeeAccount, Store
from app.models.after_sales import ServiceTicket
from app.models.commerce import SalesOrder
from app.models.conversations import Conversation, ConversationMessage
from app.schemas.auth import Envelope
from app.schemas.buyer import MessageSend
from app.services.auth import require_employee_store
from app.services import buyer_support as support
from app.services import ops_after_sales
from app.services.buyer_catalog import store_ref
from app.services.buyer_common import conflict, missing, paginate
from app.services.ops_policies import ticket_sla_view
from app.services.service_reply import ReplyCopy, polish_reply
from app.services.buyer_store_assistant import ORDER_STATES, ORDER_QUERY

router = APIRouter(prefix="/ops", tags=["买家咨询接入与售后队列"])


def queue_query(store_id):
    return sa.select(ServiceTicket).where(ServiceTicket.store_id == store_id,
                                        ServiceTicket.ticket_type != "after_sales")


def ticket_view(db, ticket):
    buyer = db.get(BuyerAccount, ticket.buyer_account_id)
    agent = db.get(EmployeeAccount, ticket.assignee_employee_id) if ticket.assignee_employee_id else None
    store = db.get_one(Store, ticket.store_id)
    return {"id": str(ticket.id), "ticket_no": support.ticket_number(ticket),
            "store": store_ref(store), "ticket_type": ticket.ticket_type,
            "status": ticket.status, "priority": ticket.priority,
            "buyer": {"id": str(buyer.id), "display_name": buyer.display_name or buyer.username} if buyer else None,
            "assignee": {"id": str(agent.id), "display_name": agent.display_name} if agent else None,
            **ticket_sla_view(ticket, datetime.now(timezone.utc)),
            "updated_at": ticket.updated_at.isoformat()}


def get_ticket(db, store_id, ticket_id, *, lock=False, include_after_sales=False):
    query = sa.select(ServiceTicket).where(ServiceTicket.store_id == store_id) if include_after_sales else queue_query(store_id)
    query = query.where(ServiceTicket.id == ticket_id)
    if lock:
        query = query.with_for_update()
    ticket = db.scalar(query)
    if ticket is None:
        raise missing("本店人工咨询不存在")
    return ticket


@router.get("/service/tickets")
def list_tickets(db: Database, token: Token, page: PageNumber = 1, page_size: PageSize = 20,
                 status: Keyword = None, priority: Keyword = None, assignee: UUID | None = None):
    _, store_id = require_employee_store(db, token, role="operations")
    query = queue_query(store_id)
    for column, value in ((ServiceTicket.status, status), (ServiceTicket.priority, priority),
                          (ServiceTicket.assignee_employee_id, assignee)):
        if value:
            query = query.where(column == value)
    rows = paginate(db, query.order_by(ServiceTicket.updated_at.desc(), ServiceTicket.id.desc()),
                    page, page_size, lambda ticket: ticket_view(db, ticket))
    return Envelope(message="查询成功", data=rows)


@router.get("/service/tickets/{ticket_id}")
def service_ticket(db: Database, token: Token, ticket_id: UUID):
    _, store_id = require_employee_store(db, token, role="operations")
    ticket = get_ticket(db, store_id, ticket_id, include_after_sales=True)
    result = ticket_view(db, ticket)
    if ticket.conversation_id:
        conversation = db.get_one(Conversation, ticket.conversation_id)
        result["after_sales_id"] = conversation.context_json.get("after_sales_id")
        result["handoff_brief"] = conversation.context_json.get("handoff_brief")
        messages = db.execute(sa.select(ConversationMessage, EmployeeAccount.display_name).outerjoin(
            EmployeeAccount, sa.and_(ConversationMessage.sender_type == "employee",
                                     ConversationMessage.sender_id == EmployeeAccount.id),
        ).where(ConversationMessage.conversation_id == ticket.conversation_id)
          .where(sa.or_(ConversationMessage.metadata_json["guide_state"].astext.is_(None),
                        ConversationMessage.metadata_json["guide_state"].astext == "succeeded"))
          .order_by(ConversationMessage.created_at.desc(), ConversationMessage.id.desc()).limit(100)).all()
        result["messages"] = [support.chat_projection(row, employee_name=name) for row, name in reversed(messages)]
    if ticket.sales_order_id:
        order = db.get_one(SalesOrder, ticket.sales_order_id)
        result["order"] = {"id": str(order.id), "order_no": order.order_no}
    result["allowed_actions"] = ["reply"] if (ticket.ticket_type != "after_sales" and
                                           ticket.status not in support.FINISHED_TICKETS and ticket.conversation_id) else []
    return Envelope(message="查询成功", data=result)


@router.post("/service/tickets/{ticket_id}/reply-drafts")
def service_draft(db: Database, token: Token, ticket_id: UUID):
    _, store_id = require_employee_store(db, token, role="operations")
    ticket = get_ticket(db, store_id, ticket_id)
    if not ticket.conversation_id or ticket.status in support.FINISHED_TICKETS:
        raise conflict("工单无可回复的会话")
    question = db.scalar(sa.select(ConversationMessage.content).where(
        ConversationMessage.conversation_id == ticket.conversation_id,
        ConversationMessage.sender_type == "buyer", ConversationMessage.visibility == "buyer",
    ).order_by(ConversationMessage.created_at.desc(), ConversationMessage.id.desc()).limit(1))
    if not question:
        raise conflict("工单暂时没有买家消息")
    order = db.scalar(sa.select(SalesOrder).filter_by(
        id=ticket.sales_order_id, store_id=store_id, buyer_account_id=ticket.buyer_account_id,
    )) if ticket.sales_order_id else None
    draft = "您好，已收到您的问题。我们会核对商品资料和您提供的情况，再回复处理建议。"
    if order and ORDER_QUERY.search(question):
        label = ORDER_STATES.get(order.status, "待核对")
        draft = f"您好，订单 {order.order_no} 当前状态为「{label}」。我们会进一步核对履约记录，并回复核对结果。"
    elif order:
        draft = "您好，已收到您的反馈。我们会核对关联订单和适用的售后政策，再回复可选的处理方式。"
    return Envelope(message="草稿已生成", data={
        "description": draft, "customer_request": question[:500],
    })


@router.post("/service/tickets/{ticket_id}/reply-polish")
def polish_service_reply(db: Database, token: Token, ticket_id: UUID, payload: ReplyCopy):
    _, store_id = require_employee_store(db, token, role="operations")
    ticket = get_ticket(db, store_id, ticket_id)
    if not ticket.conversation_id or ticket.status in support.FINISHED_TICKETS:
        raise conflict("工单无可回复的会话")
    db.rollback()
    return Envelope(message="润色完成", data=polish_reply(payload.content))


@router.post("/service/tickets/{ticket_id}/messages")
def reply(db: Database, token: Token, ticket_id: UUID, key: IdempotencyKey, payload: MessageSend):
    actor, store_id = require_employee_store(db, token, role="operations")
    support.check_attachments(payload.attachments)
    conversation_ref = db.execute(queue_query(store_id).with_only_columns(ServiceTicket.conversation_id)
                                  .where(ServiceTicket.id == ticket_id)).one_or_none()
    if conversation_ref is None:
        raise missing("本店人工咨询不存在")
    if conversation_ref.conversation_id is None:
        raise conflict("工单无可回复的会话")
    # Both senders serialize on the conversation before updating its ticket.
    conversation = db.get_one(Conversation, conversation_ref.conversation_id, with_for_update=True)
    support.sync_human_service(db, conversation)
    ticket = get_ticket(db, store_id, ticket_id, lock=True)
    if ticket.status in support.FINISHED_TICKETS:
        raise conflict("工单无可回复的会话")
    message = support.record_chat(db, conversation, actor_type="employee", actor_id=actor.id,
                                  content=payload.content, client_id=payload.client_message_id, request_key=key)
    if ticket.last_reply_at is None or message.created_at > ticket.last_reply_at:
        ticket.last_reply_at = message.created_at
        ticket.buyer_continued_at = ticket.idle_prompted_at = None
        ticket.first_response_at = ticket.first_response_at or message.created_at
        ticket.assignee_employee_id = ticket.assignee_employee_id or actor.id
        ticket.status = "waiting_buyer"
    result = support.chat_projection(message, employee_name=actor.display_name)
    db.commit()
    return Envelope(message="回复已发送", data=result)


@router.get("/after-sales")
def after_sales(db: Database, token: Token, page: PageNumber = 1, page_size: PageSize = 20,
                status: Keyword = None):
    _, store_id = require_employee_store(db, token, role="operations")
    query = support.case_query(store_id=store_id)
    if status:
        query = query.where(ServiceTicket.status == status)
    rows = paginate(db, query.order_by(ServiceTicket.updated_at.desc(), ServiceTicket.id.desc()),
                    page, page_size, lambda *row: support.case_details(db, *row))
    return Envelope(message="查询成功", data=rows)


@router.get("/after-sales/{ticket_id}")
def after_sales_detail(db: Database, token: Token, ticket_id: UUID):
    _, store_id = require_employee_store(db, token, role="operations")
    row = db.execute(support.case_query(store_id=store_id).where(ServiceTicket.id == ticket_id)).first()
    if row is None:
        raise missing("本店售后工单不存在")
    return Envelope(message="查询成功", data=ops_after_sales.detail(db, row))


@router.post("/after-sales/{ticket_id}/progress")
def update_after_sales(db: Database, token: Token, key: IdempotencyKey, ticket_id: UUID,
                       payload: ops_after_sales.ProgressUpdate):
    actor, store_id = require_employee_store(db, token, role="operations")
    data = ops_after_sales.update(db, store_id, actor.id, ticket_id, key, payload)
    db.commit()
    return Envelope(message="售后进度已更新", data=data)
