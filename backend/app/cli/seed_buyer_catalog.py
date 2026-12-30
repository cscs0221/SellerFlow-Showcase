"""Insert labeled demo catalog rows into explicitly selected local stores."""

import argparse
from decimal import Decimal

import sqlalchemy as sa

from app.core.database import get_session_factory
from app.models.accounts import Store
from app.models.catalog import Product, ProductCategory
from app.models.commerce import FbaInventorySnapshot
from app.services.auth_limits import clock

PRODUCTS = (
    ("solar", "太阳能板", "SP200F", "200W 柔性单晶硅太阳能板", "89.00", 24, "4.9", "panel-flexible.jpg"),
    ("controller", "控制器", "MPPT20", "20A MPPT 太阳能控制器", "56.00", 35, "4.8", "mppt20.jpg"),
    ("battery", "储能电池", "BAT100", "100Ah 磷酸铁锂储能电池", "269.00", 12, "4.7", "battery100.jpg"),
)
ALT_PRODUCTS = (
    ("solar", "太阳能板", "SP100R", "100W 刚性太阳能板", "69.00", 20, "4.8", "panel-rigid100.jpg"),
    ("solar", "太阳能板", "SP300P", "300W 折叠便携太阳能包", "189.00", 9, "4.9", "panel-bag300.jpg"),
    ("cable", "线缆与接头", "CBL10", "10m 光伏延长线", "19.00", 40, "4.6", "cable-mc4.jpg"),
)


def seed_catalog(db, stores):
    now = clock(db)
    created, snapshots = 0, 0
    for i, store in enumerate(stores):
        for code, category_name, sku, title, price, qty, rating, image in PRODUCTS if i % 2 == 0 else ALT_PRODUCTS:
            category = db.scalar(sa.select(ProductCategory).filter_by(code=f"demo-{code}"))
            if category is None:
                category = ProductCategory(code=f"demo-{code}", name=category_name, path=f"/demo-{code}/")
                db.add(category)
                db.flush()
            product = db.scalar(sa.select(Product).filter_by(store_id=store.id, internal_sku=f"SF-DEMO-{sku}"))
            if product is None:
                product = Product(store_id=store.id, category_id=category.id, status="active",
                                  internal_sku=f"SF-DEMO-{sku}", title=title,
                                  currency=store.currency, price_amount=Decimal(price),
                                  simulated_rating=Decimal(rating), rating_source="demo",
                                  rating_updated_at=now, attributes={"image_url": f"/demo-products/{image}", "tags": ["演示商品"]})
                db.add(product)
                db.flush()
                created += 1
            existing = db.scalar(sa.select(FbaInventorySnapshot.id).filter_by(
                store_id=store.id, product_id=product.id, source="demo",
            ).limit(1))
            if existing is None:
                db.add(FbaInventorySnapshot(store_id=store.id, product_id=product.id,
                                            marketplace="DEMO", fulfillable_qty=qty,
                                            source="demo", data_as_of=now))
                snapshots += 1
    return created, snapshots


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--store-slug", action="append", required=True,
                        help="Existing local demo shop slug. Repeat for each shop.")
    args = parser.parse_args()
    if not all(slug.startswith("auth-demo-") for slug in args.store_slug):
        parser.error("Choose existing auth-demo stores only")
    with get_session_factory().begin() as db:
        database = db.scalar(sa.text("SELECT current_database()"))
        if database != "sellerflow":
            parser.error("Run this CLI only against the sellerflow development database")
        db.execute(sa.text("SELECT pg_advisory_xact_lock(53108742)"))
        stores = [db.scalar(sa.select(Store).filter_by(slug=slug, status="active"))
                  for slug in dict.fromkeys(args.store_slug)]
        if not all(stores):
            parser.error("One or more active demo stores were not found")
        created, snapshots = seed_catalog(db, stores)
    print(f"Development catalog: {created} products, {snapshots} demo stock snapshots added")


if __name__ == "__main__":
    main()
