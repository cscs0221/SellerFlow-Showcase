import hashlib
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from ipaddress import ip_address
from uuid import UUID, uuid4

import pytest
import sqlalchemy as sa
from fastapi.testclient import TestClient

from app.core.api_errors import ApiError
from app.core.database import get_session_factory
from app.main import app
from app.models.accounts import (
    BuyerAccount,
    EmployeeAccount,
    EmployeeStoreAuthorization,
    Store,
)
from app.models.auth import AuthAttemptBucket, BuyerSession, EmployeeSession
from app.models.operations import AuditLog, SecurityEvent
from app.services.auth import require_employee_store
from app.services.auth_limits import clock
from app.services.passwords import hash_password, verify_password

BASE = "/api/v1"
PASSWORD = "AuthTest2026"
NEW_PASSWORD = "Updated2026"
WRONG = "WrongPassword2026"


@pytest.fixture(scope="module")
def sessions():
    import os

    if os.getenv("SELLERFLOW_AUTH_DB_TESTS") != "1":
        pytest.skip("Set SELLERFLOW_AUTH_DB_TESTS=1 with an isolated database")
    factory = get_session_factory()
    with factory() as db:
        name = db.scalar(sa.text("SELECT current_database()"))
    assert name.startswith("sellerflow_auth_test"), (
        "auth writes require an isolated test DB"
    )
    return factory


@pytest.fixture
def client(sessions):
    suffix = uuid4().int % (16**6)
    address = f"10.{suffix >> 16}.{(suffix >> 8) & 255}.{suffix & 255}"
    with TestClient(app, client=(address, 10000)) as browser:
        yield browser


def login(client, portal, account, password=PASSWORD, **claims):
    return client.post(
        f"{BASE}/{portal}/auth/login",
        json={
            "account": account,
            "password": password,
            **claims,
        },
    )


def auth(token):
    return {"Authorization": f"Bearer {token}"}


def token(response):
    assert response.status_code == 200, response.json()
    return response.json()["data"]["access_token"]


@pytest.fixture
def new_buyer(client):
    name = "buyer_" + uuid4().hex[:12]
    email = name + "@example.invalid"
    response = client.post(
        f"{BASE}/buyer/auth/register",
        json={
            "username": f" {name} ",
            "email": email.upper(),
            "password": PASSWORD,
            "confirm_password": PASSWORD,
            "role": "store_admin",
        },
    )
    assert response.status_code == 201, response.json()
    return name, email, UUID(response.json()["data"]["buyer_id"])


def make_employee(
    factory, *, role="operations", shop_count=1, first=False, name=None, disabled=False
):
    name = name or "staff_" + uuid4().hex[:12]
    email = name + "@example.invalid"
    with factory.begin() as db:
        employee = EmployeeAccount(
            username=name,
            username_normalized=name,
            email=email,
            email_normalized=email,
            display_name=name,
            role=role,
            must_change_password=first,
            password_hash=hash_password(PASSWORD),
            status="disabled" if disabled else "active",
        )
        shops = [
            Store(
                name=f"Auth isolated shop {idx}",
                slug=uuid4().hex,
                currency="USD",
                timezone="UTC",
            )
            for idx in range(shop_count)
        ]
        db.add_all([employee, *shops])
        db.flush()
        for shop in shops:
            db.add(
                EmployeeStoreAuthorization(
                    employee_account_id=employee.id, store_id=shop.id
                )
            )
        return employee.id, name, [shop.id for shop in shops]


def assert_error(response, status, code):
    assert response.status_code == status, response.json()
    assert set(response.json()) == {"code", "message", "data"}
    assert response.json()["code"] == code
    return response.json()


