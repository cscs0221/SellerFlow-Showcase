from datetime import date, timedelta
from decimal import Decimal
from math import ceil
from typing import Annotated, Literal
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import sqlalchemy as sa
from fastapi.encoders import jsonable_encoder
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.models.accounts import Store
from app.models.catalog import Product
from app.models.commerce import DailySale, FbaInventorySnapshot, InventoryBalance, InventoryLedgerEntry
from app.models.operations import AuditLog
from app.models.procurement import ReplenishmentAlert, ReplenishmentCalculation, ReplenishmentRule
from app.services.auth_limits import clock
from app.services.buyer_common import conflict, digest, missing
from app.core.api_errors import ApiError
from app.services.ops_catalog import lock_store_writes, record_action
from app.services.ops_inventory import ACTIVE_ALERT_STATUSES, ALERT_DELETE_ACTION, alert_deleted, alert_query, alert_view, product_ref, scoped_record
from app.services.replenishment_timing import lead_time_evidence

DayCount = Annotated[int, Field(ge=0, le=365)]


class ScanRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scope: Literal["all", "product"]
    product_id: UUID | None = None

    @model_validator(mode="after")
    def match_scope(self):
        if (self.scope == "product") != (self.product_id is not None):
            raise ValueError("单商品扫描需要指定商品")
        return self


class RuleUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lead_time_mode: Literal["auto", "manual"] | None = None
    lead_time_days: DayCount
    planning_days: Annotated[int, Field(ge=1, le=365)]
    safety_days: DayCount | None = None
    safety_stock_qty: Annotated[int, Field(ge=0, le=100_000_000)] | None = None
    warning_window_days: DayCount
    scan_interval_hours: Annotated[int, Field(ge=1, le=8760)]
    expected_version: Annotated[int, Field(ge=0)]
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500, pattern=r"^[^\x00]+$")]

    @model_validator(mode="after")
    def check_safety_basis(self):
        if (self.safety_days is None) == (self.safety_stock_qty is None):
            raise ValueError("请选择一项安全库存口径")
        return self


def save_rule(db, store_id, actor_id, product_id, payload, key):
    lock_store_writes(db, store_id)
    product = scoped_record(db, Product, store_id, product_id, "商品")
    if product.status == "archived":
        raise missing("商品不存在")
    inputs = payload.model_dump(mode="json")
    if payload.lead_time_mode is None:
        inputs.pop("lead_time_mode")
    prior = db.scalar(sa.select(AuditLog).filter_by(store_id=store_id, actor_id=actor_id,
                      action="replenishment_rule_saved", request_id=key))
    if prior:
        if prior.target_id != product_id or prior.after_data["inputs"] != inputs:
            raise conflict("请求编号已用于另一项参数变更", "IDEMPOTENCY_CONFLICT")
        return prior.after_data["rule"]
    existing = db.scalar(sa.select(ReplenishmentRule).filter_by(store_id=store_id, product_id=product_id, status="active"))
    if (existing.version if existing else 0) != payload.expected_version:
        raise conflict("补货参数已更新，请刷新后再试", "VERSION_CONFLICT")
    last_version = db.scalar(sa.select(sa.func.max(ReplenishmentRule.version)).filter_by(
        store_id=store_id, product_id=product_id,
    )) or 0
    if existing:
        existing.status = "disabled"
        db.flush()
    values = payload.model_dump(exclude={"expected_version", "reason", "lead_time_mode"})
    values["safety_days"] = values["safety_days"] or 0
    config = dict(existing.config) if existing else {}
    config["lead_time_mode"] = payload.lead_time_mode or config.get("lead_time_mode", "auto")
    rule = ReplenishmentRule(store_id=store_id, product_id=product_id, version=last_version + 1,
                             status="active", config=config, **values)
    db.add(rule)
    store = db.get_one(Store, store_id)
    if product.status == "active" and store.shipping_market:
        db.flush()
        calculate(db, store, product, uuid4(), clock(db))
    result = {"product_id": str(product_id), "status": rule.status, "version": rule.version,
              "lead_time_mode": config["lead_time_mode"], **values}
    record_action(db, store_id, actor_id, "replenishment_rule_saved", "product", product_id,
                  after={"inputs": inputs, "rule": result}, key=key, reason=payload.reason)
    return result


RecordedQuantity = Annotated[int, Field(strict=True, ge=0, le=2_147_483_647)]
RecordReason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500, pattern=r"^[^\x00]+$")]


