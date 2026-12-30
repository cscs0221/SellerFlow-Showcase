"""Real loopback HTTP checks. Activate only on a dedicated QA database."""

import hashlib
import json
import os
import re
from datetime import timedelta
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
import sqlalchemy as sa
from app.core.database import get_session_factory
from app.models.accounts import (
    BuyerAccount,
    EmployeeAccount,
    EmployeeStoreAuthorization,
)
from app.models.auth import AuthAttemptBucket, BuyerSession, EmployeeSession
from app.models.operations import AuditLog
from app.services.auth_limits import clock
from app.services.passwords import verify_password
from test_auth import NEW_PASSWORD, PASSWORD, WRONG, make_employee


@pytest.fixture
def qa():
    url = os.getenv("SELLERFLOW_QA_HTTP_URL")
    if not url:
        pytest.skip("A dedicated QA HTTP server is required")
    assert re.fullmatch(r"http://127\.0\.0\.1:[0-9]+", url)
    run_id = os.environ["SELLERFLOW_QA_RUN_ID"]
    assert re.fullmatch(r"[a-f0-9]{8}", run_id)
    factory = get_session_factory()
    with factory.begin() as db:
        assert (
            db.scalar(sa.text("SELECT current_database()"))
            == f"sellerflow_auth_test_qa_{run_id}"
        )
        # Independent scenarios share the loopback IP. Keep limits active within each test.
        db.execute(sa.update(AuthAttemptBucket).where(
            AuthAttemptBucket.scope == "registration",
        ).values(attempts=[]))
    with httpx.Client(
        base_url=url,
        trust_env=False,
        timeout=10,
        limits=httpx.Limits(max_keepalive_connections=0),
    ) as http:
        yield http, factory, run_id


def data(response, status=200, code="OK"):
    assert response.status_code == status
    assert response.headers["content-type"].startswith("application/json")
    reply = response.json()
    assert set(reply) == {"code", "message", "data"}
    assert reply["code"] == code
    return reply["data"]


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def login(http, portal, account, password=PASSWORD):
    return http.post(
        f"/api/v1/{portal}/auth/login", json={"account": account, "password": password}
    )


def register(http, name):
    payload = {
        "username": name,
        "email": f"{name}@example.invalid",
        "password": PASSWORD,
        "confirm_password": PASSWORD,
        "role": "store_admin",
    }
    return data(http.post("/api/v1/buyer/auth/register", json=payload), 201)


def evidence(label, **identifiers):
    path = os.getenv("SELLERFLOW_QA_EVIDENCE")
    if path:
        with Path(path).open("a", encoding="utf-8") as output:
            output.write(json.dumps({"test": label, **identifiers}) + "\n")


def test_http_buyer_registration_login_and_logout(qa):
    http, factory, run = qa
    buyer_name = f"qa_{run}_buyer"
    buyer_id = UUID(register(http, buyer_name)["buyer_id"])
    data(http.get("/api/v1/buyer/me"), 401, "AUTH_REQUIRED")
    with factory() as db:
        assert db.get(BuyerAccount, buyer_id).password_hash.startswith("$argon2id$")
        assert (
            db.scalar(sa.select(BuyerSession.id).filter_by(buyer_account_id=buyer_id))
            is None
        )

    first = data(login(http, "buyer", f"  {buyer_name.upper()} "))
    second = data(login(http, "buyer", buyer_name))["access_token"]
    assert first["profile"]["role"] == "buyer" and first["expires_in"] == 1800
    headers = bearer(first["access_token"])
    assert data(http.get("/api/v1/buyer/me", headers=headers))["id"] == str(buyer_id)
    data(http.get("/api/v1/employee/me", headers=headers), 401, "AUTH_INVALID")
    data(login(http, "employee", buyer_name), 401, "AUTH_INVALID")
    for _ in range(2):
        assert data(http.post("/api/v1/buyer/auth/logout", headers=headers)) is None
    data(http.get("/api/v1/buyer/me", headers=headers), 401, "AUTH_INVALID")
    data(http.get("/api/v1/buyer/me", headers=bearer(second)))
    with factory() as db:
        rows = db.scalars(
            sa.select(BuyerSession).filter_by(buyer_account_id=buyer_id)
        ).all()
        assert len(rows) == 2
        assert sum(row.revoked_at is not None for row in rows) == 1
        assert {row.token_digest for row in rows} == {
            hashlib.sha256(token.encode()).digest()
            for token in (first["access_token"], second)
        }
        evidence(
            "HTTP-01", buyer_id=str(buyer_id), session_ids=[str(row.id) for row in rows]
        )


