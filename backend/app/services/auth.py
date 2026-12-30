import hashlib
from datetime import datetime, timedelta
from secrets import token_urlsafe
from typing import TypeVar
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.api_errors import ApiError, forbidden, unauthorized
from app.models.accounts import (
    BuyerAccount,
    EmployeeAccount,
    EmployeeStoreAuthorization,
    Store,
)
from app.models.auth import BuyerSession, EmployeeSession
from app.models.operations import AuditLog, SecurityEvent
from app.schemas.auth import (
    BuyerProfile,
    ChangePasswordRequest,
    EmployeeProfile,
    EmployeeStore,
    LoginRequest,
    LoginResult,
    RegisteredBuyer,
    RegisterRequest,
)
from app.services.auth_limits import (
    IPAddress,
    clock,
    limit_login,
    limit_registration,
    locked_bucket,
    record_failed_login,
)
from app.services.passwords import hash_password, verify_password

SESSION_TTL = timedelta(hours=8)
BUYER_IDLE_TTL = timedelta(minutes=30)
EMPLOYEE_ROLES = {"operations", "store_admin"}
NO_STORES = "未分配店铺，请联系管理员配置"
DISABLED = "账号被停用，请联系管理员"
SessionType = TypeVar("SessionType", BuyerSession, EmployeeSession)
AccountType = TypeVar("AccountType", BuyerAccount, EmployeeAccount)


