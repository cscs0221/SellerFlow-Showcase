"""Persist buyer shipping addresses and explicit store delivery markets."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20261204_06"
down_revision = "20261204_05"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("stores", sa.Column("shipping_market", sa.String(2)))
    op.create_check_constraint(
        op.f("ck_stores_shipping_market_format"), "stores",
        "shipping_market ~ '^[A-Z]{2}$'",
    )
    op.create_index("ix_stores_shipping_market_status", "stores", ["shipping_market", "status"])
    op.execute("UPDATE stores SET shipping_market = 'US' WHERE slug LIKE 'auth-demo-us-%'")
    op.execute("UPDATE stores SET shipping_market = 'EU' WHERE slug LIKE 'auth-demo-eu-%'")
    op.create_table(
        "buyer_shipping_addresses",
        sa.Column("id", sa.Uuid(), primary_key=True, server_default=sa.text("gen_random_uuid()")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("buyer_account_id", sa.Uuid(), nullable=False),
        sa.Column("details", postgresql.JSONB(), nullable=False),
        sa.Column("selected", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.ForeignKeyConstraint(["buyer_account_id"], ["buyer_accounts.id"],
                                name=op.f("fk_buyer_shipping_addresses_buyer_account_id"),
                                ondelete="RESTRICT"),
        sa.CheckConstraint("jsonb_typeof(details) = 'object'",
                           name=op.f("ck_buyer_shipping_addresses_details_object")),
    )
    op.create_index("ix_buyer_shipping_addresses_buyer_account_id", "buyer_shipping_addresses", ["buyer_account_id"])
    op.create_index("uq_buyer_shipping_addresses_selected", "buyer_shipping_addresses",
                    ["buyer_account_id"], unique=True, postgresql_where=sa.text("selected"))


def downgrade() -> None:
    op.drop_table("buyer_shipping_addresses")
    op.drop_index("ix_stores_shipping_market_status", table_name="stores")
    op.drop_constraint(op.f("ck_stores_shipping_market_format"), "stores", type_="check")
    op.drop_column("stores", "shipping_market")
