"""Read-only procurement guidance scoped to the selected operating shop."""

import logging
import os
import re
from dataclasses import dataclass
from datetime import timedelta
from uuid import UUID

import httpx
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert

from app.core.api_errors import ApiError
from app.core.database import get_session_factory
from app.models.catalog import Product, Supplier, SupplierProduct, SupplierQuote
from app.models.conversations import Conversation, ConversationMessage
from app.models.procurement import PurchaseOrder, PurchasePlan, ReplenishmentAlert
from app.services import buyer_guide as generation, ops_inventory as inventory, ops_supply as supply
from app.services.auth import require_employee_store
from app.services.auth_limits import clock
from app.services.buyer_catalog import product_query
from app.services.buyer_common import conflict, missing
from app.services.local_ai import structured_answer

logger = logging.getLogger(__name__)
KIND = "ops_procurement"
CONTEXT_MODELS = {
    "product": (Product, "商品", "title"),
    "alert": (ReplenishmentAlert, "补货预警", None),
    "plan": (PurchasePlan, "采购方案", "title"),
    "order": (PurchaseOrder, "采购单", "purchase_no"),
}
SKU = re.compile(r"(?<![a-z0-9-])[a-z]{2,}(?:-[a-z0-9]+)+(?![a-z0-9-])", re.I)
ACTION = re.compile(r"直接.{0,6}(?:下单|采购|执行|确认)|自动(?:确认|下单|执行)|帮我(?:下单|确认|执行采购)|替我(?:下单|采购)")
RISK_LABELS = {"urgent": "紧急", "high": "高", "medium": "中", "observe": "观察", "none": "正常"}
STATUS_LABELS = {
    "pending_confirmation": "待运营确认", "draft": "草稿", "confirmed": "已确认",
    "executing": "执行中", "succeeded": "执行成功", "failed": "执行失败", "unknown": "渠道待核对",
    "ordered": "已下单", "pending": "待处理", "cancelled": "已取消", "completed": "已完成",
    "open": "待处理", "resolved": "已处理", "expired": "已过期", "acknowledged": "已确认预警",
    "deferred": "已延期", "processing": "处理中", "received": "已收货", "partially_received": "部分收货",
}


@dataclass
class Guidance:
    text: str
    sources: list[dict]
    next_steps: tuple[str, ...] = ()


def source(kind, label, id_=None):
    return {"kind": kind, "label": label, **({"id": str(id_)} if id_ is not None else {})}


def scope_context(db, store_id, kind, target_id):
    if not kind or not target_id:
        return {}
    model, label, title_field = CONTEXT_MODELS[kind]
    record = inventory.scoped_record(db, model, store_id, target_id, label)
    return {"kind": kind, "id": str(record.id), "title": getattr(record, title_field) if title_field else label}


def owned_conversations(actor_id, store_id):
    return sa.select(Conversation).where(
        Conversation.conversation_type == KIND, Conversation.employee_account_id == actor_id,
        Conversation.store_id == store_id,
    )


def get_conversation(db, actor_id, store_id, thread_id, *, lock=False):
    query = owned_conversations(actor_id, store_id).where(Conversation.id == thread_id)
    convo = db.scalar(query.with_for_update() if lock else query)
    if convo is None:
        raise missing("采购会话不存在或当前店铺无权访问")
    return convo


def project_conversation(row):
    return {"id": str(row.id), "context": row.context_json.get("context"),
            "title": row.context_json.get("title", "新采购会话"),
            "last_message_at": row.last_message_at or row.created_at}


def same_context(query, context):
    if context:
        return query.where(Conversation.context_json["context"]["kind"].astext == context["kind"],
                           Conversation.context_json["context"]["id"].astext == context["id"])
    return query.where(Conversation.context_json["context"].astext.is_(None))


def create(db, actor_id, store_id, thread_id, context):
    db.execute(insert(Conversation).values(
        id=thread_id, conversation_type=KIND, status="active", employee_account_id=actor_id, store_id=store_id,
        context_json={"context": context} if context else {},
    ).on_conflict_do_nothing(index_elements=[Conversation.id]))
    row = get_conversation(db, actor_id, store_id, thread_id)
    existing = row.context_json.get("context", {})
    if (existing.get("kind"), existing.get("id")) != (context.get("kind"), context.get("id")):
        raise conflict("会话编号已用于其他业务", "IDEMPOTENCY_CONFLICT")
    return project_conversation(row)


