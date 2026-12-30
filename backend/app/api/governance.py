from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Header, Query
from pydantic import AwareDatetime

from app.api.auth import Database, Token
from app.core.api_errors import ApiError
from app.schemas.auth import Envelope
from app.schemas.governance import (
    AnalyticsRange, AuditEntry, EmployeeCreate, EmployeeRow, GrantRequest, GrantResult,
    HandoverItems, HandoverRequest, HandoverResult, Page, SecurityEntry, SecurityInboxUpdate, SecurityReadStatus, SecuritySource, Severity, ShopAnalytics,
)
from app.services import governance as service, shop_conversations
from app.services.governance_analytics import shop_analytics
from app.services.shop_assistant import AdviceQuestion, answer_question
from app.services.shop_intelligence import last_daily_report, shop_report

router = APIRouter(prefix="/ops", tags=["店铺安全与员工授权"])
PageNumber = Annotated[int, Query(ge=1, le=2147483647)]
PageSize = Annotated[int, Query(ge=1, le=100)]
Keyword = Annotated[str | None, Query(max_length=254, pattern=r"^[^\x00]*$")]
TimeFrom = Annotated[AwareDatetime | None, Query(alias="from")]
TimeTo = Annotated[AwareDatetime | None, Query(alias="to")]
IdempotencyKey = Annotated[str, Header(
    alias="Idempotency-Key", min_length=1, max_length=128, pattern=r"^[!-~]+$",
)]


def check_date_range(start: AwareDatetime | None, end: AwareDatetime | None) -> None:
    if start and end and start > end:
        raise ApiError(422, "VALIDATION_ERROR", "起始时间不能晚于截止时间")


@router.get("/analytics")
def analytics(
    db: Database, token: Token, page: PageNumber = 1, page_size: PageSize = 20,
    section: Literal["overview"] = "overview",
    period: Annotated[AnalyticsRange, Query(alias="range")] = "7d",
) -> Envelope[ShopAnalytics]:
    scope = service.admin_scope(db, token)
    return Envelope(message="查询成功", data=shop_analytics(db, scope, period, page, page_size))


@router.get("/advice")
def advice(db: Database, token: Token, topic: Annotated[str, Query(min_length=1, max_length=200)]):
    scope = service.admin_scope(db, token)
    return Envelope(message="查询成功", data=shop_report(db, scope.store, topic))


@router.post("/advice/ask")
def ask_advice(db: Database, token: Token, payload: AdviceQuestion):
    scope = service.admin_scope(db, token)
    if payload.thread_id is None:
        return Envelope(message="分析完成", data=answer_question(db, scope.store, payload))
    result = shop_conversations.save_turn(db, scope, payload)
    db.commit()
    return Envelope(message="分析完成", data=result)


@router.get("/advice/conversations")
def advice_threads(db: Database, token: Token, before: UUID | None = None):
    scope = service.admin_scope(db, token)
    return Envelope(message="查询成功", data=shop_conversations.threads(db, scope, before))


@router.get("/advice/conversations/{thread_id}")
def advice_turns(db: Database, token: Token, thread_id: UUID, before: UUID | None = None):
    scope = service.admin_scope(db, token)
    return Envelope(message="查询成功", data=shop_conversations.turns(db, scope, thread_id, before))


@router.delete("/advice/conversations/{thread_id}")
def delete_advice_thread(db: Database, token: Token, thread_id: UUID):
    scope = service.admin_scope(db, token)
    result = shop_conversations.delete_thread(db, scope, thread_id)
    db.commit()
    return Envelope(message="对话已删除", data=result)


@router.get("/advice/daily")
def daily_advice(db: Database, token: Token):
    scope = service.admin_scope(db, token)
    return Envelope(message="查询成功", data=last_daily_report(db, scope.store))


@router.get("/employees")
def employees(
    db: Database, token: Token, page: PageNumber = 1, page_size: PageSize = 20,
    keyword: Keyword = None,
) -> Envelope[Page[EmployeeRow]]:
    scope = service.admin_scope(db, token)
    rows = service.list_employees(db, scope, page, page_size, keyword)
    return Envelope(message="查询成功", data=rows)


