"""Bounded, read-only guide review. Never publish an unchecked model fragment."""

import re
from collections.abc import Callable, Generator
from dataclasses import dataclass
from decimal import Decimal
from time import monotonic
from typing import Literal
from unicodedata import normalize

import httpx
from langgraph.graph import END, START, StateGraph
from langgraph.runtime import Runtime
from typing_extensions import TypedDict

from app.services import agent_trace as trace, buyer_stock, guide_memory, store_evidence

CITATION = re.compile(r"\[\s*([0-9]+)\s*\]")
ACTION = re.compile(
    r"已(?:经)?(?:为您|为你|帮您|帮你)?(?:成功)?(?:下单|申请退款|创建(?:了)?(?:待付款)?订单|提交(?:了)?(?:售后|订单)|退款|扣款|支付|锁定库存)"
    r"|(?:订单|工单|退款|付款)(?:已(?:经)?(?:创建|提交|支付|完成|到账)|创建成功|提交成功|支付成功|成功)"
    r"|\b(?:order (?:has been |is )?(?:placed|created)|refund (?:issued|processed))\b", re.I,
)
_PRICE = re.compile(
    rf"(?P<before>{guide_memory.CURRENCY})\s*(?P<value>\d+(?:[.,]\d+)?)"
    rf"|(?<![a-z0-9.])(?P<amount>\d+(?:[.,]\d+)?)\s*(?P<after>{guide_memory.CURRENCY})", re.I,
)
_STOCK = re.compile(
    r"(?P<absent>没有货|无货|缺货|售罄|已售完|暂无库存|没有库存|无库存|out of stock|sold out)"
    r"|有货|现货|有库存|库存充足|in stock", re.I,
)
_UNPRICED = re.compile(r"(?:标价|售价|价格|单价|到手价|现价)\s*(?:为|是|仅|约|[:：])?\s*\d")
_USAGE = re.compile(r"手洗|热水消毒|烘干机|消毒柜|水洗|洗碗机|机洗|微波|冷冻|倒置|防漏|密封圈|碳酸|保温.{0,6}小时|保冷.{0,6}小时")
REASONS = {
    "price_conflict": "标价或币种与候选目录不符。每行只写一个完整商品名及对应目录价格。",
    "stock_conflict": "库存与候选目录不符或泄露了数量。只写对应商品的有货、缺货或待确认。",
    "citation_conflict": "资料编号无效或不属于该商品。只使用本次资料中对应商品的编号。",
    "unsupported_usage": "商品用法缺少原文依据。逐字引用资料中的完整原句并在同一行标注编号，缺少依据就说明无法确认。",
    "action_claim": "本次只提供建议，不能声称已下单、付款、锁库存、申请售后或退款。",
    "too_long": "回答过长。请简短回答。",
}


def unsafe_quote(text):
    text = normalize("NFKC", text)
    return bool(CITATION.search(text) or ACTION.search(text) or buyer_stock.redact_counts(text) != text)


def _compact(value):
    return re.sub(r"[\s*`]+", "", normalize("NFKC", value)).lower()


def _supported(text, product, sources):
    # Require an intact source sentence, not a substring of “不可以…” or an FAQ question.
    claim = CITATION.sub("", text).replace(product.title, "").strip(" -*#>：:，,。！？\t“”\"")
    claim = re.sub(r"^(?:说明书|资料|原文|清洗方法|使用说明)[：:]\s*", "", claim)
    for source in sources:
        body = store_evidence.passage(source)
        sentences = re.split(r"[。！!\n]", body.replace("？", "?").rsplit("?", 1)[-1])
        if claim and any(_compact(claim) == _compact(sentence.strip(" 。！")) for sentence in sentences if sentence.strip()):
            return True
    return False


def check_line(line, rows, hits, focus):
    """Return the first rejection reason and the product focus for the following line."""
    text = normalize("NFKC", line).replace("*", "").replace("`", "").strip()
    clean = _compact(text)
    matches = [row for row in rows if _compact(row[0].title) in clean or
               (row[0].internal_sku and _compact(row[0].internal_sku) in clean)]
    if matches:
        focus = matches[0] if len(matches) == 1 else None
    if ACTION.search(text):
        return "action_claim", focus
    if buyer_stock.redact_counts(text) != text or re.search(r"\|\s*库存(?:量|数量)?\s*\|", text):
        return "stock_conflict", focus
    # A SKU can end with digits right before the price, e.g. “GL450 EUR 16.90”.
    price_text = text
    if focus:
        for label in (focus[0].title, focus[0].internal_sku):
            if label:
                price_text = re.sub(re.escape(label), " ", price_text, flags=re.I)
    if _UNPRICED.search(_PRICE.sub("", price_text)):
        return "price_conflict", focus
    for price in _PRICE.finditer(price_text):
        currency = (price["before"] or price["after"]).upper()
        amount = Decimal((price["value"] or price["amount"]).replace(",", "."))
        if not focus or guide_memory.CURRENCIES.get(currency, currency) != focus[0].currency or amount != focus[0].price_amount:
            return "price_conflict", focus
    for stock in _STOCK.finditer(text):
        expected = "out_of_stock" if stock["absent"] else "in_stock"
        if not focus or buyer_stock.status(focus[3], focus[4]) != expected:
            return "stock_conflict", focus
    sources = []
    if re.search(r"\[\s*\d|【\s*\d", CITATION.sub("", text)):
        return "citation_conflict", focus
    for match in CITATION.finditer(text):
        tag = match[1]
        if len(tag) != 1 or not 1 <= int(tag) <= len(hits) or match[0] not in line or match[0] != f"[{tag}]":
            return "citation_conflict", focus
        source = hits[int(tag) - 1]
        if (focus and source.product_id != focus[0].id) or not any(r[0].id == source.product_id for r in rows):
            return "citation_conflict", focus
        sources.append(source)
    if sources and not focus and (matches or len({s.product_id for s in sources}) > 1):
        return "citation_conflict", focus
    usage = text.replace(focus[0].title, "") if focus else text
    if _USAGE.search(usage) or store_evidence.requirements(usage):
        if not focus or not _supported(text, focus[0], sources):
            return "unsupported_usage", focus
    return None, focus