def test_register_validation_and_secrets(client):
    response = client.post(
        f"{BASE}/buyer/auth/register",
        json={
            "username": "边",
            "email": "invalid",
            "password": "Private",
            "confirm_password": "",
        },
    )
    error = assert_error(response, 422, "VALIDATION_ERROR")
    assert set(error["data"]["fields"]) == {
        "username",
        "email",
        "password",
        "confirm_password",
    }
    assert "Private" not in response.text
    mismatch = client.post(
        f"{BASE}/buyer/auth/register",
        json={
            "username": "valid_user",
            "email": "valid@example.invalid",
            "password": PASSWORD,
            "confirm_password": WRONG,
        },
    )
    assert (
        "confirm_password"
        in assert_error(mismatch, 422, "VALIDATION_ERROR")["data"]["fields"]
    )
    empty = login(client, "buyer", "  ", "")
    assert set(assert_error(empty, 422, "VALIDATION_ERROR")["data"]["fields"]) == {
        "account",
        "password",
    }


@pytest.mark.parametrize("conflict", ["username", "email"])
def test_concurrent_registration(client, sessions, conflict):
    suffix = uuid4().hex[:10]
    name = "race_" + suffix
    email = name + "@example.invalid"
    payloads = [
        {
            "username": name,
            "email": email,
            "password": PASSWORD,
            "confirm_password": PASSWORD,
        },
        {
            "username": f" {name.upper()} " if conflict == "username" else name + "b",
            "email": email.upper() if conflict == "email" else "b" + email,
            "password": PASSWORD,
            "confirm_password": PASSWORD,
        },
    ]
    with ThreadPoolExecutor(max_workers=2) as executor:
        responses = list(
            executor.map(
                lambda payload: client.post(
                    f"{BASE}/buyer/auth/register", json=payload
                ),
                payloads,
            )
        )
    assert sorted(response.status_code for response in responses) == [201, 409]
    duplicate = next(response for response in responses if response.status_code == 409)
    assert conflict in assert_error(duplicate, 409, "STATE_CONFLICT")["data"]["fields"]
    with sessions() as db:
        column = (
            BuyerAccount.username_normalized
            if conflict == "username"
            else BuyerAccount.email_normalized
        )
        assert (
            db.scalar(
                sa.select(sa.func.count())
                .select_from(BuyerAccount)
                .where(
                    column == (name if conflict == "username" else email),
                )
            )
            == 1
        )


def test_registration_rate_limit_is_persistent_per_ip(client):
    base = {
        "username": "registration_burst",
        "email": f"{uuid4().hex}@example.invalid",
        "password": PASSWORD,
        "confirm_password": PASSWORD,
    }
    for index in range(21):
        response = client.post(
            f"{BASE}/buyer/auth/register",
            json={
                **base,
                "username": f"burst{index}_{base['email'][:8]}",
            },
        )
        assert response.status_code == (
            201 if index == 0 else 429 if index == 20 else 409
        )
    assert int(response.headers["Retry-After"]) > 0


def test_portal_isolation_and_current_account(client, sessions, new_buyer):
    name, email, buyer_id = new_buyer
    with sessions() as db:
        buyer = db.get(BuyerAccount, buyer_id)
        assert buyer.email == email
        assert buyer.password_hash.startswith("$argon2id$")
        assert verify_password(PASSWORD, buyer.password_hash)
        assert not db.scalar(
            sa.select(BuyerSession).filter_by(buyer_account_id=buyer_id)
        )

    result = login(client, "buyer", f"  {email.upper()} ", role="store_admin")
    buyer_token = token(result)
    assert result.json()["data"]["expires_in"] == 1800
    assert result.headers["cache-control"] == "no-store"
    assert result.json()["data"]["profile"]["role"] == "buyer"
    assert_error(login(client, "employee", name), 401, "AUTH_INVALID")
    employee, _name, _shops = make_employee(sessions, name=name)
    staff_token = token(login(client, "employee", name, role="store_admin"))
    assert (
        client.get(f"{BASE}/employee/me", headers=auth(staff_token)).json()["data"][
            "role"
        ]
        == "operations"
    )

    assert_error(
        client.get(f"{BASE}/employee/me", headers=auth(buyer_token)),
        401,
        "AUTH_INVALID",
    )
    assert_error(
        client.get(f"{BASE}/buyer/me", headers=auth(staff_token)), 401, "AUTH_INVALID"
    )
    assert_error(client.get(f"{BASE}/employee/me"), 401, "AUTH_REQUIRED")
    assert_error(client.post(f"{BASE}/employee/auth/register"), 404, "NOT_FOUND")
    assert_error(login(client, "buyer", name, " " + PASSWORD), 401, "AUTH_INVALID")
    assert client.get(f"{BASE}/buyer/me", headers=auth(buyer_token)).json()["data"][
        "id"
    ] == str(buyer_id)
    with sessions() as db:
        assert (
            db.scalar(
                sa.select(BuyerSession.token_digest).filter_by(
                    buyer_account_id=buyer_id
                )
            )
            == hashlib.sha256(buyer_token.encode()).digest()
        )
        assert db.get(EmployeeAccount, employee).last_login_at is not None


