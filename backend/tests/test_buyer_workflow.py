import json
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest

from app.core.api_errors import ApiError
from app.services import buyer_guide as guide, buyer_support as support
from app.services import buyer_chat_after_sales, buyer_guide_orders


@pytest.mark.parametrize(
    ("conversation_type", "question", "human_active", "handled", "actions"),
    [
        ("ai_shopping", "推荐个保温杯", False, False, ["queue"]),
        ("ai_shopping", "帮我下单 1 件 ABC", False, False, ["purchase"]),
        ("store_consultation", "这个杯子可以进洗碗机吗？", False, False, ["after_sales", "queue"]),
        ("store_consultation", "确认申请", False, True, ["after_sales"]),
        ("store_consultation", "我想问一下订单", True, False, ["after_sales"]),
    ],
)
def test_send_buyer_uses_graph_for_existing_flows(monkeypatch, conversation_type, question, human_active, handled, actions):
    executed = []
    reply_id = uuid4()
    order = object()
    context = SimpleNamespace(
        product_id=None, confirmed_bundle=[], shared_order_id=uuid4(),
        model_dump=lambda **_: {"shared_order_id": str(order_id), "after_sales_confirmation": str(confirm_id)},
    )
    order_id, confirm_id = context.shared_order_id, uuid4()
    payload = SimpleNamespace(attachments=[], content=question, client_message_id="m1", browse_country="US",
                              context=context if question == "确认申请" else None)
    convo = SimpleNamespace(id=uuid4(), conversation_type=conversation_type, status="active",
                            store_id=uuid4() if conversation_type == "store_consultation" else None)
    db, buyer = object(), SimpleNamespace(id=uuid4())
    message = SimpleNamespace(id=uuid4(), content=question, created_at=1, metadata_json={})
    monkeypatch.setenv("DEEPSEEK_API_KEY", "offline-fixture")
    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "1")
    monkeypatch.setenv("SELLERFLOW_STORE_AI_ENABLED", "1")
    monkeypatch.setattr(support, "record_chat", lambda *_args, **_kwargs: message)
    monkeypatch.setattr(support, "sync_human_service", lambda *_: (
        SimpleNamespace(status="waiting_buyer", last_reply_at=None) if human_active else None))
    monkeypatch.setattr(buyer_chat_after_sales, "shared_order", lambda *_: SimpleNamespace(id=order_id, row=order))

    def after_sales(session, actor, current, text, shared, confirmation, *, human_active):
        assert (session, actor, current, text) == (db, buyer, convo, question)
        if handled:
            assert shared.row is order and confirmation == str(confirm_id)
        assert human_active == (actions == ["after_sales"] and not handled)
        executed.append("after_sales")
        return handled

    def queue(session, actor, current, item, country):
        assert (session, actor, current, item, country) == (db, buyer, convo, message, "US")
        executed.append("queue")
        return reply_id

    def purchase(session, actor, current, item, requested):
        assert (session, actor, current, item) == (db, buyer, convo, message)
        assert requested == "1 件 ABC"
        executed.append("purchase")

    monkeypatch.setattr(buyer_chat_after_sales, "handle", after_sales)
    monkeypatch.setattr(guide, "queued_reply", queue)
    monkeypatch.setattr(buyer_guide_orders, "prepare", purchase)
    result = support.send_buyer(db, buyer, convo, payload)
    if handled:
        assert support.send_buyer(db, buyer, convo, payload) == result
    assert executed == actions
    assert result["assistant_message_id"] == (str(reply_id) if "queue" in actions else None)
    assert result["generation_available"] is ("queue" in actions)


def test_graph_does_not_swallow_business_rejections(monkeypatch):
    rejection = ApiError(409, "STATE_CONFLICT", "草稿已变化")

    def reject(*_args, **_kwargs):
        raise rejection

    monkeypatch.setattr(buyer_chat_after_sales, "handle", reject)
    from app.services.buyer_workflow import BuyerTurnContext, buyer_message_graph

    with pytest.raises(ApiError) as error:
        buyer_message_graph.invoke({"conversation_type": "store_consultation", "generation_allowed": True},
                                   context=BuyerTurnContext(None, None, None, SimpleNamespace(content="确认申请"),
                                                            None, None, None, str(uuid4())))
    assert error.value is rejection


