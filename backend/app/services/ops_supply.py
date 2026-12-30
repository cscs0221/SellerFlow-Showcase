from collections import defaultdict
from datetime import timedelta
from hashlib import sha256
from decimal import Decimal
from typing import Annotated
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

import sqlalchemy as sa

from app.models.accounts import Store
from app.models.catalog import Product, Supplier, SupplierProduct, SupplierQuote
from app.models.operations import AuditLog
from app.models.logistics import FbaReceipt, FbaReceiptLine, LogisticsEvent, Shipment, ShipmentLine
from app.models.procurement import (
    ExecutionRecord, OperationConfirmation, PurchaseOrder, PurchaseOrderLine, PurchasePlan, PurchasePlanLine,
    PurchasePlanVersion, PurchaseReceipt, PurchaseReceiptLine, ReplenishmentAlert, ReplenishmentCalculation,
)
from app.services.buyer_catalog import store_ref
from app.services.buyer_common import conflict, missing, money, paginate
from app.services.auth_limits import clock
from app.services.ops_catalog import lock_store_writes, record_action
from app.services.ops_inventory import ACTIVE_ALERT_STATUSES, product_ref, scoped_record


def version_view(version, lines):
    return {
        "id": version.id, "plan_id": version.plan_id, "version_no": version.version_no,
        "status": version.status, "total": money(version.total_amount, version.currency),
        "currency": version.currency, "parameter_snapshot": version.parameter_snapshot,
        "calculation_id": version.calculation_id, "created_at": version.created_at,
        "created_by": version.created_by_employee_id, "lines": lines,
    }


UNCONFIRMED_PLAN_STATUSES = {"draft", "pending_confirmation"}
PLAN_DELETE_ACTION = "purchase_plan_deleted"


def plan_deleted(plan):
    return sa.exists().where(
        AuditLog.store_id == plan.store_id, AuditLog.target_id == plan.id,
        AuditLog.action == PLAN_DELETE_ACTION,
    )


def plan_view(plan, store, version):
    return {
        "id": plan.id, "store": store_ref(store), "title": plan.title, "status": plan.status,
        "current_version_no": version.version_no if version else None,
        "current_version": version_view(version, []) if version else None,
        "source_alert_id": plan.source_alert_id, "created_by": plan.created_by_employee_id,
        "updated_at": plan.updated_at,
        "allowed_actions": ["delete"] if plan.status in UNCONFIRMED_PLAN_STATUSES else [],
    }


def list_plans(db, store_id, page, size, status):
    plan, version = PurchasePlan, PurchasePlanVersion
    stmt = sa.select(plan, Store, version).join(Store, Store.id == plan.store_id).outerjoin(
        version, (version.id == plan.current_version_id) & (version.plan_id == plan.id),
    ).where(plan.store_id == store_id, ~plan_deleted(plan))
    if status:
        stmt = stmt.where(plan.status == status)
    return paginate(db, stmt.order_by(plan.updated_at.desc(), plan.id), page, size, plan_view)


def plan_detail(db, store_id, plan_id):
    plan = db.scalar(sa.select(PurchasePlan).where(
        PurchasePlan.store_id == store_id, PurchasePlan.id == plan_id, ~plan_deleted(PurchasePlan),
    ))
    if plan is None:
        raise missing("采购方案不存在或已删除")
    versions = db.scalars(sa.select(PurchasePlanVersion).where(
        PurchasePlanVersion.plan_id == plan.id,
    ).order_by(PurchasePlanVersion.version_no.desc())).all()
    line = PurchasePlanLine
    rows = db.execute(sa.select(line, Product, Supplier, SupplierQuote)
        .join(PurchasePlanVersion, PurchasePlanVersion.id == line.plan_version_id)
        .join(Product, (Product.id == line.product_id) & (Product.store_id == store_id))
        .join(Supplier, (Supplier.id == line.supplier_id) & (Supplier.store_id == store_id))
        .join(SupplierQuote, (SupplierQuote.id == line.supplier_quote_id) & (SupplierQuote.store_id == store_id))
        .where(PurchasePlanVersion.plan_id == plan.id).order_by(line.created_at, line.id))
    plan_lines = defaultdict(list)
    for item, product, supplier, quote in rows:
        plan_lines[item.plan_version_id].append({
            "id": item.id, "product_id": product.id, "product": product_ref(product),
            "supplier_id": supplier.id, "supplier": {"id": supplier.id, "name": supplier.name},
            "supplier_quote_id": quote.id, "quantity": item.quantity,
            "unit_price": money(item.unit_price, item.currency), "amount": money(item.amount, item.currency),
            "currency": item.currency, "moq": item.moq, "carton_qty": item.carton_qty,
            "lead_time_days": quote.lead_time_days, "quote_valid_to": quote.valid_to,
            "quote_status": quote.status, "quote_version": quote.quote_version, "quote_source": quote.source,
            "expected_available_date": item.expected_available_date,
        })
    current = next((version for version in versions if version.id == plan.current_version_id), None)
    store = db.get_one(Store, store_id)
    data = plan_view(plan, store, current)
    if current is not None:
        data["current_version"] = version_view(current, plan_lines[current.id])
    data["versions"] = [version_view(version, plan_lines[version.id]) for version in versions]
    draft = current is not None and current.status == "draft" and plan.status == "draft"
    data["submit_blocker"] = submit_blocker(db, store, current) if draft else None
    if draft and data["submit_blocker"] is None:
        data["allowed_actions"].append("submit")
    if current and plan.status == current.status == "pending_confirmation":
        data["confirmation_blocker"] = confirmation_blocker(db, store, current)
        if not data["confirmation_blocker"]:
            data["allowed_actions"].append("confirm")
    return data


class SubmitPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_version_no: Annotated[int, Field(ge=1)]


def submit_blocker(db, store, version):
    if version.parameter_snapshot.get("quote_required") is True:
        return "请先补齐有效的供应商报价。"
    line = PurchasePlanLine
    rows = db.execute(sa.select(line, SupplierQuote, Supplier, SupplierProduct)
        .outerjoin(SupplierQuote, (SupplierQuote.id == line.supplier_quote_id) & (SupplierQuote.store_id == store.id))
        .outerjoin(Supplier, (Supplier.id == line.supplier_id) & (Supplier.store_id == store.id))
        .outerjoin(SupplierProduct, (SupplierProduct.id == SupplierQuote.supplier_product_id)
                   & (SupplierProduct.store_id == store.id))
        .where(line.plan_version_id == version.id)).all()
    if not rows:
        return "请先添加采购明细。"
    today = clock(db).astimezone(ZoneInfo(store.timezone)).date()
    for item, quote, supplier, binding in rows:
        if (quote is None or supplier is None or binding is None or
            quote.status != "active" or supplier.status != "active" or binding.status != "active" or
            not quote.valid_from <= today <= quote.valid_to or binding.product_id != item.product_id or
            binding.supplier_id != item.supplier_id or quote.currency != version.currency or
            item.unit_price != quote.unit_price or item.quantity < quote.moq or item.quantity % quote.carton_qty):
            return "采购明细的报价或起订条件已变化，请核对有效报价。"
    return None


def submit_plan(db, store_id, actor_id, version_id: UUID, payload, key):
    lock_store_writes(db, store_id)
    request = {"version_id": str(version_id), "expected_version_no": payload.expected_version_no}
    prior = db.scalar(sa.select(AuditLog).filter_by(store_id=store_id, actor_id=actor_id,
                       action="purchase_plan_submitted", request_id=key))
    if prior:
        if prior.after_data["request"] != request:
            raise conflict("请求编号已用于另一版采购方案", "IDEMPOTENCY_CONFLICT")
        return prior.after_data["receipt"]

    row = db.execute(sa.select(PurchasePlan, PurchasePlanVersion).join(
        PurchasePlanVersion, PurchasePlanVersion.plan_id == PurchasePlan.id,
    ).where(PurchasePlan.store_id == store_id, PurchasePlanVersion.id == version_id)
        .with_for_update()).first()
    if row is None:
        raise missing("采购方案版本不存在")
    plan, version = row
    if plan.current_version_id != version.id or version.version_no != payload.expected_version_no:
        raise conflict("采购方案已有更新，请刷新后提交", "VERSION_CONFLICT")
    if version.status == plan.status == "pending_confirmation":
        return {"id": str(version.id), "plan_id": str(plan.id), "version_no": version.version_no,
                "status": version.status}
    if version.status != "draft" or plan.status != "draft":
        raise conflict("当前只有草稿可以提交")
    store = db.get_one(Store, store_id)
    if blocker := submit_blocker(db, store, version):
        raise conflict(blocker)
    plan.status = version.status = "pending_confirmation"
    receipt = {"id": str(version.id), "plan_id": str(plan.id), "version_no": version.version_no,
               "status": version.status}
    record_action(db, store_id, actor_id, "purchase_plan_submitted", "purchase_plan_version", version.id,
                  before={"status": "draft"}, after={"request": request, "receipt": receipt}, key=key)
    return receipt


class ConfirmPlan(SubmitPlan):
    reason: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] | None = None
    idempotency_key: Annotated[str, StringConstraints(min_length=1, max_length=128)]


def confirmation_blocker(db, store, version):
    if blocker := submit_blocker(db, store, version):
        return blocker
    lines = db.scalars(sa.select(PurchasePlanLine).filter_by(plan_version_id=version.id)).all()
    if len({line.supplier_id for line in lines}) != 1:
        return "请按供应商拆分采购方案后再确认。"
    if any(line.quantity <= 0 or line.currency != version.currency or
           line.amount != Decimal(money(line.unit_price * line.quantity, version.currency)["amount"])
           for line in lines) or sum(line.amount for line in lines) != version.total_amount:
        return "采购数量或金额与方案不一致，请核对后重新提交。"
    return None


