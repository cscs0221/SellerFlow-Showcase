"""Initialize operating data for existing local US/EU cupware demo stores."""

import argparse
from collections import Counter
from datetime import timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

import sqlalchemy as sa

from app.core.database import database_url, get_session_factory
from app.models.accounts import EmployeeAccount, Store, StorePolicy
from app.models.catalog import Product
from app.models.commerce import DailySale, FbaInventorySnapshot, InventoryBalance, InventoryLedgerEntry
from app.models.operations import AuditLog
from app.models.procurement import ReplenishmentRule
from app.services.auth_limits import clock
from app.services.ops_catalog import lock_store_writes
from app.services.ops_policies import checked_config, validate_discount_products
from app.services.ops_replenishment import calculate
from .seed_cup_catalog import CUPS, offers

# Preset domestic stock and typical daily units for the cupware assortment.
CUP_STOCK_AND_DEMAND = {
    "CM360": (108, 5), "CM420": (112, 6),
    "DG300": (74, 4), "DG450": (84, 5),
    "SB650": (142, 8), "SB750": (156, 9),
    "ST700": (84, 7), "ST900": (103, 8),
    "TF950": (76, 7), "TF1200": (62, 9),
    "VK350": (120, 8), "VK480": (140, 9),
}
SKU_PREFIX = "SF-DEMO-"
SYSTEM_AUTHOR = "sf_system_presets"
SAMPLE_DAYS = 14


def system_author(db):
    author = db.scalar(sa.select(EmployeeAccount).filter_by(username_normalized=SYSTEM_AUTHOR))
    if author is None:
        email = f"{SYSTEM_AUTHOR}@sellerflow.invalid"
        author = EmployeeAccount(
            username=SYSTEM_AUTHOR, username_normalized=SYSTEM_AUTHOR,
            email=email, email_normalized=email, password_hash="!",
            display_name="系统预置", role="store_admin", status="disabled",
        )
        db.add(author)
        db.flush()
    if author.status != "disabled":
        raise ValueError("The policy seed author must be disabled")
    return author


def seed_policies(db, store, products, now):
    existing = set(db.scalars(sa.select(StorePolicy.policy_type).where(StorePolicy.store_id == store.id)))
    commuter_cups = [str(product.id) for product in products
                     if product.internal_sku in {SKU_PREFIX + "VK350", SKU_PREFIX + "VK480"}]
    presets = {
        "after_sales": {
            "title": "杯壶商品售后政策",
            "application_days": 30,
            "terms": (
                "收到商品后 30 天内，可通过订单提交破损、错发、漏发或质量问题的售后申请。"
                "请附上商品及包装照片，店铺核实后将提供补发、换货或退款方案。"
                "退款以实际支付金额为限。"
            ),
        },
        "sla": {"first_response_hours": 4, "resolution_hours": 48},
    }
    if commuter_cups:
        presets["discount"] = {
            "type": "fixed", "value": "3.00", "min_quantity": 2,
            "scope": "products", "product_ids": commuter_cups,
        }
    created = 0
    for kind, preset in presets.items():
        if kind in existing:
            continue
        config = checked_config(kind, preset, store.currency)
        if kind == "discount":
            validate_discount_products(db, store.id, config)
        reason = "初始化店铺预置规则"
        policy = StorePolicy(
            store_id=store.id, policy_type=kind, version_no=1, status="active", config=config,
            effective_from=now, created_by_employee_id=system_author(db).id, change_reason=reason,
        )
        db.add(policy)
        db.flush()
        db.add(AuditLog(
            store_id=store.id, actor_type="system", action="store_policy_initialized",
            target_type="store_policy", target_id=policy.id, reason=reason,
            after_data={"kind": kind, "version": 1, "config": config},
        ))
        created += 1
    return created


