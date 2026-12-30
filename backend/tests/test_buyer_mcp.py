import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import UUID

import pytest

from app.cli import buyer_mcp, demo_mcp
from app.cli.buyer_mcp_fixture import demo_reads
from app.core.api_errors import ApiError, unauthorized
from app.services import auth, buyer_store_assistant


def test_mcp_stdio_tools_and_graph():
    async def check():
        async with demo_mcp.demo_client() as client:
            tools = (await client.list_tools()).tools
            assert {t.name for t in tools} == {"search_products", "get_stock", "get_order", "get_after_sales"}
            for tool in tools:
                assert tool.annotations.readOnlyHint and not tool.annotations.destructiveHint
                assert tool.inputSchema["additionalProperties"] is False
                assert set(tool.inputSchema["properties"]) <= {"query", "limit", "product_id", "order_no"}

            graph = demo_mcp.workflow(client)
            one = await graph.ainvoke({"query": "玻璃杯"})
            assert one["stock"] == "in_stock" and len(one["products"]) == 1
            assert "stock" not in await graph.ainvoke({"query": "杯"})
            assert (await graph.ainvoke({"query": "不存在"}))["products"] == []
            case = await graph.ainvoke({"order_no": "SF-DEMO-001"})
            assert case["case_status"] == "processing" and case["refund_status"] == "pending"
            assert "case_status" not in await graph.ainvoke({"order_no": "SF-DEMO-003"})
            blocked = await graph.ainvoke({"order_no": "SF-DEMO-002"})
            assert "error" in blocked and "status" not in blocked and "case_status" not in blocked

            for name in ("get_order", "get_after_sales"):
                other = await client.call_tool(name, {"order_no": "SF-DEMO-002"})
                missing = await client.call_tool(name, {"order_no": "SF-DEMO-404"})
                assert other.isError and missing.isError and other.content == missing.content
                spoofed = await client.call_tool(name, {"order_no": "SF-DEMO-001", "buyer_id": "forged"})
                assert spoofed.isError and "forged" not in spoofed.content[0].text
            assert (await client.call_tool("create_order", {})).isError

    asyncio.run(asyncio.wait_for(check(), timeout=30))


def test_read_scope_snapshots_and_redaction():
    with demo_reads() as reads:
        assert len(reads.search_products("杯")["products"]) == 2
        assert reads.search_products("%")["products"] == []
        stock = reads.get_stock(UUID(int=4))
        assert stock["stock"] == "in_stock" and stock["price"]["currency"] == "EUR"
        assert set(stock) == {"shop", "title", "price", "product_id", "stock"}
        assert reads.get_stock(UUID(int=5))["stock"] == "out_of_stock"
        for hidden in (10, 11):
            with pytest.raises(ApiError, match="商品不可用"):
                reads.get_stock(UUID(int=hidden))
        assert reads.get_after_sales("SF-DEMO-003")["case_status"] is None
        assert set(reads.get_order("SF-DEMO-001")) == {"order_no", "status", "simulated"}


def test_store_assistant_uses_conversation_scope():
    with demo_reads() as reads:
        convo = SimpleNamespace(store_id=UUID(int=1), buyer_account_id=reads.buyer_id,
                                context_json={"shared_order_id": str(UUID(int=6)),
                                              "product": {"id": str(UUID(int=4))}})
        msg = SimpleNamespace(content="订单状态")
        assert "SF-DEMO-001" in buyer_store_assistant.resolve(reads.db, convo, msg)[0]
        convo.store_id = UUID(int=2)
        assert "SF-DEMO-001" not in buyer_store_assistant.resolve(reads.db, convo, msg)[0]
        msg.content = "多少钱，有货吗"
        assert "未在本店上架" in buyer_store_assistant.resolve(reads.db, convo, msg)[0]
        convo.store_id = UUID(int=1)
        assert "EUR 18.50，当前有货" in buyer_store_assistant.resolve(reads.db, convo, msg)[0]


@pytest.mark.parametrize("args", [{"query": "  "}, {"query": "x" * 81}, {"query": "杯", "limit": True},
                                  {"query": "杯", "limit": 9}, {"query": "杯", "market": "US"}])
def test_reject_invalid_arguments(args):
    assert buyer_mcp.execute("search_products", args, demo=True).isError


def test_live_requires_session_and_never_falls_back(monkeypatch):
    monkeypatch.delenv("SELLERFLOW_BUYER_TOKEN", raising=False)
    args = {"order_no": "SF-DEMO-001"}
    assert buyer_mcp.execute("get_order", args, demo=False).isError
    monkeypatch.setenv("SELLERFLOW_BUYER_TOKEN", "T" * 43)
    factory = MagicMock()
    monkeypatch.setattr(buyer_mcp, "get_session_factory", lambda: factory)
    db = factory.return_value.__enter__.return_value
    buyer = SimpleNamespace(id=UUID(int=8))
    check = MagicMock(side_effect=[(buyer, None), unauthorized(), RuntimeError("private-data")])
    monkeypatch.setattr(auth, "buyer_context", check)
    monkeypatch.setattr(buyer_mcp.buyer_shipping, "market_for_buyer", lambda *_: None)
    assert "收货地址" in buyer_mcp.execute("search_products", {"query": "杯"}, demo=False).content[0].text
    assert "READ ONLY" in str(db.execute.call_args_list[0].args[0])
    assert "登录" in buyer_mcp.execute("get_order", args, demo=False).content[0].text
    failed = buyer_mcp.execute("get_order", args, demo=False)
    assert failed.isError and "private-data" not in failed.content[0].text
    assert check.call_count == 3
    check.assert_called_with(db, "T" * 43, read_only=True)


def test_disabled_account_denied_without_writing():
    db = MagicMock()
    session = SimpleNamespace(revoked_at=None)
    db.execute.return_value.one_or_none.return_value = (session, SimpleNamespace(status="disabled"))
    with pytest.raises(ApiError) as exc:
        auth.buyer_context(db, "T" * 43, read_only=True)
    assert exc.value.status == 401 and session.revoked_at is None
    db.commit.assert_not_called()


def test_audit_records_scope_without_values(caplog):
    import json

    with caplog.at_level("INFO", logger=buyer_mcp.audit.name):
        buyer_mcp.execute("get_order", {"order_no": "SF-DEMO-001"}, demo=True)
        buyer_mcp.execute("search_products", {"query": "私人查询"}, demo=True)
    event = json.loads(caplog.records[0].message)
    assert event["stores"] == [str(UUID(int=1))]
    assert event["result"] == "ok" and event["buyer_ref"]
    assert "SF-DEMO-001" not in caplog.text and "私人查询" not in caplog.text
