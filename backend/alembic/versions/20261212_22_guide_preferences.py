"""Store optional, buyer-managed shopping preferences separately from chat history."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20261212_22"
down_revision = "20261209_21"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("buyer_accounts", sa.Column(
        "guide_preferences", JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb"),
    ))


def downgrade():
    op.drop_column("buyer_accounts", "guide_preferences")
