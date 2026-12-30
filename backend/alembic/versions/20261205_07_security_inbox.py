"""Track each administrator's read and deleted security messages."""

import sqlalchemy as sa
from alembic import op

revision = "20261205_07"
down_revision = "20261204_06"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "security_inbox_states",
        sa.Column("store_id", sa.Uuid(), nullable=False),
        sa.Column("employee_id", sa.Uuid(), nullable=False),
        sa.Column("source", sa.String(32), nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=False),
        sa.Column("read_at", sa.DateTime(timezone=True)),
        sa.Column("deleted_at", sa.DateTime(timezone=True)),
        sa.PrimaryKeyConstraint("store_id", "employee_id", "source", "event_id"),
        sa.ForeignKeyConstraint(["store_id"], ["stores.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["employee_id"], ["employee_accounts.id"], ondelete="RESTRICT"),
        sa.CheckConstraint(
            "source IN ('security_event', 'operation_confirmation')",
            name=op.f("ck_security_inbox_states_source_values"),
        ),
    )


def downgrade() -> None:
    op.drop_table("security_inbox_states")