class DomesticCount(BaseModel):
    model_config = ConfigDict(extra="forbid")

    on_hand_qty: RecordedQuantity
    reserved_qty: RecordedQuantity
    expected_available_date: date | None = None
    expected_version: Annotated[int, Field(ge=0)]


class DailyCount(BaseModel):
    model_config = ConfigDict(extra="forbid")

    stat_date: date
    units_sold: RecordedQuantity


class ReplenishmentInputs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    domestic: DomesticCount | None = None
    sales: list[DailyCount] = Field(default_factory=list, max_length=28)
    reason: RecordReason

    @model_validator(mode="after")
    def verify_values(self):
        dates = {row.stat_date for row in self.sales}
        if self.domestic is None and not dates:
            raise ValueError("请至少录入一项库存或销量")
        if len(dates) != len(self.sales):
            raise ValueError("同一日期只能录入一条销量")
        if self.domestic and self.domestic.reserved_qty > self.domestic.on_hand_qty:
            raise ValueError("已占用库存不能超过在库库存")
        return self


def record_inputs(db, store_id, actor_id, product_id, payload, key):
    lock_store_writes(db, store_id)
    product = scoped_record(db, Product, store_id, product_id, "商品")
    if product.status != "active":
        raise conflict("请为在售商品录入补货数据")
    request = payload.model_dump(mode="json")
    prior = db.scalar(sa.select(AuditLog).filter_by(store_id=store_id, actor_id=actor_id,
                      action="replenishment_inputs_recorded", request_id=key))
    if prior:
        if prior.target_id != product_id or prior.after_data["request"] != request:
            raise conflict("请求编号已用于另一项补货数据", "IDEMPOTENCY_CONFLICT")
        return prior.after_data["receipt"]
    store = db.get_one(Store, store_id)
    now = clock(db)
    today = now.astimezone(ZoneInfo(store.timezone)).date()
    params = {"store_id": store_id, "product_id": product_id}
    receipt = {"inventory_recorded": False, "sales_days": len(payload.sales)}
    if payload.domestic:
        entered = payload.domestic
        balance = db.scalar(sa.select(InventoryBalance).filter_by(**params).with_for_update())
        if (balance.version if balance else 0) != entered.expected_version:
            raise conflict("国内库存已被更新，请刷新后重新录入", "VERSION_CONFLICT")
        previous_eta = balance.expected_available_date if balance else None
        eta = entered.expected_available_date if "expected_available_date" in entered.model_fields_set else previous_eta
        if eta and eta != previous_eta and eta < today:
            raise ApiError(422, "VALIDATION_ERROR", "预计到海外仓日期不能早于今天")
        delta = entered.on_hand_qty - (balance.on_hand_qty if balance else 0)
        if balance is None:
            balance = InventoryBalance(**params, version=1)
            db.add(balance)
        else:
            balance.version += 1
        balance.on_hand_qty = entered.on_hand_qty
        balance.reserved_qty = entered.reserved_qty
        balance.available_qty = entered.on_hand_qty - entered.reserved_qty
        balance.expected_available_date = eta if balance.available_qty else None
        balance.source, balance.data_as_of = "ledger", now
        if delta:
            db.add(InventoryLedgerEntry(**params, movement_type="adjustment", quantity_delta=delta,
                reference_type="stock_count", occurred_at=now, source="manual",
                idempotency_key=digest(f"stock-count:{store_id}:{actor_id}:{key}")))
        receipt["inventory_recorded"] = True
    if payload.sales and not store.shipping_market:
        raise conflict("请先设置店铺站点")
    for sold in payload.sales:
        if not today - timedelta(days=28) <= sold.stat_date < today:
            raise ApiError(422, "VALIDATION_ERROR", "请选择过去 28 天内已结束的日期")
        latest = db.scalar(sa.select(DailySale).filter_by(
            **params, marketplace=store.shipping_market, stat_date=sold.stat_date,
        ).order_by(DailySale.data_as_of.desc(), DailySale.version.desc(), DailySale.id.desc()).limit(1))
        if latest and latest.source == "platform":
            raise conflict("该日已有平台销量，请通过原来源修正")
        version = db.scalar(sa.select(sa.func.max(DailySale.version)).filter_by(
            **params, marketplace=store.shipping_market, stat_date=sold.stat_date, source="imported",
        )) or 0
        db.add(DailySale(**params, marketplace=store.shipping_market, stat_date=sold.stat_date,
                        units_sold=sold.units_sold, source="imported", version=version + 1, data_as_of=now))
    if store.shipping_market:
        db.flush()
        calculate(db, store, product, uuid4(), now)
    record_action(db, store_id, actor_id, "replenishment_inputs_recorded", "product", product_id,
                  after={"request": request, "receipt": receipt}, reason=payload.reason, key=key)
    return receipt


