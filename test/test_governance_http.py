"""Exercise the governance routes through FastAPI against the disposable QA DB."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from uuid import UUID, uuid4

import sqlalchemy as sa
from app.cli.seed_buyer_catalog import seed_catalog
from app.models.accounts import EmployeeAccount, EmployeeStoreAuthorization, Store
from app.models.after_sales import ServiceTicket
from app.models.catalog import Product
from app.models.commerce import Checkout, DailySale, SalesOrder
from app.models.operations import AuditLog, SecurityEvent
from app.models.procurement import OperationConfirmation, PurchasePlan
from app.services.auth_limits import clock
from app.services.passwords import verify_password
from test_auth import PASSWORD, WRONG, make_employee
from test_auth_http import bearer, data, evidence, login, qa, register

BASE = "/api/v1/ops"


def employee_headers(http, name):
    return bearer(data(login(http, "employee", name))["access_token"])


def idem(headers, key=None):
    return {**headers, "Idempotency-Key": key or str(uuid4())}


def authorize(factory, employee_id, store_id):
    with factory.begin() as db:
        db.add(EmployeeStoreAuthorization(employee_account_id=employee_id, store_id=store_id))


def test_governance_roles_grants_and_session_isolation(qa):
    http, factory, run = qa
    admin, admin_name, (store,) = make_employee(factory, role="store_admin")
    ops, ops_name, (other_store,) = make_employee(factory)
    _, first_name, _ = make_employee(factory, role="store_admin", first=True)
    headers = employee_headers(http, admin_name)
    data(http.get(f"{BASE}/employees"), 401, "AUTH_REQUIRED")
    data(http.get(f"{BASE}/employees", headers=employee_headers(http, first_name)), 403, "FORBIDDEN")
    ops_headers = employee_headers(http, ops_name)
    data(http.get(f"{BASE}/employees", headers=ops_headers), 403, "FORBIDDEN")
    buyer = f"gv_{run}_buyer"
    register(http, buyer)
    buyer_headers = bearer(data(login(http, "buyer", buyer))["access_token"])
    data(http.get(f"{BASE}/employees", headers=buyer_headers), 401, "AUTH_INVALID")
    assert data(http.get(f"{BASE}/employees", headers=headers))["total"] == 1
    data(http.get(f"{BASE}/employees/{ops}/handover-items", headers=headers), 404, "NOT_FOUND")

    name = f"gv_{run}_new"
    account = dict(username=name, email=f"{name}@example.invalid", display_name="QA staff",
                   initial_password=PASSWORD, role="operations", store_id=str(store))
    response = http.post(f"{BASE}/employees", headers=headers, json=account)
    data(response, 422, "VALIDATION_ERROR")
    data(http.post(f"{BASE}/employees", headers=idem(headers),
                   json={**account, "role": "approver"}), 422, "VALIDATION_ERROR")

    create_headers = idem(headers)
    first = data(http.post(f"{BASE}/employees", headers=create_headers, json=account))
    assert first["role"] == "operations" and first["must_change_password"] is True
    assert first == data(http.post(f"{BASE}/employees", headers=create_headers, json=account))
    data(http.post(f"{BASE}/employees", headers=create_headers,
                   json={**account, "initial_password": WRONG}), 409, "IDEMPOTENCY_CONFLICT")
    data(http.post(f"{BASE}/employees", headers=idem(headers),
                   json={**account, "username": name.upper()}), 409, "STATE_CONFLICT")
    new_staff = UUID(first["id"])
    with factory() as db:
        assert verify_password(PASSWORD, db.get(EmployeeAccount, new_staff).password_hash)
        created = db.scalars(sa.select(AuditLog).filter_by(store_id=store, action="employee_created")).all()
        assert len(created) == 1 and created[0].actor_id == admin
        assert PASSWORD not in str(created[0].after_data)

    path = f"{BASE}/employees/{ops}/store-authorizations"
    data(http.post(path, headers=idem(headers), json={"store_id": str(other_store)}), 403, "FORBIDDEN")
    assert data(http.post(path, headers=idem(headers), json={"store_id": str(store)}))["status"] == "active"
    data(http.post("/api/v1/employee/session/store", headers=ops_headers, json={"store_id": str(store)}))
    revoke_headers = idem(headers)
    for _ in range(2):
        assert data(http.delete(f"{path}/{store}", headers=revoke_headers))["status"] == "revoked"
    profile = data(http.get("/api/v1/employee/me", headers=ops_headers))
    assert profile["role"] == "operations" and profile["current_store_id"] is None
    assert {s["id"]: s["authorization_status"] for s in profile["stores"]} == {
        str(store): "revoked", str(other_store): "active",
    }
    data(http.post("/api/v1/employee/session/store", headers=ops_headers, json={"store_id": str(other_store)}))
    assert data(http.get("/api/v1/buyer/me", headers=buyer_headers))["role"] == "buyer"
    assert data(http.post(path, headers=idem(headers), json={"store_id": str(store)}))["status"] == "active"
    audit = data(http.get(f"{BASE}/audit-logs", headers=headers, params={"action": "store_access_revoked"}))
    assert audit["total"] == 1 and audit["items"][0]["after_data"] == {
        "authorization_status": "revoked", "role": "operations", "transfers": [],
    }
    assert all(row["stores"][0]["id"] == str(store) for row in data(http.get(f"{BASE}/employees", headers=headers))["items"])
    evidence("GOV-HTTP-01", store_id=str(store), created_employee_id=str(new_staff), second_store_id=str(other_store))


def test_governance_handover_and_concurrent_last_admin(qa):
    http, factory, _ = qa
    admin, admin_name, (store,) = make_employee(factory, role="store_admin")
    successor_admin, second_name, _ = make_employee(factory, role="store_admin", shop_count=0)
    owner, _, _ = make_employee(factory, shop_count=0)
    recipient, _, _ = make_employee(factory, shop_count=0)
    for worker in (owner, recipient):
        authorize(factory, worker, store)
    headers = employee_headers(http, admin_name)
    with factory.begin() as db:
        plan = PurchasePlan(store_id=store, title="QA handover", created_by_employee_id=owner)
        db.add(plan)
        db.flush()
        plan_id = plan.id
    rows = data(http.get(f"{BASE}/employees", headers=headers))["items"]
    assert next(row for row in rows if row["id"] == str(owner))["pending_count"] == 1
    items = data(http.get(f"{BASE}/employees/{owner}/handover-items", headers=headers))
    assert [item["id"] for item in items["items"]] == [str(plan_id)]
    assert [employee["id"] for employee in items["recipients"]] == [str(recipient)]

    path = f"{BASE}/employees/{owner}/handover"
    revoke = f"{BASE}/employees/{owner}/store-authorizations/{store}"
    data(http.delete(revoke, headers=idem(headers)), 409, "STATE_CONFLICT")
    data(http.post(path, headers=idem(headers), json={"reason": "QA", "items": []}), 409, "STATE_CONFLICT")
    entry = {"id": str(plan_id), "type": "purchase_plan", "to_employee_id": str(admin)}
    data(http.post(path, headers=idem(headers), json={"reason": "QA", "items": [entry]}), 409, "STATE_CONFLICT")
    handover_headers = idem(headers)
    for _ in range(2):
        assert data(http.post(path, headers=handover_headers, json={
            "reason": "QA handover", "items": [{**entry, "to_employee_id": str(recipient)}],
        }))["status"] == "revoked"
    with factory() as db:
        plan = db.get(PurchasePlan, plan_id)
        assert plan.created_by_employee_id == owner and plan.assignee_employee_id == recipient
        assert plan.status == "draft"
        assert db.scalar(sa.select(sa.func.count()).select_from(AuditLog).filter_by(
            store_id=store, action="employee_handover", target_id=owner,
        )) == 1
    data(http.delete(f"{BASE}/employees/{admin}/store-authorizations/{store}",
                     headers=idem(headers)), 409, "STATE_CONFLICT")
    authorize(factory, successor_admin, store)
    second = employee_headers(http, second_name)

    def revoke_self(current, identity):
        return http.delete(f"{BASE}/employees/{identity}/store-authorizations/{store}", headers=idem(current))

    with ThreadPoolExecutor(max_workers=2) as pool:
        a = pool.submit(revoke_self, headers, admin)
        b = pool.submit(revoke_self, second, successor_admin)
        assert sorted([a.result().status_code, b.result().status_code]) == [200, 409]
    with factory() as db:
        assert db.scalar(sa.select(sa.func.count()).select_from(EmployeeStoreAuthorization).where(
            EmployeeStoreAuthorization.store_id == store,
            EmployeeStoreAuthorization.status == "active",
            EmployeeStoreAuthorization.employee_account_id.in_([admin, successor_admin]),
        )) == 1
    evidence("GOV-HTTP-02", store_id=str(store), transferred_plan_id=str(plan_id))


def test_governance_security_history_uses_store_scope_and_safe_projections(qa):
    http, factory, _ = qa
    admin, name, (store,) = make_employee(factory, role="store_admin")
    ops, ops_name, (other,) = make_employee(factory)
    authorize(factory, ops, store)
    headers = employee_headers(http, name)
    data(login(http, "employee", ops_name, WRONG), 401, "AUTH_INVALID")
    with factory.begin() as db:
        now = clock(db)
        events = [
            SecurityEvent(store_id=other, event_type="audit_alert", severity="high",
                          occurred_at=now, details={"token": "NEVER_VISIBLE"}),
            SecurityEvent(event_type="audit_alert", severity="high", occurred_at=now),
        ]
        confirm = OperationConfirmation(
            store_id=store, action_type="over_receipt", actor_employee_id=ops,
            target_type="purchase_receipt", target_id=uuid4(), decision="confirmed",
            confirmation_no=f"qa-{uuid4().hex}", idempotency_key=str(uuid4()),
            snapshot={"password": "NEVER_VISIBLE"},
        )
        historical = SecurityEvent(
            store_id=store, event_type="audit_alert", severity="high", occurred_at=now - timedelta(days=45),
        )
        db.add_all([*events, confirm, historical])
        db.flush()
        hidden = [event.id for event in events]
        confirm_id = confirm.id
        historical_id = str(historical.id)

    for event in hidden:
        data(http.get(f"{BASE}/security/events/{event}", headers=headers), 404, "NOT_FOUND")
    response = http.get(f"{BASE}/security/events/{confirm_id}", headers=headers)
    assert data(response)["result"] == "confirmed"
    assert "NEVER_VISIBLE" not in response.text
    filtered = data(http.get(f"{BASE}/security/events", headers=headers, params={
        "event_type": "login_failed", "severity": "warning", "actor": ops_name, "page_size": 1,
    }))
    assert filtered["total"] == 1 and filtered["items"][0]["store_id"] == str(store)
    assert filtered["items"][0]["result"] == "denied"
    cutoff = (now - timedelta(days=30)).isoformat()
    recent = data(http.get(f"{BASE}/security/events", headers=headers, params={
        "from": cutoff, "event_type": "audit_alert",
    }))
    history = data(http.get(f"{BASE}/security/events", headers=headers, params={
        "to": cutoff, "event_type": "audit_alert",
    }))
    assert recent["total"] == 0
    assert [entry["id"] for entry in history["items"]] == [historical_id]
    data(http.get(f"{BASE}/security/events", headers=headers, params={"from": "2026-12-10T00:00:00Z",
                                                                     "to": "2026-12-09T00:00:00Z"}), 422, "VALIDATION_ERROR")
    evidence("GOV-HTTP-03", store_id=str(store), confirmed_event_id=str(confirm_id), administrator_id=str(admin))


def test_governance_analytics_aggregates_current_store_and_operator_assignments(qa):
    http, factory, _ = qa
    _, admin, (current, other) = make_employee(factory, role="store_admin", shop_count=2)
    operator, ops_name, (unmanaged,) = make_employee(factory)
    for store in (current, other):
        authorize(factory, operator, store)
    buyer_id = UUID(register(http, "ga_" + uuid4().hex[:12])["buyer_id"])
    with factory.begin() as db:
        now = clock(db)
        seed_catalog(db, [db.get_one(Store, current)])
        product = db.scalar(sa.select(Product).filter_by(store_id=current).limit(1))
        checkout = Checkout(buyer_account_id=buyer_id, shipping_address={},
                            idempotency_key=str(uuid4()), status="paid")
        db.add(checkout)
        db.flush()
        for store, amount in ((current, 24), (other, 72), (unmanaged, 96)):
            db.add(SalesOrder(
                checkout_id=checkout.id, store_id=store, buyer_account_id=buyer_id, order_no=uuid4().hex,
                status="paid", currency="USD", subtotal=amount, total_amount=amount, shipping_address={},
                idempotency_key=str(uuid4()), simulated=True,
            ))
        for age, qty, version in ((0, 3, 1), (0, 8, 2), (8, 15, 1)):
            db.add(DailySale(
                store_id=current, product_id=product.id, marketplace="US", units_sold=qty,
                stat_date=now.date() - timedelta(days=age), data_as_of=now,
                source="imported", version=version,
            ))
        db.add_all([
            PurchasePlan(store_id=current, created_by_employee_id=operator, title="本店采购"),
            PurchasePlan(store_id=other, created_by_employee_id=operator, title="另一店采购"),
            ServiceTicket(store_id=current, buyer_account_id=buyer_id, ticket_type="pre_sales",
                          status="processing", assignee_employee_id=operator),
            ServiceTicket(store_id=current, buyer_account_id=buyer_id, ticket_type="after_sales",
                          status="waiting_assignment"),
            ServiceTicket(store_id=other, buyer_account_id=buyer_id, ticket_type="pre_sales",
                          status="processing", assignee_employee_id=operator),
        ])

    headers = employee_headers(http, admin)
    path = f"{BASE}/analytics"
    select = "/api/v1/employee/session/store"
    data(http.get(path, headers=headers), 403, "FORBIDDEN")
    other_headers = employee_headers(http, ops_name)
    data(http.post(select, headers=other_headers, json={"store_id": str(current)}))
    data(http.get(path, headers=other_headers), 403, "FORBIDDEN")
    data(http.post(select, headers=headers, json={"store_id": str(unmanaged)}), 403, "FORBIDDEN")
    data(http.post(select, headers=headers, json={"store_id": str(current)}))

    overview = data(http.get(path, headers=headers))
    assert overview["store_id"] == str(current)
    assert overview["metrics"]["new_orders"] == overview["metrics"]["simulated_orders"] == 1
    assert overview["metrics"]["paid_order_amount"] == {"amount": "24.0000", "currency": "USD"}
    assert overview["metrics"]["active_products"] == overview["metrics"]["active_skus"] == 3
    assert overview["metrics"]["pending_service_tickets"] == overview["metrics"]["pending_after_sales_tickets"] == 1
    assert overview["team"]["total"] == 1
    employee, = overview["team"]["items"]
    assert employee["id"] == str(operator)
    assert [employee[key] for key in ("pending_procurement", "pending_service", "pending_after_sales")] == [1, 1, 0]
    assert "email" not in employee
    assert [day["units_sold"] for day in overview["series"]] == [None] * 6 + [8]
    month = data(http.get(path, headers=headers, params={"range": "30d"}))["series"]
    assert len(month) == 30 and month[-9]["units_sold"] == 15
    today = data(http.get(path, headers=headers, params={"range": "today"}))["series"]
    assert len(today) == 1 and today[0]["sources"] == ["imported"]

    with factory.begin() as db:
        variants = db.scalars(sa.select(Product).where(Product.store_id == current).order_by(Product.id)).all()
        for number, variant in enumerate(variants[:2], 1):
            variant.attributes = {**variant.attributes, "variant_family": "example-family",
                                  "family_title": "同款不同容量", "capacity_ml": number * 100}
    grouped = data(http.get(path, headers=headers))["metrics"]
    buyer_catalog = data(http.get(f"/api/v1/buyer/stores/{current}"))["products"]
    assert grouped["active_products"] == buyer_catalog["total"] == 2
    assert grouped["active_skus"] == 3

    data(http.post(select, headers=headers, json={"store_id": str(other)}))
    switched = data(http.get(path, headers=headers))
    assert switched["store_id"] == str(other)
    assert switched["metrics"]["paid_order_amount"]["amount"] == "72.0000"
    assert switched["metrics"]["pending_after_sales_tickets"] == 0
    assert all(day["units_sold"] is None for day in switched["series"])
    evidence("GOV-HTTP-04", analyzed_store=str(current), switched_store=str(other))


def test_security_inbox_states_are_private_and_preserve_source_records(qa):
    http, factory, _ = qa
    _, first, (store,) = make_employee(factory, role="store_admin")
    second_id, second, _ = make_employee(factory, role="store_admin", shop_count=0)
    _, operator, (outside,) = make_employee(factory)
    authorize(factory, second_id, store)
    with factory.begin() as db:
        now = clock(db)
        local = SecurityEvent(store_id=store, event_type="audit_alert", severity="high", occurred_at=now)
        foreign = SecurityEvent(store_id=outside, event_type="audit_alert", severity="high", occurred_at=now)
        db.add_all([local, foreign])
        db.flush()
        event_id, other_id = local.id, foreign.id

    first_headers = employee_headers(http, first)
    second_headers = employee_headers(http, second)
    path = f"{BASE}/security/events"
    update = f"{BASE}/security/inbox"
    entry = {"id": str(event_id), "source": "security_event"}
    other = {"id": str(other_id), "source": "security_event"}

    def inbox(headers, status=None):
        params = {"read_status": status} if status else {}
        return data(http.get(path, headers=headers, params=params))["items"]

    def change(headers, action, entries):
        return http.patch(update, headers=headers, json={"action": action, "events": entries})

    assert len(inbox(first_headers, "unread")) == 1
    data(change(first_headers, "read", [entry, other]), 404, "NOT_FOUND")
    assert inbox(first_headers, "read") == []
    data(change(employee_headers(http, operator), "delete", [other]), 403, "FORBIDDEN")
    data(change(first_headers, "read", [entry, entry]))
    assert inbox(first_headers, "read")[0]["is_read"] is True
    assert inbox(second_headers, "unread")[0]["is_read"] is False
    data(change(first_headers, "unread", [entry]))
    assert inbox(first_headers, "unread")[0]["is_read"] is False
    for _ in range(2):
        data(change(first_headers, "delete", [entry]))
    assert inbox(first_headers) == []
    data(http.get(f"{path}/{event_id}", headers=first_headers), 404, "NOT_FOUND")
    assert data(http.get(f"{path}/{event_id}", headers=second_headers))["id"] == str(event_id)
    with factory() as db:
        assert db.get(SecurityEvent, event_id) is not None
    evidence("GOV-HTTP-05", retained_event=str(event_id))
