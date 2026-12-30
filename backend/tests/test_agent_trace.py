import json
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from app.cli import agent_trace as viewer, buyer_mcp
from app.core.api_errors import ApiError
from app.services import agent_trace as trace, buyer_guide as guide, buyer_support as support


def test_offline_graph_and_report(monkeypatch):
    monkeypatch.delenv("SELLERFLOW_EMBEDDING_ENABLED", raising=False)
    rows = viewer.examples()
    assert len({r["id"] for r in rows}) == 6
    assert rows[0]["id"] == rows[1]["id"]
    steps = {s["name"]: s for r in rows for s in r["steps"]}
    assert {"guide_intent", "clarify", "handoff", "query_progress", "no_evidence", "get_stock"} <= steps.keys()
    assert steps["get_order"]["status"] == "blocked"
    assert steps["retrieve"]["counts"] == {"semantic": 0, "lexical": 1}
    assert steps["rank"]["counts"]["kept"] == 1
    assert steps["selector_offline"]["status"] == "fallback"
    assert rows[-1]["status"] == "fallback"
    html = viewer.report(rows, True)
    assert "玻璃杯清洗" not in html and "__TRACE_DATA__" not in html
    assert "</script><img" not in viewer.report([{"id": "</script><img"}], False)


def test_private_bounded_and_concurrent(tmp_path, monkeypatch):
    path = tmp_path / "agent.jsonl"
    monkeypatch.setenv("SELLERFLOW_TRACE_FILE", str(path))

    def worker(i):
        with trace.capture(uuid4(), "guide"):
            with trace.span("model", chars=i, question="private") as counts:
                counts.update(products="secret")
                trace.mark("private")
                for _ in range(52):
                    trace.mark("first_delta")

    with ThreadPoolExecutor(6) as pool:
        list(pool.map(worker, range(20)))
    rows = list(viewer.recent(path))
    assert len({r["id"] for r in rows}) == 20
    assert all(len(r["steps"]) == trace.MAX_STEPS for r in rows)
    assert sorted(r["steps"][0]["counts"]["chars"] for r in rows) == list(range(20))
    assert not path.stat().st_mode & 0o077
    assert "secret" not in path.read_text() and "private" not in path.read_text()


def test_errors_preserved_and_bad_destination_does_not_block(monkeypatch, tmp_path):
    rows = []
    with pytest.raises(ApiError, match="confidential"):
        with trace.capture(uuid4(), "store", sink=rows.append), trace.span("confirm_application"):
            raise ApiError(409, "CONFLICT", "confidential")
    assert rows[0]["status"] == "blocked" and "confidential" not in json.dumps(rows)
    monkeypatch.setenv("SELLERFLOW_TRACE_FILE", str(tmp_path / "missing" / "log.jsonl"))
    assert buyer_mcp.execute("get_order", {"order_no": "SF-DEMO-001"}, demo=True)["status"] == "after_sales"
    monkeypatch.delenv("SELLERFLOW_TRACE_FILE")
    with trace.capture(uuid4(), "guide"):
        trace.mark("clarify")
    assert not list(tmp_path.iterdir())


def test_mcp_trace_does_not_log_order_number(monkeypatch, tmp_path):
    path = tmp_path / "calls.jsonl"
    monkeypatch.setenv("SELLERFLOW_TRACE_FILE", str(path))
    buyer_mcp.execute("get_after_sales", {"order_no": "SF-DEMO-001"}, demo=True)
    buyer_mcp.execute("get_order", {"order_no": "SF-DEMO-002"}, demo=True)
    assert "SF-DEMO" not in path.read_text()
    first, second = viewer.recent(path)
    assert first["steps"][0]["name"] == "get_after_sales"
    assert second["status"] == "blocked"


@pytest.mark.parametrize("fail", [True, False])
def test_intake_and_stream_share_trace(monkeypatch, tmp_path, fail):
    path = tmp_path / "trace.jsonl"
    monkeypatch.setenv("SELLERFLOW_TRACE_FILE", str(path))
    user = SimpleNamespace(id=uuid4())
    convo = SimpleNamespace(id=uuid4(), store_id=None, conversation_type="ai_shopping", status="active")
    message = SimpleNamespace(id=uuid4(), content="敏感提问", metadata_json={})
    reply = SimpleNamespace(id=uuid4(), conversation_id=convo.id, metadata_json={
        "reply_to": str(message.id), "guide_state": "queued", "market": "EU",
        "deadline": (datetime.now(timezone.utc) + timedelta(minutes=1)).isoformat(),
    })
    factory = MagicMock()
    db = factory.return_value.__enter__.return_value
    db.get_one.side_effect = [reply, convo]
    db.scalar.return_value = message
    write = factory.begin.return_value.__enter__.return_value
    write.scalar.side_effect = [reply, reply] if fail else [reply, convo.id, reply]
    write.get_one.return_value = convo
    monkeypatch.setattr(guide, "get_session_factory", lambda: factory)
    monkeypatch.setattr(guide, "enabled", lambda: True)
    monkeypatch.setattr(support, "record_chat", lambda *a, **kw: message)
    monkeypatch.setattr(guide, "queued_reply", lambda *a: reply.id)
    monkeypatch.setattr(guide.guide_memory, "load", lambda *a: {"references": None, "preferences": {}})
    monkeypatch.setattr(guide, "guide_candidates", lambda *a: ([], [], None))
    monkeypatch.setattr(guide.knowledge, "save_citations", lambda *a: None)
    monkeypatch.setattr(guide, "clock", lambda db: datetime.now(timezone.utc))

    def stream(_):
        yield "敏感回复"
        if fail:
            raise ValueError("secret-token")
        yield "。"

    monkeypatch.setattr(guide, "model_deltas", stream)
    payload = SimpleNamespace(content=message.content, attachments=[], context=None, client_message_id="1", browse_country=None)
    support.send_buyer(db, user, convo, payload)
    guide.generate(reply.id)
    first, second = viewer.recent(path)
    assert first["id"] == second["id"] and first["phase"] == "guide" and second["phase"] == "generate"
    names = [s["name"] for s in second["steps"]]
    assert names.count("first_delta") == 1
    assert ("MODEL_FAILED" in names) == fail
    assert second["status"] == ("error" if fail else "ok")
    assert reply.metadata_json["guide_state"] == ("failed" if fail else "succeeded")
    for private in (message.content, "敏感回复", "secret-token", str(message.id)):
        assert private not in json.dumps([first, second], ensure_ascii=False)
