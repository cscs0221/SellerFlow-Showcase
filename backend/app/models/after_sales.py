from datetime import datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, MutableRecord, Record


class ServiceTicket(MutableRecord, Base):
    __tablename__ = "service_tickets"
    __table_args__ = (
        sa.CheckConstraint(
            "ticket_type IN ('pre_sales', 'order', 'after_sales', 'complaint')",
            name="ticket_type_values",
        ),
        sa.CheckConstraint(
            "status IN ('waiting_assignment', 'processing', 'waiting_buyer', 'waiting_confirmation', 'resolved', 'closed', 'transferred')",
            name="status_values",
        ),
        sa.CheckConstraint(
            "priority IN ('low', 'normal', 'high', 'urgent')", name="priority_values"
        ),
        sa.ForeignKeyConstraint(
            ("sales_order_id", "store_id", "buyer_account_id"),
            (
                "sales_orders.id",
                "sales_orders.store_id",
                "sales_orders.buyer_account_id",
            ),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ("conversation_id", "store_id", "buyer_account_id"),
            (
                "conversations.id",
                "conversations.store_id",
                "conversations.buyer_account_id",
            ),
            ondelete="RESTRICT",
        ),
        sa.Index(
            "ix_service_tickets_store_id_status_priority",
            "store_id",
            "status",
            "priority",
        ),
        sa.Index(
            "ix_service_tickets_buyer_account_id_created_at",
            "buyer_account_id",
            sa.text("created_at DESC"),
        ),
        sa.Index(
            "ix_service_tickets_assignee_employee_id_status",
            "assignee_employee_id",
            "status",
        ),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    buyer_account_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("buyer_accounts.id", ondelete="RESTRICT")
    )
    sales_order_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    conversation_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    ticket_type: Mapped[str] = mapped_column(sa.String(32))
    status: Mapped[str] = mapped_column(
        sa.String(32), server_default="waiting_assignment"
    )
    priority: Mapped[str] = mapped_column(sa.String(16), server_default="normal")
    assignee_employee_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("employee_accounts.id", ondelete="RESTRICT")
    )
    first_response_at: Mapped[datetime | None] = mapped_column(
        sa.DateTime(timezone=True)
    )
    last_reply_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    buyer_continued_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    idle_prompted_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    resolved_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    sla_due_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    resolution_due_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    sla_policy_version: Mapped[int | None] = mapped_column(sa.Integer())


class AfterSalesItem(MutableRecord, Base):
    __tablename__ = "after_sales_items"
    __table_args__ = (
        sa.CheckConstraint(
            "issue_type IN ('not_fit', 'missing', 'damaged', 'usage', 'refund', 'return')",
            name="issue_type_values",
        ),
        sa.CheckConstraint(
            "requested_resolution IN ('refund', 'return_refund', 'replacement', 'repair', 'other')",
            name="requested_resolution_values",
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'confirmed', 'refunded', 'returned', 'rejected', 'closed')",
            name="status_values",
        ),
        sa.UniqueConstraint("ticket_id", "sales_order_item_id", "issue_type"),
        sa.UniqueConstraint("id", "ticket_id"),
        sa.Index("ix_after_sales_items_sales_order_item_id", "sales_order_item_id"),
        sa.CheckConstraint("quantity > 0", name="quantity_positive"),
        sa.CheckConstraint("processed_qty >= 0", name="processed_qty_nonnegative"),
    )

    ticket_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("service_tickets.id", ondelete="RESTRICT")
    )
    sales_order_item_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("sales_order_items.id", ondelete="RESTRICT")
    )
    quantity: Mapped[int] = mapped_column(sa.Integer())
    issue_type: Mapped[str] = mapped_column(sa.String(32))
    requested_resolution: Mapped[str] = mapped_column(sa.String(32))
    policy_version: Mapped[str | None] = mapped_column(sa.String(48))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="pending")
    processed_qty: Mapped[int] = mapped_column(
        sa.Integer(), server_default=sa.text("0")
    )


