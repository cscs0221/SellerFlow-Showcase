from datetime import timedelta
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

import sqlalchemy as sa
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError

from app.core.api_errors import ApiError
from app.models.accounts import EmployeeAccount, StorePolicy
from app.models.catalog import Product, ProductCategory
from app.models.operations import AuditLog
from app.services.auth_limits import clock
from app.services.buyer_catalog import effective
from app.services.buyer_common import conflict, missing
from app.services.ops_catalog import lock_store_writes, record_action

PolicyKind = Literal["discount", "after_sales", "sla"]
Reason = Annotated[str, StringConstraints(min_length=1, max_length=500, strip_whitespace=True, pattern=r"^[^\x00]+$")]
Money = Annotated[Decimal, Field(ge=0, max_digits=12, decimal_places=2)]


class Discount(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, StringConstraints(min_length=1, max_length=80, strip_whitespace=True, pattern=r"^[^\x00]+$")] | None = None
    type: Literal["fixed", "percentage"]
    value: Money
    min_subtotal: Money = Decimal(0)
    min_quantity: Annotated[int, Field(ge=0, le=100_000)] = 0
    max_discount: Money | None = None
    scope: Literal["store", "products"] = "store"
    product_ids: list[UUID] = Field(default_factory=list, max_length=500)


