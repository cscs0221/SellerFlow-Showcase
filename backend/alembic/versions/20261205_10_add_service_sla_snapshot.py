"""Persist the applicable service deadlines for newly created tickets."""

import sqlalchemy as sa
from alembic import op

revision = "20261205_10"
down_revision = "20261205_09"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("service_tickets", sa.Column("resolution_due_at", sa.DateTime(timezone=True)))
    op.add_column("service_tickets", sa.Column("sla_policy_version", sa.Integer()))


def downgrade():
    op.drop_column("service_tickets", "sla_policy_version")
    op.drop_column("service_tickets", "resolution_due_at")
