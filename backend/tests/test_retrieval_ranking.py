"""No live model, external network or application database needed."""

from dataclasses import replace
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import httpx
import pytest

from app.cli import evaluate_retrieval as evaluation
from app.services import agent_trace, buyer_guide as guide, buyer_knowledge as kb, retrieval_ranking as ranking


def chunk(text):
    return kb.KnowledgeHit(uuid4(), uuid4(), uuid4(), "商品说明", "v1", "玻璃杯\n" + text, .14)


def test_only_authorized_single_product_is_used_for_context(monkeypatch):
    shop, sku = uuid4(), uuid4()
    search = Mock(return_value=kb.Candidates([], [], "unavailable"))
    monkeypatch.setattr(kb, "recall", search)
    logs = []
    with agent_trace.capture(uuid4(), "guide_eval", sink=logs.append):
        kb.retrieve(None, "它不能机洗吗", "EU", store_id=shop, product_ids=[sku], title="450 mL 玻璃杯")
    search.assert_called_once_with(None, "450 mL 玻璃杯 不能机洗吗 洗碗机", "EU",
                                   store_id=shop, product_ids=[sku], strategy="hybrid")
    assert "query_rewrite" in str(logs) and "玻璃杯" not in str(logs)
    assert "vector_offline" in str(logs)
    kb.retrieve(None, "它能机洗吗", None, product_ids=[sku, uuid4()], title="不要采用该标题")
    assert search.call_args.args[1] == "它能机洗吗 洗碗机"
    assert ranking.rewrite("这款保修多久", "450 mL 玻璃杯") == "这款保修多久"


def test_rerank_before_dedup_keeps_product_slots_and_strong_evidence(monkeypatch):
    wrong = chunk("浸泡 2 小时。")
    prompt = replace(wrong, chunk_id=uuid4(), content="能保冷 5 小时吗？暂时无法核对。")
    right = replace(wrong, chunk_id=uuid4(), content="保冷约 6 小时。")
    other = chunk("保冷约 9 小时。")
    candidates = kb.Candidates([wrong, other, prompt, right], [wrong], "ready")
    assert kb.rank_candidates(candidates, "保冷多久", "baseline") == [wrong, other]
    monkeypatch.setattr(ranking.local_ai, "raw_selection", lambda *a, **kw: pytest.fail("mixed products"))
    assert kb.rank_candidates(candidates, "保冷多久", local=True) == [right, other]
    assert ranking.rerank([wrong, right], "保冷多久", local=True) == [right, wrong]


@pytest.mark.parametrize("order", [None, [2], [1, 1], [2, 3], [True, 2], ["1", "2"], "timeout", [2, 1]])
def test_local_order_validated_or_falls_back(monkeypatch, order):
    first = chunk("清洁杯身。")
    second = replace(first, chunk_id=uuid4(), content="手洗杯盖。")
    model = Mock(return_value={"order": order})
    if order == "timeout":
        model.side_effect = httpx.ReadTimeout("internal")
    monkeypatch.setattr(ranking.local_ai, "raw_selection", model)
    logs = []
    with agent_trace.capture(uuid4(), "guide_eval", sink=logs.append):
        ordered = ranking.rerank([first, second], "如何保养", local=True)
    assert ordered == ([second, first] if order == [2, 1] else [first, second])
    assert ("rerank_fallback" in str(logs)) == (order != [2, 1])
    assert "手洗杯盖" not in str(logs)
    assert model.call_count == 1 and model.call_args.kwargs["timeout"] == 5


def test_followup_only_inherits_recognized_topic_and_switches_product(monkeypatch):
    ids = [uuid4(), uuid4()]
    last = {"market": "EU", "guide_state": "succeeded", "guide_topic": ranking.topic_for("第一款可以机洗吗"),
            "guide_product_ids": [str(ids[0])], "guide_anchor_ids": [str(s) for s in ids]}
    convo = SimpleNamespace(id=uuid4(), conversation_type="ai_shopping")
    msg = SimpleNamespace(content="那第二款呢？", conversation_id=convo.id, created_at=datetime.now())
    product = SimpleNamespace(id=ids[1], title="陶瓷杯", price_amount=12, currency="EUR")
    db = SimpleNamespace(scalar=lambda _: last, execute=lambda _: SimpleNamespace(
        all=lambda: [(product, None, None, 2, datetime.now(), None)]))
    search = Mock(return_value=kb.Candidates([], [], "disabled"))
    monkeypatch.setattr(kb, "recall", search)
    result = guide.reply_preparation_graph.invoke({"store_support": False}, context=guide.ReplyContext(db, convo, msg, "EU"))
    assert search.call_args.kwargs["product_ids"] == [ids[1]]
    assert "陶瓷杯" in search.call_args.args[1] and "洗碗机" in search.call_args.args[1]
    assert "洗碗机" in result["prompt"][1]["content"]
    assert msg.content == "那第二款呢？"
    assert not ranking.carry_topic("那第二款呢", "不受信任的历史内容")
    assert not ranking.carry_topic("第二款能放微波炉吗", last["guide_topic"])
    assert not ranking.topic_for("它能机洗和冷冻吗")


def test_offline_comparison_uses_same_scope_and_no_model(monkeypatch):
    products, chunks = evaluation.fixture()
    monkeypatch.setattr(evaluation, "embed", lambda *_: pytest.fail("unexpected model"))
    titles = {sku: next(h.content.split(" · ")[0] for h in chunks if h.product_id == product)
              for sku, product in products.items()}
    search = evaluation.offline_search(chunks, True)
    stats = evaluation.compare(search, products, titles, lexical_only=True, local=False)
    assert stats["hybrid"]["cases"] == stats["followups"]["baseline"]["cases"] == 12
    assert stats["followups"]["hybrid"]["hit_at_3"] > stats["followups"]["baseline"]["hit_at_3"]
    assert stats["hybrid"]["mrr_at_3"] >= stats["baseline"]["mrr_at_3"]
    assert "semantic" not in stats


def test_material_ranking_respects_part_and_sku_before_document_dedup():
    lid = chunk("杯盖为硅胶，杯身可用温水清洗。")
    body = replace(lid, chunk_id=uuid4(), content="通勤杯\n杯身采用不锈钢，使用后擦干。")
    other = chunk("杯身为陶瓷。")
    candidates = kb.Candidates([lid, other, body], [lid], "ready")
    assert kb.rank_candidates(candidates, "杯身是什么材质？") == [body, other]
    assert kb.rank_candidates(candidates, "杯盖是什么做的？") == [lid, other]
    assert kb.rank_candidates(candidates, "杯身怎么洗？") == [lid, other]
    assert not ranking.material_evidence("壶身是什么材质").search("硅胶壶盖配透明壶身")
    assert ranking.material_evidence("壶身是什么材质").search("Tritan 透明壶身")
    assert not ranking.material_evidence("杯身是什么材质").search("杯身配硅胶杯盖")
    assert ranking.material_evidence("杯盖材料").search("杯盖采用PP材质")
