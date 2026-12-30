import hashlib
from datetime import datetime, timedelta
from ipaddress import IPv4Address, IPv6Address, ip_address
from math import ceil

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.api_errors import ApiError
from app.models.auth import AuthAttemptBucket

LOGIN_WINDOW = timedelta(minutes=15)
LOGIN_LIMIT = 5
REGISTRATION_WINDOW = timedelta(minutes=1)
REGISTRATION_LIMIT = 20
IPAddress = IPv4Address | IPv6Address


def connection_ip(host: str | None) -> IPAddress:
    try:
        address = ip_address(host or "0.0.0.0")
    except ValueError:
        return IPv4Address("0.0.0.0")
    if isinstance(address, IPv6Address) and address.ipv4_mapped:
        return address.ipv4_mapped
    return address


def clock(db: Session) -> datetime:
    return db.execute(sa.select(sa.func.clock_timestamp())).scalar_one()


def locked_bucket(
    db: Session,
    scope: str,
    identifier: str,
    source_ip: IPAddress,
) -> AuthAttemptBucket:
    key = {
        "scope": scope,
        "identifier_digest": hashlib.sha256(identifier.encode()).digest(),
        "source_ip": source_ip,
    }
    # A single upsert keeps the row locked even if a concurrent successful
    # login just cleared this bucket.
    statement = (
        insert(AuthAttemptBucket)
        .values(**key)
        .on_conflict_do_update(
            index_elements=[
                AuthAttemptBucket.scope,
                AuthAttemptBucket.identifier_digest,
                AuthAttemptBucket.source_ip,
            ],
            set_={"updated_at": AuthAttemptBucket.updated_at},
        )
        .returning(AuthAttemptBucket)
    )
    return db.execute(statement).scalar_one()


def reject_until(until: datetime, now: datetime, message: str) -> ApiError:
    wait = max(1, ceil((until - now).total_seconds()))
    return ApiError(429, "RATE_LIMITED", message, headers={"Retry-After": str(wait)})


def limit_login(bucket: AuthAttemptBucket, now: datetime) -> None:
    if bucket.locked_until and bucket.locked_until > now:
        raise reject_until(bucket.locked_until, now, "登录尝试过于频繁，请稍后再试")
    if bucket.locked_until:
        bucket.attempts = []
        bucket.locked_until = None


def record_failed_login(bucket: AuthAttemptBucket, now: datetime) -> ApiError:
    bucket.attempts = [
        instant for instant in bucket.attempts if instant > now - LOGIN_WINDOW
    ] + [now]
    bucket.updated_at = now
    if len(bucket.attempts) >= LOGIN_LIMIT:
        bucket.locked_until = now + LOGIN_WINDOW
        return reject_until(bucket.locked_until, now, "登录尝试过于频繁，请稍后再试")
    return ApiError(401, "AUTH_INVALID", "用户名、邮箱或密码错误")


def limit_registration(db: Session, source_ip: IPAddress) -> None:
    bucket = locked_bucket(db, "registration", "", source_ip)
    now = clock(db)
    recent = [
        instant for instant in bucket.attempts if instant > now - REGISTRATION_WINDOW
    ]
    if len(recent) >= REGISTRATION_LIMIT:
        raise reject_until(
            recent[0] + REGISTRATION_WINDOW, now, "注册尝试过于频繁，请稍后再试"
        )
    bucket.attempts = recent + [now]
    bucket.updated_at = now
    db.commit()