def confirm_plan(db, store_id, actor_id, version_id, payload, key):
    if key != payload.idempotency_key:
        raise conflict("请求编号不一致", "IDEMPOTENCY_CONFLICT")
    lock_store_writes(db, store_id)
    request = {"version_id": str(version_id), "version_no": payload.expected_version_no, "reason": payload.reason}
    prior = db.scalar(sa.select(AuditLog).filter_by(store_id=store_id, actor_id=actor_id,
                       action="purchase_plan_confirmed", request_id=key))
    if prior:
        if prior.after_data["request"] != request:
            raise conflict("请求编号已用于其他确认", "IDEMPOTENCY_CONFLICT")
        return prior.after_data["receipt"]

    row = db.execute(sa.select(PurchasePlan, PurchasePlanVersion).join(
        PurchasePlanVersion, PurchasePlanVersion.plan_id == PurchasePlan.id,
    ).where(PurchasePlan.store_id == store_id, PurchasePlanVersion.id == version_id,
            ~plan_deleted(PurchasePlan)).with_for_update()).first()
    if row is None:
        raise missing("采购方案版本不存在")
    plan, version = row
    if plan.current_version_id != version.id or version.version_no != payload.expected_version_no:
        raise conflict("采购方案已有更新，请刷新后确认", "VERSION_CONFLICT")
    if plan.status != "pending_confirmation" or version.status != "pending_confirmation":
        raise conflict("只有待确认的当前版本可确认")
    lines = db.scalars(sa.select(PurchasePlanLine).filter_by(plan_version_id=version.id)
                       .order_by(PurchasePlanLine.id).with_for_update()).all()
    db.scalars(sa.select(SupplierQuote).where(SupplierQuote.id.in_([line.supplier_quote_id for line in lines]))
               .order_by(SupplierQuote.id).with_for_update()).all()
    if blocker := confirmation_blocker(db, db.get_one(Store, store_id), version):
        raise conflict(blocker)

    unique_key = sha256(f"{store_id}:{actor_id}:{key}".encode()).hexdigest()
    confirmation = OperationConfirmation(
        store_id=store_id, action_type="purchase_plan", target_type="purchase_plan",
        target_id=plan.id, target_version_id=version.id, actor_employee_id=actor_id,
        decision="confirmed", reason=payload.reason, confirmation_no=f"CF-{uuid4().hex}",
        idempotency_key=f"plan-confirm:{unique_key}",
        snapshot={"version_no": version.version_no, "total": money(version.total_amount, version.currency)},
    )
    db.add(confirmation)
    db.flush()
    order = PurchaseOrder(
        store_id=store_id, plan_version_id=version.id, supplier_id=lines[0].supplier_id,
        purchase_no=f"SF-PO-{uuid4().hex[:24].upper()}", status="confirmed",
        currency=version.currency, total_amount=version.total_amount, confirmation_id=confirmation.id,
        idempotency_key=f"plan-order:{unique_key}", assignee_employee_id=actor_id,
    )
    db.add(order)
    db.flush()
    db.add_all(PurchaseOrderLine(
        purchase_order_id=order.id, product_id=line.product_id, supplier_quote_id=line.supplier_quote_id,
        quantity=line.quantity, unit_price=line.unit_price, amount=line.amount, currency=line.currency,
    ) for line in lines)
    execution = ExecutionRecord(
        store_id=store_id, action_type="purchase_order_submit", target_type="purchase_order",
        target_id=order.id, status="pending", request_id=uuid4().hex,
        idempotency_key=f"plan-execution:{unique_key}",
        request_payload={"purchase_order_id": str(order.id), "confirmation_id": str(confirmation.id)},
    )
    db.add(execution)
    plan.status = version.status = "confirmed"
    db.flush()
    receipt = {"confirmation_id": str(confirmation.id), "purchase_order_id": str(order.id),
               "purchase_no": order.purchase_no, "execution_id": str(execution.id), "status": "confirmed"}
    record_action(db, store_id, actor_id, "purchase_plan_confirmed", "purchase_plan", plan.id,
                  before={"status": "pending_confirmation"}, after={"request": request, "receipt": receipt}, key=key)
    return receipt


def delete_plan(db, store_id, actor_id, plan_id):
    lock_store_writes(db, store_id)
    plan = scoped_record(db, PurchasePlan, store_id, plan_id, "采购方案")
    if db.scalar(sa.select(plan_deleted(PurchasePlan)).where(PurchasePlan.id == plan.id)):
        return {"deleted": True}
    versions = db.scalars(sa.select(PurchasePlanVersion).filter_by(plan_id=plan.id)).all()
    if plan.status not in UNCONFIRMED_PLAN_STATUSES or any(
        version.status not in UNCONFIRMED_PLAN_STATUSES | {"superseded"} for version in versions
    ) or db.scalar(sa.select(PurchaseOrder.id).where(
        PurchaseOrder.plan_version_id.in_([version.id for version in versions]),
    ).limit(1)):
        raise conflict("只能删除尚未确认且没有采购单的方案")
    previous = plan.status
    plan.status = "cancelled"
    for version in versions:
        if version.status in UNCONFIRMED_PLAN_STATUSES:
            version.status = "cancelled"
    if plan.source_alert_id:
        alert = db.get(ReplenishmentAlert, plan.source_alert_id)
        if alert and alert.status == "processing":
            alert.status = "open"
    record_action(db, store_id, actor_id, PLAN_DELETE_ACTION, "purchase_plan", plan.id,
                  before={"status": previous}, after={"status": plan.status})
    return {"deleted": True}


class CreateReplenishmentPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500, pattern=r"^[^\x00]*$")] = ""


def effective_supplier_quote(db, store, product, today):
    return db.execute(sa.select(SupplierQuote, Supplier).join(
        SupplierProduct, (SupplierProduct.id == SupplierQuote.supplier_product_id) &
                         (SupplierProduct.store_id == SupplierQuote.store_id),
    ).join(Supplier, (Supplier.id == SupplierProduct.supplier_id) & (Supplier.store_id == SupplierProduct.store_id))
    .where(SupplierQuote.store_id == store.id, SupplierProduct.product_id == product.id,
           Supplier.status == "active", SupplierProduct.status == "active", SupplierQuote.status == "active",
           SupplierQuote.currency == store.currency, SupplierQuote.valid_from <= today, SupplierQuote.valid_to >= today)
    .order_by(SupplierQuote.source == "demo", SupplierProduct.is_primary.desc(), SupplierQuote.unit_price,
              SupplierQuote.quote_version.desc(),
              SupplierQuote.id).limit(1)).first()


def add_quoted_line(db, product, version, gap, quote, supplier):
    packs = (max(gap, quote.moq) + quote.carton_qty - 1) // quote.carton_qty
    quantity = packs * quote.carton_qty
    if quantity > 2_147_483_647:
        raise conflict("建议数量超过可生成的范围，请核对销量和补货参数")
    amount = Decimal(money(quote.unit_price * quantity, version.currency)["amount"])
    if amount >= Decimal("100000000000000"):
        raise conflict("采购金额超过可生成的范围，请核对数量和报价")
    version.total_amount = amount
    db.add(PurchasePlanLine(plan_version_id=version.id, product_id=product.id, supplier_id=supplier.id,
                           supplier_quote_id=quote.id, quantity=quantity, unit_price=quote.unit_price,
                           amount=amount, currency=quote.currency, moq=quote.moq, carton_qty=quote.carton_qty))


def supplement_plan_quote(db, store, plan_id, now):
    lock_store_writes(db, store.id)
    plan = scoped_record(db, PurchasePlan, store.id, plan_id, "采购方案")
    version = db.get(PurchasePlanVersion, plan.current_version_id) if plan.current_version_id else None
    if plan.status != "draft" or not version or version.status != "draft":
        raise conflict("只有当前草稿可以补入供应商报价")
    if version.parameter_snapshot.get("quote_required") is not True:
        return False
    if db.scalar(sa.select(PurchasePlanLine.id).filter_by(plan_version_id=version.id).limit(1)):
        raise conflict("草稿已含采购明细，请核对当前版本")
    calculation = db.get(ReplenishmentCalculation, version.calculation_id) if version.calculation_id else None
    gap = version.parameter_snapshot.get("quantity_gap")
    if not calculation or calculation.store_id != store.id or type(gap) is not int or gap <= 0:
        raise conflict("草稿缺少有效的补货计算")
    if now - calculation.calculation_at > timedelta(hours=24):
        raise conflict("草稿计算记录已过期，请先重新扫描", "DATA_STALE")
    product = scoped_record(db, Product, store.id, calculation.product_id, "商品")
    if product.status != "active":
        raise conflict("该商品已下架")
    quote_row = effective_supplier_quote(db, store, product, now.astimezone(ZoneInfo(store.timezone)).date())
    if not quote_row:
        raise conflict("当前无适用的供应商报价")
    last_version = db.scalar(sa.select(sa.func.max(PurchasePlanVersion.version_no)).filter_by(plan_id=plan.id))
    new_version = PurchasePlanVersion(
        plan_id=plan.id, version_no=last_version + 1, status="draft", currency=store.currency,
        calculation_id=calculation.id, created_by_employee_id=version.created_by_employee_id,
        parameter_snapshot={**version.parameter_snapshot, "quote_required": False},
    )
    db.add(new_version)
    db.flush()
    add_quoted_line(db, product, new_version, gap, *quote_row)
    version.status = "superseded"
    plan.current_version_id = new_version.id
    db.add(AuditLog(
        store_id=store.id, actor_type="system", action="purchase_plan_quote_added",
        target_type="purchase_plan", target_id=plan.id,
        before_data={"version": version.version_no},
        after_data={"version": new_version.version_no, "quote_id": str(quote_row[0].id)},
        reason="补入供应商报价",
    ))
    db.flush()
    return True


