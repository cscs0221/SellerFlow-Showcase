"""Recover dispatch gaps without replaying buyer commands or employee credentials."""

import asyncio
import logging
from datetime import timedelta

import sqlalchemy as sa

from app.core.database import get_session_factory
from app.models.conversations import Conversation, ConversationMessage as Message
from app.services import buyer_guide as guide, buyer_store_assistant
from app.services.auth_limits import clock

logger = logging.getLogger(__name__)
INTERVAL = 5
MAX_WORKERS = 3
# Match the partial index even when psycopg prepares the statement.
PENDING = sa.text("metadata ->> 'guide_state' IN ('queued', 'running')")


def sweep(slots):
    """Short transaction only. generate() rechecks ownership under the message lock."""
    with get_session_factory().begin() as db:
        now = clock(db)
        base = sa.select(Message).where(PENDING, Message.sender_type == "ai").order_by(
            Message.created_at, Message.id,
        )
        expired = db.scalars(base.where(
            Message.created_at <= now - timedelta(seconds=guide.MAX_SECONDS),
        ).limit(100).with_for_update(skip_locked=True)).all()
        for reply in expired:
            if guide.state(reply, now=now) == "failed":
                guide.record_timeout(reply)

        kinds = []
        if guide.enabled():
            kinds.append("ai_shopping")
        if buyer_store_assistant.enabled():
            kinds.append("store_consultation")
        if not slots or not kinds:
            return []
        # Internal procurement requires an authenticated employee. Never store or replay a token.
        queued = base.with_only_columns(Message.id).join(
            Conversation, Conversation.id == Message.conversation_id,
        ).where(
            Message.created_at <= now - timedelta(seconds=INTERVAL),
            Message.created_at > now - timedelta(seconds=guide.MAX_SECONDS),
            Message.visibility == "buyer", Message.source == "ai_draft",
            Message.metadata_json["guide_state"].as_string() == "queued",
            Conversation.status == "active", Conversation.buyer_account_id.is_not(None),
            Conversation.conversation_type.in_(kinds),
        ).limit(slots)
        return list(db.scalars(queued))


async def recover(reply_id):
    try:
        await asyncio.to_thread(guide.generate, reply_id, recovered=True)
    except Exception as exc:
        logger.error("Reply recovery failed (%s)", type(exc).__name__)


async def monitor():
    tasks = set()
    try:
        while True:
            try:
                ids = await asyncio.to_thread(sweep, MAX_WORKERS - len(tasks))
                for reply_id in ids:
                    task = asyncio.create_task(recover(reply_id))
                    tasks.add(task)
                    task.add_done_callback(tasks.discard)
            except Exception as exc:
                logger.error("Reply sweep failed (%s)", type(exc).__name__)
            await asyncio.sleep(INTERVAL)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