@router.post("/employees")
def employee_create(
    db: Database, token: Token, key: IdempotencyKey, payload: EmployeeCreate,
) -> Envelope[EmployeeRow]:
    scope = service.admin_scope(db, token, write=True)
    result = service.create_employee(db, scope, payload, key)
    return Envelope(message="员工已创建并授权本店", data=result)


@router.post("/employees/{employee_id}/store-authorizations")
def employee_grant(
    db: Database, token: Token, key: IdempotencyKey, employee_id: UUID, payload: GrantRequest,
) -> Envelope[GrantResult]:
    scope = service.admin_scope(db, token, write=True)
    service.check_store(db, scope, payload.store_id)
    if payload.employee_id not in (None, employee_id):
        raise ApiError(422, "VALIDATION_ERROR", "员工编号不一致")
    result = service.grant_access(db, scope, employee_id, key)
    return Envelope(message="本店授权已启用", data=result)


@router.delete("/employees/{employee_id}/store-authorizations/{store_id}")
def employee_revoke(
    db: Database, token: Token, key: IdempotencyKey, employee_id: UUID, store_id: UUID,
) -> Envelope[GrantResult]:
    scope = service.admin_scope(db, token, write=True)
    service.check_store(db, scope, store_id)
    result = service.revoke_access(db, scope, employee_id, key)
    return Envelope(message="本店授权已停用", data=result)


@router.get("/employees/{employee_id}/handover-items")
def employee_handover_items(
    db: Database, token: Token, employee_id: UUID,
) -> Envelope[HandoverItems]:
    scope = service.admin_scope(db, token)
    return Envelope(message="查询成功", data=service.handover_items(db, scope, employee_id))


@router.post("/employees/{employee_id}/handover")
def employee_handover(
    db: Database, token: Token, key: IdempotencyKey, employee_id: UUID, payload: HandoverRequest,
) -> Envelope[HandoverResult]:
    scope = service.admin_scope(db, token, write=True)
    result = service.revoke_access(db, scope, employee_id, key, payload)
    return Envelope(message="待办已交接，本店授权已停用", data=result)


@router.get("/audit-logs")
def audit_logs(
    db: Database, token: Token, page: PageNumber = 1, page_size: PageSize = 20,
    action: Keyword = None, target_type: Keyword = None,
    start: TimeFrom = None, end: TimeTo = None,
) -> Envelope[Page[AuditEntry]]:
    scope = service.admin_scope(db, token)
    check_date_range(start, end)
    result = service.list_audit(db, scope, page, page_size, action=action,
                                target=target_type, start=start, end=end)
    return Envelope(message="查询成功", data=result)


@router.get("/security/events")
def security_events(
    db: Database, token: Token, page: PageNumber = 1, page_size: PageSize = 20,
    event_type: Keyword = None, severity: Severity | None = None, actor: Keyword = None,
    start: TimeFrom = None, end: TimeTo = None, read_status: SecurityReadStatus | None = None,
) -> Envelope[Page[SecurityEntry]]:
    scope = service.admin_scope(db, token)
    check_date_range(start, end)
    result = service.list_security(db, scope, page, page_size, event_type=event_type,
                                   severity=severity, actor=actor, start=start, end=end,
                                   read_status=read_status)
    return Envelope(message="查询成功", data=result)


@router.get("/security/events/{event_id}")
def security_event(
    db: Database, token: Token, event_id: UUID, source: SecuritySource | None = None,
) -> Envelope[SecurityEntry]:
    scope = service.admin_scope(db, token)
    return Envelope(message="查询成功", data=service.get_security(db, scope, event_id, source))


@router.patch("/security/inbox")
def security_inbox_update(db: Database, token: Token, payload: SecurityInboxUpdate) -> Envelope[None]:
    scope = service.admin_scope(db, token)
    service.update_security_inbox(db, scope, payload)
    return Envelope(message="已更新安全消息", data=None)
