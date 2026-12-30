"""A short, isolated LangGraph approval. The locked conversation owns its checkpoint."""

import json
from contextvars import Context
from uuid import uuid4

from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, Interrupt, interrupt
from typing_extensions import TypedDict

from app.services import agent_trace as trace
from app.services.buyer_common import conflict, digest


class Approval(TypedDict, total=False):
    fingerprint: str
    approved: bool


def wait_for_buyer(state: Approval):
    # This node runs again on resume. Never write orders or tickets here.
    decision = interrupt(state["fingerprint"])
    if type(decision) is not bool:
        raise ValueError("invalid buyer decision")
    return {"approved": decision}


_builder = StateGraph(Approval)
_builder.add_node("wait_for_buyer", wait_for_buyer)
_builder.add_edge(START, "wait_for_buyer")
_builder.add_edge("wait_for_buyer", END)


def _fingerprint(convo, kind, draft):
    fields = {k: v for k, v in draft.items() if k != "checkpoint"}
    return digest(json.dumps([str(convo.id), kind, fields], sort_keys=True))


def _config(token):
    return {"configurable": {"thread_id": token, "checkpoint_ns": ""}}


def _pause(token, fingerprint):
    saver = InMemorySaver()
    config = _config(token)
    result = _builder.compile(checkpointer=saver).invoke({"fingerprint": fingerprint}, config, durability="sync")
    pending, = result["__interrupt__"]
    saved = saver.get_tuple(config)
    (task_id, channel), = [(task, name) for task, name, value in saved.pending_writes
                           if value == [pending]]
    # Store only JSON primitives for this single-node graph, never Python objects.
    return {"version": 1, "checkpoint": saved.checkpoint, "metadata": saved.metadata,
            "task": task_id, "channel": channel, "interrupt_id": pending.id}


@trace.span("approval_pause")
def pause(convo, kind, fields):
    draft = {**fields, "confirmation": str(uuid4())}
    # Isolate the interrupt from the parent chat graph, which must finish its HTTP turn.
    draft["checkpoint"] = Context().run(_pause, draft["confirmation"], _fingerprint(convo, kind, draft))
    return draft


def _resume(token, saved, fingerprint, approved):
    checkpoint = saved["checkpoint"]
    if saved["version"] != 1 or checkpoint["channel_values"]["fingerprint"] != fingerprint:
        raise ValueError("stale checkpoint")
    saver = InMemorySaver()
    config = saver.put(_config(token), checkpoint, saved["metadata"], checkpoint["channel_versions"])
    pending = Interrupt(value=fingerprint, id=saved["interrupt_id"])
    saver.put_writes(config, [(saved["channel"], [pending])], saved["task"])
    result = _builder.compile(checkpointer=saver).invoke(
        Command(resume={pending.id: approved}), config, durability="sync",
    )
    if result.get("fingerprint") != fingerprint or result.get("approved") is not approved:
        raise ValueError("approval did not complete")
    return result["approved"]


@trace.span("approval_resume")
def resume(convo, kind, draft, token, *, approved):
    if not token or not draft or token != draft.get("confirmation"):
        raise conflict("确认信息已失效，请刷新对话并核对最新消息。")
    # Older after-sales cards already have a server-issued confirmation token.
    # Upgrade only these cards after matching the original token and scope.
    if kind == "after_sales" and "checkpoint" not in draft:
        draft = {**draft, "checkpoint": Context().run(_pause, token, _fingerprint(convo, kind, draft))}
    try:
        return Context().run(_resume, token, draft["checkpoint"], _fingerprint(convo, kind, draft), approved)
    except (KeyError, ValueError, TypeError, IndexError, AttributeError):
        raise conflict("确认信息已变化，请重新发起申请或下单。") from None
