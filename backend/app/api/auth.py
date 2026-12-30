import re
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.core.api_errors import unauthorized
from app.core.database import get_session
from app.models.auth import BuyerSession, EmployeeSession
from app.schemas.auth import (
    BuyerActivity,
    BuyerProfile,
    BuyerSessionLifetime,
    BuyerSessionProfile,
    ChangePasswordRequest,
    EmployeeProfile,
    Envelope,
    LoginRequest,
    LoginResult,
    RegisteredBuyer,
    RegisterRequest,
    SelectStoreRequest,
)
from app.services import auth
from app.services.auth_limits import IPAddress, connection_ip

router = APIRouter(tags=["账号认证"])
bearer_scheme = HTTPBearer(auto_error=False)
Database = Annotated[Session, Depends(get_session)]


def bearer_token(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    request: Request,
) -> str:
    if not request.headers.get("authorization"):
        raise unauthorized("请先登录", missing=True)
    if credentials is None or not re.fullmatch(
        r"[A-Za-z0-9_-]{43}", credentials.credentials
    ):
        raise unauthorized()
    return credentials.credentials


def source_ip(request: Request) -> IPAddress:
    return connection_ip(request.client.host if request.client else None)


Token = Annotated[str, Depends(bearer_token)]
SourceIP = Annotated[IPAddress, Depends(source_ip)]


@router.post("/buyer/auth/register", status_code=201)
def buyer_register(
    payload: RegisterRequest,
    db: Database,
    ip: SourceIP,
) -> Envelope[RegisteredBuyer]:
    data = auth.register_buyer(db, payload, ip)
    return Envelope(message="注册成功，请登录", data=data)


@router.post("/buyer/auth/login")
def buyer_login(
    payload: LoginRequest,
    db: Database,
    ip: SourceIP,
    response: Response,
) -> Envelope[LoginResult[BuyerProfile]]:
    data = auth.login_buyer(db, payload, ip)
    response.headers["Cache-Control"] = "no-store"
    return Envelope(message="登录成功", data=data)


@router.post("/buyer/auth/logout")
def buyer_logout(db: Database, token: Token) -> Envelope[None]:
    auth.logout(db, BuyerSession, token)
    return Envelope(message="已退出登录", data=None)


@router.post("/buyer/auth/activity")
def buyer_activity(payload: BuyerActivity, db: Database, token: Token, response: Response) -> Envelope[BuyerSessionLifetime]:
    expires_in = auth.record_buyer_activity(db, token, payload.elapsed_ms)
    response.headers["Cache-Control"] = "no-store"
    return Envelope(message="成功", data=BuyerSessionLifetime(expires_in=expires_in))


@router.get("/buyer/me")
def buyer_me(db: Database, token: Token, response: Response) -> Envelope[BuyerSessionProfile]:
    account, session = auth.buyer_context(db, token)
    profile = auth.buyer_profile(account)
    response.headers["Cache-Control"] = "no-store"
    return Envelope(message="查询成功", data=BuyerSessionProfile(
        **profile.model_dump(), expires_in=auth.buyer_expires_in(db, session.expires_at),
    ))


@router.post("/employee/auth/login")
def employee_login(
    payload: LoginRequest,
    db: Database,
    ip: SourceIP,
    response: Response,
) -> Envelope[LoginResult[EmployeeProfile]]:
    data = auth.login_employee(db, payload, ip)
    response.headers["Cache-Control"] = "no-store"
    return Envelope(message="登录成功", data=data)


@router.post("/employee/auth/logout")
def employee_logout(db: Database, token: Token) -> Envelope[None]:
    auth.logout(db, EmployeeSession, token)
    return Envelope(message="已退出登录", data=None)


@router.get("/employee/me")
def employee_me(db: Database, token: Token) -> Envelope[EmployeeProfile]:
    return Envelope(message="查询成功", data=auth.get_employee_profile(db, token))


@router.post("/employee/session/store")
def employee_select_store(
    payload: SelectStoreRequest,
    db: Database,
    token: Token,
) -> Envelope[EmployeeProfile]:
    data = auth.select_employee_store(db, token, payload.store_id)
    return Envelope(message="已选择店铺", data=data)


@router.post("/employee/me/password")
def employee_change_password(
    payload: ChangePasswordRequest,
    db: Database,
    token: Token,
    ip: SourceIP,
) -> Envelope[None]:
    auth.change_employee_password(db, token, payload, ip)
    return Envelope(message="密码已修改，请重新登录", data=None)
