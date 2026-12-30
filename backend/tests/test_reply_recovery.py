"""Isolated recovery tests. PostgreSQL lock syntax is checked separately from SQLite state changes."""
import asyncio
import json
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import sessionmaker

from app.models.conversations import ConversationMessage as Message
from app.services import buyer_guide as guide, buyer_support, reply_recovery as recovery


@pytest.fixture
def factory(monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "offline-test-only")
    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "1")
    monkeypatch.setenv("SELLERFLOW_STORE_AI_ENABLED", "1")
    engine = sa.create_engine("sqlite://", poolclass=sa.pool.StaticPool, connect_args={"check_same_thread": False})
    with engine.begin() as db:
        db.exec_driver_sql("CREATE TABLE conversations(id PRIMARY KEY, buyer_account_id, conversation_type, status)")
        db.exec_driver_sql("""CREATE TABLE conversation_messages(
            id PRIMARY KEY, created_at, conversation_id, client_message_id, sender_type, sender_id,
            message_type, content, visibility, source, metadata)""")
    sessions = sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(recovery, "get_session_factory", lambda: sessions)
    monkeypatch.setattr(guide, "get_session_factory", lambda: sessions)
    monkeypatch.setattr(recovery, "clock", lambda db: datetime.now(timezone.utc))
    yield sessions
    engine.dispose()


def seed(factory, phase="queued", *, age=8, kind="ai_shopping", active=True, content=""):
    now = datetime.now(timezone.utc)
    convo = uuid4()
    internal = kind == "ops_procurement"
    with factory.begin() as db:
        db.execute(sa.text("INSERT INTO conversations VALUES (:id, :owner, :kind, :status)"),
                   {"id": convo.hex, "owner": None if internal else uuid4().hex, "kind": kind,
                    "status": "active" if active else "archived"})
        message = Message(
            id=uuid4(), created_at=now - timedelta(seconds=age), conversation_id=convo,
            sender_type="ai", message_type="text", content=content, source="ai_draft",
            visibility="internal" if internal else "buyer",
            metadata_json={"guide_state": phase, "public_stock_only": True, "reply_to": str(uuid4()),
                           "deadline": (now + timedelta(seconds=guide.MAX_SECONDS - age)).isoformat()},
        )
        db.add(message)
        return message.id


def read(factory, reply_id):
    with factory() as db:
        return db.get_one(Message, reply_id)


def test_queued_recovered_once_without_replaying_other_commands(factory, monkeypatch):
    queued = seed(factory)
    support = seed(factory, kind="store_consultation")
    seed(factory, age=1)
    seed(factory, kind="ops_procurement")
    seed(factory, active=False)
    for phase in ("running", "failed", "succeeded", "cancelled"):
        seed(factory, phase)
    assert len(recovery.sweep(1)) == 1
    assert set(recovery.sweep(3)) == {queued, support}
    calls = []
    monkeypatch.setattr(guide, "_generate", calls.append)
    guide.generate(queued, recovered=True)
    guide.generate(queued)
    assert calls == [queued]
    assert recovery.sweep(3) == [support]


def test_sweep_preserves_text_and_terminal_states_and_needs_no_free_worker(factory):
    ids = [seed(factory, phase, age=90, content="已核对") for phase in ("queued", "running")]
    ids.append(seed(factory, "running", age=90, kind="ops_procurement"))
    done = [seed(factory, phase, age=90) for phase in ("succeeded", "cancelled", "failed")]
    pending = read(factory, ids[1])
    assert buyer_support.chat_projection(pending)["failure_message"] == guide.ERROR_MESSAGES["REPLY_TIMEOUT"]
    assert recovery.sweep(0) == []
    for reply_id in ids:
        reply = read(factory, reply_id)
        assert reply.metadata_json["guide_state"] == "failed"
        assert reply.metadata_json["error_code"] == "REPLY_TIMEOUT"
    assert read(factory, ids[1]).content == "已核对"
    assert [guide.state(read(factory, rid)) for rid in done] == ["succeeded", "cancelled", "failed"]