def message_list(db, convo, limit, before=None):
    message = ConversationMessage
    query = sa.select(message).where(message.conversation_id == convo.id, message.visibility == "internal")
    if before is not None:
        cursor = db.scalar(query.where(message.id == before))
        if cursor is None:
            raise missing("采购会话分页标记无效")
        query = query.where(sa.tuple_(message.created_at, message.id) < sa.tuple_(cursor.created_at, cursor.id))
    rows = db.scalars(query.order_by(message.created_at.desc(), message.id.desc()).limit(limit + 1)).all()
    items = []
    for row in reversed(rows[:limit]):
        result = row.metadata_json.get("procurement_result", {})
        phase = generation.state(row)
        text = row.content
        if phase == "failed" and not text:
            text = "本次采购答复已超时，请重新提问。"
        items.append({"id": str(row.id), "role": "assistant" if row.sender_type == "ai" else "user",
                      "text": text, "created_at": row.created_at,
                      "status": "running" if phase in generation.RUNNING else phase, "sources": result.get("sources", []),
                      "model_used": result.get("model_used", False)})
    return {"items": items, "next_before": str(rows[limit - 1].id) if len(rows) > limit else None}


def queue(db, convo, actor_id, content, client_id):
    message = ConversationMessage
    user = db.scalar(sa.select(message).filter_by(conversation_id=convo.id, client_message_id=client_id))
    if user is not None:
        if content != user.content:
            raise conflict("消息编号已用于不同内容", "IDEMPOTENCY_CONFLICT")
        reply = db.scalar(generation.generation_query(convo.id).where(
            message.metadata_json["reply_to"].astext == str(user.id),
        ))
        return reply.id
    if convo.status != "active":
        raise conflict("采购会话已关闭")
    previous = generation.find_reply(db, convo)
    if previous is not None and generation.state(previous) in generation.RUNNING:
        raise conflict("上一条采购答复正在整理")
    now = clock(db)
    user = message(conversation_id=convo.id, client_message_id=client_id, sender_type="employee",
                   sender_id=actor_id, message_type="text", content=content, visibility="internal",
                   source="human", created_at=now)
    db.add(user)
    db.flush()
    reply = message(
        conversation_id=convo.id, sender_type="ai", message_type="text", content="", visibility="internal",
        source="ai_draft", created_at=now + timedelta(microseconds=1),
        metadata_json={"guide_state": "queued", "reply_to": str(user.id),
                       "deadline": (now + timedelta(seconds=generation.MAX_SECONDS)).isoformat()},
    )
    if "title" not in convo.context_json:
        convo.context_json = {**convo.context_json, "title": content if len(content) <= 28 else content[:27] + "…"}
    convo.last_message_at = now
    db.add(reply)
    db.flush()
    return reply.id


def status(value):
    return STATUS_LABELS.get(value, value)


def identify_products(db, store_id, question, context):
    query, qty = product_query()
    query = query.where(Product.store_id == store_id)
    if context.get("kind") == "product":
        return db.execute(query.where(Product.id == UUID(context["id"]))).all(), True
    skus = [match.lower() for match in SKU.findall(question)]
    if skus:
        return db.execute(query.where(sa.func.lower(Product.internal_sku).in_(skus)).limit(6)).all(), True
    family = sa.func.nullif(Product.attributes["family_title"].astext, "")
    matches = db.execute(query.where(sa.or_(
        sa.func.strpos(question, Product.title) > 0,
        sa.func.strpos(question, family) > 0,
    )).order_by(Product.title, Product.id).limit(6)).all()
    if matches:
        return matches, True
    return db.execute(query.order_by(query.selected_columns.data_as_of.is_(None), qty, Product.title, Product.id).limit(6)).all(), False


def inventory_guidance(db, store_id, products):
    if not products:
        return Guidance("本店暂无在售商品可查询。", [source("inventory", "库存监控")])
    lines = []
    for product, _, _, quantity, as_of, origin in products:
        if as_of is None:
            stock = "可履约库存未返回"
        else:
            label = "演示可履约库存" if origin == "demo" else "可履约库存"
            stock = f"{label} {quantity} 件（{as_of.isoformat(timespec='minutes')}）"
        sales = inventory.list_sales(db, store_id, 1, 1, product.id, None, None)["items"]
        trend = f"最近日销量 {sales[0]['units_sold']} 件（{sales[0]['stat_date']}）" if sales else "近日销量未返回"
        lines.append(f"- {product.title}（{product.internal_sku}）{stock}，{trend}。")
    return Guidance("本店库存与销量\n\n" + "\n".join(lines), [source("inventory", "库存监控")],
                    ("核对销量和在途记录后再判断缺货风险。", "如需解释补货数量，请继续提供该商品 SKU。"))


