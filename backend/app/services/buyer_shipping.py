from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.orm import Session

from app.models.accounts import BuyerAccount, BuyerShippingAddress, Store
from app.models.catalog import Product, ProductCategory
from app.services.buyer_common import conflict, missing

EU_COUNTRIES = frozenset("""
    AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE
""".split())


def market_for_country(country: str) -> str:
    return "EU" if country in EU_COUNTRIES else country


def address_query(buyer_id: UUID):
    return sa.select(BuyerShippingAddress).where(BuyerShippingAddress.buyer_account_id == buyer_id)


def active_address(db: Session, buyer_id: UUID) -> BuyerShippingAddress | None:
    return db.scalar(address_query(buyer_id).where(BuyerShippingAddress.selected.is_(True)))


def market_for_buyer(
    db: Session, buyer: BuyerAccount | None, browse_country: str | None = None,
) -> str | None:
    if buyer:
        address = active_address(db, buyer.id)
        if address:
            return market_for_country(address.details["country"])
    if not browse_country:
        return None
    market = market_for_country(browse_country)
    in_catalog = sa.select(Product.id).join(Store, Store.id == Product.store_id).join(
        ProductCategory, ProductCategory.id == Product.category_id,
    ).where(
        Store.shipping_market == market, Store.status == "active",
        Product.status == "active", ProductCategory.status == "active",
    )
    return market if db.scalar(sa.select(in_catalog.exists())) else None


def shipping_filter(market: str | None):
    return Store.shipping_market == market if market is not None else sa.true()


def address_book(db: Session, buyer_id: UUID):
    rows = db.scalars(address_query(buyer_id).order_by(
        BuyerShippingAddress.selected.desc(), BuyerShippingAddress.created_at.desc(), BuyerShippingAddress.id,
    )).all()
    return {
        "items": [{"id": str(row.id), "address": row.details} for row in rows],
        "selected_id": next((str(row.id) for row in rows if row.selected), None),
    }


def select_address(db: Session, buyer_id: UUID, address_id: UUID):
    row = db.scalar(address_query(buyer_id).where(BuyerShippingAddress.id == address_id))
    if row is None:
        raise missing("收货地址不存在")
    if not row.selected:
        db.execute(sa.update(BuyerShippingAddress).where(
            BuyerShippingAddress.buyer_account_id == buyer_id,
            BuyerShippingAddress.selected.is_(True),
        ).values(selected=False))
        row.selected = True
        db.flush()
    return address_book(db, buyer_id)


def add_address(db: Session, buyer_id: UUID, details: dict):
    # Account row is locked by the caller, including when one buyer has multiple sessions.
    matching = db.scalar(address_query(buyer_id).where(BuyerShippingAddress.details == details)
                         .order_by(BuyerShippingAddress.id).limit(1))
    if matching is None:
        count = db.scalar(sa.select(sa.func.count()).select_from(address_query(buyer_id).subquery()))
        if count >= 20:
            raise conflict("最多可以保存 20 个收货地址")
        matching = BuyerShippingAddress(buyer_account_id=buyer_id, details=details)
        db.add(matching)
        db.flush()
    return select_address(db, buyer_id, matching.id)


def checkout_address(db: Session, buyer_id: UUID, submitted: dict) -> BuyerShippingAddress:
    address = active_address(db, buyer_id)
    saved = {key: value for key, value in address.details.items() if key != "note"} if address else None
    current = {key: value for key, value in submitted.items() if key != "note"}
    if saved != current:
        raise conflict("请重新选择收货地址并核对结算信息", "DATA_STALE")
    return address
