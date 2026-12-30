"""Route buyer messages within the authenticated request transaction."""

from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from langgraph.graph import END, START, StateGraph
from langgraph.runtime import Runtime
from sqlalchemy.orm import Session
from typing_extensions import TypedDict

from app.models.accounts import BuyerAccount
from app.models.after_sales import ServiceTicket
from app.models.commerce import SalesOrder
from app.models.conversations import Conversation, ConversationMessage
from app.services import agent_trace as trace
from app.services import buyer_chat_after_sales, buyer_guide, buyer_guide_orders, buyer_shipping
from app.services import guide_memory, guide_suggestions


class BuyerTurn(TypedDict, total=False):
    conversation_type: str
    purchase: str | None
    deciding: bool
    after_sales_handled: bool
    preference_command: bool
    generation_allowed: bool
    assistant_message_id: UUID


@dataclass(frozen=True)
class BuyerTurnContext:
    db: Session
    buyer: BuyerAccount
    conversation: Conversation
    message: ConversationMessage
    human_ticket: ServiceTicket | None
    browse_country: str | None
    shared_order: SalesOrder | None
    confirmation: str | None
    guide_confirmation: str | None = None


def intake_route(state: BuyerTurn) -> Literal["guide_intent", "store_after_sales"]:
    return "guide_intent" if state["conversation_type"] == "ai_shopping" else "store_after_sales"


@trace.span("guide_intent")
def guide_intent(_state: BuyerTurn, runtime: Runtime[BuyerTurnContext]):
    ctx = runtime.context
    if ctx.guide_confirmation or ctx.message.content.strip() in ("确认下单", "取消本次下单"):
        return {"deciding": True}
    if ctx.message.content.strip() == guide_memory.RESET:
        # Local reset needs no model credentials. Keep the usual message/SSE receipt.
        return {"generation_allowed": True}
    purchase = buyer_guide_orders.intent(ctx.message.content)
    if purchase is None and guide_suggestions.command_only(ctx.message.content):
        return {"preference_command": True}
    return {"purchase": purchase}


@trace.span("preference_command")
def preference_command(_state: BuyerTurn, runtime: Runtime[BuyerTurnContext]):
    ctx = runtime.context
    if buyer_guide_orders.already_replied(ctx.db, ctx.conversation, ctx.message):
        return {}
    if guide_suggestions.use_previous(ctx.message.content):
        market = buyer_shipping.market_for_buyer(ctx.db, ctx.buyer, ctx.browse_country)
        guide_suggestions.from_previous(ctx.db, ctx.conversation, ctx.message, market)
    suggested = guide_suggestions.proposal(ctx.buyer, ctx.conversation)
    text = ("导购偏好需要你确认后才会更改。可以随时在「导购偏好」中查看。" if suggested else
            "没有识别到需要更改的偏好。可以在「导购偏好」中查看或调整容量、材质和常用场景。")
    buyer_guide_orders.respond(ctx.db, ctx.conversation, ctx.message, text, preference_command=True)
    return {}


@trace.span("store_after_sales")
def store_after_sales(_state: BuyerTurn, runtime: Runtime[BuyerTurnContext]):
    ctx = runtime.context
    return {"after_sales_handled": buyer_chat_after_sales.handle(
        ctx.db, ctx.buyer, ctx.conversation, ctx.message.content, ctx.shared_order,
        ctx.confirmation, human_active=ctx.human_ticket is not None,
    )}


def after_intake(state: BuyerTurn) -> Literal["preference_command", "prepare_purchase", "decide_purchase", "queue_reply", "no_reply"]:
    if state.get("preference_command"):
        return "preference_command"
    if state.get("deciding"):
        return "decide_purchase"
    if state.get("purchase") is not None:
        return "prepare_purchase"
    if not state.get("after_sales_handled") and state["generation_allowed"]:
        return "queue_reply"
    return "no_reply"


@trace.span("prepare_purchase")
def prepare_purchase(state: BuyerTurn, runtime: Runtime[BuyerTurnContext]):
    ctx = runtime.context
    buyer_guide_orders.prepare(ctx.db, ctx.buyer, ctx.conversation, ctx.message, state["purchase"])
    return {}


def decide_purchase(_state: BuyerTurn, runtime: Runtime[BuyerTurnContext]):
    ctx = runtime.context
    buyer_guide_orders.decide(ctx.db, ctx.buyer, ctx.conversation, ctx.message, ctx.guide_confirmation)
    return {}


@trace.span("queue_reply")
def queue_reply(_state: BuyerTurn, runtime: Runtime[BuyerTurnContext]):
    ctx = runtime.context
    return {"assistant_message_id": buyer_guide.queued_reply(
        ctx.db, ctx.buyer, ctx.conversation, ctx.message, ctx.browse_country,
    )}


_builder = StateGraph(BuyerTurn, context_schema=BuyerTurnContext)
_builder.add_node("guide_intent", guide_intent)
_builder.add_node("preference_command", preference_command)
_builder.add_edge("preference_command", END)
_builder.add_node("store_after_sales", store_after_sales)
_builder.add_node("prepare_purchase", prepare_purchase)
_builder.add_node("decide_purchase", decide_purchase)
_builder.add_node("queue_reply", queue_reply)
_builder.add_conditional_edges(START, intake_route)
_outcomes = {
    "preference_command": "preference_command", "decide_purchase": "decide_purchase",
    "prepare_purchase": "prepare_purchase", "queue_reply": "queue_reply", "no_reply": END,
}
_builder.add_conditional_edges("guide_intent", after_intake, _outcomes)
_builder.add_conditional_edges("store_after_sales", after_intake, _outcomes)
_builder.add_edge("prepare_purchase", END)
_builder.add_edge("decide_purchase", END)
_builder.add_edge("queue_reply", END)
buyer_message_graph = _builder.compile()
