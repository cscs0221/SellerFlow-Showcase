"""No Docker or model needed. Exercise real ranking, graph, scope filters and HTTP input."""
from dataclasses import replace
from threading import Barrier
from uuid import uuid4

import httpx
import pytest
import sqlalchemy as sa
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.api import ops_read
from app.cli.evaluate_retrieval import evidence_rank, fixture
from app.core.database import get_session
from app.services import buyer_knowledge as kb, buyer_store_assistant as support, promotion_review as promo
from app.services.shop_assistant import AdviceQuestion, resolve_question
from app.services.shop_intelligence import section


def test_rerank_same_family_only_and_deduplicate():
    products, chunks = fixture()
    small, large = [next(x for x in chunks if x.product_id == products[k]) for k in ("DG300", "DG450")]
    other = replace(chunks[0], content="450 mL 另一个系列\n手洗")
    c = kb.Candidates([small, other, large, replace(large, chunk_id=uuid4())], [small], "ready")
    assert kb.rank_candidates(c, "450毫升双层玻璃杯") == [large, other, small]
    for q in ("玻璃杯", "300 ml 和 450 mL", "450ml 以上", "300至450毫升"):
        assert kb.rank_candidates(c, q) == [small, other, large]
    assert kb.rank_candidates(c, "450ml", "rrf")[0] == small
    assert evidence_rank([small, large], large.product_id, "玻璃") == 2
    assert not evidence_rank([small], large.product_id, "玻璃")
    assert not evidence_rank([large], large.product_id, "洗碗机")


def test_selector_rejection_and_outage_are_distinct(monkeypatch):
    hit = replace(fixture()[1][0], distance=0.1)
    monkeypatch.setattr(support, "structured_answer", lambda *_: {"rank": 0})
    assert support.choose_passage("保修多久", [hit]) is None

    def offline(*args):
        raise httpx.ReadTimeout("offline")

    monkeypatch.setattr(support, "structured_answer", offline)
    assert support.choose_passage("什么材质", [hit]) == hit
    assert support.choose_passage("什么材质", [replace(hit, distance=0.55)]) is None


def test_probe_http(monkeypatch):
    app = FastAPI()
    app.include_router(ops_read.router)
    store, product = uuid4(), uuid4()
    app.dependency_overrides[get_session] = lambda: None
    app.dependency_overrides[ops_read.operations_store] = lambda: store

    def search(db, question, market, *, store_id, product_ids):
        assert store_id == store and product_ids == [product] and question == "清洗"
        return kb.Candidates(fixture()[1][:3], [], "unavailable")

    monkeypatch.setattr(kb, "recall", search)
    with TestClient(app) as client:
        url = "/ops/knowledge/probe"
        for data in ({"question": "  "}, {"question": "查", "store_id": str(uuid4())}, {"question": "查" * 301}):
            assert client.post(url, json=data).status_code == 422
        body = client.post(url, json={"question": " 清洗 ", "product_id": str(product)}).json()["data"]
        assert body["vector_status"] == "unavailable"
        assert body["rankings"]["semantic"] == []
        assert len(body["rankings"]["hybrid"]) == 2


def test_lexical_sql_isolation(monkeypatch):
    monkeypatch.setenv("SELLERFLOW_EMBEDDING_ENABLED", "0")
    with Session(sa.create_engine("sqlite://")) as db:
        conn = db.connection()
        conn.connection.driver_connection.create_function("strpos", 2, lambda s, t: s.find(t) + 1)
        for table in (
            "stores(id, status, shipping_market)", "product_categories(id, status)",
            "products(id, store_id, status, category_id)",
            "knowledge_documents(id, product_id, store_id, title, version, visibility, status, doc_type, effective_from, effective_to)",
            "knowledge_chunks(id, document_id, store_id, content, visibility, embedding, embedding_version)",
        ):
            conn.exec_driver_sql("CREATE TABLE " + table)
        conn.exec_driver_sql("INSERT INTO product_categories VALUES (1, 'active')")
        shop, other = uuid4(), uuid4()
        for store in (shop, other):
            conn.exec_driver_sql("INSERT INTO stores VALUES (?, 'active', 'EU')", (store.hex,))
        ids = []
        for i, store in enumerate((shop, other, shop, shop, shop, shop)):
            sku, doc = uuid4(), uuid4()
            ids.append(sku)
            conn.exec_driver_sql("INSERT INTO products VALUES (?, ?, ?, 1)",
                                 (sku.hex, store.hex, "inactive" if i == 4 else "active"))
            conn.exec_driver_sql("INSERT INTO knowledge_documents VALUES (?, ?, ?, '杯', 'v1', ?, 'active', 'faq', NULL, ?)",
                                 (doc.hex, sku.hex, store.hex, "internal" if i == 2 else "public",
                                  "2000-01-01" if i == 5 else None))
            conn.exec_driver_sql("INSERT INTO knowledge_chunks VALUES (?, ?, ?, '玻璃杯', ?, NULL, NULL)",
                                 (uuid4().hex, doc.hex, store.hex, "internal" if i == 3 else "public"))
        assert [h.product_id for h in kb.retrieve(db, "玻璃杯", "EU", store_id=shop)] == [ids[0]]
        assert not kb.retrieve(db, "玻璃杯", "US", store_id=shop)
        assert not kb.retrieve(db, "玻璃杯", None, store_id=shop, product_ids=[ids[1]])