class AfterSales(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Annotated[str, StringConstraints(min_length=1, max_length=120, strip_whitespace=True, pattern=r"^[^\x00]+$")]
    terms: Annotated[str, StringConstraints(min_length=1, max_length=4000, strip_whitespace=True, pattern=r"^[^\x00]+$")]
    application_days: Annotated[int, Field(ge=1, le=730)] | None = None
    refund_limit: Money | None = None


class ServiceSLA(BaseModel):
    model_config = ConfigDict(extra="forbid")

    first_response_hours: Annotated[int, Field(ge=1, le=8760)]
    resolution_hours: Annotated[int, Field(ge=1, le=8760)]


class PolicyDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    config: dict
    reason: Reason | None = None


class PublishPolicy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Reason | None = None
    expected_active_version: Annotated[int, Field(ge=0)] | None = None


class StopDiscount(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Reason | None = None


def policy_view(row, name=None):
    return {
        "id": str(row.id), "version": row.version_no, "status": row.status, "config": row.config,
        "reason": row.change_reason, "created_by": name,
        "created_at": row.created_at.isoformat(),
        "effective_from": row.effective_from.isoformat() if row.effective_from else None,
        "effective_to": row.effective_to.isoformat() if row.effective_to else None,
    }


def effective_policy(db, store_id, kind):
    return db.scalar(effective(sa.select(StorePolicy).filter_by(store_id=store_id, policy_type=kind), StorePolicy))


def validate_discount_products(db, store_id, config):
    products = config.get("product_ids", [])
    if config.get("scope") != "products":
        return
    ids = {UUID(product) for product in products}
    found = set(db.scalars(sa.select(Product.id).join(ProductCategory).where(
        Product.id.in_(ids), Product.store_id == store_id, Product.status == "active",
        ProductCategory.status == "active",
    )))
    if not ids or found != ids:
        raise ApiError(422, "VALIDATION_ERROR", "请选择本店在售商品")


def attach_policy_products(db, store_id, policies):
    ids = {UUID(value) for row in policies if row for value in row["config"].get("product_ids", [])}
    if not ids:
        return
    products = {str(item.id): {"id": str(item.id), "title": item.title, "internal_sku": item.internal_sku}
                for item in db.scalars(sa.select(Product).where(Product.store_id == store_id, Product.id.in_(ids)))}
    for row in policies:
        if row and row["config"].get("scope") == "products":
            row["products"] = [products[id_] for id_ in row["config"]["product_ids"] if id_ in products]


def list_policies(db, store_id, kind, *, admin):
    base = sa.select(StorePolicy, EmployeeAccount.display_name).join(
        EmployeeAccount, StorePolicy.created_by_employee_id == EmployeeAccount.id,
    ).where(StorePolicy.store_id == store_id, StorePolicy.policy_type == kind)
    live = db.execute(effective(base, StorePolicy).order_by(StorePolicy.version_no.desc())).all()
    active = [policy_view(*record) for record in live]
    response = {"active": active[0] if active else None, "versions": []}
    if admin:
        response["versions"] = [policy_view(*record) for record in db.execute(
            base.order_by(StorePolicy.version_no.desc()).limit(30),
        )]
    if kind == "discount":
        response["active_rules"] = active
        pending = sa.or_(StorePolicy.status == "draft", sa.and_(
            StorePolicy.status == "active", StorePolicy.effective_from > sa.func.now(),
        ))
        response["pending_rules"] = [] if admin else [policy_view(*record) for record in db.execute(
            base.where(pending).order_by(StorePolicy.version_no.desc()).limit(30),
        )]
        attach_policy_products(db, store_id, [*active, *response["versions"], *response["pending_rules"]])
    return response


def checked_config(kind, raw, currency):
    fields = {"discount": Discount, "after_sales": AfterSales, "sla": ServiceSLA}
    try:
        cfg = fields[kind].model_validate(raw)
    except ValidationError as exc:
        raise ApiError(422, "VALIDATION_ERROR", "请检查规则字段和取值") from exc
    if kind == "discount" and (cfg.value == 0 or (cfg.type == "percentage" and cfg.value > 100)):
        raise ApiError(422, "VALIDATION_ERROR", "优惠值须大于零，百分比不能超过 100")
    if kind == "sla" and cfg.resolution_hours < cfg.first_response_hours:
        raise ApiError(422, "VALIDATION_ERROR", "解决时限不能短于首次响应时限")
    result = cfg.model_dump(mode="json", exclude_none=True)
    if kind == "discount":
        if cfg.scope == "products":
            if not cfg.product_ids:
                raise ApiError(422, "VALIDATION_ERROR", "请至少选择一件适用商品")
            result["product_ids"] = sorted(set(result["product_ids"]))
        elif cfg.product_ids:
            raise ApiError(422, "VALIDATION_ERROR", "请选择指定商品范围后再绑定商品")
        else:
            result.pop("scope")
            result.pop("product_ids")
    if kind != "sla":
        result["currency"] = currency
    return result


def replay_operation(db, scope, action, key, request):
    log = db.scalar(sa.select(AuditLog).filter_by(
        store_id=scope.store.id, actor_id=scope.account.id, action=action, request_id=key,
    ))
    if log and log.after_data["request"] != request:
        raise conflict("请求编号已用于另一项规则操作", "IDEMPOTENCY_CONFLICT")
    return log.after_data["receipt"] if log else None


def save_draft(db, scope, kind, payload, key):
    if kind != "discount" and payload.reason is None:
        raise ApiError(422, "VALIDATION_ERROR", "请填写变更原因")
    lock_store_writes(db, scope.store.id)
    config = checked_config(kind, payload.config, scope.store.currency)
    request = {"kind": kind, "config": config, "reason": payload.reason}
    if prior := replay_operation(db, scope, "store_policy_drafted", key, request):
        return prior
    if kind == "discount":
        validate_discount_products(db, scope.store.id, config)
    version = (db.scalar(sa.select(sa.func.max(StorePolicy.version_no)).filter_by(
        store_id=scope.store.id, policy_type=kind,
    )) or 0) + 1
    row = StorePolicy(store_id=scope.store.id, policy_type=kind, version_no=version,
                      status="draft", config=config, created_by_employee_id=scope.account.id,
                      change_reason=payload.reason)
    db.add(row)
    db.flush()
    receipt = policy_view(row, scope.account.display_name)
    record_action(db, scope.store.id, scope.account.id, "store_policy_drafted", "store_policy", row.id,
                  after={"request": request, "receipt": receipt}, reason=payload.reason, key=key)
    return receipt


def publish_policy(db, scope, kind, policy_id, payload, key):
    if kind != "discount" and (payload.reason is None or payload.expected_active_version is None):
        raise ApiError(422, "VALIDATION_ERROR", "请填写变更原因并提供当前生效版本")
    lock_store_writes(db, scope.store.id)
    request = {"kind": kind, "id": str(policy_id), **payload.model_dump(mode="json")}
    if prior := replay_operation(db, scope, "store_policy_published", key, request):
        return prior
    row = db.scalar(sa.select(StorePolicy).filter_by(id=policy_id, store_id=scope.store.id, policy_type=kind))
    if row is None:
        raise missing("规则版本不存在")
    if row.status != "draft":
        raise conflict("仅草稿可以发布")
    current = None
    if kind == "discount":
        validate_discount_products(db, scope.store.id, row.config)
    else:
        current = db.scalar(sa.select(StorePolicy).filter_by(store_id=scope.store.id, policy_type=kind, status="active"))
        active = effective_policy(db, scope.store.id, kind)
        if (active.version_no if active else 0) != payload.expected_active_version or (current and row.version_no <= current.version_no):
            raise conflict("生效版本已变化，请刷新后保存新的草稿", "VERSION_CONFLICT")
    now = clock(db)
    if current:
        current.status = "expired"
        if current.effective_from is None or current.effective_from < now:
            current.effective_to = now
        db.flush()
    row.status = "active"
    row.effective_from = now
    row.effective_to = None
    receipt = policy_view(row)
    record_action(db, scope.store.id, scope.account.id, "store_policy_published", "store_policy", row.id,
                  before={"version": current.version_no if current else None},
                  after={"request": request, "receipt": receipt}, reason=payload.reason, key=key)
    return receipt


def stop_discount(db, scope, policy_id, payload, key):
    lock_store_writes(db, scope.store.id)
    request = {"id": str(policy_id), "reason": payload.reason}
    if prior := replay_operation(db, scope, "store_discount_disabled", key, request):
        return prior
    row = db.scalar(sa.select(StorePolicy).filter_by(id=policy_id, store_id=scope.store.id, policy_type="discount"))
    if row is None:
        raise missing("优惠券不存在")
    if row.status != "active":
        raise conflict("仅生效中的优惠券可以停用")
    row.status = "disabled"
    now = clock(db)
    if row.effective_from is None or row.effective_from < now:
        row.effective_to = now
    receipt = policy_view(row)
    record_action(db, scope.store.id, scope.account.id, "store_discount_disabled", "store_policy", row.id,
                  before={"status": "active"}, after={"request": request, "receipt": receipt},
                  reason=payload.reason, key=key)
    return receipt


def ticket_deadlines(db, store_id, now):
    policy = effective_policy(db, store_id, "sla")
    if policy is None:
        return {}
    try:
        cfg = ServiceSLA.model_validate(policy.config)
    except ValidationError:
        return {}
    return {
        "sla_due_at": now + timedelta(hours=cfg.first_response_hours),
        "resolution_due_at": now + timedelta(hours=cfg.resolution_hours),
        "sla_policy_version": policy.version_no,
    }


def ticket_sla_view(ticket, now):
    response_time = ticket.first_response_at or ticket.resolved_at or now
    resolution_time = ticket.resolved_at
    if ticket.ticket_type != "after_sales" and ticket.status == "waiting_buyer":
        resolution_time = ticket.last_reply_at
    return {
        "sla_due_at": ticket.sla_due_at.isoformat() if ticket.sla_due_at else None,
        "resolution_due_at": ticket.resolution_due_at.isoformat() if ticket.resolution_due_at else None,
        "sla_policy_version": ticket.sla_policy_version,
        "response_overdue": bool(ticket.sla_due_at and response_time > ticket.sla_due_at),
        "resolution_overdue": bool(ticket.resolution_due_at and (resolution_time or now) > ticket.resolution_due_at),
    }