def create_plan_from_alert(db, store_id, actor_id, alert_id, payload, key):
    lock_store_writes(db, store_id)
    alert = scoped_record(db, ReplenishmentAlert, store_id, alert_id, "补货预警")
    existing = db.scalar(sa.select(PurchasePlan).filter_by(store_id=store_id, source_alert_id=alert_id)
                         .where(PurchasePlan.status.not_in(("cancelled", "superseded")))
                         .order_by(PurchasePlan.created_at.desc()).limit(1))
    if existing:
        return plan_detail(db, store_id, existing.id)
    if alert.status not in ACTIVE_ALERT_STATUSES:
        raise conflict("这条预警已结束，请先扫描商品并查看最新预警")
    if alert.risk_type == "data_quality" or not alert.latest_calculation_id:
        raise conflict("补货数据不足，请补齐库存、销量和参数后重新扫描", "INSUFFICIENT_REPLENISHMENT_DATA")
    calculation = db.get_one(ReplenishmentCalculation, alert.latest_calculation_id)
    now = clock(db)
    if now - calculation.calculation_at > timedelta(hours=24):
        raise conflict("计算记录已过期，请重新扫描后生成方案", "DATA_STALE")
    if calculation.result_snapshot.get("data_quality") == "incomplete":
        raise conflict("补货数据不足，请补齐资料后重新扫描", "INSUFFICIENT_REPLENISHMENT_DATA")
    gap = calculation.result_snapshot.get("quantity_gap", calculation.suggested_qty)
    if type(gap) is not int or gap <= 0:
        raise conflict("本次计算没有采购数量缺口，请查看到货时点或重新扫描")
    product = scoped_record(db, Product, store_id, alert.product_id, "商品")
    if product.status != "active":
        raise conflict("该商品已下架")
    store = db.get_one(Store, store_id)
    today = now.astimezone(ZoneInfo(store.timezone)).date()
    quote_row = effective_supplier_quote(db, store, product, today)

    plan = PurchasePlan(store_id=store_id, source_alert_id=alert.id, status="draft",
                        title=f"{product.internal_sku} 补货方案", created_by_employee_id=actor_id,
                        assignee_employee_id=actor_id)
    db.add(plan)
    db.flush()
    snapshot = {
        **calculation.inputs_snapshot, "quantity_gap": gap, "data_as_of": calculation.data_as_of.isoformat(),
        "formula_version": calculation.formula_version, "quote_required": quote_row is None,
    }
    version = PurchasePlanVersion(plan_id=plan.id, version_no=1, status="draft", calculation_id=calculation.id,
                                  currency=store.currency, created_by_employee_id=actor_id, parameter_snapshot=snapshot)
    db.add(version)
    db.flush()
    if quote_row:
        add_quoted_line(db, product, version, gap, *quote_row)
    plan.current_version_id = version.id
    alert.status = "processing"
    alert.defer_until = None
    record_action(db, store_id, actor_id, "purchase_plan_drafted", "purchase_plan", plan.id,
                  after={"alert_id": str(alert.id), "calculation_id": str(calculation.id), "quote_required": quote_row is None},
                  reason=payload.note, key=key)
    db.flush()
    return plan_detail(db, store_id, plan.id)


def order_query(store_id):
    order, line, execution = PurchaseOrder, PurchaseOrderLine, ExecutionRecord
    execution_id = sa.select(execution.id).where(
        execution.store_id == order.store_id, execution.target_type == "purchase_order",
        execution.target_id == order.id,
    ).order_by(execution.created_at.desc(), execution.id).limit(1).scalar_subquery()
    outstanding = sa.select(sa.func.coalesce(sa.func.sum(
        sa.func.greatest(line.quantity - line.received_qty, 0),
    ), 0)).where(line.purchase_order_id == order.id).scalar_subquery()
    return sa.select(order, Store, Supplier, execution_id.label("execution_id"), outstanding.label("outstanding")).join(
        Store, Store.id == order.store_id,
    ).join(Supplier, (Supplier.id == order.supplier_id) & (Supplier.store_id == order.store_id)).where(
        order.store_id == store_id,
    )


def order_view(order, store, supplier, execution_id, outstanding):
    return {
        "id": order.id, "store": store_ref(store), "purchase_no": order.purchase_no,
        "status": order.status, "created_at": order.created_at, "confirmation_id": order.confirmation_id,
        "external_ref": order.external_ref, "plan_version_id": order.plan_version_id,
        "total": money(order.total_amount, order.currency), "outstanding_qty": 0 if order.status == "cancelled" else outstanding,
        "supplier": {"id": supplier.id, "name": supplier.name}, "execution_id": execution_id,
    }


