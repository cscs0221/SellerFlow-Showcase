import re
from datetime import datetime
from typing import Annotated, Generic, Literal, TypeVar
from uuid import UUID

from pydantic import AfterValidator, BaseModel, Field, ValidationInfo, field_validator
from pydantic_core import PydanticCustomError

EmployeeRole = Literal["operations", "store_admin"]
Status = Literal["active", "disabled"]
PASSWORD_RULE = "密码需为 8—20 位，且同时包含字母和数字，不含空白字符"
T = TypeVar("T")


class Envelope(BaseModel, Generic[T]):
    code: Literal["OK"] = "OK"
    message: str
    data: T


def required_text(value: str, message: str) -> str:
    if not value:
        raise PydanticCustomError("auth_required", message)
    # PostgreSQL text columns and other infrastructure do not accept NUL.
    if "\x00" in value or any("\ud800" <= char <= "\udfff" for char in value):
        raise PydanticCustomError("auth_format", "字段格式不合法")
    return value


def check_password(value: str) -> str:
    required_text(value, "请输入密码")
    if (
        not 8 <= len(value) <= 20
        or not re.search(r"[A-Za-z]", value)
        or not re.search(r"[0-9]", value)
        or re.search(r"\s", value)
    ):
        raise PydanticCustomError("auth_format", PASSWORD_RULE)
    return value


NewPassword = Annotated[str, AfterValidator(check_password)]


class RegisterRequest(BaseModel):
    username: str
    email: str
    password: NewPassword
    confirm_password: str

    @field_validator("username")
    @classmethod
    def check_username(cls, value: str) -> str:
        value = required_text(value.strip(), "请输入用户名")
        if not re.fullmatch(r"[A-Za-z0-9_]{3,20}", value):
            raise PydanticCustomError(
                "auth_format", "用户名需为 3—20 个字符，仅支持字母、数字和下划线"
            )
        return value

    @field_validator("email")
    @classmethod
    def check_email(cls, value: str) -> str:
        value = required_text(value.strip().lower(), "请输入邮箱")
        if len(value) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value):
            raise PydanticCustomError("auth_format", "请输入正确的邮箱地址")
        return value

    @field_validator("confirm_password")
    @classmethod
    def check_confirmation(cls, value: str, info: ValidationInfo) -> str:
        required_text(value, "请再次输入密码")
        if "password" in info.data and info.data["password"] != value:
            raise PydanticCustomError("auth_format", "密码不一致，请重新输入")
        return value


class LoginRequest(BaseModel):
    account: str
    password: str

    @field_validator("account")
    @classmethod
    def check_account(cls, value: str) -> str:
        value = required_text(value.strip().lower(), "请输入用户名或邮箱")
        if len(value) > 254:
            raise PydanticCustomError("auth_format", "账号长度超出限制")
        return value

    @field_validator("password")
    @classmethod
    def check_input_password(cls, value: str) -> str:
        return required_text(value, "请输入密码")


class ChangePasswordRequest(BaseModel):
    old_password: str
    new_password: NewPassword

    @field_validator("old_password")
    @classmethod
    def check_old_password(cls, value: str) -> str:
        return required_text(value, "请输入当前密码")


class SelectStoreRequest(BaseModel):
    store_id: UUID


class RegisteredBuyer(BaseModel):
    buyer_id: UUID
    status: Literal["active"] = "active"


class AccountProfile(BaseModel):
    id: UUID
    username: str
    display_name: str | None = None
    email: str
    status: Status


class BuyerProfile(AccountProfile):
    role: Literal["buyer"] = "buyer"


class BuyerSessionLifetime(BaseModel):
    expires_in: float


class BuyerSessionProfile(BuyerProfile, BuyerSessionLifetime):
    pass


class BuyerActivity(BaseModel):
    elapsed_ms: Annotated[int, Field(ge=0, lt=30 * 60 * 1000)] = 0


class EmployeeStore(BaseModel):
    id: UUID
    name: str
    code: str
    site: str | None = None
    currency: str
    timezone: str
    authorization_status: Literal["active", "revoked"]
    authorized_at: datetime
    revoked_at: datetime | None = None


class EmployeeProfile(AccountProfile):
    role: EmployeeRole
    stores: list[EmployeeStore]
    current_store_id: UUID | None
    must_change_password: bool


class LoginResult(BaseModel, Generic[T]):
    access_token: str
    token_type: Literal["Bearer"] = "Bearer"
    expires_in: int
    profile: T