def token_digest(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def register_buyer(
    db: Session, payload: RegisterRequest, ip: IPAddress
) -> RegisteredBuyer:
    limit_registration(db, ip)
    username = payload.username.lower()
    values = {
        "username": payload.username,
        "username_normalized": username,
        "email": payload.email,
        "email_normalized": payload.email,
        "password_hash": hash_password(payload.password),
    }
    buyer_id = db.execute(
        insert(BuyerAccount)
        .values(**values)
        .on_conflict_do_nothing()
        .returning(BuyerAccount.id)
    ).scalar_one_or_none()
    if buyer_id is None:
        occupied = db.execute(
            sa.select(
                BuyerAccount.username_normalized, BuyerAccount.email_normalized
            ).where(
                sa.or_(
                    BuyerAccount.username_normalized == username,
                    BuyerAccount.email_normalized == payload.email,
                )
            )
        ).all()
        fields = {}
        if any(name == username for name, _ in occupied):
            fields["username"] = "用户名已存在"
        if any(email == payload.email for _, email in occupied):
            fields["email"] = "邮箱已被注册"
        raise ApiError(409, "STATE_CONFLICT", "用户名或邮箱已存在", fields=fields)
    db.commit()
    return RegisteredBuyer(buyer_id=buyer_id)


def buyer_profile(account: BuyerAccount) -> BuyerProfile:
    return BuyerProfile.model_validate(account, from_attributes=True)


def employee_stores(db: Session, employee_id: UUID) -> list[EmployeeStore]:
    result = db.execute(
        sa.select(EmployeeStoreAuthorization, Store)
        .join(Store, Store.id == EmployeeStoreAuthorization.store_id)
        .where(EmployeeStoreAuthorization.employee_account_id == employee_id)
        .order_by(Store.name, Store.id)
        .with_for_update(read=True, of=(EmployeeStoreAuthorization, Store))
    )
    return [
        EmployeeStore(
            id=store.id,
            name=store.name,
            code=store.slug,
            site=store.shipping_market,
            currency=store.currency,
            timezone=store.timezone,
            authorization_status="active"
            if grant.status == store.status == "active"
            else "revoked",
            authorized_at=grant.granted_at,
            revoked_at=grant.revoked_at,
        )
        for grant, store in result
    ]


def active_store_ids(stores: list[EmployeeStore]) -> list[UUID]:
    return [store.id for store in stores if store.authorization_status == "active"]


def employee_profile(
    account: EmployeeAccount,
    stores: list[EmployeeStore],
    session: EmployeeSession,
) -> EmployeeProfile:
    return EmployeeProfile(
        id=account.id,
        username=account.username,
        display_name=account.display_name,
        email=account.email,
        status=account.status,
        role=account.role,
        stores=stores,
        current_store_id=session.current_store_id,
        must_change_password=account.must_change_password,
    )


def log_employee_security(
    db: Session, employee_id: UUID, event_type: str,
    store_ids: list[UUID], occurred_at: datetime,
) -> None:
    # Requests without an attributable store stay in the internal security log.
    for store_id in store_ids or [None]:
        db.add(SecurityEvent(
            store_id=store_id, event_type=event_type, severity="warning",
            actor_type="employee", actor_id=employee_id, occurred_at=occurred_at,
        ))


def authenticate(
    db: Session,
    account_type: type[AccountType],
    payload: LoginRequest,
    ip: IPAddress,
) -> tuple[AccountType, list[EmployeeStore]]:
    bucket = locked_bucket(db, "login", payload.account, ip)
    limit_login(bucket, clock(db))
    column = (
        account_type.email_normalized
        if "@" in payload.account
        else account_type.username_normalized
    )
    account = db.execute(
        sa.select(account_type).where(column == payload.account).with_for_update()
    ).scalar_one_or_none()
    if not verify_password(
        payload.password, account.password_hash if account else None
    ):
        now = clock(db)
        error = record_failed_login(bucket, now)
        if isinstance(account, EmployeeAccount):
            log_employee_security(
                db, account.id, "login_locked" if error.status == 429 else "login_failed",
                active_store_ids(employee_stores(db, account.id)), now,
            )
        db.commit()
        if error.status == 401:
            raise unauthorized(error.message)
        raise error

    if account is None:
        raise unauthorized("用户名、邮箱或密码错误")
    if account.status != "active":
        if isinstance(account, EmployeeAccount):
            log_employee_security(
                db, account.id, "disabled_employee_login",
                active_store_ids(employee_stores(db, account.id)), clock(db),
            )
            db.commit()
        raise forbidden(DISABLED)

    stores = []
    if isinstance(account, EmployeeAccount):
        if account.role not in EMPLOYEE_ROLES:
            raise forbidden("无运营端访问权限")
        stores = employee_stores(db, account.id)
        if not active_store_ids(stores):
            raise forbidden(NO_STORES)

    db.delete(bucket)
    account.last_login_at = clock(db)
    return account, stores


def login_buyer(
    db: Session,
    payload: LoginRequest,
    ip: IPAddress,
) -> LoginResult[BuyerProfile]:
    account, _ = authenticate(db, BuyerAccount, payload, ip)
    token = token_urlsafe(32)
    db.add(
        BuyerSession(
            buyer_account_id=account.id,
            token_digest=token_digest(token),
            expires_at=account.last_login_at + BUYER_IDLE_TTL,
        )
    )
    db.commit()
    return LoginResult(
        access_token=token,
        expires_in=int(BUYER_IDLE_TTL.total_seconds()),
        profile=buyer_profile(account),
    )


def login_employee(
    db: Session,
    payload: LoginRequest,
    ip: IPAddress,
) -> LoginResult[EmployeeProfile]:
    account, stores = authenticate(db, EmployeeAccount, payload, ip)
    valid = active_store_ids(stores)
    token = token_urlsafe(32)
    session = EmployeeSession(
        employee_account_id=account.id,
        token_digest=token_digest(token),
        expires_at=account.last_login_at + SESSION_TTL,
        current_store_id=valid[0] if len(valid) == 1 else None,
    )
    db.add(session)
    db.commit()
    return LoginResult(
        access_token=token,
        expires_in=int(SESSION_TTL.total_seconds()),
        profile=employee_profile(account, stores, session),
    )


def logout(db: Session, table: type[SessionType], token: str) -> None:
    result = db.execute(
        sa.update(table)
        .where(table.token_digest == token_digest(token))
        .values(
            revoked_at=sa.func.coalesce(table.revoked_at, sa.func.clock_timestamp())
        )
        .returning(table.id)
    )
    if result.scalar_one_or_none() is None:
        raise unauthorized()
    db.commit()


def buyer_context(
    db: Session, token: str, *, lock: bool = False, read_only: bool = False,
) -> tuple[BuyerAccount, BuyerSession]:
    query = (
        sa.select(BuyerSession, BuyerAccount)
        .join(BuyerAccount, BuyerAccount.id == BuyerSession.buyer_account_id)
        .where(
            BuyerSession.token_digest == token_digest(token),
            BuyerSession.revoked_at.is_(None),
            BuyerSession.expires_at > sa.func.clock_timestamp(),
        )
    )
    if lock:
        query = query.with_for_update(of=(BuyerAccount, BuyerSession))
    row = db.execute(query).one_or_none()
    if row is None:
        raise unauthorized()
    session, account = row
    if account.status != "active":
        if not read_only:
            session.revoked_at = clock(db)
            db.commit()
        raise unauthorized(DISABLED)
    return account, session


def buyer_expires_in(db: Session, expires_at: datetime) -> float:
    return max(0, (expires_at - clock(db)).total_seconds())


def record_buyer_activity(db: Session, token: str, elapsed_ms: int) -> float:
    now = sa.func.clock_timestamp()
    remaining = BUYER_IDLE_TTL - timedelta(milliseconds=elapsed_ms)
    expires_at = db.scalar(sa.update(BuyerSession).where(
        BuyerSession.token_digest == token_digest(token),
        BuyerSession.revoked_at.is_(None),
        BuyerSession.expires_at > now,
        sa.exists(sa.select(BuyerAccount.id).where(
            BuyerAccount.id == BuyerSession.buyer_account_id, BuyerAccount.status == "active",
        )),
    ).values(expires_at=sa.func.greatest(BuyerSession.expires_at, now + remaining))
     .returning(BuyerSession.expires_at))
    if expires_at is None:
        raise unauthorized()
    db.commit()
    return buyer_expires_in(db, expires_at)


def authenticated_buyer(db: Session, token: str) -> BuyerAccount:
    account, _ = buyer_context(db, token)
    return account


def authenticated_employee(
    db: Session,
    token: str,
) -> tuple[EmployeeAccount, list[EmployeeStore], EmployeeSession]:
    digest = token_digest(token)
    # Account first, session second. Password changes and login use the same
    # lock order so a concurrent login cannot keep an old-password session.
    account = db.execute(
        sa.select(EmployeeAccount)
        .join(
            EmployeeSession, EmployeeSession.employee_account_id == EmployeeAccount.id
        )
        .where(EmployeeSession.token_digest == digest)
        .with_for_update(of=EmployeeAccount)
    ).scalar_one_or_none()
    if account is None:
        raise unauthorized()
    session = db.execute(
        sa.select(EmployeeSession)
        .where(EmployeeSession.token_digest == digest)
        .with_for_update()
    ).scalar_one()
    now = clock(db)
    if session.revoked_at is not None or session.expires_at <= now:
        raise unauthorized()
    if account.status != "active" or account.role not in EMPLOYEE_ROLES:
        session.revoked_at = now
        db.commit()
        raise unauthorized(
            DISABLED if account.status != "active" else "无运营端访问权限"
        )

    stores = employee_stores(db, account.id)
    valid = active_store_ids(stores)
    if not valid:
        session.revoked_at = now
        session.current_store_id = None
        db.commit()
        raise unauthorized(NO_STORES)
    if session.current_store_id is not None and session.current_store_id not in valid:
        session.current_store_id = None
        db.flush()
    return account, stores, session


def require_password_changed(account: EmployeeAccount) -> None:
    if account.must_change_password:
        raise forbidden("请先修改初始密码")


def require_employee_store(
    db: Session,
    token: str,
    *,
    role: str,
) -> tuple[EmployeeAccount, UUID]:
    """Authorize a future shop-scoped service within its database transaction."""
    account, _, session = authenticated_employee(db, token)
    require_password_changed(account)
    if session.current_store_id is None or account.role != role:
        raise forbidden()
    return account, session.current_store_id


def get_employee_profile(db: Session, token: str) -> EmployeeProfile:
    account, stores, session = authenticated_employee(db, token)
    profile = employee_profile(account, stores, session)
    db.commit()
    return profile


def select_employee_store(db: Session, token: str, store_id: UUID) -> EmployeeProfile:
    account, stores, session = authenticated_employee(db, token)
    try:
        require_password_changed(account)
        if store_id not in active_store_ids(stores):
            log_employee_security(
                db, account.id, "cross_store_denied",
                [session.current_store_id] if session.current_store_id else [],
                clock(db),
            )
            raise forbidden("无权访问该店铺")
    except ApiError:
        # A rejected switch must still persist the removal of a revoked shop.
        db.commit()
        raise
    session.current_store_id = store_id
    db.commit()
    return employee_profile(account, stores, session)


def change_employee_password(
    db: Session,
    token: str,
    payload: ChangePasswordRequest,
    ip: IPAddress,
) -> None:
    account, _, session = authenticated_employee(db, token)
    if not verify_password(payload.old_password, account.password_hash):
        db.commit()
        raise unauthorized("当前密码不正确", fields={"old_password": "当前密码不正确"})
    if payload.old_password == payload.new_password:
        db.commit()
        raise ApiError(
            422,
            "VALIDATION_ERROR",
            "新密码不能与当前密码相同",
            fields={"new_password": "新密码不能与当前密码相同"},
        )
    was_initial = account.must_change_password
    account.password_hash = hash_password(payload.new_password)
    account.must_change_password = False
    db.execute(
        sa.update(EmployeeSession)
        .where(
            EmployeeSession.employee_account_id == account.id,
            EmployeeSession.revoked_at.is_(None),
        )
        .values(revoked_at=clock(db))
    )
    db.add(
        AuditLog(
            actor_type="employee",
            actor_id=account.id,
            store_id=session.current_store_id,
            action="employee_password_changed",
            target_type="employee_account",
            target_id=account.id,
            before_data={"must_change_password": was_initial},
            after_data={"must_change_password": False},
            ip_address=ip,
        )
    )
    db.commit()
