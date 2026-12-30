"""Allow each shop to publish multiple discount campaigns."""

from alembic import op
import sqlalchemy as sa

revision = "20261208_15"
down_revision = "20261206_14"
branch_labels = None
depends_on = None

INDEX = "uq_store_policies_active_type"


def upgrade():
    op.drop_index(INDEX, table_name="store_policies")
    op.create_index(INDEX, "store_policies", ["store_id", "policy_type"],
                    unique=True, postgresql_where=sa.text("status = 'active' AND policy_type <> 'discount'"))


def downgrade():
    # Keep the newest campaign enabled if returning to a single-active-rule schema.
    op.execute("""
        UPDATE store_policies SET status = 'disabled'
        WHERE id IN (
            SELECT id FROM (
                SELECT id, row_number() OVER (PARTITION BY store_id ORDER BY version_no DESC) AS rank
                FROM store_policies WHERE policy_type = 'discount' AND status = 'active'
            ) AS campaigns WHERE rank > 1
        )
    """)
    op.drop_index(INDEX, table_name="store_policies")
    op.create_index(INDEX, "store_policies", ["store_id", "policy_type"],
                    unique=True, postgresql_where=sa.text("status = 'active'"))
