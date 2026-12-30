from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

import pytest
import sqlalchemy as sa
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy.exc import IntegrityError

from app.models import Base

NOW = datetime(2026, 12, 3, 12, 0, tzinfo=UTC)


def insert(connection, table_name, **values):
    table = Base.metadata.tables[table_name]
    return connection.execute(
        table.insert().values(values).returning(table.c.id)
    ).scalar_one()


def rejected(connection, table_name, **values):
    with pytest.raises(IntegrityError), connection.begin_nested():
        insert(connection, table_name, **values)


def create_store(connection):
    return insert(
        connection,
        "stores",
        name="Database test shop",
        slug=str(uuid4()),
        currency="USD",
        timezone="UTC",
    )


def actor(connection, kind="employee_accounts"):
    name = uuid4().hex[:16]
    values = {
        "username": name,
        "username_normalized": name,
        "email": name + "@example.invalid",
        "email_normalized": name + "@example.invalid",
        "password_hash": "rollback-test-placeholder",
        "display_name": "Database test",
    }
    if kind == "employee_accounts":
        values["role"] = "operations"
    return insert(connection, kind, **values)


def product(connection, store_id):
    category = insert(
        connection,
        "product_categories",
        code=str(uuid4()),
        name="Database test",
        path="/db-test/",
    )
    return insert(
        connection,
        "products",
        store_id=store_id,
        category_id=category,
        internal_sku="DB-TEST",
        title="Database test product",
        currency="USD",
        price_amount=Decimal("12.345678"),
    )


def test_live_catalog_matches_the_orm_and_migration(connection):
    inspector = sa.inspect(connection)
    models = Base.metadata.tables
    assert len(models) == 57
    assert set(inspector.get_table_names(schema="public")) == {
        *models,
        "alembic_version",
    }
    assert set(inspector.get_view_names(schema="public")) == {"supply_events"}
    columns = inspector.get_columns("supply_events", schema="public")
    assert [
        (col["name"], col["type"].compile(dialect=connection.dialect))
        for col in columns
    ] == [
        ("store_id", "UUID"),
        ("product_id", "UUID"),
        ("source_type", "VARCHAR(32)"),
        ("source_id", "UUID"),
        ("quantity", "INTEGER"),
        ("available_date", "DATE"),
        ("data_as_of", "TIMESTAMP WITH TIME ZONE"),
        ("dedup_key", "VARCHAR(160)"),
    ]
    cfg = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    assert MigrationContext.configure(connection).get_current_heads() == tuple(
        ScriptDirectory.from_config(cfg).get_heads()
    )
    assert connection.scalar(sa.text("SHOW timezone")) == "UTC"
    assert connection.scalar(
        sa.text("SELECT extversion FROM pg_extension WHERE extname = 'vector'")
    )
    format_name = connection.dialect.identifier_preparer.format_constraint

    for name, model in models.items():
        reflected = {
            col["name"]: col for col in inspector.get_columns(name, schema="public")
        }
        assert set(reflected) == set(model.c.keys()), name
        for column in model.c:
            actual = reflected[column.name]
            assert actual["nullable"] == column.nullable, (name, column.name)
            assert actual["type"].compile(
                dialect=connection.dialect
            ) == column.type.compile(dialect=connection.dialect), (name, column.name)
            assert (actual["default"] is not None) == (
                column.server_default is not None
            ), (name, column.name)

        actual_constraints = {
            item["name"]
            for item in (
                inspector.get_pk_constraint(name, schema="public"),
                *inspector.get_foreign_keys(name, schema="public"),
                *inspector.get_check_constraints(name, schema="public"),
                *inspector.get_unique_constraints(name, schema="public"),
            )
        }
        assert actual_constraints == {
            format_name(item).strip('"') for item in model.constraints
        }, name
        assert all(
            item["options"].get("ondelete") in {"RESTRICT", "CASCADE"}
            for item in inspector.get_foreign_keys(name, schema="public")
        ), name

        actual_indexes = {
            item["name"]: item
            for item in inspector.get_indexes(name, schema="public")
            if not item.get("duplicates_constraint")
        }
        assert set(actual_indexes) == {
            format_name(index).strip('"') for index in model.indexes
        }, name
        for index in model.indexes:
            actual = actual_indexes[format_name(index).strip('"')]
            assert actual["unique"] == index.unique, (name, index.name)
            assert bool(actual.get("dialect_options", {}).get("postgresql_where")) == (
                index.dialect_options["postgresql"].get("where") is not None
            ), (name, index.name)


