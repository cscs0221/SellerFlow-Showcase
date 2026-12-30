"""Verify the five operations pages against real records in the disposable QA DB."""

from datetime import timedelta
from uuid import UUID, uuid4

import sqlalchemy as sa
from app.cli.seed_buyer_catalog import seed_catalog
from app.models.accounts import Store
from app.models.catalog import Product, ProductContentVersion
from app.models.commerce import DailySale, FbaInventorySnapshot
from app.models.logistics import FbaReceipt, LogisticsEvent, Shipment, ShipmentLine
from app.models.procurement import PurchasePlan, PurchasePlanVersion
from app.services.auth_limits import clock
from test_auth import make_employee
from test_auth_http import bearer, data, evidence, login, qa

BASE = "/api/v1/ops"


def test_operations_reads_return_shop_scoped_data_and_honest_empty_pages(qa):
    http, factory, _ = qa
    staff, username, (us, eu) = make_employee(factory, shop_count=2)
    _, admin, _ = make_employee(factory, role="store_admin")
    with factory.begin() as db:
        seed_catalog(db, [db.get_one(Store, us), db.get_one(Store, eu)])
        product = db.scalar(sa.select(Product).filter_by(store_id=eu).order_by(Product.internal_sku))
        absent_content = db.scalar(sa.select(Product).filter_by(store_id=us).order_by(Product.internal_sku))
        now = clock(db)
        db.add_all([
            ProductContentVersion(
                product_id=product.id, version_no=1, content={"test": "EU"}, status="active",
                source="manual", created_by_employee_id=staff,
            ),
            DailySale(store_id=eu, product_id=product.id, marketplace="DE", stat_date=now.date(),
                      units_sold=4, source="imported", data_as_of=now),
            FbaInventorySnapshot(store_id=eu, product_id=product.id, marketplace="DEMO",
                                 fulfillable_qty=1, source="demo", data_as_of=now - timedelta(days=1)),
        ])
        plan = PurchasePlan(
            store_id=eu, title="QA restock", status="pending_confirmation", created_by_employee_id=staff,
        )
        shipment = Shipment(
            store_id=eu, shipment_no=f"QA-{uuid4().hex[:20]}", status="exception", source="manual",
        )
        db.add_all([plan, shipment])
        db.flush()
        version = PurchasePlanVersion(
            plan_id=plan.id, version_no=1, status="pending_confirmation", parameter_snapshot={},
            currency="EUR", created_by_employee_id=staff,
        )
        db.add_all([
            version,
            ShipmentLine(shipment_id=shipment.id, product_id=product.id, quantity=9),
            LogisticsEvent(shipment_id=shipment.id, event_type="exception", source="manual",
                           occurred_at=now, dedup_key=str(uuid4())),
            LogisticsEvent(shipment_id=shipment.id, event_type="departure", source="demo",
                           occurred_at=now - timedelta(days=1), quantity=9, dedup_key=str(uuid4())),
            FbaReceipt(shipment_id=shipment.id, store_id=eu, receipt_no=f"QA-FBA-{uuid4().hex[:20]}",
                       received_at=now, source="demo", status="discrepancy", total_received_qty=8, difference_qty=-1),
        ])
        db.flush()
        plan.current_version_id = version.id
        product_id, us_product_id = str(product.id), str(absent_content.id)
        sku = product.internal_sku
        plan_id, shipment_id, shipment_no = str(plan.id), str(shipment.id), shipment.shipment_no

    headers = bearer(data(login(http, "employee", username))["access_token"])

    def get(path, params=None):
        return http.get(BASE + path, headers=headers, params=params)

    def select(store):
        data(http.post("/api/v1/employee/session/store", headers=headers, json={"store_id": str(store)}))

    data(http.get(f"{BASE}/workbench"), 401, "AUTH_REQUIRED")
    data(get("/products"), 403, "FORBIDDEN")
    admin_headers = bearer(data(login(http, "employee", admin))["access_token"])
    data(http.get(f"{BASE}/products", headers=admin_headers))
    data(http.get(f"{BASE}/workbench", headers=admin_headers), 403, "FORBIDDEN")

    select(eu)
    page = data(get("/products", {"page_size": 1}))
    assert page["total"] == 3 and len(page["items"]) == 1 and page["items"][0]["store"]["id"] == str(eu)
    assert data(get("/products", {"keyword": sku.lower()}))["items"][0]["id"] == product_id
    assert data(get(f"/products/{product_id}/content"))["content"] == {"test": "EU"}
    data(get(f"/products/{us_product_id}/content"), 404, "NOT_FOUND")
    stocks = data(get("/fba-inventory", {"product_id": product_id}))["items"]
    assert len(stocks) == 1 and stocks[0]["fulfillable_qty"] > 1
    assert data(get("/daily-sales", {"from": str(now.date()), "to": str(now.date())}))["items"][0]["units_sold"] == 4
    assert data(get("/daily-sales", {"to": str(now.date() - timedelta(days=1))}))["total"] == 0

    for path in ("/inventory/balances", "/replenishment/alerts", "/replenishment/rules", "/purchase-orders"):
        assert data(get(path))["items"] == []
    assert data(get(f"/replenishment/calculations/{product_id}"))["items"] == []
    tasks = data(get("/workbench"))["todos"]
    assert {task["target_id"] for task in tasks} == {plan_id, shipment_id}
    version = data(get("/purchase-plans", {"status": "pending_confirmation"}))["items"][0]["current_version"]
    assert version["version_no"] == 1
    assert data(get(f"/purchase-plans/{plan_id}"))["versions"][0] == version
    shipment_row = data(get("/shipments", {"keyword": shipment_no.lower()}))["items"][0]
    shipment_record = data(get(f"/shipments/{shipment_id}"))
    for item in (shipment_row, shipment_record):
        assert item["planned_qty"] == item["shipped_qty"] == 9
        assert item["fba_received_qty"] == 8 and item["difference_qty"] == -1
    assert shipment_record["lines"][0]["product_id"] == product_id
    events = data(get(f"/shipments/{shipment_id}/timeline"))["events"]
    assert [item["event_type"] for item in events] == ["departure", "exception"]

    with factory.begin() as db:
        db.scalar(sa.select(Product).where(Product.internal_sku == sku, Product.store_id == eu)).status = "archived"
    assert data(get("/products"))["total"] == 2
    assert data(get("/products", {"keyword": sku}))["items"] == []
    assert data(get("/products", {"status": "archived"}))["items"][0]["id"] == product_id
    assert all(row["product_id"] != product_id for row in data(get("/fba-inventory"))["items"])
    assert data(get("/fba-inventory", {"product_id": product_id}))["items"]
    assert data(get(f"/products/{product_id}/content"))["content"] == {"test": "EU"}

    select(us)
    for path in (f"/products/{product_id}/content", f"/shipments/{shipment_id}", f"/purchase-plans/{plan_id}"):
        data(get(path), 404, "NOT_FOUND")
    assert data(get(f"/products/{us_product_id}/content"))["version"] is None
    assert data(get("/workbench"))["todos"] == []
    assert data(get("/shipments"))["total"] == 0
    assert data(get("/purchase-plans"))["total"] == 0
    evidence("OPS-HTTP-01", first_shop=str(eu), second_shop=str(us))


