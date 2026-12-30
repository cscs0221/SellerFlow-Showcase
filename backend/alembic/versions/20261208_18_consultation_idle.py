"""Track the inactivity window on human consultation tickets."""

import sqlalchemy as sa
from alembic import op

revision = "20261208_18"
down_revision = "20261208_17"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("service_tickets", sa.Column("buyer_continued_at", sa.DateTime(timezone=True)))
    op.add_column("service_tickets", sa.Column("idle_prompted_at", sa.DateTime(timezone=True)))


def downgrade():
    op.drop_column("service_tickets", "idle_prompted_at")
    op.drop_column("service_tickets", "buyer_continued_at")