def test_shop_and_buyer_ownership_and_inventory_balance(connection):
    shop = create_store(connection)
    other_shop = create_store(connection)
    sku = product(connection, shop)
    buyer = actor(connection, "buyer_accounts")
    other_buyer = actor(connection, "buyer_accounts")

    purchase = insert(
        connection,
        "checkouts",
        buyer_account_id=buyer,
        shipping_address={"example": True},
        idempotency_key=str(uuid4()),
    )
    rejected(
        connection,
        "sales_orders",
        checkout_id=purchase,
        store_id=shop,
        buyer_account_id=other_buyer,
        order_no="DBTEST-" + uuid4().hex[:16],
        currency="USD",
        subtotal=2,
        total_amount=2,
        shipping_address={"example": True},
        idempotency_key=str(uuid4()),
    )
    sale = {
        "product_id": sku,
        "marketplace": "amazon_us",
        "stat_date": NOW.date(),
        "units_sold": 10,
        "source": "demo",
        "data_as_of": NOW,
    }
    rejected(connection, "daily_sales", store_id=other_shop, **sale)
    insert(connection, "daily_sales", store_id=shop, **sale)
    rejected(connection, "daily_sales", store_id=shop, **sale)
    rejected(
        connection,
        "inventory_balances",
        store_id=shop,
        product_id=sku,
        on_hand_qty=11,
        reserved_qty=2,
        available_qty=8,
        source="demo",
        data_as_of=NOW,
    )
    price = connection.scalar(
        sa.select(Base.metadata.tables["products"].c.price_amount).filter_by(id=sku)
    )
    assert price == Decimal("12.345678")


def test_confirmation_and_pre_embedding_chunk_deduplication(connection):
    shop = create_store(connection)
    employee = actor(connection)
    target_id = uuid4()
    values = {
        "store_id": shop,
        "action_type": "over_receipt",
        "target_type": "purchase_receipt",
        "target_id": target_id,
        "actor_employee_id": employee,
        "snapshot": {},
    }
    insert(
        connection,
        "operation_confirmations",
        **values,
        decision="confirmed",
        confirmation_no=uuid4().hex,
        idempotency_key=str(uuid4()),
    )
    rejected(
        connection,
        "operation_confirmations",
        **values,
        decision="confirmed",
        confirmation_no=uuid4().hex,
        idempotency_key=str(uuid4()),
    )
    insert(
        connection,
        "operation_confirmations",
        **values,
        decision="cancelled",
        confirmation_no=uuid4().hex,
        idempotency_key=str(uuid4()),
    )

    document = insert(
        connection,
        "knowledge_documents",
        store_id=shop,
        title="DB test document",
        doc_type="faq",
        source_type="demo",
        version="v1",
        visibility="internal",
    )
    chunk = {
        "document_id": document,
        "store_id": shop,
        "chunk_index": 0,
        "content": "Test",
        "visibility": "internal",
    }
    insert(connection, "knowledge_chunks", **chunk)
    rejected(connection, "knowledge_chunks", **chunk)


