"""Read-only campaign review. The graph receives facts, never a database session."""

import operator
import os
import re
from collections import Counter
from typing import Annotated

import httpx
from langgraph.graph import END, START, StateGraph
from langgraph.types import Send
from typing_extensions import TypedDict

from app.services.local_ai import choose_action

ROLES = {"sales": "销售分析", "inventory": "库存核对", "logistics": "物流核对"}
TOPICS = {*ROLES, "marketing"}
QUESTION = re.compile(
    r"促销选品|促销.{0,8}(哪些商品|哪几款)|"
    r"(哪些|哪几|哪款).{0,14}(促销|打折|做活动)|"
    r"(适合|可以|能不能|是否|要不要|准备|打算|建议|评估|分析|能做|能搞).{0,16}(促销|打折|做活动|营销)"
    r"|(促销|打折|营销|做活动).{0,16}(合适|可行|建议|评估|分析|风险|条件|吗|么)"
)
CHECKS = {
    "sales": ("对比同期销量，区分自然增长和优惠带来的成交。", "按商品核对实付金额与退款，筛选有稳定成交的款式。"),
    "inventory": ("按活动预计销量复核安全库存。", "按规格核对可售量和预留量，设置活动数量上限。"),
    "logistics": ("复核预计可售日，避免将未接收的货物计入现货。", "核对各线路运输周期，为延误预留时间。"),
}
RISK_CHECKS = {
    "sales": ("核对缺失日期和销量来源，补齐后再比较趋势。", "分开核对演示与实际成交，确认两期数据口径一致。"),
    "inventory": ("先复查库存快照、近期销量和补货缺口。", "核对缺货日期和预计可售日期，排除供货不确定的规格。"),
    "logistics": ("核实待核对货件的最新节点和预计到仓日。", "核对受影响的商品，评估能否调拨或加急。"),
}


SIGNAL_LABELS = {
    "growth": "销量增长", "steady": "有销量但未增长", "zero": "本期零销量",
    "risk": "库存风险", "missing": "库存计算待补", "delay": "关联异常货件",
    "unknown": "资料待核对", "clear": "未发现异常",
}


class Review(TypedDict, total=False):
    findings: dict[str, dict]
    campaign: dict
    promotion: dict
    reviews: Annotated[list[dict], operator.add]
    summary: str
    recommendations: list[dict]


def dispatch(state: Review):
    data = state.get("campaign", {})
    return [Send("specialist", {"role": role, "finding": state["findings"][role],
                                "ids": tuple(data.get("products", {})), "evidence": data.get(role)})
            for role in ROLES]


def specialist(task):
    role, finding = task["role"], task["finding"]
    signals = role_signals(role, task["ids"], task["evidence"]) if task["ids"] else {}
    counts = Counter(code for code, _ in signals.values())
    if counts:
        metrics = [{"label": SIGNAL_LABELS[k], "value": f"{n} 个 SKU"} for k, n in sorted(counts.items())]
        finding = {**finding, "metrics": [*finding["metrics"], *metrics]}
    needs_check = finding["attention"] or bool(counts["unknown"])
    choices = (RISK_CHECKS if needs_check else CHECKS)[role]
    choice, mode = 0, "rules"
    if os.getenv("SELLERFLOW_AI_ENABLED", "1") != "0":
        try:
            value = choose_action(ROLES[role], finding, choices)
            if type(value) is int and value in (0, 1):
                choice, mode = value, "model"
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            pass
    return {"reviews": [{"role": role, "mode": mode, "detail": choices[choice], "signals": signals}]}


def sales_signal(periods, days, closed):
    if not closed:
        return "unknown", "本期尚未结束"
    if not periods:
        return "unknown", "缺少销量记录"
    previous, current = periods
    if not current or current.keys() != previous.keys() or any(
        count != days for period in periods for count, _ in period.values()
    ):
        return "unknown", "两期销量缺失或市场、来源不一致"
    before, units = (sum(n for _, n in period.values()) for period in periods)
    label = f"上期 {before} 件，本期 {units} 件"
    if any(source == "demo" for _, source in current):
        label += "（含演示）"
    return ("zero" if not units else "growth" if units > before else "steady"), label


def role_signals(role, ids, evidence):
    if role == "sales":
        return {pid: sales_signal(evidence["periods"].get(pid), evidence["days"], evidence["closed"])
                for pid in ids}
    if role == "inventory":
        return {pid: (("missing", "库存计算缺失或已过期") if pid in evidence["missing"] else
                      ("risk", "存在补货风险或库存缺口") if pid in evidence["blocked"] else
                      ("clear", "近期计算未发现缺口")) for pid in ids}

    shipments = {}
    for signal in evidence:
        for pid in signal["product_ids"]:
            shipments.setdefault(pid, []).append(signal["number"])
    uncertain = len(evidence) >= 50 or any(not signal["product_ids"] for signal in evidence)
    signals = {}
    for pid in ids:
        numbers = shipments.get(pid, [])
        if numbers:
            signals[pid] = "delay", "待核对货件 " + "、".join(numbers[:2]) + (" 等" if len(numbers) > 2 else "")
        elif uncertain:
            signals[pid] = "unknown", "异常货件未全部核对到商品"
        else:
            signals[pid] = "clear", "无关联异常货件"
    return signals