def seed_operating_data(db, store, *, refresh=False):
    lock_store_writes(db, store.id)
    now = clock(db)
    today = now.astimezone(ZoneInfo(store.timezone)).date()
    products = db.scalars(sa.select(Product).filter_by(store_id=store.id, status="active", rating_source="demo").where(
        Product.internal_sku.in_([SKU_PREFIX + key for key in CUP_STOCK_AND_DEMAND]),
    ).order_by(Product.internal_sku)).all()

    counts = Counter()
    counts["policies"] = seed_policies(db, store, products, now)
    batch = uuid4()
    opening_stock = {f"{SKU_PREFIX}{cup.sku_prefix}{size}": quantity
                     for cup in CUPS for size, _, quantity in offers(store, cup)}
    for product in products:
        sku = product.internal_sku.removeprefix(SKU_PREFIX)
        on_hand, demand = CUP_STOCK_AND_DEMAND[sku]
        scope = {"store_id": store.id, "product_id": product.id}
        changed = False
        if db.scalar(sa.select(FbaInventorySnapshot.id).filter_by(
            **scope, marketplace=store.shipping_market,
        ).limit(1)) is None:
            db.add(FbaInventorySnapshot(
                **scope, marketplace=store.shipping_market, source="demo",
                fulfillable_qty=opening_stock[product.internal_sku], data_as_of=now,
            ))
            counts["fba_snapshots"] += 1
            changed = True
        if db.scalar(sa.select(InventoryBalance.id).filter_by(**scope)) is None:
            if store.shipping_market == "US":
                on_hand += 16
            reserved = 8
            db.add(InventoryBalance(
                **scope, on_hand_qty=on_hand, reserved_qty=reserved, available_qty=on_hand - reserved,
                expected_available_date=today + timedelta(days=7), source="demo", data_as_of=now,
            ))
            db.add(InventoryLedgerEntry(
                **scope, movement_type="adjustment", quantity_delta=on_hand, source="demo",
                reference_type="preset_opening_balance", occurred_at=now,
                idempotency_key=f"preset-opening:{product.id}",
            ))
            counts["balances"] += 1
            changed = True
        if db.scalar(sa.select(ReplenishmentRule.id).filter_by(**scope).limit(1)) is None:
            db.add(ReplenishmentRule(
                **scope, lead_time_days=18 if store.shipping_market == "EU" else 21,
                planning_days=14, safety_days=7, warning_window_days=7, scan_interval_hours=4,
                config={"source": "demo"},
            ))
            counts["rules"] += 1
            changed = True
        market_sales = {**scope, "marketplace": store.shipping_market}
        if db.scalar(sa.select(DailySale.id).filter_by(**market_sales).limit(1)) is None:
            for days_ago in range(1, SAMPLE_DAYS + 1):
                day = today - timedelta(days=days_ago)
                variation = (day.toordinal() + demand) % 5 - 2
                db.add(DailySale(
                    **market_sales, stat_date=day, units_sold=demand + variation, source="demo", data_as_of=now,
                ))
            counts["sales_days"] += SAMPLE_DAYS
            changed = True
        if refresh:
            db.flush()
            refreshed = refresh_demo_inputs(db, store, product, today, now, batch)
            counts["sales_days_refreshed"] += refreshed["sales_days_refreshed"]
            counts["incomplete"] += int(refreshed["incomplete"])
            counts["scanned"] += 1
        elif changed:
            db.flush()
            counts["scanned"] += 1
            counts["incomplete"] += int(calculate(db, store, product, batch, now))
    return dict(counts)


def refresh_demo_sku(db, store, internal_sku):
    lock_store_writes(db, store.id)
    now = clock(db)
    today = now.astimezone(ZoneInfo(store.timezone)).date()
    product = db.scalar(sa.select(Product).filter_by(
        store_id=store.id, internal_sku=internal_sku, status="active", rating_source="demo",
    ))
    if product is None or not internal_sku.startswith(SKU_PREFIX) or internal_sku.removeprefix(SKU_PREFIX) not in CUP_STOCK_AND_DEMAND:
        raise ValueError("请选择该店铺的预置杯壶 SKU")

    return refresh_demo_inputs(db, store, product, today, now, uuid4())


