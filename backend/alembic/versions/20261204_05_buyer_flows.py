"""Persist buyer session cart, chat context, and buyer write receipts."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20261204_05"
down_revision = "20261204_04"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table, column, default in (
        ("buyer_sessions", "cart_state", "{}"),
        ("buyer_accounts", "recent_searches", "[]"),
        ("conversations", "context_json", "{}"),
    ):
        op.add_column(table, sa.Column(
            column, postgresql.JSONB(), nullable=False,
            server_default=sa.text(f"'{default}'::jsonb"),
        ))
    op.add_column("conversations", sa.Column("buyer_read_at", sa.DateTime(timezone=True)))
    op.add_column("conversation_messages", sa.Column("client_message_id", sa.String(128)))
    op.create_unique_constraint(
        op.f("uq_conversation_messages_conversation_id_client_message_id"),
        "conversation_messages", ["conversation_id", "client_message_id"],
    )
    op.add_column("sales_orders", sa.Column("cancelled_at", sa.DateTime(timezone=True)))
    op.add_column("sales_orders", sa.Column("cancel_reason", sa.String(500)))
    op.add_column("sales_orders", sa.Column(
        "simulated_cancel_refund", sa.Numeric(18, 4), nullable=False, server_default="0",
    ))
    op.create_check_constraint(
        op.f("ck_sales_orders_simulated_cancel_refund_range"), "sales_orders",
        "simulated_cancel_refund >= 0 AND simulated_cancel_refund <= total_amount",
    )
    op.create_table(
        "buyer_write_receipts",
        sa.Column("id", sa.Uuid(), nullable=False, server_default=sa.text("gen_random_uuid()")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("buyer_account_id", sa.Uuid(), nullable=False),
        sa.Column("request_key", sa.String(64), nullable=False),
        sa.Column("request_digest", sa.String(64), nullable=False),
        sa.Column("response_data", postgresql.JSONB(), nullable=False),
        sa.ForeignKeyConstraint(["buyer_account_id"], ["buyer_accounts.id"],
                                name=op.f("fk_buyer_write_receipts_buyer_account_id"), ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_buyer_write_receipts")),
        sa.UniqueConstraint("buyer_account_id", "request_key",
                            name=op.f("uq_buyer_write_receipts_buyer_account_id_request_key")),
    )


def downgrade() -> None:
    op.drop_table("buyer_write_receipts")
    op.drop_constraint(op.f("ck_sales_orders_simulated_cancel_refund_range"), "sales_orders", type_="check")
    op.drop_column("sales_orders", "simulated_cancel_refund")
    op.drop_column("sales_orders", "cancel_reason")
    op.drop_column("sales_orders", "cancelled_at")
    op.drop_constraint(op.f("uq_conversation_messages_conversation_id_client_message_id"),
                       "conversation_messages", type_="unique")
    op.drop_column("conversation_messages", "client_message_id")
    op.drop_column("conversations", "buyer_read_at")
    op.drop_column("conversations", "context_json")
    op.drop_column("buyer_accounts", "recent_searches")
    op.drop_column("buyer_sessions", "cart_state")
