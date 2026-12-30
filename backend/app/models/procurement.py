from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, MutableRecord, Record


class ReplenishmentRule(MutableRecord, Base):
    __tablename__ = "replenishment_rules"
    __table_args__ = (
        sa.CheckConstraint("version > 0", name="version_positive"),
        sa.CheckConstraint("status IN ('active', 'disabled')", name="status_values"),
        sa.ForeignKeyConstraint(
            ("product_id", "store_id"),
            ("products.id", "products.store_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("store_id", "product_id", "version"),
        sa.Index(
            "uq_replenishment_rules_active_product",
            "store_id",
            "product_id",
            unique=True,
            postgresql_where=sa.text("status = 'active'"),
        ),
        sa.CheckConstraint("lead_time_days >= 0", name="lead_time_days_nonnegative"),
        sa.CheckConstraint("planning_days >= 0", name="planning_days_nonnegative"),
        sa.CheckConstraint("safety_days >= 0", name="safety_days_nonnegative"),
        sa.CheckConstraint(
            "safety_stock_qty >= 0", name="safety_stock_qty_nonnegative"
        ),
        sa.CheckConstraint(
            "warning_window_days >= 0", name="warning_window_days_nonnegative"
        ),
        sa.CheckConstraint(
            "scan_interval_hours >= 0", name="scan_interval_hours_nonnegative"
        ),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    product_id: Mapped[UUID] = mapped_column(sa.Uuid())
    lead_time_days: Mapped[int] = mapped_column(sa.Integer())
    planning_days: Mapped[int] = mapped_column(
        sa.Integer(), server_default=sa.text("14")
    )
    safety_days: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("14"))
    safety_stock_qty: Mapped[int | None] = mapped_column(sa.Integer())
    warning_window_days: Mapped[int] = mapped_column(
        sa.Integer(), server_default=sa.text("7")
    )
    scan_interval_hours: Mapped[int] = mapped_column(
        sa.Integer(), server_default=sa.text("4")
    )
    config: Mapped[dict[str, Any]] = mapped_column(
        JSONB(), server_default=sa.text("'{}'::jsonb")
    )
    version: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("1"))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="active")


class ReplenishmentCalculation(Record, Base):
    __tablename__ = "replenishment_calculations"
    __table_args__ = (
        sa.CheckConstraint(
            "risk_level IN ('urgent', 'high', 'medium', 'observe', 'none')",
            name="risk_level_values",
        ),
        sa.ForeignKeyConstraint(
            ("product_id", "store_id"),
            ("products.id", "products.store_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("id", "store_id", "product_id"),
        sa.Index(
            "ix_replenishment_calculations_store_product_time",
            "store_id",
            "product_id",
            sa.text("calculation_at DESC"),
        ),
        sa.Index(
            "ix_replenishment_calculations_calculation_batch", "calculation_batch"
        ),
        sa.CheckConstraint("suggested_qty >= 0", name="suggested_qty_nonnegative"),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    product_id: Mapped[UUID] = mapped_column(sa.Uuid())
    calculation_batch: Mapped[str] = mapped_column(sa.String(64))
    calculation_at: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True))
    data_as_of: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True))
    formula_version: Mapped[str] = mapped_column(sa.String(32))
    risk_level: Mapped[str] = mapped_column(sa.String(16))
    risk_date: Mapped[date | None] = mapped_column(sa.Date())
    latest_order_date: Mapped[date | None] = mapped_column(sa.Date())
    suggested_qty: Mapped[int | None] = mapped_column(sa.Integer())
    inputs_snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB())
    result_snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB())