@pytest.mark.parametrize(
    ("password", "accepted"),
    [
        pytest.param("Ab1cde😀", False, id="seven-code-points"),
        pytest.param("Ab1cdef😀", True, id="eight-code-points"),
        pytest.param("Ab1" + "😀" * 17, True, id="twenty-code-points"),
        pytest.param("Ab1" + "😀" * 18, False, id="twenty-one-code-points"),
        pytest.param("Ab1cdef\u0085", False, id="unicode-whitespace"),
    ],
)
def test_http_registration_password_unicode_boundaries(qa, password, accepted):
    http, factory, run = qa
    name = f"qa_{run}_{uuid4().hex[:6]}"
    response = http.post(
        "/api/v1/buyer/auth/register",
        json={
            "username": name,
            "email": f"{name}@example.invalid",
            "password": password,
            "confirm_password": password,
        },
    )
    if not accepted:
        assert "password" in data(response, 422, "VALIDATION_ERROR")["fields"]
        with factory() as db:
            assert db.scalar(sa.select(BuyerAccount.id).filter_by(username=name)) is None
        return

    buyer_id = UUID(data(response, 201)["buyer_id"])
    assert data(login(http, "buyer", name, password))["profile"]["id"] == str(buyer_id)
    with factory() as db:
        assert verify_password(password, db.get(BuyerAccount, buyer_id).password_hash)
    evidence("HTTP-08", buyer_id=str(buyer_id), character_count=len(password))


def test_http_employee_role_store_password_and_audit(qa):
    http, factory, run = qa
    employee_id, name, shops = make_employee(
        factory,
        role="store_admin",
        shop_count=2,
        first=True,
        name=f"qa_{run}_first",
    )
    result = data(login(http, "employee", name))
    headers = bearer(result["access_token"])
    assert (
        result["profile"]["must_change_password"]
        and result["profile"]["current_store_id"] is None
    )
    data(
        http.post(
            "/api/v1/employee/session/store",
            headers=headers,
            json={"store_id": str(shops[0])},
        ),
        403,
        "FORBIDDEN",
    )
    changed = http.post(
        "/api/v1/employee/me/password",
        headers=headers,
        json={"old_password": PASSWORD, "new_password": NEW_PASSWORD},
    )
    assert data(changed) is None
    data(http.get("/api/v1/employee/me", headers=headers), 401, "AUTH_INVALID")
    data(login(http, "employee", name), 401, "AUTH_INVALID")
    headers = bearer(data(login(http, "employee", name, NEW_PASSWORD))["access_token"])
    selected = data(
        http.post(
            "/api/v1/employee/session/store",
            headers=headers,
            json={"store_id": str(shops[1]), "role": "operations"},
        )
    )
    assert (
        selected["current_store_id"] == str(shops[1])
        and selected["role"] == "store_admin"
    )
    assert data(http.get("/api/v1/employee/me", headers=headers))[
        "current_store_id"
    ] == str(shops[1])
    data(http.get("/api/v1/buyer/me", headers=headers), 401, "AUTH_INVALID")
    assert data(http.post("/api/v1/employee/auth/logout", headers=headers)) is None
    with factory() as db:
        record = db.get(EmployeeAccount, employee_id)
        assert not record.must_change_password and verify_password(
            NEW_PASSWORD, record.password_hash
        )
        logs = db.scalars(
            sa.select(AuditLog).filter_by(
                target_id=employee_id, action="employee_password_changed"
            )
        ).all()
        assert len(logs) == 1 and logs[0].after_data == {"must_change_password": False}
        sessions = db.scalars(
            sa.select(EmployeeSession).filter_by(employee_account_id=employee_id)
        ).all()
        assert sorted(str(row.current_store_id) for row in sessions) == sorted(
            ["None", str(shops[1])]
        )
        assert all(row.revoked_at is not None for row in sessions)
        evidence(
            "HTTP-02",
            employee_id=str(employee_id),
            store_ids=list(map(str, shops)),
            audit_ids=[str(row.id) for row in logs],
            session_ids=[str(row.id) for row in sessions],
        )


