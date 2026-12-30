from datetime import date, datetime
from typing import Generic, Literal, TypeVar
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.auth import (
    EmployeeProfile, EmployeeRole, NewPassword, RegisterRequest, required_text,
)

T = TypeVar("T")
Severity = Literal["info", "warning", "high", "critical"]
AuthorizationStatus = Literal["active", "revoked"]
ItemType = Literal["purchase_plan", "purchase_order", "service_ticket", "conversation"]


class Page(BaseModel, Generic[T]):
    items: list[T]
    page: int
    page_size: int
    total: int


AnalyticsRange = Literal["today", "7d", "30d"]


class Money(BaseModel):
    amount: str
    currency: str


class ShopOverviewMetrics(BaseModel):
    new_orders: int
    simulated_orders: int
    paid_order_amount: Money
    simulated_paid_orders: int
    active_products: int
    active_skus: int
    open_replenishment_alerts: int
    pending_service_tickets: int
    pending_after_sales_tickets: int


class ShopDailySales(BaseModel):
    date: date
    units_sold: int | None
    sources: list[str]


class OperatorWorkload(BaseModel):
    id: UUID
    display_name: str
    username: str
    status: Literal["active", "disabled"]
    pending_procurement: int
    pending_service: int
    pending_after_sales: int


class ShopAnalytics(BaseModel):
    section: Literal["overview"] = "overview"
    store_id: UUID
    start_date: date
    end_date: date
    metrics: ShopOverviewMetrics
    series: list[ShopDailySales]
    team: Page[OperatorWorkload]
    source: Literal["sellerflow"] = "sellerflow"
    data_as_of: datetime


class WriteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")


class EmployeeCreate(WriteRequest):
    username: str
    email: str
    display_name: str = Field(max_length=80)
    initial_password: NewPassword
    role: EmployeeRole
    store_id: UUID | None = None

    @field_validator("username")
    @classmethod
    def check_username(cls, value: str) -> str:
        return RegisterRequest.check_username(value)

    @field_validator("email")
    @classmethod
    def check_email(cls, value: str) -> str:
        return RegisterRequest.check_email(value)

    @field_validator("display_name")
    @classmethod
    def check_name(cls, value: str) -> str:
        return required_text(value.strip(), "请输入员工姓名")


class EmployeeRow(EmployeeProfile):
    pending_count: int


class GrantRequest(WriteRequest):
    store_id: UUID
    employee_id: UUID | None = None


class GrantResult(BaseModel):
    employee_id: UUID
    store_id: UUID
    status: AuthorizationStatus


class EmployeeRef(BaseModel):
    id: UUID
    display_name: str


class HandoverItem(BaseModel):
    type: ItemType
    id: UUID
    title: str
    assignee: EmployeeRef


class HandoverItems(BaseModel):
    items: list[HandoverItem]
    recipients: list[EmployeeRef]


class HandoverTransfer(WriteRequest):
    type: ItemType
    id: UUID
    to_employee_id: UUID


class HandoverRequest(WriteRequest):
    items: list[HandoverTransfer] = Field(max_length=500)
    reason: str = Field(max_length=500)

    @field_validator("reason")
    @classmethod
    def check_reason(cls, value: str) -> str:
        return required_text(value.strip(), "请填写交接原因")


class HandoverResult(BaseModel):
    employee_id: UUID
    status: AuthorizationStatus


class AuditEntry(BaseModel):
    id: UUID
    store_id: UUID
    action: str
    actor_type: str
    actor_id: UUID | None
    actor_name: str | None
    target_type: str
    target_id: UUID | None
    before_data: dict | None
    after_data: dict | None
    reason: str | None
    request_id: str | None
    created_at: datetime


SecuritySource = Literal["security_event", "operation_confirmation"]
SecurityReadStatus = Literal["read", "unread"]


class SecurityEventRef(WriteRequest):
    id: UUID
    source: SecuritySource


class SecurityInboxUpdate(WriteRequest):
    action: Literal["read", "unread", "delete"]
    events: list[SecurityEventRef] = Field(min_length=1, max_length=100)


class SecurityEntry(BaseModel):
    id: UUID
    store_id: UUID
    store_name: str
    event_type: str
    severity: Severity
    actor_type: str | None
    actor_id: UUID | None
    actor_name: str | None
    target_type: str | None
    target_id: UUID | None
    result: str | None
    occurred_at: datetime
    status: Literal["open", "acknowledged", "resolved"]
    source: SecuritySource
    is_read: bool
