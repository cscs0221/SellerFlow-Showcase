"""Tiny ephemeral dataset for the explicit, offline MCP demo."""

from contextlib import contextmanager
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.orm import Session

from app.services.buyer_tools import BuyerReads


@contextmanager
def demo_reads(*, with_chat=False, passages=()):
    engine = sa.create_engine("sqlite://")
    try:
        with Session(engine) as db:
            sql = db.connection().exec_driver_sql
            shop, other, category, cup, mug, order, case, buyer, stranger = (
                UUID(int=i).hex for i in range(1, 10)
            )
            sql("CREATE TABLE stores(id, name, shipping_market, status)")
            sql("INSERT INTO stores VALUES (?, '演示店', 'EU', 'active'), (?, '美区店', 'US', 'active')",
                (shop, other))
            sql("CREATE TABLE product_categories(id, name, status)")
            sql("INSERT INTO product_categories VALUES (?, '水杯', 'active')", (category,))
            sql("CREATE TABLE products(id, store_id, category_id, title, internal_sku, price_amount, currency, status)")
            sql("INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
                (cup, shop, category, "450 mL 双层玻璃杯", "DG450", 18.5, "EUR", "active"),
                (mug, shop, category, "350 mL 通勤杯", "VK350", 20, "EUR", "active"),
                (UUID(int=10).hex, other, category, "美区玻璃杯", "US450", 19, "USD", "active"),
                (UUID(int=11).hex, shop, category, "下架玻璃杯", "DG300", 17, "EUR", "inactive"),
            ])
            sql("CREATE TABLE fba_inventory_snapshots(id, product_id, store_id, fulfillable_qty, data_as_of, version)")
            sql("INSERT INTO fba_inventory_snapshots VALUES (?, ?, ?, ?, ?, ?)", [
                (UUID(int=12).hex, cup, shop, 0, "2020-01-01", 1),
                (UUID(int=13).hex, cup, shop, 12, "2020-01-01", 2),
                (UUID(int=14).hex, cup, shop, 0, "2099-01-01", 3),
                (UUID(int=15).hex, mug, shop, 0, "2020-01-01", 1),
            ])
            sql("CREATE TABLE sales_orders(id, buyer_account_id, store_id, order_no, status, simulated)")
            sql("INSERT INTO sales_orders VALUES (?, ?, ?, ?, ?, 1)", [
                (order, buyer, shop, "SF-DEMO-001", "after_sales"),
                (UUID(int=16).hex, stranger, shop, "SF-DEMO-002", "shipped"),
                (UUID(int=17).hex, buyer, shop, "SF-DEMO-003", "completed"),
            ])
            sql("CREATE TABLE service_tickets(id, buyer_account_id, store_id, sales_order_id, ticket_type, status, updated_at)")
            sql("INSERT INTO service_tickets VALUES (?, ?, ?, ?, 'after_sales', 'processing', '2020-02-01')",
                (case, buyer, shop, order))
            sql("CREATE TABLE return_records(id, ticket_id, status, created_at)")
            sql("CREATE TABLE refund_records(id, ticket_id, status, created_at)")
            sql("INSERT INTO refund_records VALUES (?, ?, 'pending', '2020-02-02')", (UUID(int=18).hex, case))
            if with_chat:
                db.connection().connection.driver_connection.create_function("strpos", 2, lambda s, t: s.find(t) + 1)
                sql("CREATE TABLE conversation_messages(id, conversation_id, metadata, sender_type, visibility, created_at)")
                sql("CREATE TABLE knowledge_documents(id, product_id, store_id, title, version, visibility, status, "
                    "doc_type, effective_from, effective_to)")
                sql("CREATE TABLE knowledge_chunks(id, document_id, store_id, content, visibility, embedding, embedding_version)")
                doc = UUID(int=19).hex
                sql("INSERT INTO knowledge_documents VALUES (?, ?, ?, '玻璃杯', 'v1', 'public', 'active', 'faq', NULL, NULL)",
                    (doc, cup, shop))
                sql("INSERT INTO knowledge_chunks VALUES (?, ?, ?, '玻璃杯清洗说明', 'public', NULL, NULL)",
                    (UUID(int=20).hex, doc, shop))
                for i, (sku, title, paragraphs) in enumerate(passages, 100):
                    doc = UUID(int=i).hex
                    sql("INSERT INTO knowledge_documents VALUES (?, ?, ?, ?, 'v1', 'public', 'active', 'faq', NULL, NULL)",
                        (doc, sku.hex, shop, title))
                    for j, paragraph in enumerate(paragraphs):
                        sql("INSERT INTO knowledge_chunks VALUES (?, ?, ?, ?, 'public', NULL, NULL)",
                            (UUID(int=i * 100 + j).hex, doc, shop, title + "\n" + paragraph))
            sql("PRAGMA query_only = ON")
            yield BuyerReads(db, UUID(buyer), "EU")
    finally:
        engine.dispose()
