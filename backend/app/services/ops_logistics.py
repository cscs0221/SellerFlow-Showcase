from collections import defaultdict
from datetime import date
from typing import Annotated, Literal
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import sqlalchemy as sa
from fastapi.encoders import jsonable_encoder
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints

from app.core.api_errors import ApiError
from app.models.accounts import Store
from app.models.catalog import Product
from app.models.commerce import FbaInventorySnapshot, InventoryBalance, InventoryLedgerEntry
from app.models.logistics import FbaReceipt, FbaReceiptLine, LogisticsEvent, Shipment, ShipmentLine
from app.models.operations import AuditLog
from app.models.procurement import OperationConfirmation, PurchaseOrder, PurchaseOrderLine, PurchaseReceipt, PurchaseReceiptLine
from app.services.auth_limits import clock
from app.services.buyer_common import conflict, digest
from app.services.ops_catalog import lock_store_writes, record_action
from app.services.ops_inventory import scoped_record
from app.services.ops_replenishment import calculate
from app.services.ops_supply import shipment_detail

MAX_QUANTITY = 2_147_483_647
Quantity = Annotated[int, Field(strict=True, ge=1, le=MAX_QUANTITY)]
Batch = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64, pattern=r"^[^\x00]+$")]
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500, pattern=r"^[^\x00]+$")]


class ReceiptLineInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    purchase_order_line_id: UUID
    quantity: Quantity
    batch_no: Batch
    over_receipt_reason: Reason | None = None


class ReceiptInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    received_at: AwareDatetime
    source: Literal["manual"]
    idempotency_key: str
    lines: Annotated[list[ReceiptLineInput], Field(min_length=1, max_length=50)]


class ShipmentLineInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    product_id: UUID
    quantity: Quantity
    batch_no: Batch


class ShipmentInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    channel: Batch
    route: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120, pattern=r"^[^\x00]+$")]
    eta_date: date
    lines: Annotated[list[ShipmentLineInput], Field(min_length=1, max_length=50)]


class ShipmentQuantityLine(BaseModel):
    model_config = ConfigDict(extra="forbid")
    line_id: UUID
    planned_qty: Quantity
    shipped_qty: Annotated[int, Field(strict=True, ge=0, le=MAX_QUANTITY)]
    received_qty: Annotated[int, Field(strict=True, ge=0, le=MAX_QUANTITY)]


class ShipmentQuantitiesInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_updated_at: AwareDatetime
    eta_date: date | None = None
    dispatched_on: date | None = None
    available_on: date | None = None
    lines: Annotated[list[ShipmentQuantityLine], Field(min_length=1, max_length=50)]


class AdvanceShipmentInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_status: Literal["shipped", "in_transit", "delivered", "fba_received"]


def write_receipt(db, store_id, actor_id, action, key, request):
    lock_store_writes(db, store_id)
    prior = db.scalar(sa.select(AuditLog).filter_by(
        store_id=store_id, actor_id=actor_id, action=action, request_id=key,
    ))
    if prior:
        if prior.after_data["request"] != request:
            raise conflict("请求编号已用于其他登记", "IDEMPOTENCY_CONFLICT")
        return prior.after_data["result"]
    return None


def audit(db, store_id, actor_id, action, target_type, target_id, key, request, result):
    snapshot = jsonable_encoder(result)
    record_action(db, store_id, actor_id, action, target_type, target_id,
                  after={"request": request, "result": snapshot}, key=key)
    return snapshot


def is_demo(store):
    return store.slug.startswith("auth-demo-")