def list_orders(db, store_id, page, size, status, supplier_id):
    order = PurchaseOrder
    stmt = order_query(store_id)
    if status:
        stmt = stmt.where(order.status == status)
    if supplier_id is not None:
        stmt = stmt.where(order.supplier_id == supplier_id)
    return paginate(db, stmt.order_by(order.created_at.desc(), order.id), page, size, order_view)


def receipt_query(store_id, order_id):
    row = PurchaseReceipt
    return sa.select(row).where(row.store_id == store_id, row.purchase_order_id == order_id).order_by(
        row.received_at.desc(), row.id,
    )


def receipt_view(receipt):
    return {
        "id": receipt.id, "receipt_no": receipt.receipt_no, "status": receipt.status,
        "received_at": receipt.received_at, "source": receipt.source,
        "created_by_employee_id": receipt.created_by_employee_id,
    }


def attach_receipt_lines(db, receipts):
    for receipt in receipts:
        receipt["lines"] = []
    if not receipts:
        return
    indexed = {receipt["id"]: receipt for receipt in receipts}
    line, order_line = PurchaseReceiptLine, PurchaseOrderLine
    shipped = sa.select(sa.func.coalesce(sa.func.sum(sa.func.coalesce(ShipmentLine.shipped_qty, ShipmentLine.quantity)), 0)).where(
        ShipmentLine.purchase_receipt_line_id == line.id,
    ).correlate(line).scalar_subquery()
    rows = db.execute(sa.select(line, order_line.product_id, shipped)
        .join(order_line, order_line.id == line.purchase_order_line_id)
        .where(line.receipt_id.in_(indexed)).order_by(line.created_at, line.id))
    for item, product_id, shipped_qty in rows:
        indexed[item.receipt_id]["lines"].append({
            "id": item.id, "purchase_order_line_id": item.purchase_order_line_id, "product_id": product_id,
            "quantity": item.quantity, "batch_no": item.batch_no, "over_receipt_qty": item.over_receipt_qty,
            "discrepancy_type": item.discrepancy_type, "available_to_ship_qty": max(0, item.quantity - shipped_qty),
        })


def list_receipts(db, store_id, order_id, page, size):
    scoped_record(db, PurchaseOrder, store_id, order_id, "采购单")
    result = paginate(db, receipt_query(store_id, order_id), page, size, receipt_view)
    attach_receipt_lines(db, result["items"])
    return result


def order_detail(db, store_id, order_id):
    order = scoped_record(db, PurchaseOrder, store_id, order_id, "采购单")
    data = order_view(*db.execute(order_query(store_id).where(PurchaseOrder.id == order_id)).one())
    line = PurchaseOrderLine
    rows = db.execute(sa.select(line, Product)
        .join(Product, (Product.id == line.product_id) & (Product.store_id == store_id))
        .where(line.purchase_order_id == order_id).order_by(line.created_at, line.id))
    data["lines"] = [{
        "id": item.id, "product_id": product.id, "product": product_ref(product),
        "supplier_quote_id": item.supplier_quote_id, "quantity": item.quantity, "received_qty": item.received_qty,
        "unit_price": money(item.unit_price, item.currency), "amount": money(item.amount, item.currency),
        "currency": item.currency,
    } for item, product in rows]
    receipts = [receipt_view(receipt) for receipt in db.scalars(receipt_query(store_id, order_id))]
    attach_receipt_lines(db, receipts)
    data["receipts"] = receipts
    data["allowed_actions"] = ["cancel"] if cancellation_executions(db, order) is not None else []
    return data


class CancelPurchaseOrder(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500, pattern=r"^[^\x00]+$")]


def cancellation_executions(db, order):
    if order.status != "confirmed" or order.external_ref:
        return None
    receipt = db.scalar(sa.select(PurchaseReceipt.id).where(
        PurchaseReceipt.store_id == order.store_id, PurchaseReceipt.purchase_order_id == order.id,
        PurchaseReceipt.status == "posted",
    ).limit(1))
    received = db.scalar(sa.select(PurchaseOrderLine.id).where(
        PurchaseOrderLine.purchase_order_id == order.id, PurchaseOrderLine.received_qty > 0,
    ).limit(1))
    if receipt or received:
        return None
    executions = db.scalars(sa.select(ExecutionRecord).filter_by(
        store_id=order.store_id, target_type="purchase_order", target_id=order.id,
    )).all()
    if not executions or any(
        item.status not in ("pending", "cancelled") or item.external_ref or item.started_at for item in executions
    ):
        return None
    return executions


