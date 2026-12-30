from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, MutableRecord, Record


class DailySale(Record, Base):
    __tablename__ = "daily_sales"
    __table_args__ = (
        sa.CheckConstraint(
            "source IN ('demo', 'imported', 'platform')", name="source_values"
        ),
        sa.CheckConstraint("version > 0", name="version_positive"),
        sa.ForeignKeyConstraint(
            ("product_id", "store_id"),
            ("products.id", "products.store_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint(
            "store_id", "product_id", "marketplace", "stat_date", "source", "version"
        ),
        sa.CheckConstraint("units_sold >= 0", name="units_sold_nonnegative"),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    product_id: Mapped[UUID] = mapped_column(sa.Uuid())
    marketplace: Mapped[str] = mapped_column(sa.String(32))
    stat_date: Mapped[date] = mapped_column(sa.Date())
    units_sold: Mapped[int] = mapped_column(sa.Integer())
    source: Mapped[str] = mapped_column(sa.String(32))
    data_as_of: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True))
    imported_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), server_default=sa.func.now()
    )
    version: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("1"))


class InventoryBalance(MutableRecord, Base):
    __tablename__ = "inventory_balances"
    __table_args__ = (
        sa.CheckConstraint(
            "source IN ('demo', 'imported', 'ledger')", name="source_values"
        ),
        sa.CheckConstraint("version > 0", name="version_positive"),
        sa.ForeignKeyConstraint(
            ("product_id", "store_id"),
            ("products.id", "products.store_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("store_id", "product_id"),
        sa.CheckConstraint(
            "available_qty = on_hand_qty - reserved_qty",
            name="available_matches_balance",
        ),
        sa.CheckConstraint("on_hand_qty >= 0", name="on_hand_qty_nonnegative"),
        sa.CheckConstraint("reserved_qty >= 0", name="reserved_qty_nonnegative"),
        sa.CheckConstraint("available_qty >= 0", name="available_qty_nonnegative"),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    product_id: Mapped[UUID] = mapped_column(sa.Uuid())
    on_hand_qty: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("0"))
    reserved_qty: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("0"))
    available_qty: Mapped[int] = mapped_column(
        sa.Integer(), server_default=sa.text("0")
    )
    expected_available_date: Mapped[date | None] = mapped_column(sa.Date())
    data_as_of: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True))
    source: Mapped[str] = mapped_column(sa.String(32))
    version: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("1"))


class InventoryLedgerEntry(Record, Base):
    __tablename__ = "inventory_ledger"
    __table_args__ = (
        sa.CheckConstraint(
            "movement_type IN ('receipt', 'shipment', 'adjustment', 'return_sellable', 'return_unsellable')",
            name="movement_type_values",
        ),
        sa.CheckConstraint(
            "source IN ('manual', 'system', 'demo')", name="source_values"
        ),
        sa.ForeignKeyConstraint(
            ("product_id", "store_id"),
            ("products.id", "products.store_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("idempotency_key"),
        sa.Index(
            "ix_inventory_ledger_store_id_product_id_occurred_at",
            "store_id",
            "product_id",
            "occurred_at",
        ),
        sa.Index(
            "ix_inventory_ledger_reference_type_reference_id",
            "reference_type",
            "reference_id",
        ),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    product_id: Mapped[UUID] = mapped_column(sa.Uuid())
    movement_type: Mapped[str] = mapped_column(sa.String(32))
    quantity_delta: Mapped[int] = mapped_column(sa.Integer())
    reference_type: Mapped[str] = mapped_column(sa.String(32))
    reference_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    batch_no: Mapped[str | None] = mapped_column(sa.String(64))
    occurred_at: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True))
    source: Mapped[str] = mapped_column(sa.String(32))
    idempotency_key: Mapped[str] = mapped_column(sa.String(128))


class FbaInventorySnapshot(Record, Base):
    __tablename__ = "fba_inventory_snapshots"
    __table_args__ = (
        sa.CheckConstraint(
            "source IN ('demo', 'imported', 'platform')", name="source_values"
        ),
        sa.CheckConstraint("version > 0", name="version_positive"),
        sa.ForeignKeyConstraint(
            ("product_id", "store_id"),
            ("products.id", "products.store_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint(
            "store_id", "product_id", "marketplace", "data_as_of", "source"
        ),
        sa.CheckConstraint("fulfillable_qty >= 0", name="fulfillable_qty_nonnegative"),
        sa.CheckConstraint("inbound_qty >= 0", name="inbound_qty_nonnegative"),
        sa.CheckConstraint("reserved_qty >= 0", name="reserved_qty_nonnegative"),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    product_id: Mapped[UUID] = mapped_column(sa.Uuid())
    marketplace: Mapped[str] = mapped_column(sa.String(32))
    asin: Mapped[str | None] = mapped_column(sa.String(32))
    fnsku: Mapped[str | None] = mapped_column(sa.String(32))
    fulfillable_qty: Mapped[int] = mapped_column(
        sa.Integer(), server_default=sa.text("0")
    )
    inbound_qty: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("0"))
    reserved_qty: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("0"))
    data_as_of: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True))
    source: Mapped[str] = mapped_column(sa.String(32))
    imported_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), server_default=sa.func.now()
    )
    version: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("1"))


