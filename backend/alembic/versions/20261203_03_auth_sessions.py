"""Persist per-portal sessions and authentication attempt limits.

Revision ID: 20261203_03
Revises: 20261203_02
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20261203_03"
down_revision = "20261203_02"
branch_labels = None
depends_on = None


def session_columns(table: str, owner: str) -> tuple:
    return (
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("token_digest", sa.LargeBinary(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(f"{owner}_account_id", sa.Uuid(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{table}")),
        sa.ForeignKeyConstraint(
            [f"{owner}_account_id"],
            [f"{owner}_accounts.id"],
            name=op.f(f"fk_{table}_{owner}_account_id"),
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("token_digest", name=op.f(f"uq_{table}_token_digest")),
        sa.CheckConstraint(
            "octet_length(token_digest) = 32",
            name=op.f(f"ck_{table}_token_digest_size"),
        ),
        sa.CheckConstraint(
            "expires_at > created_at",
            name=op.f(f"ck_{table}_expiration_order"),
        ),
    )


def upgrade() -> None:
    op.create_table("buyer_sessions", *session_columns("buyer_sessions", "buyer"))
    op.create_table(
        "employee_sessions",
        *session_columns("employee_sessions", "employee"),
        sa.Column("current_store_id", sa.Uuid(), nullable=True),
        sa.ForeignKeyConstraint(
            ["employee_account_id", "current_store_id"],
            [
                "employee_store_authorizations.employee_account_id",
                "employee_store_authorizations.store_id",
            ],
            name=op.f("fk_employee_sessions_employee_account_id_current_store_id"),
            ondelete="RESTRICT",
        ),
    )
    for owner in ("buyer", "employee"):
        table = f"{owner}_sessions"
        op.create_index(
            op.f(f"ix_{table}_{owner}_account_id"), table, [f"{owner}_account_id"]
        )
        op.create_index(op.f(f"ix_{table}_expires_at"), table, ["expires_at"])

    op.create_table(
        "auth_attempt_buckets",
        sa.Column("scope", sa.String(16), nullable=False),
        sa.Column("identifier_digest", sa.LargeBinary(), nullable=False),
        sa.Column("source_ip", postgresql.INET(), nullable=False),
        sa.Column(
            "attempts",
            postgresql.ARRAY(sa.DateTime(timezone=True)),
            server_default=sa.text("'{}'"),
            nullable=False,
        ),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint(
            "scope",
            "identifier_digest",
            "source_ip",
            name=op.f("pk_auth_attempt_buckets"),
        ),
        sa.CheckConstraint(
            "scope IN ('login', 'registration')",
            name=op.f("ck_auth_attempt_buckets_scope_values"),
        ),
        sa.CheckConstraint(
            "octet_length(identifier_digest) = 32",
            name=op.f("ck_auth_attempt_buckets_digest_size"),
        ),
    )
    op.create_index(
        op.f("ix_auth_attempt_buckets_updated_at"),
        "auth_attempt_buckets",
        ["updated_at"],
    )


def downgrade() -> None:
    op.drop_table("auth_attempt_buckets")
    op.drop_table("employee_sessions")
    op.drop_table("buyer_sessions")
