"""Track procurement handover separately from authors and confirmations."""

import sqlalchemy as sa
from alembic import op

revision = "20261204_04"
down_revision = "20261203_03"
branch_labels = None
depends_on = None

TABLES = ("purchase_plans", "purchase_orders")
ASSIGNEE = "assignee_employee_id"
AUDIT_INDEX = "uq_audit_logs_governance_request"


def upgrade() -> None:
    for table in TABLES:
        op.add_column(table, sa.Column(ASSIGNEE, sa.Uuid(), nullable=True))
        op.create_foreign_key(
            op.f(f"fk_{table}_{ASSIGNEE}"), table, "employee_accounts",
            [ASSIGNEE], ["id"], ondelete="RESTRICT",
        )
        op.create_index(op.f(f"ix_{table}_{ASSIGNEE}"), table, [ASSIGNEE])
    op.create_index(
        AUDIT_INDEX, "audit_logs", ["store_id", "actor_id", "request_id"],
        unique=True, postgresql_where=sa.text(
            "action IN ('employee_created', 'store_access_granted', "
            "'store_access_revoked', 'employee_handover')"
        ),
    )


def downgrade() -> None:
    op.drop_index(AUDIT_INDEX, table_name="audit_logs")
    for table in reversed(TABLES):
        op.drop_index(op.f(f"ix_{table}_{ASSIGNEE}"), table_name=table)
        op.drop_constraint(op.f(f"fk_{table}_{ASSIGNEE}"), table, type_="foreignkey")
        op.drop_column(table, ASSIGNEE)
