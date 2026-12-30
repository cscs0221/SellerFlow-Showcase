"""Install pgvector and expose the current replenishment supply.

Revision ID: 20261203_02
Revises: 20261203_01
"""

from alembic import op

revision = "20261203_02"
down_revision = "20261203_01"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS vector")
    op.execute(
        """
        CREATE VIEW supply_events AS
        WITH latest_purchase_execution AS (
            SELECT DISTINCT ON (store_id, target_id)
                   store_id, target_id, status,
                   COALESCE(finished_at, updated_at) AS data_as_of
            FROM execution_records
            WHERE action_type = 'purchase_execute' AND target_type = 'purchase_order'
            ORDER BY store_id, target_id, updated_at DESC, id DESC
        ),
        receipts_by_product AS (
            SELECT r.shipment_id, l.product_id, SUM(l.received_qty) AS received_qty,
                   MAX(r.updated_at) AS data_as_of
            FROM fba_receipts AS r
            JOIN fba_receipt_lines AS l ON l.fba_receipt_id = r.id
            GROUP BY r.shipment_id, l.product_id
        ),
        shipment_supply AS (
            SELECT s.store_id, l.product_id, s.id AS shipment_id, l.id,
                   l.quantity, l.batch_no, s.eta_date,
                   GREATEST(s.updated_at, l.updated_at) AS data_as_of,
                   COALESCE(SUM(l.quantity) OVER (
                       PARTITION BY s.id, l.product_id
                       ORDER BY l.created_at, l.id
                       ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                   ), 0) AS earlier_shipped_qty
            FROM shipments AS s
            JOIN shipment_lines AS l ON l.shipment_id = s.id
            JOIN products AS p ON p.id = l.product_id AND p.store_id = s.store_id
            WHERE s.status IN ('shipped', 'in_transit', 'customs', 'delivered')
        ),
        latest_fba AS (
            SELECT DISTINCT ON (store_id, product_id, marketplace)
                   id, store_id, product_id, fulfillable_qty, data_as_of
            FROM fba_inventory_snapshots
            ORDER BY store_id, product_id, marketplace,
                     data_as_of DESC, version DESC, created_at DESC, id DESC
        )
        SELECT po.store_id, l.product_id,
               'purchase_pending'::varchar(32) AS source_type,
               l.id AS source_id, l.quantity - l.received_qty AS quantity,
               pl.expected_available_date AS available_date,
               GREATEST(po.updated_at, l.updated_at, e.data_as_of) AS data_as_of,
               ('purchase_pending:' || l.id)::varchar(160) AS dedup_key
        FROM purchase_order_lines AS l
        JOIN purchase_orders AS po ON po.id = l.purchase_order_id
        JOIN products AS p ON p.id = l.product_id AND p.store_id = po.store_id
        JOIN latest_purchase_execution AS e ON e.store_id = po.store_id
          AND e.target_id = po.id AND e.status = 'succeeded'
        LEFT JOIN purchase_plan_lines AS pl ON pl.plan_version_id = po.plan_version_id
          AND pl.product_id = l.product_id AND pl.supplier_id = po.supplier_id
          AND pl.supplier_quote_id = l.supplier_quote_id
        WHERE po.status IN ('confirmed', 'executing', 'partially_received')
          AND l.quantity > l.received_qty

        UNION ALL

        SELECT store_id, product_id, 'domestic_available'::varchar(32), id,
               available_qty, NULL::date, data_as_of,
               ('domestic_available:' || id)::varchar(160)
        FROM inventory_balances
        WHERE available_qty > 0

        UNION ALL

        SELECT l.store_id, l.product_id, 'shipment_in_transit'::varchar(32), l.id,
               remaining.quantity, l.eta_date, GREATEST(l.data_as_of, r.data_as_of),
               ('shipment_in_transit:' || l.id || ':' || COALESCE(l.batch_no, ''))::varchar(160)
        FROM shipment_supply AS l
        LEFT JOIN receipts_by_product AS r
          ON r.shipment_id = l.shipment_id AND r.product_id = l.product_id
        CROSS JOIN LATERAL (
            SELECT GREATEST(0, l.quantity - GREATEST(
                0, COALESCE(r.received_qty, 0) - l.earlier_shipped_qty
            ))::integer AS quantity
        ) AS remaining
        WHERE remaining.quantity > 0

        UNION ALL

        SELECT f.store_id, f.product_id, 'fba_fulfillable'::varchar(32), f.id,
               f.fulfillable_qty, (f.data_as_of AT TIME ZONE s.timezone)::date, f.data_as_of,
               ('fba_fulfillable:' || f.id)::varchar(160)
        FROM latest_fba AS f
        JOIN stores AS s ON s.id = f.store_id
        WHERE f.fulfillable_qty > 0
        """
    )


def downgrade() -> None:
    op.execute("DROP VIEW supply_events")
    # The extension can be shared by other schemas and predate this migration.