SUPPLY = sa.text("""
    SELECT events.source_type, events.quantity,
           CASE WHEN events.source_type = 'domestic_available' THEN balances.expected_available_date
                ELSE events.available_date END AS available_date, events.data_as_of
    FROM supply_events AS events
    LEFT JOIN inventory_balances AS balances ON events.source_type = 'domestic_available'
         AND events.source_id = balances.id AND events.store_id = balances.store_id
    LEFT JOIN shipment_lines AS legacy_line ON events.source_type = 'shipment_in_transit'
         AND events.source_id = legacy_line.id
    WHERE events.store_id = :store_id AND events.product_id = :product_id
      AND source_type IN ('purchase_pending', 'shipment_in_transit', 'domestic_available')
      AND legacy_line.shipped_qty IS NULL
    UNION ALL
    SELECT 'shipment_in_transit', line.shipped_qty - line.received_qty,
           shipment.eta_date, GREATEST(shipment.updated_at, line.updated_at)
    FROM shipment_lines AS line
    JOIN shipments AS shipment ON shipment.id = line.shipment_id
    WHERE shipment.store_id = :store_id AND line.product_id = :product_id
      AND line.shipped_qty > line.received_qty
""")


def calculate(db, store, product, batch_id, now):
    market = store.shipping_market
    today = now.astimezone(ZoneInfo(store.timezone)).date()
    scope = {"store_id": store.id, "product_id": product.id}
    stock = db.scalar(sa.select(FbaInventorySnapshot).filter_by(**scope, marketplace=market)
                      .where(FbaInventorySnapshot.data_as_of <= now).order_by(
                          FbaInventorySnapshot.data_as_of.desc(), FbaInventorySnapshot.version.desc(),
                          FbaInventorySnapshot.id.desc()).limit(1))
    domestic = db.scalar(sa.select(InventoryBalance).filter_by(**scope))
    rule = db.scalar(sa.select(ReplenishmentRule).filter_by(**scope, status="active"))
    sales = db.scalars(sa.select(DailySale).filter_by(**scope, marketplace=market).where(
        DailySale.stat_date >= today - timedelta(days=28), DailySale.stat_date < today,
        DailySale.data_as_of <= now,
    ).distinct(DailySale.stat_date).order_by(
        DailySale.stat_date.desc(), DailySale.data_as_of.desc(), DailySale.version.desc(), DailySale.id.desc(),
    )).all()
    supply = db.execute(SUPPLY, scope).all()

    problems = []
    if not stock:
        problems.append("缺少当前站点 FBA 库存")
    elif now - stock.data_as_of > timedelta(hours=24):
        problems.append("FBA 库存超过 24 小时未更新")
    if not domestic:
        problems.append("缺少国内库存余额")
    elif now - domestic.data_as_of > timedelta(hours=24):
        problems.append("国内库存超过 24 小时未更新")
    if not rule:
        problems.append("未配置补货参数")
    if len(sales) < 7:
        problems.append(f"近 28 天仅有 {len(sales)} 天销量记录，至少需要 7 天")
    elif today - sales[0].stat_date > timedelta(days=2):
        problems.append("最近销量记录超过 48 小时未更新")
    timing = lead_time_evidence(db, store.id, product.id, rule, now, today) if rule else {}
    horizon = timing["lead_time_days"] + rule.planning_days if rule else None
    horizon_end = today + timedelta(days=horizon) if horizon is not None else None
    usable_supply = []
    supply_basis = []
    for row in supply:
        if row.available_date is None:
            basis = "missing_date"
        elif row.available_date < today or now - row.data_as_of > timedelta(days=7):
            basis = "expired"
        else:
            usable_supply.append(row)
            basis = "outside_horizon" if horizon_end and row.available_date > horizon_end else "included"
        supply_basis.append({
            "source": row.source_type, "quantity": row.quantity,
            "available_date": row.available_date.isoformat() if row.available_date else None, "basis": basis,
        })

    timestamps = [row.data_as_of for row in [stock, domestic, *sales, *usable_supply] if row]
    inputs = {
        "marketplace": market, "fba_fulfillable_qty": stock.fulfillable_qty if stock else None,
        "fba_source": stock.source if stock else None, "domestic_available_qty": domestic.available_qty if domestic else None,
        "domestic_source": domestic.source if domestic else None,
        "sales_sources": sorted({row.source for row in sales}),
        "sales_sample_days": len(sales), "rule_version": rule.version if rule else None,
        "domestic_available_date": domestic.expected_available_date.isoformat()
        if domestic and domestic.expected_available_date else None,
        "supply_events": sorted(supply_basis, key=lambda row: (row["available_date"] or "9999-12-31", row["source"])),
    }
    if rule:
        inputs.update(timing, planning_days=rule.planning_days, horizon_end_date=horizon_end.isoformat(),
                      new_purchase_available_date=(today + timedelta(days=timing["lead_time_days"])).isoformat())
    calc = ReplenishmentCalculation(**scope, calculation_batch=str(batch_id), calculation_at=now,
        data_as_of=min(timestamps, default=now), formula_version="replenishment-v2", risk_level="none",
        inputs_snapshot=inputs, result_snapshot={"missing_inputs": problems, "data_quality": "incomplete" if problems else "ready"})
    risk_type = "data_quality" if problems else None
    if not problems:
        demand = Decimal(sum(row.units_sold for row in sales)) / len(sales)
        safety = Decimal(rule.safety_stock_qty) if rule.safety_stock_qty is not None else demand * rule.safety_days
        arrivals = sorted((row.available_date, row.quantity) for row in usable_supply)
        supply_now = stock.fulfillable_qty
        available = supply_now
        next_arrival = iter(arrivals)
        arrival = next(next_arrival, None)
        for day in range(horizon + rule.warning_window_days + 1):
            date = today + timedelta(days=day)
            while arrival is not None and arrival[0] <= date:
                available += arrival[1]
                arrival = next(next_arrival, None)
            if available - demand * day < safety:
                calc.risk_date = date
                calc.latest_order_date = date - timedelta(days=timing["lead_time_days"])
                break
        projected = supply_now + sum(qty for date, qty in arrivals if date <= today + timedelta(days=horizon)) - demand * horizon
        gap = ceil(max(Decimal(0), safety - projected))
        calc.inputs_snapshot.update(average_daily_sales=str(round(demand, 3)), safety_stock_qty=str(safety))
        calc.result_snapshot.update(quantity_gap=gap, projected_available_qty=str(round(projected, 3)))
        if calc.latest_order_date:
            days = (calc.latest_order_date - today).days
            if days <= rule.warning_window_days:
                calc.risk_level = "urgent" if days <= 0 else "high" if days <= 3 else "medium"
                risk_type = "timing_risk"
        if calc.risk_level == "none" and gap:
            calc.risk_level = "observe"
    db.add(calc)
    db.flush()
    update_alert(db, calc, risk_type, now)
    return bool(problems)


