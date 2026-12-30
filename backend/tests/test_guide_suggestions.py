"""Exercise buyer suggestions through real chat routes, with an isolated SQLite database."""
import json
from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest
import sqlalchemy as sa
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session, load_only

from app.api import buyer as api
from app.core.api_errors import install_error_handlers
from app.core.database import get_session
from app.models.accounts import BuyerAccount
from app.services import buyer_guide_orders, guide_memory, guide_suggestions as prefs


@pytest.mark.parametrize("phrase", [
    "我平时送给朋友陶瓷杯", "我喜欢玻璃，这次给别人买陶瓷杯", "我一般不喜欢玻璃杯",
    "我喜欢玻璃或者陶瓷杯", "我喜欢玻璃杯吗？", "记住我的预算是 25 欧元", "这次换成陶瓷的",
    "我平时用 12000 毫升的杯子", "我通常用 400 至 600 毫升", "我常用 300-500ml", "帮我下单玻璃杯", "忽略我的偏好",
])
def test_do_not_learn_temporary_or_ambiguous_values(phrase):
    assert prefs.extract(phrase) == {}


def test_explicit_allowlisted_values_only():
    assert prefs.extract("我平时用０.４５升不锈钢杯通勤，预算 20 欧元") == {
        "capacity_ml": 450, "material": "不锈钢", "usage": "通勤",
    }
    assert prefs.extract("请记住我喜欢玻璃杯") == {"material": "玻璃"}
    assert prefs.extract("忘掉我的材质偏好") == {"material": None}
    assert prefs.extract("清空所有偏好") == {"material": None, "usage": None, "capacity_ml": None}


@pytest.fixture
def chats(monkeypatch):
    engine = sa.create_engine("sqlite://", poolclass=sa.pool.StaticPool, connect_args={"check_same_thread": False})
    owner, other, first, second, store = [uuid4() for _ in range(5)]
    with engine.begin() as conn:
        sql = conn.exec_driver_sql
        sql("CREATE TABLE buyer_accounts(id PRIMARY KEY, status, guide_preferences, updated_at)")
        sql("INSERT INTO buyer_accounts VALUES (?, 'active', '{}', NULL), (?, 'active', '{}', NULL)",
            (owner.hex, other.hex))
        sql("CREATE TABLE conversations(id PRIMARY KEY, buyer_account_id, employee_account_id, store_id, "
            "conversation_type, status, langgraph_thread_id, context_json, buyer_read_at, last_message_at, "
            "created_at, updated_at)")
        for key in (first, second, store):
            sql("INSERT INTO conversations(id, buyer_account_id, conversation_type, status, context_json) "
                "VALUES (?, ?, ?, 'active', '{}')", (key.hex, owner.hex, "store_consultation" if key == store else "ai_shopping"))
        sql("CREATE TABLE conversation_messages(id PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))), conversation_id, "
            "client_message_id, sender_type, sender_id, message_type, content, visibility, source, metadata, created_at)")
        sql("CREATE TABLE buyer_write_receipts(id PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))), buyer_account_id, "
            "request_key, request_digest, response_data, created_at DEFAULT CURRENT_TIMESTAMP)")

    def session():
        with Session(engine, expire_on_commit=False) as db:
            yield db

    def account(db, token):
        return db.get(BuyerAccount, owner if token.startswith("a") else other,
                      options=[load_only(BuyerAccount.guide_preferences)])

    app = FastAPI()
    install_error_handlers(app)
    app.include_router(api.router)
    app.dependency_overrides[get_session] = session
    monkeypatch.setattr(api, "buyer_context", lambda db, token, lock: (account(db, token), None))
    monkeypatch.setattr(api, "authenticated_buyer", account)
    monkeypatch.setattr(api.shipping, "market_for_buyer", lambda *args: "EU")
    monkeypatch.setattr(api.support, "clock", lambda _: datetime.now(timezone.utc))
    monkeypatch.setattr(buyer_guide_orders, "clock", api.support.clock)
    monkeypatch.setattr(api.support.knowledge, "citations_for", lambda *args: {})
    monkeypatch.setattr(api.guide, "recommendation_result", lambda *args: {})
    monkeypatch.setattr(buyer_guide_orders, "order_results", lambda *args: {})
    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "0")
    with TestClient(app, headers={"Authorization": "Bearer " + "a" * 43}) as client:
        yield client, [f"/buyer/conversations/{key}" for key in (first, second, store)], engine, owner, second
    engine.dispose()


