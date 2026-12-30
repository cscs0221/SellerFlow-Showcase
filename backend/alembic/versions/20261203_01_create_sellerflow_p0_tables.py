"""Create SellerFlow P0 tables

Revision ID: 20261203_01
Revises:
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "20261203_01"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "buyer_accounts",
        sa.Column("username", sa.String(length=20), nullable=False),
        sa.Column("username_normalized", sa.String(length=20), nullable=False),
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("email_normalized", sa.String(length=254), nullable=False),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column("display_name", sa.String(length=80), nullable=True),
        sa.Column(
            "status", sa.String(length=32), server_default="active", nullable=False
        ),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('active', 'disabled')",
            name=op.f("ck_buyer_accounts_status_values"),
        ),
        sa.CheckConstraint(
            "length(username) BETWEEN 3 AND 20",
            name=op.f("ck_buyer_accounts_username_length"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_buyer_accounts")),
        sa.UniqueConstraint(
            "email_normalized", name=op.f("uq_buyer_accounts_email_normalized")
        ),
        sa.UniqueConstraint(
            "username_normalized", name=op.f("uq_buyer_accounts_username_normalized")
        ),
    )
    op.create_table(
        "employee_accounts",
        sa.Column("username", sa.String(length=20), nullable=False),
        sa.Column("username_normalized", sa.String(length=20), nullable=False),
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("email_normalized", sa.String(length=254), nullable=False),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column("display_name", sa.String(length=80), nullable=False),
        sa.Column("role", sa.String(length=32), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="active", nullable=False
        ),
        sa.Column(
            "must_change_password",
            sa.Boolean(),
            server_default=sa.text("true"),
            nullable=False,
        ),
        sa.Column("created_by_employee_id", sa.Uuid(), nullable=True),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "role IN ('operations', 'store_admin')",
            name=op.f("ck_employee_accounts_role_values"),
        ),
        sa.CheckConstraint(
            "status IN ('active', 'disabled')",
            name=op.f("ck_employee_accounts_status_values"),
        ),
        sa.ForeignKeyConstraint(
            ["created_by_employee_id"],
            ["employee_accounts.id"],
            name=op.f("fk_employee_accounts_created_by_employee_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_employee_accounts")),
        sa.UniqueConstraint(
            "email_normalized", name=op.f("uq_employee_accounts_email_normalized")
        ),
        sa.UniqueConstraint(
            "username_normalized", name=op.f("uq_employee_accounts_username_normalized")
        ),
    )
    op.create_table(
        "outbox_events",
        sa.Column("aggregate_type", sa.String(length=48), nullable=False),
        sa.Column("aggregate_id", sa.Uuid(), nullable=False),
        sa.Column("event_type", sa.String(length=64), nullable=False),
        sa.Column("payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column(
            "status", sa.String(length=16), server_default="pending", nullable=False
        ),
        sa.Column(
            "available_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "attempts", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'published', 'failed')",
            name=op.f("ck_outbox_events_status_values"),
        ),
        sa.CheckConstraint(
            "attempts >= 0", name=op.f("ck_outbox_events_attempts_nonnegative")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_outbox_events")),
    )
    op.create_index(
        "ix_outbox_events_aggregate_type_aggregate_id",
        "outbox_events",
        ["aggregate_type", "aggregate_id"],
        unique=False,
    )
    op.create_index(
        "ix_outbox_events_status_available_at",
        "outbox_events",
        ["status", "available_at"],
        unique=False,
    )
    op.create_table(
        "product_categories",
        sa.Column("parent_id", sa.Uuid(), nullable=True),
        sa.Column("code", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("path", sa.Text(), nullable=False),
        sa.Column(
            "sort_order", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column(
            "status", sa.String(length=32), server_default="active", nullable=False
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('active', 'disabled')",
            name=op.f("ck_product_categories_status_values"),
        ),
        sa.ForeignKeyConstraint(
            ["parent_id"],
            ["product_categories.id"],
            name=op.f("fk_product_categories_parent_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_product_categories")),
        sa.UniqueConstraint("code", name=op.f("uq_product_categories_code")),
    )
    op.create_table(
        "checkouts",
        sa.Column("buyer_account_id", sa.Uuid(), nullable=False),
        sa.Column(
            "status",
            sa.String(length=32),
            server_default="pending_payment",
            nullable=False,
        ),
        sa.Column(
            "shipping_address", postgresql.JSONB(astext_type=sa.Text()), nullable=False
        ),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column(
            "simulated", sa.Boolean(), server_default=sa.text("true"), nullable=False
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('pending_payment', 'paid', 'partially_cancelled', 'cancelled', 'completed')",
            name=op.f("ck_checkouts_status_values"),
        ),
        sa.ForeignKeyConstraint(
            ["buyer_account_id"],
            ["buyer_accounts.id"],
            name=op.f("fk_checkouts_buyer_account_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_checkouts")),
        sa.UniqueConstraint(
            "id", "buyer_account_id", name=op.f("uq_checkouts_id_buyer_account_id")
        ),
        sa.UniqueConstraint(
            "idempotency_key", name=op.f("uq_checkouts_idempotency_key")
        ),
    )
    op.create_index(
        "ix_checkouts_buyer_account_id_created_at",
        "checkouts",
        ["buyer_account_id", sa.literal_column("created_at DESC")],
        unique=False,
    )
    op.create_table(
        "stores",
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("slug", sa.String(length=80), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="active", nullable=False
        ),
        sa.Column("currency", sa.CHAR(length=3), nullable=False),
        sa.Column("timezone", sa.String(length=64), nullable=False),
        sa.Column("logo_url", sa.Text(), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("main_category_id", sa.Uuid(), nullable=True),
        sa.Column("simulated_rating", sa.Numeric(precision=3, scale=2), nullable=True),
        sa.Column(
            "rating_count", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column(
            "rating_source", sa.String(length=32), server_default="demo", nullable=False
        ),
        sa.Column("rating_updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "service_tags",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "currency ~ '^[A-Z]{3}$'", name=op.f("ck_stores_currency_format")
        ),
        sa.CheckConstraint(
            "jsonb_typeof(service_tags) = 'array'",
            name=op.f("ck_stores_service_tags_array"),
        ),
        sa.CheckConstraint(
            "rating_source IN ('demo', 'imported')",
            name=op.f("ck_stores_rating_source_values"),
        ),
        sa.CheckConstraint(
            "status IN ('active', 'disabled', 'suspended')",
            name=op.f("ck_stores_status_values"),
        ),
        sa.CheckConstraint(
            "rating_count >= 0", name=op.f("ck_stores_rating_count_nonnegative")
        ),
        sa.CheckConstraint(
            "simulated_rating BETWEEN 0 AND 5",
            name=op.f("ck_stores_simulated_rating_range"),
        ),
        sa.ForeignKeyConstraint(
            ["main_category_id"],
            ["product_categories.id"],
            name=op.f("fk_stores_main_category_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_stores")),
        sa.UniqueConstraint("slug", name=op.f("uq_stores_slug")),
    )
    op.create_table(
        "audit_logs",
        sa.Column("actor_type", sa.String(length=16), nullable=False),
        sa.Column("actor_id", sa.Uuid(), nullable=True),
        sa.Column("store_id", sa.Uuid(), nullable=True),
        sa.Column("action", sa.String(length=64), nullable=False),
        sa.Column("target_type", sa.String(length=48), nullable=False),
        sa.Column("target_id", sa.Uuid(), nullable=True),
        sa.Column(
            "before_data", postgresql.JSONB(astext_type=sa.Text()), nullable=True
        ),
        sa.Column("after_data", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("request_id", sa.String(length=64), nullable=True),
        sa.Column("ip_address", postgresql.INET(), nullable=True),
        sa.Column("user_agent", sa.Text(), nullable=True),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "actor_type IN ('buyer', 'employee', 'system', 'agent')",
            name=op.f("ck_audit_logs_actor_type_values"),
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_audit_logs_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_audit_logs")),
    )
    op.create_index(
        "ix_audit_logs_actor_type_actor_id_created_at",
        "audit_logs",
        ["actor_type", "actor_id", sa.literal_column("created_at DESC")],
        unique=False,
    )
    op.create_index(
        "ix_audit_logs_store_id_created_at",
        "audit_logs",
        ["store_id", sa.literal_column("created_at DESC")],
        unique=False,
    )
    op.create_index(
        "ix_audit_logs_target_type_target_id_created_at",
        "audit_logs",
        ["target_type", "target_id", sa.literal_column("created_at DESC")],
        unique=False,
    )
    op.create_table(
        "conversations",
        sa.Column("buyer_account_id", sa.Uuid(), nullable=True),
        sa.Column("employee_account_id", sa.Uuid(), nullable=True),
        sa.Column("store_id", sa.Uuid(), nullable=True),
        sa.Column("conversation_type", sa.String(length=32), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="active", nullable=False
        ),
        sa.Column("langgraph_thread_id", sa.String(length=128), nullable=True),
        sa.Column("last_message_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "conversation_type <> 'ai_shopping' OR (store_id IS NULL AND buyer_account_id IS NOT NULL)",
            name=op.f("ck_conversations_ai_shopping_scope"),
        ),
        sa.CheckConstraint(
            "conversation_type <> 'store_consultation' OR (store_id IS NOT NULL AND buyer_account_id IS NOT NULL)",
            name=op.f("ck_conversations_store_consultation_scope"),
        ),
        sa.CheckConstraint(
            "conversation_type IN ('ai_shopping', 'store_consultation', 'service_ticket')",
            name=op.f("ck_conversations_conversation_type_values"),
        ),
        sa.CheckConstraint(
            "status IN ('active', 'closed', 'archived')",
            name=op.f("ck_conversations_status_values"),
        ),
        sa.ForeignKeyConstraint(
            ["buyer_account_id"],
            ["buyer_accounts.id"],
            name=op.f("fk_conversations_buyer_account_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["employee_account_id"],
            ["employee_accounts.id"],
            name=op.f("fk_conversations_employee_account_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_conversations_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_conversations")),
        sa.UniqueConstraint(
            "id",
            "store_id",
            "buyer_account_id",
            name=op.f("uq_conversations_id_store_id_buyer_account_id"),
        ),
        sa.UniqueConstraint(
            "langgraph_thread_id", name=op.f("uq_conversations_langgraph_thread_id")
        ),
    )
    op.create_index(
        "ix_conversations_buyer_type_last_message",
        "conversations",
        [
            "buyer_account_id",
            "conversation_type",
            sa.literal_column("last_message_at DESC"),
        ],
        unique=False,
    )
    op.create_index(
        "ix_conversations_store_type_last_message",
        "conversations",
        ["store_id", "conversation_type", sa.literal_column("last_message_at DESC")],
        unique=False,
    )
    op.create_table(
        "employee_store_authorizations",
        sa.Column("employee_account_id", sa.Uuid(), nullable=False),
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="active", nullable=False
        ),
        sa.Column("granted_by_employee_id", sa.Uuid(), nullable=True),
        sa.Column(
            "granted_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('active', 'revoked')",
            name=op.f("ck_employee_store_authorizations_status_values"),
        ),
        sa.ForeignKeyConstraint(
            ["employee_account_id"],
            ["employee_accounts.id"],
            name=op.f("fk_employee_store_authorizations_employee_account_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["granted_by_employee_id"],
            ["employee_accounts.id"],
            name=op.f("fk_employee_store_authorizations_granted_by_employee_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_employee_store_authorizations_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_employee_store_authorizations")),
        sa.UniqueConstraint(
            "employee_account_id",
            "store_id",
            name=op.f("uq_employee_store_authorizations_employee_account_id_store_id"),
        ),
    )
    op.create_index(
        "ix_employee_store_authorizations_store_id_status",
        "employee_store_authorizations",
        ["store_id", "status"],
        unique=False,
    )
    op.create_table(
        "execution_records",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("action_type", sa.String(length=48), nullable=False),
        sa.Column("target_type", sa.String(length=48), nullable=False),
        sa.Column("target_id", sa.Uuid(), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="pending", nullable=False
        ),
        sa.Column("request_id", sa.String(length=64), nullable=False),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("external_ref", sa.String(length=128), nullable=True),
        sa.Column(
            "request_payload", postgresql.JSONB(astext_type=sa.Text()), nullable=True
        ),
        sa.Column(
            "response_payload", postgresql.JSONB(astext_type=sa.Text()), nullable=True
        ),
        sa.Column("error_code", sa.String(length=64), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("next_check_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'running', 'succeeded', 'failed', 'unknown', 'cancelled')",
            name=op.f("ck_execution_records_status_values"),
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_execution_records_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_execution_records")),
        sa.UniqueConstraint(
            "idempotency_key", name=op.f("uq_execution_records_idempotency_key")
        ),
        sa.UniqueConstraint("request_id", name=op.f("uq_execution_records_request_id")),
    )
    op.create_index(
        "ix_execution_records_store_id_status_next_check_at",
        "execution_records",
        ["store_id", "status", "next_check_at"],
        unique=False,
    )
    op.create_index(
        "ix_execution_records_target_type_target_id_action_type",
        "execution_records",
        ["target_type", "target_id", "action_type"],
        unique=False,
    )
    op.create_table(
        "knowledge_documents",
        sa.Column("store_id", sa.Uuid(), nullable=True),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("doc_type", sa.String(length=32), nullable=False),
        sa.Column("source_type", sa.String(length=32), nullable=False),
        sa.Column("source_uri", sa.Text(), nullable=True),
        sa.Column("version", sa.String(length=32), nullable=False),
        sa.Column("visibility", sa.String(length=16), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="draft", nullable=False
        ),
        sa.Column("effective_from", sa.DateTime(timezone=True), nullable=True),
        sa.Column("effective_to", sa.DateTime(timezone=True), nullable=True),
        sa.Column("checksum", sa.String(length=64), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "doc_type IN ('product_manual', 'policy', 'faq', 'sop')",
            name=op.f("ck_knowledge_documents_doc_type_values"),
        ),
        sa.CheckConstraint(
            "source_type IN ('upload', 'import', 'demo')",
            name=op.f("ck_knowledge_documents_source_type_values"),
        ),
        sa.CheckConstraint(
            "status IN ('draft', 'active', 'expired', 'disabled')",
            name=op.f("ck_knowledge_documents_status_values"),
        ),
        sa.CheckConstraint(
            "visibility IN ('public', 'internal')",
            name=op.f("ck_knowledge_documents_visibility_values"),
        ),
        sa.CheckConstraint(
            "effective_to > effective_from",
            name=op.f("ck_knowledge_documents_effective_period"),
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_knowledge_documents_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_knowledge_documents")),
    )
    op.create_index(
        "ix_knowledge_documents_store_id_doc_type_status",
        "knowledge_documents",
        ["store_id", "doc_type", "status"],
        unique=False,
    )
    op.create_index(
        "ix_knowledge_documents_visibility_status",
        "knowledge_documents",
        ["visibility", "status"],
        unique=False,
    )
    op.create_index(
        "uq_knowledge_documents_source_version",
        "knowledge_documents",
        ["store_id", "source_type", "source_uri", "version"],
        unique=True,
        postgresql_where=sa.text("source_uri IS NOT NULL"),
        postgresql_nulls_not_distinct=True,
    )
    op.create_table(
        "operation_confirmations",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("action_type", sa.String(length=48), nullable=False),
        sa.Column("target_type", sa.String(length=48), nullable=False),
        sa.Column("target_id", sa.Uuid(), nullable=False),
        sa.Column("target_version_id", sa.Uuid(), nullable=True),
        sa.Column("actor_employee_id", sa.Uuid(), nullable=False),
        sa.Column("decision", sa.String(length=16), nullable=False),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("confirmation_no", sa.String(length=48), nullable=False),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("snapshot", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "action_type IN ('purchase_plan', 'after_sales_exception', 'over_receipt', 'sensitive_logistics_correction')",
            name=op.f("ck_operation_confirmations_action_type_values"),
        ),
        sa.CheckConstraint(
            "decision IN ('confirmed', 'cancelled')",
            name=op.f("ck_operation_confirmations_decision_values"),
        ),
        sa.ForeignKeyConstraint(
            ["actor_employee_id"],
            ["employee_accounts.id"],
            name=op.f("fk_operation_confirmations_actor_employee_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_operation_confirmations_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_operation_confirmations")),
        sa.UniqueConstraint(
            "confirmation_no", name=op.f("uq_operation_confirmations_confirmation_no")
        ),
        sa.UniqueConstraint(
            "id", "store_id", name=op.f("uq_operation_confirmations_id_store_id")
        ),
        sa.UniqueConstraint(
            "idempotency_key", name=op.f("uq_operation_confirmations_idempotency_key")
        ),
    )
    op.create_index(
        "uq_operation_confirmations_confirmed_target",
        "operation_confirmations",
        ["target_type", "target_id", "target_version_id"],
        unique=True,
        postgresql_where=sa.text("decision = 'confirmed'"),
        postgresql_nulls_not_distinct=True,
    )
    op.create_table(
        "payments",
        sa.Column("checkout_id", sa.Uuid(), nullable=False),
        sa.Column("currency", sa.CHAR(length=3), nullable=False),
        sa.Column("amount", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="pending", nullable=False
        ),
        sa.Column(
            "provider", sa.String(length=32), server_default="demo", nullable=False
        ),
        sa.Column("external_ref", sa.String(length=128), nullable=True),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "currency ~ '^[A-Z]{3}$'", name=op.f("ck_payments_currency_format")
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'succeeded', 'failed', 'partially_refunded')",
            name=op.f("ck_payments_status_values"),
        ),
        sa.CheckConstraint("amount >= 0", name=op.f("ck_payments_amount_nonnegative")),
        sa.ForeignKeyConstraint(
            ["checkout_id"],
            ["checkouts.id"],
            name=op.f("fk_payments_checkout_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_payments")),
        sa.UniqueConstraint(
            "checkout_id", "currency", name=op.f("uq_payments_checkout_id_currency")
        ),
        sa.UniqueConstraint(
            "idempotency_key", name=op.f("uq_payments_idempotency_key")
        ),
    )
    op.create_table(
        "products",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("category_id", sa.Uuid(), nullable=False),
        sa.Column("internal_sku", sa.String(length=64), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="draft", nullable=False
        ),
        sa.Column("currency", sa.CHAR(length=3), nullable=False),
        sa.Column("price_amount", sa.Numeric(precision=18, scale=6), nullable=False),
        sa.Column("simulated_rating", sa.Numeric(precision=3, scale=2), nullable=True),
        sa.Column(
            "rating_count", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column(
            "rating_source", sa.String(length=32), server_default="demo", nullable=False
        ),
        sa.Column("rating_updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "attributes",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "currency ~ '^[A-Z]{3}$'", name=op.f("ck_products_currency_format")
        ),
        sa.CheckConstraint(
            "rating_source IN ('demo', 'imported')",
            name=op.f("ck_products_rating_source_values"),
        ),
        sa.CheckConstraint(
            "status IN ('draft', 'active', 'inactive', 'archived')",
            name=op.f("ck_products_status_values"),
        ),
        sa.CheckConstraint(
            "price_amount >= 0", name=op.f("ck_products_price_amount_nonnegative")
        ),
        sa.CheckConstraint(
            "rating_count >= 0", name=op.f("ck_products_rating_count_nonnegative")
        ),
        sa.CheckConstraint(
            "simulated_rating BETWEEN 0 AND 5",
            name=op.f("ck_products_simulated_rating_range"),
        ),
        sa.ForeignKeyConstraint(
            ["category_id"],
            ["product_categories.id"],
            name=op.f("fk_products_category_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_products_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_products")),
        sa.UniqueConstraint("id", "store_id", name=op.f("uq_products_id_store_id")),
        sa.UniqueConstraint(
            "store_id", "internal_sku", name=op.f("uq_products_store_id_internal_sku")
        ),
    )
    op.create_index(
        "ix_products_store_id_status_category_id",
        "products",
        ["store_id", "status", "category_id"],
        unique=False,
    )
    op.create_table(
        "sales_orders",
        sa.Column("checkout_id", sa.Uuid(), nullable=False),
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("buyer_account_id", sa.Uuid(), nullable=False),
        sa.Column("order_no", sa.String(length=32), nullable=False),
        sa.Column(
            "status",
            sa.String(length=32),
            server_default="pending_payment",
            nullable=False,
        ),
        sa.Column("currency", sa.CHAR(length=3), nullable=False),
        sa.Column("subtotal", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column(
            "discount_total",
            sa.Numeric(precision=18, scale=4),
            server_default="0",
            nullable=False,
        ),
        sa.Column("total_amount", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column(
            "shipping_address", postgresql.JSONB(astext_type=sa.Text()), nullable=False
        ),
        sa.Column(
            "simulated", sa.Boolean(), server_default=sa.text("true"), nullable=False
        ),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "currency ~ '^[A-Z]{3}$'", name=op.f("ck_sales_orders_currency_format")
        ),
        sa.CheckConstraint(
            "status IN ('pending_payment', 'paid', 'processing', 'shipped', 'completed', 'cancelled', 'after_sales')",
            name=op.f("ck_sales_orders_status_values"),
        ),
        sa.CheckConstraint(
            "discount_total >= 0",
            name=op.f("ck_sales_orders_discount_total_nonnegative"),
        ),
        sa.CheckConstraint(
            "subtotal >= 0", name=op.f("ck_sales_orders_subtotal_nonnegative")
        ),
        sa.CheckConstraint(
            "total_amount >= 0", name=op.f("ck_sales_orders_total_amount_nonnegative")
        ),
        sa.ForeignKeyConstraint(
            ["buyer_account_id"],
            ["buyer_accounts.id"],
            name=op.f("fk_sales_orders_buyer_account_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["checkout_id", "buyer_account_id"],
            ["checkouts.id", "checkouts.buyer_account_id"],
            name=op.f("fk_sales_orders_checkout_id_buyer_account_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_sales_orders_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_sales_orders")),
        sa.UniqueConstraint(
            "checkout_id", "store_id", name=op.f("uq_sales_orders_checkout_id_store_id")
        ),
        sa.UniqueConstraint(
            "id",
            "store_id",
            "buyer_account_id",
            name=op.f("uq_sales_orders_id_store_id_buyer_account_id"),
        ),
        sa.UniqueConstraint(
            "idempotency_key", name=op.f("uq_sales_orders_idempotency_key")
        ),
        sa.UniqueConstraint("order_no", name=op.f("uq_sales_orders_order_no")),
    )
    op.create_index(
        "ix_sales_orders_buyer_account_id_created_at",
        "sales_orders",
        ["buyer_account_id", sa.literal_column("created_at DESC")],
        unique=False,
    )
    op.create_table(
        "security_events",
        sa.Column("store_id", sa.Uuid(), nullable=True),
        sa.Column("event_type", sa.String(length=48), nullable=False),
        sa.Column("severity", sa.String(length=16), nullable=False),
        sa.Column("actor_type", sa.String(length=16), nullable=True),
        sa.Column("actor_id", sa.Uuid(), nullable=True),
        sa.Column("target_type", sa.String(length=48), nullable=True),
        sa.Column("target_id", sa.Uuid(), nullable=True),
        sa.Column(
            "details",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "status", sa.String(length=16), server_default="open", nullable=False
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "actor_type IN ('buyer', 'employee', 'system')",
            name=op.f("ck_security_events_actor_type_values"),
        ),
        sa.CheckConstraint(
            "severity IN ('info', 'warning', 'high', 'critical')",
            name=op.f("ck_security_events_severity_values"),
        ),
        sa.CheckConstraint(
            "status IN ('open', 'acknowledged', 'resolved')",
            name=op.f("ck_security_events_status_values"),
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_security_events_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_security_events")),
    )
    op.create_index(
        "ix_security_events_event_type_severity_occurred_at",
        "security_events",
        ["event_type", "severity", sa.literal_column("occurred_at DESC")],
        unique=False,
    )
    op.create_index(
        "ix_security_events_store_id_occurred_at",
        "security_events",
        ["store_id", sa.literal_column("occurred_at DESC")],
        unique=False,
    )
    op.create_table(
        "store_policies",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("policy_type", sa.String(length=32), nullable=False),
        sa.Column("version_no", sa.Integer(), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="draft", nullable=False
        ),
        sa.Column("config", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("effective_from", sa.DateTime(timezone=True), nullable=True),
        sa.Column("effective_to", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_by_employee_id", sa.Uuid(), nullable=False),
        sa.Column("change_reason", sa.Text(), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "policy_type IN ('discount', 'after_sales', 'sla')",
            name=op.f("ck_store_policies_policy_type_values"),
        ),
        sa.CheckConstraint(
            "status IN ('draft', 'active', 'expired', 'disabled')",
            name=op.f("ck_store_policies_status_values"),
        ),
        sa.CheckConstraint(
            "effective_to > effective_from",
            name=op.f("ck_store_policies_effective_period"),
        ),
        sa.CheckConstraint(
            "version_no > 0", name=op.f("ck_store_policies_version_no_positive")
        ),
        sa.ForeignKeyConstraint(
            ["created_by_employee_id"],
            ["employee_accounts.id"],
            name=op.f("fk_store_policies_created_by_employee_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_store_policies_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_store_policies")),
        sa.UniqueConstraint(
            "store_id",
            "policy_type",
            "version_no",
            name=op.f("uq_store_policies_store_id_policy_type_version_no"),
        ),
    )
    op.create_index(
        "uq_store_policies_active_type",
        "store_policies",
        ["store_id", "policy_type"],
        unique=True,
        postgresql_where=sa.text("status = 'active'"),
    )
    op.create_table(
        "suppliers",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("contact_name", sa.String(length=80), nullable=True),
        sa.Column("contact_email", sa.String(length=254), nullable=True),
        sa.Column(
            "status", sa.String(length=32), server_default="active", nullable=False
        ),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('active', 'inactive')", name=op.f("ck_suppliers_status_values")
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_suppliers_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_suppliers")),
        sa.UniqueConstraint("id", "store_id", name=op.f("uq_suppliers_id_store_id")),
        sa.UniqueConstraint(
            "store_id", "name", name=op.f("uq_suppliers_store_id_name")
        ),
    )
    op.create_table(
        "channel_listings",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("marketplace", sa.String(length=32), nullable=False),
        sa.Column("seller_sku", sa.String(length=64), nullable=False),
        sa.Column("asin", sa.String(length=32), nullable=True),
        sa.Column("fnsku", sa.String(length=32), nullable=True),
        sa.Column(
            "status", sa.String(length=32), server_default="active", nullable=False
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('active', 'inactive')",
            name=op.f("ck_channel_listings_status_values"),
        ),
        sa.ForeignKeyConstraint(
            ["product_id", "store_id"],
            ["products.id", "products.store_id"],
            name=op.f("fk_channel_listings_product_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_channel_listings_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_channel_listings")),
        sa.UniqueConstraint(
            "id", "product_id", name=op.f("uq_channel_listings_id_product_id")
        ),
        sa.UniqueConstraint(
            "store_id",
            "marketplace",
            "seller_sku",
            name=op.f("uq_channel_listings_store_id_marketplace_seller_sku"),
        ),
    )
    op.create_index(
        "ix_channel_listings_store_id_asin",
        "channel_listings",
        ["store_id", "asin"],
        unique=False,
    )
    op.create_index(
        "ix_channel_listings_store_id_fnsku",
        "channel_listings",
        ["store_id", "fnsku"],
        unique=False,
    )
    op.create_table(
        "conversation_messages",
        sa.Column("conversation_id", sa.Uuid(), nullable=False),
        sa.Column("sender_type", sa.String(length=16), nullable=False),
        sa.Column("sender_id", sa.Uuid(), nullable=True),
        sa.Column("message_type", sa.String(length=16), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column(
            "visibility", sa.String(length=16), server_default="buyer", nullable=False
        ),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column(
            "metadata",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "message_type IN ('text', 'card', 'event')",
            name=op.f("ck_conversation_messages_message_type_values"),
        ),
        sa.CheckConstraint(
            "sender_type IN ('buyer', 'employee', 'ai', 'system')",
            name=op.f("ck_conversation_messages_sender_type_values"),
        ),
        sa.CheckConstraint(
            "source IN ('ai_draft', 'human', 'human_edited', 'system')",
            name=op.f("ck_conversation_messages_source_values"),
        ),
        sa.CheckConstraint(
            "visibility IN ('buyer', 'internal')",
            name=op.f("ck_conversation_messages_visibility_values"),
        ),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["conversations.id"],
            name=op.f("fk_conversation_messages_conversation_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_conversation_messages")),
    )
    op.create_index(
        "ix_conversation_messages_conversation_id_created_at",
        "conversation_messages",
        ["conversation_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_conversation_messages_visibility_created_at",
        "conversation_messages",
        ["visibility", "created_at"],
        unique=False,
    )
    op.create_table(
        "daily_sales",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("marketplace", sa.String(length=32), nullable=False),
        sa.Column("stat_date", sa.Date(), nullable=False),
        sa.Column("units_sold", sa.Integer(), nullable=False),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("data_as_of", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "imported_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "source IN ('demo', 'imported', 'platform')",
            name=op.f("ck_daily_sales_source_values"),
        ),
        sa.CheckConstraint(
            "units_sold >= 0", name=op.f("ck_daily_sales_units_sold_nonnegative")
        ),
        sa.CheckConstraint("version > 0", name=op.f("ck_daily_sales_version_positive")),
        sa.ForeignKeyConstraint(
            ["product_id", "store_id"],
            ["products.id", "products.store_id"],
            name=op.f("fk_daily_sales_product_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_daily_sales_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_daily_sales")),
        sa.UniqueConstraint(
            "store_id",
            "product_id",
            "marketplace",
            "stat_date",
            "source",
            "version",
            name=op.f(
                "uq_daily_sales_store_id_product_id_marketplace_stat_date_source_version"
            ),
        ),
    )
    op.create_table(
        "fba_inventory_snapshots",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("marketplace", sa.String(length=32), nullable=False),
        sa.Column("asin", sa.String(length=32), nullable=True),
        sa.Column("fnsku", sa.String(length=32), nullable=True),
        sa.Column(
            "fulfillable_qty", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column(
            "inbound_qty", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column(
            "reserved_qty", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column("data_as_of", sa.DateTime(timezone=True), nullable=False),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column(
            "imported_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "source IN ('demo', 'imported', 'platform')",
            name=op.f("ck_fba_inventory_snapshots_source_values"),
        ),
        sa.CheckConstraint(
            "fulfillable_qty >= 0",
            name=op.f("ck_fba_inventory_snapshots_fulfillable_qty_nonnegative"),
        ),
        sa.CheckConstraint(
            "inbound_qty >= 0",
            name=op.f("ck_fba_inventory_snapshots_inbound_qty_nonnegative"),
        ),
        sa.CheckConstraint(
            "reserved_qty >= 0",
            name=op.f("ck_fba_inventory_snapshots_reserved_qty_nonnegative"),
        ),
        sa.CheckConstraint(
            "version > 0", name=op.f("ck_fba_inventory_snapshots_version_positive")
        ),
        sa.ForeignKeyConstraint(
            ["product_id", "store_id"],
            ["products.id", "products.store_id"],
            name=op.f("fk_fba_inventory_snapshots_product_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_fba_inventory_snapshots_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_fba_inventory_snapshots")),
        sa.UniqueConstraint(
            "store_id",
            "product_id",
            "marketplace",
            "data_as_of",
            "source",
            name=op.f(
                "uq_fba_inventory_snapshots_store_id_product_id_marketplace_data_as_of_source"
            ),
        ),
    )
    op.create_table(
        "inventory_balances",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column(
            "on_hand_qty", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column(
            "reserved_qty", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column(
            "available_qty", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column("data_as_of", sa.DateTime(timezone=True), nullable=False),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "source IN ('demo', 'imported', 'ledger')",
            name=op.f("ck_inventory_balances_source_values"),
        ),
        sa.CheckConstraint(
            "available_qty = on_hand_qty - reserved_qty",
            name=op.f("ck_inventory_balances_available_matches_balance"),
        ),
        sa.CheckConstraint(
            "available_qty >= 0",
            name=op.f("ck_inventory_balances_available_qty_nonnegative"),
        ),
        sa.CheckConstraint(
            "on_hand_qty >= 0",
            name=op.f("ck_inventory_balances_on_hand_qty_nonnegative"),
        ),
        sa.CheckConstraint(
            "reserved_qty >= 0",
            name=op.f("ck_inventory_balances_reserved_qty_nonnegative"),
        ),
        sa.CheckConstraint(
            "version > 0", name=op.f("ck_inventory_balances_version_positive")
        ),
        sa.ForeignKeyConstraint(
            ["product_id", "store_id"],
            ["products.id", "products.store_id"],
            name=op.f("fk_inventory_balances_product_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_inventory_balances_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_inventory_balances")),
        sa.UniqueConstraint(
            "store_id",
            "product_id",
            name=op.f("uq_inventory_balances_store_id_product_id"),
        ),
    )
    op.create_table(
        "inventory_ledger",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("movement_type", sa.String(length=32), nullable=False),
        sa.Column("quantity_delta", sa.Integer(), nullable=False),
        sa.Column("reference_type", sa.String(length=32), nullable=False),
        sa.Column("reference_id", sa.Uuid(), nullable=True),
        sa.Column("batch_no", sa.String(length=64), nullable=True),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "movement_type IN ('receipt', 'shipment', 'adjustment', 'return_sellable', 'return_unsellable')",
            name=op.f("ck_inventory_ledger_movement_type_values"),
        ),
        sa.CheckConstraint(
            "source IN ('manual', 'system', 'demo')",
            name=op.f("ck_inventory_ledger_source_values"),
        ),
        sa.ForeignKeyConstraint(
            ["product_id", "store_id"],
            ["products.id", "products.store_id"],
            name=op.f("fk_inventory_ledger_product_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_inventory_ledger_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_inventory_ledger")),
        sa.UniqueConstraint(
            "idempotency_key", name=op.f("uq_inventory_ledger_idempotency_key")
        ),
    )
    op.create_index(
        "ix_inventory_ledger_reference_type_reference_id",
        "inventory_ledger",
        ["reference_type", "reference_id"],
        unique=False,
    )
    op.create_index(
        "ix_inventory_ledger_store_id_product_id_occurred_at",
        "inventory_ledger",
        ["store_id", "product_id", "occurred_at"],
        unique=False,
    )
    op.create_table(
        "knowledge_chunks",
        sa.Column("document_id", sa.Uuid(), nullable=False),
        sa.Column("store_id", sa.Uuid(), nullable=True),
        sa.Column("chunk_index", sa.Integer(), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("token_count", sa.Integer(), nullable=True),
        sa.Column("embedding_model", sa.String(length=64), nullable=True),
        sa.Column("embedding_version", sa.String(length=32), nullable=True),
        sa.Column(
            "metadata",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("visibility", sa.String(length=16), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "visibility IN ('public', 'internal')",
            name=op.f("ck_knowledge_chunks_visibility_values"),
        ),
        sa.CheckConstraint(
            "chunk_index >= 0", name=op.f("ck_knowledge_chunks_chunk_index_nonnegative")
        ),
        sa.CheckConstraint(
            "token_count >= 0", name=op.f("ck_knowledge_chunks_token_count_nonnegative")
        ),
        sa.ForeignKeyConstraint(
            ["document_id"],
            ["knowledge_documents.id"],
            name=op.f("fk_knowledge_chunks_document_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_knowledge_chunks_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_knowledge_chunks")),
        sa.UniqueConstraint(
            "document_id",
            "chunk_index",
            "embedding_version",
            name=op.f("uq_knowledge_chunks_document_id_chunk_index_embedding_version"),
            postgresql_nulls_not_distinct=True,
        ),
    )
    op.create_table(
        "product_content_versions",
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("version_no", sa.Integer(), nullable=False),
        sa.Column("content", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="draft", nullable=False
        ),
        sa.Column("effective_from", sa.DateTime(timezone=True), nullable=True),
        sa.Column("effective_to", sa.DateTime(timezone=True), nullable=True),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("created_by_employee_id", sa.Uuid(), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "source IN ('manual', 'imported')",
            name=op.f("ck_product_content_versions_source_values"),
        ),
        sa.CheckConstraint(
            "status IN ('draft', 'active', 'expired', 'disabled')",
            name=op.f("ck_product_content_versions_status_values"),
        ),
        sa.CheckConstraint(
            "effective_to > effective_from",
            name=op.f("ck_product_content_versions_effective_period"),
        ),
        sa.CheckConstraint(
            "version_no > 0",
            name=op.f("ck_product_content_versions_version_no_positive"),
        ),
        sa.ForeignKeyConstraint(
            ["created_by_employee_id"],
            ["employee_accounts.id"],
            name=op.f("fk_product_content_versions_created_by_employee_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["products.id"],
            name=op.f("fk_product_content_versions_product_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_product_content_versions")),
        sa.UniqueConstraint(
            "product_id",
            "version_no",
            name=op.f("uq_product_content_versions_product_id_version_no"),
        ),
    )
    op.create_table(
        "replenishment_calculations",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("calculation_batch", sa.String(length=64), nullable=False),
        sa.Column("calculation_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("data_as_of", sa.DateTime(timezone=True), nullable=False),
        sa.Column("formula_version", sa.String(length=32), nullable=False),
        sa.Column("risk_level", sa.String(length=16), nullable=False),
        sa.Column("risk_date", sa.Date(), nullable=True),
        sa.Column("latest_order_date", sa.Date(), nullable=True),
        sa.Column("suggested_qty", sa.Integer(), nullable=True),
        sa.Column(
            "inputs_snapshot", postgresql.JSONB(astext_type=sa.Text()), nullable=False
        ),
        sa.Column(
            "result_snapshot", postgresql.JSONB(astext_type=sa.Text()), nullable=False
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "risk_level IN ('urgent', 'high', 'medium', 'observe', 'none')",
            name=op.f("ck_replenishment_calculations_risk_level_values"),
        ),
        sa.CheckConstraint(
            "suggested_qty >= 0",
            name=op.f("ck_replenishment_calculations_suggested_qty_nonnegative"),
        ),
        sa.ForeignKeyConstraint(
            ["product_id", "store_id"],
            ["products.id", "products.store_id"],
            name=op.f("fk_replenishment_calculations_product_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_replenishment_calculations_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_replenishment_calculations")),
        sa.UniqueConstraint(
            "id",
            "store_id",
            "product_id",
            name=op.f("uq_replenishment_calculations_id_store_id_product_id"),
        ),
    )
    op.create_index(
        "ix_replenishment_calculations_calculation_batch",
        "replenishment_calculations",
        ["calculation_batch"],
        unique=False,
    )
    op.create_index(
        "ix_replenishment_calculations_store_product_time",
        "replenishment_calculations",
        ["store_id", "product_id", sa.literal_column("calculation_at DESC")],
        unique=False,
    )
    op.create_table(
        "replenishment_rules",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("lead_time_days", sa.Integer(), nullable=False),
        sa.Column(
            "planning_days", sa.Integer(), server_default=sa.text("14"), nullable=False
        ),
        sa.Column(
            "safety_days", sa.Integer(), server_default=sa.text("14"), nullable=False
        ),
        sa.Column("safety_stock_qty", sa.Integer(), nullable=True),
        sa.Column(
            "warning_window_days",
            sa.Integer(),
            server_default=sa.text("7"),
            nullable=False,
        ),
        sa.Column(
            "scan_interval_hours",
            sa.Integer(),
            server_default=sa.text("4"),
            nullable=False,
        ),
        sa.Column(
            "config",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="active", nullable=False
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('active', 'disabled')",
            name=op.f("ck_replenishment_rules_status_values"),
        ),
        sa.CheckConstraint(
            "lead_time_days >= 0",
            name=op.f("ck_replenishment_rules_lead_time_days_nonnegative"),
        ),
        sa.CheckConstraint(
            "planning_days >= 0",
            name=op.f("ck_replenishment_rules_planning_days_nonnegative"),
        ),
        sa.CheckConstraint(
            "safety_days >= 0",
            name=op.f("ck_replenishment_rules_safety_days_nonnegative"),
        ),
        sa.CheckConstraint(
            "safety_stock_qty >= 0",
            name=op.f("ck_replenishment_rules_safety_stock_qty_nonnegative"),
        ),
        sa.CheckConstraint(
            "scan_interval_hours >= 0",
            name=op.f("ck_replenishment_rules_scan_interval_hours_nonnegative"),
        ),
        sa.CheckConstraint(
            "version > 0", name=op.f("ck_replenishment_rules_version_positive")
        ),
        sa.CheckConstraint(
            "warning_window_days >= 0",
            name=op.f("ck_replenishment_rules_warning_window_days_nonnegative"),
        ),
        sa.ForeignKeyConstraint(
            ["product_id", "store_id"],
            ["products.id", "products.store_id"],
            name=op.f("fk_replenishment_rules_product_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_replenishment_rules_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_replenishment_rules")),
        sa.UniqueConstraint(
            "store_id",
            "product_id",
            "version",
            name=op.f("uq_replenishment_rules_store_id_product_id_version"),
        ),
    )
    op.create_index(
        "uq_replenishment_rules_active_product",
        "replenishment_rules",
        ["store_id", "product_id"],
        unique=True,
        postgresql_where=sa.text("status = 'active'"),
    )
    op.create_table(
        "service_tickets",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("buyer_account_id", sa.Uuid(), nullable=False),
        sa.Column("sales_order_id", sa.Uuid(), nullable=True),
        sa.Column("conversation_id", sa.Uuid(), nullable=True),
        sa.Column("ticket_type", sa.String(length=32), nullable=False),
        sa.Column(
            "status",
            sa.String(length=32),
            server_default="waiting_assignment",
            nullable=False,
        ),
        sa.Column(
            "priority", sa.String(length=16), server_default="normal", nullable=False
        ),
        sa.Column("assignee_employee_id", sa.Uuid(), nullable=True),
        sa.Column("first_response_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_reply_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sla_due_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "priority IN ('low', 'normal', 'high', 'urgent')",
            name=op.f("ck_service_tickets_priority_values"),
        ),
        sa.CheckConstraint(
            "status IN ('waiting_assignment', 'processing', 'waiting_buyer', 'waiting_confirmation', 'resolved', 'closed', 'transferred')",
            name=op.f("ck_service_tickets_status_values"),
        ),
        sa.CheckConstraint(
            "ticket_type IN ('pre_sales', 'order', 'after_sales', 'complaint')",
            name=op.f("ck_service_tickets_ticket_type_values"),
        ),
        sa.ForeignKeyConstraint(
            ["assignee_employee_id"],
            ["employee_accounts.id"],
            name=op.f("fk_service_tickets_assignee_employee_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["buyer_account_id"],
            ["buyer_accounts.id"],
            name=op.f("fk_service_tickets_buyer_account_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["conversation_id", "store_id", "buyer_account_id"],
            [
                "conversations.id",
                "conversations.store_id",
                "conversations.buyer_account_id",
            ],
            name=op.f("fk_service_tickets_conversation_id_store_id_buyer_account_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["sales_order_id", "store_id", "buyer_account_id"],
            [
                "sales_orders.id",
                "sales_orders.store_id",
                "sales_orders.buyer_account_id",
            ],
            name=op.f("fk_service_tickets_sales_order_id_store_id_buyer_account_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_service_tickets_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_service_tickets")),
    )
    op.create_index(
        "ix_service_tickets_assignee_employee_id_status",
        "service_tickets",
        ["assignee_employee_id", "status"],
        unique=False,
    )
    op.create_index(
        "ix_service_tickets_buyer_account_id_created_at",
        "service_tickets",
        ["buyer_account_id", sa.literal_column("created_at DESC")],
        unique=False,
    )
    op.create_index(
        "ix_service_tickets_store_id_status_priority",
        "service_tickets",
        ["store_id", "status", "priority"],
        unique=False,
    )
    op.create_table(
        "supplier_products",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("supplier_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("supplier_sku", sa.String(length=64), nullable=True),
        sa.Column(
            "is_primary", sa.Boolean(), server_default=sa.text("false"), nullable=False
        ),
        sa.Column(
            "status", sa.String(length=32), server_default="active", nullable=False
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('active', 'inactive')",
            name=op.f("ck_supplier_products_status_values"),
        ),
        sa.ForeignKeyConstraint(
            ["product_id", "store_id"],
            ["products.id", "products.store_id"],
            name=op.f("fk_supplier_products_product_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_supplier_products_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id", "store_id"],
            ["suppliers.id", "suppliers.store_id"],
            name=op.f("fk_supplier_products_supplier_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_supplier_products")),
        sa.UniqueConstraint(
            "id", "store_id", name=op.f("uq_supplier_products_id_store_id")
        ),
        sa.UniqueConstraint(
            "supplier_id",
            "product_id",
            "supplier_sku",
            name=op.f("uq_supplier_products_supplier_id_product_id_supplier_sku"),
            postgresql_nulls_not_distinct=True,
        ),
    )
    op.create_index(
        "uq_supplier_products_active_primary",
        "supplier_products",
        ["product_id"],
        unique=True,
        postgresql_where=sa.text("is_primary AND status = 'active'"),
    )
    op.create_table(
        "after_sales_events",
        sa.Column("ticket_id", sa.Uuid(), nullable=False),
        sa.Column("event_type", sa.String(length=48), nullable=False),
        sa.Column(
            "visibility", sa.String(length=16), server_default="buyer", nullable=False
        ),
        sa.Column("actor_type", sa.String(length=32), nullable=False),
        sa.Column("actor_id", sa.Uuid(), nullable=True),
        sa.Column(
            "payload",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "actor_type IN ('buyer', 'employee', 'system', 'agent')",
            name=op.f("ck_after_sales_events_actor_type_values"),
        ),
        sa.CheckConstraint(
            "visibility IN ('buyer', 'internal')",
            name=op.f("ck_after_sales_events_visibility_values"),
        ),
        sa.ForeignKeyConstraint(
            ["ticket_id"],
            ["service_tickets.id"],
            name=op.f("fk_after_sales_events_ticket_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_after_sales_events")),
    )
    op.create_index(
        "ix_after_sales_events_ticket_id_created_at",
        "after_sales_events",
        ["ticket_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_after_sales_events_visibility_created_at",
        "after_sales_events",
        ["visibility", "created_at"],
        unique=False,
    )
    op.create_table(
        "message_citations",
        sa.Column("message_id", sa.Uuid(), nullable=False),
        sa.Column("chunk_id", sa.Uuid(), nullable=False),
        sa.Column("rank", sa.Integer(), nullable=True),
        sa.Column("score", sa.Numeric(precision=8, scale=6), nullable=True),
        sa.Column("quote", sa.Text(), nullable=True),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["chunk_id"],
            ["knowledge_chunks.id"],
            name=op.f("fk_message_citations_chunk_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["message_id"],
            ["conversation_messages.id"],
            name=op.f("fk_message_citations_message_id"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_message_citations")),
        sa.UniqueConstraint(
            "message_id",
            "chunk_id",
            name=op.f("uq_message_citations_message_id_chunk_id"),
        ),
    )
    op.create_index(
        "ix_message_citations_chunk_id", "message_citations", ["chunk_id"], unique=False
    )
    op.create_table(
        "replenishment_alerts",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("risk_type", sa.String(length=32), nullable=False),
        sa.Column("risk_level", sa.String(length=16), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="open", nullable=False
        ),
        sa.Column("dedup_key", sa.String(length=160), nullable=False),
        sa.Column("previous_alert_id", sa.Uuid(), nullable=True),
        sa.Column("latest_calculation_id", sa.Uuid(), nullable=True),
        sa.Column("first_seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_evaluated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "risk_level IN ('urgent', 'high', 'medium', 'observe', 'none')",
            name=op.f("ck_replenishment_alerts_risk_level_values"),
        ),
        sa.CheckConstraint(
            "risk_type IN ('quantity_gap', 'timing_risk', 'data_quality')",
            name=op.f("ck_replenishment_alerts_risk_type_values"),
        ),
        sa.CheckConstraint(
            "status IN ('open', 'acknowledged', 'deferred', 'processing', 'resolved', 'expired')",
            name=op.f("ck_replenishment_alerts_status_values"),
        ),
        sa.ForeignKeyConstraint(
            ["latest_calculation_id", "store_id", "product_id"],
            [
                "replenishment_calculations.id",
                "replenishment_calculations.store_id",
                "replenishment_calculations.product_id",
            ],
            name=op.f(
                "fk_replenishment_alerts_latest_calculation_id_store_id_product_id"
            ),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["previous_alert_id", "store_id", "product_id"],
            [
                "replenishment_alerts.id",
                "replenishment_alerts.store_id",
                "replenishment_alerts.product_id",
            ],
            name=op.f("fk_replenishment_alerts_previous_alert_id_store_id_product_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["product_id", "store_id"],
            ["products.id", "products.store_id"],
            name=op.f("fk_replenishment_alerts_product_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_replenishment_alerts_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_replenishment_alerts")),
        sa.UniqueConstraint(
            "id",
            "store_id",
            "product_id",
            name=op.f("uq_replenishment_alerts_id_store_id_product_id"),
        ),
        sa.UniqueConstraint(
            "id", "store_id", name=op.f("uq_replenishment_alerts_id_store_id")
        ),
    )
    op.create_index(
        "ix_replenishment_alerts_product_id_last_evaluated_at",
        "replenishment_alerts",
        ["product_id", sa.literal_column("last_evaluated_at DESC")],
        unique=False,
    )
    op.create_index(
        "ix_replenishment_alerts_store_id_status_risk_level",
        "replenishment_alerts",
        ["store_id", "status", "risk_level"],
        unique=False,
    )
    op.create_index(
        "uq_replenishment_alerts_active_key",
        "replenishment_alerts",
        ["dedup_key"],
        unique=True,
        postgresql_where=sa.text(
            "status IN ('open', 'acknowledged', 'deferred', 'processing')"
        ),
    )
    op.create_table(
        "sales_order_items",
        sa.Column("sales_order_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("channel_listing_id", sa.Uuid(), nullable=True),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("unit_price", sa.Numeric(precision=18, scale=6), nullable=False),
        sa.Column(
            "discount_amount",
            sa.Numeric(precision=18, scale=4),
            server_default="0",
            nullable=False,
        ),
        sa.Column("line_total", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("currency", sa.CHAR(length=3), nullable=False),
        sa.Column(
            "product_snapshot", postgresql.JSONB(astext_type=sa.Text()), nullable=False
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "currency ~ '^[A-Z]{3}$'", name=op.f("ck_sales_order_items_currency_format")
        ),
        sa.CheckConstraint(
            "discount_amount >= 0",
            name=op.f("ck_sales_order_items_discount_amount_nonnegative"),
        ),
        sa.CheckConstraint(
            "line_total >= 0", name=op.f("ck_sales_order_items_line_total_nonnegative")
        ),
        sa.CheckConstraint(
            "quantity > 0", name=op.f("ck_sales_order_items_quantity_positive")
        ),
        sa.CheckConstraint(
            "unit_price >= 0", name=op.f("ck_sales_order_items_unit_price_nonnegative")
        ),
        sa.ForeignKeyConstraint(
            ["channel_listing_id", "product_id"],
            ["channel_listings.id", "channel_listings.product_id"],
            name=op.f("fk_sales_order_items_channel_listing_id_product_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["products.id"],
            name=op.f("fk_sales_order_items_product_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["sales_order_id"],
            ["sales_orders.id"],
            name=op.f("fk_sales_order_items_sales_order_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_sales_order_items")),
    )
    op.create_index(
        "ix_sales_order_items_product_id",
        "sales_order_items",
        ["product_id"],
        unique=False,
    )
    op.create_index(
        "ix_sales_order_items_sales_order_id",
        "sales_order_items",
        ["sales_order_id"],
        unique=False,
    )
    op.create_table(
        "supplier_quotes",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("supplier_product_id", sa.Uuid(), nullable=False),
        sa.Column("currency", sa.CHAR(length=3), nullable=False),
        sa.Column("unit_price", sa.Numeric(precision=18, scale=6), nullable=False),
        sa.Column("moq", sa.Integer(), nullable=False),
        sa.Column("carton_qty", sa.Integer(), nullable=False),
        sa.Column("lead_time_days", sa.Integer(), nullable=False),
        sa.Column("valid_from", sa.Date(), nullable=False),
        sa.Column("valid_to", sa.Date(), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="active", nullable=False
        ),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column(
            "quote_version", sa.Integer(), server_default=sa.text("1"), nullable=False
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "currency ~ '^[A-Z]{3}$'", name=op.f("ck_supplier_quotes_currency_format")
        ),
        sa.CheckConstraint(
            "source IN ('manual', 'imported')",
            name=op.f("ck_supplier_quotes_source_values"),
        ),
        sa.CheckConstraint(
            "status IN ('active', 'expired', 'disabled')",
            name=op.f("ck_supplier_quotes_status_values"),
        ),
        sa.CheckConstraint(
            "carton_qty > 0", name=op.f("ck_supplier_quotes_carton_qty_positive")
        ),
        sa.CheckConstraint(
            "lead_time_days >= 0",
            name=op.f("ck_supplier_quotes_lead_time_days_nonnegative"),
        ),
        sa.CheckConstraint("moq > 0", name=op.f("ck_supplier_quotes_moq_positive")),
        sa.CheckConstraint(
            "quote_version > 0", name=op.f("ck_supplier_quotes_quote_version_positive")
        ),
        sa.CheckConstraint(
            "unit_price > 0", name=op.f("ck_supplier_quotes_unit_price_positive")
        ),
        sa.CheckConstraint(
            "valid_to >= valid_from", name=op.f("ck_supplier_quotes_valid_period")
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_supplier_quotes_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_product_id", "store_id"],
            ["supplier_products.id", "supplier_products.store_id"],
            name=op.f("fk_supplier_quotes_supplier_product_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_supplier_quotes")),
    )
    op.create_index(
        "ix_supplier_quotes_supplier_product_id_status_valid_to",
        "supplier_quotes",
        ["supplier_product_id", "status", "valid_to"],
        unique=False,
    )
    op.create_table(
        "after_sales_items",
        sa.Column("ticket_id", sa.Uuid(), nullable=False),
        sa.Column("sales_order_item_id", sa.Uuid(), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("issue_type", sa.String(length=32), nullable=False),
        sa.Column("requested_resolution", sa.String(length=32), nullable=False),
        sa.Column("policy_version", sa.String(length=48), nullable=True),
        sa.Column(
            "status", sa.String(length=32), server_default="pending", nullable=False
        ),
        sa.Column(
            "processed_qty", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "issue_type IN ('not_fit', 'missing', 'damaged', 'usage', 'refund', 'return')",
            name=op.f("ck_after_sales_items_issue_type_values"),
        ),
        sa.CheckConstraint(
            "requested_resolution IN ('refund', 'return_refund', 'replacement', 'repair', 'other')",
            name=op.f("ck_after_sales_items_requested_resolution_values"),
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'confirmed', 'refunded', 'returned', 'rejected', 'closed')",
            name=op.f("ck_after_sales_items_status_values"),
        ),
        sa.CheckConstraint(
            "processed_qty >= 0",
            name=op.f("ck_after_sales_items_processed_qty_nonnegative"),
        ),
        sa.CheckConstraint(
            "quantity > 0", name=op.f("ck_after_sales_items_quantity_positive")
        ),
        sa.ForeignKeyConstraint(
            ["sales_order_item_id"],
            ["sales_order_items.id"],
            name=op.f("fk_after_sales_items_sales_order_item_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["ticket_id"],
            ["service_tickets.id"],
            name=op.f("fk_after_sales_items_ticket_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_after_sales_items")),
        sa.UniqueConstraint(
            "id", "ticket_id", name=op.f("uq_after_sales_items_id_ticket_id")
        ),
        sa.UniqueConstraint(
            "ticket_id",
            "sales_order_item_id",
            "issue_type",
            name=op.f("uq_after_sales_items_ticket_id_sales_order_item_id_issue_type"),
        ),
    )
    op.create_index(
        "ix_after_sales_items_sales_order_item_id",
        "after_sales_items",
        ["sales_order_item_id"],
        unique=False,
    )
    op.create_table(
        "purchase_plans",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(length=160), nullable=False),
        sa.Column("source_alert_id", sa.Uuid(), nullable=True),
        sa.Column("current_version_id", sa.Uuid(), nullable=True),
        sa.Column(
            "status", sa.String(length=32), server_default="draft", nullable=False
        ),
        sa.Column("created_by_employee_id", sa.Uuid(), nullable=False),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('draft', 'pending_confirmation', 'confirmed', 'cancelled', 'superseded')",
            name=op.f("ck_purchase_plans_status_values"),
        ),
        sa.CheckConstraint(
            "version > 0", name=op.f("ck_purchase_plans_version_positive")
        ),
        sa.ForeignKeyConstraint(
            ["created_by_employee_id"],
            ["employee_accounts.id"],
            name=op.f("fk_purchase_plans_created_by_employee_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["source_alert_id", "store_id"],
            ["replenishment_alerts.id", "replenishment_alerts.store_id"],
            name=op.f("fk_purchase_plans_source_alert_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_purchase_plans_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_purchase_plans")),
    )
    op.create_table(
        "purchase_plan_versions",
        sa.Column("plan_id", sa.Uuid(), nullable=False),
        sa.Column("version_no", sa.Integer(), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="draft", nullable=False
        ),
        sa.Column("calculation_id", sa.Uuid(), nullable=True),
        sa.Column(
            "parameter_snapshot",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
        ),
        sa.Column(
            "total_amount",
            sa.Numeric(precision=18, scale=4),
            server_default="0",
            nullable=False,
        ),
        sa.Column("currency", sa.CHAR(length=3), nullable=False),
        sa.Column("created_by_employee_id", sa.Uuid(), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "currency ~ '^[A-Z]{3}$'",
            name=op.f("ck_purchase_plan_versions_currency_format"),
        ),
        sa.CheckConstraint(
            "status IN ('draft', 'pending_confirmation', 'confirmed', 'executing', 'executed', 'failed', 'unknown', 'cancelled', 'superseded')",
            name=op.f("ck_purchase_plan_versions_status_values"),
        ),
        sa.CheckConstraint(
            "total_amount >= 0",
            name=op.f("ck_purchase_plan_versions_total_amount_nonnegative"),
        ),
        sa.CheckConstraint(
            "version_no > 0", name=op.f("ck_purchase_plan_versions_version_no_positive")
        ),
        sa.ForeignKeyConstraint(
            ["calculation_id"],
            ["replenishment_calculations.id"],
            name=op.f("fk_purchase_plan_versions_calculation_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["created_by_employee_id"],
            ["employee_accounts.id"],
            name=op.f("fk_purchase_plan_versions_created_by_employee_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["plan_id"],
            ["purchase_plans.id"],
            name=op.f("fk_purchase_plan_versions_plan_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_purchase_plan_versions")),
        sa.UniqueConstraint(
            "id", "plan_id", name=op.f("uq_purchase_plan_versions_id_plan_id")
        ),
        sa.UniqueConstraint(
            "plan_id",
            "version_no",
            name=op.f("uq_purchase_plan_versions_plan_id_version_no"),
        ),
    )
    op.create_index(
        "ix_purchase_plan_versions_status_created_at",
        "purchase_plan_versions",
        ["status", "created_at"],
        unique=False,
    )
    op.create_table(
        "refund_records",
        sa.Column("ticket_id", sa.Uuid(), nullable=False),
        sa.Column("after_sales_item_id", sa.Uuid(), nullable=True),
        sa.Column("amount", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("currency", sa.CHAR(length=3), nullable=False),
        sa.Column("internal_decision", sa.String(length=32), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="pending", nullable=False
        ),
        sa.Column("external_ref", sa.String(length=128), nullable=True),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "currency ~ '^[A-Z]{3}$'", name=op.f("ck_refund_records_currency_format")
        ),
        sa.CheckConstraint(
            "internal_decision IN ('refund', 'return_refund', 'replacement', 'deny')",
            name=op.f("ck_refund_records_internal_decision_values"),
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'executing', 'succeeded', 'failed', 'unknown')",
            name=op.f("ck_refund_records_status_values"),
        ),
        sa.CheckConstraint(
            "amount >= 0", name=op.f("ck_refund_records_amount_nonnegative")
        ),
        sa.ForeignKeyConstraint(
            ["after_sales_item_id", "ticket_id"],
            ["after_sales_items.id", "after_sales_items.ticket_id"],
            name=op.f("fk_refund_records_after_sales_item_id_ticket_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["ticket_id"],
            ["service_tickets.id"],
            name=op.f("fk_refund_records_ticket_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_refund_records")),
        sa.UniqueConstraint(
            "idempotency_key", name=op.f("uq_refund_records_idempotency_key")
        ),
    )
    op.create_index(
        "ix_refund_records_ticket_id_status",
        "refund_records",
        ["ticket_id", "status"],
        unique=False,
    )
    op.create_table(
        "return_records",
        sa.Column("ticket_id", sa.Uuid(), nullable=False),
        sa.Column("after_sales_item_id", sa.Uuid(), nullable=True),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="pending", nullable=False
        ),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("inspection_result", sa.String(length=32), nullable=True),
        sa.Column(
            "sellable_qty", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column(
            "unsellable_qty", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column("sellable_ledger_id", sa.Uuid(), nullable=True),
        sa.Column("unsellable_ledger_id", sa.Uuid(), nullable=True),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "inspection_result IN ('sellable', 'unsellable', 'partial')",
            name=op.f("ck_return_records_inspection_result_values"),
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'in_transit', 'received', 'inspecting', 'completed', 'cancelled')",
            name=op.f("ck_return_records_status_values"),
        ),
        sa.CheckConstraint(
            "quantity > 0", name=op.f("ck_return_records_quantity_positive")
        ),
        sa.CheckConstraint(
            "sellable_qty >= 0", name=op.f("ck_return_records_sellable_qty_nonnegative")
        ),
        sa.CheckConstraint(
            "sellable_qty::bigint + unsellable_qty <= quantity",
            name=op.f("ck_return_records_inspection_total_within_quantity"),
        ),
        sa.CheckConstraint(
            "unsellable_qty >= 0",
            name=op.f("ck_return_records_unsellable_qty_nonnegative"),
        ),
        sa.ForeignKeyConstraint(
            ["after_sales_item_id", "ticket_id"],
            ["after_sales_items.id", "after_sales_items.ticket_id"],
            name=op.f("fk_return_records_after_sales_item_id_ticket_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["sellable_ledger_id"],
            ["inventory_ledger.id"],
            name=op.f("fk_return_records_sellable_ledger_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["ticket_id"],
            ["service_tickets.id"],
            name=op.f("fk_return_records_ticket_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["unsellable_ledger_id"],
            ["inventory_ledger.id"],
            name=op.f("fk_return_records_unsellable_ledger_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_return_records")),
        sa.UniqueConstraint(
            "idempotency_key", name=op.f("uq_return_records_idempotency_key")
        ),
    )
    op.create_index(
        "ix_return_records_ticket_id_status",
        "return_records",
        ["ticket_id", "status"],
        unique=False,
    )
    op.create_table(
        "purchase_orders",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("plan_version_id", sa.Uuid(), nullable=False),
        sa.Column("supplier_id", sa.Uuid(), nullable=False),
        sa.Column("purchase_no", sa.String(length=32), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="confirmed", nullable=False
        ),
        sa.Column("currency", sa.CHAR(length=3), nullable=False),
        sa.Column("total_amount", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("confirmation_id", sa.Uuid(), nullable=False),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("external_ref", sa.String(length=128), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "currency ~ '^[A-Z]{3}$'", name=op.f("ck_purchase_orders_currency_format")
        ),
        sa.CheckConstraint(
            "status IN ('confirmed', 'executing', 'partially_received', 'received', 'failed', 'unknown', 'cancelled')",
            name=op.f("ck_purchase_orders_status_values"),
        ),
        sa.CheckConstraint(
            "total_amount >= 0",
            name=op.f("ck_purchase_orders_total_amount_nonnegative"),
        ),
        sa.ForeignKeyConstraint(
            ["confirmation_id", "store_id"],
            ["operation_confirmations.id", "operation_confirmations.store_id"],
            name=op.f("fk_purchase_orders_confirmation_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["plan_version_id"],
            ["purchase_plan_versions.id"],
            name=op.f("fk_purchase_orders_plan_version_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_purchase_orders_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id", "store_id"],
            ["suppliers.id", "suppliers.store_id"],
            name=op.f("fk_purchase_orders_supplier_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_purchase_orders")),
        sa.UniqueConstraint(
            "confirmation_id", name=op.f("uq_purchase_orders_confirmation_id")
        ),
        sa.UniqueConstraint(
            "id", "store_id", name=op.f("uq_purchase_orders_id_store_id")
        ),
        sa.UniqueConstraint(
            "idempotency_key", name=op.f("uq_purchase_orders_idempotency_key")
        ),
        sa.UniqueConstraint(
            "plan_version_id", name=op.f("uq_purchase_orders_plan_version_id")
        ),
        sa.UniqueConstraint("purchase_no", name=op.f("uq_purchase_orders_purchase_no")),
    )
    op.create_table(
        "purchase_plan_lines",
        sa.Column("plan_version_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("supplier_id", sa.Uuid(), nullable=False),
        sa.Column("supplier_quote_id", sa.Uuid(), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("unit_price", sa.Numeric(precision=18, scale=6), nullable=False),
        sa.Column("amount", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("currency", sa.CHAR(length=3), nullable=False),
        sa.Column("moq", sa.Integer(), nullable=False),
        sa.Column("carton_qty", sa.Integer(), nullable=False),
        sa.Column("expected_available_date", sa.Date(), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "currency ~ '^[A-Z]{3}$'",
            name=op.f("ck_purchase_plan_lines_currency_format"),
        ),
        sa.CheckConstraint(
            "amount >= 0", name=op.f("ck_purchase_plan_lines_amount_nonnegative")
        ),
        sa.CheckConstraint(
            "carton_qty >= 0",
            name=op.f("ck_purchase_plan_lines_carton_qty_nonnegative"),
        ),
        sa.CheckConstraint(
            "moq >= 0", name=op.f("ck_purchase_plan_lines_moq_nonnegative")
        ),
        sa.CheckConstraint(
            "quantity >= 0", name=op.f("ck_purchase_plan_lines_quantity_nonnegative")
        ),
        sa.CheckConstraint(
            "unit_price >= 0",
            name=op.f("ck_purchase_plan_lines_unit_price_nonnegative"),
        ),
        sa.ForeignKeyConstraint(
            ["plan_version_id"],
            ["purchase_plan_versions.id"],
            name=op.f("fk_purchase_plan_lines_plan_version_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["products.id"],
            name=op.f("fk_purchase_plan_lines_product_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["suppliers.id"],
            name=op.f("fk_purchase_plan_lines_supplier_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_quote_id"],
            ["supplier_quotes.id"],
            name=op.f("fk_purchase_plan_lines_supplier_quote_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_purchase_plan_lines")),
        sa.UniqueConstraint(
            "plan_version_id",
            "product_id",
            "supplier_id",
            name=op.f("uq_purchase_plan_lines_plan_version_id_product_id_supplier_id"),
        ),
    )
    op.create_table(
        "purchase_order_lines",
        sa.Column("purchase_order_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("supplier_quote_id", sa.Uuid(), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column(
            "received_qty", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column("unit_price", sa.Numeric(precision=18, scale=6), nullable=False),
        sa.Column("amount", sa.Numeric(precision=18, scale=4), nullable=False),
        sa.Column("currency", sa.CHAR(length=3), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "currency ~ '^[A-Z]{3}$'",
            name=op.f("ck_purchase_order_lines_currency_format"),
        ),
        sa.CheckConstraint(
            "amount >= 0", name=op.f("ck_purchase_order_lines_amount_nonnegative")
        ),
        sa.CheckConstraint(
            "quantity > 0", name=op.f("ck_purchase_order_lines_quantity_positive")
        ),
        sa.CheckConstraint(
            "received_qty >= 0",
            name=op.f("ck_purchase_order_lines_received_qty_nonnegative"),
        ),
        sa.CheckConstraint(
            "unit_price >= 0",
            name=op.f("ck_purchase_order_lines_unit_price_nonnegative"),
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["products.id"],
            name=op.f("fk_purchase_order_lines_product_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["purchase_order_id"],
            ["purchase_orders.id"],
            name=op.f("fk_purchase_order_lines_purchase_order_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_quote_id"],
            ["supplier_quotes.id"],
            name=op.f("fk_purchase_order_lines_supplier_quote_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_purchase_order_lines")),
        sa.UniqueConstraint(
            "purchase_order_id",
            "product_id",
            "supplier_quote_id",
            name=op.f(
                "uq_purchase_order_lines_purchase_order_id_product_id_supplier_quote_id"
            ),
        ),
    )
    op.create_table(
        "purchase_receipts",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("purchase_order_id", sa.Uuid(), nullable=False),
        sa.Column("receipt_no", sa.String(length=32), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="posted", nullable=False
        ),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("created_by_employee_id", sa.Uuid(), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "source IN ('manual', 'imported', 'demo')",
            name=op.f("ck_purchase_receipts_source_values"),
        ),
        sa.CheckConstraint(
            "status IN ('draft', 'posted', 'cancelled')",
            name=op.f("ck_purchase_receipts_status_values"),
        ),
        sa.ForeignKeyConstraint(
            ["created_by_employee_id"],
            ["employee_accounts.id"],
            name=op.f("fk_purchase_receipts_created_by_employee_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["purchase_order_id", "store_id"],
            ["purchase_orders.id", "purchase_orders.store_id"],
            name=op.f("fk_purchase_receipts_purchase_order_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_purchase_receipts_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_purchase_receipts")),
        sa.UniqueConstraint(
            "idempotency_key", name=op.f("uq_purchase_receipts_idempotency_key")
        ),
        sa.UniqueConstraint("receipt_no", name=op.f("uq_purchase_receipts_receipt_no")),
    )
    op.create_table(
        "shipments",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("shipment_no", sa.String(length=32), nullable=False),
        sa.Column("purchase_order_id", sa.Uuid(), nullable=True),
        sa.Column("channel", sa.String(length=64), nullable=True),
        sa.Column("route", sa.String(length=120), nullable=True),
        sa.Column(
            "status", sa.String(length=32), server_default="created", nullable=False
        ),
        sa.Column("eta_date", sa.Date(), nullable=True),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("external_ref", sa.String(length=128), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "source IN ('manual', 'imported', 'demo')",
            name=op.f("ck_shipments_source_values"),
        ),
        sa.CheckConstraint(
            "status IN ('created', 'shipped', 'in_transit', 'customs', 'delivered', 'fba_received', 'fulfillable', 'exception')",
            name=op.f("ck_shipments_status_values"),
        ),
        sa.ForeignKeyConstraint(
            ["purchase_order_id", "store_id"],
            ["purchase_orders.id", "purchase_orders.store_id"],
            name=op.f("fk_shipments_purchase_order_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_shipments_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_shipments")),
        sa.UniqueConstraint("id", "store_id", name=op.f("uq_shipments_id_store_id")),
        sa.UniqueConstraint("shipment_no", name=op.f("uq_shipments_shipment_no")),
    )
    op.create_table(
        "fba_receipts",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("shipment_id", sa.Uuid(), nullable=False),
        sa.Column("receipt_no", sa.String(length=32), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column(
            "status", sa.String(length=32), server_default="received", nullable=False
        ),
        sa.Column(
            "total_received_qty",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column(
            "difference_qty", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column("external_ref", sa.String(length=128), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "source IN ('demo', 'imported', 'platform')",
            name=op.f("ck_fba_receipts_source_values"),
        ),
        sa.CheckConstraint(
            "status IN ('received', 'discrepancy', 'closed')",
            name=op.f("ck_fba_receipts_status_values"),
        ),
        sa.CheckConstraint(
            "total_received_qty >= 0",
            name=op.f("ck_fba_receipts_total_received_qty_nonnegative"),
        ),
        sa.ForeignKeyConstraint(
            ["shipment_id", "store_id"],
            ["shipments.id", "shipments.store_id"],
            name=op.f("fk_fba_receipts_shipment_id_store_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["store_id"],
            ["stores.id"],
            name=op.f("fk_fba_receipts_store_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_fba_receipts")),
        sa.UniqueConstraint("receipt_no", name=op.f("uq_fba_receipts_receipt_no")),
    )
    op.create_index(
        "ix_fba_receipts_shipment_id", "fba_receipts", ["shipment_id"], unique=False
    )
    op.create_table(
        "logistics_events",
        sa.Column("shipment_id", sa.Uuid(), nullable=False),
        sa.Column("event_type", sa.String(length=48), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("external_event_id", sa.String(length=128), nullable=True),
        sa.Column("dedup_key", sa.String(length=160), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=True),
        sa.Column(
            "details",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "event_type IN ('pickup', 'departure', 'arrival', 'customs', 'delivered', 'fba_received', 'fulfillable', 'exception')",
            name=op.f("ck_logistics_events_event_type_values"),
        ),
        sa.CheckConstraint(
            "source IN ('manual', 'imported', 'demo')",
            name=op.f("ck_logistics_events_source_values"),
        ),
        sa.CheckConstraint(
            "quantity >= 0", name=op.f("ck_logistics_events_quantity_nonnegative")
        ),
        sa.ForeignKeyConstraint(
            ["shipment_id"],
            ["shipments.id"],
            name=op.f("fk_logistics_events_shipment_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_logistics_events")),
        sa.UniqueConstraint("dedup_key", name=op.f("uq_logistics_events_dedup_key")),
    )
    op.create_index(
        "ix_logistics_events_shipment_id_occurred_at",
        "logistics_events",
        ["shipment_id", "occurred_at"],
        unique=False,
    )
    op.create_table(
        "purchase_receipt_lines",
        sa.Column("receipt_id", sa.Uuid(), nullable=False),
        sa.Column("purchase_order_line_id", sa.Uuid(), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column(
            "over_receipt_qty",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column("batch_no", sa.String(length=64), nullable=True),
        sa.Column("inventory_ledger_id", sa.Uuid(), nullable=True),
        sa.Column("discrepancy_type", sa.String(length=32), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "discrepancy_type IN ('short', 'damaged', 'lost', 'over')",
            name=op.f("ck_purchase_receipt_lines_discrepancy_type_values"),
        ),
        sa.CheckConstraint(
            "over_receipt_qty <= quantity",
            name=op.f("ck_purchase_receipt_lines_over_receipt_within_quantity"),
        ),
        sa.CheckConstraint(
            "over_receipt_qty >= 0",
            name=op.f("ck_purchase_receipt_lines_over_receipt_qty_nonnegative"),
        ),
        sa.CheckConstraint(
            "quantity > 0", name=op.f("ck_purchase_receipt_lines_quantity_positive")
        ),
        sa.ForeignKeyConstraint(
            ["inventory_ledger_id"],
            ["inventory_ledger.id"],
            name=op.f("fk_purchase_receipt_lines_inventory_ledger_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["purchase_order_line_id"],
            ["purchase_order_lines.id"],
            name=op.f("fk_purchase_receipt_lines_purchase_order_line_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["receipt_id"],
            ["purchase_receipts.id"],
            name=op.f("fk_purchase_receipt_lines_receipt_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_purchase_receipt_lines")),
        sa.UniqueConstraint(
            "receipt_id",
            "purchase_order_line_id",
            "batch_no",
            name=op.f(
                "uq_purchase_receipt_lines_receipt_id_purchase_order_line_id_batch_no"
            ),
            postgresql_nulls_not_distinct=True,
        ),
    )
    op.create_index(
        "ix_purchase_receipt_lines_purchase_order_line_id",
        "purchase_receipt_lines",
        ["purchase_order_line_id"],
        unique=False,
    )
    op.create_table(
        "fba_receipt_lines",
        sa.Column("fba_receipt_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("received_qty", sa.Integer(), nullable=False),
        sa.Column(
            "difference_qty", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column("discrepancy_type", sa.String(length=32), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "discrepancy_type IN ('short', 'over', 'damaged', 'lost', 'rejected')",
            name=op.f("ck_fba_receipt_lines_discrepancy_type_values"),
        ),
        sa.CheckConstraint(
            "received_qty >= 0",
            name=op.f("ck_fba_receipt_lines_received_qty_nonnegative"),
        ),
        sa.ForeignKeyConstraint(
            ["fba_receipt_id"],
            ["fba_receipts.id"],
            name=op.f("fk_fba_receipt_lines_fba_receipt_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["products.id"],
            name=op.f("fk_fba_receipt_lines_product_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_fba_receipt_lines")),
    )
    op.create_index(
        "ix_fba_receipt_lines_fba_receipt_id_product_id",
        "fba_receipt_lines",
        ["fba_receipt_id", "product_id"],
        unique=False,
    )
    op.create_table(
        "shipment_lines",
        sa.Column("shipment_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("purchase_receipt_line_id", sa.Uuid(), nullable=True),
        sa.Column("batch_no", sa.String(length=64), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "quantity > 0", name=op.f("ck_shipment_lines_quantity_positive")
        ),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["products.id"],
            name=op.f("fk_shipment_lines_product_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["purchase_receipt_line_id"],
            ["purchase_receipt_lines.id"],
            name=op.f("fk_shipment_lines_purchase_receipt_line_id"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["shipment_id"],
            ["shipments.id"],
            name=op.f("fk_shipment_lines_shipment_id"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_shipment_lines")),
        sa.UniqueConstraint(
            "shipment_id",
            "purchase_receipt_line_id",
            "batch_no",
            name=op.f(
                "uq_shipment_lines_shipment_id_purchase_receipt_line_id_batch_no"
            ),
        ),
    )
    # The plan and its current version reference one another.
    op.create_foreign_key(
        op.f("fk_purchase_plans_current_version_id_id"),
        "purchase_plans",
        "purchase_plan_versions",
        ["current_version_id", "id"],
        ["id", "plan_id"],
        ondelete="RESTRICT",
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("fk_purchase_plans_current_version_id_id"),
        "purchase_plans",
        type_="foreignkey",
    )
    op.drop_table("shipment_lines")
    op.drop_index(
        "ix_fba_receipt_lines_fba_receipt_id_product_id", table_name="fba_receipt_lines"
    )
    op.drop_table("fba_receipt_lines")
    op.drop_index(
        "ix_purchase_receipt_lines_purchase_order_line_id",
        table_name="purchase_receipt_lines",
    )
    op.drop_table("purchase_receipt_lines")
    op.drop_index(
        "ix_logistics_events_shipment_id_occurred_at", table_name="logistics_events"
    )
    op.drop_table("logistics_events")
    op.drop_index("ix_fba_receipts_shipment_id", table_name="fba_receipts")
    op.drop_table("fba_receipts")
    op.drop_table("shipments")
    op.drop_table("purchase_receipts")
    op.drop_table("purchase_order_lines")
    op.drop_table("purchase_plan_lines")
    op.drop_table("purchase_orders")
    op.drop_index("ix_return_records_ticket_id_status", table_name="return_records")
    op.drop_table("return_records")
    op.drop_index("ix_refund_records_ticket_id_status", table_name="refund_records")
    op.drop_table("refund_records")
    op.drop_index(
        "ix_purchase_plan_versions_status_created_at",
        table_name="purchase_plan_versions",
    )
    op.drop_table("purchase_plan_versions")
    op.drop_table("purchase_plans")
    op.drop_index(
        "ix_after_sales_items_sales_order_item_id", table_name="after_sales_items"
    )
    op.drop_table("after_sales_items")
    op.drop_index(
        "ix_supplier_quotes_supplier_product_id_status_valid_to",
        table_name="supplier_quotes",
    )
    op.drop_table("supplier_quotes")
    op.drop_index("ix_sales_order_items_sales_order_id", table_name="sales_order_items")
    op.drop_index("ix_sales_order_items_product_id", table_name="sales_order_items")
    op.drop_table("sales_order_items")
    op.drop_index(
        "uq_replenishment_alerts_active_key",
        table_name="replenishment_alerts",
        postgresql_where=sa.text(
            "status IN ('open', 'acknowledged', 'deferred', 'processing')"
        ),
    )
    op.drop_index(
        "ix_replenishment_alerts_store_id_status_risk_level",
        table_name="replenishment_alerts",
    )
    op.drop_index(
        "ix_replenishment_alerts_product_id_last_evaluated_at",
        table_name="replenishment_alerts",
    )
    op.drop_table("replenishment_alerts")
    op.drop_index("ix_message_citations_chunk_id", table_name="message_citations")
    op.drop_table("message_citations")
    op.drop_index(
        "ix_after_sales_events_visibility_created_at", table_name="after_sales_events"
    )
    op.drop_index(
        "ix_after_sales_events_ticket_id_created_at", table_name="after_sales_events"
    )
    op.drop_table("after_sales_events")
    op.drop_index(
        "uq_supplier_products_active_primary",
        table_name="supplier_products",
        postgresql_where=sa.text("is_primary AND status = 'active'"),
    )
    op.drop_table("supplier_products")
    op.drop_index(
        "ix_service_tickets_store_id_status_priority", table_name="service_tickets"
    )
    op.drop_index(
        "ix_service_tickets_buyer_account_id_created_at", table_name="service_tickets"
    )
    op.drop_index(
        "ix_service_tickets_assignee_employee_id_status", table_name="service_tickets"
    )
    op.drop_table("service_tickets")
    op.drop_index(
        "uq_replenishment_rules_active_product",
        table_name="replenishment_rules",
        postgresql_where=sa.text("status = 'active'"),
    )
    op.drop_table("replenishment_rules")
    op.drop_index(
        "ix_replenishment_calculations_store_product_time",
        table_name="replenishment_calculations",
    )
    op.drop_index(
        "ix_replenishment_calculations_calculation_batch",
        table_name="replenishment_calculations",
    )
    op.drop_table("replenishment_calculations")
    op.drop_table("product_content_versions")
    op.drop_table("knowledge_chunks")
    op.drop_index(
        "ix_inventory_ledger_store_id_product_id_occurred_at",
        table_name="inventory_ledger",
    )
    op.drop_index(
        "ix_inventory_ledger_reference_type_reference_id", table_name="inventory_ledger"
    )
    op.drop_table("inventory_ledger")
    op.drop_table("inventory_balances")
    op.drop_table("fba_inventory_snapshots")
    op.drop_table("daily_sales")
    op.drop_index(
        "ix_conversation_messages_visibility_created_at",
        table_name="conversation_messages",
    )
    op.drop_index(
        "ix_conversation_messages_conversation_id_created_at",
        table_name="conversation_messages",
    )
    op.drop_table("conversation_messages")
    op.drop_index("ix_channel_listings_store_id_fnsku", table_name="channel_listings")
    op.drop_index("ix_channel_listings_store_id_asin", table_name="channel_listings")
    op.drop_table("channel_listings")
    op.drop_table("suppliers")
    op.drop_index(
        "uq_store_policies_active_type",
        table_name="store_policies",
        postgresql_where=sa.text("status = 'active'"),
    )
    op.drop_table("store_policies")
    op.drop_index(
        "ix_security_events_store_id_occurred_at", table_name="security_events"
    )
    op.drop_index(
        "ix_security_events_event_type_severity_occurred_at",
        table_name="security_events",
    )
    op.drop_table("security_events")
    op.drop_index(
        "ix_sales_orders_buyer_account_id_created_at", table_name="sales_orders"
    )
    op.drop_table("sales_orders")
    op.drop_index("ix_products_store_id_status_category_id", table_name="products")
    op.drop_table("products")
    op.drop_table("payments")
    op.drop_index(
        "uq_operation_confirmations_confirmed_target",
        table_name="operation_confirmations",
        postgresql_where=sa.text("decision = 'confirmed'"),
        postgresql_nulls_not_distinct=True,
    )
    op.drop_table("operation_confirmations")
    op.drop_index(
        "uq_knowledge_documents_source_version",
        table_name="knowledge_documents",
        postgresql_where=sa.text("source_uri IS NOT NULL"),
        postgresql_nulls_not_distinct=True,
    )
    op.drop_index(
        "ix_knowledge_documents_visibility_status", table_name="knowledge_documents"
    )
    op.drop_index(
        "ix_knowledge_documents_store_id_doc_type_status",
        table_name="knowledge_documents",
    )
    op.drop_table("knowledge_documents")
    op.drop_index(
        "ix_execution_records_target_type_target_id_action_type",
        table_name="execution_records",
    )
    op.drop_index(
        "ix_execution_records_store_id_status_next_check_at",
        table_name="execution_records",
    )
    op.drop_table("execution_records")
    op.drop_index(
        "ix_employee_store_authorizations_store_id_status",
        table_name="employee_store_authorizations",
    )
    op.drop_table("employee_store_authorizations")
    op.drop_index(
        "ix_conversations_store_type_last_message", table_name="conversations"
    )
    op.drop_index(
        "ix_conversations_buyer_type_last_message", table_name="conversations"
    )
    op.drop_table("conversations")
    op.drop_index(
        "ix_audit_logs_target_type_target_id_created_at", table_name="audit_logs"
    )
    op.drop_index("ix_audit_logs_store_id_created_at", table_name="audit_logs")
    op.drop_index(
        "ix_audit_logs_actor_type_actor_id_created_at", table_name="audit_logs"
    )
    op.drop_table("audit_logs")
    op.drop_table("stores")
    op.drop_index("ix_checkouts_buyer_account_id_created_at", table_name="checkouts")
    op.drop_table("checkouts")
    op.drop_table("product_categories")
    op.drop_index("ix_outbox_events_status_available_at", table_name="outbox_events")
    op.drop_index(
        "ix_outbox_events_aggregate_type_aggregate_id", table_name="outbox_events"
    )
    op.drop_table("outbox_events")
    op.drop_table("employee_accounts")
    op.drop_table("buyer_accounts")
