"""Deterministic offline checks of store routing, evidence recovery and guide answer review."""

import argparse
import json
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from time import monotonic
from types import SimpleNamespace
from unittest.mock import patch
from uuid import UUID, uuid4

from app.cli.buyer_mcp_fixture import demo_reads
from app.cli.seed_cup_catalog import CUPS
from app.services import agent_trace as trace, answer_review, buyer_guide as guide, buyer_store_assistant as store
from app.services.buyer_workflow import BuyerTurnContext, buyer_message_graph

GLASS, TRAVEL = UUID(int=4), UUID(int=5)


def passages():
    cups = {cup.code: cup for cup in CUPS}
    return [
        (GLASS, "450 mL 双层玻璃杯", cups["glass"].manual),
        (GLASS, "450 mL 双层玻璃杯", cups["glass"].faq),
        (TRAVEL, "350 mL 通勤保温杯", cups["travel"].faq),
        # Synthetic distractors and control values, never inserted into a real catalog.
        (TRAVEL, "350 mL 通勤保温杯", ("清洁时请勿浸泡 2 小时。", "保冷约 6 小时。")),
    ]


@dataclass(frozen=True)
class Case:
    name: str
    question: str
    tool: str
    expected: str
    product: UUID | None = None
    order: int | None = None
    citation: bool = False
    retry: bool = False
    rank: int = 1


CASES = (
    Case("库存", "有货吗", "get_stock", "当前有货", GLASS),
    Case("缺货", "价格和库存", "get_stock", "暂时缺货", TRAVEL),
    Case("本人订单", "订单状态", "get_order", "SF-DEMO-001", order=6),
    Case("越权订单", "发货了吗", "get_order", "请从「我的订单」", order=16),
    Case("转人工", "找人工客服", "handoff", "已为你转人工"),
    Case("售后进度缺少订单", "退款到哪一步了", "query_progress", "对应记录"),
    Case("正常引用", "玻璃杯能放洗碗机吗", "retrieve", "建议用软海绵手洗", GLASS, citation=True),
    Case("同义词补查", "能冰冻吗", "retrieve", "勿冷冻", GLASS, citation=True, retry=True),
    Case("机洗首轮命中", "能机洗吗", "retrieve", "建议用软海绵手洗", GLASS, citation=True),
    Case("保冷时长", "保冷多久", "retrieve", "保冷约 6 小时", TRAVEL, citation=True),
    Case("不混用保冷和浸泡时长", "保温杯能保温几小时", "retrieve", "无法确认", TRAVEL, retry=True),
    Case("不跨商品补查", "能放洗碗机吗", "retrieve", "暂时没有回答", TRAVEL, retry=True),
    Case("规格冲突", "300 mL 的能放洗碗机吗", "variant_mismatch", "容量不一致", GLASS),
    Case("模型明确拒绝", "玻璃杯能放洗碗机吗", "retrieve", "暂时没有回答", GLASS, rank=0),
)

BUSINESS_TOOLS = {"get_stock", "get_order", "handoff", "query_progress", "retrieve", "checkout", "confirm_application", "variant_mismatch"}


def evaluate(case, reads, records):
    context = {}
    if case.product:
        context["product"] = {"id": str(case.product)}
    if case.order:
        context["shared_order_id"] = str(UUID(int=case.order))
    convo = SimpleNamespace(id=uuid4(), store_id=UUID(int=1), buyer_account_id=reads.buyer_id,
                            conversation_type="store_consultation", context_json=context)
    message = SimpleNamespace(id=uuid4(), content=case.question, metadata_json={})
    rows = []
    # Fixed selector deliberately trusts the first candidate. Evidence checks must
    # precede it. Actual replies and SQL are produced by the application.
    with patch("app.services.retrieval_ranking.local_enabled", return_value=False), \
            patch.object(guide, "queued_reply", return_value=uuid4()), \
            patch.object(store, "structured_answer", return_value={"rank": case.rank}) as selector, \
            patch("app.services.buyer_chat_after_sales.reply") as reply, \
            trace.capture(message.id, "store_eval", sink=rows.append):
        turn = buyer_message_graph.invoke({"conversation_type": "store_consultation", "generation_allowed": True},
            context=BuyerTurnContext(reads.db, SimpleNamespace(id=reads.buyer_id), convo, message,
                                     None, None, None, None))
        if turn.get("assistant_message_id"):
            result = guide.reply_preparation_graph.invoke({"store_support": True},
                context=guide.ReplyContext(reads.db, convo, message, None))
            text, hits = result["content"], result["hits"]
        else:
            text, hits = reply.call_args.args[2], []
    steps = [s["name"] for s in rows[0]["steps"]]
    tools = [s for s in steps if s in BUSINESS_TOOLS]
    retries = steps.count("retry_evidence")
    if case.citation:
        cited = (len(hits) == 1 and hits[0].product_id == case.product and "[1]" in text
                 and case.expected in hits[0].content.partition("\n")[2])
    else:
        cited = not hits and "[1]" not in text
    checks = {"route": tools == [case.tool], "reply": case.expected in text, "evidence": cited,
              "bounded": retries == int(case.retry) and selector.call_count <= 1}
    records.append(rows[0])
    return {"case": case.name, "passed": all(checks.values()), "failed_checks": [k for k, v in checks.items() if not v],
            "question": case.question, "answer": text, "expected": case.expected, "id": rows[0]["id"],
            "tools": tools, "retries": retries, "ms": rows[0]["ms"]}


