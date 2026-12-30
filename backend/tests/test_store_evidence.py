from dataclasses import replace
from unittest.mock import Mock
from uuid import uuid4

import pytest

from app.cli import evaluate_agent
from app.cli.agent_trace import report
from app.services import buyer_knowledge as kb, store_evidence as evidence


def test_offline_agent_gate():
    results, rows = evaluate_agent.run()
    assert len(rows) == len(evaluate_agent.CASES) + len(evaluate_agent.GUIDE_CASES)
    assert sum(r.get("rewrites", 0) for r in results) == 8
    assert [r["case"] for r in results if not r["passed"]] == []
    assert all(r["retries"] <= 1 for r in results)
    assert sum(r["retries"] for r in results) == 3
    assert sum(r["retries"] and "[1]" in r["answer"] for r in results) == 1
    html = report(rows, True, evaluation={r["id"]: r for r in results})
    assert "客服评测" in html and "__TRACE_DATA__" not in html


def hit(body):
    return kb.KnowledgeHit(uuid4(), uuid4(), uuid4(), "350 mL 保温杯", "v1", "350 mL 保温杯\n" + body, 0.2)


@pytest.mark.parametrize("question,text,accepted", [
    ("保温多长时间", "浸泡 2 小时后取出。", False),
    ("保温多久", "可以保温 12 小时吗？没有实测数据。", False),
    ("保温几小时", "保冷可达 6 小时。", False),
    ("保温几小时", "保温约 6 小时。", True),
    ("保温杯保冷多久", "保冷 6 小时。", True),
    ("保温和保冷分别多久", "保温 6 小时。", False),
    ("能机洗吗", "能放洗碗机吗？", False),
    ("能机洗吗", "请放在洗碗机上层。", True),
    ("能机洗和微波加热吗", "请放在洗碗机上层。", False),
    ("能机洗和微波加热吗", "能机洗，不能微波加热。", True),
    ("能装 200ml 水吗", "可装常温水。", True),
    ("450 mL 的能机洗吗", "可机洗。", False),
])
def test_evidence_checks(question, text, accepted):
    ctx = evidence.Scope(None, uuid4(), None, question, evidence.requirements(question))
    assert ctx.supports(hit(text)) is accepted


def test_retry_preserves_scope_and_checks_before_dedup(monkeypatch):
    store, wrong = uuid4(), hit("需要手洗。")
    right = replace(wrong, chunk_id=uuid4(), content="350 mL 保温杯\n不适用洗碗机。")
    foreign = replace(right, product_id=uuid4(), chunk_id=uuid4())
    retrieve = Mock(return_value=[wrong])
    recall = Mock(return_value=kb.Candidates([foreign, wrong, right], [], "disabled"))
    monkeypatch.setattr(kb, "retrieve", retrieve)
    monkeypatch.setattr(kb, "recall", recall)
    found, _ = evidence.verified_hits(None, store, [wrong.product_id], "能机洗吗")
    assert found == [right]
    for call in (retrieve, recall):
        call.assert_called_once()
        assert call.call_args.kwargs["store_id"] == store
        assert call.call_args.kwargs["product_ids"] == [wrong.product_id]
    assert recall.call_args.kwargs["strategy"] == "lexical"
    assert "洗碗机" in recall.call_args.args[1]
    assert not evidence.verified_hits(None, None, None, "能机洗吗")[0]
    assert not evidence.verified_hits(None, store, [], "能机洗吗")[0]
    retrieve.assert_called_once()


def test_no_unscoped_retry_or_unnecessary_second_call(monkeypatch):
    first = hit("请放在洗碗机上层。")
    monkeypatch.setattr(kb, "retrieve", lambda *a, **kw: [first])
    monkeypatch.setattr(kb, "recall", lambda *a, **kw: pytest.fail("unexpected retry"))
    for ids in (None, [first.product_id, uuid4()]):
        assert not evidence.verified_hits(None, uuid4(), ids, "可以微波吗")[0]
    assert evidence.verified_hits(None, uuid4(), [first.product_id], "能机洗吗")[0] == [first]
