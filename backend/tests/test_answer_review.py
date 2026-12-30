"""Review uses real graph transitions, with no model or warehouse access."""
import json
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from time import monotonic
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import httpx
import pytest

from app.services import agent_trace, answer_review as review, buyer_guide as guide, buyer_store_assistant as store


@pytest.fixture
def catalog():
    def row(title, sku, price, stock):
        product = SimpleNamespace(id=uuid4(), title=title, currency="EUR", price_amount=Decimal(price), internal_sku=sku)
        return product, None, None, stock, datetime.now(timezone.utc), None

    rows = [row("450 mL 双层玻璃杯", "GL450", "16.90", 22), row("陶瓷杯", "CM420", "12.90", 0)]
    hits = [guide.knowledge.KnowledgeHit(uuid4(), uuid4(), p.id, p.title, "v1", p.title + "\n" + body, 0.1)
            for (p, *_), body in zip(rows, ["可以机洗吗？不可机洗。", "可以机洗。"])]
    return rows, hits


@pytest.mark.parametrize("line,reason", [
    ("**GL450** 标价 €16.90，有货。", None),
    ("GL450 标价 EUR 12.90。", "price_conflict"),
    ("GL450 售价 99", "price_conflict"),
    ("GL450 售价 16.90 美元", "price_conflict"),
    ("陶瓷杯暂时缺货", None),
    ("陶瓷杯当前有货", "stock_conflict"),
    ("GL450 库存 **22** 件", "stock_conflict"),
    ("GL450：[2]", "citation_conflict"),
    ("不存在的资料 [0]", "citation_conflict"),
    ("不存在的资料 [10]", "citation_conflict"),
    ("不存在的资料 [1, 2]", "citation_conflict"),
    ("可以机洗。[1]", "unsupported_usage"),
    ("不可机洗。", "unsupported_usage"),
    ("不可机洗。[1]", None),
    ("已帮你提交售后", "action_claim"),
    ("已为你申请退款", "action_claim"),
    ("订单已创建", "action_claim"),
    ("| 商品 | 库存 |", "stock_conflict"),
    ("已为你创建待付款订单", "action_claim"),
])
def test_catalog_and_evidence_checks(catalog, line, reason):
    rows, hits = catalog
    assert review.check_line(line, rows, hits, rows[0])[0] == reason


def run(catalog, streams, *, publish=None, deadline=60):
    rows, hits = catalog
    prompts, snapshots = [], []

    def stream(prompt):
        prompts.append(prompt)
        for item in streams[len(prompts) - 1]:
            if isinstance(item, Exception):
                raise item
            yield item

    def save(text):
        snapshots.append(text)
        return publish(text) if publish else True

    ctx = review.Review(guide.model_messages("这款有货吗", guide.model_products(rows), hits),
                        rows, hits, stream, save, monotonic() + deadline)
    return review.review_graph.invoke({"retried": False}, context=ctx), prompts, snapshots


def test_only_reason_is_used_for_revision_and_no_raw_draft_in_trace(catalog):
    logs = []
    with agent_trace.capture(uuid4(), "guide_eval", sink=logs.append):
        result, prompts, snapshots = run(catalog, [["私密错误草稿 GL450 EUR ", "12", ".90"], ["GL450 €16.90"]])
    assert result["content"] == "GL450 €16.90" and len(prompts) == 2 and result["retried"]
    assert all(result["content"].startswith(s) for s in snapshots)
    assert prompts[1][1] == prompts[0][1] and "标价或币种" in prompts[1][0]["content"]
    assert "私密错误草稿" not in json.dumps([logs, prompts], ensure_ascii=False)
    steps = [s["name"] for s in logs[0]["steps"]]
    assert steps.count("model") == steps.count("review_answer") == 2
    assert steps.count("rewrite_answer") == 1


def test_slow_stream_retains_only_reviewed_prefix(monkeypatch, catalog):
    ticks = iter(range(1000))
    monkeypatch.setattr(review, "monotonic", lambda: next(ticks))
    result, prompts, snapshots = run(catalog, [["GL450 有货。\n", "库存", " 22 件。\n", "不应继续读取"]])
    assert len(prompts) == 1 and result["fallback"]
    assert snapshots[0] == "GL450 有货。\n"
    assert all(result["content"].startswith(s) for s in snapshots)
    assert "22 件" not in result["content"] and "不应继续读取" not in result["content"]


def test_expired_task_does_not_start_model(catalog):
    with pytest.raises(TimeoutError):
        run(catalog, [], deadline=-1)


def test_cancel_prevents_retry_and_deadline_skips_retry(catalog):
    stopped, calls, _ = run(catalog, [["已为你下单"]], publish=lambda _: False)
    assert stopped["stopped"] and len(calls) == 1 and "content" not in stopped
    limited, calls, _ = run(catalog, [["已为你下单"]], deadline=3)
    assert limited["fallback"] and len(calls) == 1 and "已为你下单" not in limited["content"]


def test_rewrite_failure_does_not_publish_rejected_draft(catalog):
    result, prompts, snapshots = run(catalog, [["GL450 售价 USD 1"], ["USD 999", httpx.ReadTimeout("private")]])
    assert len(prompts) == 2 and result["fallback"]
    assert "EUR 16.90" in result["content"]
    assert "USD" not in str(snapshots) + result["content"] and "private" not in str(result)


@pytest.mark.parametrize("body", ["已为你下单", "库存为 22 件", "请参考其他资料 [2]"])
def test_store_rejects_unsafe_quoted_material(body):
    text, hits, action = store.quoted_answer(SimpleNamespace(content="商品说明\n" + body))
    assert not hits and action is None and "转人工" in text and body not in text


def test_generate_persists_only_corrected_text_and_matching_product(catalog, monkeypatch):
    rows, hits = catalog
    factory = MagicMock()
    read = factory.return_value.__enter__.return_value
    message = SimpleNamespace(id=uuid4(), content="这款的价格？")
    reply = SimpleNamespace(id=uuid4(), conversation_id=uuid4(), metadata_json={
        "guide_state": "running", "reply_to": str(message.id), "market": "EU",
        "deadline": (datetime.now(timezone.utc) + timedelta(minutes=1)).isoformat(),
    })
    read.get_one.side_effect = [reply, SimpleNamespace(conversation_type="ai_shopping")]
    read.scalar.return_value = message
    monkeypatch.setattr(guide, "get_session_factory", lambda: factory)
    monkeypatch.setattr(guide.reply_preparation_graph, "invoke", lambda *a, **kw: {
        "prompt": guide.model_messages(message.content, guide.model_products(rows), hits),
        "hits": hits, "budget": None, "candidates": rows,
    })
    drafts = iter(["GL450 EUR 999 [2]", "GL450 EUR 16.90\n不可机洗。[1]"])
    monkeypatch.setattr(guide, "model_deltas", lambda prompt: (word for word in next(drafts)))
    writes = []
    monkeypatch.setattr(guide, "store_progress", lambda *a, **kw: writes.append((a, kw)) or True)
    guide._generate(reply.id)
    assert "999" not in str([args[1] for args, _ in writes])
    args, kwargs = writes[-1]
    assert args == (reply.id, "GL450 EUR 16.90\n不可机洗。[1]", "succeeded")
    assert kwargs["product_ids"] == [rows[0][0].id] and kwargs["hits"][0] == hits[0]