def adjust_domestic(db, store_id, product_id, delta, now, record_id, batch_no, source, *, revision=None):
    scope = {"store_id": store_id, "product_id": product_id}
    balance = db.scalar(sa.select(InventoryBalance).filter_by(**scope).with_for_update())
    on_hand = balance.on_hand_qty if balance else 0
    available = balance.available_qty if balance else 0
    if available + delta < 0:
        raise ApiError(409, "INSUFFICIENT_STOCK", "发运数量超过国内可调拨量",
                       details={"available_qty": available})
    if on_hand + delta > MAX_QUANTITY:
        raise conflict("国内库存超出可登记范围")
    if balance is None:
        balance = InventoryBalance(**scope, reserved_qty=0, version=0)
        db.add(balance)
    balance.on_hand_qty = on_hand + delta
    balance.available_qty = available + delta
    balance.version += 1
    balance.data_as_of = now
    balance.source = "ledger"
    if delta < 0 and balance.available_qty == 0:
        balance.expected_available_date = None
    movement = "shipment" if revision or delta < 0 else "receipt"
    ledger = InventoryLedgerEntry(
        **scope, movement_type=movement, quantity_delta=delta,
        reference_type="purchase_receipt_line" if movement == "receipt" else "shipment_line",
        reference_id=record_id, batch_no=batch_no, occurred_at=now, source=source,
        idempotency_key=f"logistics:{movement}:{record_id}:{revision or 'initial'}",
    )
    db.add(ledger)
    db.flush()
    return ledger.id


def refresh_replenishment(db, store, product_ids, now):
    db.flush()
    batch = uuid4()
    for product_id in sorted(set(product_ids)):
        product = db.get_one(Product, product_id)
        if product.status == "active" and store.shipping_market:
            calculate(db, store, product, batch, now)


def receive_order(db, store_id, actor_id, order_id, payload, key):
    action = "purchase_receipt_posted"
    if payload.idempotency_key != key:
        raise conflict("请求编号不一致", "IDEMPOTENCY_CONFLICT")
    request = {"order_id": str(order_id), "input": payload.model_dump(mode="json")}
    prior = write_receipt(db, store_id, actor_id, action, key, request)
    if prior:
        return prior
    order = scoped_record(db, PurchaseOrder, store_id, order_id, "采购单")
    if order.status not in ("confirmed", "executing", "partially_received"):
        raise conflict("该采购单当前不能登记收货")
    now = clock(db)
    if payload.received_at > now:
        raise ApiError(422, "VALIDATION_ERROR", "收货时间不能晚于当前时间")
    store = db.get_one(Store, store_id)
    source = "demo" if is_demo(store) else "manual"
    lines = db.scalars(sa.select(PurchaseOrderLine).filter_by(purchase_order_id=order.id)).all()
    indexed = {line.id: line for line in lines}
    receipt = PurchaseReceipt(
        store_id=store_id, purchase_order_id=order.id, receipt_no=f"SF-RC-{uuid4().hex[:24].upper()}",
        status="posted", received_at=payload.received_at, source=source, created_by_employee_id=actor_id,
        idempotency_key=digest(f"receipt:{store_id}:{actor_id}:{key}"),
    )
    db.add(receipt)
    db.flush()
    results, overages = [], []
    for entry in payload.lines:
        line = indexed.get(entry.purchase_order_line_id)
        if not line:
            raise ApiError(422, "VALIDATION_ERROR", "收货商品不属于当前采购单")
        prior_line = db.scalar(sa.select(PurchaseReceiptLine.id).join(PurchaseReceipt).where(
            PurchaseReceipt.purchase_order_id == order.id, PurchaseReceipt.status == "posted",
            PurchaseReceiptLine.purchase_order_line_id == line.id,
            PurchaseReceiptLine.batch_no == entry.batch_no,
        ).limit(1))
        if prior_line:
            raise conflict("该采购明细的收货批次已登记", "DUPLICATE_ACTION")
        over = max(0, entry.quantity - max(0, line.quantity - line.received_qty))
        if over and not entry.over_receipt_reason:
            raise conflict("实收超过未收数量，请确认超收并填写原因", "OVER_RECEIPT_REQUIRES_CONFIRMATION")
        if line.received_qty + entry.quantity > MAX_QUANTITY:
            raise conflict("累计实收数量超出可登记范围")
        item = PurchaseReceiptLine(
            receipt_id=receipt.id, purchase_order_line_id=line.id, quantity=entry.quantity,
            batch_no=entry.batch_no, over_receipt_qty=over, discrepancy_type="over" if over else None,
        )
        db.add(item)
        db.flush()
        item.inventory_ledger_id = adjust_domestic(
            db, store_id, line.product_id, entry.quantity, now, item.id, entry.batch_no, source)
        line.received_qty += entry.quantity
        results.append({"purchase_order_line_id": line.id, "received_qty": entry.quantity,
                        "cumulative_received_qty": line.received_qty, "over_receipt_qty": over})
        if over:
            overages.append({"line_id": str(item.id), "quantity": over, "reason": entry.over_receipt_reason})
    result = {"receipt_id": receipt.id, "status": "posted", "inventory_updated": True, "lines": results}
    if overages:
        confirmation = OperationConfirmation(
            store_id=store_id, action_type="over_receipt", target_type="purchase_receipt", target_id=receipt.id,
            actor_employee_id=actor_id, decision="confirmed", reason="；".join(item["reason"] for item in overages),
            confirmation_no=f"CF-{uuid4().hex}", idempotency_key=f"over-receipt:{receipt.id}",
            snapshot={"lines": overages},
        )
        db.add(confirmation)
        db.flush()
        result["confirmation_id"] = confirmation.id
    order.status = "received" if all(line.received_qty >= line.quantity for line in lines) else "partially_received"
    refresh_replenishment(db, store, (indexed[line.purchase_order_line_id].product_id for line in payload.lines), now)
    return audit(db, store_id, actor_id, action, "purchase_receipt", receipt.id, key, request, result)


