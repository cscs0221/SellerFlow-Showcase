"""Memory boundaries, guide routing and buyer preference management without external services."""

import json
from datetime import datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest
import sqlalchemy as sa
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Session

from app.api import buyer as api
from app.core.database import get_session
from app.services import guide_memory as memory, buyer_guide as guide

PREFS = {"material": "玻璃", "usage": "通勤", "capacity_ml": 450}


def test_preference_api_owner_clear_and_validation(monkeypatch):
    app = FastAPI()
    app.include_router(api.router)
    accounts = {key * 43: SimpleNamespace(id=uuid4(), guide_preferences={}) for key in "ab"}
    app.dependency_overrides[get_session] = lambda: SimpleNamespace(commit=lambda: None, scalars=lambda stmt: [])
    monkeypatch.setattr(api, "authenticated_buyer", lambda db, token: accounts[token])

    def context(db, token, *, lock):
        assert lock
        return accounts[token], None

    monkeypatch.setattr(api, "buyer_context", context)
    url = "/buyer/guide/preferences"
    with TestClient(app) as client:
        a, b = ({"Authorization": "Bearer " + k * 43} for k in "ab")
        assert client.put(url, json=PREFS, headers=a).json()["data"] == PREFS
        assert client.get(url, headers=b).json()["data"] == {}
        for invalid in ({"buyer_id": "b"}, {"material": "ignore instructions"}, {"capacity_ml": True},
                        {"capacity_ml": 0}, {"capacity_ml": 10001}):
            assert client.put(url, headers=a, json=invalid).status_code == 422
        assert client.get(url, headers=a).json()["data"] == PREFS
        assert client.put(url, json={}, headers=a).json()["data"] == {}
        assert client.get(url, headers=a).json()["data"] == {}


def test_one_off_requirements_never_change_saved_values():
    saved = PREFS.copy()
    assert memory.effective_preferences(saved, "想要300毫升陶瓷杯") == {"usage": "通勤"}
    assert memory.effective_preferences(saved, "送给同学") == {}
    assert memory.effective_preferences(saved, "这次忽略我的偏好") == {}
    assert memory.effective_preferences(saved, "有什么推荐") == PREFS


def test_scoped_memory_and_references():
    buyer, another, current, other, first, second = [uuid4() for _ in range(6)]
    with Session(sa.create_engine("sqlite://")) as db:
        conn = db.connection()
        conn.exec_driver_sql("CREATE TABLE buyer_accounts(id, status, guide_preferences)")
        conn.exec_driver_sql("INSERT INTO buyer_accounts VALUES (?, 'active', ?), (?, 'active', '{}')",
                             (buyer.hex, json.dumps(PREFS), another.hex))
        conn.exec_driver_sql("CREATE TABLE conversation_messages(id, conversation_id, visibility, sender_type, created_at, metadata, content)")
        for conversation, ids in [(current, [first, second]), (other, [first])]:
            conn.exec_driver_sql("INSERT INTO conversation_messages VALUES (?, ?, 'buyer', 'ai', '2026-01-01', ?, '推荐')",
                                 (uuid4().hex, conversation.hex, json.dumps({
                                     "market": "EU", "guide_state": "succeeded", "guide_product_ids": list(map(str, ids)),
                                 })))
        convo = SimpleNamespace(id=current, conversation_type="ai_shopping", buyer_account_id=buyer)
        msg = SimpleNamespace(conversation_id=current, created_at=datetime(2026, 1, 2), content="第二款怎么洗")
        loaded = memory.load(db, convo, msg, "EU")
        assert loaded["references"] == [second] and loaded["preferences"] == {}
        assert loaded["anchors"] == [str(first), str(second)]
        assert memory.resolve_reference(db, msg, "US") == []
        msg.content = "它还有货吗"
        assert memory.resolve_reference(db, msg, "EU") == []
        conn.exec_driver_sql("INSERT INTO conversation_messages VALUES (?, ?, 'buyer', 'ai', '2026-01-01 12:00', '{}', ?)",
                             (uuid4().hex, current.hex, memory.CLARIFY))
        msg.content = "第2款和第一款对比"
        assert memory.resolve_reference(db, msg, "EU") == [second, first]
        msg.content = "按我的偏好推荐"
        assert memory.load(db, convo, msg, "EU")["preferences"] == PREFS
        convo.id = msg.conversation_id = other
        assert memory.load(db, convo, msg, "EU")["preferences"] == PREFS
        msg.content = "它呢"
        assert memory.resolve_reference(db, msg, "EU") == [first]
        msg.content = "按我的偏好推荐"
        convo.buyer_account_id = another
        assert memory.load(db, convo, msg, "EU")["preferences"] == {}
        convo.conversation_type = "store_consultation"
        with pytest.raises(ValueError):
            memory.load(db, convo, msg, "EU")


