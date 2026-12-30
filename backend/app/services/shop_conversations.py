"""Manage each administrator's private shop advice history."""

import re

import sqlalchemy as sa
from fastapi.encoders import jsonable_encoder
from sqlalchemy.dialects.postgresql import insert

from app.models.conversations import Conversation, ConversationMessage
from app.services.auth_limits import clock
from app.services.governance import conflict, missing
from app.services.shop_assistant import AdviceContext, DISCOUNT_HISTORY, DISCOUNT_TERMS, PERIOD, SALES_PLAN, answer_question

KIND = "ops_management"
Message = ConversationMessage


def owned(scope):
    return sa.select(Conversation).where(
        Conversation.conversation_type == KIND,
        Conversation.employee_account_id == scope.account.id,
        Conversation.store_id == scope.store.id,
    )


def get_thread(db, scope, thread_id, *, lock=False, include_archived=False):
    stmt = owned(scope).where(Conversation.id == thread_id)
    if not include_archived:
        stmt = stmt.where(Conversation.status != "archived")
    thread = db.scalar(stmt.with_for_update() if lock else stmt)
    if thread is None:
        raise missing("管理助手对话不存在")
    return thread


def title_from_question(question):
    text = " ".join(question.split())
    period = re.search(PERIOD, text)
    prefix = ""
    if period:
        prefix = period[0]
        if prefix.endswith("天") and prefix not in ("今天", "昨天"):
            prefix = "近" + prefix.replace(" ", "")
    if re.search(DISCOUNT_TERMS, text) and re.search(DISCOUNT_HISTORY, text):
        return prefix + "优惠券使用情况"
    if re.search(SALES_PLAN, text) and re.search(r"销量|销售|营业|经营|生意|营收", text):
        return "店铺经营改进建议"
    if re.search(r"店铺.{0,6}(处理|跟进)|检查.{0,5}店铺|全店.{0,4}待办", text):
        return "店铺待办检查"
    if re.search(r"登录失败|锁定|输错密码", text):
        return prefix + "登录失败排查"
    if re.search(r"安全|陌生.{0,4}登录|越权", text):
        return prefix + "店铺安全检查"

    cleaned = re.sub(r"^(?:请问|麻烦|请帮我|帮我|我想(?:了解|看看|查查)|想(?:知道|看看)|看看|看一下)[，、：:\s]*", "", text)
    cleaned = re.sub(r"^(?:看(?:看|一下)|查(?:查|一下)|核对一下|分析一下)[，、：:\s]*", "", cleaned)
    cleaned = re.sub(r"[？?。！!，、\s]+$", "", cleaned)
    title = cleaned or text or "新对话"
    if len(title) > 22:
        clause = re.split(r"[，、。；,]", title, maxsplit=1)[0].strip()
        if 5 <= len(clause) <= 22:
            return clause
        return title[:21].rstrip() + "…"
    return title


def thread_summary(thread):
    title = thread.context_json["title"]
    if not thread.context_json.get("title_from_question"):
        title = title_from_question(title)
    return {"id": thread.id, "title": title, "last_message_at": thread.last_message_at}


def threads(db, scope, before, limit=30):
    stmt = owned(scope).where(Conversation.status != "archived")
    if before:
        cursor = get_thread(db, scope, before, include_archived=True)
        stmt = stmt.where(sa.tuple_(Conversation.last_message_at, Conversation.id) <
                          (cursor.last_message_at, cursor.id))
    rows = db.scalars(stmt.order_by(Conversation.last_message_at.desc(), Conversation.id.desc()).limit(limit + 1)).all()
    return {"items": [thread_summary(thread) for thread in rows[:limit]],
            "next_before": rows[limit - 1].id if len(rows) > limit else None}


def turns(db, scope, thread_id, before, limit=30):
    thread = get_thread(db, scope, thread_id)
    stmt = sa.select(Message).where(
        Message.conversation_id == thread.id, Message.sender_type == "employee", Message.visibility == "internal",
    )
    if before:
        cursor = db.scalar(stmt.where(Message.id == before))
        if cursor is None:
            raise missing("对话记录分页标记无效")
        stmt = stmt.where(sa.tuple_(Message.created_at, Message.id) < (cursor.created_at, cursor.id))
    rows = db.scalars(stmt.order_by(Message.created_at.desc(), Message.id.desc()).limit(limit + 1)).all()
    return {"thread": thread_summary(thread), "items": [
        {"id": row.id, "question": row.content, "answer": row.metadata_json["answer"]}
        for row in reversed(rows[:limit])
    ], "next_before": rows[limit - 1].id if len(rows) > limit else None}


def delete_thread(db, scope, thread_id):
    thread = get_thread(db, scope, thread_id, lock=True, include_archived=True)
    thread.status = "archived"
    return {"id": thread.id, "deleted": True}


def save_turn(db, scope, payload):
    now = clock(db)
    title = title_from_question(payload.question)
    db.execute(insert(Conversation).values(
        id=payload.thread_id, conversation_type=KIND, status="active",
        employee_account_id=scope.account.id, store_id=scope.store.id,
        context_json={"title": title, "title_from_question": True}, last_message_at=now,
    ).on_conflict_do_nothing(index_elements=[Conversation.id]))
    thread = get_thread(db, scope, payload.thread_id, lock=True)
    client_id = str(payload.client_message_id)
    existing = db.scalar(sa.select(Message).filter_by(conversation_id=thread.id, client_message_id=client_id))
    if existing is not None:
        if existing.content != payload.question:
            raise conflict("消息编号已用于其他问题")
        return {**existing.metadata_json["answer"], "thread": thread_summary(thread), "turn_id": existing.id}

    saved_context = thread.context_json.get("context")
    context = AdviceContext.model_validate(saved_context) if saved_context else None
    answer = jsonable_encoder(answer_question(db, scope.store, payload.model_copy(update={"context": context})))
    message = Message(
        conversation_id=thread.id, client_message_id=client_id, sender_id=scope.account.id, sender_type="employee",
        message_type="text", visibility="internal", source="human", content=payload.question,
        metadata_json={"answer": answer}, created_at=clock(db),
    )
    db.add(message)
    thread.last_message_at = message.created_at
    if answer["context"]:
        thread.context_json = {**thread.context_json, "context": answer["context"]}
    db.flush()
    return {**answer, "thread": thread_summary(thread), "turn_id": message.id}
