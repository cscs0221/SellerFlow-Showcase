from datetime import date, datetime
from typing import Any
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, MutableRecord, Record


class Shipment(MutableRecord, Base):
    __tablename__ = "shipments"
    __table_args__ = (
        sa.CheckConstraint(
            "status IN ('created', 'shipped', 'in_transit', 'customs', 'delivered', 'fba_received', 'fulfillable', 'exception')",
            name="status_values",
        ),
        sa.CheckConstraint(
            "source IN ('manual', 'imported', 'demo')", name="source_values"
        ),
        sa.ForeignKeyConstraint(
            ("purchase_order_id", "store_id"),
            ("purchase_orders.id", "purchase_orders.store_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("shipment_no"),
        sa.UniqueConstraint("id", "store_id"),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    shipment_no: Mapped[str] = mapped_column(sa.String(32))
    purchase_order_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    channel: Mapped[str | None] = mapped_column(sa.String(64))
    route: Mapped[str | None] = mapped_column(sa.String(120))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="created")
    eta_date: Mapped[date | None] = mapped_column(sa.Date())
    dispatched_on: Mapped[date | None] = mapped_column(sa.Date())
    available_on: Mapped[date | None] = mapped_column(sa.Date())
    source: Mapped[str] = mapped_column(sa.String(32))
    external_ref: Mapped[str | None] = mapped_column(sa.String(128))


class ShipmentLine(MutableRecord, Base):
    __tablename__ = "shipment_lines"
    __table_args__ = (
        sa.UniqueConstraint("shipment_id", "purchase_receipt_line_id", "batch_no"),
        sa.CheckConstraint(
            "(shipped_qty IS NULL AND received_qty IS NULL) OR "
            "(shipped_qty IS NOT NULL AND received_qty IS NOT NULL AND "
            "received_qty >= 0 AND received_qty <= shipped_qty AND shipped_qty <= quantity)",
            name="shipment_progress",
        ),
        sa.CheckConstraint("quantity > 0", name="quantity_positive"),
    )

    shipment_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("shipments.id", ondelete="RESTRICT")
    )
    product_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("products.id", ondelete="RESTRICT")
    )
    quantity: Mapped[int] = mapped_column(sa.Integer())
    shipped_qty: Mapped[int | None] = mapped_column(sa.Integer())
    received_qty: Mapped[int | None] = mapped_column(sa.Integer())
    purchase_receipt_line_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("purchase_receipt_lines.id", ondelete="RESTRICT")
    )
    batch_no: Mapped[str | None] = mapped_column(sa.String(64))


class LogisticsEvent(Record, Base):
    __tablename__ = "logistics_events"
    __table_args__ = (
        sa.CheckConstraint(
            "event_type IN ('pickup', 'departure', 'arrival', 'customs', 'delivered', 'fba_received', 'fulfillable', 'exception')",
            name="event_type_values",
        ),
        sa.CheckConstraint(
            "source IN ('manual', 'imported', 'demo')", name="source_values"
        ),
        sa.UniqueConstraint("dedup_key"),
        sa.Index(
            "ix_logistics_events_shipment_id_occurred_at", "shipment_id", "occurred_at"
        ),
        sa.CheckConstraint("quantity >= 0", name="quantity_nonnegative"),
    )

    shipment_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("shipments.id", ondelete="RESTRICT")
    )
    event_type: Mapped[str] = mapped_column(sa.String(48))
    occurred_at: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True))
    source: Mapped[str] = mapped_column(sa.String(32))
    external_event_id: Mapped[str | None] = mapped_column(sa.String(128))
    dedup_key: Mapped[str] = mapped_column(sa.String(160))
    quantity: Mapped[int | None] = mapped_column(sa.Integer())
    details: Mapped[dict[str, Any]] = mapped_column(
        JSONB(), server_default=sa.text("'{}'::jsonb")
    )


class FbaReceipt(MutableRecord, Base):
    __tablename__ = "fba_receipts"
    __table_args__ = (
        sa.CheckConstraint(
            "source IN ('demo', 'imported', 'platform')", name="source_values"
        ),
        sa.CheckConstraint(
            "status IN ('received', 'discrepancy', 'closed')", name="status_values"
        ),
        sa.ForeignKeyConstraint(
            ("shipment_id", "store_id"),
            ("shipments.id", "shipments.store_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("receipt_no"),
        sa.Index("ix_fba_receipts_shipment_id", "shipment_id"),
        sa.CheckConstraint(
            "total_received_qty >= 0", name="total_received_qty_nonnegative"
        ),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    shipment_id: Mapped[UUID] = mapped_column(sa.Uuid())
    receipt_no: Mapped[str] = mapped_column(sa.String(32))
    received_at: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True))
    source: Mapped[str] = mapped_column(sa.String(32))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="received")
    total_received_qty: Mapped[int] = mapped_column(
        sa.Integer(), server_default=sa.text("0")
    )
    difference_qty: Mapped[int] = mapped_column(
        sa.Integer(), server_default=sa.text("0")
    )
    external_ref: Mapped[str | None] = mapped_column(sa.String(128))


class FbaReceiptLine(MutableRecord, Base):
    __tablename__ = "fba_receipt_lines"
    __table_args__ = (
        sa.CheckConstraint(
            "discrepancy_type IN ('short', 'over', 'damaged', 'lost', 'rejected')",
            name="discrepancy_type_values",
        ),
        sa.Index(
            "ix_fba_receipt_lines_fba_receipt_id_product_id",
            "fba_receipt_id",
            "product_id",
        ),
        sa.CheckConstraint("received_qty >= 0", name="received_qty_nonnegative"),
    )

    fba_receipt_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("fba_receipts.id", ondelete="RESTRICT")
    )
    product_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("products.id", ondelete="RESTRICT")
    )
    received_qty: Mapped[int] = mapped_column(sa.Integer())
    difference_qty: Mapped[int] = mapped_column(
        sa.Integer(), server_default=sa.text("0")
    )
    discrepancy_type: Mapped[str | None] = mapped_column(sa.String(32))
    note: Mapped[str | None] = mapped_column(sa.Text())
