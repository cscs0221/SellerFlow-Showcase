import re
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

import sqlalchemy as sa
from langgraph.graph import END, START, StateGraph
from langgraph.runtime import Runtime
from sqlalchemy.orm import Session
from typing_extensions import TypedDict

from app.core.api_errors import forbidden
from app.models.accounts import BuyerAccount
from app.models.commerce import SalesOrder
from app.models.conversations import Conversation
from app.schemas.buyer import CaseCreate
from app.services import agent_trace as trace, buyer_approval
from app.services import buyer_store_assistant as store_assistant
from app.services.buyer_checkout import order_items
from app.services.buyer_common import conflict, missing, paginate


RETURN = re.compile(r"退货\s*(?:并|再|和)?\s*退款|退货退钱|退货")
REFUND = re.compile(r"仅退款|只退款|退款|退钱")
PROGRESS = re.compile(r"进度|状态|到哪|怎么样|处理到|何时|什么时候|是否到账|到账了吗")
QUANTITY = re.compile(r"(?:数量[：:\s]*)?([0-9]{1,6})\s*(?:件|个|只|条|套)|^([0-9]{1,6})$")
REASON = re.compile(r"(?:原因|理由)(?:是|[：:=])\s*(.+)$")
LABELS = {"refund": "仅退款", "return_refund": "退货退款"}


def scoped_orders(buyer, convo):
    if convo.conversation_type != "store_consultation" or not convo.store_id:
        raise forbidden("只可在店铺咨询中发送该店铺的订单")
    return sa.select(SalesOrder).where(SalesOrder.buyer_account_id == buyer.id,
                                       SalesOrder.store_id == convo.store_id)


def shared_order(db, buyer, convo, order_id):
    order = db.scalar(scoped_orders(buyer, convo).where(SalesOrder.id == order_id))
    if order is None:
        raise missing("只能发送本人在当前店铺购买的订单")
    return order


def order_view(order):
    return {"id": str(order.id), "order_no": order.order_no, "status": order.status,
            "created_at": order.created_at.isoformat()}


def shareable_orders(db, buyer, convo, page):
    query = scoped_orders(buyer, convo).order_by(SalesOrder.created_at.desc(), SalesOrder.id.desc())
    return paginate(db, query, page, 20, order_view)


def reply(db, convo, text, *, ticket_id=None, confirmation=None):
    from app.services.buyer_support import record_chat

    metadata = {}
    if ticket_id:
        metadata["after_sales_ticket_id"] = str(ticket_id)
    if confirmation:
        metadata["after_sales_confirmation"] = confirmation
    record_chat(db, convo, actor_type="ai", actor_id=None, content=text, client_id=None, context=metadata)


def set_context(convo, **updates):
    convo.context_json = {**convo.context_json, **updates}


class AfterSalesTurn(TypedDict, total=False):
    text: str
    command: str
    draft: dict
    resolution: str | None
    handled: bool


@dataclass(frozen=True)
class AfterSalesContext:
    db: Session
    buyer: BuyerAccount
    conversation: Conversation
    order: SalesOrder | None
    confirmation: str | None
    human_active: bool


def prepare_turn(state: AfterSalesTurn, runtime: Runtime[AfterSalesContext]):
    ctx = runtime.context
    if ctx.order:
        set_context(ctx.conversation, shared_order_id=str(ctx.order.id), after_sales_draft=None, recent_after_sales_id=None)
    command = state["text"].strip().rstrip("。！？!? ")
    return {
        "command": command,
        "draft": dict(ctx.conversation.context_json.get("after_sales_draft") or {}),
        "resolution": "return_refund" if RETURN.search(command) else "refund" if REFUND.search(command) else None,
    }


def route_turn(state: AfterSalesTurn, runtime: Runtime[AfterSalesContext]) -> Literal[
    "confirm_application", "cancel_draft", "query_progress", "acknowledge_order", "collect_details", "store_reply",
]:
    ctx = runtime.context
    draft, command = state["draft"], state["command"]
    if ctx.confirmation and (ctx.order or ctx.confirmation != draft.get("confirmation")):
        raise conflict("售后申请摘要已变化，请确认最新一条申请")
    if command in ("取消售后申请", "取消申请") and draft:
        return "cancel_draft"
    if command in ("确认申请", "确认提交售后") and draft.get("confirmation"):
        return "confirm_application"
    if ctx.confirmation:
        raise conflict("请使用当前售后卡片上的确认或取消按钮")
    if ctx.human_active:
        return "store_reply"
    if PROGRESS.search(command) or store_assistant.STATUS.search(command):
        context = ctx.conversation.context_json
        if store_assistant.AFTER_SALES.search(command) or context.get("recent_after_sales_id") or context.get("after_sales_id"):
            return "query_progress"
        return "store_reply"
    if not draft and (not state["resolution"] or re.search(r"[？?]|政策|规则|能否|可以.{0,6}吗|怎么申请|如何申请", state["text"])):
        return "acknowledge_order" if ctx.order else "store_reply"
    return "collect_details"