class ReplenishmentAlert(MutableRecord, Base):
    __tablename__ = "replenishment_alerts"
    __table_args__ = (
        sa.CheckConstraint(
            "risk_type IN ('quantity_gap', 'timing_risk', 'data_quality')",
            name="risk_type_values",
        ),
        sa.CheckConstraint(
            "risk_level IN ('urgent', 'high', 'medium', 'observe', 'none')",
            name="risk_level_values",
        ),
        sa.CheckConstraint(
            "status IN ('open', 'acknowledged', 'deferred', 'processing', 'resolved', 'expired')",
            name="status_values",
        ),
        sa.ForeignKeyConstraint(
            ("previous_alert_id", "store_id", "product_id"),
            (
                "replenishment_alerts.id",
                "replenishment_alerts.store_id",
                "replenishment_alerts.product_id",
            ),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ("latest_calculation_id", "store_id", "product_id"),
            (
                "replenishment_calculations.id",
                "replenishment_calculations.store_id",
                "replenishment_calculations.product_id",
            ),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ("product_id", "store_id"),
            ("products.id", "products.store_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("id", "store_id"),
        sa.UniqueConstraint("id", "store_id", "product_id"),
        sa.Index(
            "ix_replenishment_alerts_store_id_status_risk_level",
            "store_id",
            "status",
            "risk_level",
        ),
        sa.Index(
            "ix_replenishment_alerts_product_id_last_evaluated_at",
            "product_id",
            sa.text("last_evaluated_at DESC"),
        ),
        sa.Index(
            "uq_replenishment_alerts_active_key",
            "dedup_key",
            unique=True,
            postgresql_where=sa.text(
                "status IN ('open', 'acknowledged', 'deferred', 'processing')"
            ),
        ),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    product_id: Mapped[UUID] = mapped_column(sa.Uuid())
    risk_type: Mapped[str] = mapped_column(sa.String(32))
    risk_level: Mapped[str] = mapped_column(sa.String(16))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="open")
    dedup_key: Mapped[str] = mapped_column(sa.String(160))
    previous_alert_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    latest_calculation_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    first_seen_at: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True))
    last_evaluated_at: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True))
    defer_until: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    resolved_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))


class PurchasePlan(MutableRecord, Base):
    __tablename__ = "purchase_plans"
    __table_args__ = (
        sa.CheckConstraint(
            "status IN ('draft', 'pending_confirmation', 'confirmed', 'cancelled', 'superseded')",
            name="status_values",
        ),
        sa.CheckConstraint("version > 0", name="version_positive"),
        sa.ForeignKeyConstraint(
            ("current_version_id", "id"),
            ("purchase_plan_versions.id", "purchase_plan_versions.plan_id"),
            ondelete="RESTRICT",
            use_alter=True,
        ),
        sa.ForeignKeyConstraint(
            ("source_alert_id", "store_id"),
            ("replenishment_alerts.id", "replenishment_alerts.store_id"),
            ondelete="RESTRICT",
        ),
    )

    assignee_employee_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("employee_accounts.id", ondelete="RESTRICT"),
        index=True,
    )
    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    title: Mapped[str] = mapped_column(sa.String(160))
    source_alert_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    current_version_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    status: Mapped[str] = mapped_column(sa.String(32), server_default="draft")
    created_by_employee_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("employee_accounts.id", ondelete="RESTRICT")
    )
    version: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("1"))


class PurchasePlanVersion(MutableRecord, Base):
    __tablename__ = "purchase_plan_versions"
    __table_args__ = (
        sa.CheckConstraint("version_no > 0", name="version_no_positive"),
        sa.CheckConstraint(
            "status IN ('draft', 'pending_confirmation', 'confirmed', 'executing', 'executed', 'failed', 'unknown', 'cancelled', 'superseded')",
            name="status_values",
        ),
        sa.CheckConstraint("currency ~ '^[A-Z]{3}$'", name="currency_format"),
        sa.UniqueConstraint("plan_id", "version_no"),
        sa.UniqueConstraint("id", "plan_id"),
        sa.Index("ix_purchase_plan_versions_status_created_at", "status", "created_at"),
        sa.CheckConstraint("total_amount >= 0", name="total_amount_nonnegative"),
    )

    plan_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("purchase_plans.id", ondelete="RESTRICT")
    )
    version_no: Mapped[int] = mapped_column(sa.Integer())
    status: Mapped[str] = mapped_column(sa.String(32), server_default="draft")
    calculation_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("replenishment_calculations.id", ondelete="RESTRICT")
    )
    parameter_snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB())
    total_amount: Mapped[Decimal] = mapped_column(sa.Numeric(18, 4), server_default="0")
    currency: Mapped[str] = mapped_column(sa.CHAR(3))
    created_by_employee_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("employee_accounts.id", ondelete="RESTRICT")
    )


class PurchasePlanLine(MutableRecord, Base):
    __tablename__ = "purchase_plan_lines"
    __table_args__ = (
        sa.CheckConstraint("currency ~ '^[A-Z]{3}$'", name="currency_format"),
        sa.UniqueConstraint("plan_version_id", "product_id", "supplier_id"),
        sa.CheckConstraint("quantity >= 0", name="quantity_nonnegative"),
        sa.CheckConstraint("unit_price >= 0", name="unit_price_nonnegative"),
        sa.CheckConstraint("amount >= 0", name="amount_nonnegative"),
        sa.CheckConstraint("moq >= 0", name="moq_nonnegative"),
        sa.CheckConstraint("carton_qty >= 0", name="carton_qty_nonnegative"),
    )

    plan_version_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("purchase_plan_versions.id", ondelete="RESTRICT")
    )
    product_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("products.id", ondelete="RESTRICT")
    )
    supplier_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("suppliers.id", ondelete="RESTRICT")
    )
    supplier_quote_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("supplier_quotes.id", ondelete="RESTRICT")
    )
    quantity: Mapped[int] = mapped_column(sa.Integer())
    unit_price: Mapped[Decimal] = mapped_column(sa.Numeric(18, 6))
    amount: Mapped[Decimal] = mapped_column(sa.Numeric(18, 4))
    currency: Mapped[str] = mapped_column(sa.CHAR(3))
    moq: Mapped[int] = mapped_column(sa.Integer())
    carton_qty: Mapped[int] = mapped_column(sa.Integer())
    expected_available_date: Mapped[date | None] = mapped_column(sa.Date())


