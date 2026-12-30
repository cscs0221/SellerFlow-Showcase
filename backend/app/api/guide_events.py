from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Header
from fastapi.responses import StreamingResponse

from app.api.auth import Database, Token
from app.api.governance import IdempotencyKey
from app.schemas.buyer import GuideCancel
from app.schemas.auth import Envelope
from app.services import buyer_guide as guide, buyer_support as support
from app.services.auth import authenticated_buyer, buyer_context
from app.services.buyer_common import conflict, missing, write_once

router = APIRouter(prefix="/conversations", tags=["买家导购回复"])
Cursor = Annotated[str | None, Header(alias="Last-Event-ID", max_length=50)]


def stream_cursor(cursor):
    if cursor is None:
        return None, 0
    try:
        message, seq = cursor.rsplit(":", 1)
        if not seq.isascii() or not seq.isdecimal():
            raise ValueError
        return UUID(message), int(seq)
    except ValueError:
        raise conflict("回复游标已失效") from None


@router.get("/{conversation_id}/events")
def events(db: Database, token: Token, conversation_id: UUID,
           message_id: UUID | None = None, cursor: Cursor = None):
    buyer = authenticated_buyer(db, token)
    convo = support.own_conversation(db, buyer, conversation_id)
    cursor_message_id, seq = stream_cursor(cursor)
    if message_id and cursor_message_id and message_id != cursor_message_id:
        raise conflict("回复游标已失效")
    reply = guide.find_reply(db, convo, message_id or cursor_message_id)
    if reply is None:
        raise missing("该会话没有对应的导购回复")
    phase = guide.state(reply)
    last = len(guide.display_content(reply)) + (2 if phase in guide.END_STATES else 1)
    if seq > last:
        raise conflict("回复游标已失效")
    reply_id = reply.id
    db.rollback()
    return StreamingResponse(guide.frames(conversation_id, reply_id, seq), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@router.post("/{conversation_id}/cancel-generation")
def cancel(db: Database, token: Token, key: IdempotencyKey, conversation_id: UUID, payload: GuideCancel):
    buyer, _ = buyer_context(db, token, lock=True)
    convo = support.own_conversation(db, buyer, conversation_id)
    result = write_once(db, buyer.id, key, f"chat:cancel:{conversation_id}", payload.model_dump(mode="json"),
                        lambda: guide.cancel(db, convo, payload.message_id))
    return Envelope(message="处理完成", data=result)
