"""Record the actual shipment dates used to estimate replenishment lead times."""

import sqlalchemy as sa
from alembic import op

revision = "20261209_20"
down_revision = "20261209_19"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("shipments", sa.Column("dispatched_on", sa.Date()))
    op.add_column("shipments", sa.Column("available_on", sa.Date()))


def downgrade():
    op.drop_column("shipments", "available_on")
    op.drop_column("shipments", "dispatched_on")