@trace.span("confirm_application")
def confirm_application(state: AfterSalesTurn, runtime: Runtime[AfterSalesContext]):
    from app.services import buyer_support as support

    ctx, draft = runtime.context, state["draft"]
    if not draft.get("confirmation") or (ctx.confirmation and ctx.confirmation != draft["confirmation"]):
        raise conflict("售后申请摘要已变化，请确认最新一条申请")
    if ctx.human_active:
        raise conflict("当前由店铺人工接待，请结束人工服务后再确认 AI 售后申请")
    buyer_approval.resume(ctx.conversation, "after_sales", draft, ctx.confirmation or draft["confirmation"], approved=True)
    payload = CaseCreate.model_validate({key: draft[key] for key in (
        "order_id", "order_item_id", "quantity", "issue_type", "requested_resolution", "description",
    )})
    shared_order(ctx.db, ctx.buyer, ctx.conversation, payload.order_id)
    case = support.create_case(ctx.db, ctx.buyer, payload, conversation_id=ctx.conversation.id)
    set_context(ctx.conversation, after_sales_draft=None, recent_after_sales_id=case["id"])
    reply(ctx.db, ctx.conversation, f"售后申请已提交给店铺。工单号：{case['ticket_no']}。当前状态：等待店铺处理。",
          ticket_id=case["id"])
    return {"handled": True}


@trace.span("cancel_draft")
def cancel_draft(state: AfterSalesTurn, runtime: Runtime[AfterSalesContext]):
    ctx = runtime.context
    draft = state["draft"]
    if draft.get("confirmation"):
        buyer_approval.resume(ctx.conversation, "after_sales", draft, ctx.confirmation or draft["confirmation"], approved=False)
    set_context(ctx.conversation, after_sales_draft=None)
    reply(ctx.db, ctx.conversation, "已取消这份售后申请草稿。")
    return {"handled": True}


@trace.span("query_progress")
def query_progress(_state: AfterSalesTurn, runtime: Runtime[AfterSalesContext]):
    ctx = runtime.context
    case = store_assistant.order_case(ctx.db, ctx.conversation)
    reply(ctx.db, ctx.conversation, store_assistant.status_reply(ctx.db, ctx.conversation, case),
          ticket_id=case.id if case else None)
    return {"handled": True}


@trace.span("acknowledge_order")
def acknowledge_order(_state: AfterSalesTurn, runtime: Runtime[AfterSalesContext]):
    ctx = runtime.context
    reply(ctx.db, ctx.conversation, f"已收到订单 {ctx.order.order_no}。如需申请售后，请说「仅退款」或「退货退款」。")
    return {"handled": True}


