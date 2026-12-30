"""Bounded corrective retrieval for public store knowledge. No business writes."""

import re
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from langgraph.graph import END, START, StateGraph
from langgraph.runtime import Runtime
from sqlalchemy.orm import Session
from typing_extensions import TypedDict

from app.services import agent_trace as trace, buyer_knowledge as kb
from app.services.retrieval_ranking import Requirement, duration_rule, passage, requirements, supports


def capacity_conflict(question, title):
    # Quantities of liquid are not necessarily requested product variants.
    if re.search(r"(?:装|放|倒入|盛|喝)\s*\d+\s*(?:ml|毫升)", question, re.I):
        return False
    requested, actual = kb.capacity(question), kb.capacity(title)
    return bool(requested and actual and requested != actual)


@dataclass(frozen=True)
class Scope:
    db: Session
    store_id: UUID
    product_ids: tuple[UUID, ...] | None
    question: str
    checks: tuple[Requirement, ...]
    title: str | None = None

    def supports(self, hit):
        if self.product_ids is not None and hit.product_id not in self.product_ids:
            return False
        if capacity_conflict(self.question, hit.title) or capacity_conflict(self.question, hit.content.partition("\n")[0]):
            return False
        body = passage(hit)
        if not body or body.endswith(("?", "？")):
            return False
        return all(supports(body, rule) for rule in self.checks)


class EvidenceState(TypedDict, total=False):
    hits: list[kb.KnowledgeHit]
    accepted: list[kb.KnowledgeHit]
    retried: bool


def initial(state: EvidenceState, runtime: Runtime[Scope]):
    ctx = runtime.context
    return {"hits": kb.retrieve(ctx.db, ctx.question, None, store_id=ctx.store_id,
                                product_ids=list(ctx.product_ids) if ctx.product_ids is not None else None,
                                title=ctx.title)}


def review(state: EvidenceState, runtime: Runtime[Scope]):
    with trace.span("review_evidence") as counts:
        accepted = [hit for hit in state["hits"] if runtime.context.supports(hit)]
        counts.update(accepted=len(accepted), discarded=len(state["hits"]) - len(accepted))
        return {"accepted": accepted}


def next_step(state: EvidenceState, runtime: Runtime[Scope]) -> Literal["retry", "finish"]:
    ctx = runtime.context
    # A short rewrite can lose SKU information. Only retry with a fixed, single product.
    if not state["accepted"] and not state["retried"] and ctx.checks and len(ctx.product_ids or ()) == 1:
        return "retry"
    return "finish"


def retry(state: EvidenceState, runtime: Runtime[Scope]):
    ctx = runtime.context
    with trace.span("retry_evidence") as counts:
        # No second embedding/model request. Check all lexical candidates before
        # document de-duplication, so another paragraph of the same manual can win.
        query = " ".join(rule.keywords for rule in ctx.checks)
        result = kb.recall(ctx.db, query, None, store_id=ctx.store_id,
                           product_ids=list(ctx.product_ids), strategy="lexical", alternatives=True)
        counts["lexical"] = len(result.lexical)
        return {"hits": result.lexical, "retried": True}


_graph = StateGraph(EvidenceState, context_schema=Scope)
_graph.add_node("initial", initial)
_graph.add_node("review", review)
_graph.add_node("retry", retry)
_graph.add_edge(START, "initial")
_graph.add_edge("initial", "review")
_graph.add_conditional_edges("review", next_step, {"finish": END, "retry": "retry"})
_graph.add_edge("retry", "review")
evidence_graph = _graph.compile()


def verified_hits(db, store_id, product_ids, question, *, title=None):
    checks = requirements(question)
    if not store_id or product_ids == []:
        return [], False
    ctx = Scope(db, store_id, tuple(product_ids) if product_ids is not None else None, question, checks, title)
    result = evidence_graph.invoke({"retried": False}, context=ctx)
    hits = result["accepted"]
    if result["retried"]:
        hits = kb.rank_candidates(kb.Candidates(hits, [], "disabled"), question, "lexical")
        trace.mark("retry_found" if hits else "retry_empty")
    return hits, any(duration_rule(rule) for rule in checks)
