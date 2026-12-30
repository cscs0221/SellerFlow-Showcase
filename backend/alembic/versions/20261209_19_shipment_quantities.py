"""Track manually recorded shipment quantities by SKU line."""

import sqlalchemy as sa
from alembic import op

revision = "20261209_19"
down_revision = "20261208_18"
branch_labels = None
depends_on = None

CHECK = """(shipped_qty IS NULL AND received_qty IS NULL) OR
(shipped_qty IS NOT NULL AND received_qty IS NOT NULL AND
 received_qty >= 0 AND received_qty <= shipped_qty AND shipped_qty <= quantity)"""


def upgrade():
    op.add_column("shipment_lines", sa.Column("shipped_qty", sa.Integer()))
    op.add_column("shipment_lines", sa.Column("received_qty", sa.Integer()))
    op.create_check_constraint("shipment_progress", "shipment_lines", CHECK)


def downgrade():
    op.drop_constraint("shipment_progress", "shipment_lines", type_="check")
    op.drop_column("shipment_lines", "received_qty")
    op.drop_column("shipment_lines", "shipped_qty")
