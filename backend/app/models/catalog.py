from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, MutableRecord, Record


class ProductCategory(MutableRecord, Base):
    __tablename__ = "product_categories"
    __table_args__ = (
        sa.CheckConstraint("status IN ('active', 'disabled')", name="status_values"),
        sa.UniqueConstraint("code"),
    )

    parent_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("product_categories.id", ondelete="RESTRICT")
    )
    code: Mapped[str] = mapped_column(sa.String(64))
    name: Mapped[str] = mapped_column(sa.String(120))
    path: Mapped[str] = mapped_column(sa.Text())
    sort_order: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("0"))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="active")


class Product(MutableRecord, Base):
    __tablename__ = "products"
    __table_args__ = (
        sa.CheckConstraint(
            "status IN ('draft', 'active', 'inactive', 'archived')",
            name="status_values",
        ),
        sa.CheckConstraint("currency ~ '^[A-Z]{3}$'", name="currency_format"),
        sa.CheckConstraint(
            "rating_source IN ('demo', 'imported')", name="rating_source_values"
        ),
        sa.UniqueConstraint("store_id", "internal_sku"),
        sa.UniqueConstraint("id", "store_id"),
        sa.Index(
            "ix_products_store_id_status_category_id",
            "store_id",
            "status",
            "category_id",
        ),
        sa.CheckConstraint(
            "simulated_rating BETWEEN 0 AND 5", name="simulated_rating_range"
        ),
        sa.CheckConstraint("price_amount >= 0", name="price_amount_nonnegative"),
        sa.CheckConstraint("rating_count >= 0", name="rating_count_nonnegative"),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    category_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("product_categories.id", ondelete="RESTRICT")
    )
    internal_sku: Mapped[str] = mapped_column(sa.String(64))
    title: Mapped[str] = mapped_column(sa.String(200))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="draft")
    currency: Mapped[str] = mapped_column(sa.CHAR(3))
    price_amount: Mapped[Decimal] = mapped_column(sa.Numeric(18, 6))
    simulated_rating: Mapped[Decimal | None] = mapped_column(sa.Numeric(3, 2))
    rating_count: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("0"))
    rating_source: Mapped[str] = mapped_column(sa.String(32), server_default="demo")
    rating_updated_at: Mapped[datetime | None] = mapped_column(
        sa.DateTime(timezone=True)
    )
    attributes: Mapped[dict[str, Any]] = mapped_column(
        JSONB(), server_default=sa.text("'{}'::jsonb")
    )


class ProductImage(Record, Base):
    __tablename__ = "product_images"

    store_id: Mapped[UUID] = mapped_column(sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT"))
    data: Mapped[bytes] = mapped_column(sa.LargeBinary())
    published: Mapped[bool] = mapped_column(sa.Boolean(), server_default=sa.false())


class ProductContentVersion(MutableRecord, Base):
    __tablename__ = "product_content_versions"
    __table_args__ = (
        sa.CheckConstraint("version_no > 0", name="version_no_positive"),
        sa.CheckConstraint(
            "status IN ('draft', 'active', 'expired', 'disabled')", name="status_values"
        ),
        sa.CheckConstraint("source IN ('manual', 'imported')", name="source_values"),
        sa.UniqueConstraint("product_id", "version_no"),
        sa.CheckConstraint("effective_to > effective_from", name="effective_period"),
    )

    product_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("products.id", ondelete="RESTRICT")
    )
    version_no: Mapped[int] = mapped_column(sa.Integer())
    content: Mapped[dict[str, Any]] = mapped_column(JSONB())
    status: Mapped[str] = mapped_column(sa.String(32), server_default="draft")
    effective_from: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    effective_to: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    source: Mapped[str] = mapped_column(sa.String(32))
    created_by_employee_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("employee_accounts.id", ondelete="RESTRICT")
    )