def test_cross_portal_lock_clears_after_wait_and_success(client, sessions, new_buyer):
    name, _, _ = new_buyer
    for entry in ("buyer", "employee", "buyer", "employee"):
        assert_error(login(client, entry, name, WRONG), 401, "AUTH_INVALID")
    fifth = login(client, "buyer", name.upper(), WRONG)
    assert_error(fifth, 429, "RATE_LIMITED")
    assert 899 <= int(fifth.headers["Retry-After"]) <= 900
    assert_error(login(client, "buyer", name), 429, "RATE_LIMITED")
    digest = hashlib.sha256(name.encode()).digest()
    with sessions.begin() as db:
        bucket = db.scalar(
            sa.select(AuthAttemptBucket).filter_by(
                scope="login", identifier_digest=digest
            )
        )
        assert len(bucket.attempts) == 5
        assert bucket.locked_until - bucket.attempts[-1] == timedelta(minutes=15)
        bucket.locked_until = clock(db) - timedelta(seconds=1)
    token(login(client, "buyer", name))
    assert_error(login(client, "employee", name), 401, "AUTH_INVALID")
    with sessions() as db:
        bucket = db.scalar(
            sa.select(AuthAttemptBucket).filter_by(
                scope="login", identifier_digest=digest
            )
        )
        assert len(bucket.attempts) == 1
        assert bucket.locked_until is None


def test_concurrent_login_counter_and_old_attempts(client, sessions, new_buyer):
    name, _, _ = new_buyer
    assert_error(login(client, "buyer", name, WRONG), 401, "AUTH_INVALID")
    digest = hashlib.sha256(name.encode()).digest()
    with sessions.begin() as db:
        bucket = db.scalar(
            sa.select(AuthAttemptBucket).filter_by(
                scope="login", identifier_digest=digest
            )
        )
        bucket.attempts = [clock(db) - timedelta(minutes=16)]
    with ThreadPoolExecutor(max_workers=5) as executor:
        statuses = list(
            executor.map(
                lambda portal: login(client, portal, name, WRONG).status_code,
                ["buyer", "employee", "employee", "buyer", "buyer"],
            )
        )
    assert sorted(statuses) == [401, 401, 401, 401, 429]
    with sessions() as db:
        bucket = db.scalar(
            sa.select(AuthAttemptBucket).filter_by(
                scope="login", identifier_digest=digest
            )
        )
        assert len(bucket.attempts) == 5
        assert all(
            instant > clock(db) - timedelta(minutes=15) for instant in bucket.attempts
        )


def test_forbidden_checks_do_not_count_against_login(client, sessions):
    employee, name, _ = make_employee(sessions, shop_count=0)
    for _ in range(2):
        assert (
            "未分配店铺"
            in assert_error(login(client, "employee", name), 403, "FORBIDDEN")[
                "message"
            ]
        )
    with sessions.begin() as db:
        db.get(EmployeeAccount, employee).status = "disabled"
    assert (
        "账号被停用"
        in assert_error(login(client, "employee", name), 403, "FORBIDDEN")["message"]
    )
    assert_error(login(client, "employee", name, WRONG), 401, "AUTH_INVALID")
    with sessions() as db:
        digest = hashlib.sha256(name.encode()).digest()
        bucket = db.scalar(
            sa.select(AuthAttemptBucket).filter_by(
                scope="login", identifier_digest=digest
            )
        )
        assert len(bucket.attempts) == 1
        event = db.scalar(
            sa.select(SecurityEvent).filter_by(
                event_type="login_failed", actor_id=employee
            )
        )
        assert event.details == {}