def test_procurement_assistant_preserves_history_and_isolates_store_access(qa):
    from time import monotonic, sleep

    http, factory, _ = qa
    staff, name, (shop, other_shop) = make_employee(factory, shop_count=2)
    with factory.begin() as db:
        stores = [db.get_one(Store, id_) for id_ in (shop, other_shop)]
        seed_catalog(db, stores)
        local = db.scalar(sa.select(Product).filter_by(store_id=shop).order_by(Product.internal_sku))
        foreign = db.scalar(sa.select(Product).filter_by(store_id=other_shop).order_by(Product.internal_sku))
        plan = PurchasePlan(store_id=shop, title="本店采购方案", status="pending_confirmation", created_by_employee_id=staff)
        db.add(plan)
        db.flush()
        sku, foreign_sku, plan_id = local.internal_sku, foreign.internal_sku, str(plan.id)

    auth = bearer(data(login(http, "employee", name))["access_token"])
    path = BASE + "/procurement-assistant/conversations"
    store_path = "/api/v1/employee/session/store"

    def ask(room, question, key):
        reply = data(http.post(f"{path}/{room}/messages", headers=auth,
                               json={"client_message_id": key, "content": question}), 202)["assistant_message_id"]
        deadline = monotonic() + 5
        while monotonic() < deadline:
            messages = data(http.get(f"{path}/{room}/messages", headers=auth))["items"]
            match = next((item for item in messages if item["id"] == reply), None)
            if match and match["status"] != "running":
                return match
            sleep(0.1)
        raise AssertionError("The procurement reply did not finish")

    data(http.post(store_path, headers=auth, json={"store_id": str(shop)}))
    room = str(uuid4())
    data(http.post(path, headers=auth, json={"thread_id": room}), 201)
    data(http.post(path, headers=auth, json={"thread_id": room}), 201)
    key = str(uuid4())
    question = "查看 " + sku + " 的库存"
    reply = ask(room, question, key)
    assert reply["status"] == "succeeded" and sku in reply["text"] and "演示可履约库存" in reply["text"]
    assert reply["sources"][0]["kind"] == "inventory"
    assert ask(room, question, key)["id"] == reply["id"]
    assert foreign_sku not in reply["text"]
    assert "没有找到" in ask(room, "查看 " + foreign_sku + " 的库存", str(uuid4()))["text"]
    items = data(http.get(f"{path}/{room}/messages", headers=auth))["items"]
    assert len(items) == 4 and items[0]["text"] == question

    linked = str(uuid4())
    data(http.post(path, headers=auth, json={"thread_id": linked, "kind": "plan", "target_id": plan_id}), 201)
    response = ask(linked, "解释当前采购方案", str(uuid4()))
    assert "本店采购方案" in response["text"] and response["sources"][0]["id"] == plan_id
    assert "采购确认和执行由运营" in ask(linked, "帮我确认采购", str(uuid4()))["text"]
    assert data(http.get(path, headers=auth))["items"][0]["id"] == room
    data(http.post(store_path, headers=auth, json={"store_id": str(other_shop)}))
    data(http.get(f"{path}/{room}/messages", headers=auth), 404, "NOT_FOUND")
    data(http.post(path, headers=auth, json={"thread_id": str(uuid4()), "kind": "plan", "target_id": plan_id}), 404, "NOT_FOUND")