@trace.span("collect_details")
def collect_details(state: AfterSalesTurn, runtime: Runtime[AfterSalesContext]):
    from app.services import buyer_support as support

    ctx = runtime.context
    db, buyer, convo, order = ctx.db, ctx.buyer, ctx.conversation, ctx.order
    command, resolution, draft = state["command"], state["resolution"], dict(state["draft"])
    order_id = convo.context_json.get("shared_order_id") or convo.context_json.get("order_id")
    if not order_id:
        reply(db, convo, "请点「发送店铺订单」，选择本人在当前店铺购买的订单，然后说明仅退款或退货退款。")
        return {"handled": True}
    order = order or shared_order(db, buyer, convo, UUID(order_id))
    if resolution and resolution != draft.get("requested_resolution"):
        draft = {"order_id": str(order.id), "requested_resolution": resolution,
                 "issue_type": "return" if resolution == "return_refund" else "refund"}
    lines = order_items(db, order.id)
    lines_by_id = {str(line.id): line for line in lines}
    candidates = {}
    for item in support.case_eligibility(db, order, lines)["items"]:
        for option in item["options"]:
            if option["issue_type"] == draft["issue_type"] and draft["requested_resolution"] in option["requested_resolutions"]:
                candidates[str(item['order_item_id'])] = option["max_quantity"]
    if not candidates:
        set_context(convo, after_sales_draft=None)
        reply(db, convo, "这笔订单暂无可按该方式申请的商品。可以问我售后进度，或联系店铺人工核对。")
        return {"handled": True}

    confirmation_was_shown = bool(draft.pop("confirmation", None))
    draft.pop("checkpoint", None)
    previous_item = draft.get("order_item_id")
    if previous_item not in candidates:
        draft.pop("order_item_id", None)
        draft.pop("quantity", None)
    selected = None
    if len(candidates) == 1:
        selected = next(iter(candidates))
    elif not draft.get("order_item_id"):
        choice = re.fullmatch(r"(?:选(?:择)?|第)?\s*(\d+)\s*(?:项)?", command)
        if choice and 1 <= int(choice[1]) <= len(candidates):
            selected = list(candidates)[int(choice[1]) - 1]
        else:
            hits = [id_ for id_ in candidates if str(lines_by_id[id_].product_snapshot.get("title") or "").strip()
                    and str(lines_by_id[id_].product_snapshot["title"]) in command]
            if len(hits) == 1:
                selected = hits[0]
    if selected:
        draft["order_item_id"] = selected
    if not (line_id := draft.get("order_item_id")):
        options = "\n".join(f"{i}. {lines_by_id[id_].product_snapshot.get('title', '商品')}（最多 {limit} 件）"
                            for i, (id_, limit) in enumerate(candidates.items(), 1))
        set_context(convo, after_sales_draft=draft)
        reply(db, convo, "请选择要申请售后的商品，回复序号即可：\n" + options)
        return {"handled": True}

    limit = candidates[line_id]
    qty_match = QUANTITY.search(command) if previous_item or len(candidates) == 1 or resolution else None
    if qty_match and not (confirmation_was_shown and not resolution and not command.startswith("数量")):
        draft["quantity"] = int(qty_match[1] or qty_match[2])
    reason = REASON.search(command)
    if not reason and resolution:
        reason = re.search(r"(?:因为|由于)(.+)$", command)
    if reason:
        draft["description"] = reason[1].strip()
    elif draft.get("quantity") and not draft.get("description") and not (qty_match or resolution or ctx.order):
        draft["description"] = command
    if not 1 <= draft.get("quantity", 0) <= limit:
        draft.pop("quantity", None)
        set_context(convo, after_sales_draft=draft)
        reply(db, convo, f"请告诉我申请数量，可申请 1 到 {limit} 件。")
        return {"handled": True}
    if not 1 <= len(draft.get("description", "")) <= 500:
        draft.pop("description", None)
        set_context(convo, after_sales_draft=draft)
        reply(db, convo, "请补充售后原因，最多 500 字。")
        return {"handled": True}

    draft = buyer_approval.pause(convo, "after_sales", draft)
    set_context(convo, after_sales_draft=draft)
    title = lines_by_id[line_id].product_snapshot.get("title", "商品")
    reply(db, convo, f"请核对售后申请\n\n订单：{order.order_no}\n商品：{title}\n"
          f"方式：{LABELS[draft['requested_resolution']]}\n数量：{draft['quantity']} 件\n"
          f"原因：{draft['description']}\n\n确认后将提交给店铺处理。也可以回复「取消申请」。",
          confirmation=draft["confirmation"])
    return {"handled": True}


_builder = StateGraph(AfterSalesTurn, context_schema=AfterSalesContext)
_builder.add_node("prepare_turn", prepare_turn)
_builder.add_edge(START, "prepare_turn")
_branches = (confirm_application, cancel_draft, query_progress, acknowledge_order, collect_details)
for _node in _branches:
    _builder.add_node(_node.__name__, _node)
    _builder.add_edge(_node.__name__, END)
_builder.add_conditional_edges("prepare_turn", route_turn, {
    **{node.__name__: node.__name__ for node in _branches}, "store_reply": END,
})
after_sales_graph = _builder.compile()


def handle(db, buyer, convo, text, order, confirmation, *, human_active=False):
    # One request runs one graph turn. The existing database transaction owns the
    # draft and confirmation token across turns as well as any created ticket.
    result = after_sales_graph.invoke({"text": text}, context=AfterSalesContext(
        db, buyer, convo, order, confirmation, human_active,
    ))
    return result.get("handled", False)