def resolve_conflicts(state: Review):
    """A sales opportunity can raise priority but never override supply constraints."""
    campaign = state.get("campaign")
    if not campaign:
        return {}
    signals = {review["role"]: review["signals"] for review in state["reviews"]}
    counts = {"hold": 0, "check": 0, "candidate": 0}
    groups = {key: [] for key in counts}
    conflicts = 0
    for pid, product in campaign["products"].items():
        sales, inventory, logistics = (signals[role][pid] for role in ("sales", "inventory", "logistics"))
        conflict = sales[0] == "growth" and (inventory[0] == "risk" or logistics[0] == "delay")
        conflicts += int(conflict)
        if inventory[0] == "risk":
            status, action = "hold", "先补足库存缺口，再评估促销。"
            if logistics[0] == "delay":
                action = "先核对异常货件，评估调拨或加急补货。"
        elif inventory[0] == "missing":
            status, action = "hold", "先补齐库存和销量，重新计算风险。"
        elif logistics[0] != "clear":
            status, action = "check", "先核实货件归属和预计可售日。"
        elif sales[0] == "unknown":
            status, action = "check", "先核对两期完整的同口径销量。"
        elif sales[0] == "zero":
            status, action = "check", "本期无销量，先核实需求和在售情况。"
        else:
            status, action = "candidate", "核算毛利和预算，确认活动可售上限。"
        counts[status] += 1
        groups[status].append({**product, "status": status, "conflict": conflict, "action": action,
                               "sales": sales[1], "inventory": inventory[1], "logistics": logistics[1]})
    rows = []
    for group in groups.values():
        group.sort(key=lambda row: (not row["conflict"], row["sku"]))
        rows.extend(group[:10])
    return {"promotion": {"counts": counts, "conflicts": conflicts, "rows": rows}}


def aggregate(state: Review):
    facts = state["findings"]
    reviews = {r["role"]: r for r in state["reviews"]}
    # Hard constraints outrank all model choices, even when sales are strong.
    if facts["marketing"]["attention"] or facts["inventory"]["attention"]:
        decision = "暂缓相关商品的促销安排，先核对供货。"
        if facts["marketing"]["attention"]:
            decision = facts["marketing"]["reason"]
        if facts["logistics"]["attention"]:
            decision += "同时核对异常货件的到仓时间。"
    elif facts["logistics"]["attention"]:
        decision = "先确认异常货件的到仓时间，再决定相关商品能否参加促销。"
    elif facts["sales"]["attention"]:
        decision = "销量数据暂不可比，建议补齐记录后再评估促销规模。"
    else:
        decision = "暂未发现明显的供货风险。建议核算成本、毛利和预算后，再决定是否小范围试行。"
    if promotion := state.get("promotion"):
        conflicts = promotion["conflicts"]
        if conflicts:
            decision += f"有 {conflicts} 个 SKU 销量增长但供货有风险，优先核对。"
        elif promotion["counts"]["check"] and not any(facts[k]["attention"] for k in TOPICS):
            decision = "部分商品仍需核对销量或物流，建议按商品分别评估。"
    ordered = sorted(ROLES, key=lambda role: -facts[role]["urgency"])
    return {"summary": decision, "recommendations": [
        {"title": ROLES[role], "detail": reviews[role]["detail"], "mode": reviews[role]["mode"]}
        for role in ordered
    ]}


_builder = StateGraph(Review)
_builder.add_conditional_edges(START, dispatch, ["specialist"])
_builder.add_node("specialist", specialist)
_builder.add_node("aggregate", aggregate)
_builder.add_node("resolve_conflicts", resolve_conflicts)
_builder.add_edge("specialist", "resolve_conflicts")
_builder.add_edge("resolve_conflicts", "aggregate")
_builder.add_edge("aggregate", END)
review_graph = _builder.compile()


def analyze(items, campaign=None):
    facts = {item["id"]: item for item in items if item["id"] in TOPICS}
    return review_graph.invoke({"findings": facts, "campaign": campaign or {}},
                               config={"max_concurrency": len(ROLES)},
                               output_keys=["summary", "recommendations", "promotion"])


def review(items):
    result = analyze(items)
    return result["summary"], result["recommendations"]