def cancel_purchase_order(db, store_id, actor_id, order_id, payload, key):
    lock_store_writes(db, store_id)
    action = "purchase_order_cancelled"
    request = {"order_id": str(order_id), "reason": payload.reason}
    prior = db.scalar(sa.select(AuditLog).filter_by(
        store_id=store_id, actor_id=actor_id, action=action, request_id=key,
    ))
    if prior:
        if prior.after_data["request"] != request:
            raise conflict("请求编号已用于其他采购单操作", "IDEMPOTENCY_CONFLICT")
        return prior.after_data["result"]
    order = scoped_record(db, PurchaseOrder, store_id, order_id, "采购单")
    executions = cancellation_executions(db, order)
    if executions is None:
        raise conflict("仅可取消尚未提交给供应商且未收货的采购单")
    order.status = "cancelled"
    now = clock(db)
    for execution in executions:
        if execution.status == "pending":
            execution.status = "cancelled"
            execution.finished_at = now
    version = db.get_one(PurchasePlanVersion, order.plan_version_id)
    plan = scoped_record(db, PurchasePlan, store_id, version.plan_id, "采购方案")
    if plan.current_version_id == version.id and plan.status == "confirmed":
        plan.status = "cancelled"
        if plan.source_alert_id:
            alert = scoped_record(db, ReplenishmentAlert, store_id, plan.source_alert_id, "补货预警")
            if alert.status == "processing":
                alert.status = "open"
    db.flush()
    result = jsonable_encoder(order_view(*db.execute(order_query(store_id).where(PurchaseOrder.id == order_id)).one()))
    record_action(db, store_id, actor_id, action, "purchase_order", order.id, before={"status": "confirmed"},
                  after={"request": request, "result": result}, reason=payload.reason, key=key)
    return result


def execution_detail(db, store_id, execution_id):
    row = scoped_record(db, ExecutionRecord, store_id, execution_id, "执行记录")
    return {
        "id": row.id, "action_type": row.action_type, "target_type": row.target_type, "target_id": row.target_id,
        "status": row.status, "request_id": row.request_id, "external_ref": row.external_ref,
        "next_check_at": row.next_check_at, "updated_at": row.updated_at, "error_code": row.error_code,
    }


def shipment_query(store_id):
    row = Shipment
    return sa.select(row, Store, PurchaseOrder.purchase_no).join(
        Store, Store.id == row.store_id,
    ).outerjoin(
        PurchaseOrder, (PurchaseOrder.id == row.purchase_order_id) & (PurchaseOrder.store_id == row.store_id),
    ).where(row.store_id == store_id)


def shipment_view(shipment, store, purchase_no):
    return {
        "id": shipment.id, "store": store_ref(store), "shipment_no": shipment.shipment_no,
        "purchase_order_id": shipment.purchase_order_id, "purchase_no": purchase_no,
        "status": shipment.status, "channel": shipment.channel, "route": shipment.route,
        "eta_date": shipment.eta_date, "dispatched_on": shipment.dispatched_on, "available_on": shipment.available_on,
        "source": shipment.source, "external_ref": shipment.external_ref,
        "data_as_of": shipment.updated_at, "simulated": shipment.source == "demo",
        "lines": [],
    }


def attach_shipment_lines(db, store_id, shipments):
    if not shipments:
        return
    indexed = {shipment["id"]: shipment for shipment in shipments}
    line = ShipmentLine
    rows = db.execute(sa.select(line, Product)
        .join(Product, (Product.id == line.product_id) & (Product.store_id == store_id))
        .where(line.shipment_id.in_(indexed)).order_by(line.created_at, line.id))
    for item, product in rows:
        indexed[item.shipment_id]["lines"].append({
            "id": item.id, "product_id": product.id, "product": product_ref(product),
            "quantity": item.quantity, "batch_no": item.batch_no,
            "shipped_qty": item.shipped_qty, "received_qty": item.received_qty,
            "purchase_receipt_line_id": item.purchase_receipt_line_id,
        })
    for shipment in shipments:
        shipment["planned_qty"] = sum(line["quantity"] for line in shipment["lines"])


def attach_shipment_progress(db, store_id, shipments):
    if not shipments:
        return
    indexed = {shipment["id"]: shipment for shipment in shipments}
    event = LogisticsEvent
    event_fields = {"pickup": "shipped_qty", "departure": "shipped_qty",
                    "delivered": "signed_qty", "fulfillable": "fulfillable_qty"}
    quantities = db.execute(sa.select(event.shipment_id, event.event_type, event.quantity)
        .where(event.shipment_id.in_(indexed), event.event_type.in_(event_fields), event.quantity.is_not(None))
        .distinct(event.shipment_id, event.event_type)
        .order_by(event.shipment_id, event.event_type, event.occurred_at.desc(), event.id.desc()))
    for shipment_id, event_type, quantity in quantities:
        shipment = indexed[shipment_id]
        field = event_fields[event_type]
        if event_type == "pickup":
            shipment.setdefault(field, quantity)
        else:
            shipment[field] = quantity

    receipt = FbaReceipt
    totals = db.execute(sa.select(receipt.shipment_id, sa.func.sum(receipt.total_received_qty),
                                  sa.func.sum(receipt.difference_qty))
        .where(receipt.store_id == store_id, receipt.shipment_id.in_(indexed))
        .group_by(receipt.shipment_id))
    for shipment_id, received, difference in totals:
        indexed[shipment_id].update(fba_received_qty=received, difference_qty=difference)

    for shipment in shipments:
        status = shipment["status"]
        if status == "created":
            shipment.setdefault("shipped_qty", 0)
        if status in ("created", "shipped", "in_transit", "customs"):
            shipment.setdefault("fba_received_qty", 0)
            shipment.setdefault("difference_qty", 0)
        if "shipped_qty" in shipment:
            shipment["in_transit_qty"] = shipment["shipped_qty"] if status in ("shipped", "in_transit", "customs") else 0
        lines = shipment["lines"]
        if lines and all(line["shipped_qty"] is not None for line in lines):
            shipped = sum(line["shipped_qty"] for line in lines)
            received = sum(line["received_qty"] for line in lines)
            shipment.update(shipped_qty=shipped, fba_received_qty=received,
                            fulfillable_qty=received, in_transit_qty=shipped - received, difference_qty=0)
            shipment["can_edit_quantities"] = True
        elif len(lines) == 1 and shipment.get("shipped_qty") is not None:
            shipped = shipment["shipped_qty"]
            received = shipment.get("fba_received_qty", 0)
            if 0 <= received <= shipped:
                lines[0].update(shipped_qty=shipped, received_qty=received)
                shipment["can_edit_quantities"] = True


