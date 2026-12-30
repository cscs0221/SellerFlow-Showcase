from datetime import datetime
from ipaddress import IPv4Address, IPv4Interface, IPv6Address, IPv6Interface
from typing import Any
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import INET, JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, MutableRecord, Record


GOVERNANCE_AUDIT_ACTIONS = (
    "employee_created", "store_access_granted", "store_access_revoked",
    "employee_handover",
)


class AuditLog(Record, Base):
    __tablename__ = "audit_logs"
    __table_args__ = (
        sa.CheckConstraint(
            "actor_type IN ('buyer', 'employee', 'system', 'agent')",
            name="actor_type_values",
        ),
        sa.Index(
            "ix_audit_logs_store_id_created_at", "store_id", sa.text("created_at DESC")
        ),
        sa.Index(
            "ix_audit_logs_actor_type_actor_id_created_at",
            "actor_type",
            "actor_id",
            sa.text("created_at DESC"),
        ),
        sa.Index(
            "ix_audit_logs_target_type_target_id_created_at",
            "target_type",
            "target_id",
            sa.text("created_at DESC"),
        ),
        sa.Index(
            "uq_audit_logs_governance_request",
            "store_id", "actor_id", "request_id",
            unique=True,
            postgresql_where=sa.text(
                "action IN ('employee_created', 'store_access_granted', "
                "'store_access_revoked', 'employee_handover')"
            ),
        ),
    )

    actor_type: Mapped[str] = mapped_column(sa.String(16))
    actor_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    store_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    action: Mapped[str] = mapped_column(sa.String(64))
    target_type: Mapped[str] = mapped_column(sa.String(48))
    target_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    before_data: Mapped[dict[str, Any] | None] = mapped_column(JSONB())
    after_data: Mapped[dict[str, Any] | None] = mapped_column(JSONB())
    reason: Mapped[str | None] = mapped_column(sa.Text())
    request_id: Mapped[str | None] = mapped_column(sa.String(64))
    ip_address: Mapped[
        IPv4Address | IPv6Address | IPv4Interface | IPv6Interface | None
    ] = mapped_column(INET())
    user_agent: Mapped[str | None] = mapped_column(sa.Text())


class SecurityEvent(MutableRecord, Base):
    __tablename__ = "security_events"
    __table_args__ = (
        sa.CheckConstraint(
            "severity IN ('info', 'warning', 'high', 'critical')",
            name="severity_values",
        ),
        sa.CheckConstraint(
            "actor_type IN ('buyer', 'employee', 'system')", name="actor_type_values"
        ),
        sa.CheckConstraint(
            "status IN ('open', 'acknowledged', 'resolved')", name="status_values"
        ),
        sa.Index(
            "ix_security_events_store_id_occurred_at",
            "store_id",
            sa.text("occurred_at DESC"),
        ),
        sa.Index(
            "ix_security_events_event_type_severity_occurred_at",
            "event_type",
            "severity",
            sa.text("occurred_at DESC"),
        ),
    )

    store_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    event_type: Mapped[str] = mapped_column(sa.String(48))
    severity: Mapped[str] = mapped_column(sa.String(16))
    actor_type: Mapped[str | None] = mapped_column(sa.String(16))
    actor_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    target_type: Mapped[str | None] = mapped_column(sa.String(48))
    target_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    details: Mapped[dict[str, Any]] = mapped_column(
        JSONB(), server_default=sa.text("'{}'::jsonb")
    )
    occurred_at: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True))
    status: Mapped[str] = mapped_column(sa.String(16), server_default="open")


class SecurityInboxState(Base):
    __tablename__ = "security_inbox_states"
    __table_args__ = (
        sa.CheckConstraint(
            "source IN ('security_event', 'operation_confirmation')", name="source_values"
        ),
    )

    store_id: Mapped[UUID] = mapped_column(sa.ForeignKey("stores.id", ondelete="RESTRICT"), primary_key=True)
    employee_id: Mapped[UUID] = mapped_column(
        sa.ForeignKey("employee_accounts.id", ondelete="RESTRICT"), primary_key=True,
    )
    source: Mapped[str] = mapped_column(sa.String(32), primary_key=True)
    event_id: Mapped[UUID] = mapped_column(sa.Uuid(), primary_key=True)
    read_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))


class OutboxEvent(MutableRecord, Base):
    __tablename__ = "outbox_events"
    __table_args__ = (
        sa.CheckConstraint(
            "status IN ('pending', 'published', 'failed')", name="status_values"
        ),
        sa.Index("ix_outbox_events_status_available_at", "status", "available_at"),
        sa.Index(
            "ix_outbox_events_aggregate_type_aggregate_id",
            "aggregate_type",
            "aggregate_id",
        ),
        sa.CheckConstraint("attempts >= 0", name="attempts_nonnegative"),
    )

    aggregate_type: Mapped[str] = mapped_column(sa.String(48))
    aggregate_id: Mapped[UUID] = mapped_column(sa.Uuid())
    event_type: Mapped[str] = mapped_column(sa.String(64))
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB())
    status: Mapped[str] = mapped_column(sa.String(16), server_default="pending")
    available_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), server_default=sa.func.now()
    )
    published_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    attempts: Mapped[int] = mapped_column(sa.Integer(), server_default=sa.text("0"))
    last_error: Mapped[str | None] = mapped_column(sa.Text())
