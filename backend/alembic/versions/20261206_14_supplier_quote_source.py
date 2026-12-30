"""Allow supplier quotes to explicitly record their preset source."""

import sqlalchemy as sa
from alembic import op

revision = "20261206_14"
down_revision = "20261206_13"
branch_labels = None
depends_on = None

CONSTRAINT = "ck_supplier_quotes_source_values"


def upgrade():
    op.drop_constraint(op.f(CONSTRAINT), "supplier_quotes", type_="check")
    op.create_check_constraint(op.f(CONSTRAINT), "supplier_quotes", "source IN ('manual', 'imported', 'demo')")


def downgrade():
    op.execute(sa.text("UPDATE supplier_quotes SET source = 'imported' WHERE source = 'demo'"))
    op.drop_constraint(op.f(CONSTRAINT), "supplier_quotes", type_="check")
    op.create_check_constraint(op.f(CONSTRAINT), "supplier_quotes", "source IN ('manual', 'imported')")
