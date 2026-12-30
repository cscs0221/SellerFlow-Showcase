"""Allow employee-owned, store-scoped procurement conversations."""

import sqlalchemy as sa
from alembic import op

revision = "20261205_09"
down_revision = "20261205_08"
branch_labels = None
depends_on = None

KINDS = "conversation_type IN ('ai_shopping', 'store_consultation', 'service_ticket'"
KIND_CHECK = "ck_conversations_conversation_type_values"
SCOPE_CHECK = "ck_conversations_ops_procurement_scope"


def upgrade():
    op.drop_constraint(op.f(KIND_CHECK), "conversations", type_="check")
    op.create_check_constraint(op.f(KIND_CHECK), "conversations", KINDS + ", 'ops_procurement')")
    op.create_check_constraint(
        op.f(SCOPE_CHECK), "conversations",
        "conversation_type <> 'ops_procurement' OR "
        "(store_id IS NOT NULL AND employee_account_id IS NOT NULL AND buyer_account_id IS NULL)",
    )
    op.create_index(
        "ix_conversations_procurement_owner", "conversations",
        ["employee_account_id", "store_id", "created_at"],
        postgresql_where=sa.text("conversation_type = 'ops_procurement'"),
    )


def downgrade():
    op.drop_index("ix_conversations_procurement_owner", table_name="conversations")
    op.drop_constraint(op.f(SCOPE_CHECK), "conversations", type_="check")
    op.drop_constraint(op.f(KIND_CHECK), "conversations", type_="check")
    op.create_check_constraint(op.f(KIND_CHECK), "conversations", KINDS + ")")