def test_logout_is_device_and_portal_scoped(client, sessions, new_buyer):
    name, _, _ = new_buyer
    _, employee, _ = make_employee(sessions)
    one = token(login(client, "buyer", name))
    other = token(login(client, "buyer", name))
    ops = token(login(client, "employee", employee))
    for _ in range(2):
        assert (
            client.post(f"{BASE}/buyer/auth/logout", headers=auth(one)).json()["data"]
            is None
        )
    assert_error(client.get(f"{BASE}/buyer/me", headers=auth(one)), 401, "AUTH_INVALID")
    assert client.get(f"{BASE}/buyer/me", headers=auth(other)).status_code == 200
    assert client.get(f"{BASE}/employee/me", headers=auth(ops)).status_code == 200
    assert (
        client.post(f"{BASE}/employee/auth/logout", headers=auth(ops)).status_code
        == 200
    )
    assert_error(
        client.get(f"{BASE}/employee/me", headers=auth(ops)), 401, "AUTH_INVALID"
    )
    assert client.get(f"{BASE}/buyer/me", headers=auth(other)).status_code == 200


def test_buyer_session_expires_after_inactivity(client, sessions, new_buyer):
    name, _, buyer_id = new_buyer
    access = token(login(client, "buyer", name))
    headers = auth(access)
    me = f"{BASE}/buyer/me"
    activity = f"{BASE}/buyer/auth/activity"
    with sessions.begin() as db:
        row = db.scalar(sa.select(BuyerSession).filter_by(buyer_account_id=buyer_id))
        assert timedelta(minutes=30, seconds=-5) <= row.expires_at - row.created_at < timedelta(minutes=31)
        row.expires_at = clock(db) + timedelta(minutes=20)
        original = row.expires_at

    assert 1190 <= client.get(me, headers=headers).json()["data"]["expires_in"] <= 1200
    with sessions() as db:
        row = db.scalar(sa.select(BuyerSession).filter_by(buyer_account_id=buyer_id))
        assert row.expires_at == original

    result = client.post(activity, headers=headers, json={"elapsed_ms": 10_000})
    assert result.status_code == 200, result.json()
    assert 1780 <= result.json()["data"]["expires_in"] <= 1790
    with sessions.begin() as db:
        row = db.scalar(sa.select(BuyerSession).filter_by(buyer_account_id=buyer_id))
        assert row.expires_at > original
        row.created_at = clock(db) - timedelta(minutes=31)
        row.expires_at = row.created_at + timedelta(minutes=30)

    assert "已过期" in assert_error(client.get(me, headers=headers), 401, "AUTH_INVALID")["message"]
    assert_error(client.post(activity, headers=headers, json={"elapsed_ms": 0}), 401, "AUTH_INVALID")
    assert client.post(f"{BASE}/buyer/auth/logout", headers=headers).status_code == 200
    assert client.post(f"{BASE}/buyer/auth/logout", headers=headers).status_code == 200