def test_reply_preparation_keeps_separate_guide_and_store_paths(monkeypatch):
    db, convo, message = object(), object(), SimpleNamespace(content="这款杯子可以机洗吗？")
    context = guide.ReplyContext(db, convo, message, "US")
    monkeypatch.setattr(guide.guide_memory, "load", lambda *_: {"preferences": {}, "references": None})
    monkeypatch.setattr(guide, "guide_candidates", lambda *_: (["catalog"], (), None))
    monkeypatch.setattr(guide, "model_products", lambda products: products)
    monkeypatch.setattr(guide.store_assistant, "resolve", lambda *_: ("转接店铺客服", [], "需要核对"))

    prepared = guide.reply_preparation_graph.invoke({"store_support": False}, context=context)
    assert prepared["candidates"] == ["catalog"]
    assert prepared["prompt"][1] == {"role": "user", "content": message.content}
    prepared = guide.reply_preparation_graph.invoke({"store_support": True}, context=context)
    assert prepared["content"] == "转接店铺客服" and prepared["handoff_reason"] == "需要核对"
    assert "prompt" not in prepared


def test_empty_budget_branch_finishes_without_prompt(monkeypatch):
    context = guide.ReplyContext(object(), object(), SimpleNamespace(content="100 元以内呢"), "US")
    monkeypatch.setattr(guide.guide_memory, "load", lambda *_: {"preferences": {}, "references": None})
    monkeypatch.setattr(guide, "guide_candidates", lambda *_: ([], (), (Decimal(100), "CNY")))
    prepared = guide.reply_preparation_graph.invoke({"store_support": False}, context=context)
    assert "100 CNY" in prepared["budget_fallback"]
    assert "prompt" not in prepared


def test_store_after_sales_graph_persists_draft_then_confirms_once(monkeypatch):
    sales = buyer_chat_after_sales
    db, buyer = object(), object()
    order = SimpleNamespace(id=uuid4(), order_no="SF-test")
    line = SimpleNamespace(id=uuid4(), product_snapshot={"title": "玻璃杯"})
    convo = SimpleNamespace(id=uuid4(), context_json={})
    replies, writes = [], []
    case_id = str(uuid4())
    monkeypatch.setattr(sales, "reply", lambda _db, _convo, text, **metadata: replies.append((text, metadata)))
    monkeypatch.setattr(sales, "order_items", lambda *_: [line])
    monkeypatch.setattr(sales, "shared_order", lambda *_: order)
    monkeypatch.setattr(support, "case_eligibility", lambda *_: {"items": [{"order_item_id": str(line.id), "options": [
        {"issue_type": "refund", "requested_resolutions": ["refund"], "max_quantity": 2},
    ]}]})

    def create_case(session, actor, payload, *, conversation_id):
        assert (session, actor, conversation_id) == (db, buyer, convo.id)
        writes.append(payload)
        return {"id": case_id, "ticket_no": "AFS-test"}

    monkeypatch.setattr(support, "create_case", create_case)
    assert sales.handle(db, buyer, convo, "仅退款", order, None)
    assert "申请数量" in replies[-1][0]
    assert sales.handle(db, buyer, convo, "1 件", None, None)
    assert "售后原因" in replies[-1][0]
    assert sales.handle(db, buyer, convo, "收到时有裂痕", None, None)
    token = replies[-1][1]["confirmation"]
    assert not writes
    convo.context_json = json.loads(json.dumps(convo.context_json))
    assert convo.context_json["after_sales_draft"]["checkpoint"]["interrupt_id"]
    assert sales.handle(db, buyer, convo, "取消申请", None, token)
    assert not writes and convo.context_json["after_sales_draft"] is None
    assert sales.handle(db, buyer, convo, "仅退款", order, None)
    assert sales.handle(db, buyer, convo, "1 件", None, None)
    assert sales.handle(db, buyer, convo, "收到时有裂痕", None, None)
    with pytest.raises(ApiError, match="售后申请摘要已变化"):
        sales.handle(db, buyer, convo, "取消申请", None, token)
    token = replies[-1][1]["confirmation"]
    convo.context_json = json.loads(json.dumps(convo.context_json))
    with pytest.raises(ApiError, match="售后申请摘要已变化"):
        sales.handle(db, buyer, convo, "确认申请", None, str(uuid4()))
    with pytest.raises(ApiError, match="人工接待"):
        sales.handle(db, buyer, convo, "确认申请", None, token, human_active=True)
    assert sales.handle(db, buyer, convo, "确认申请", None, token)
    assert len(writes) == 1 and writes[0].order_item_id == line.id and writes[0].quantity == 1
    assert convo.context_json["recent_after_sales_id"] == case_id
    with pytest.raises(ApiError, match="售后申请摘要已变化"):
        sales.handle(db, buyer, convo, "确认申请", None, token)
    assert len(writes) == 1