def test_review_routes_and_followup():
    context, _ = resolve_question(AdviceQuestion(question="结合近 7 天销量、库存和物流，现在适合做促销吗？"))
    assert context.promotion_plan and set(context.topics) == promo.TOPICS
    follow, _ = resolve_question(AdviceQuestion(question="那过去十四天呢？", context=context))
    assert follow.promotion_plan and follow.days == 14
    usage, _ = resolve_question(AdviceQuestion(question="优惠券使用情况怎么样？", context=context))
    assert not usage.promotion_plan and usage.topics == ["discount_usage"]


def test_graph_parallel_bounded_choices_and_veto(monkeypatch):
    barrier = Barrier(3, timeout=4)

    def choose(role, facts, choices):
        assert facts["title"] == role
        barrier.wait()
        if role == "库存核对":
            raise httpx.ReadTimeout("timeout")
        return 1 if role == "销售分析" else -1

    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "1")
    monkeypatch.setattr(promo, "choose_action", choose)
    items = [section(k, name, "事实", [], attention=k == "inventory", urgency=2) for k, name in promo.ROLES.items()]
    items.append(section("marketing", "促销", "暂缓安排通勤杯参与促销。", [], attention=True))
    summary, actions = promo.review(items)
    assert "暂缓" in summary and "通勤杯" in summary
    assert [step["mode"] for step in actions] == ["rules", "model", "rules"]
    assert actions[1]["detail"] == promo.CHECKS["sales"][1]


@pytest.mark.parametrize("risk, text", [("logistics", "异常货件"), ("sales", "不可比"), (None, "核算成本")])
def test_review_without_model(monkeypatch, risk, text):
    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "0")
    items = [section(k, k, "", [], attention=k == risk) for k in promo.TOPICS]
    summary, steps = promo.review(items)
    assert text in summary and all(s["mode"] == "rules" for s in steps)


def test_real_management_path_shows_affected_shipments(monkeypatch):
    from datetime import datetime, timezone
    from types import SimpleNamespace
    from app.services import shop_intelligence as facts, shop_assistant as assistant

    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "0")
    monkeypatch.setattr(assistant, "clock", lambda db: datetime.now(timezone.utc))
    monkeypatch.setattr(facts, "sales_findings", lambda *args: {"reason": "销量增长", "metrics": (), "incomplete": False, "period": ()})
    monkeypatch.setattr(facts, "campaign_sales", lambda *args: {"periods": {}, "days": 7, "closed": True})
    monkeypatch.setattr(facts, "inventory_findings", lambda *args: (
        {"a": "通勤杯"}, {}, 1, 1, {"a": {"sku": "A", "title": "通勤杯"}},
    ))
    monkeypatch.setattr(facts, "logistics_signals", lambda *args: [
        {"number": "DEMO-01", "product_ids": ["a"], "reasons": ["逾期"]},
        {"number": "DEMO-02", "product_ids": ["b"], "reasons": ["逾期"]},
    ])
    result = assistant.answer_question(None, SimpleNamespace(timezone="UTC"), AdviceQuestion(question="现在适合促销吗"))
    assert "暂缓" in result["summary"] and "通勤杯" in result["summary"]
    assert [row["label"] for row in result["items"][0]["breakdown"]] == ["DEMO-01"]
    assert result["recommendations"][0]["title"] == "物流核对"
    row, = result["promotion"]["rows"]
    assert row["status"] == "hold" and "DEMO-01" in row["logistics"] and "DEMO-02" not in str(result)