def create_shipment(db, store_id, actor_id, payload, key):
    action = "domestic_shipment_created"
    request = payload.model_dump(mode="json")
    prior = write_receipt(db, store_id, actor_id, action, key, request)
    if prior:
        return prior
    store = db.get_one(Store, store_id)
    now = clock(db)
    if payload.eta_date < now.astimezone(ZoneInfo(store.timezone)).date():
        raise ApiError(422, "VALIDATION_ERROR", "预计可用日期不能早于今天")
    total = sum(entry.quantity for entry in payload.lines)
    if total > MAX_QUANTITY:
        raise ApiError(422, "VALIDATION_ERROR", "货件总数量超出可登记范围")
    shipment = Shipment(
        store_id=store_id, shipment_no=f"SF-SHP-{uuid4().hex[:24].upper()}", status="created",
        channel=payload.channel, route=payload.route, eta_date=payload.eta_date,
        source="demo" if is_demo(store) else "manual",
    )
    db.add(shipment)
    db.flush()
    for entry in payload.lines:
        scoped_record(db, Product, store_id, entry.product_id, "商品")
        db.add(ShipmentLine(
            shipment_id=shipment.id, product_id=entry.product_id, batch_no=entry.batch_no,
            quantity=entry.quantity, shipped_qty=0, received_qty=0,
        ))
    db.flush()
    return audit(db, store_id, actor_id, action, "shipment", shipment.id, key, request,
                 shipment_detail(db, store_id, shipment.id))


def adjust_fba(db, store, product_id, delta, now):
    if not store.shipping_market:
        raise conflict("请先设置店铺站点")
    scope = {"store_id": store.id, "product_id": product_id, "marketplace": store.shipping_market}
    latest = db.scalar(sa.select(FbaInventorySnapshot).filter_by(**scope)
                       .where(FbaInventorySnapshot.data_as_of <= now)
                       .order_by(FbaInventorySnapshot.data_as_of.desc(), FbaInventorySnapshot.version.desc(),
                                 FbaInventorySnapshot.id.desc()).limit(1))
    fulfillable = (latest.fulfillable_qty if latest else 0) + delta
    if not 0 <= fulfillable <= MAX_QUANTITY:
        raise conflict("调整后的 FBA 可售库存超出可登记范围，请先核对库存")
    db.add(FbaInventorySnapshot(
        **scope, source="demo" if is_demo(store) else "imported", data_as_of=now, fulfillable_qty=fulfillable,
        version=(latest.version + 1) if latest else 1,
        asin=latest.asin if latest else None, fnsku=latest.fnsku if latest else None,
        reserved_qty=latest.reserved_qty if latest else 0, inbound_qty=latest.inbound_qty if latest else 0,
    ))