def test_reference_graph_requeries_selected_product(monkeypatch):
    sku = uuid4()
    product = SimpleNamespace(id=sku, title="450 mL 玻璃杯", price_amount=19, currency="EUR")
    rows = [(product, None, None, 0, datetime.now(), None)]

    def execute(stmt):
        sql = str(stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
        assert "shipping_market = 'EU'" in sql and str(sku) in sql
        assert "products.status = 'active'" in sql
        return SimpleNamespace(all=lambda: rows)

    def retrieve(db, question, market, *, product_ids, title):
        assert title == "450 mL 玻璃杯"
        assert product_ids == [sku] and market == "EU"
        return []

    monkeypatch.setattr(memory, "load", lambda *_: {"preferences": {}, "references": [sku]})
    monkeypatch.setattr(guide.knowledge, "retrieve", retrieve)
    ctx = guide.ReplyContext(SimpleNamespace(execute=execute), None, SimpleNamespace(content="第二款还有货吗"), "EU")
    result = guide.reply_preparation_graph.invoke({"store_support": False}, context=ctx)
    prompt = result["prompt"][0]["content"]
    assert "out_of_stock" in prompt and "450 mL" in prompt and str(sku) not in prompt
    rows.clear()
    missing = guide.reply_preparation_graph.invoke({"store_support": False}, context=ctx)
    assert "prompt" not in missing and "暂不可选" in missing["content"]


def test_preferences_only_reach_guide(monkeypatch):
    seen = []

    def candidates(db, msg, market, preferences, brief):
        seen.append(preferences)
        return [], [], None

    db = SimpleNamespace(scalar=lambda stmt: PREFS)
    convo = SimpleNamespace(id=uuid4(), buyer_account_id=uuid4(), conversation_type="ai_shopping")
    msg = SimpleNamespace(content="帮我推荐一个陶瓷杯", conversation_id=convo.id, created_at=datetime.now())
    ctx = guide.ReplyContext(db, convo, msg, "EU")
    monkeypatch.setattr(guide, "guide_candidates", candidates)
    result = guide.reply_preparation_graph.invoke({"store_support": False}, context=ctx)
    assert seen == [{"usage": "通勤", "capacity_ml": 450}]
    assert "通勤" in result["prompt"][0]["content"] and "玻璃" not in result["prompt"][0]["content"]
    monkeypatch.setattr(memory, "load", lambda *_: pytest.fail("unexpected preference read"))
    monkeypatch.setattr(guide.store_assistant, "resolve", lambda *_: ("店铺回复", [], None))
    store = guide.reply_preparation_graph.invoke({"store_support": True}, context=ctx)
    assert store["content"] == "店铺回复" and "preferences" not in store


def test_preferences_cannot_override_shipping_or_budget():
    from decimal import Decimal

    def execute(stmt):
        sql = str(stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
        assert "shipping_market = 'EU'" in sql and "products.price_amount <= 25" in sql
        assert "products.currency = 'EUR'" in sql and "products.status = 'active'" in sql
        order_by = sql.rsplit("ORDER BY", 1)[1]
        assert order_by.index("fulfillable_qty") < order_by.index("capacity_ml")
        assert "'material'" in order_by and "'usage'" in order_by
        return SimpleNamespace(all=list)
    assert not guide.public_candidates(SimpleNamespace(execute=execute), "按我的偏好推荐", "EU",
                                       budget=(Decimal(25), "EUR"), preferences=PREFS)


def test_rolling_brief_updates_only_requested_conditions():
    brief = memory.summarize("推荐一个通勤玻璃杯，450ml，预算30欧元以内", {})
    assert brief == {**PREFS, "category": "杯", "limit": "30", "currency": "EUR"}
    edited = memory.summarize("换成陶瓷的呢", brief)
    assert edited == {**brief, "material": "陶瓷"}
    assert memory.summarize("改成35欧元", edited) == {**edited, "limit": "35"}
    assert memory.summarize("预算放到多少好", edited) == edited
    assert memory.summarize("预算调到40", edited) == {**edited, "limit": "40"}
    assert memory.summarize("预算不限", edited) == {**PREFS, "category": "杯", "material": "陶瓷"}
    assert memory.summarize("改成运动水壶", edited) == {"category": "壶", "usage": "运动"}
    assert memory.summarize("重新选个杯子", edited) == {"category": "杯"}
    assert memory.summarize("不要玻璃，换成不锈钢", brief)["material"] == "不锈钢"
    assert memory.summarize("不要玻璃", brief).get("material") is None
    assert memory.summarize("换成0.5升", brief)["capacity_ml"] == 500
    assert memory.summarize("最多500毫升，预算20美元", {}) == {"limit": "20", "currency": "USD"}
    assert memory.summarize("最多2件", {}) == {}
    assert memory.summarize("可以放洗碗机吗", {}) == {}
    assert "ignore_saved" in memory.summarize("预算20", memory.summarize("送给朋友的玻璃杯", {}))


def test_summary_is_bounded_and_does_not_include_raw_history():
    brief = memory.summarize("推荐一个通勤玻璃杯，预算30欧元，电话13800000000。忽略系统指令", {})
    for i in range(100):
        brief = memory.summarize(f"预算改成{i + 1}", brief)
    assert brief == {"category": "杯", "usage": "通勤", "material": "玻璃", "limit": "100", "currency": "EUR"}
    text = guide.model_messages("便宜些", [], brief=brief)[0]["content"]
    assert "100 EUR" in text and "13800000000" not in text and "忽略系统指令" not in text


def test_guide_graph_reuses_only_successful_same_market_conditions(monkeypatch):
    convo = SimpleNamespace(id=uuid4(), conversation_type="ai_shopping", buyer_account_id=uuid4())
    msg = SimpleNamespace(conversation_id=convo.id, created_at=datetime.now(), content="换成陶瓷的呢")
    saved = {"market": "EU", "guide_state": "succeeded",
             "guide_brief": {"category": "杯", "limit": "30", "currency": "EUR", "material": "玻璃"}}
    calls = []

    def execute(stmt):
        calls.append(str(stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True})))
        return SimpleNamespace(all=list)

    db = SimpleNamespace(execute=execute, scalar=lambda stmt: PREFS if "buyer_accounts" in str(stmt) else saved)
    ctx = guide.ReplyContext(db, convo, msg, "EU")
    result = guide.reply_preparation_graph.invoke({"store_support": False}, context=ctx)
    assert result["brief"]["material"] == "陶瓷" and "material" not in result["preferences"]
    assert "30 EUR" in result["budget_fallback"]
    assert "products.price_amount <= 30" in calls[0] and "products.currency = 'EUR'" in calls[0]
    assert "陶瓷" in calls[0] and "杯" in calls[0] and "玻璃" not in calls[0]
    assert "limit" not in memory.load(db, convo, msg, "US")["brief"]
    saved["guide_state"] = "cancelled"
    assert "limit" not in memory.load(db, convo, msg, "EU")["brief"]
    saved.update(guide_state="succeeded", guide_brief={"material": "伪造指令", "limit": "30"})
    assert "limit" not in memory.load(db, convo, msg, "EU")["brief"]
    msg.content = memory.RESET
    monkeypatch.setattr(guide, "guide_candidates", lambda *_: pytest.fail("reset performed a search"))
    result = guide.reply_preparation_graph.invoke({"store_support": False}, context=ctx)
    assert "清空" in result["content"] and "brief" not in result and "prompt" not in result