class AfterSalesEvent(Record, Base):
    __tablename__ = "after_sales_events"
    __table_args__ = (
        sa.CheckConstraint(
            "visibility IN ('buyer', 'internal')", name="visibility_values"
        ),
        sa.CheckConstraint(
            "actor_type IN ('buyer', 'employee', 'system', 'agent')",
            name="actor_type_values",
        ),
        sa.Index(
            "ix_after_sales_events_ticket_id_created_at", "ticket_id", "created_at"
        ),
        sa.Index(
            "ix_after_sales_events_visibility_created_at", "visibility", "created_at"
        ),
    )

    ticket_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("service_tickets.id", ondelete="RESTRICT")
    )
    event_type: Mapped[str] = mapped_column(sa.String(48))
    visibility: Mapped[str] = mapped_column(sa.String(16), server_default="buyer")
    actor_type: Mapped[str] = mapped_column(sa.String(32))
    actor_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    payload: Mapped[dict[str, Any]] = mapped_column(
        JSONB(), server_default=sa.text("'{}'::jsonb")
    )


class RefundRecord(MutableRecord, Base):
    __tablename__ = "refund_records"
    __table_args__ = (
        sa.CheckConstraint("currency ~ '^[A-Z]{3}$'", name="currency_format"),
        sa.CheckConstraint(
            "internal_decision IN ('refund', 'return_refund', 'replacement', 'deny')",
            name="internal_decision_values",
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'executing', 'succeeded', 'failed', 'unknown')",
            name="status_values",
        ),
        sa.ForeignKeyConstraint(
            ("after_sales_item_id", "ticket_id"),
            ("after_sales_items.id", "after_sales_items.ticket_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("idempotency_key"),
        sa.Index("ix_refund_records_ticket_id_status", "ticket_id", "status"),
        sa.CheckConstraint("amount >= 0", name="amount_nonnegative"),
    )

    ticket_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("service_tickets.id", ondelete="RESTRICT")
    )
    after_sales_item_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    amount: Mapped[Decimal] = mapped_column(sa.Numeric(18, 4))
    currency: Mapped[str] = mapped_column(sa.CHAR(3))
    internal_decision: Mapped[str] = mapped_column(sa.String(32))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="pending")
    external_ref: Mapped[str | None] = mapped_column(sa.String(128))
    idempotency_key: Mapped[str] = mapped_column(sa.String(128))


class ReturnRecord(MutableRecord, Base):
    __tablename__ = "return_records"
    __table_args__ = (
        sa.CheckConstraint(
            "status IN ('pending', 'in_transit', 'received', 'inspecting', 'completed', 'cancelled')",
            name="status_values",
        ),
        sa.CheckConstraint(
            "inspection_result IN ('sellable', 'unsellable', 'partial')",
            name="inspection_result_values",
        ),
        sa.ForeignKeyConstraint(
            ("after_sales_item_id", "ticket_id"),
            ("after_sales_items.id", "after_sales_items.ticket_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("idempotency_key"),
        sa.Index("ix_return_records_ticket_id_status", "ticket_id", "status"),
        sa.CheckConstraint(
            "sellable_qty::bigint + unsellable_qty <= quantity",
            name="inspection_total_within_quantity",
        ),
        sa.CheckConstraint("quantity > 0", name="quantity_positive"),
        sa.CheckConstraint("sellable_qty >= 0", name="sellable_qty_nonnegative"),
        sa.CheckConstraint("unsellable_qty >= 0", name="unsellable_qty_nonnegative"),
    )

    ticket_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("service_tickets.id", ondelete="RESTRICT")
    )
    after_sales_item_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    quantity: Mapped[int] = mapped_column(sa.Integer())
    status: Mapped[str] = mapped_column(sa.String(32), server_default="pending")
    received_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    inspection_result: Mapped[str | None] = mapped_column(sa.String(32))
    sellable_qty: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("0"))
    unsellable_qty: Mapped[int] = mapped_column(
        sa.Integer(), server_default=sa.text("0")
    )
    sellable_ledger_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("inventory_ledger.id", ondelete="RESTRICT")
    )
    unsellable_ledger_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("inventory_ledger.id", ondelete="RESTRICT")
    )
    idempotency_key: Mapped[str] = mapped_column(sa.String(128))