def alerts_guidance(db, store_id, products, alert_id, draft):
    query = inventory.alert_query(store_id)
    if alert_id:
        query = query.where(ReplenishmentAlert.id == alert_id)
    else:
        query = query.where(Product.status != "archived", ReplenishmentAlert.status.in_(inventory.ACTIVE_ALERT_STATUSES))
        if products:
            query = query.where(Product.id.in_([row[0].id for row in products]))
    rows = db.execute(query.limit(6)).all()
    if not rows:
        return Guidance("当前查询范围没有活动补货预警。生成有依据的补货数量还需要销量、可用供给和有效补货参数。",
                        [source("alerts", "补货预警"), source("inventory", "库存监控")])
    lines, sources = [], []
    for alert, product, calc in rows:
        risk = RISK_LABELS.get(alert.risk_level, alert.risk_level)
        qty = f"建议 {calc.suggested_qty} 件" if calc and calc.suggested_qty is not None else "建议数量未返回"
        due = f"最迟下单日 {calc.latest_order_date}" if calc and calc.latest_order_date else "最迟下单日未返回"
        formula = f" · 口径 {calc.formula_version}" if calc else ""
        lines.append(f"- {product.title}（{product.internal_sku}）{risk}风险，{qty}，{due}{formula}。"
                     f"数据时间 {(calc.data_as_of if calc else alert.last_evaluated_at).isoformat(timespec='minutes')}。")
        sources.append(source("alert", f"{product.internal_sku} 预警与计算", alert.id))
    header = "补货建议草稿，供运营核对供应商报价与交期" if draft else "本店补货预警"
    return Guidance(header + "\n\n" + "\n".join(lines), sources,
                    ("核对有效报价、起订量、装箱数量和交期后再进入方案确认。", "先检查销量和供给快照是否为最新。"))


def plan_guidance(db, store_id, plan_id):
    if plan_id is None:
        plans = supply.list_plans(db, store_id, 1, 6, "pending_confirmation")["items"]
        if not plans:
            return Guidance("当前店铺暂无待确认的采购方案。", [source("plans", "采购管理")])
        sources = [source("plan", plan["title"], plan["id"]) for plan in plans]
        lines = [f"- {plan['title']}（{status(plan['status'])}）" for plan in plans]
        return Guidance("当前待确认的采购方案\n\n" + "\n".join(lines), sources)
    plan = supply.plan_detail(db, store_id, plan_id)
    version = plan["current_version"]
    title = f"{plan['title']}，当前状态为{status(plan['status'])}。"
    if not version:
        return Guidance(title + "当前没有可读取的方案版本。", [source("plan", plan["title"], plan_id)])
    total = version["total"]
    lines = [f"- {line['product']['title']}，{line['quantity']} 件，供应商 {line['supplier']['name']}，"
             f"报价有效至 {line['quote_valid_to']}（{status(line['quote_status'])}）。"
             for line in version["lines"][:8]]
    summary = f"{title} 当前 v{version['version_no']}，金额 {total['currency']} {total['amount']}。"
    summary += "\n\n" + "\n".join(lines) if lines else "该版本暂未返回采购明细。"
    return Guidance(summary, [source("plan", plan["title"], plan_id)],
                    ("在方案详情核对当前版本、价格、报价有效期和数量，再由运营确认。", "如报价即将到期，优先核对供应商是否能按计划交付。"))


def orders_guidance(db, store_id, order_id):
    orders = [supply.order_detail(db, store_id, order_id)] if order_id else (
        supply.list_orders(db, store_id, 1, 6, None, None)["items"]
    )
    if not orders:
        return Guidance("当前店铺暂无采购单。", [source("orders", "采购单列表")])
    lines = [f"- 采购单 {order['purchase_no']}，{status(order['status'])}，"
             f"未收数量 {order['outstanding_qty']} 件。" for order in orders]
    return Guidance("采购单执行进度\n\n" + "\n".join(lines),
                    [source("order", order["purchase_no"], order["id"]) for order in orders],
                    ("到采购单查看最新执行和收货记录。", "状态待核对时，先核查渠道回执再更新业务状态。"))


def quotes_guidance(db, store_id, products):
    if not products:
        return Guidance("请提供要比较报价的商品 SKU 或完整商品名。", [source("inventory", "本店 SKU")])
    quote, offered = SupplierQuote, SupplierProduct
    now = clock(db).date()
    query = sa.select(quote, Supplier.name, Product.title).join(
        offered, (offered.id == quote.supplier_product_id) & (offered.store_id == store_id),
    ).join(Supplier, (Supplier.id == offered.supplier_id) & (Supplier.store_id == store_id)).join(
        Product, (Product.id == offered.product_id) & (Product.store_id == store_id),
    ).where(quote.store_id == store_id, quote.status == "active", Supplier.status == "active",
            offered.status == "active", quote.valid_from <= now, quote.valid_to >= now,
            Product.id.in_([row[0].id for row in products]))
    rows = db.execute(query.order_by(quote.currency, quote.unit_price, quote.lead_time_days, quote.id).limit(8)).all()
    if not rows:
        return Guidance("这些规格当前没有有效供应商报价，暂时无法比较采购金额与交期。",
                        [source("plans", "采购方案")])
    lines = [f"- {title} · {supplier}，{q.currency} {q.unit_price:.2f}/件，起订 {q.moq} 件，"
             f"每箱 {q.carton_qty} 件，交期 {q.lead_time_days} 天，有效至 {q.valid_to}"
             f"（{'预置报价' if q.source == 'demo' else '报价'} v{q.quote_version}）。"
             for q, supplier, title in rows]
    return Guidance("当前有效的供应商报价\n\n" + "\n".join(lines), [source("plans", "采购方案与引用报价")],
                    ("先按同币种比较价格，再核对装箱数量与交期。", "把确定适用的报价带入采购方案，并按实际需求核对数量。"))