class PurchaseOrder(MutableRecord, Base):
    __tablename__ = "purchase_orders"
    __table_args__ = (
        sa.CheckConstraint(
            "status IN ('confirmed', 'executing', 'partially_received', 'received', 'failed', 'unknown', 'cancelled')",
            name="status_values",
        ),
        sa.CheckConstraint("currency ~ '^[A-Z]{3}$'", name="currency_format"),
        sa.ForeignKeyConstraint(
            ("supplier_id", "store_id"),
            ("suppliers.id", "suppliers.store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ("confirmation_id", "store_id"),
            ("operation_confirmations.id", "operation_confirmations.store_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("purchase_no"),
        sa.UniqueConstraint("plan_version_id"),
        sa.UniqueConstraint("confirmation_id"),
        sa.UniqueConstraint("idempotency_key"),
        sa.UniqueConstraint("id", "store_id"),
        sa.CheckConstraint("total_amount >= 0", name="total_amount_nonnegative"),
    )

    assignee_employee_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("employee_accounts.id", ondelete="RESTRICT"),
        index=True,
    )
    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    plan_version_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("purchase_plan_versions.id", ondelete="RESTRICT")
    )
    supplier_id: Mapped[UUID] = mapped_column(sa.Uuid())
    purchase_no: Mapped[str] = mapped_column(sa.String(32))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="confirmed")
    currency: Mapped[str] = mapped_column(sa.CHAR(3))
    total_amount: Mapped[Decimal] = mapped_column(sa.Numeric(18, 4))
    confirmation_id: Mapped[UUID] = mapped_column(sa.Uuid())
    idempotency_key: Mapped[str] = mapped_column(sa.String(128))
    external_ref: Mapped[str | None] = mapped_column(sa.String(128))


class PurchaseOrderLine(MutableRecord, Base):
    __tablename__ = "purchase_order_lines"
    __table_args__ = (
        sa.CheckConstraint("currency ~ '^[A-Z]{3}$'", name="currency_format"),
        sa.UniqueConstraint("purchase_order_id", "product_id", "supplier_quote_id"),
        sa.CheckConstraint("quantity > 0", name="quantity_positive"),
        sa.CheckConstraint("received_qty >= 0", name="received_qty_nonnegative"),
        sa.CheckConstraint("unit_price >= 0", name="unit_price_nonnegative"),
        sa.CheckConstraint("amount >= 0", name="amount_nonnegative"),
    )

    purchase_order_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("purchase_orders.id", ondelete="RESTRICT")
    )
    product_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("products.id", ondelete="RESTRICT")
    )
    supplier_quote_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("supplier_quotes.id", ondelete="RESTRICT")
    )
    quantity: Mapped[int] = mapped_column(sa.Integer())
    received_qty: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("0"))
    unit_price: Mapped[Decimal] = mapped_column(sa.Numeric(18, 6))
    amount: Mapped[Decimal] = mapped_column(sa.Numeric(18, 4))
    currency: Mapped[str] = mapped_column(sa.CHAR(3))


class PurchaseReceipt(MutableRecord, Base):
    __tablename__ = "purchase_receipts"
    __table_args__ = (
        sa.CheckConstraint(
            "status IN ('draft', 'posted', 'cancelled')", name="status_values"
        ),
        sa.CheckConstraint(
            "source IN ('manual', 'imported', 'demo')", name="source_values"
        ),
        sa.ForeignKeyConstraint(
            ("purchase_order_id", "store_id"),
            ("purchase_orders.id", "purchase_orders.store_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("receipt_no"),
        sa.UniqueConstraint("idempotency_key"),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    purchase_order_id: Mapped[UUID] = mapped_column(sa.Uuid())
    receipt_no: Mapped[str] = mapped_column(sa.String(32))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="posted")
    received_at: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True))
    source: Mapped[str] = mapped_column(sa.String(32))
    idempotency_key: Mapped[str] = mapped_column(sa.String(128))
    created_by_employee_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("employee_accounts.id", ondelete="RESTRICT")
    )