def list_shipments(db, store_id, page, size, keyword, status):
    row = Shipment
    stmt = shipment_query(store_id)
    if keyword:
        stmt = stmt.where(sa.or_(
            row.shipment_no.icontains(keyword, autoescape=True),
            sa.exists().where(ShipmentLine.shipment_id == row.id,
                              Product.id == ShipmentLine.product_id, Product.store_id == store_id,
                              sa.or_(Product.internal_sku.icontains(keyword, autoescape=True),
                                     ShipmentLine.batch_no.icontains(keyword, autoescape=True))),
        ))
    if status:
        stmt = stmt.where(row.status == status)
    result = paginate(db, stmt.order_by(row.updated_at.desc(), row.id), page, size, shipment_view)
    attach_shipment_lines(db, store_id, result["items"])
    attach_shipment_progress(db, store_id, result["items"])
    return result


def shipment_detail(db, store_id, shipment_id):
    scoped_record(db, Shipment, store_id, shipment_id, "货件")
    data = shipment_view(*db.execute(shipment_query(store_id).where(Shipment.id == shipment_id)).one())
    attach_shipment_lines(db, store_id, [data])
    attach_shipment_progress(db, store_id, [data])
    receipts = {receipt.id: {
        "id": receipt.id, "receipt_no": receipt.receipt_no, "status": receipt.status,
        "received_at": receipt.received_at, "source": receipt.source,
        "total_received_qty": receipt.total_received_qty, "difference_qty": receipt.difference_qty, "lines": [],
    } for receipt in db.scalars(sa.select(FbaReceipt).where(
        FbaReceipt.store_id == store_id, FbaReceipt.shipment_id == shipment_id,
    ).order_by(FbaReceipt.received_at.desc(), FbaReceipt.id))}
    if receipts:
        for line in db.scalars(sa.select(FbaReceiptLine).where(
            FbaReceiptLine.fba_receipt_id.in_(receipts),
        ).order_by(FbaReceiptLine.id)):
            receipts[line.fba_receipt_id]["lines"].append({
                "id": line.id, "product_id": line.product_id, "received_qty": line.received_qty,
                "difference_qty": line.difference_qty, "discrepancy_type": line.discrepancy_type, "note": line.note,
            })
    data["fba_receipts"] = list(receipts.values())
    if data["simulated"] and data["status"] in ("shipped", "in_transit", "delivered", "fba_received"):
        data["can_simulate_next"] = bool(db.scalar(sa.select(LogisticsEvent.id).filter_by(
            shipment_id=shipment_id, dedup_key=f"shipment-created:{shipment_id}", source="demo",
        )))
    return data


def shipment_timeline(db, store_id, shipment_id):
    scoped_record(db, Shipment, store_id, shipment_id, "货件")
    row = LogisticsEvent
    events = [{
        "id": event.id, "event_type": event.event_type, "occurred_at": event.occurred_at,
        "source": event.source, "quantity": event.quantity, "details": event.details,
    } for event in db.scalars(sa.select(row).where(row.shipment_id == shipment_id))]
    changes = db.scalars(sa.select(AuditLog).filter_by(
        store_id=store_id, action="shipment_quantities_updated", target_id=shipment_id,
    ))
    for change in changes:
        totals = change.after_data["result"]
        events.append({
            "id": change.id, "event_type": "quantity_update", "occurred_at": change.created_at,
            "source": "manual", "details": {
                "note": f"计划 {totals['planned_qty']} 件，已发 {totals['shipped_qty']} 件，接收 {totals['fba_received_qty']} 件",
            },
        })
    events.sort(key=lambda event: (event["occurred_at"], event["id"]))
    return {"events": events, "timeline": [], "delay_reasons": []}
