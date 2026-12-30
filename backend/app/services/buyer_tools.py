"""Scoped read operations shared by the store assistant and MCP transport."""

from dataclasses import dataclass, field
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.orm import Session

from app.models.accounts import Store
from app.models.after_sales import RefundRecord, ReturnRecord, ServiceTicket
from app.models.catalog import Product, ProductCategory
from app.models.commerce import FbaInventorySnapshot, SalesOrder
from app.services import agent_trace as trace
from app.services import buyer_catalog, buyer_stock
from app.services.buyer_common import missing, money
from app.services.buyer_shipping import shipping_filter


@dataclass(frozen=True)
class BuyerReads:
    db: Session
    buyer_id: UUID
    market: str | None
    store_id: UUID | None = None
    accessed_stores: set[UUID] = field(default_factory=set, init=False, compare=False)

    def _catalog(self):
        stmt = sa.select(
            Product.id, Product.store_id, Product.title, Product.price_amount, Product.currency, Store.name.label("shop"),
        ).select_from(Product).join(Store, Store.id == Product.store_id).join(
            ProductCategory, ProductCategory.id == Product.category_id,
        ).where(buyer_catalog.visible_listing(), shipping_filter(self.market))
        if self.store_id is not None:
            stmt = stmt.where(Product.store_id == self.store_id)
        return stmt

    def public_title(self, product_id: UUID):
        return self.db.scalar(self._catalog().with_only_columns(Product.title).where(Product.id == product_id))

    def _summary(self, row):
        self.accessed_stores.add(row.store_id)
        return {"product_id": str(row.id), "title": row.title, "shop": row.shop,
                "price": money(row.price_amount, row.currency)}

    @trace.span("search_products")
    def search_products(self, query: str, limit: int = 5):
        stmt = self._catalog()
        for term in query.split():
            stmt = stmt.where(sa.or_(*(field.icontains(term, autoescape=True) for field in (
                Product.title, Product.internal_sku, Store.name, ProductCategory.name,
            ))))
        rows = self.db.execute(stmt.order_by(Product.title, Store.name, Product.id).limit(limit))
        return {"products": [self._summary(row) for row in rows]}

    @trace.span("get_stock")
    def get_stock(self, product_id: UUID):
        # Reuse the storefront's snapshot cutoff and tie breakers. Hide quantities.
        snapshot = FbaInventorySnapshot
        latest_id = buyer_catalog.latest_stock().with_only_columns(snapshot.id).correlate(Product)
        row = self.db.execute(self._catalog().outerjoin(
            snapshot, snapshot.id == latest_id.scalar_subquery(),
        ).add_columns(snapshot.fulfillable_qty, snapshot.data_as_of).where(Product.id == product_id)).first()
        if row is None:
            raise missing("商品不可用")
        stock = buyer_stock.status(row.fulfillable_qty, row.data_as_of)
        return {**self._summary(row), "stock": stock}

    def _order(self, ref: str | UUID):
        stmt = sa.select(SalesOrder.id, SalesOrder.store_id, SalesOrder.order_no,
                         SalesOrder.status, SalesOrder.simulated).where(
            SalesOrder.buyer_account_id == self.buyer_id,
            SalesOrder.id == ref if isinstance(ref, UUID) else SalesOrder.order_no == ref,
        )
        if self.store_id is not None:
            stmt = stmt.where(SalesOrder.store_id == self.store_id)
        row = self.db.execute(stmt).first()
        if not row:
            raise missing("订单不存在或无权访问")
        self.accessed_stores.add(row.store_id)
        return row

    @trace.span("get_order")
    def get_order(self, order_no: str | UUID):
        row = self._order(order_no)
        return {"order_no": row.order_no, "status": row.status, "simulated": row.simulated}

    @trace.span("get_after_sales")
    def get_after_sales(self, order_no: str):
        order = self._order(order_no)
        case = self.db.execute(sa.select(ServiceTicket.id, ServiceTicket.status).where(
            ServiceTicket.sales_order_id == order.id, ServiceTicket.store_id == order.store_id,
            ServiceTicket.buyer_account_id == self.buyer_id, ServiceTicket.ticket_type == "after_sales",
        ).order_by(ServiceTicket.updated_at.desc(), ServiceTicket.id.desc()).limit(1)).first()
        return {"order_no": order.order_no, "simulated": order.simulated,
                "case_status": case.status if case else None,
                "return_status": latest_status(self.db, ReturnRecord, case.id) if case else None,
                "refund_status": latest_status(self.db, RefundRecord, case.id) if case else None}


def latest_status(db, model, ticket_id):
    return db.scalar(sa.select(model.status).where(model.ticket_id == ticket_id)
                     .order_by(model.created_at.desc(), model.id.desc()).limit(1))
