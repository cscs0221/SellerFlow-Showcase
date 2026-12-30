"""Create a standalone interview demo once, in a single database transaction."""

import json
import os
from pathlib import Path
from uuid import UUID, uuid4

import sqlalchemy as sa

from app.cli.seed_cup_catalog import seed_cups
from app.cli.seed_store_operations import seed_operating_data
from app.cli.seed_supplier_quotes import seed_quotes
from app.core.database import database_url, get_session_factory
from app.models.accounts import BuyerAccount, EmployeeAccount, EmployeeStoreAuthorization, Store
from app.models.catalog import Product
from app.models.commerce import SalesOrder
from app.services import buyer_checkout, buyer_shipping
from app.services.auth_limits import clock
from app.services.passwords import hash_password

ADDRESS = {"name": "Demo Buyer", "phone": "5550110", "line1": "10 Demo Road",
           "city": "Demo City", "state": "CA", "postal_code": "00001", "country": "US"}


def seed(db, accounts):
    db.execute(sa.text("SELECT pg_advisory_xact_lock(53108742)"))
    if db.scalar(sa.select(Store.id).filter_by(slug="showcase-us")):
        print("沿用本地演示数据。")
        return
    if any(db.scalar(sa.select(model.id).limit(1)) for model in (Store, BuyerAccount, EmployeeAccount)):
        raise SystemExit("仅支持初始化空白演示库，请检查连接。")
    stores = [
        Store(name="日用精选 · 美国店", slug="showcase-us", shipping_market="US",
              currency="USD", timezone="America/Los_Angeles"),
        Store(name="日用精选 · 欧洲店", slug="showcase-eu", shipping_market="EU",
              currency="EUR", timezone="Europe/Berlin"),
    ]
    db.add_all(stores)
    db.flush()
    for name, role, display in (("ops", "operations", "运营"), ("admin", "store_admin", "店铺管理员")):
        email = name + "@example.invalid"
        user = EmployeeAccount(username=name, username_normalized=name, email=email,
                               email_normalized=email, display_name=display, role=role,
                               must_change_password=False, password_hash=hash_password(accounts[name]))
        db.add(user)
        db.flush()
        db.add_all(EmployeeStoreAuthorization(employee_account_id=user.id, store_id=s.id) for s in stores)

    buyer = BuyerAccount(username="buyer", username_normalized="buyer", display_name="演示买家",
                         email="buyer@example.invalid", email_normalized="buyer@example.invalid",
                         password_hash=hash_password(accounts["buyer"]))
    db.add(buyer)
    db.flush()
    buyer_shipping.add_address(db, buyer.id, ADDRESS)
    seed_cups(db, stores, with_vectors=False)
    for store in stores:
        seed_operating_data(db, store)
        seed_quotes(db, store, clock(db))
    for sku in ("CM360", "VK350"):
        product = db.scalars(sa.select(Product).filter_by(
            store_id=stores[0].id, internal_sku="SF-DEMO-" + sku)).one()
        quote = buyer_checkout.guide_quote(db, buyer, product.id, 1, uuid4())
        checkout = buyer_checkout.create_checkout_from_cart(db, buyer, quote, [], ADDRESS, str(uuid4()))
        buyer_checkout.pay(db, buyer, UUID(checkout["checkout_id"]), "USD")
        # Only shipped/completed orders are eligible for after-sales applications.
        db.get_one(SalesOrder, UUID(checkout["orders"][0]["order_id"])).status = "completed"
        buyer_checkout.update_checkout_state(db, buyer_checkout.own_checkout(db, buyer, UUID(checkout["checkout_id"])))
    print("已创建两家店铺、商品资料、库存、销量、供应商报价和两笔可申请售后的模拟订单。")


if __name__ == "__main__":
    target = database_url()
    if (os.getenv("SELLERFLOW_DEMO") != "1" or target.host != "127.0.0.1"
            or target.port != 55438 or target.database != "sellerflow_demo"):
        raise SystemExit("请使用项目根目录的演示启动脚本。")
    with get_session_factory().begin() as session:
        seed(session, json.loads(Path(os.environ["SELLERFLOW_DEMO_ACCOUNTS"]).read_text()))
