"""Move cart items to the buyer account and cap existing buyer idle deadlines."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20261205_12"
down_revision = "20261205_11"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("buyer_accounts", sa.Column("cart_state", JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")))
    op.execute("""
        UPDATE buyer_accounts AS account
        SET cart_state = jsonb_build_object('items', history.cart_state->'items',
                                            'updated_at', history.cart_state->'updated_at')
        FROM (
            SELECT DISTINCT ON (buyer_account_id) buyer_account_id, cart_state
            FROM buyer_sessions
            WHERE jsonb_typeof(cart_state->'items') = 'array' AND cart_state->>'updated_at' IS NOT NULL
            ORDER BY buyer_account_id, (cart_state->>'updated_at')::timestamptz DESC, created_at DESC, id
        ) AS history
        WHERE account.id = history.buyer_account_id
    """)
    op.execute("""
        UPDATE buyer_sessions
        SET expires_at = statement_timestamp() + interval '30 minutes'
        WHERE revoked_at IS NULL AND expires_at > statement_timestamp() + interval '30 minutes'
    """)


def downgrade():
    op.execute("""
        UPDATE buyer_sessions AS session
        SET cart_state = (session.cart_state - 'items' - 'updated_at') || account.cart_state
        FROM buyer_accounts AS account
        WHERE session.buyer_account_id = account.id
    """)
    op.drop_column("buyer_accounts", "cart_state")
