"""Add preset supplier quotes to local cupware stores and quote selected drafts."""

import argparse
from datetime import timedelta
from decimal import Decimal
from uuid import UUID
from zoneinfo import ZoneInfo

import sqlalchemy as sa

from app.cli.seed_store_operations import SKU_PREFIX
from app.core.database import database_url, get_session_factory
from app.models.accounts import Store
from app.models.catalog import Product, Supplier, SupplierProduct, SupplierQuote
from app.models.procurement import PurchasePlan
from app.services.auth_limits import clock
from app.services.ops_catalog import lock_store_writes
from app.services.ops_supply import effective_supplier_quote, supplement_plan_quote

SUPPLIER = "澄禾杯壶供应"
# Unit cost in EUR, minimum order, and units per carton.
PRESET_QUOTES = {
    "CM360": ("4.80", 72, 24), "CM420": ("5.40", 72, 24),
    "DG300": ("5.10", 72, 24), "DG450": ("6.10", 72, 24),
    "SB650": ("5.80", 96, 24), "SB750": ("6.20", 96, 24),
    "ST700": ("8.80", 96, 12), "ST900": ("9.80", 96, 12),
    "TF950": ("11.40", 96, 12), "TF1200": ("12.80", 96, 12),
    "VK350": ("7.60", 96, 24), "VK480": ("8.40", 96, 24),
}


def seed_quotes(db, store, now):
    lock_store_writes(db, store.id)
    today = now.astimezone(ZoneInfo(store.timezone)).date()
    products = db.scalars(sa.select(Product).filter_by(
        store_id=store.id, status="active", rating_source="demo",
    ).where(Product.internal_sku.in_([SKU_PREFIX + key for key in PRESET_QUOTES])).order_by(Product.id)).all()
    supplier = db.scalar(sa.select(Supplier).filter_by(store_id=store.id, name=SUPPLIER))
    created = 0
    for product in products:
        if effective_supplier_quote(db, store, product, today):
            continue
        if supplier is None:
            supplier = Supplier(store_id=store.id, name=SUPPLIER, note="本地预置的供应商资料")
            db.add(supplier)
            db.flush()
        if supplier.status != "active":
            continue
        offer = db.scalar(sa.select(SupplierProduct).filter_by(
            store_id=store.id, supplier_id=supplier.id,
            product_id=product.id, supplier_sku=product.internal_sku,
        ))
        if offer is None:
            offer = SupplierProduct(store_id=store.id, supplier_id=supplier.id,
                                    product_id=product.id, supplier_sku=product.internal_sku)
            db.add(offer)
            db.flush()
        if offer.status != "active":
            continue
        cost, moq, carton = PRESET_QUOTES[product.internal_sku.removeprefix(SKU_PREFIX)]
        last_version = db.scalar(sa.select(sa.func.max(SupplierQuote.quote_version)).filter_by(
            store_id=store.id, supplier_product_id=offer.id,
        )) or 0
        if last_version:
            continue
        db.add(SupplierQuote(
            store_id=store.id, supplier_product_id=offer.id, currency=store.currency,
            unit_price=Decimal(cost) + (Decimal("0.80") if store.currency == "USD" else Decimal(0)),
            moq=moq, carton_qty=carton, lead_time_days=18 if store.shipping_market == "EU" else 21,
            valid_from=today, valid_to=today + timedelta(days=30), source="demo", status="active",
        ))
        created += 1
    db.flush()
    return created


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--store-slug", action="append", required=True)
    parser.add_argument("--plan-id", action="append", type=UUID, default=[])
    args = parser.parse_args()
    target = database_url()
    if target.host not in {"127.0.0.1", "localhost", "::1"} or target.database != "sellerflow":
        parser.error("Use the local sellerflow development database")
    slugs = set(args.store_slug)
    if not all(slug.startswith("auth-demo-") for slug in slugs):
        parser.error("Choose existing auth-demo stores only")
    with get_session_factory().begin() as db:
        stores = db.scalars(sa.select(Store).where(
            Store.slug.in_(slugs), Store.status == "active", Store.shipping_market.in_(("US", "EU")),
        ).order_by(Store.slug)).all()
        if len(stores) != len(slugs):
            parser.error("One or more active US/EU demo stores were not found")
        now = clock(db)
        counts = [(store.shipping_market, seed_quotes(db, store, now)) for store in stores]
        by_id = {store.id: store for store in stores}
        drafts = 0
        for plan_id in args.plan_id:
            plan = db.get(PurchasePlan, plan_id)
            if not plan or plan.store_id not in by_id:
                parser.error("The selected draft does not belong to a target store")
            drafts += int(supplement_plan_quote(db, by_id[plan.store_id], plan_id, now))
    for market, count in counts:
        print(f"{market}: {count} preset supplier quotes added")
    print(f"Purchase drafts updated: {drafts}")


if __name__ == "__main__":
    main()