def test_shop_selection_and_revocation(client, sessions):
    employee, name, shops = make_employee(sessions, shop_count=2)
    response = login(client, "employee", name)
    bearer = token(response)
    headers = auth(bearer)
    assert response.json()["data"]["profile"]["current_store_id"] is None
    endpoint = f"{BASE}/employee/session/store"
    assert_error(
        client.post(endpoint, headers=headers, json={"store_id": str(uuid4())}),
        403,
        "FORBIDDEN",
    )
    profile = client.post(
        endpoint,
        headers=headers,
        json={
            "store_id": str(shops[0]),
            "role": "store_admin",
        },
    ).json()["data"]
    assert profile["current_store_id"] == str(shops[0])
    assert profile["role"] == "operations"
    with sessions() as db, pytest.raises(ApiError) as wrong_role:
        require_employee_store(db, bearer, role="store_admin")
    assert wrong_role.value.status == 403

    with sessions.begin() as db:
        grant = db.scalar(
            sa.select(EmployeeStoreAuthorization).filter_by(
                employee_account_id=employee,
                store_id=shops[0],
            )
        )
        grant.status, grant.revoked_at = "revoked", clock(db)
    with sessions() as db, pytest.raises(ApiError) as wrong_shop:
        require_employee_store(db, bearer, role="operations")
    assert wrong_shop.value.status == 403
    refreshed = client.get(f"{BASE}/employee/me", headers=headers).json()["data"]
    assert refreshed["current_store_id"] is None
    assert {
        store["id"]
        for store in refreshed["stores"]
        if store["authorization_status"] == "active"
    } == {str(shops[1])}
    assert_error(
        client.post(endpoint, headers=headers, json={"store_id": str(shops[0])}),
        403,
        "FORBIDDEN",
    )
    assert client.post(
        endpoint, headers=headers, json={"store_id": str(shops[1])}
    ).json()["data"]["current_store_id"] == str(shops[1])
    with sessions.begin() as db:
        db.get(Store, shops[1]).status = "disabled"
    assert (
        "未分配店铺"
        in assert_error(
            client.get(f"{BASE}/employee/me", headers=headers), 401, "AUTH_INVALID"
        )["message"]
    )
    with sessions() as db:
        assert db.scalar(
            sa.select(EmployeeSession.revoked_at).filter_by(
                employee_account_id=employee
            )
        )


def test_initial_password_change_audits_and_revokes_employee_sessions(client, sessions):
    employee, name, shops = make_employee(sessions, first=True, role="store_admin")
    response = login(client, "employee", name)
    access = token(response)
    other = token(login(client, "employee", name))
    headers = auth(access)
    assert response.json()["data"]["profile"]["role"] == "store_admin"
    assert response.json()["data"]["profile"]["must_change_password"] is True
    assert client.get(f"{BASE}/employee/me", headers=headers).status_code == 200
    assert_error(
        client.post(
            f"{BASE}/employee/session/store",
            headers=headers,
            json={"store_id": str(shops[0])},
        ),
        403,
        "FORBIDDEN",
    )
    endpoint = f"{BASE}/employee/me/password"
    assert_error(
        client.post(
            endpoint,
            headers=headers,
            json={"old_password": WRONG, "new_password": NEW_PASSWORD},
        ),
        401,
        "AUTH_INVALID",
    )
    assert_error(
        client.post(
            endpoint,
            headers=headers,
            json={"old_password": PASSWORD, "new_password": PASSWORD},
        ),
        422,
        "VALIDATION_ERROR",
    )
    assert (
        client.post(
            endpoint,
            headers=headers,
            json={
                "old_password": PASSWORD,
                "new_password": NEW_PASSWORD,
            },
        ).status_code
        == 200
    )
    for old_token in (access, other):
        assert_error(
            client.get(f"{BASE}/employee/me", headers=auth(old_token)),
            401,
            "AUTH_INVALID",
        )
    assert_error(login(client, "employee", name), 401, "AUTH_INVALID")
    logged_in = login(client, "employee", name, NEW_PASSWORD)
    token(logged_in)
    assert logged_in.json()["data"]["profile"]["must_change_password"] is False
    assert logged_in.json()["data"]["profile"]["current_store_id"] == str(shops[0])
    with sessions() as db:
        audit = db.scalar(
            sa.select(AuditLog).filter_by(
                target_id=employee, action="employee_password_changed"
            )
        )
        assert audit.before_data == {"must_change_password": True}
        assert audit.after_data == {"must_change_password": False}
        assert audit.store_id == shops[0]
        assert db.get(EmployeeAccount, employee).password_hash.startswith("$argon2id$")


def test_new_source_ip_has_separate_failure_bucket(client, sessions, new_buyer):
    name, _, _ = new_buyer
    for _ in range(5):
        login(client, "buyer", name, WRONG)
    with TestClient(app, client=("198.51.100.30", 22222)) as second_client:
        assert token(login(second_client, "buyer", name))
    with sessions() as db:
        digest = hashlib.sha256(name.encode()).digest()
        records = db.scalars(
            sa.select(AuthAttemptBucket).filter_by(
                scope="login", identifier_digest=digest
            )
        ).all()
        assert len(records) == 1 and records[0].source_ip != ip_address("198.51.100.30")