def test_operations_listing_scan_and_store_policy_workflows(qa):
    from app.models.accounts import EmployeeStoreAuthorization
    from app.models.catalog import Supplier, SupplierProduct, SupplierQuote
    from app.models.commerce import SalesOrder, SalesOrderItem
    from app.models.procurement import PurchaseOrder, PurchasePlan, PurchasePlanLine, ReplenishmentAlert
    from app.services.ops_supply import supplement_plan_quote
    from app.services.shop_monitoring import run_store_monitoring
    from test_buyer_flows_http import ADDR, API, buyer_login, write

    http, factory, run = qa
    operator_id, username, (us, other) = make_employee(factory, shop_count=2)
    admin_id, admin_name, _ = make_employee(factory, role="store_admin")
    with factory.begin() as db:
        shop = db.get_one(Store, us)
        shop.shipping_market = "US"
        seed_catalog(db, [shop, db.get_one(Store, other)])
        other_product = str(db.scalar(sa.select(Product.id).filter_by(store_id=other).limit(1)))
        unbound = str(db.scalar(sa.select(Product.id).filter_by(store_id=us).limit(1)))
        db.add(EmployeeStoreAuthorization(employee_account_id=admin_id, store_id=us))
    ops = bearer(data(login(http, "employee", username))["access_token"])
    admin = bearer(data(login(http, "employee", admin_name))["access_token"])
    for headers in (ops, admin):
        data(http.post("/api/v1/employee/session/store", headers=headers, json={"store_id": str(us)}))

    categories = data(http.get(BASE + "/products/categories", headers=ops))["items"]
    from io import BytesIO
    from PIL import Image

    picture = BytesIO()
    Image.new("RGB", (8, 8), "white").save(picture, format="PNG")
    image_route = BASE + "/products/images"
    data(http.post(image_route, headers=admin, content=picture.getvalue()), 403, "FORBIDDEN")
    data(http.post(image_route, headers=ops, content=b"<svg></svg>"), 422, "VALIDATION_ERROR")
    image = data(http.post(image_route, headers=ops, content=picture.getvalue()), 201)
    data(http.get(image["url"]), 404, "NOT_FOUND")
    listing = {"title": "400 mL QA 马克杯", "internal_sku": "NEW-" + run,
               "category_id": categories[0]["id"], "price_amount": "19.90", "description": "陶瓷杯", "image_id": image["id"]}
    data(write(http, "POST", "/ops/products", admin, listing), 403, "FORBIDDEN")
    key = str(uuid4())
    result = data(write(http, "POST", "/ops/products", ops, listing, key), 201)
    assert data(write(http, "POST", "/ops/products", ops, listing, key), 201) == result
    product = result["id"]
    product_id = UUID(product)
    public_path = "/api/v1/buyer/products/" + product
    assert data(http.get(public_path))["image_url"] == image["url"]
    response = http.get(image["url"])
    assert response.status_code == 200 and response.headers["Content-Type"] == "image/webp"
    editor = "/ops/products/" + product
    details = data(http.get("/api/v1" + editor, headers=ops))
    assert details["content"]["description"] == "陶瓷杯" and details["version"] == 1
    edited = {"expected_updated_at": details["updated_at"], "title": listing["title"],
              "description": "白色陶瓷杯，适合办公桌。", "specifications": "容量 400 mL",
              "usage": "建议手洗", "faq": "适用范围：日常饮水"}
    data(write(http, "PATCH", editor, admin, edited), 403, "FORBIDDEN")
    assert data(write(http, "PATCH", editor, ops, edited))["version"] == 2
    data(write(http, "PATCH", editor, ops, edited), 409, "VERSION_CONFLICT")
    buyer = data(http.get(public_path))
    assert buyer["title"] == listing["title"] and buyer["description"] == edited["description"]
    assert buyer["specifications"] == edited["specifications"] and buyer["image_url"] == image["url"]
    state = editor + "/status"
    assert data(write(http, "PATCH", state, ops, {"status": "inactive"}))["status"] == "inactive"
    data(http.get(public_path), 404, "NOT_FOUND")
    assert data(write(http, "PATCH", state, ops, {"status": "active"}))["status"] == "active"
    data(http.get(public_path))

    scan = {"scope": "product", "product_id": product}
    first = data(write(http, "POST", "/ops/replenishment/scan", ops, scan))
    assert first["incomplete"] == first["processed"] == 1
    progress = BASE + "/replenishment/scans/" + first["batch_id"]
    assert data(http.get(progress, headers=ops)) == first
    calc_path = BASE + "/replenishment/calculations/" + product
    calc = data(http.get(calc_path, headers=ops))["items"][0]
    assert calc["suggested_qty"] is None and "未配置补货参数" in calc["result_snapshot"]["missing_inputs"]
    data(write(http, "POST", "/ops/replenishment/scan", ops, scan))
    alert_path = "/ops/replenishment/alerts/"
    with factory.begin() as db:
        quality_events = db.scalars(sa.select(ReplenishmentAlert).filter_by(
            store_id=us, product_id=product_id, risk_type="data_quality", status="open",
        )).all()
        assert len(quality_events) == 1
        quality_id = quality_events[0].id
        now = clock(db)
        db.add(FbaInventorySnapshot(store_id=us, product_id=product_id, marketplace="US", fulfillable_qty=3,
                                    source="imported", data_as_of=now))
        supplier = Supplier(store_id=us, name="QA 供货商")
        db.add(supplier)
        db.flush()
        binding = SupplierProduct(store_id=us, product_id=product_id, supplier_id=supplier.id, is_primary=True)
        db.add(binding)
        db.flush()
        quote = SupplierQuote(store_id=us, supplier_product_id=binding.id, currency="USD", unit_price=2,
                              moq=6, carton_qty=6, lead_time_days=3, valid_from=now.date(), valid_to=now.date() + timedelta(days=10),
                              source="demo", status="disabled")
        db.add(quote)
        db.flush()
        quote_id = quote.id
    data(write(http, "POST", alert_path + str(quality_id) + "/create-plan", ops, {}),
         409, "INSUFFICIENT_REPLENISHMENT_DATA")
    alert_action = alert_path + str(quality_id) + "/actions"
    acknowledge = {"action": "acknowledge"}
    data(write(http, "POST", alert_action, admin, acknowledge), 403, "FORBIDDEN")
    assert data(write(http, "POST", alert_action, ops, acknowledge))["status"] == "acknowledged"
    defer = {"action": "defer", "reason": "等待库存数据", "defer_until": (now + timedelta(minutes=30)).isoformat()}
    data(write(http, "POST", alert_action, ops, {**defer, "defer_until": now.isoformat()}), 422, "VALIDATION_ERROR")
    defer_key = str(uuid4())
    deferred = data(write(http, "POST", alert_action, ops, defer, defer_key))
    assert deferred["status"] == "deferred" and deferred["defer_until"]
    assert data(write(http, "POST", alert_action, ops, defer, defer_key)) == deferred
    with factory.begin() as db:
        row = db.get_one(ReplenishmentAlert, quality_id)
        row.defer_until = clock(db) - timedelta(seconds=1)
        db.flush()
        run_store_monitoring(db, db.get_one(Store, us))
        assert row.status == "open" and row.defer_until is None

    inputs = {"domestic": {"on_hand_qty": 2, "reserved_qty": 2, "expected_version": 0},
              "sales": [{"stat_date": str(now.date() - timedelta(days=day)), "units_sold": 4} for day in range(1, 8)],
              "reason": "QA 盘点和销量"}
    request_key = str(uuid4())
    inputs_route = "/ops/replenishment/inputs/" + product
    recorded = data(write(http, "POST", inputs_route, ops, inputs, request_key))
    assert recorded == {"inventory_recorded": True, "sales_days": 7}
    assert recorded == data(write(http, "POST", inputs_route, ops, inputs, request_key))

    rule = {"lead_time_days": 4, "planning_days": 14, "safety_days": 7, "warning_window_days": 7,
            "scan_interval_hours": 4, "expected_version": 0, "reason": "QA 初始参数"}
    assert data(write(http, "PUT", "/ops/replenishment/rules/" + product, ops, rule))["version"] == 1
    assert data(write(http, "POST", "/ops/replenishment/scan", ops, scan))["incomplete"] == 0
    calc = data(http.get(calc_path, headers=ops))["items"][0]
    assert calc["risk_level"] == "urgent" and calc["result_snapshot"]["quantity_gap"] > 0

    with factory.begin() as db:
        shortage = db.scalar(sa.select(ReplenishmentAlert).filter_by(
            store_id=us, product_id=product_id, risk_type="timing_risk", status="open",
        ))
        assert shortage
        plan_path = alert_path + str(shortage.id) + "/create-plan"
        quality_alert = db.get_one(ReplenishmentAlert, quality_id)
        assert quality_alert.status == "resolved"
        quality_alert.last_evaluated_at = shortage.last_evaluated_at + timedelta(seconds=1)

    alerts_url = BASE + "/replenishment/alerts"
    first_page = data(http.get(alerts_url, headers=ops, params={"page_size": 1}))
    assert first_page["items"][0]["risk_type"] == "timing_risk"
    historical = data(http.get(alerts_url, headers=ops, params={"status": "resolved"}))
    assert historical["items"][0]["id"] == str(quality_id)
    plan = data(write(http, "POST", plan_path, ops, {}), 201)
    assert plan["current_version"]["lines"] == []
    assert plan["current_version"]["parameter_snapshot"]["quote_required"] is True
    with factory.begin() as db:
        db.get_one(SupplierQuote, quote_id).status = "active"
        db.flush()
        store = db.get_one(Store, us)
        assert supplement_plan_quote(db, store, UUID(plan["id"]), clock(db))
        assert not supplement_plan_quote(db, store, UUID(plan["id"]), clock(db))
    priced = data(http.get(BASE + "/purchase-plans/" + plan["id"], headers=ops))
    line = priced["current_version"]["lines"][0]
    assert line["quantity"] % 6 == 0 and line["quantity"] >= calc["result_snapshot"]["quantity_gap"]
    assert line["quote_source"] == "demo" and line["supplier_quote_id"] == str(quote_id)
    assert priced["current_version"]["total"]["amount"] == str(line["quantity"] * 2) + ".0000"
    assert [row["status"] for row in priced["versions"]] == ["draft", "superseded"]
    assert priced["versions"][-1]["lines"] == []
    replay = data(write(http, "POST", plan_path, ops, {}), 201)
    assert replay["id"] == plan["id"] and replay["current_version_no"] == 2

    configs = {
        "discount": {"type": "fixed", "value": "3", "min_subtotal": "30", "min_quantity": 2,
                     "scope": "products", "product_ids": [product]},
        "after_sales": {"title": "QA 退换说明", "terms": "退款需要核对实付金额。", "application_days": 30},
        "sla": {"first_response_hours": 6, "resolution_hours": 36},
    }
    for kind, config in configs.items():
        path = "/ops/store-policies/" + kind
        draft_body = {"config": config, "reason": "QA 新版"}
        data(write(http, "POST", path + "/drafts", ops, draft_body), 403, "FORBIDDEN")
        if kind == "discount":
            data(write(http, "POST", path + "/drafts", admin, {
                **draft_body, "config": {**config, "product_ids": [other_product]},
            }), 422, "VALIDATION_ERROR")
        draft = data(write(http, "POST", path + "/drafts", admin, draft_body), 201)
        pending = data(http.get("/api/v1" + path, headers=ops))
        assert pending["active"] is None and pending["versions"] == []
        if kind == "discount":
            assert pending["active_rules"] == []
        publish_body = {"reason": "QA 发布", "expected_active_version": 0}
        active = data(write(http, "POST", f"{path}/{draft['id']}/publish", admin, publish_body))
        assert active["version"] == draft["version"]
        published = data(http.get("/api/v1" + path, headers=ops))
        assert published["active"]["id"] == draft["id"] and not published["versions"]
        if kind == "discount":
            assert published["active"]["products"][0]["id"] == product
            fixed_coupon_id = active["id"]

    from fastapi.testclient import TestClient
    from app.main import app

    with TestClient(app, client=("198.51.100.15", 50000)) as local:
        _, _, buyer = buyer_login(local, run, "sla")
        order_post = "/buyer/cart/items"
        data(write(local, "POST", order_post, buyer, {"product_id": unbound, "quantity": 1}))
        cart = data(write(local, "POST", order_post, buyer, {"product_id": product, "quantity": 1}))
        group = cart["stores"][0]
        assert group["discount"]["amount"] == "0.0000"
        assert all("available_qty" not in item for item in group["items"])
        line = next(item for item in group["items"] if item["product_id"] == product)
        data(write(local, "PATCH", order_post + "/" + line["id"], buyer, {"quantity": 2}))
        preview = data(write(local, "POST", "/buyer/checkouts/preview", buyer, {"shipping_address": ADDR}))
        assert preview["stores"][0]["discount"]["amount"] == "3.0000"
        receipt = data(write(local, "POST", "/buyer/checkouts", buyer, {
            "shipping_address": ADDR, "checkout_token": preview["checkout_token"], "payment_method": "demo",
        }), 201)
        with factory() as db:
            order_id = UUID(receipt["orders"][0]["order_id"])
            assert db.get_one(SalesOrder, order_id).discount_snapshot["id"] == fixed_coupon_id
            items = {item.product_id: item.discount_amount for item in db.scalars(sa.select(SalesOrderItem).filter_by(
                sales_order_id=order_id,
            ))}
            assert items[product_id] == 3 and items[UUID(unbound)] == 0
        coupon_path = "/ops/store-policies/discount"
        percent = data(write(http, "POST", coupon_path + "/drafts", admin, {
            "config": {"name": "马克杯八折", "type": "percentage", "value": "20", "scope": "products",
                       "product_ids": [product], "min_quantity": 2},
        }), 201)
        assert percent["reason"] is None
        pending = data(http.get(API + coupon_path, headers=ops))["pending_rules"]
        assert pending[0]["id"] == percent["id"] and pending[0]["status"] == "draft"
        assert all(offer["id"] != percent["id"] for offer in data(local.get(public_path))["discount_offers"])
        data(write(http, "POST", coupon_path + "/" + percent["id"] + "/publish", admin, {}))
        assert data(http.get(API + coupon_path, headers=ops))["pending_rules"] == []
        assert {row["id"] for row in data(http.get(API + coupon_path, headers=ops))["active_rules"]} == {
            fixed_coupon_id, percent["id"],
        }
        detail = data(local.get(public_path))
        assert [row["id"] for row in detail["discount_offers"]] == [percent["id"], fixed_coupon_id]
        assert not data(local.get(API + "/buyer/products/" + unbound)).get("discount_offers")
        cart = data(write(local, "POST", order_post, buyer, {"product_id": product, "quantity": 2}))
        assert cart["stores"][0]["applied_discount_id"] == percent["id"]
        assert cart["stores"][0]["discount"]["amount"] == "7.9600"
        preview = data(write(local, "POST", "/buyer/checkouts/preview", buyer, {"shipping_address": ADDR}))
        stop = coupon_path + "/" + percent["id"] + "/disable"
        data(write(http, "POST", stop, ops, {"reason": "无权停用"}), 403, "FORBIDDEN")
        data(write(http, "POST", stop, admin, {}))
        assert [row["id"] for row in data(http.get(API + coupon_path, headers=ops))["active_rules"]] == [fixed_coupon_id]
        data(write(local, "POST", "/buyer/checkouts", buyer, {
            "shipping_address": ADDR, "checkout_token": preview["checkout_token"], "payment_method": "demo",
        }), 409, "DATA_STALE")
        fresh = data(write(local, "POST", "/buyer/checkouts/preview", buyer, {"shipping_address": ADDR}))
        assert fresh["stores"][0]["applied_discount_id"] == fixed_coupon_id
        assert fresh["stores"][0]["discount"]["amount"] == "3.0000"
        messages = data(write(local, "POST", "/buyer/conversations", buyer, {
            "conversation_type": "store_consultation", "store_id": str(us),
        }), 201)
        handoff = data(write(local, "POST", f"/buyer/conversations/{messages['id']}/handoff", buyer, {
            "store_id": str(us), "reason": "请人工核对。",
        }), 201)
    ticket = data(http.get(f"{BASE}/service/tickets/{handoff['ticket_id']}", headers=ops))
    assert ticket["sla_due_at"] and ticket["resolution_due_at"] and ticket["sla_policy_version"] == 1
    plan_detail = data(http.get(BASE + "/purchase-plans/" + plan["id"], headers=ops))
    current = plan_detail["current_version"]
    submit = "/ops/purchase-plan-versions/" + current["id"] + "/submit"
    assert "submit" in plan_detail["allowed_actions"]
    data(write(http, "POST", submit, admin, {"expected_version_no": current["version_no"]}), 403, "FORBIDDEN")
    data(write(http, "POST", submit, ops, {"expected_version_no": current["version_no"] + 1}), 409, "VERSION_CONFLICT")
    key = str(uuid4())
    sent = data(write(http, "POST", submit, ops, {"expected_version_no": current["version_no"]}, key))
    assert sent["status"] == "pending_confirmation"
    assert data(write(http, "POST", submit, ops, {"expected_version_no": current["version_no"]}, key)) == sent
    assert data(http.get(BASE + "/purchase-plans/" + plan["id"], headers=ops))["status"] == "pending_confirmation"

    confirm = submit.removesuffix("/submit") + "/confirm"
    confirm_key = str(uuid4())
    payload = {"expected_version_no": current["version_no"], "idempotency_key": confirm_key}
    data(write(http, "POST", confirm, admin, payload, confirm_key), 403, "FORBIDDEN")
    order = data(write(http, "POST", confirm, ops, payload, confirm_key), 202)
    assert data(write(http, "POST", confirm, ops, payload, confirm_key), 202) == order
    assert data(http.get(BASE + "/purchase-orders/" + order["purchase_order_id"], headers=ops))["plan_version_id"] == current["id"]
    assert data(http.get(BASE + "/executions/" + order["execution_id"], headers=ops))["status"] == "pending"
    order_route = "/ops/purchase-orders/" + order["purchase_order_id"]
    purchase_line = data(http.get("/api/v1" + order_route, headers=ops))["lines"][0]
    quantity = purchase_line["quantity"]
    with factory.begin() as db:
        store = db.get_one(Store, us)
        store.slug = "auth-demo-qa-" + run
        stock = db.scalar(sa.select(FbaInventorySnapshot).filter_by(store_id=us, product_id=product_id))
        stock.source = "demo"
        logistics_now = clock(db)
        db.get_one(PurchaseOrder, UUID(order["purchase_order_id"])).created_at = logistics_now - timedelta(days=5)
    receive_key = str(uuid4())
    receipt_payload = {"source": "manual", "received_at": logistics_now.isoformat(), "idempotency_key": receive_key,
                       "lines": [{"purchase_order_line_id": purchase_line["id"], "quantity": quantity, "batch_no": "QA-LOT-01"}]}
    receipt_route = order_route + "/receipts"
    data(write(http, "POST", receipt_route, admin, receipt_payload, receive_key), 403, "FORBIDDEN")
    receipt = data(write(http, "POST", receipt_route, ops, receipt_payload, receive_key), 201)
    assert data(write(http, "POST", receipt_route, ops, receipt_payload, receive_key), 201) == receipt
    received = data(http.get("/api/v1" + order_route, headers=ops))
    batch = received["receipts"][0]["lines"][0]
    assert received["status"] == "received" and batch["available_to_ship_qty"] == quantity
    assert "cancel" not in received["allowed_actions"]
    data(write(http, "POST", order_route + "/cancel", ops, {"reason": "QA 已收货"}), 409, "STATE_CONFLICT")
    balance_url = BASE + "/inventory/balances"
    assert data(http.get(balance_url, headers=ops, params={"product_id": product}))["items"][0]["available_qty"] == quantity

    domestic = lambda: data(http.get(balance_url, headers=ops, params={"product_id": product}))["items"][0]["available_qty"]
    shipment_payload = {"channel": "空运", "route": "深圳 → 洛杉矶",
                        "eta_date": str(logistics_now.date() + timedelta(days=1)),
                        "lines": [{"product_id": product, "batch_no": batch["batch_no"], "quantity": quantity}]}
    ship_key = str(uuid4())
    shipment = data(write(http, "POST", "/ops/shipments", ops, shipment_payload, ship_key), 201)
    assert data(write(http, "POST", "/ops/shipments", ops, shipment_payload, ship_key), 201) == shipment
    assert shipment["purchase_order_id"] is None and shipment["lines"][0]["purchase_receipt_line_id"] is None
    assert shipment["status"] == "created" and shipment["shipped_qty"] == shipment["fba_received_qty"] == 0
    assert shipment["eta_date"] == shipment_payload["eta_date"] and domestic() == quantity
    listed = data(http.get(BASE + "/shipments", headers=ops, params={"keyword": "QA-LOT-01"}))["items"][0]
    assert listed["id"] == shipment["id"] and listed["lines"][0]["batch_no"] == "QA-LOT-01"
    logistics_route = "/ops/shipments/" + shipment["id"]

    def available_in_catalog():
        items = data(http.get(BASE + "/products", headers=ops, params={"keyword": listing["internal_sku"]}))["items"]
        return next(item["available_qty"] for item in items if item["id"] == product)

    assert available_in_catalog() == 3
    update = {"expected_updated_at": shipment["data_as_of"], "lines": [{
        "line_id": shipment["lines"][0]["id"], "planned_qty": quantity + 1, "shipped_qty": quantity + 1, "received_qty": 0,
    }]}
    endpoint = logistics_route + "/quantities"
    data(write(http, "PUT", endpoint, admin, update), 403, "FORBIDDEN")
    data(write(http, "PUT", endpoint, ops, update), 409, "INSUFFICIENT_STOCK")
    assert domestic() == quantity
    update["lines"][0].update(shipped_qty=quantity, received_qty=2)
    update_key = str(uuid4())
    partial = data(write(http, "PUT", endpoint, ops, update, update_key))
    assert data(write(http, "PUT", endpoint, ops, update, update_key)) == partial
    data(write(http, "PUT", endpoint, ops, update), 409, "VERSION_CONFLICT")
    assert partial["in_transit_qty"] == quantity - 2 and available_in_catalog() == 5
    assert domestic() == 0
    calc_in_transit = data(http.get(calc_path, headers=ops))["items"][0]["inputs_snapshot"]["supply_events"]
    assert sum(item["quantity"] for item in calc_in_transit) == quantity - 2

    active = data(http.get(alerts_url, headers=ops, params={"risk_level": "urgent"}))["items"][0]
    data(http.delete(alerts_url + "/" + active["id"], headers=ops), 409, "STATE_CONFLICT")
    update["expected_updated_at"] = partial["data_as_of"]
    update["lines"][0].update(planned_qty=quantity, received_qty=quantity)
    completed = data(write(http, "PUT", endpoint, ops, update))
    assert completed["status"] == "fulfillable" and completed["in_transit_qty"] == 0
    assert available_in_catalog() == 3 + quantity
    final_calc = data(http.get(calc_path, headers=ops))["items"][0]
    assert final_calc["risk_level"] in ("none", "observe")
    resolved = data(http.get(alerts_url, headers=ops, params={"status": "resolved"}))["items"]
    assert any(item["id"] == active["id"] for item in resolved)
    data(http.delete(alerts_url + "/" + active["id"], headers=admin), 403, "FORBIDDEN")
    assert data(http.delete(alerts_url + "/" + active["id"], headers=ops))["deleted"]
    assert data(http.delete(alerts_url + "/" + active["id"], headers=ops))["deleted"]
    assert all(item["id"] != active["id"] for item in data(http.get(alerts_url, headers=ops))["items"])
    update["expected_updated_at"] = completed["data_as_of"]
    update["lines"][0].update(shipped_qty=quantity - 1, received_qty=quantity - 2)
    corrected = data(write(http, "PUT", endpoint, ops, update))
    assert corrected["shipped_qty"] == quantity - 1 and corrected["in_transit_qty"] == 1
    assert domestic() == 1 and available_in_catalog() == 1 + quantity
    history = data(http.get("/api/v1" + logistics_route + "/timeline", headers=ops))["events"]
    assert [event["event_type"] for event in history] == ["quantity_update"] * 3

    # Completed transport samples are independent of the corresponding purchase order.
    completed_on = logistics_now.date() - timedelta(days=2)
    with factory.begin() as db:
        for channel, days in (("空运", 3), ("海运", 12), ("海运", 7)):
            sample = Shipment(
                store_id=us, shipment_no=f"QA-HIST-{uuid4().hex[:16]}", status="fulfillable",
                source="manual", channel=channel, available_on=completed_on, dispatched_on=completed_on - timedelta(days=days),
            )
            db.add(sample)
            db.flush()
            db.add(ShipmentLine(shipment_id=sample.id, product_id=product_id, quantity=1, shipped_qty=1, received_qty=1))
    data(write(http, "POST", "/ops/replenishment/scan", ops, scan))
    cycle = data(http.get(calc_path, headers=ops))["items"][0]["inputs_snapshot"]
    assert cycle["lead_time_days"] == 17 and cycle["lead_time_source"] == "historical"
    assert cycle["procurement_timing"] == {"days": 5, "samples": 1}
    assert {item["channel"]: item["days"] for item in cycle["transport_timing"]} == {"空运": 3, "海运": 12}

    rules_route = "/ops/replenishment/rules/" + product
    manual = data(write(http, "PUT", rules_route, ops, {
        **rule, "expected_version": 1, "lead_time_mode": "manual", "lead_time_days": 9, "planning_days": 20,
    }))
    assert manual["version"] == 2
    current_cycle = data(http.get(calc_path, headers=ops))["items"][0]["inputs_snapshot"]
    assert (current_cycle["lead_time_days"], current_cycle["planning_days"], current_cycle["lead_time_source"]) == (9, 20, "manual")
    rule_rows = data(http.get(BASE + "/replenishment/rules", headers=ops, params={"product_id": product}))["items"]
    assert next(item for item in rule_rows if item["status"] == "active")["effective_lead_time_days"] == 9

    def domestic_eta(days):
        balance = data(http.get(balance_url, headers=ops, params={"product_id": product}))["items"][0]
        eta = str(logistics_now.date() + timedelta(days=days)) if days else None
        data(write(http, "POST", inputs_route, ops, {
            "domestic": {"on_hand_qty": 30, "reserved_qty": 0, "expected_version": balance["version"],
                         "expected_available_date": eta},
            "reason": "QA 核对不同预计可售日",
        }))
        record = data(http.get(balance_url, headers=ops, params={"product_id": product}))["items"][0]
        assert record["expected_available_date"] == eta
        latest = data(http.get(calc_path, headers=ops))["items"][0]
        domestic_supply = next(item for item in latest["inputs_snapshot"]["supply_events"]
                               if item["source"] == "domestic_available")
        return latest["result_snapshot"]["quantity_gap"], domestic_supply["basis"]

    late_gap, late_basis = domestic_eta(80)
    early_gap, early_basis = domestic_eta(3)
    unknown_gap, unknown_basis = domestic_eta(None)
    assert (late_basis, early_basis, unknown_basis) == ("outside_horizon", "included", "missing_date")
    assert early_gap < late_gap == unknown_gap
    with factory.begin() as db:
        confirmed_version = db.get_one(PurchasePlanVersion, UUID(current["id"]))
        previous_line = db.scalar(sa.select(PurchasePlanLine).filter_by(plan_version_id=confirmed_version.id))
        new_plan = PurchasePlan(store_id=us, title="QA 待提交采购单", status="pending_confirmation",
                                created_by_employee_id=operator_id)
        db.add(new_plan)
        db.flush()
        new_version = PurchasePlanVersion(
            plan_id=new_plan.id, version_no=1, status="pending_confirmation", currency=confirmed_version.currency,
            total_amount=confirmed_version.total_amount, parameter_snapshot={}, created_by_employee_id=operator_id,
        )
        db.add(new_version)
        db.flush()
        new_plan.current_version_id = new_version.id
        db.add(PurchasePlanLine(
            plan_version_id=new_version.id, product_id=product_id, supplier_id=previous_line.supplier_id,
            supplier_quote_id=previous_line.supplier_quote_id, quantity=previous_line.quantity,
            unit_price=previous_line.unit_price, amount=previous_line.amount, currency=previous_line.currency,
            moq=previous_line.moq, carton_qty=previous_line.carton_qty,
        ))
        new_version_id, new_plan_id = new_version.id, new_plan.id
    confirm_new_key = str(uuid4())
    pending_order = data(write(http, "POST", f"/ops/purchase-plan-versions/{new_version_id}/confirm", ops, {
        "expected_version_no": 1, "idempotency_key": confirm_new_key,
    }, confirm_new_key), 202)
    pending_route = "/ops/purchase-orders/" + pending_order["purchase_order_id"]
    assert "cancel" in data(http.get("/api/v1" + pending_route, headers=ops))["allowed_actions"]
    cancel_key, cancel = str(uuid4()), {"reason": "QA 取消待提交采购单"}
    domestic_before = domestic()
    data(write(http, "POST", pending_route + "/cancel", admin, cancel), 403, "FORBIDDEN")
    cancelled = data(write(http, "POST", pending_route + "/cancel", ops, cancel, cancel_key))
    assert cancelled["status"] == "cancelled"
    assert data(write(http, "POST", pending_route + "/cancel", ops, cancel, cancel_key)) == cancelled
    assert data(http.get(BASE + "/executions/" + pending_order["execution_id"], headers=ops))["status"] == "cancelled"
    assert data(http.get(f"{BASE}/purchase-plans/{new_plan_id}", headers=ops))["status"] == "cancelled"
    assert domestic() == domestic_before

    data(http.delete(BASE + "/purchase-plans/" + plan["id"], headers=ops), 409, "STATE_CONFLICT")
    with factory.begin() as db:
        draft = PurchasePlan(store_id=us, title="待删除草稿", created_by_employee_id=operator_id)
        db.add(draft)
        db.flush()
        draft_id = str(draft.id)
    delete_url = BASE + "/purchase-plans/" + draft_id
    data(http.delete(delete_url, headers=admin), 403, "FORBIDDEN")
    assert data(http.delete(delete_url, headers=ops))["deleted"]
    assert data(http.delete(delete_url, headers=ops))["deleted"]
    data(http.get(delete_url, headers=ops), 404, "NOT_FOUND")
    assert all(item["id"] != draft_id for item in data(http.get(BASE + "/purchase-plans", headers=ops))["items"])
    with factory() as db:
        assert db.get_one(PurchasePlan, UUID(draft_id)).status == "cancelled"

    data(http.post("/api/v1/employee/session/store", headers=ops, json={"store_id": str(other)}))
    data(http.get(progress, headers=ops), 404, "NOT_FOUND")
    data(write(http, "PATCH", state, ops, {"status": "inactive"}), 404, "NOT_FOUND")