def lookup(db, convo, question):
    context = convo.context_json.get("context", {})
    kind, reference = context.get("kind"), context.get("id")
    store_id = convo.store_id
    if ACTION.search(question):
        return Guidance("采购确认和执行由运营在采购管理页面完成。可先在这里查询依据，或整理一份供核对的草稿。",
                        [source("plan" if kind == "plan" else "plans", "打开采购方案", reference if kind == "plan" else None)])
    if kind == "order" or re.search(r"采购单|执行进度|收货进度", question):
        return orders_guidance(db, store_id, UUID(reference) if kind == "order" else None)
    if kind == "plan" or re.search(r"待确认|查看.{0,5}采购方案", question):
        return plan_guidance(db, store_id, UUID(reference) if kind == "plan" else None)
    if kind == "alert":
        return alerts_guidance(db, store_id, [], UUID(reference), "草稿" in question)

    products, targeted = identify_products(db, store_id, question, context)
    if targeted and not products:
        return Guidance("本店没有找到对应的在售 SKU。可以从库存监控核对商品和规格。", [source("inventory", "库存监控")])
    if re.search(r"供应商|报价|比价", question):
        return quotes_guidance(db, store_id, products if targeted else [])
    if re.search(r"预警|补货|缺货|草稿|断货", question):
        return alerts_guidance(db, store_id, products if targeted else [], None, "草稿" in question)
    if targeted or re.search(r"库存|销量|可售|可用", question):
        return inventory_guidance(db, store_id, products)
    return Guidance("可以询问本店库存、补货预警、供应商报价或待确认采购方案。查询某个规格时，可带上 SKU 或商品名。", [])


def add_guidance(question, answer):
    if not answer.next_steps:
        return answer.text, False
    step = 0
    used = False
    if os.getenv("SELLERFLOW_AI_ENABLED", "1") != "0":
        schema = {"type": "object", "properties": {"index": {
            "type": "integer", "minimum": 0, "maximum": len(answer.next_steps) - 1,
        }}, "required": ["index"], "additionalProperties": False}
        try:
            value = structured_answer(
                "根据运营问题和只读查询结果，从给定步骤中选最有帮助的一项。只输出步骤索引，不修改数据或生成数字。",
                {"question": question, "facts": answer.text, "next_steps": answer.next_steps}, schema,
            )["index"]
            if type(value) is int and 0 <= value < len(answer.next_steps):
                step, used = value, True
        except (httpx.HTTPError, KeyError, TypeError, ValueError):
            pass
    return answer.text + "\n\n" + answer.next_steps[step], used


def generate(reply_id, token):
    factory = get_session_factory()
    model = ConversationMessage
    phase, text, sources, used = "failed", "采购数据暂时无法查询，请稍后重试。", [], False
    # Only a worker that committed its claim may publish a result.
    with factory.begin() as db:
        reply = db.get_one(model, reply_id, with_for_update=True)
        if generation.state(reply) != "queued":
            return
        reply.metadata_json = {**reply.metadata_json, "guide_state": "running"}
    try:
        with factory() as db:
            actor, store_id = require_employee_store(db, token, role="operations")
            reply = db.get_one(model, reply_id)
            convo = get_conversation(db, actor.id, store_id, reply.conversation_id)
            previous = db.scalar(sa.select(model).filter_by(
                id=UUID(reply.metadata_json["reply_to"]), conversation_id=convo.id, sender_type="employee",
            ))
            question = previous.content
            answer = lookup(db, convo, question)
        text, used = add_guidance(question, answer)
        phase, sources = "succeeded", answer.sources
    except ApiError as exc:
        text = exc.message
    except Exception as exc:
        logger.error("Procurement reply interrupted (%s)", type(exc).__name__)
    with factory.begin() as db:
        reply = db.get_one(model, reply_id, with_for_update=True)
        if generation.state(reply) == "running":
            reply.content = text
            reply.metadata_json = {**reply.metadata_json, "guide_state": phase,
                                   "procurement_result": {"sources": sources, "model_used": used}}