class ChannelListing(MutableRecord, Base):
    __tablename__ = "channel_listings"
    __table_args__ = (
        sa.CheckConstraint("status IN ('active', 'inactive')", name="status_values"),
        sa.ForeignKeyConstraint(
            ("product_id", "store_id"),
            ("products.id", "products.store_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("store_id", "marketplace", "seller_sku"),
        sa.UniqueConstraint("id", "product_id"),
        sa.Index("ix_channel_listings_store_id_asin", "store_id", "asin"),
        sa.Index("ix_channel_listings_store_id_fnsku", "store_id", "fnsku"),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    product_id: Mapped[UUID] = mapped_column(sa.Uuid())
    marketplace: Mapped[str] = mapped_column(sa.String(32))
    seller_sku: Mapped[str] = mapped_column(sa.String(64))
    asin: Mapped[str | None] = mapped_column(sa.String(32))
    fnsku: Mapped[str | None] = mapped_column(sa.String(32))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="active")


class Supplier(MutableRecord, Base):
    __tablename__ = "suppliers"
    __table_args__ = (
        sa.CheckConstraint("status IN ('active', 'inactive')", name="status_values"),
        sa.UniqueConstraint("store_id", "name"),
        sa.UniqueConstraint("id", "store_id"),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    name: Mapped[str] = mapped_column(sa.String(160))
    contact_name: Mapped[str | None] = mapped_column(sa.String(80))
    contact_email: Mapped[str | None] = mapped_column(sa.String(254))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="active")
    note: Mapped[str | None] = mapped_column(sa.Text())


class SupplierProduct(MutableRecord, Base):
    __tablename__ = "supplier_products"
    __table_args__ = (
        sa.CheckConstraint("status IN ('active', 'inactive')", name="status_values"),
        sa.ForeignKeyConstraint(
            ("supplier_id", "store_id"),
            ("suppliers.id", "suppliers.store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ("product_id", "store_id"),
            ("products.id", "products.store_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint(
            "supplier_id",
            "product_id",
            "supplier_sku",
            postgresql_nulls_not_distinct=True,
        ),
        sa.UniqueConstraint("id", "store_id"),
        sa.Index(
            "uq_supplier_products_active_primary",
            "product_id",
            unique=True,
            postgresql_where=sa.text("is_primary AND status = 'active'"),
        ),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    supplier_id: Mapped[UUID] = mapped_column(sa.Uuid())
    product_id: Mapped[UUID] = mapped_column(sa.Uuid())
    supplier_sku: Mapped[str | None] = mapped_column(sa.String(64))
    is_primary: Mapped[bool] = mapped_column(sa.Boolean(), server_default=sa.false())
    status: Mapped[str] = mapped_column(sa.String(32), server_default="active")


class SupplierQuote(MutableRecord, Base):
    __tablename__ = "supplier_quotes"
    __table_args__ = (
        sa.CheckConstraint("currency ~ '^[A-Z]{3}$'", name="currency_format"),
        sa.CheckConstraint(
            "status IN ('active', 'expired', 'disabled')", name="status_values"
        ),
        sa.CheckConstraint("source IN ('manual', 'imported', 'demo')", name="source_values"),
        sa.CheckConstraint("quote_version > 0", name="quote_version_positive"),
        sa.ForeignKeyConstraint(
            ("supplier_product_id", "store_id"),
            ("supplier_products.id", "supplier_products.store_id"),
            ondelete="RESTRICT",
        ),
        sa.Index(
            "ix_supplier_quotes_supplier_product_id_status_valid_to",
            "supplier_product_id",
            "status",
            "valid_to",
        ),
        sa.CheckConstraint("valid_to >= valid_from", name="valid_period"),
        sa.CheckConstraint("unit_price > 0", name="unit_price_positive"),
        sa.CheckConstraint("moq > 0", name="moq_positive"),
        sa.CheckConstraint("carton_qty > 0", name="carton_qty_positive"),
        sa.CheckConstraint("lead_time_days >= 0", name="lead_time_days_nonnegative"),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    supplier_product_id: Mapped[UUID] = mapped_column(sa.Uuid())
    currency: Mapped[str] = mapped_column(sa.CHAR(3))
    unit_price: Mapped[Decimal] = mapped_column(sa.Numeric(18, 6))
    moq: Mapped[int] = mapped_column(sa.Integer())
    carton_qty: Mapped[int] = mapped_column(sa.Integer())
    lead_time_days: Mapped[int] = mapped_column(sa.Integer())
    valid_from: Mapped[date] = mapped_column(sa.Date())
    valid_to: Mapped[date] = mapped_column(sa.Date())
    status: Mapped[str] = mapped_column(sa.String(32), server_default="active")
    source: Mapped[str] = mapped_column(sa.String(32))
    quote_version: Mapped[int] = mapped_column(
        sa.Integer(), server_default=sa.text("1")
    )