class PurchaseReceiptLine(MutableRecord, Base):
    __tablename__ = "purchase_receipt_lines"
    __table_args__ = (
        sa.CheckConstraint(
            "discrepancy_type IN ('short', 'damaged', 'lost', 'over')",
            name="discrepancy_type_values",
        ),
        sa.UniqueConstraint(
            "receipt_id",
            "purchase_order_line_id",
            "batch_no",
            postgresql_nulls_not_distinct=True,
        ),
        sa.Index(
            "ix_purchase_receipt_lines_purchase_order_line_id", "purchase_order_line_id"
        ),
        sa.CheckConstraint(
            "over_receipt_qty <= quantity", name="over_receipt_within_quantity"
        ),
        sa.CheckConstraint("quantity > 0", name="quantity_positive"),
        sa.CheckConstraint(
            "over_receipt_qty >= 0", name="over_receipt_qty_nonnegative"
        ),
    )

    receipt_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("purchase_receipts.id", ondelete="RESTRICT")
    )
    purchase_order_line_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("purchase_order_lines.id", ondelete="RESTRICT")
    )
    quantity: Mapped[int] = mapped_column(sa.Integer())
    over_receipt_qty: Mapped[int] = mapped_column(
        sa.Integer(), server_default=sa.text("0")
    )
    batch_no: Mapped[str | None] = mapped_column(sa.String(64))
    inventory_ledger_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("inventory_ledger.id", ondelete="RESTRICT")
    )
    discrepancy_type: Mapped[str | None] = mapped_column(sa.String(32))


class OperationConfirmation(MutableRecord, Base):
    __tablename__ = "operation_confirmations"
    __table_args__ = (
        sa.CheckConstraint(
            "action_type IN ('purchase_plan', 'after_sales_exception', 'over_receipt', 'sensitive_logistics_correction')",
            name="action_type_values",
        ),
        sa.CheckConstraint(
            "decision IN ('confirmed', 'cancelled')", name="decision_values"
        ),
        sa.UniqueConstraint("confirmation_no"),
        sa.UniqueConstraint("idempotency_key"),
        sa.UniqueConstraint("id", "store_id"),
        sa.Index(
            "uq_operation_confirmations_confirmed_target",
            "target_type",
            "target_id",
            "target_version_id",
            unique=True,
            postgresql_where=sa.text("decision = 'confirmed'"),
            postgresql_nulls_not_distinct=True,
        ),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    action_type: Mapped[str] = mapped_column(sa.String(48))
    target_type: Mapped[str] = mapped_column(sa.String(48))
    target_id: Mapped[UUID] = mapped_column(sa.Uuid())
    target_version_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    actor_employee_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("employee_accounts.id", ondelete="RESTRICT")
    )
    decision: Mapped[str] = mapped_column(sa.String(16))
    reason: Mapped[str | None] = mapped_column(sa.Text())
    confirmation_no: Mapped[str] = mapped_column(sa.String(48))
    idempotency_key: Mapped[str] = mapped_column(sa.String(128))
    snapshot: Mapped[dict[str, Any]] = mapped_column(JSONB())


class ExecutionRecord(MutableRecord, Base):
    __tablename__ = "execution_records"
    __table_args__ = (
        sa.CheckConstraint(
            "status IN ('pending', 'running', 'succeeded', 'failed', 'unknown', 'cancelled')",
            name="status_values",
        ),
        sa.UniqueConstraint("request_id"),
        sa.UniqueConstraint("idempotency_key"),
        sa.Index(
            "ix_execution_records_store_id_status_next_check_at",
            "store_id",
            "status",
            "next_check_at",
        ),
        sa.Index(
            "ix_execution_records_target_type_target_id_action_type",
            "target_type",
            "target_id",
            "action_type",
        ),
    )

    store_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    action_type: Mapped[str] = mapped_column(sa.String(48))
    target_type: Mapped[str] = mapped_column(sa.String(48))
    target_id: Mapped[UUID] = mapped_column(sa.Uuid())
    status: Mapped[str] = mapped_column(sa.String(32), server_default="pending")
    request_id: Mapped[str] = mapped_column(sa.String(64))
    idempotency_key: Mapped[str] = mapped_column(sa.String(128))
    external_ref: Mapped[str | None] = mapped_column(sa.String(128))
    request_payload: Mapped[dict[str, Any] | None] = mapped_column(JSONB())
    response_payload: Mapped[dict[str, Any] | None] = mapped_column(JSONB())
    error_code: Mapped[str | None] = mapped_column(sa.String(64))
    started_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    next_check_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
