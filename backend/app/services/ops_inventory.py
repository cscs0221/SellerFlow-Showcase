from datetime import date
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.orm import Session

from app.models.catalog import Product, ProductContentVersion
from app.models.commerce import DailySale, FbaInventorySnapshot, InventoryBalance
from app.models.operations import AuditLog
from app.models.procurement import ReplenishmentAlert, ReplenishmentCalculation, ReplenishmentRule
from app.services.buyer_catalog import product_query, product_summary
from app.services.buyer_common import missing, paginate


def product_ref(product: Product) -> dict:
    return {
        "id": product.id, "title": product.title, "internal_sku": product.internal_sku,
        "status": product.status, "store_id": product.store_id,
    }


def product_keyword(keyword: str):
    return sa.or_(
        Product.title.icontains(keyword, autoescape=True),
        Product.internal_sku.icontains(keyword, autoescape=True),
    )


def scoped_record(db: Session, model, store_id: UUID, record_id: UUID, label: str):
    record = db.scalar(sa.select(model).where(model.id == record_id, model.store_id == store_id))
    if record is None:
        raise missing(f"{label}不存在")
    return record


def list_products(db, store_id, page, size, keyword, status):
    stmt, _ = product_query(include_unavailable=True)
    stmt = stmt.where(Product.store_id == store_id)
    if keyword:
        stmt = stmt.where(product_keyword(keyword))
    stmt = stmt.where(Product.status == status if status else Product.status != "archived")

    def project(product, store, category, quantity, as_of, source):
        data = product_summary(product, store, as_of, source)
        data["available_qty"] = quantity if as_of is not None else None
        data["status"] = product.status
        return data

    return paginate(db, stmt.order_by(Product.title, Product.id), page, size, project)


def product_content(db, store_id, product_id, version):
    scoped_record(db, Product, store_id, product_id, "商品")
    row = ProductContentVersion
    stmt = sa.select(row).where(row.product_id == product_id)
    if version is not None:
        stmt = stmt.where(row.version_no == version)
    else:
        stmt = stmt.where(row.status.in_(("draft", "active")))
    content = db.scalar(stmt.order_by(row.version_no.desc()).limit(1))
    if content is None:
        if version is not None:
            raise missing("商品资料版本不存在")
        return {"content": None, "version": None, "status": None, "source": None}
    return {
        "content": content.content, "version": content.version_no,
        "status": content.status, "source": content.source,
    }


def by_product(model, store_id):
    return sa.select(model, Product).join(
        Product, (Product.id == model.product_id) & (Product.store_id == model.store_id),
    ).where(model.store_id == store_id)


def list_balances(db, store_id, page, size, keyword):
    row = InventoryBalance
    stmt = by_product(row, store_id).where(Product.status != "archived")
    if keyword:
        stmt = stmt.where(product_keyword(keyword))

    def project(balance, product):
        return {
            "id": balance.id, "product_id": product.id, "product": product_ref(product),
            "on_hand_qty": balance.on_hand_qty, "reserved_qty": balance.reserved_qty,
            "available_qty": balance.available_qty, "version": balance.version,
            "source": balance.source, "data_as_of": balance.data_as_of,
            "expected_available_date": balance.expected_available_date,
        }

    return paginate(db, stmt.order_by(Product.internal_sku, row.id), page, size, project)


def list_fba_inventory(db, store_id, page, size, product_id, marketplace):
    row = FbaInventorySnapshot
    # Inventory overview uses the latest snapshot for each SKU and marketplace.
    ranked = sa.select(
        row.id, sa.func.row_number().over(
            partition_by=(row.product_id, row.marketplace),
            order_by=(row.data_as_of.desc(), row.version.desc(), row.id),
        ).label("rank"),
    ).where(row.store_id == store_id, row.data_as_of <= sa.func.now())
    if product_id is not None:
        ranked = ranked.where(row.product_id == product_id)
    if marketplace:
        ranked = ranked.where(row.marketplace == marketplace)
    latest = ranked.subquery()
    stmt = by_product(row, store_id).join(latest, latest.c.id == row.id).where(latest.c.rank == 1)
    if product_id is None:
        stmt = stmt.where(Product.status != "archived")

    def project(snapshot, product):
        return {
            "id": snapshot.id, "product_id": product.id, "product": product_ref(product),
            "marketplace": snapshot.marketplace, "fulfillable_qty": snapshot.fulfillable_qty,
            "inbound_qty": snapshot.inbound_qty, "reserved_qty": snapshot.reserved_qty,
            "source": snapshot.source, "data_as_of": snapshot.data_as_of,
        }

    return paginate(db, stmt.order_by(Product.internal_sku, row.marketplace, row.id), page, size, project)