class Checkout(MutableRecord, Base):
    __tablename__ = "checkouts"
    __table_args__ = (
        sa.CheckConstraint(
            "status IN ('pending_payment', 'paid', 'partially_cancelled', 'cancelled', 'completed')",
            name="status_values",
        ),
        sa.UniqueConstraint("idempotency_key"),
        sa.UniqueConstraint("id", "buyer_account_id"),
        sa.Index(
            "ix_checkouts_buyer_account_id_created_at",
            "buyer_account_id",
            sa.text("created_at DESC"),
        ),
    )

    buyer_account_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("buyer_accounts.id", ondelete="RESTRICT")
    )
    status: Mapped[str] = mapped_column(sa.String(32), server_default="pending_payment")
    shipping_address: Mapped[dict[str, Any]] = mapped_column(JSONB())
    idempotency_key: Mapped[str] = mapped_column(sa.String(128))
    simulated: Mapped[bool] = mapped_column(sa.Boolean(), server_default=sa.true())


class SalesOrder(MutableRecord, Base):
    __tablename__ = "sales_orders"
    __table_args__ = (
        sa.CheckConstraint(
            "status IN ('pending_payment', 'paid', 'processing', 'shipped', 'completed', 'cancelled', 'after_sales')",
            name="status_values",
        ),
        sa.CheckConstraint("currency ~ '^[A-Z]{3}$'", name="currency_format"),
        sa.ForeignKeyConstraint(
            ("checkout_id", "buyer_account_id"),
            ("checkouts.id", "checkouts.buyer_account_id"),
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint(
            "simulated_cancel_refund >= 0 AND simulated_cancel_refund <= total_amount",
            name="simulated_cancel_refund_range",
        ),
        sa.UniqueConstraint("order_no"),
        sa.UniqueConstraint("idempotency_key"),
        sa.UniqueConstraint("checkout_id", "store_id"),
        sa.UniqueConstraint("id", "store_id", "buyer_account_id"),
        sa.Index(
            "ix_sales_orders_buyer_account_id_created_at",
            "buyer_account_id",
            sa.text("created_at DESC"),
        ),
        sa.CheckConstraint("subtotal >= 0", name="subtotal_nonnegative"),
        sa.CheckConstraint("discount_total >= 0", name="discount_total_nonnegative"),
        sa.CheckConstraint("total_amount >= 0", name="total_amount_nonnegative"),
    )

    checkout_id: Mapped[UUID] = mapped_column(sa.Uuid())
    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    buyer_account_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("buyer_accounts.id", ondelete="RESTRICT")
    )
    order_no: Mapped[str] = mapped_column(sa.String(32))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="pending_payment")
    currency: Mapped[str] = mapped_column(sa.CHAR(3))
    subtotal: Mapped[Decimal] = mapped_column(sa.Numeric(18, 4))
    discount_total: Mapped[Decimal] = mapped_column(
        sa.Numeric(18, 4), server_default="0"
    )
    total_amount: Mapped[Decimal] = mapped_column(sa.Numeric(18, 4))
    discount_snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    shipping_address: Mapped[dict[str, Any]] = mapped_column(JSONB())
    simulated: Mapped[bool] = mapped_column(sa.Boolean(), server_default=sa.true())
    idempotency_key: Mapped[str] = mapped_column(sa.String(128))

    cancelled_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    cancel_reason: Mapped[str | None] = mapped_column(sa.String(500))
    simulated_cancel_refund: Mapped[Decimal] = mapped_column(
        sa.Numeric(18, 4), server_default="0"
    )