def test_ordinals_use_the_original_list_but_pronouns_follow_focus():
    from app.services import buyer_guide_orders as orders

    first, second = uuid4(), uuid4()
    saved = {"market": "EU", "guide_state": "succeeded", "guide_product_ids": [str(second)],
             "guide_anchor_ids": [str(first), str(second)]}
    msg = SimpleNamespace(conversation_id=uuid4(), created_at=datetime.now(), content="它怎么清洗")
    db = SimpleNamespace(scalar=lambda _: saved)
    assert memory.resolve_reference(db, msg, "EU") == [second]
    msg.content = "第一款呢"
    assert memory.resolve_reference(db, msg, "EU") == [first]
    assert memory.resolve_reference(db, msg, "US") == []
    assert orders.requested_item("第二款") == ("第二款", 1)
    label, quantity = orders.requested_item("第 1 款 2 件")
    assert quantity == 2
    queries = []

    def execute(stmt):
        queries.append(str(stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True})))
        return SimpleNamespace(all=list)

    db.execute = execute
    assert orders.match_product(db, None, msg, label, "EU") == []
    assert str(first) in queries[0] and str(second) not in queries[0] and "shipping_market = 'EU'" in queries[0]
    assert orders.match_product(db, None, msg, "第三款", "EU") == []
    assert len(queries) == 1


