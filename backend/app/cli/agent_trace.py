"""Inspect local buyer traces, or replay offline examples without app credentials."""

import argparse
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from uuid import UUID, uuid4

from app.services import agent_trace as trace


def examples():
    from app.cli.buyer_mcp_fixture import demo_reads
    from app.services import buyer_chat_after_sales as sales, buyer_guide as guide, buyer_store_assistant as store
    from app.services.buyer_workflow import BuyerTurnContext, buyer_message_graph

    records = []
    with demo_reads(with_chat=True) as reads, patch.object(guide, "queued_reply", side_effect=lambda *_: uuid4()), \
            patch.object(sales, "reply"), patch.object(store, "structured_answer", side_effect=ValueError("offline")):
        for question, context in [
            ("它有货吗", None),
            ("这款有货吗", {"product": {"id": str(UUID(int=4))}}),
            ("订单状态", {"shared_order_id": str(UUID(int=16))}),
            ("退款进度", {}),
            ("转人工", {}),
            ("玻璃杯清洗", {}),
        ]:
            shop = context is not None
            kind = "store_consultation" if shop else "ai_shopping"
            convo = SimpleNamespace(id=uuid4(), store_id=UUID(int=1) if shop else None, context_json=context,
                                    buyer_account_id=reads.buyer_id, conversation_type=kind)
            message = SimpleNamespace(id=uuid4(), content=question, conversation_id=convo.id,
                                      created_at=datetime.now(timezone.utc), metadata_json={})
            with trace.capture(message.id, "store" if shop else "guide", sink=records.append):
                turn = buyer_message_graph.invoke({"conversation_type": kind, "generation_allowed": True},
                    context=BuyerTurnContext(reads.db, SimpleNamespace(id=reads.buyer_id), convo, message,
                                             None, None, None, None))
            if turn.get("assistant_message_id"):
                with trace.capture(message.id, "generate", sink=records.append):
                    guide.reply_preparation_graph.invoke({"store_support": shop},
                        context=guide.ReplyContext(reads.db, convo, message, None if shop else "EU"))
    return records


def recent(path):
    with path.open("rb") as stream:
        size = stream.seek(0, os.SEEK_END)
        stream.seek(max(0, size - 4 * 1024 * 1024))
        for line in stream:
            try:
                row = json.loads(line)
                if isinstance(row, dict) and isinstance(row.get("steps"), list) and isinstance(row.get("id"), str):
                    yield row
            except (ValueError, RecursionError):
                continue


def report(records, demo, *, evaluation=None):
    # Escape '<' even in local files so malformed records cannot close the script tag.
    data = json.dumps(dict(rows=records, demo=demo, labels=trace.LABELS, counters=trace.COUNTERS,
                           evaluation=evaluation)).replace("<", r"\u003c")
    return Path(__file__).with_name("agent_trace.html").read_text(encoding="utf-8").replace("__TRACE_DATA__", data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--demo", action="store_true")
    parser.add_argument("--file", type=Path, default=os.getenv("SELLERFLOW_TRACE_FILE"))
    parser.add_argument("--html", type=Path)
    args = parser.parse_args()
    if not args.demo and not args.file:
        parser.error("请指定 --file 或使用 --demo")
    if args.html and args.html.suffix.lower() != ".html":
        parser.error("请使用 .html 报告文件名")
    try:
        records = examples() if args.demo else list(recent(args.file))[-300:]
        if not records:
            parser.error("没有记录，请先发送一条消息")
        if args.html:
            args.html.write_text(report(records, args.demo), encoding="utf-8")
            print(args.html.resolve())
        else:
            for row in records:
                steps = " → ".join(trace.LABELS.get(s["name"], "?") for s in row["steps"])
                print(row["id"], trace.LABELS[row["phase"]], row["status"], row["ms"], "ms", steps)
    except OSError as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
