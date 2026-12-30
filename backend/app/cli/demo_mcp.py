"""Run two offline LangGraph workflows against a real MCP stdio subprocess."""

import argparse
import asyncio
import sys
from contextlib import asynccontextmanager
from typing import TypedDict

from langgraph.graph import END, START, StateGraph
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from app.services.buyer_store_assistant import ORDER_STATES, REFUND_STATES, TICKET_STATES


@asynccontextmanager
async def demo_client():
    params = StdioServerParameters(command=sys.executable, args=["-m", "app.cli.buyer_mcp", "--demo"])
    async with stdio_client(params) as (read, write), ClientSession(read, write) as session:
        await session.initialize()
        yield session


class State(TypedDict, total=False):
    query: str
    order_no: str
    products: list[dict]
    stock: str
    status: str
    case_status: str | None
    refund_status: str | None
    return_status: str | None
    error: str


def workflow(client: ClientSession):
    async def call(tool, **kwargs):
        result = await client.call_tool(tool, kwargs)
        if result.isError:
            return {"error": result.content[0].text}
        if not result.structuredContent or result.structuredContent.get("demo") is not True:
            return {"error": "未收到演示数据。"}
        return result.structuredContent

    async def search(state):
        return await call("search_products", query=state["query"])

    async def stock(state):
        return await call("get_stock", product_id=state["products"][0]["product_id"])

    async def order(state):
        return await call("get_order", order_no=state["order_no"])

    async def after_sales(state):
        return await call("get_after_sales", order_no=state["order_no"])

    graph = StateGraph(State)
    graph.add_node("search_products", search)
    graph.add_node("get_stock", stock)
    graph.add_node("get_order", order)
    graph.add_node("get_after_sales", after_sales)
    graph.add_conditional_edges(START, lambda s: "get_order" if s.get("order_no") else "search_products")
    graph.add_conditional_edges("search_products", lambda s: "get_stock" if len(s.get("products", [])) == 1 else END)
    graph.add_conditional_edges("get_order", lambda s: "get_after_sales" if s.get("status") == "after_sales" else END)
    graph.add_edge("get_stock", END)
    graph.add_edge("get_after_sales", END)
    return graph.compile()


async def demo(query, order_no):
    async with demo_client() as client:
        print("模拟买家 · MCP 工具", ", ".join(t.name for t in (await client.list_tools()).tools))
        graph = workflow(client)
        result = await graph.ainvoke({"query": query})
        if "error" in result:
            print(result["error"])
        elif "stock" in result:
            label = {"in_stock": "有货", "out_of_stock": "缺货", "unknown": "库存待确认"}
            print("商品查询 → 库存查询", result["products"][0]["title"], label[result["stock"]])
        elif result["products"]:
            print("请细化关键词", "、".join(p["title"] for p in result["products"]))
        else:
            print("没有找到匹配商品。")
        order = await graph.ainvoke({"order_no": order_no})
        if "error" in order:
            print(order["error"])
        elif "case_status" in order:
            case = TICKET_STATES.get(order["case_status"], "暂无记录")
            refund = REFUND_STATES.get(order["refund_status"], "暂无记录")
            print(f"订单查询 → 售后进度 {order_no} · 工单{case} · 模拟退款{refund}")
        else:
            print("订单查询", order_no, ORDER_STATES.get(order["status"], "待核对"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--query", default="玻璃杯")
    parser.add_argument("--order-no", default="SF-DEMO-001")
    options = parser.parse_args()
    asyncio.run(demo(options.query, options.order_no))