def update_alert(db, calc, risk_type, now):
    scope = {"store_id": calc.store_id, "product_id": calc.product_id}
    active = db.scalars(sa.select(ReplenishmentAlert).filter_by(**scope).where(
        ReplenishmentAlert.status.in_(ACTIVE_ALERT_STATUSES),
        ReplenishmentAlert.risk_type.in_(("data_quality", "timing_risk")),
    )).all()
    current = next((row for row in active if row.risk_type == risk_type), None)
    for row in active:
        # Incomplete data cannot prove that a prior timing alert has cleared.
        if row.risk_type != risk_type and risk_type != "data_quality":
            row.status = "resolved"
            row.resolved_at = now
            row.defer_until = None
    if risk_type is None:
        return
    if current is None:
        key = f"{calc.store_id}:{calc.product_id}:{risk_type}"
        prior = db.scalar(sa.select(ReplenishmentAlert.id).filter_by(dedup_key=key)
                          .order_by(ReplenishmentAlert.last_evaluated_at.desc()).limit(1))
        current = ReplenishmentAlert(**scope, risk_type=risk_type, dedup_key=key, status="open",
                                      previous_alert_id=prior, first_seen_at=now)
        db.add(current)
    level = "medium" if risk_type == "data_quality" else calc.risk_level
    severity = {"urgent": 3, "high": 2, "medium": 1}
    escalated = severity.get(level, 0) > severity.get(current.risk_level, 0)
    due = current.defer_until is not None and current.defer_until <= now
    if current.status in ("deferred", "acknowledged") and (due or escalated):
        current.status = "open"
        current.defer_until = None
    current.risk_level = level
    current.latest_calculation_id = calc.id
    current.last_evaluated_at = now