def test_crash_cannot_expose_error_or_erase_published_text(factory, monkeypatch, caplog):
    rid = seed(factory)

    def broken(reply_id):
        assert guide.store_progress(reply_id, "保留这一行", "running")
        raise RuntimeError("private-provider-payload")

    monkeypatch.setattr(guide, "_generate", broken)
    guide.generate(rid)
    reply = read(factory, rid)
    assert reply.content == "保留这一行" and guide.state(reply) == "failed"
    assert guide.failure_code(reply) == "REPLY_INTERRUPTED"
    assert "private-provider-payload" not in caplog.text + str(reply.metadata_json)
    assert recovery.sweep(3) == []


def test_cancellation_wins_over_delayed_dispatch_progress_and_crash(factory, monkeypatch):
    rid = seed(factory)

    def cancel_and_raise(reply_id):
        with factory.begin() as db:
            reply = db.get_one(Message, reply_id)
            reply.metadata_json = {**reply.metadata_json, "guide_state": "cancelled"}
        assert not guide.store_progress(reply_id, "迟到的回复", "running")
        raise RuntimeError()

    monkeypatch.setattr(guide, "_generate", cancel_and_raise)
    guide.generate(rid)
    guide.generate(rid, recovered=True)
    assert guide.state(read(factory, rid)) == "cancelled"
    assert not read(factory, rid).content


def test_real_snapshot_resume_uses_codepoints_and_one_terminal_event(factory):
    rid = seed(factory, "running", age=90, content="这款🧊可以冷藏")
    convo = read(factory, rid).conversation_id

    async def collect(seq):
        return [frame async for frame in guide.frames(convo, rid, seq)]

    frames = asyncio.run(collect(4))
    assert len(frames) == 2
    delta, done = [json.loads(frame.split("data: ")[1]) for frame in frames]
    assert delta["delta"] == "可以冷藏"
    assert done["status"] == "failed" and done["error"]["code"] == "REPLY_TIMEOUT"
    assert asyncio.run(collect(done["seq"])) == []


def test_postgres_locks_and_recovery_scope(factory, monkeypatch):
    statements = []
    original = factory.class_.scalars

    def capture(self, statement, *args, **kwargs):
        statements.append(str(statement.compile(dialect=postgresql.dialect())))
        return original(self, statement, *args, **kwargs)

    monkeypatch.setattr(factory.class_, "scalars", capture)
    recovery.sweep(3)
    assert "FOR UPDATE SKIP LOCKED" in statements[0]
    assert "conversations.buyer_account_id IS NOT NULL" in statements[1]
    assert all("metadata ->> 'guide_state' IN ('queued', 'running')" in stmt for stmt in statements)


def test_procurement_interruption_releases_only_its_own_reply(factory, monkeypatch, caplog):
    from app.services import ops_procurement_assistant as assistant

    rid = seed(factory, kind="ops_procurement")
    other = seed(factory, "running", kind="ops_procurement")

    def fail(*args, **kwargs):
        raise RuntimeError("private-employee-token")

    monkeypatch.setattr(assistant, "get_session_factory", lambda: factory)
    monkeypatch.setattr(assistant, "require_employee_store", fail)
    assistant.generate(rid, "private-employee-token")
    assistant.generate(other, "private-employee-token")
    assert guide.state(read(factory, rid)) == "failed"
    assert guide.state(read(factory, other)) == "running"
    assert "private-employee-token" not in caplog.text + read(factory, rid).content


def test_late_worker_cannot_replace_partial_text(factory):
    rid = seed(factory, "running", age=90, content="已保存")
    assert not guide.store_progress(rid, "迟到的结果", "running")
    reply = read(factory, rid)
    assert reply.content == "已保存"
    assert reply.metadata_json["error_code"] == "REPLY_TIMEOUT"
    assert not guide.store_progress(rid, "", "failed", "MODEL_FAILED")
    assert read(factory, rid).metadata_json == reply.metadata_json


def test_recovery_respects_current_ai_switches_and_credentials(factory, monkeypatch):
    guide_id = seed(factory)
    store_id = seed(factory, kind="store_consultation")
    monkeypatch.setenv("SELLERFLOW_STORE_AI_ENABLED", "0")
    assert recovery.sweep(3) == [guide_id]
    monkeypatch.setenv("SELLERFLOW_STORE_AI_ENABLED", "1")
    monkeypatch.delenv("DEEPSEEK_API_KEY")
    assert recovery.sweep(3) == [store_id]
    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "0")
    assert recovery.sweep(3) == []