def refresh_demo_inputs(db, store, product, today, now, batch):
    internal_sku = product.internal_sku
    scope = {"store_id": store.id, "product_id": product.id}
    market = {**scope, "marketplace": store.shipping_market}
    _, demand = CUP_STOCK_AND_DEMAND[internal_sku.removeprefix(SKU_PREFIX)]
    stock = db.scalar(sa.select(FbaInventorySnapshot).filter_by(**market)
                      .order_by(FbaInventorySnapshot.data_as_of.desc(), FbaInventorySnapshot.version.desc()).limit(1))
    if stock and stock.source == "demo" and now - stock.data_as_of >= timedelta(hours=20):
        db.add(FbaInventorySnapshot(**market, asin=stock.asin, fnsku=stock.fnsku, source="demo",
          fulfillable_qty=stock.fulfillable_qty, inbound_qty=stock.inbound_qty, reserved_qty=stock.reserved_qty,
          version=stock.version + 1, data_as_of=now))
    domestic = db.scalar(sa.select(InventoryBalance).filter_by(**scope).with_for_update())
    if domestic and domestic.source == "demo" and now - domestic.data_as_of >= timedelta(hours=20):
        domestic.data_as_of = now
        domestic.version += 1
        if domestic.expected_available_date is None or domestic.expected_available_date < today:
            domestic.expected_available_date = today + timedelta(days=7)

    sales = db.scalars(sa.select(DailySale).filter_by(**market)
        .where(DailySale.stat_date.between(today - timedelta(days=28), today - timedelta(days=1)))
        .order_by(DailySale.stat_date, DailySale.version.desc(), DailySale.data_as_of.desc())).all()
    protected = {row.stat_date for row in sales if row.source != "demo"}
    previous = {}
    for row in sales:
        if row.source == "demo":
            previous.setdefault(row.stat_date, row)
    days = set(previous) | {today - timedelta(days=offset) for offset in range(1, SAMPLE_DAYS + 1)}
    added = 0
    for day in sorted(days - protected):
        row = previous.get(day)
        if row and now - row.data_as_of < timedelta(hours=20):
            continue
        variation = (day.toordinal() + demand) % 5 - 2
        db.add(DailySale(**market, stat_date=day, units_sold=row.units_sold if row else demand + variation,
                         source="demo", data_as_of=now, version=(row.version + 1) if row else 1))
        added += 1
    db.flush()
    incomplete = calculate(db, store, product, batch, now)
    return {"sku": internal_sku, "sales_days_refreshed": added, "incomplete": incomplete}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--store-slug", action="append", required=True)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--refresh-demo-sku", help="只刷新此预置商品并重新计算补货")
    modes.add_argument("--refresh-all-demo", action="store_true", help="刷新所选店铺全部预置商品并重新计算补货")
    args = parser.parse_args()
    target = database_url()
    if target.host not in {"127.0.0.1", "localhost", "::1"} or target.database != "sellerflow":
        parser.error("Use the local sellerflow development database")
    slugs = sorted(set(args.store_slug))
    if not all(slug.startswith("auth-demo-") for slug in slugs):
        parser.error("Choose existing auth-demo stores only")
    with get_session_factory().begin() as db:
        db.execute(sa.text("SELECT pg_advisory_xact_lock(53108742)"))
        stores = db.scalars(sa.select(Store).where(
            Store.slug.in_(slugs), Store.status == "active", Store.shipping_market.in_(("US", "EU")),
        ).order_by(Store.slug)).all()
        if len(stores) != len(slugs):
            parser.error("One or more active US/EU demo stores were not found")
        results = [(store.slug, refresh_demo_sku(db, store, args.refresh_demo_sku) if args.refresh_demo_sku
                    else seed_operating_data(db, store, refresh=args.refresh_all_demo)) for store in stores]
    for slug, counts in results:
        print(slug, counts)


if __name__ == "__main__":
    main()