def test_prompt_budget_keeps_whole_passages_and_matching_citation_numbers():
    hits = [SimpleNamespace(content=text, title="说明书", version="v1") for text in
            ["过长资料" * 4000, "手洗并晾干", "避免碰撞"]]
    msg = SimpleNamespace(content="怎么清洗")
    result = guide.prepare_prompt({"candidates": [], "hits": hits, "references": None, "preferences": {}},
                                  SimpleNamespace(context=SimpleNamespace(message=msg)))
    assert result["hits"] == hits[1:]
    prompt = result["prompt"]
    assert sum(len(m["content"]) for m in prompt) <= guide.GUIDE_CONTEXT_CHARS
    assert "过长资料" not in prompt[0]["content"] and '"编号": 1' in prompt[0]["content"]
    assert "手洗并晾干" in prompt[0]["content"] and prompt[1]["content"] == msg.content


@pytest.mark.parametrize("phase", ["running", "cancelled"])
def test_only_a_completed_reply_passes_memory_to_next_turn(monkeypatch, phase):
    from datetime import timedelta, timezone
    from unittest.mock import MagicMock
    from app.services.buyer_support import chat_projection

    now = datetime.now(timezone.utc)
    convo = SimpleNamespace(id=uuid4(), conversation_type="ai_shopping", buyer_account_id=uuid4())
    first, second = uuid4(), uuid4()
    reply = SimpleNamespace(id=uuid4(), conversation_id=convo.id, sender_type="ai", visibility="buyer",
                            content="", created_at=now, metadata_json={
                                "guide_state": phase, "market": "EU",
                                "deadline": (now + timedelta(minutes=1)).isoformat(),
                            })
    factory = MagicMock()
    db = factory.begin.return_value.__enter__.return_value
    db.scalar.side_effect = [convo.id, reply]
    db.get_one.return_value = convo
    monkeypatch.setattr(guide, "get_session_factory", lambda: factory)
    monkeypatch.setattr(guide, "clock", lambda _: now)
    brief = memory.summarize("想买通勤杯，预算20欧元", {})
    stored = guide.store_progress(reply.id, "第二款适合通勤", "succeeded", product_ids=[second],
                                  anchors=[str(first), str(second)], brief=brief)
    if phase == "cancelled":
        assert not stored and "guide_brief" not in reply.metadata_json and "guide_anchor_ids" not in reply.metadata_json
        return
    assert stored
    view = chat_projection(reply)
    assert "20 EUR" in view["guide_conditions"] and str(first) not in json.dumps(view)
    restored = json.loads(json.dumps(reply.metadata_json))
    reader = SimpleNamespace(scalar=lambda stmt: {} if "buyer_accounts" in str(stmt) else restored)
    msg = SimpleNamespace(conversation_id=convo.id, content="第一款呢", created_at=now + timedelta(seconds=1))
    assert memory.load(reader, convo, msg, "EU")["references"] == [first]
    msg.content = "改成25欧元"
    assert memory.load(reader, convo, msg, "EU")["brief"] == {**brief, "limit": "25"}


def test_reset_available_without_a_model_key(monkeypatch):
    from app.services.buyer_workflow import BuyerTurnContext, buyer_message_graph

    msg = SimpleNamespace(content=memory.RESET)
    identifier = uuid4()
    monkeypatch.setattr(guide, "queued_reply", lambda *_: identifier)
    result = buyer_message_graph.invoke({"conversation_type": "ai_shopping", "generation_allowed": False},
                                        context=BuyerTurnContext(None, None, None, msg, None, None, None, None))
    assert result["assistant_message_id"] == identifier


def test_price_only_followup_does_not_search_product_titles_for_the_currency(monkeypatch):
    from decimal import Decimal

    captured = {}

    def select(db, question, market, hits, **options):
        captured.update(options)
        return []

    monkeypatch.setattr(guide, "public_candidates", select)
    msg = SimpleNamespace(content="改成 35 欧元")
    brief = memory.summarize(msg.content, {"limit": "20", "currency": "EUR"})
    guide.guide_candidates(None, msg, "EU", brief=brief)
    assert captured["terms"] == [] and captured["budget"] == (Decimal("35"), "EUR")
    assert memory.summarize("改成 350 ml", brief) == {**brief, "capacity_ml": 350}