def test_store_after_sales_progress_uses_lookup_without_touching_draft(monkeypatch):
    sales = buyer_chat_after_sales
    convo = SimpleNamespace(context_json={"after_sales_draft": {"quantity": 1}})
    case = SimpleNamespace(id=uuid4())
    replies = []
    monkeypatch.setattr(sales.store_assistant, "order_case", lambda *_: case)
    monkeypatch.setattr(sales.store_assistant, "status_reply", lambda *_: "店铺处理中")
    monkeypatch.setattr(sales, "reply", lambda _db, _convo, text, **meta: replies.append((text, meta)))
    assert sales.handle(object(), object(), convo, "退款进度到哪了？", None, None)
    assert replies == [("店铺处理中", {"ticket_id": case.id})]
    assert convo.context_json["after_sales_draft"] == {"quantity": 1}


def provider_stream(chunks, finish=True):
    def frame(delta, reason=None):
        payload = {"id": "test-reply", "object": "chat.completion.chunk", "created": 0, "model": "test",
                   "choices": [{"index": 0, "delta": delta, "finish_reason": reason}]}
        return "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"

    content = "".join(frame(chunk) for chunk in chunks)
    return content + (frame({}, "stop") + "data: [DONE]\n\n" if finish else "")


@pytest.mark.parametrize("status,finished", [(200, True), (200, False), (402, False)])
def test_langchain_deepseek_stream_protocol(monkeypatch, status, finished):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "offline-test-key")
    original_model = guide.ChatDeepSeek
    requests = []

    def respond(request):
        requests.append(request)
        if status != 200:
            return httpx.Response(status, json={"error": {"message": "no balance"}})
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, text=provider_stream([
            {"role": "assistant", "reasoning_content": "内部推理"}, {"content": "推荐"}, {"content": "保温杯"},
        ], finish=finished))

    with httpx.Client(transport=httpx.MockTransport(respond)) as mock_client:
        monkeypatch.setattr(guide, "ChatDeepSeek", lambda **kwargs: original_model(**{**kwargs, "http_client": mock_client}))
        messages = [{"role": "system", "content": "你是导购"}, {"role": "user", "content": "推荐商品"}]
        if status != 200:
            with pytest.raises(httpx.HTTPStatusError) as error:
                list(guide.model_deltas(messages))
            assert error.value.response.status_code == status
        elif not finished:
            with pytest.raises(ValueError, match="stream ended early"):
                list(guide.model_deltas(messages))
        else:
            assert list(guide.model_deltas(messages)) == ["推荐", "保温杯"]
    assert len(requests) == 1 and requests[0].url.path == "/chat/completions"
    body = json.loads(requests[0].content)
    assert body["stream"] is True and body["thinking"] == {"type": "disabled"}
    assert [item["content"] for item in body["messages"]] == ["你是导购", "推荐商品"]