def test_shop_monitoring_and_supervisor_share_only_scoped_evidence(qa):
    from app.models.accounts import BuyerAccount, EmployeeStoreAuthorization
    from app.models.commerce import Checkout, SalesOrder
    from app.models.logistics import Shipment, ShipmentLine
    from app.models.operations import AuditLog, SecurityEvent
    from app.models.procurement import ReplenishmentCalculation, ReplenishmentRule
    from app.services.shop_intelligence import DAILY_REPORT
    from app.services.shop_monitoring import SCAN_ACTION, run_store_monitoring

    http, factory, run = qa
    _, ops_name, (store_id, other_id) = make_employee(factory, shop_count=2)
    admin_id, admin_name, _ = make_employee(factory, role="store_admin")
    with factory.begin() as db:
        store = db.get_one(Store, store_id)
        other = db.get_one(Store, other_id)
        store.shipping_market = "US"
        seed_catalog(db, [store, other])
        db.add(EmployeeStoreAuthorization(store_id=store_id, employee_account_id=admin_id))
        products = db.scalars(sa.select(Product).filter_by(store_id=store_id).order_by(Product.id)).all()
        risky, due = products[:2]
        now = clock(db)
        shipment = Shipment(store_id=store_id, shipment_no=f"QA-ETA-{run}", status="in_transit",
                            source="demo", eta_date=now.date() - timedelta(days=3))
        db.add(shipment)
        db.add(Shipment(store_id=other_id, shipment_no=f"QA-FOREIGN-{run}", status="exception", source="demo"))
        db.flush()
        db.add(ShipmentLine(shipment_id=shipment.id, product_id=risky.id, quantity=12))
        db.add(ReplenishmentCalculation(
            store_id=store_id, product_id=risky.id, calculation_batch="qa-ready", calculation_at=now,
            data_as_of=now, formula_version="replenishment-v1", risk_level="urgent",
            inputs_snapshot={}, result_snapshot={"data_quality": "ready", "quantity_gap": 10},
        ))
        db.add(ReplenishmentRule(store_id=store_id, product_id=due.id, lead_time_days=14, scan_interval_hours=4))
        db.add_all([
            SecurityEvent(store_id=store_id, event_type="login_failed", severity="warning", occurred_at=now),
            SecurityEvent(store_id=store_id, event_type="login_failed", severity="high", occurred_at=now),
            SecurityEvent(store_id=other_id, event_type="login_failed", severity="critical", occurred_at=now),
        ])
        db.flush()
        run_store_monitoring(db, store)
        run_store_monitoring(db, store)
        for action in (SCAN_ACTION, DAILY_REPORT):
            assert db.scalar(sa.select(sa.func.count()).select_from(AuditLog).filter_by(store_id=store_id, action=action)) == 1

    ops = bearer(data(login(http, "employee", ops_name))["access_token"])
    admin = bearer(data(login(http, "employee", admin_name))["access_token"])
    for headers in (ops, admin):
        data(http.post("/api/v1/employee/session/store", headers=headers, json={"store_id": str(store_id)}))
    monitor = data(http.get(BASE + "/monitoring", headers=ops))
    assert monitor["last_scan"]["processed"] == 1 and monitor["last_scan"]["incomplete"] == 1
    assert [row["number"] for row in monitor["shipments"]] == [f"QA-ETA-{run}"]
    query = {"topic": "近 30 天经营、物流和促销"}
    data(http.get(BASE + "/advice", headers=ops, params=query), 403, "FORBIDDEN")
    advice = data(http.get(BASE + "/advice", headers=admin, params=query))
    assert any("关联 1 个" in item["reason"] for item in advice["items"])
    assert any("暂缓" in item["reason"] for item in advice["items"])
    daily = data(http.get(BASE + "/advice/daily", headers=admin))
    assert len(daily["items"]) == 6 and daily["report_date"] and daily["schema_version"] == 3
    security = data(http.get(BASE + "/advice", headers=admin, params={"topic": "过去 14 天登录安全吗？"}))
    assert security["range_days"] == 14
    assert [item["id"] for item in security["items"]] == ["security"]
    assert security["items"][0]["breakdown"][0]["count"] == 2
    assert security["items"][0]["metrics"][1]["value"] == "1 条"
    assert data(http.get(BASE + "/advice", headers=admin, params={"topic": "今天天气怎样"}))["items"] == []
    ask = BASE + "/advice/ask"
    promo = data(http.post(ask, headers=admin, json={"question": "近 7 天哪些商品适合促销？"}))
    assert promo["context"]["promotion_plan"] and "QA-FOREIGN" not in str(promo)
    assert promo["promotion"]["counts"] == {"hold": 3, "check": 0, "candidate": 0}
    affected = [row for row in promo["promotion"]["rows"] if f"QA-ETA-{run}" in row["logistics"]]
    assert [row["sku"] for row in affected] == [risky.internal_sku]
    overview_question = {"question": "店铺有什么需要处理的吗"}
    data(http.post(ask, headers=ops, json=overview_question), 403, "FORBIDDEN")
    todo = data(http.post(ask, headers=admin, json=overview_question))
    assert "需要跟进" in todo["summary"] and len(todo["items"]) == 6
    assert todo["items"][0]["id"] == "security"
    assert "QA-FOREIGN" not in str(todo)
    login_answer = data(http.post(ask, headers=admin, json={"question": "最近有多少次登录失败？"}))
    assert [item["id"] for item in login_answer["items"]] == ["security"]
    assert "2 条" in login_answer["summary"]
    followup = data(http.post(ask, headers=admin, json={
        "question": "那过去十四天呢？", "context": login_answer["context"],
    }))
    assert followup["range_days"] == 14
    assert followup["context"]["security_filter"] == "login_failed"
    assert "过去 14 天" in followup["summary"]
    yesterday = data(http.post(ask, headers=admin, json={"question": "昨天成交了多少？"}))
    assert yesterday["range_days"] == 1 and yesterday["context"]["calendar"] == "yesterday"
    assert [item["id"] for item in yesterday["items"]] == ["sales"]
    assert "已付款金额" in yesterday["summary"]
    improvement = data(http.post(ask, headers=admin, json={
        "question": "根据现在的销售情况，如何改善店铺的营业",
    }))
    assert improvement["recommendations"][0]["title"] == "先验证下单链路"
    usage_question = {"question": "优惠券使用情况怎么样这七天以来"}
    no_usage = data(http.post(ask, headers=admin, json=usage_question))
    assert no_usage["items"][0]["id"] == "discount_usage" and "暂无用券记录" in no_usage["summary"]

    with factory.begin() as db:
        username = "cq_" + uuid4().hex[:12]
        email = f"{username}@example.test"
        buyer = BuyerAccount(username=username, username_normalized=username, email=email,
                             email_normalized=email, password_hash="test-only")
        db.add(buyer)
        db.flush()
        now = clock(db)
        for shop_id, age, status, discount, name in (
            (store_id, 0, "paid", 3, "通勤杯优惠"),
            (store_id, 1, "paid", 1, None),
            (store_id, 1, "paid", 0, None),
            (store_id, 0, "cancelled", 7, "已取消"),
            (store_id, 10, "paid", 8, "超过范围"),
            (other_id, 0, "paid", 9, "其他店铺"),
        ):
            checkout = Checkout(buyer_account_id=buyer.id, shipping_address={}, idempotency_key=str(uuid4()))
            db.add(checkout)
            db.flush()
            db.add(SalesOrder(
                checkout_id=checkout.id, store_id=shop_id, buyer_account_id=buyer.id,
                status=status, currency=db.get_one(Store, shop_id).currency,
                subtotal=40, discount_total=discount, total_amount=40 - discount,
                order_no=uuid4().hex, shipping_address={}, idempotency_key=str(uuid4()),
                discount_snapshot={"id": str(uuid4()), "name": name} if name else None,
                created_at=now - timedelta(days=age),
            ))

    thread_id = str(uuid4())
    message = {**usage_question, "thread_id": thread_id, "client_message_id": str(uuid4())}
    usage = data(http.post(ask, headers=admin, json=message))
    assert usage["range_days"] == 7 and "有 2 笔使用" in usage["summary"] and "共减免 4.00" in usage["summary"]
    assert {row["label"] for row in usage["items"][0]["breakdown"]} == {"通勤杯优惠", "历史订单未记录券名称"}
    assert data(http.post(ask, headers=admin, json=message))["turn_id"] == usage["turn_id"]
    history = BASE + "/advice/conversations"
    saved = data(http.get(f"{history}/{thread_id}", headers=admin))
    assert len(saved["items"]) == 1 and saved["items"][0]["answer"]["summary"] == usage["summary"]
    next_payload = {"question": "那过去十四天呢？", "thread_id": thread_id, "client_message_id": str(uuid4())}
    followup_usage = data(http.post(ask, headers=admin, json=next_payload))
    assert followup_usage["range_days"] == 14 and "有 3 笔使用" in followup_usage["summary"]
    assert data(http.get(history, headers=admin))["items"][0]["id"] == thread_id
    assert saved["thread"]["title"] == "近七天优惠券使用情况"
    assert followup_usage["thread"]["title"] == saved["thread"]["title"]

    from app.models.conversations import Conversation
    with factory.begin() as db:
        db.get_one(Conversation, UUID(thread_id)).context_json = {"title": usage_question["question"]}
    assert data(http.get(history, headers=admin))["items"][0]["title"] == saved["thread"]["title"]

    another_id, another_name, _ = make_employee(factory, role="store_admin")
    with factory.begin() as db:
        db.add(EmployeeStoreAuthorization(store_id=store_id, employee_account_id=another_id))
    another = bearer(data(login(http, "employee", another_name))["access_token"])
    data(http.post("/api/v1/employee/session/store", headers=another, json={"store_id": str(store_id)}))
    data(http.get(f"{history}/{thread_id}", headers=another), 404, "NOT_FOUND")
    data(http.post(ask, headers=another, json=message), 404, "NOT_FOUND")
    assert data(http.get(history, headers=another))["items"] == []
    data(http.delete(f"{history}/{thread_id}", headers=another), 404, "NOT_FOUND")
    for _ in range(2):
        assert data(http.delete(f"{history}/{thread_id}", headers=admin))["deleted"] is True
    assert data(http.get(history, headers=admin))["items"] == []
    assert data(http.get(history, headers=admin, params={"before": thread_id}))["items"] == []
    data(http.get(f"{history}/{thread_id}", headers=admin), 404, "NOT_FOUND")
    data(http.post(ask, headers=admin, json=next_payload), 404, "NOT_FOUND")

    draft = data(http.post(BASE + "/products/copy-draft", headers=ops,
                           json={"title": "办公马克杯", "facts": "300 mL 容量"}))
    assert "300 mL" in draft["description"] and draft["mode"] == "template"

