"""Employee-only procurement conversations and message submission."""

from typing import Annotated, Literal
from uuid import UUID

import sqlalchemy as sa
from fastapi import APIRouter, BackgroundTasks, Query
from pydantic import Field

from app.api.auth import Database, Token
from app.core.api_errors import ApiError
from app.models.conversations import Conversation
from app.schemas.auth import Envelope
from app.schemas.buyer import RequestBody, Text
from app.services import ops_procurement_assistant as assistant
from app.services.auth import require_employee_store

router = APIRouter(prefix="/ops/procurement-assistant", tags=["AI 采购助手"])
ContextKind = Literal["product", "alert", "plan", "order"]


class CreateThread(RequestBody):
    thread_id: UUID
    kind: ContextKind | None = None
    target_id: UUID | None = None


class SendQuestion(RequestBody):
    content: Text
    client_message_id: Annotated[str, Field(min_length=1, max_length=128, pattern=r"^[!-~]+$")]


def context_for(db, store_id, kind, target_id):
    if (kind is None) != (target_id is None):
        raise ApiError(422, "VALIDATION_ERROR", "请选择完整的采购业务上下文")
    return assistant.scope_context(db, store_id, kind, target_id)


@router.get("/conversations")
def list_threads(db: Database, token: Token, kind: ContextKind | None = None, target_id: UUID | None = None):
    actor, store_id = require_employee_store(db, token, role="operations")
    context = context_for(db, store_id, kind, target_id)
    query = assistant.same_context(assistant.owned_conversations(actor.id, store_id), context)
    rows = db.scalars(query.order_by(
        sa.func.coalesce(Conversation.last_message_at, Conversation.created_at).desc(), Conversation.id.desc(),
    ).limit(30))
    return Envelope(message="查询成功", data={
        "items": [assistant.project_conversation(row) for row in rows], "context": context or None,
    })


@router.post("/conversations", status_code=201)
def create_thread(db: Database, token: Token, payload: CreateThread):
    actor, store_id = require_employee_store(db, token, role="operations")
    context = context_for(db, store_id, payload.kind, payload.target_id)
    result = assistant.create(db, actor.id, store_id, payload.thread_id, context)
    db.commit()
    return Envelope(message="会话就绪", data=result)


@router.get("/conversations/{thread_id}/messages")
def messages(db: Database, token: Token, thread_id: UUID,
             limit: Annotated[int, Query(ge=1, le=100)] = 40, before: UUID | None = None):
    actor, store_id = require_employee_store(db, token, role="operations")
    convo = assistant.get_conversation(db, actor.id, store_id, thread_id)
    return Envelope(message="查询成功", data=assistant.message_list(db, convo, limit, before))


@router.post("/conversations/{thread_id}/messages", status_code=202)
def send(db: Database, token: Token, thread_id: UUID, payload: SendQuestion, background: BackgroundTasks):
    actor, store_id = require_employee_store(db, token, role="operations")
    convo = assistant.get_conversation(db, actor.id, store_id, thread_id, lock=True)
    reply_id = assistant.queue(db, convo, actor.id, payload.content, payload.client_message_id)
    db.commit()
    background.add_task(assistant.generate, reply_id, token)
    return Envelope(message="问题已提交", data={"assistant_message_id": str(reply_id)})
