from datetime import datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, MutableRecord


class BuyerAccount(MutableRecord, Base):
    __tablename__ = "buyer_accounts"
    __table_args__ = (
        sa.CheckConstraint("status IN ('active', 'disabled')", name="status_values"),
        sa.UniqueConstraint("username_normalized"),
        sa.UniqueConstraint("email_normalized"),
        sa.CheckConstraint("length(username) BETWEEN 3 AND 20", name="username_length"),
    )

    username: Mapped[str] = mapped_column(sa.String(20))
    username_normalized: Mapped[str] = mapped_column(sa.String(20))
    email: Mapped[str] = mapped_column(sa.String(254))
    email_normalized: Mapped[str] = mapped_column(sa.String(254))
    password_hash: Mapped[str] = mapped_column(sa.String(255))
    display_name: Mapped[str | None] = mapped_column(sa.String(80))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="active")
    last_login_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))

    recent_searches: Mapped[list[str]] = mapped_column(
        JSONB(), server_default=sa.text("'[]'::jsonb")
    )

    guide_preferences: Mapped[dict] = mapped_column(
        JSONB(), server_default=sa.text("'{}'::jsonb"), deferred=True,
    )

    cart_state: Mapped[dict] = mapped_column(JSONB(), server_default=sa.text("'{}'::jsonb"))


class BuyerShippingAddress(MutableRecord, Base):
    __tablename__ = "buyer_shipping_addresses"
    __table_args__ = (
        sa.CheckConstraint("jsonb_typeof(details) = 'object'", name="details_object"),
        sa.Index("ix_buyer_shipping_addresses_buyer_account_id", "buyer_account_id"),
        sa.Index(
            "uq_buyer_shipping_addresses_selected", "buyer_account_id", unique=True,
            postgresql_where=sa.text("selected"),
        ),
    )

    buyer_account_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("buyer_accounts.id", ondelete="RESTRICT")
    )
    details: Mapped[dict[str, Any]] = mapped_column(JSONB())
    selected: Mapped[bool] = mapped_column(sa.Boolean(), server_default=sa.false())


class EmployeeAccount(MutableRecord, Base):
    __tablename__ = "employee_accounts"
    __table_args__ = (
        sa.CheckConstraint("role IN ('operations', 'store_admin')", name="role_values"),
        sa.CheckConstraint("status IN ('active', 'disabled')", name="status_values"),
        sa.UniqueConstraint("username_normalized"),
        sa.UniqueConstraint("email_normalized"),
    )

    username: Mapped[str] = mapped_column(sa.String(20))
    username_normalized: Mapped[str] = mapped_column(sa.String(20))
    email: Mapped[str] = mapped_column(sa.String(254))
    email_normalized: Mapped[str] = mapped_column(sa.String(254))
    password_hash: Mapped[str] = mapped_column(sa.String(255))
    display_name: Mapped[str] = mapped_column(sa.String(80))
    role: Mapped[str] = mapped_column(sa.String(32))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="active")
    must_change_password: Mapped[bool] = mapped_column(
        sa.Boolean(), server_default=sa.true()
    )
    created_by_employee_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("employee_accounts.id", ondelete="RESTRICT")
    )
    last_login_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))


class Store(MutableRecord, Base):
    __tablename__ = "stores"
    __table_args__ = (
        sa.CheckConstraint(
            "status IN ('active', 'disabled', 'suspended')", name="status_values"
        ),
        sa.CheckConstraint("currency ~ '^[A-Z]{3}$'", name="currency_format"),
        sa.CheckConstraint(
            "rating_source IN ('demo', 'imported')", name="rating_source_values"
        ),
        sa.CheckConstraint("shipping_market ~ '^[A-Z]{2}$'", name="shipping_market_format"),
        sa.Index("ix_stores_shipping_market_status", "shipping_market", "status"),
        sa.UniqueConstraint("slug"),
        sa.CheckConstraint(
            "simulated_rating BETWEEN 0 AND 5", name="simulated_rating_range"
        ),
        sa.CheckConstraint(
            "jsonb_typeof(service_tags) = 'array'", name="service_tags_array"
        ),
        sa.CheckConstraint("rating_count >= 0", name="rating_count_nonnegative"),
    )

    name: Mapped[str] = mapped_column(sa.String(120))
    slug: Mapped[str] = mapped_column(sa.String(80))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="active")
    shipping_market: Mapped[str | None] = mapped_column(sa.String(2))
    currency: Mapped[str] = mapped_column(sa.CHAR(3))
    timezone: Mapped[str] = mapped_column(sa.String(64))
    logo_url: Mapped[str | None] = mapped_column(sa.Text())
    description: Mapped[str | None] = mapped_column(sa.Text())
    main_category_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("product_categories.id", ondelete="RESTRICT")
    )
    simulated_rating: Mapped[Decimal | None] = mapped_column(sa.Numeric(3, 2))
    rating_count: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("0"))
    rating_source: Mapped[str] = mapped_column(sa.String(32), server_default="demo")
    rating_updated_at: Mapped[datetime | None] = mapped_column(
        sa.DateTime(timezone=True)
    )
    service_tags: Mapped[list[str]] = mapped_column(
        JSONB(), server_default=sa.text("'[]'::jsonb")
    )


class EmployeeStoreAuthorization(MutableRecord, Base):
    __tablename__ = "employee_store_authorizations"
    __table_args__ = (
        sa.CheckConstraint("status IN ('active', 'revoked')", name="status_values"),
        sa.UniqueConstraint("employee_account_id", "store_id"),
        sa.Index(
            "ix_employee_store_authorizations_store_id_status", "store_id", "status"
        ),
    )

    employee_account_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("employee_accounts.id", ondelete="RESTRICT")
    )
    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    status: Mapped[str] = mapped_column(sa.String(32), server_default="active")
    granted_by_employee_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("employee_accounts.id", ondelete="RESTRICT")
    )
    granted_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), server_default=sa.func.now()
    )
    revoked_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))


class StorePolicy(MutableRecord, Base):
    __tablename__ = "store_policies"
    __table_args__ = (
        sa.CheckConstraint(
            "policy_type IN ('discount', 'after_sales', 'sla')",
            name="policy_type_values",
        ),
        sa.CheckConstraint("version_no > 0", name="version_no_positive"),
        sa.CheckConstraint(
            "status IN ('draft', 'active', 'expired', 'disabled')", name="status_values"
        ),
        sa.UniqueConstraint("store_id", "policy_type", "version_no"),
        sa.Index(
            "uq_store_policies_active_type",
            "store_id",
            "policy_type",
            unique=True,
            postgresql_where=sa.text("status = 'active' AND policy_type <> 'discount'"),
        ),
        sa.CheckConstraint("effective_to > effective_from", name="effective_period"),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    policy_type: Mapped[str] = mapped_column(sa.String(32))
    version_no: Mapped[int] = mapped_column(sa.Integer())
    status: Mapped[str] = mapped_column(sa.String(32), server_default="draft")
    config: Mapped[dict[str, Any]] = mapped_column(JSONB())
    effective_from: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    effective_to: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    created_by_employee_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("employee_accounts.id", ondelete="RESTRICT")
    )
    change_reason: Mapped[str | None] = mapped_column(sa.Text())
