"""Mark existing answered consultations as waiting for the buyer."""

from alembic import op

revision = "20261206_13"
down_revision = "20261205_12"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        UPDATE service_tickets AS ticket
        SET status = 'waiting_buyer'
        FROM conversations AS conversation
        WHERE conversation.id = ticket.conversation_id
          AND conversation.conversation_type = 'store_consultation'
          AND conversation.status = 'active'
          AND ticket.ticket_type <> 'after_sales'
          AND ticket.status = 'processing'
          AND ticket.last_reply_at IS NOT NULL
          AND NOT EXISTS (
              SELECT 1 FROM conversation_messages AS message
              WHERE message.conversation_id = conversation.id
                AND message.sender_type = 'buyer'
                AND message.visibility = 'buyer'
                AND message.created_at > ticket.last_reply_at
          )
    """)


def downgrade():
    # The corrected state is already supported by the preceding schema.
    pass
