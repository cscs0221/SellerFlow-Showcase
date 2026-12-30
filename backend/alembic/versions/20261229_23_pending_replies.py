"""Restrict the reply recovery scan to unfinished generations."""

import sqlalchemy as sa
from alembic import op

revision = "20261229_23"
down_revision = "20261212_22"
branch_labels = None
depends_on = None


def upgrade():
    op.create_index(
        "ix_conversation_messages_pending_replies", "conversation_messages", ["created_at", "id"],
        postgresql_where=sa.text("metadata ->> 'guide_state' IN ('queued', 'running')"),
    )


def downgrade():
    op.drop_index("ix_conversation_messages_pending_replies", table_name="conversation_messages")
