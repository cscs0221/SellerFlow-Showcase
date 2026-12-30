"""Seed browser-only fixtures or expire the QA employee's test sessions."""

import json
import os
import sys
from datetime import timedelta
from pathlib import Path
from secrets import token_hex

import sqlalchemy as sa
from app.cli.seed_buyer_catalog import seed_catalog
from app.cli.seed_cup_catalog import CUPS, offers, seed_product
from app.core.database import get_session_factory
from app.models.accounts import BuyerAccount, EmployeeAccount, EmployeeStoreAuthorization, Store
from app.models.auth import AuthAttemptBucket, EmployeeSession
from app.models.conversations import Conversation, ConversationMessage
from app.models.catalog import Product
from app.services.auth_limits import clock
from app.services.passwords import hash_password

run_id = os.environ["SELLERFLOW_QA_RUN_ID"]
qa_name = f"sellerflow_auth_test_qa_{run_id}"
target = Path(os.environ["QA_ARTIFACTS"]) / "browser-input.json"

with get_session_factory().begin() as db:
    assert db.scalar(sa.text("SELECT current_database()")) == qa_name
    if sys.argv[1] == "seed":
        # API and browser runs share loopback. Start the browser phase with its
        # own registration budget after the API phase exercised rate limiting.
        db.execute(sa.delete(AuthAttemptBucket).where(AuthAttemptBucket.scope == "registration"))
        stores = [
            Store(
                name=f"QA US {run_id}",
                slug=f"qa-us-{run_id}",
                currency="USD",
                shipping_market="US",
                timezone="UTC",
            ),
            Store(
                name=f"QA Berlin {run_id}",
                slug=f"qa-de-{run_id}",
                currency="EUR",
                shipping_market="EU",
                timezone="UTC",
            ),
        ]
        db.add_all(stores)
        db.flush()
        seed_catalog(db, stores)
        cup = CUPS[0]
        for store in stores:
            for offer in offers(store, cup):
                seed_product(db, store, cup, clock(db), offer)
        fixtures = {
            "buyer": f"web_{run_id}_buyer",
            "password": "Sf9" + token_hex(7),
            "stores": [store.name for store in stores],
        }
        for item, role, is_first, grants in [
            ("first", "operations", True, stores[:1]),
            ("ops", "operations", False, stores),
            ("admin", "store_admin", False, stores[:1]),
        ]:
            username = f"web_{run_id}_{item}"
            email = username + "@example.invalid"
            account = EmployeeAccount(
                username=username,
                username_normalized=username,
                email=email,
                email_normalized=email,
                display_name=username,
                role=role,
                must_change_password=is_first,
                password_hash=hash_password(fixtures["password"]),
            )
            db.add(account)
            db.flush()
            db.add_all(
                EmployeeStoreAuthorization(
                    employee_account_id=account.id, store_id=s.id
                )
                for s in grants
            )
            fixtures[item] = username
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as handle:
            json.dump(fixtures, handle)
    elif sys.argv[1] == "archive":
        shop = db.scalar(sa.select(Store).filter_by(slug=f"qa-de-{run_id}"))
        assert shop
        db.execute(sa.update(Product).where(Product.store_id == shop.id,
            Product.internal_sku.in_(("SF-DEMO-SP100R", "SF-DEMO-CBL10", "SF-DEMO-SP300P"))
        ).values(status="archived"))
    elif sys.argv[1] == "guide":
        buyer = db.scalar(sa.select(BuyerAccount).filter_by(username=f"web_{run_id}_buyer"))
        assert buyer
        product = db.scalar(sa.select(Product).join(Store, Store.id == Product.store_id).where(
            Store.slug == f"qa-us-{run_id}", Product.internal_sku == "SF-DEMO-VK480",
        ))
        assert product
        now = clock(db)
        conversation = Conversation(
            buyer_account_id=buyer.id, conversation_type="ai_shopping", last_message_at=now,
        )
        db.add(conversation)
        db.flush()
        question = ConversationMessage(
            conversation_id=conversation.id, sender_type="buyer", sender_id=buyer.id,
            message_type="text", source="human", visibility="buyer",
            content="天气冷了，有没有推荐的保温杯？", created_at=now - timedelta(seconds=1),
        )
        db.add_all([question, ConversationMessage(
            conversation_id=conversation.id, sender_type="ai", message_type="text",
            source="ai_draft", visibility="buyer", content=(
                "可以看看 **480 mL 通勤保温杯**。[1]\n\n"
                "| 商品 | 用途 | 模拟库存 |\n| --- | --- | --- |\n| [480 mL 通勤保温杯](/buyer/products/example) | 通勤 | 132 |\n\n"
                "选购建议\n- 看容量\n- 核对库存\n可购 132 件"
            ),
            created_at=now, metadata_json={"guide_state": "succeeded", "market": "US", "guide_product_ids": [str(product.id)]},
        )])
        print(conversation.id)
    elif sys.argv[1] == "purchase-layout":
        from app.cli.seed_store_operations import seed_policies
        from app.cli.seed_supplier_quotes import seed_quotes
        from app.models.procurement import PurchasePlan, PurchasePlanVersion, ReplenishmentCalculation
        from app.services.ops_supply import supplement_plan_quote
        from app.services.shop_monitoring import run_store_monitoring

        store = db.scalar(sa.select(Store).filter_by(slug=f"qa-us-{run_id}"))
        product = db.scalar(sa.select(Product).filter_by(store_id=store.id, internal_sku="SF-DEMO-VK350"))
        actor = db.scalar(sa.select(EmployeeAccount).filter_by(username=f"web_{run_id}_ops"))
        now = clock(db)
        cups = db.scalars(sa.select(Product).where(
            Product.store_id == store.id, Product.internal_sku.in_(("SF-DEMO-VK350", "SF-DEMO-VK480")),
        )).all()
        seed_policies(db, store, cups, now)
        assert seed_quotes(db, store, now) > 0
        inputs = {"marketplace": "US", "safety_stock_qty": "64.00000000000000000000", "sales_sample_days": 14}
        calc = ReplenishmentCalculation(
            store_id=store.id, product_id=product.id, calculation_batch=run_id, calculation_at=now,
            data_as_of=now, formula_version="replenishment-v1", risk_level="urgent",
            inputs_snapshot=inputs, result_snapshot={"data_quality": "ready", "quantity_gap": 207},
        )
        plan = PurchasePlan(store_id=store.id, title="QA 通勤杯补货方案", created_by_employee_id=actor.id)
        db.add_all([calc, plan])
        db.flush()
        draft = PurchasePlanVersion(
            plan_id=plan.id, version_no=1, currency=store.currency, created_by_employee_id=actor.id, calculation_id=calc.id,
            parameter_snapshot={**inputs, "quote_required": True, "quantity_gap": 207},
        )
        db.add(draft)
        db.flush()
        plan.current_version_id = draft.id
        db.flush()
        assert supplement_plan_quote(db, store, plan.id, now)
        run_store_monitoring(db, store)
        print(plan.id)
    elif sys.argv[1] == "buyer-idle":
        from app.models.auth import BuyerSession
        buyer = db.scalar(sa.select(BuyerAccount).filter_by(username=f"web_{run_id}_buyer"))
        current = db.scalar(sa.select(BuyerSession).filter_by(buyer_account_id=buyer.id, revoked_at=None)
                            .order_by(BuyerSession.created_at.desc()).limit(1))
        current.expires_at = clock(db) + timedelta(seconds=4)
    elif sys.argv[1] == "expire":
        employee = db.scalar(
            sa.select(EmployeeAccount.id).filter_by(username=f"web_{run_id}_first")
        )
        assert employee
        now = clock(db)
        result = db.execute(
            sa.update(EmployeeSession)
            .where(EmployeeSession.employee_account_id == employee)
            .values(
                created_at=now - timedelta(hours=9), expires_at=now - timedelta(hours=1)
            )
        )
        assert result.rowcount == 1
    else:
        raise SystemExit("Unsupported browser fixture operation")