class SalesOrderItem(MutableRecord, Base):
    __tablename__ = "sales_order_items"
    __table_args__ = (
        sa.CheckConstraint("currency ~ '^[A-Z]{3}$'", name="currency_format"),
        sa.ForeignKeyConstraint(
            ("channel_listing_id", "product_id"),
            ("channel_listings.id", "channel_listings.product_id"),
            ondelete="RESTRICT",
        ),
        sa.Index("ix_sales_order_items_sales_order_id", "sales_order_id"),
        sa.Index("ix_sales_order_items_product_id", "product_id"),
        sa.CheckConstraint("quantity > 0", name="quantity_positive"),
        sa.CheckConstraint("unit_price >= 0", name="unit_price_nonnegative"),
        sa.CheckConstraint("discount_amount >= 0", name="discount_amount_nonnegative"),
        sa.CheckConstraint("line_total >= 0", name="line_total_nonnegative"),
    )

    sales_order_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("sales_orders.id", ondelete="RESTRICT")
    )
    product_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("products.id", ondelete="RESTRICT")
    )
    channel_listing_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    quantity: Mapped[int] = mapped_column(sa.Integer())
    unit_price: Mapped[Decimal] = mapped_column(sa.Numeric(18, 6))
    discount_amount: Mapped[Decimal] = mapped_column(
        sa.Numeric(18, 4), server_default="0"
    )
    line_total: Mapped[Decimal] = mapped_column(sa.Numeric(18, 4))
    currency: Mapped[str] = mapped_column(sa.CHAR(3))
    product_snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB())


class Payment(MutableRecord, Base):
    __tablename__ = "payments"
    __table_args__ = (
        sa.CheckConstraint("currency ~ '^[A-Z]{3}$'", name="currency_format"),
        sa.CheckConstraint(
            "status IN ('pending', 'succeeded', 'failed', 'partially_refunded')",
            name="status_values",
        ),
        sa.UniqueConstraint("checkout_id", "currency"),
        sa.UniqueConstraint("idempotency_key"),
        sa.CheckConstraint("amount >= 0", name="amount_nonnegative"),
    )

    checkout_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("checkouts.id", ondelete="RESTRICT")
    )
    currency: Mapped[str] = mapped_column(sa.CHAR(3))
    amount: Mapped[Decimal] = mapped_column(sa.Numeric(18, 4))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="pending")
    provider: Mapped[str] = mapped_column(sa.String(32), server_default="demo")
    external_ref: Mapped[str | None] = mapped_column(sa.String(128))
    idempotency_key: Mapped[str] = mapped_column(sa.String(128))


class BuyerWriteReceipt(Record, Base):
    __tablename__ = "buyer_write_receipts"
    __table_args__ = (sa.UniqueConstraint("buyer_account_id", "request_key"),)

    buyer_account_id: Mapped[UUID] = mapped_column(
        sa.ForeignKey("buyer_accounts.id", ondelete="RESTRICT")
    )
    request_key: Mapped[str] = mapped_column(sa.String(64))
    request_digest: Mapped[str] = mapped_column(sa.String(64))
    response_data: Mapped[dict[str, Any]] = mapped_column(JSONB())
