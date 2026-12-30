"""Record the planned overseas availability of domestic warehouse stock."""

import sqlalchemy as sa
from alembic import op

revision = "20261205_11"
down_revision = "20261205_10"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("inventory_balances", sa.Column("expected_available_date", sa.Date()))


def downgrade():
    op.drop_column("inventory_balances", "expected_available_date")
