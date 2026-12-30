from collections import Counter
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import sqlalchemy as sa
from sqlalchemy.orm import Session

from app.models.accounts import EmployeeAccount, EmployeeStoreAuthorization, Store
from app.models.after_sales import ServiceTicket
from app.models.catalog import Product, ProductCategory
from app.models.commerce import DailySale, SalesOrder
from app.models.procurement import ReplenishmentAlert
from app.schemas.governance import (
    AnalyticsRange, OperatorWorkload, Page, ShopAnalytics, ShopDailySales, ShopOverviewMetrics,
)
from app.services.auth_limits import clock
from app.services.buyer_catalog import CATALOG_KEY, visible_listing
from app.services.buyer_common import money
from app.services.governance import ShopAdmin, count_rows, page_rows, work_queries
from app.services.ops_inventory import ACTIVE_ALERT_STATUSES

RANGE_DAYS = {"today": 1, "7d": 7, "30d": 30}
PAID_ORDER_STATUSES = ("paid", "processing", "shipped", "completed", "after_sales")


def ranked_sales(store, first: date, last: date, now: datetime):
    sale = DailySale
    return sa.select(
        sale.product_id, sale.marketplace, sale.stat_date, sale.units_sold, sale.source,
        sa.func.row_number().over(
            partition_by=(sale.stat_date, sale.product_id, sale.marketplace),
            order_by=(sale.data_as_of.desc(), sale.version.desc(), sale.id),
        ).label("rank"),
    ).where(sale.store_id == store.id, sale.stat_date.between(first, last), sale.data_as_of <= now).subquery()


def daily_sales(db: Session, store, first: date, last: date, now: datetime):
    ranked = ranked_sales(store, first, last, now)
    points = {record.stat_date: (record.units, sorted(record.sources)) for record in db.execute(
        sa.select(ranked.c.stat_date, sa.func.sum(ranked.c.units_sold).label("units"),
                  sa.func.array_agg(sa.distinct(ranked.c.source)).label("sources"))
        .where(ranked.c.rank == 1).group_by(ranked.c.stat_date)
    )}

    series = []
    for offset in range((last - first).days + 1):
        day = first + timedelta(days=offset)
        units, sources = points.get(day, (None, []))
        series.append(ShopDailySales(date=day, units_sold=units, sources=sources))
    return series


def order_metrics(db: Session, store, start: datetime, now: datetime):
    order = SalesOrder
    paid = sa.and_(order.currency == store.currency, order.status.in_(PAID_ORDER_STATUSES))
    return db.execute(sa.select(
        sa.func.count().label("orders"),
        sa.func.count().filter(order.simulated).label("simulated_orders"),
        sa.func.coalesce(sa.func.sum(order.total_amount).filter(paid), 0).label("paid_amount"),
        sa.func.count().filter(paid, order.simulated).label("simulated_paid_orders"),
    ).where(order.store_id == store.id, order.created_at.between(start, now))).one()


def operator_workload(db: Session, scope: ShopAdmin, page: int, size: int):
    account = EmployeeAccount
    grant = EmployeeStoreAuthorization
    team = sa.select(account.id, account.display_name, account.username, account.status).join(
        grant, grant.employee_account_id == account.id,
    ).where(grant.store_id == scope.store.id, grant.status == "active", account.role == "operations")
    total = count_rows(db, team)
    staff = db.execute(page_rows(team.order_by(account.display_name, account.id), page, size)).all()
    staff_ids = [row.id for row in staff]
    procurement_counts = Counter()
    ticket_counts = Counter()
    shop_tickets = Counter()
    for kind, _, assignee, _, query in work_queries(scope.store.id):
        if kind in ("purchase_plan", "purchase_order") and staff_ids:
            counts = query.with_only_columns(assignee, sa.func.count()).where(
                assignee.in_(staff_ids),
            ).group_by(assignee)
            for employee_id, count in db.execute(counts):
                procurement_counts[employee_id] += count
        elif kind == "service_ticket":
            after_sales = (ServiceTicket.ticket_type == "after_sales").label("after_sales")
            counts = query.with_only_columns(assignee, after_sales, sa.func.count()).group_by(assignee, after_sales)
            for employee_id, is_after_sales, count in db.execute(counts):
                ticket_counts[employee_id, is_after_sales] += count
                shop_tickets[is_after_sales] += count
    operators = [
        OperatorWorkload(
            id=row.id, display_name=row.display_name, username=row.username, status=row.status,
            pending_procurement=procurement_counts[row.id],
            pending_service=ticket_counts[row.id, False],
            pending_after_sales=ticket_counts[row.id, True],
        ) for row in staff
    ]
    return Page[OperatorWorkload](items=operators, total=total, page=page, page_size=size), shop_tickets


def shop_analytics(db: Session, scope: ShopAdmin, period: AnalyticsRange, page: int, size: int):
    now = clock(db)
    try:
        zone = ZoneInfo(scope.store.timezone)
    except ZoneInfoNotFoundError:
        zone = ZoneInfo("UTC")
    last = now.astimezone(zone).date()
    first = last - timedelta(days=RANGE_DAYS[period] - 1)
    orders = order_metrics(db, scope.store, datetime.combine(first, time.min, tzinfo=zone), now)
    team, tickets = operator_workload(db, scope, page, size)
    active_products, active_skus = db.execute(sa.select(
        sa.func.count(sa.distinct(CATALOG_KEY)), sa.func.count(Product.id),
    ).select_from(Product).join(Store, Store.id == Product.store_id)
      .join(ProductCategory, ProductCategory.id == Product.category_id)
      .where(Product.store_id == scope.store.id, visible_listing())).one()
    open_alerts = count_rows(db, sa.select(ReplenishmentAlert.id).where(
        ReplenishmentAlert.store_id == scope.store.id,
        ReplenishmentAlert.status.in_(ACTIVE_ALERT_STATUSES),
    ))
    return ShopAnalytics(
        store_id=scope.store.id, start_date=first, end_date=last, data_as_of=now,
        metrics=ShopOverviewMetrics(
            new_orders=orders.orders, simulated_orders=orders.simulated_orders,
            paid_order_amount=money(orders.paid_amount, scope.store.currency),
            simulated_paid_orders=orders.simulated_paid_orders, active_products=active_products, active_skus=active_skus,
            open_replenishment_alerts=open_alerts,
            pending_service_tickets=tickets[False], pending_after_sales_tickets=tickets[True],
        ),
        series=daily_sales(db, scope.store, first, last, now), team=team,
    )