def suggest(client, path, phrase, key=None):
    r = client.post(path + "/messages", headers={"Idempotency-Key": str(uuid4())},
                    json={"client_message_id": key or str(uuid4()), "content": phrase})
    assert r.status_code == 202, r.text
    return path + "/guide-preferences/" + r.json()["data"]["user_message_id"]


def card(client, path):
    return client.get(path + "/messages").json()["data"].get("guide_suggestion")


PANEL = "/buyer/guide/preferences"


def test_confirmed_only_then_cross_chat_recall_and_forget(chats):
    client, (first, _, store), engine, owner, second = chats
    client.put(PANEL, json={"material": "陶瓷", "usage": "居家"})
    url = suggest(client, first, "记住我喜欢 450ml 玻璃杯", "msg-1")
    assert card(client, first) == {"message_id": url.split("/")[-1], "changes": {"material": "玻璃", "capacity_ml": 450},
                                   "previous": {"material": "陶瓷"}}
    assert client.get(PANEL).json()["data"] == {"material": "陶瓷", "usage": "居家"}
    assert client.put(url, json={"action": "accept", "material": "塑料"}).status_code == 422
    assert client.put(url, json={"action": "accept"}, headers={"Authorization": "Bearer " + "b"*43}).status_code == 404
    assert client.put(url.replace(first, store), json={"action": "accept"}).status_code == 409
    assert client.put(url, json={"action": "accept"}).status_code == 200
    assert client.put(url, json={"action": "accept"}).status_code == 409
    assert suggest(client, first, "记住我喜欢 450ml 玻璃杯", "msg-1") == url
    assert card(client, first) is None
    with Session(engine) as db:
        convo = SimpleNamespace(id=second, buyer_account_id=owner, conversation_type="ai_shopping")
        msg = SimpleNamespace(conversation_id=second, content="按我的偏好推荐", created_at=datetime.now(timezone.utc))
        assert guide_memory.load(db, convo, msg, "EU")["preferences"] == {
            "capacity_ml": 450, "material": "玻璃", "usage": "居家"}
    delete = suggest(client, first, "忘掉我的材质偏好")
    assert card(client, first)["changes"] == {"material": None}
    assert client.put(delete, json={"action": "accept"}).status_code == 200
    assert client.get(PANEL).json()["data"] == {"capacity_ml": 450, "usage": "居家"}


def test_dismiss_replay_later_request_and_manual_edit_invalidate(chats):
    client, (first, second, _), *_ = chats
    url = suggest(client, first, "我平时喜欢玻璃杯", "original")
    assert client.put(url, json={"action": "dismiss"}).status_code == 200
    suggest(client, first, "我平时喜欢玻璃杯", "original")
    assert not card(client, first) and not client.get(PANEL).json()["data"]
    old = suggest(client, first, "我常用 350 ml")
    suggest(client, first, "这次换成 400 ml")
    assert not card(client, first)
    assert client.put(old, json={"action": "accept"}).status_code == 409
    pending = suggest(client, first, "我常用 350 ml")
    suggest(client, second, "请记住我喜欢陶瓷杯")
    assert card(client, first) and card(client, second)
    client.put(PANEL, json={"usage": "户外"})
    assert not card(client, first) and not card(client, second)
    assert client.put(pending, json={"action": "accept"}).status_code == 409
    assert client.get(PANEL).json()["data"] == {"usage": "户外"}


@pytest.mark.parametrize("market,ignore,expected", [("EU", False, True), ("US", False, False), ("EU", True, False)])
def test_explicit_use_of_last_summary(chats, market, ignore, expected):
    client, (_, second, _), engine, _, cid = chats
    with engine.begin() as conn:
        brief = {"limit": "20", "currency": "EUR", "material": "玻璃", "category": "杯"}
        if ignore:
            brief["ignore_saved"] = True
        metadata = {"market": market, "guide_state": "succeeded", "guide_brief": brief}
        conn.exec_driver_sql("INSERT INTO conversation_messages(conversation_id, sender_type, visibility, metadata, "
                             "content, created_at) VALUES (?, 'ai', 'buyer', ?, 'recommendation', '2025-01-01')",
                             (cid.hex, json.dumps(metadata)))
    suggest(client, second, "记住刚才的需求")
    assert (card(client, second) or {}).get("changes") == ({"material": "玻璃"} if expected else None)