def update_shipment_quantities(db, store_id, actor_id, shipment_id, payload, key):
    action = "shipment_quantities_updated"
    request = {"shipment_id": str(shipment_id), "input": payload.model_dump(mode="json")}
    prior = write_receipt(db, store_id, actor_id, action, key, request)
    if prior:
        return prior
    shipment = scoped_record(db, Shipment, store_id, shipment_id, "货件")
    if shipment.updated_at != payload.expected_updated_at:
        raise conflict("货件已被更新，请刷新后重新核对数量", "VERSION_CONFLICT")
    store = db.get_one(Store, store_id)
    now = clock(db)
    today = now.astimezone(ZoneInfo(store.timezone)).date()
    if payload.eta_date and payload.eta_date != shipment.eta_date and payload.eta_date < today:
        raise ApiError(422, "VALIDATION_ERROR", "预计可用日期不能早于今天")
    current = shipment_detail(db, store_id, shipment_id)
    if not current.get("can_edit_quantities"):
        raise conflict("历史货件缺少可核对的发运明细，无法直接调整数量")
    lines = {line.id: line for line in db.scalars(sa.select(ShipmentLine).filter_by(shipment_id=shipment.id))}
    entries = {entry.line_id: entry for entry in payload.lines}
    if len(entries) != len(payload.lines) or entries.keys() != lines.keys():
        raise conflict("货件明细已变化，请刷新后核对")
    if any(not entry.received_qty <= entry.shipped_qty <= entry.planned_qty for entry in entries.values()):
        raise ApiError(422, "VALIDATION_ERROR", "数量须满足接收 ≤ 已发 ≤ 计划")
    baseline = {line["id"]: line for line in current["lines"]}
    source = "demo" if is_demo(store) else "manual"
    version = uuid4()
    changes = []
    fba_deltas = defaultdict(int)
    for line_id, entry in entries.items():
        line = lines[line_id]
        previous = baseline[line_id]
        delta = previous["shipped_qty"] - entry.shipped_qty
        if delta:
            changes.append((line, delta))
        fba_deltas[line.product_id] += entry.received_qty - previous["received_qty"]
        line.quantity = entry.planned_qty
        line.shipped_qty = entry.shipped_qty
        line.received_qty = entry.received_qty

    # Register returns to the domestic balance before any new deductions.
    for line, delta in sorted(changes, key=lambda change: -change[1]):
        adjust_domestic(db, store_id, line.product_id, delta, now, line.id, line.batch_no, source, revision=version)
    for product_id, delta in fba_deltas.items():
        if delta:
            adjust_fba(db, store, product_id, delta, now)

    planned, shipped, received = (sum(getattr(item, field) for item in entries.values())
                                  for field in ("planned_qty", "shipped_qty", "received_qty"))
    dispatched_on = payload.dispatched_on or shipment.dispatched_on
    if shipped > 0 and not current["shipped_qty"] and not dispatched_on:
        dispatched_on = today
    complete = received == planned
    available_on = payload.available_on or shipment.available_on
    if complete and current["fba_received_qty"] != current["planned_qty"] and not available_on:
        available_on = today
    if any(value and value > today for value in (dispatched_on, available_on)):
        raise ApiError(422, "VALIDATION_ERROR", "实际发运和海外可售日期不能晚于今天")
    if complete and dispatched_on and available_on and available_on < dispatched_on:
        raise ApiError(422, "VALIDATION_ERROR", "实际可售日期不能早于实际发运日期")
    shipment.dispatched_on = dispatched_on if shipped else None
    shipment.available_on = available_on if complete else None
    if shipped == 0:
        shipment.status = "created"
    elif shipped > received:
        shipment.status = "in_transit"
    else:
        shipment.status = "fulfillable" if received == planned else "fba_received"
    if payload.eta_date:
        shipment.eta_date = payload.eta_date
    shipment.updated_at = now
    refresh_replenishment(db, store, (line.product_id for line in lines.values()), now)
    return audit(db, store_id, actor_id, action, "shipment", shipment.id, key, request,
                 shipment_detail(db, store_id, shipment.id))