def start_scan(db, store_id, actor_id, payload, key):
    lock_store_writes(db, store_id)
    store = db.get_one(Store, store_id)
    request = payload.model_dump(mode="json")
    prior = db.scalar(sa.select(AuditLog).filter_by(store_id=store_id, actor_id=actor_id,
                      action="replenishment_scanned", request_id=key))
    if prior is not None:
        if prior.after_data["scope"] != request:
            raise conflict("请求编号已用于另一项扫描", "IDEMPOTENCY_CONFLICT")
        return prior.after_data["progress"]

    query = sa.select(Product).filter_by(store_id=store_id, status="active").order_by(Product.id)
    if payload.product_id:
        query = query.where(Product.id == payload.product_id)
    products = db.scalars(query).all()
    if payload.product_id and not products:
        raise missing("在售商品不存在")
    batch_id, now = uuid4(), clock(db)
    incomplete = sum(calculate(db, store, product, batch_id, now) for product in products)
    progress = {"batch_id": str(batch_id), "status": "succeeded", "processed": len(products),
                "incomplete": incomplete, "failed": 0, "data_as_of": now.isoformat()}
    record_action(db, store_id, actor_id, "replenishment_scanned", "replenishment_scan", batch_id,
                  after={"scope": request, "progress": progress}, key=key)
    return progress


def scan_progress(db, store_id, batch_id):
    row = db.scalar(sa.select(AuditLog).filter_by(
        store_id=store_id, action="replenishment_scanned", target_id=batch_id,
    ))
    if row is None:
        raise missing("补货扫描批次不存在")
    return row.after_data["progress"]


class AlertAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["acknowledge", "defer"]
    reason: RecordReason | None = None
    defer_until: AwareDatetime | None = None


def act_on_alert(db, store_id, actor_id, alert_id, payload, key):
    lock_store_writes(db, store_id)
    action = "replenishment_alert_action"
    request = {"alert_id": str(alert_id), "input": payload.model_dump(mode="json")}
    prior = db.scalar(sa.select(AuditLog).filter_by(
        store_id=store_id, actor_id=actor_id, action=action, request_id=key,
    ))
    if prior:
        if prior.after_data["request"] != request:
            raise conflict("请求编号已用于其他预警处理", "IDEMPOTENCY_CONFLICT")
        return prior.after_data["result"]
    alert = scoped_record(db, ReplenishmentAlert, store_id, alert_id, "补货预警")
    if alert.status not in ("open", "acknowledged"):
        raise conflict("当前预警状态不允许确认或延后")
    previous = alert.status
    if payload.action == "defer":
        if not payload.reason or not payload.defer_until or payload.defer_until <= clock(db):
            raise ApiError(422, "VALIDATION_ERROR", "延后需填写原因，并选择晚于当前时间的提醒时间")
        alert.status, alert.defer_until = "deferred", payload.defer_until
    else:
        alert.status, alert.defer_until = "acknowledged", None
    db.flush()
    result = jsonable_encoder(alert_view(*db.execute(
        alert_query(store_id).where(ReplenishmentAlert.id == alert_id),
    ).one()))
    record_action(db, store_id, actor_id, action, "replenishment_alert", alert_id,
                  before={"status": previous}, after={"request": request, "result": result},
                  reason=payload.reason, key=key)
    return result


def reopen_due_alerts(db, store_id, now):
    alert = ReplenishmentAlert
    db.execute(sa.update(alert).where(alert.store_id == store_id, alert.status == "deferred",
                                     alert.defer_until <= now).values(status="open", defer_until=None))


def delete_resolved_alert(db, store_id, actor_id, alert_id):
    lock_store_writes(db, store_id)
    alert = scoped_record(db, ReplenishmentAlert, store_id, alert_id, "补货预警")
    if alert.status != "resolved":
        raise conflict("仅能删除已解决的补货预警")
    if not db.scalar(sa.select(alert_deleted(ReplenishmentAlert)).where(ReplenishmentAlert.id == alert.id)):
        record_action(db, store_id, actor_id, ALERT_DELETE_ACTION, "replenishment_alert", alert.id,
                      before={"status": alert.status})
    return {"deleted": True}