@dataclass
class Review:
    prompt: list[dict]
    rows: list
    hits: list
    stream: Callable[[list[dict]], Generator[str, None, None]]
    publish: Callable[[str], bool]
    deadline: float
    max_chars: int = 8000
    published: str = ""


class Result(TypedDict, total=False):
    content: str
    issue: str | None
    retried: bool
    stopped: bool
    fallback: bool


def _read(ctx, prompt, retry):
    if monotonic() >= ctx.deadline:
        raise TimeoutError("guide review deadline")
    pending = content = ""
    focus = ctx.rows[0] if len(ctx.rows) == 1 else None
    checkpoint = monotonic()
    stream = ctx.stream(prompt)
    try:
        for delta in stream:
            if monotonic() >= ctx.deadline:
                raise TimeoutError("guide review deadline")
            if delta and not pending and not content and not retry:
                trace.mark("first_delta")
            if len(content) + len(pending) + len(delta) > ctx.max_chars:
                return {"issue": "too_long"}
            pending += delta
            while "\n" in pending:
                line, _, pending = pending.partition("\n")
                issue, focus = check_line(line, ctx.rows, ctx.hits, focus)
                if issue:
                    return {"issue": issue}
                content += line + "\n"
            if monotonic() - checkpoint >= 0.35:
                # Also poll the existing cancellation guard during a long unfinished line.
                if not ctx.publish(content):
                    return {"stopped": True}
                ctx.published = content
                checkpoint = monotonic()
    finally:
        stream.close()
    if not (content + pending).strip():
        raise ValueError("empty model response")
    issue, _ = check_line(pending, ctx.rows, ctx.hits, focus)
    return {"issue": issue} if issue else {"issue": None, "content": content + pending}


def draft(state: Result, runtime: Runtime[Review]):
    ctx = runtime.context
    prompt = ctx.prompt
    if state["retried"]:
        # Only fixed reason codes enter the correction prompt. Never replay the rejected draft.
        prompt = [{"role": "system", "content": REASONS[state["issue"]] + "\n" + prompt[0]["content"]}, *prompt[1:]]
    with trace.span("model") as counts:
        try:
            result = _read(ctx, prompt, state["retried"])
        except (httpx.HTTPError, ValueError, TimeoutError):
            if not state["retried"]:
                raise
            return {"issue": state["issue"]}
        counts["chars"] = len(result.get("content", ""))
    with trace.span("review_answer"):
        if result.get("issue"):
            trace.mark(result["issue"])
    return result


def after_review(state: Result, runtime: Runtime[Review]) -> Literal["retry", "fallback", "finish"]:
    if state.get("stopped") or not state.get("issue"):
        return "finish"
    ctx = runtime.context
    if state["retried"] or ctx.published or monotonic() + 5 >= ctx.deadline:
        return "fallback"
    return "retry"


def retry(state: Result, runtime: Runtime[Review]):
    if not runtime.context.publish(""):
        return {"stopped": True}
    trace.mark("rewrite_answer")
    return {"retried": True}


def fallback(state: Result, runtime: Runtime[Review]):
    trace.mark("safe_answer", "fallback")
    ctx = runtime.context
    if state["issue"] in ("price_conflict", "stock_conflict") and ctx.rows:
        labels = {"in_stock": "有货", "out_of_stock": "缺货", "unknown": "库存待确认"}
        lines = [f"- {p.title} · {p.currency} {p.price_amount:.2f} · {labels[buyer_stock.status(qty, at)]}"
                 for p, _, _, qty, at, _ in ctx.rows[:3]]
        answer = "当前商品目录显示：\n" + "\n".join(lines)
    elif state["issue"] == "action_claim":
        answer = "这条回复仅提供咨询，订单和售后进度请在对应详情页核对。"
    else:
        answer = "现有资料不足以确认这项信息。请补充商品名称或到对应店铺咨询。"
    prefix = ctx.published
    return {"content": prefix + ("\n" if prefix else "") + answer, "fallback": True}


_graph = StateGraph(Result, context_schema=Review)
_graph.add_node("draft", draft)
_graph.add_node("retry", retry)
_graph.add_node("fallback", fallback)
_graph.add_edge(START, "draft")
_graph.add_conditional_edges("draft", after_review, {"retry": "retry", "fallback": "fallback", "finish": END})
_graph.add_conditional_edges("retry", lambda state: END if state.get("stopped") else "draft", [END, "draft"])
_graph.add_edge("fallback", END)
review_graph = _graph.compile()