def test_supply_view_separates_purchase_inventory_and_fba_phases(connection):
    shop = create_store(connection)
    employee = actor(connection)
    sku = product(connection, shop)
    insert(
        connection,
        "inventory_balances",
        store_id=shop,
        product_id=sku,
        on_hand_qty=20,
        reserved_qty=4,
        available_qty=16,
        source="demo",
        data_as_of=NOW,
    )
    supplier = insert(connection, "suppliers", store_id=shop, name="DB test supplier")
    supplier_product = insert(
        connection,
        "supplier_products",
        store_id=shop,
        supplier_id=supplier,
        product_id=sku,
    )
    quote = insert(
        connection,
        "supplier_quotes",
        store_id=shop,
        supplier_product_id=supplier_product,
        currency="USD",
        unit_price=2,
        moq=1,
        carton_qty=1,
        lead_time_days=2,
        valid_from=date(2026, 12, 1),
        valid_to=date(2026, 12, 31),
        source="manual",
    )
    plan = insert(
        connection,
        "purchase_plans",
        store_id=shop,
        title="DB test plan",
        created_by_employee_id=employee,
    )
    version = insert(
        connection,
        "purchase_plan_versions",
        plan_id=plan,
        version_no=1,
        parameter_snapshot={},
        currency="USD",
        created_by_employee_id=employee,
    )
    insert(
        connection,
        "purchase_plan_lines",
        plan_version_id=version,
        product_id=sku,
        supplier_id=supplier,
        supplier_quote_id=quote,
        quantity=100,
        unit_price=2,
        amount=200,
        currency="USD",
        moq=1,
        carton_qty=1,
        expected_available_date=date(2026, 12, 31),
    )
    confirmation = insert(
        connection,
        "operation_confirmations",
        store_id=shop,
        action_type="purchase_plan",
        target_type="purchase_plan",
        target_id=plan,
        target_version_id=version,
        actor_employee_id=employee,
        decision="confirmed",
        confirmation_no=uuid4().hex,
        idempotency_key=str(uuid4()),
        snapshot={},
    )
    order = insert(
        connection,
        "purchase_orders",
        store_id=shop,
        plan_version_id=version,
        supplier_id=supplier,
        purchase_no=uuid4().hex,
        currency="USD",
        total_amount=200,
        confirmation_id=confirmation,
        idempotency_key=str(uuid4()),
    )
    insert(
        connection,
        "purchase_order_lines",
        purchase_order_id=order,
        product_id=sku,
        supplier_quote_id=quote,
        quantity=100,
        received_qty=30,
        unit_price=2,
        amount=200,
        currency="USD",
    )
    shipment = insert(
        connection,
        "shipments",
        store_id=shop,
        shipment_no=uuid4().hex,
        purchase_order_id=order,
        status="delivered",
        source="demo",
    )
    insert(
        connection, "shipment_lines", shipment_id=shipment, product_id=sku, quantity=15
    )
    insert(
        connection, "shipment_lines", shipment_id=shipment, product_id=sku, quantity=5
    )

    def supply():
        rows = connection.execute(
            sa.text(
                """
            SELECT source_type, SUM(quantity) AS quantity
            FROM supply_events WHERE store_id = :store GROUP BY source_type
            """
            ),
            {"store": shop},
        )
        return dict(rows.tuples().all())

    assert supply() == {"domestic_available": 16, "shipment_in_transit": 20}

    insert(
        connection,
        "execution_records",
        store_id=shop,
        action_type="purchase_execute",
        target_type="purchase_order",
        target_id=order,
        status="succeeded",
        request_id=uuid4().hex,
        idempotency_key=str(uuid4()),
        finished_at=NOW,
    )
    receipt = insert(
        connection,
        "fba_receipts",
        store_id=shop,
        shipment_id=shipment,
        receipt_no=uuid4().hex,
        received_at=NOW,
        source="demo",
    )
    insert(
        connection,
        "fba_receipt_lines",
        fba_receipt_id=receipt,
        product_id=sku,
        received_qty=17,
    )
    insert(
        connection,
        "fba_inventory_snapshots",
        store_id=shop,
        product_id=sku,
        marketplace="amazon_us",
        fulfillable_qty=30,
        source="demo",
        data_as_of=datetime(2026, 12, 2, tzinfo=UTC),
    )
    insert(
        connection,
        "fba_inventory_snapshots",
        store_id=shop,
        product_id=sku,
        marketplace="amazon_us",
        fulfillable_qty=45,
        source="demo",
        data_as_of=NOW,
    )
    assert supply() == {
        "purchase_pending": 70,
        "domestic_available": 16,
        "shipment_in_transit": 3,
        "fba_fulfillable": 45,
    }
    shipments = Base.metadata.tables["shipments"]
    connection.execute(
        shipments.update()
        .where(shipments.c.id == shipment)
        .values(status="fba_received")
    )
    assert "shipment_in_transit" not in supply()
    assert supply()["fba_fulfillable"] == 45
