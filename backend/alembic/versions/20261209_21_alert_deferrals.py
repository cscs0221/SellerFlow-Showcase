"""Track when a deferred replenishment alert becomes due again."""

import sqlalchemy as sa
from alembic import op

revision = "20261209_21"
down_revision = "20261209_20"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("replenishment_alerts", sa.Column("defer_until", sa.DateTime(timezone=True)))


def downgrade():
    op.drop_column("replenishment_alerts", "defer_until")