@pytest.mark.parametrize("action", ["switch", "password"])
def test_http_regression_revoked_scope_survives_rejected_action(qa, action):
    http, factory, run = qa
    employee_id, name, shops = make_employee(
        factory, shop_count=2, name=f"qa_{run}_{action}"
    )
    token = data(login(http, "employee", name))["access_token"]
    headers = bearer(token)
    url = "/api/v1/employee/session/store"
    data(http.post(url, headers=headers, json={"store_id": str(shops[0])}))
    with factory.begin() as db:
        grant = db.scalar(
            sa.select(EmployeeStoreAuthorization).filter_by(
                employee_account_id=employee_id, store_id=shops[0]
            )
        )
        grant.status, grant.revoked_at = "revoked", clock(db)
    if action == "switch":
        data(
            http.post(url, headers=headers, json={"store_id": str(shops[0])}),
            403,
            "FORBIDDEN",
        )
    else:
        data(
            http.post(
                "/api/v1/employee/me/password",
                headers=headers,
                json={"old_password": WRONG, "new_password": NEW_PASSWORD},
            ),
            401,
            "AUTH_INVALID",
        )
    with factory() as db:
        session = db.scalar(
            sa.select(EmployeeSession).filter_by(employee_account_id=employee_id)
        )
        assert session.current_store_id is None
        evidence(
            "HTTP-03",
            rejected_action=action,
            employee_id=str(employee_id),
            store_ids=list(map(str, shops)),
            session_id=str(session.id),
        )
    assert data(http.post(url, headers=headers, json={"store_id": str(shops[1])}))[
        "current_store_id"
    ] == str(shops[1])


def test_http_regression_distinguishes_wrong_password_and_expired_session(qa):
    http, factory, run = qa
    employee_id, name, shops = make_employee(
        factory, first=True, name=f"qa_{run}_expire"
    )
    headers = bearer(data(login(http, "employee", name))["access_token"])
    url = "/api/v1/employee/me/password"
    payload = {"old_password": WRONG, "new_password": NEW_PASSWORD}
    rejected = data(http.post(url, headers=headers, json=payload), 401, "AUTH_INVALID")
    assert rejected and "old_password" in rejected["fields"]

    with factory.begin() as db:
        session = db.scalar(
            sa.select(EmployeeSession).filter_by(employee_account_id=employee_id)
        )
        session.created_at = clock(db) - timedelta(hours=9)
        session.expires_at = session.created_at + timedelta(hours=8)
        session_id = str(session.id)
    assert (
        data(http.post(url, headers=headers, json=payload), 401, "AUTH_INVALID") is None
    )
    with factory() as db:
        assert db.get(EmployeeAccount, employee_id).must_change_password
        assert not db.scalar(sa.select(AuditLog.id).filter_by(target_id=employee_id))
    evidence(
        "HTTP-04",
        employee_id=str(employee_id),
        store_ids=list(map(str, shops)),
        session_id=session_id,
    )


@pytest.mark.parametrize(
    "payload",
    [
        r'{"account":"\ud800","password":"ValidPass1"}',
        '{"account":"' + "a" * 255 + '","password":"ValidPass1"}',
    ],
)
def test_http_regression_invalid_login_input_remains_a_client_error(qa, payload):
    http, factory, _ = qa
    with factory() as db:
        before = db.scalar(sa.select(sa.func.count()).select_from(AuthAttemptBucket))
    for portal in ("buyer", "employee"):
        response = http.post(
            f"/api/v1/{portal}/auth/login",
            content=payload,
            headers={"Content-Type": "application/json"},
        )
        assert "account" in data(response, 422, "VALIDATION_ERROR")["fields"]
    with factory() as db:
        assert (
            db.scalar(sa.select(sa.func.count()).select_from(AuthAttemptBucket))
            == before
        )


def test_http_openapi_and_documented_route_gaps(qa):
    http, _, run = qa
    spec = http.get("/openapi.json").json()
    document = (
        Path(__file__).resolve().parents[1] / "docs" / "api.md"
    ).read_text()
    rows = re.findall(
        r"^\| ([A-K]\d+) \| `(GET|POST|PUT|PATCH|DELETE) (/api/v1/[^\s`]+)` \|",
        document,
        re.MULTILINE,
    )
    documented = {(method.lower(), path): code for code, method, path in rows}
    actual = {
        (method, path) for path, verbs in spec["paths"].items() for method in verbs
    }
    auth_baseline = {
        key for key, code in documented.items() if re.fullmatch(r"A[1-9]", code)
    }
    assert len(auth_baseline) == 9 and auth_baseline <= actual
    assert len(documented) == len(rows)

    buyer = f"qa_{run}_prober"
    register(http, buyer)
    buyer_token = data(login(http, "buyer", buyer))["access_token"]
    registered_paths = set(spec["paths"])
    gaps = []
    for (method, path), case_id in documented.items():
        if (method, path) in actual:
            continue
        url = re.sub(r"\{[^}]+\}", lambda _: str(uuid4()), path)
        headers = bearer(buyer_token) if path.startswith("/api/v1/buyer/") else {}
        response = http.request(method, url, headers=headers)
        expected = (405, "BAD_REQUEST") if path in registered_paths else (404, "NOT_FOUND")
        assert data(response, *expected) is None
        gaps.append(case_id)
    evidence(
        "HTTP-07",
        registered=sorted(documented[key] for key in actual & documented.keys()),
        unimplemented=gaps,
    )
