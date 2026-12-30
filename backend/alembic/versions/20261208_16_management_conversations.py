"""Persist store management conversations and applied coupon attribution."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20261208_16"
down_revision = "20261208_15"
branch_labels = None
depends_on = None

KINDS = "conversation_type IN ('ai_shopping', 'store_consultation', 'service_ticket', 'ops_procurement'"
KIND_CHECK = "ck_conversations_conversation_type_values"
SCOPE_CHECK = "ck_conversations_ops_management_scope"
OWNER_INDEX = "ix_conversations_management_owner"


def upgrade():
    op.drop_constraint(op.f(KIND_CHECK), "conversations", type_="check")
    op.create_check_constraint(op.f(KIND_CHECK), "conversations", KINDS + ", 'ops_management')")
    op.create_check_constraint(
        op.f(SCOPE_CHECK), "conversations",
        "conversation_type <> 'ops_management' OR "
        "(store_id IS NOT NULL AND employee_account_id IS NOT NULL AND buyer_account_id IS NULL)",
    )
    op.create_index(OWNER_INDEX, "conversations", ["employee_account_id", "store_id", "last_message_at", "id"],
                    postgresql_where=sa.text("conversation_type = 'ops_management'"))
    op.add_column("sales_orders", sa.Column("discount_snapshot", JSONB(), nullable=True))


def downgrade():
    op.drop_column("sales_orders", "discount_snapshot")
    op.drop_index(OWNER_INDEX, table_name="conversations")
    op.drop_constraint(op.f(SCOPE_CHECK), "conversations", type_="check")
    op.drop_constraint(op.f(KIND_CHECK), "conversations", type_="check")
    op.create_check_constraint(op.f(KIND_CHECK), "conversations", KINDS + ")")