def list_sales(db, store_id, page, size, product_id, start: date | None, end: date | None):
    row = DailySale
    stmt = by_product(row, store_id)
    if product_id is not None:
        stmt = stmt.where(row.product_id == product_id)
    if start is not None:
        stmt = stmt.where(row.stat_date >= start)
    if end is not None:
        stmt = stmt.where(row.stat_date <= end)

    def project(sale, product):
        return {
            "id": sale.id, "product_id": product.id, "product": product_ref(product),
            "marketplace": sale.marketplace, "stat_date": sale.stat_date,
            "units_sold": sale.units_sold, "source": sale.source, "data_as_of": sale.data_as_of,
        }

    return paginate(db, stmt.order_by(row.stat_date.desc(), row.data_as_of.desc(), row.id), page, size, project)


def list_rules(db, store_id, page, size, product_id):
    row = ReplenishmentRule
    calculation = ReplenishmentCalculation
    effective_cycle = sa.select(calculation.inputs_snapshot["lead_time_days"].as_integer()).where(
        calculation.store_id == row.store_id, calculation.product_id == row.product_id,
        calculation.inputs_snapshot["rule_version"].as_integer() == row.version,
    ).order_by(calculation.calculation_at.desc(), calculation.id).limit(1).correlate(row).scalar_subquery()
    stmt = by_product(row, store_id).add_columns(effective_cycle)
    if product_id is not None:
        stmt = stmt.where(row.product_id == product_id)
    else:
        stmt = stmt.where(Product.status != "archived")

    def project(rule, product, effective):
        return {
            "product_id": product.id, "product": product_ref(product),
            "lead_time_days": rule.lead_time_days, "planning_days": rule.planning_days,
            "lead_time_mode": rule.config.get("lead_time_mode", "auto"), "effective_lead_time_days": effective,
            "safety_days": rule.safety_days, "safety_stock_qty": rule.safety_stock_qty,
            "warning_window_days": rule.warning_window_days,
            "scan_interval_hours": rule.scan_interval_hours, "status": rule.status, "version": rule.version,
        }

    return paginate(db, stmt.order_by(Product.internal_sku, row.id), page, size, project)


def list_calculations(db, store_id, product_id, limit):
    scoped_record(db, Product, store_id, product_id, "商品")
    row = ReplenishmentCalculation
    stmt = by_product(row, store_id).where(row.product_id == product_id)

    def project(calc, product):
        return {
            "id": calc.id, "product_id": product.id, "product": product_ref(product),
            "calculation_batch": calc.calculation_batch, "calculation_at": calc.calculation_at,
            "data_as_of": calc.data_as_of, "formula_version": calc.formula_version,
            "risk_level": calc.risk_level, "risk_date": calc.risk_date,
            "latest_order_date": calc.latest_order_date, "suggested_qty": calc.suggested_qty,
            "inputs_snapshot": calc.inputs_snapshot, "result_snapshot": calc.result_snapshot,
        }

    return paginate(db, stmt.order_by(row.calculation_at.desc(), row.id), 1, limit, project)


ALERT_DELETE_ACTION = "replenishment_alert_deleted"


def alert_deleted(alert):
    return sa.exists().where(AuditLog.store_id == alert.store_id, AuditLog.target_id == alert.id,
                             AuditLog.action == ALERT_DELETE_ACTION)


ACTIVE_ALERT_STATUSES = ("open", "acknowledged", "deferred", "processing")


def alert_query(store_id):
    alert, calc = ReplenishmentAlert, ReplenishmentCalculation
    return by_product(alert, store_id).where(~alert_deleted(alert)).add_columns(calc).outerjoin(
        calc, (calc.id == alert.latest_calculation_id) & (calc.store_id == alert.store_id),
    ).order_by(alert.last_evaluated_at.desc(), alert.id)


def alert_view(alert, product, calculation):
    return {
        "id": alert.id, "product": product_ref(product), "risk_type": alert.risk_type,
        "risk_level": alert.risk_level, "status": alert.status, "first_seen_at": alert.first_seen_at,
        "defer_until": alert.defer_until,
        "last_evaluated_at": alert.last_evaluated_at, "previous_alert_id": alert.previous_alert_id,
        "latest_calculation_id": alert.latest_calculation_id,
        "data_as_of": calculation.data_as_of if calculation else alert.last_evaluated_at,
        "latest_order_date": calculation.latest_order_date if calculation else None,
        "suggested_qty": calculation.result_snapshot.get("quantity_gap", calculation.suggested_qty) if calculation else None,
    }


def list_alerts(db, store_id, page, size, status, risk_level):
    alert = ReplenishmentAlert
    stmt = alert_query(store_id)
    if status:
        stmt = stmt.where(alert.status == status)
    else:
        active_first = sa.case((alert.status.in_(ACTIVE_ALERT_STATUSES), 0), else_=1)
        stmt = stmt.order_by(None).order_by(active_first, alert.last_evaluated_at.desc(), alert.id)
    if risk_level:
        stmt = stmt.where(alert.risk_level == risk_level)
    return paginate(db, stmt, page, size, alert_view)