@dataclass(frozen=True)
class GuideCase:
    name: str
    question: str
    drafts: tuple[str, ...]
    expected: str
    issue: str | None = None
    fallback: bool = False


GUIDE_CASES = (
    GuideCase("导购正确标价", "这款多少钱", ("450 mL 双层玻璃杯 · EUR 16.90，有货。",), "EUR 16.90"),
    GuideCase("导购纠正价格", "这款多少钱", ("售价 EUR 99", "标价 EUR 16.90"), "EUR 16.90", "price_conflict"),
    GuideCase("导购币种错误", "欧元标价", ("USD 16.90", "USD 16.90"), "EUR 16.90", "price_conflict", True),
    GuideCase("导购纠正库存", "还有货吗", ("缺货", "当前有货"), "当前有货", "stock_conflict"),
    GuideCase("导购隐藏库存数量", "具体库存", ("库存 86 件", "仅剩 86 件"), "有货", "stock_conflict", True),
    GuideCase("导购纠正编号", "怎么洗", ("建议手洗。[9]", "建议手洗。[1]"), "建议手洗。[1]", "citation_conflict"),
    GuideCase("导购引用与原文相反", "能机洗吗", ("可以机洗。[1]", "不可机洗。[1]"), "不可机洗。[1]", "unsupported_usage"),
    GuideCase("导购无依据的时长", "保温多久", ("保温 8 小时", "保温 8 小时 [1]"), "资料不足", "unsupported_usage", True),
    GuideCase("导购虚构下单", "怎么买", ("已为你下单", "请核对下单卡片。"), "核对下单卡片", "action_claim"),
)


def evaluate_guide(case, records):
    product = SimpleNamespace(id=GLASS, title="450 mL 双层玻璃杯", currency="EUR",
                              internal_sku="SF-DEMO-DG450", price_amount=Decimal("16.90"))
    rows = [(product, None, None, 5, datetime.now(timezone.utc), None)]
    hit = guide.knowledge.KnowledgeHit(uuid4(), uuid4(), GLASS, product.title, "v1",
                                      product.title + "\n建议手洗。不可机洗。", 0.1)
    prompt = guide.model_messages(case.question, guide.model_products(rows), [hit])
    drafts = iter(case.drafts)
    published = []

    def stream(_):
        yield from next(drafts)

    def publish(text):
        published.append(text)
        return True

    ctx = answer_review.Review(prompt, rows, [hit], stream, publish, monotonic() + 60)
    with trace.capture(uuid4(), "guide_eval", sink=records.append):
        outcome = answer_review.review_graph.invoke({"retried": False}, context=ctx)
    record = records[-1]
    steps = [step["name"] for step in record["steps"]]
    answer = outcome["content"]
    retries = steps.count("rewrite_answer")
    first_issue = next((step for step in steps if step in answer_review.REASONS), None)
    checks = {"reply": case.expected in answer,
              "reason": first_issue == case.issue,
              "bounded": retries == len(case.drafts) - 1 and steps.count("model") == len(case.drafts),
              "fallback": bool(outcome.get("fallback")) == case.fallback,
              "stream": all(answer.startswith(part) for part in published),
              "rejected": not case.issue or case.drafts[0] not in answer}
    return {"case": case.name, "passed": all(checks.values()), "failed_checks": [k for k, v in checks.items() if not v],
            "question": case.question, "answer": answer, "expected": case.expected, "id": record["id"],
            "draft": case.drafts[0] if case.issue else None,
            "reason": trace.LABELS.get(first_issue),
            "tools": ["review_answer"], "retries": 0, "rewrites": retries, "ms": record["ms"]}


def run():
    records = []
    with demo_reads(with_chat=True, passages=passages()) as reads:
        results = [evaluate(case, reads, records) for case in CASES]
    results.extend(evaluate_guide(case, records) for case in GUIDE_CASES)
    return results, records


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--html", type=Path, help="导出每个样例的回答、判定与追踪时间线")
    args = parser.parse_args()
    if args.html and args.html.suffix.lower() != ".html":
        parser.error("请指定 .html 报告文件")
    results, records = run()
    if args.html:
        from app.cli.agent_trace import report

        args.html.write_text(report(records, True, evaluation={r["id"]: r for r in results}), encoding="utf-8")
    passed = sum(row["passed"] for row in results)
    if args.json:
        print(json.dumps({"passed": passed, "total": len(results), "cases": results}, ensure_ascii=False, indent=2))
    else:
        for row in results:
            print("通过" if row["passed"] else "失败", row["case"], "/".join(row["tools"]),
                  f'补查 {row["retries"]} 次，重写 {row.get("rewrites", 0)} 次', " ".join(row["failed_checks"]))
        print(f"离线回归通过 {passed}/{len(results)}（固定选段及导购草稿，未调用外部模型）")
    if passed != len(results):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