SIMULATION_STEPS = {
    "shipped": ("in_transit", "departure", "承运商已启运"),
    "in_transit": ("delivered", "delivered", "货件已送达并签收"),
    "delivered": ("fba_received", "fba_received", "FBA 已清点接收"),
    "fba_received": ("fulfillable", "fulfillable", "FBA 已上架，可履约"),
}


def advance_shipment(db, store_id, actor_id, shipment_id, payload, key):
    action = "demo_shipment_advanced"
    request = {"shipment_id": str(shipment_id), "expected_status": payload.expected_status}
    prior = write_receipt(db, store_id, actor_id, action, key, request)
    if prior:
        return prior
    store = db.get_one(Store, store_id)
    shipment = scoped_record(db, Shipment, store_id, shipment_id, "货件")
    origin = db.scalar(sa.select(LogisticsEvent.id).filter_by(
        shipment_id=shipment_id, dedup_key=f"shipment-created:{shipment_id}", source="demo",
    ))
    if not is_demo(store) or shipment.source != "demo" or not origin:
        raise conflict("仅支持推进从页面登记的模拟货件")
    tracked = db.scalar(sa.select(ShipmentLine.id).where(
        ShipmentLine.shipment_id == shipment_id, ShipmentLine.shipped_qty.is_not(None),
    ).limit(1))
    if tracked:
        raise conflict("该货件由运营登记数量，请在货件详情中更新")
    if shipment.status != payload.expected_status:
        raise conflict("货件阶段已更新，请刷新后核对", "VERSION_CONFLICT")
    status, event_type, note = SIMULATION_STEPS[shipment.status]
    now = clock(db)
    quantities = dict(db.execute(sa.select(ShipmentLine.product_id, sa.func.sum(ShipmentLine.quantity))
                      .where(ShipmentLine.shipment_id == shipment_id).group_by(ShipmentLine.product_id)).all())
    total = sum(quantities.values())
    if status == "fba_received":
        receipt = FbaReceipt(
            store_id=store_id, shipment_id=shipment_id, receipt_no=f"SF-FBA-{uuid4().hex[:24].upper()}",
            received_at=now, source="demo", status="received", total_received_qty=total,
        )
        db.add(receipt)
        db.flush()
        db.add_all(FbaReceiptLine(fba_receipt_id=receipt.id, product_id=product_id, received_qty=quantity)
                   for product_id, quantity in quantities.items())
    if status == "fulfillable":
        for product_id, quantity in quantities.items():
            scope = {"store_id": store_id, "product_id": product_id, "marketplace": store.shipping_market}
            latest = db.scalar(sa.select(FbaInventorySnapshot).filter_by(**scope).order_by(
                FbaInventorySnapshot.data_as_of.desc(), FbaInventorySnapshot.version.desc()).limit(1))
            if not store.shipping_market or (latest and latest.source != "demo"):
                raise conflict("该站点的库存不是模拟库存，无法模拟上架")
            fulfillable = (latest.fulfillable_qty if latest else 0) + quantity
            if fulfillable > MAX_QUANTITY:
                raise conflict("FBA 库存超出可登记范围")
            db.add(FbaInventorySnapshot(
                **scope, source="demo", data_as_of=now, fulfillable_qty=fulfillable,
                version=(latest.version + 1) if latest else 1,
                asin=latest.asin if latest else None, fnsku=latest.fnsku if latest else None,
                reserved_qty=latest.reserved_qty if latest else 0, inbound_qty=latest.inbound_qty if latest else 0,
            ))
    shipment.status = status
    db.add(LogisticsEvent(
        shipment_id=shipment_id, event_type=event_type, occurred_at=now, source="demo", quantity=total,
        dedup_key=f"shipment-simulation:{shipment_id}:{status}", details={"note": note},
    ))
    refresh_replenishment(db, store, quantities, now)
    return audit(db, store_id, actor_id, action, "shipment", shipment_id, key, request,
                 shipment_detail(db, store_id, shipment_id))
