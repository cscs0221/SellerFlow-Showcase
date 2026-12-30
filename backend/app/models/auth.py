from datetime import datetime
from ipaddress import IPv4Address, IPv6Address
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ARRAY, INET, JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, Record


class SessionRecord(Record):
    token_digest: Mapped[bytes] = mapped_column(sa.LargeBinary(), unique=True)
    expires_at: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), index=True)
    revoked_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))


class BuyerSession(SessionRecord, Base):
    __tablename__ = "buyer_sessions"
    __table_args__ = (
        sa.CheckConstraint("octet_length(token_digest) = 32", name="token_digest_size"),
        sa.CheckConstraint("expires_at > created_at", name="expiration_order"),
    )

    buyer_account_id: Mapped[UUID] = mapped_column(
        sa.ForeignKey("buyer_accounts.id", ondelete="RESTRICT"), index=True
    )

    checkout_state: Mapped[dict] = mapped_column("cart_state", JSONB(), server_default=sa.text("'{}'::jsonb"))


class EmployeeSession(SessionRecord, Base):
    __tablename__ = "employee_sessions"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["employee_account_id", "current_store_id"],
            [
                "employee_store_authorizations.employee_account_id",
                "employee_store_authorizations.store_id",
            ],
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint("octet_length(token_digest) = 32", name="token_digest_size"),
        sa.CheckConstraint("expires_at > created_at", name="expiration_order"),
    )

    employee_account_id: Mapped[UUID] = mapped_column(
        sa.ForeignKey("employee_accounts.id", ondelete="RESTRICT"), index=True
    )
    current_store_id: Mapped[UUID | None] = mapped_column(sa.Uuid())


class AuthAttemptBucket(Base):
    __tablename__ = "auth_attempt_buckets"
    __table_args__ = (
        sa.CheckConstraint("scope IN ('login', 'registration')", name="scope_values"),
        sa.CheckConstraint("octet_length(identifier_digest) = 32", name="digest_size"),
        sa.Index("ix_auth_attempt_buckets_updated_at", "updated_at"),
    )

    scope: Mapped[str] = mapped_column(sa.String(16), primary_key=True)
    identifier_digest: Mapped[bytes] = mapped_column(sa.LargeBinary(), primary_key=True)
    source_ip: Mapped[IPv4Address | IPv6Address] = mapped_column(
        INET(), primary_key=True
    )
    attempts: Mapped[list[datetime]] = mapped_column(
        ARRAY(sa.DateTime(timezone=True)), server_default=sa.text("'{}'")
    )
    locked_until: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), server_default=sa.func.now()
    )
