from dataclasses import dataclass
from datetime import datetime
from hashlib import sha256
import json
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.api_errors import ApiError, forbidden
from app.models.accounts import EmployeeAccount, EmployeeStoreAuthorization as Grant, Store
from app.models.after_sales import ServiceTicket
from app.models.auth import EmployeeSession
from app.models.conversations import Conversation
from app.models.operations import AuditLog, GOVERNANCE_AUDIT_ACTIONS, SecurityEvent, SecurityInboxState
from app.models.procurement import OperationConfirmation, PurchaseOrder, PurchasePlan
from app.schemas.auth import EmployeeStore
from app.schemas.governance import (
    AuditEntry, EmployeeCreate, EmployeeRef, EmployeeRow, HandoverItem,
    HandoverItems, HandoverRequest, Page, SecurityEntry, SecurityInboxUpdate, SecurityReadStatus, SecuritySource,
)
from app.services import auth
from app.services.auth_limits import clock
from app.services.passwords import hash_password, verify_password


def conflict(message: str) -> ApiError:
    return ApiError(409, "STATE_CONFLICT", message)


def missing(message: str) -> ApiError:
    return ApiError(404, "NOT_FOUND", message)


@dataclass(frozen=True)
class ShopAdmin:
    account: EmployeeAccount
    store: Store


def admin_scope(db: Session, token: str, *, write: bool = False) -> ShopAdmin:
    if write:
        # Acquire before account/session row locks. Serializes reciprocal
        # employee changes and the concurrent revocation of two administrators.
        db.execute(sa.text("SELECT pg_advisory_xact_lock(53108641)"))
    account, _, session = auth.authenticated_employee(db, token)
    auth.require_password_changed(account)
    if session.current_store_id is None:
        raise forbidden("请先选择店铺")
    if account.role != "store_admin":
        auth.log_employee_security(
            db, account.id, "role_access_denied", [session.current_store_id], clock(db)
        )
        db.commit()
        raise forbidden("仅店铺管理员可访问")
    return ShopAdmin(account, db.get_one(Store, session.current_store_id))


def check_store(db: Session, scope: ShopAdmin, requested: UUID | None) -> None:
    if requested is not None and requested != scope.store.id:
        auth.log_employee_security(
            db, scope.account.id, "cross_store_denied", [scope.store.id], clock(db)
        )
        db.commit()
        raise forbidden("只能管理当前店铺")


def count_rows(db: Session, query) -> int:
    return db.scalar(sa.select(sa.func.count()).select_from(query.order_by(None).subquery()))


def page_rows(query, page: int, size: int):
    return query.limit(size).offset((page - 1) * size)


def local_grant(store_id: UUID, employee_id: UUID):
    return sa.select(Grant).where(
        Grant.store_id == store_id, Grant.employee_account_id == employee_id
    )


def store_profile(store: Store, grant: Grant) -> EmployeeStore:
    return EmployeeStore(
        id=store.id, name=store.name, code=store.slug, currency=store.currency,
        timezone=store.timezone, authorization_status=grant.status,
        authorized_at=grant.granted_at, revoked_at=grant.revoked_at,
    )


def employee_row(scope: ShopAdmin, employee: EmployeeAccount, grant: Grant, count: int):
    return EmployeeRow(
        id=employee.id, username=employee.username, email=employee.email,
        display_name=employee.display_name, role=employee.role, status=employee.status,
        must_change_password=employee.must_change_password,
        stores=[store_profile(scope.store, grant)], current_store_id=None,
        pending_count=count,
    )


def work_queries(store_id: UUID):
    # Preserve creator and confirmation history. The historical actors are the
    # default assignees only for procurement records without a handover yet.
    return (
        ("purchase_plan", PurchasePlan,
         sa.func.coalesce(PurchasePlan.assignee_employee_id, PurchasePlan.created_by_employee_id),
         PurchasePlan.title,
         sa.select(PurchasePlan).where(
             PurchasePlan.store_id == store_id,
             PurchasePlan.status.in_(("draft", "pending_confirmation")),
         )),
        ("purchase_order", PurchaseOrder,
         sa.func.coalesce(PurchaseOrder.assignee_employee_id, OperationConfirmation.actor_employee_id),
         PurchaseOrder.purchase_no,
         sa.select(PurchaseOrder).join(OperationConfirmation, sa.and_(
             OperationConfirmation.id == PurchaseOrder.confirmation_id,
             OperationConfirmation.store_id == PurchaseOrder.store_id,
         )).where(
             PurchaseOrder.store_id == store_id,
             PurchaseOrder.status.in_(("confirmed", "executing", "failed", "unknown")),
         )),
        ("service_ticket", ServiceTicket, ServiceTicket.assignee_employee_id,
         sa.case((ServiceTicket.ticket_type == "after_sales", "售后工单"), else_="客服工单"),
         sa.select(ServiceTicket).where(
             ServiceTicket.store_id == store_id,
             ServiceTicket.status.in_((
                 "waiting_assignment", "processing", "waiting_buyer", "waiting_confirmation",
             )),
         )),
        ("conversation", Conversation, Conversation.employee_account_id, sa.literal("店铺咨询"),
         sa.select(Conversation).where(
             Conversation.store_id == store_id, Conversation.status == "active",
             Conversation.conversation_type.in_(("store_consultation", "service_ticket")),
         )),
    )


def pending_work(db: Session, store_id: UUID, employee: EmployeeAccount, *, lock: bool = False):
    items = {}
    for kind, model, assignee, title, query in work_queries(store_id):
        query = query.add_columns(title).where(assignee == employee.id).order_by(model.id)
        if lock:
            query = query.with_for_update(of=model)
        for row, label in db.execute(query):
            item = HandoverItem(
                type=kind, id=row.id, title=label,
                assignee=EmployeeRef(id=employee.id, display_name=employee.display_name),
            )
            items[(kind, row.id)] = (item, row)
    return items


def list_employees(db: Session, scope: ShopAdmin, page: int, size: int, keyword: str | None):
    query = (
        sa.select(EmployeeAccount, Grant)
        .join(Grant, Grant.employee_account_id == EmployeeAccount.id)
        .where(Grant.store_id == scope.store.id)
    )
    if keyword:
        query = query.where(sa.or_(*(
            column.icontains(keyword, autoescape=True) for column in (
                EmployeeAccount.username, EmployeeAccount.display_name, EmployeeAccount.email,
            )
        )))
    total = count_rows(db, query)
    query = query.order_by(EmployeeAccount.display_name, EmployeeAccount.id)
    rows = db.execute(page_rows(query, page, size)).all()
    counts: dict[UUID, int] = {}
    if rows:
        employee_ids = [employee.id for employee, _ in rows]
        for _, _, assignee, _, work in work_queries(scope.store.id):
            grouped = work.with_only_columns(assignee, sa.func.count()).where(
                assignee.in_(employee_ids)
            ).group_by(assignee)
            for employee_id, count in db.execute(grouped):
                counts[employee_id] = counts.get(employee_id, 0) + count
    return Page(
        items=[employee_row(scope, employee, grant, counts.get(employee.id, 0))
               for employee, grant in rows],
        page=page, page_size=size, total=total,
    )


@dataclass(frozen=True)
class Mutation:
    db: Session
    scope: ShopAdmin
    key: str
    action: str
    target_id: UUID | None
    params: dict
    password: str | None = None

    @property
    def request_id(self) -> str:
        return sha256(self.key.encode()).hexdigest()

    @property
    def signature(self) -> str:
        payload = json.dumps(
            [self.action, str(self.target_id), self.params], sort_keys=True,
            ensure_ascii=False, separators=(",", ":"),
        )
        return sha256(payload.encode()).hexdigest()

    @property
    def password_proof_input(self) -> str:
        return f"sellerflow/employee-create/{self.key}/{self.signature}/{self.password}"

    def replay(self) -> dict | None:
        log = self.db.scalar(sa.select(AuditLog).where(
            AuditLog.store_id == self.scope.store.id,
            AuditLog.actor_id == self.scope.account.id,
            AuditLog.request_id == self.request_id,
            AuditLog.action.in_(GOVERNANCE_AUDIT_ACTIONS),
        ))
        if log is None:
            return None
        receipt = log.after_data["_receipt"]
        if receipt["signature"] != self.signature or (
            self.password is not None and not verify_password(
                self.password_proof_input, receipt.get("password_proof")
            )
        ):
            raise ApiError(409, "IDEMPOTENCY_CONFLICT", "此操作编号已用于不同请求")
        return receipt["result"]

    def finish(
        self, employee_id: UUID, result: dict, *,
        before: dict | None, after: dict, reason: str,
    ) -> dict:
        receipt = {"signature": self.signature, "result": result}
        if self.password is not None:
            # Domain separated and bound to the client key. Never used as a
            # login credential or exposed in audit responses.
            receipt["password_proof"] = hash_password(self.password_proof_input)
        self.db.add_all([
            AuditLog(
                actor_type="employee", actor_id=self.scope.account.id,
                store_id=self.scope.store.id, action=self.action, target_type="employee",
                target_id=employee_id, before_data=before,
                after_data={**after, "_receipt": receipt}, reason=reason,
                request_id=self.request_id,
            ),
            SecurityEvent(
                store_id=self.scope.store.id, actor_type="employee",
                actor_id=self.scope.account.id, event_type=self.action, severity="info",
                target_type="employee", target_id=employee_id, status="resolved",
                occurred_at=clock(self.db), details={"result": "succeeded"},
            ),
        ])
        self.db.commit()
        return result


def create_employee(db: Session, scope: ShopAdmin, payload: EmployeeCreate, key: str):
    check_store(db, scope, payload.store_id)
    request = Mutation(
        db, scope, key, "employee_created", None,
        payload.model_dump(mode="json", exclude={"initial_password", "store_id"}),
        payload.initial_password,
    )
    replay = request.replay()
    if replay is not None:
        return replay
    employee = db.scalar(
        insert(EmployeeAccount).values(
            username=payload.username, username_normalized=payload.username.lower(),
            email=payload.email, email_normalized=payload.email,
            display_name=payload.display_name, role=payload.role,
            password_hash=hash_password(payload.initial_password),
            created_by_employee_id=scope.account.id,
        ).on_conflict_do_nothing().returning(EmployeeAccount)
    )
    if employee is None:
        existing = db.scalar(
            local_grant(scope.store.id, EmployeeAccount.id)
            .join(EmployeeAccount, EmployeeAccount.id == Grant.employee_account_id)
            .where(Grant.status == "active", sa.or_(
                EmployeeAccount.username_normalized == payload.username.lower(),
                EmployeeAccount.email_normalized == payload.email,
            )).limit(1)
        )
        raise conflict("该账号已授权本店" if existing else "用户名或邮箱已存在")
    grant = Grant(
        store_id=scope.store.id, employee_account_id=employee.id,
        granted_by_employee_id=scope.account.id,
    )
    db.add(grant)
    db.flush()
    return request.finish(
        employee.id, employee_row(scope, employee, grant, 0).model_dump(mode="json"),
        before=None, after={"role": employee.role, "authorization_status": "active"},
        reason="创建员工并授权本店",
    )


def locked_employee(db: Session, employee_id: UUID) -> EmployeeAccount:
    employee = db.get(EmployeeAccount, employee_id, with_for_update=True)
    if employee is None:
        raise missing("员工不存在")
    return employee


def grant_access(db: Session, scope: ShopAdmin, employee_id: UUID, key: str):
    request = Mutation(db, scope, key, "store_access_granted", employee_id, {})
    replay = request.replay()
    if replay is not None:
        return replay
    employee = locked_employee(db, employee_id)
    if employee.status != "active":
        raise conflict("该员工账号已停用")
    grant = db.scalar(local_grant(scope.store.id, employee_id).with_for_update())
    if grant and grant.status == "active":
        raise conflict("该账号已授权本店")
    previous = {"authorization_status": grant.status} if grant else None
    if grant is None:
        grant = Grant(store_id=scope.store.id, employee_account_id=employee_id)
        db.add(grant)
    grant.status = "active"
    grant.granted_at = clock(db)
    grant.revoked_at = None
    grant.granted_by_employee_id = scope.account.id
    return request.finish(
        employee_id, {"employee_id": str(employee_id), "store_id": str(scope.store.id), "status": "active"},
        before=previous, after={"role": employee.role, "authorization_status": "active"},
        reason="授予本店访问权限",
    )


def active_local_employee(db: Session, store_id: UUID, employee_id: UUID):
    grant = db.scalar(local_grant(store_id, employee_id))
    if grant is None:
        raise missing("本店员工不存在")
    if grant.status != "active":
        raise conflict("本店授权已停用")
    return grant


def eligible_recipients(db: Session, store_id: UUID, employee_id: UUID):
    return sa.select(EmployeeAccount).join(
        Grant, Grant.employee_account_id == EmployeeAccount.id
    ).where(
        Grant.store_id == store_id, Grant.status == "active",
        EmployeeAccount.status == "active", EmployeeAccount.role == "operations",
        EmployeeAccount.id != employee_id,
    )


def handover_items(db: Session, scope: ShopAdmin, employee_id: UUID):
    store_id = scope.store.id
    active_local_employee(db, store_id, employee_id)
    employee = db.get_one(EmployeeAccount, employee_id)
    work = pending_work(db, store_id, employee)
    recipients = db.scalars(eligible_recipients(db, store_id, employee_id).order_by(
        EmployeeAccount.display_name, EmployeeAccount.id
    )) if work else ()
    return HandoverItems(
        items=[item for item, _ in work.values()],
        recipients=[EmployeeRef(id=row.id, display_name=row.display_name) for row in recipients],
    )


def revoke_access(
    db: Session, scope: ShopAdmin, employee_id: UUID, key: str,
    handover: HandoverRequest | None = None,
):
    action = "employee_handover" if handover else "store_access_revoked"
    params = handover.model_dump(mode="json") if handover else {}
    request = Mutation(db, scope, key, action, employee_id, params)
    replay = request.replay()
    if replay is not None:
        return replay
    store_id = scope.store.id
    active_local_employee(db, store_id, employee_id)
    employee = locked_employee(db, employee_id)
    grant = db.scalar(local_grant(store_id, employee_id).with_for_update())
    if employee.role == "store_admin":
        other_admin = db.scalar(
            sa.select(EmployeeAccount.id).join(Grant, Grant.employee_account_id == EmployeeAccount.id)
            .where(
                Grant.store_id == store_id, Grant.status == "active",
                EmployeeAccount.role == "store_admin", EmployeeAccount.status == "active",
                EmployeeAccount.id != employee_id,
            ).limit(1)
        )
        if other_admin is None:
            raise conflict("本店必须保留至少一名有效店铺管理员")
    work = pending_work(db, store_id, employee, lock=True)
    transfers = {(entry.type, entry.id): entry for entry in handover.items} if handover else {}
    if work.keys() != transfers.keys() or (handover and len(transfers) != len(handover.items)):
        raise conflict("待办事项有遗漏或已变更，请重新核对交接清单")
    if transfers:
        requested_ids = {entry.to_employee_id for entry in transfers.values()}
        eligible = set(db.scalars(
            eligible_recipients(db, store_id, employee_id)
            .where(EmployeeAccount.id.in_(requested_ids))
            .with_only_columns(EmployeeAccount.id)
        ))
        if requested_ids != eligible:
            raise conflict("接收人必须是本店有效且具备业务权限的运营员工")
        for item_key, entry in transfers.items():
            _, row = work[item_key]
            if isinstance(row, Conversation):
                row.employee_account_id = entry.to_employee_id
            else:
                row.assignee_employee_id = entry.to_employee_id

    grant.status = "revoked"
    grant.revoked_at = clock(db)
    db.execute(sa.update(EmployeeSession).where(
        EmployeeSession.employee_account_id == employee_id,
        EmployeeSession.current_store_id == store_id,
    ).values(current_store_id=None))
    result = {"employee_id": str(employee_id), "status": "revoked"}
    if handover is None:
        result["store_id"] = str(store_id)
    return request.finish(
        employee_id, result, before={"authorization_status": "active"},
        after={"role": employee.role, "authorization_status": "revoked",
               "transfers": [
                   {**entry.model_dump(mode="json"), "from_employee_id": str(employee_id)}
                   for entry in transfers.values()
               ]},
        reason=handover.reason if handover else "停用本店访问权限",
    )


def list_audit(
    db: Session, scope: ShopAdmin, page: int, size: int, *,
    action: str | None, target: str | None, start: datetime | None, end: datetime | None,
):
    query = sa.select(AuditLog, EmployeeAccount.display_name).outerjoin(
        EmployeeAccount, sa.and_(AuditLog.actor_type == "employee", EmployeeAccount.id == AuditLog.actor_id)
    ).where(AuditLog.store_id == scope.store.id)
    for condition in (
        AuditLog.action == action if action else None,
        AuditLog.target_type == target if target else None,
        AuditLog.created_at >= start if start else None,
        AuditLog.created_at <= end if end else None,
    ):
        if condition is not None:
            query = query.where(condition)
    total = count_rows(db, query)
    rows = db.execute(page_rows(query.order_by(AuditLog.created_at.desc(), AuditLog.id.desc()), page, size))
    items = []
    for log, name in rows:
        governance = log.action in GOVERNANCE_AUDIT_ACTIONS
        items.append(AuditEntry(
            id=log.id, store_id=scope.store.id, action=log.action, actor_type=log.actor_type,
            actor_id=log.actor_id, actor_name=name, target_type=log.target_type,
            target_id=log.target_id, created_at=log.created_at,
            request_id=log.request_id, before_data=log.before_data if governance else None,
            after_data={k: v for k, v in (log.after_data or {}).items()
                        if k in {"role", "authorization_status", "transfers"}} if governance else None,
            reason=log.reason if governance else None,
        ))
    return Page(items=items, page=page, page_size=size, total=total)


SECURITY_OUTCOMES = {
    "login_failed": "denied", "login_locked": "locked",
    "disabled_employee_login": "denied", "cross_store_denied": "denied",
    "role_access_denied": "denied",
    **dict.fromkeys(GOVERNANCE_AUDIT_ACTIONS, "succeeded"),
}


def security_stream(store_id: UUID):
    events = SecurityEvent
    confirmations = OperationConfirmation
    return sa.union_all(
        sa.select(
            events.id, events.event_type, events.severity, events.actor_type, events.actor_id,
            events.target_type, events.target_id, events.occurred_at, events.status,
            sa.cast(sa.null(), sa.String).label("result"),
            sa.literal("security_event").label("source"),
        ).where(events.store_id == store_id),
        sa.select(
            confirmations.id, confirmations.action_type, sa.literal("info"),
            sa.literal("employee"), confirmations.actor_employee_id, confirmations.target_type,
            confirmations.target_id, confirmations.created_at, sa.literal("resolved"),
            confirmations.decision, sa.literal("operation_confirmation"),
        ).where(confirmations.store_id == store_id),
    ).subquery()


def security_query(scope: ShopAdmin):
    stream = security_stream(scope.store.id)
    state = SecurityInboxState
    query = sa.select(
        stream, EmployeeAccount.display_name.label("actor_name"),
        state.read_at.is_not(None).label("is_read"),
    ).outerjoin(EmployeeAccount, sa.and_(
        stream.c.actor_type == "employee", EmployeeAccount.id == stream.c.actor_id,
    )).outerjoin(state, sa.and_(
        state.store_id == scope.store.id, state.employee_id == scope.account.id,
        state.source == stream.c.source, state.event_id == stream.c.id,
    )).where(state.deleted_at.is_(None))
    return stream.c, query


def security_entry(scope: ShopAdmin, record) -> SecurityEntry:
    return SecurityEntry(
        **{key: value for key, value in record.items() if key != "result"},
        store_id=scope.store.id, store_name=scope.store.name,
        result=record["result"] or SECURITY_OUTCOMES.get(record["event_type"]),
    )


def list_security(
    db: Session, scope: ShopAdmin, page: int, size: int, *,
    event_type: str | None, severity: str | None, actor: str | None,
    start: datetime | None, end: datetime | None, read_status: SecurityReadStatus | None,
):
    fields, query = security_query(scope)
    if read_status:
        query = query.where(
            SecurityInboxState.read_at.is_(None) if read_status == "unread"
            else SecurityInboxState.read_at.is_not(None)
        )
    for condition in (
        fields.event_type == event_type if event_type else None,
        fields.severity == severity if severity else None,
        fields.occurred_at >= start if start else None,
        fields.occurred_at <= end if end else None,
        sa.or_(
            EmployeeAccount.display_name.icontains(actor, autoescape=True),
            EmployeeAccount.username.icontains(actor, autoescape=True),
            sa.cast(fields.actor_id, sa.String) == actor,
        ) if actor else None,
    ):
        if condition is not None:
            query = query.where(condition)
    total = count_rows(db, query)
    query = query.order_by(fields.occurred_at.desc(), fields.id.desc(), fields.source)
    items = [security_entry(scope, row) for row in db.execute(page_rows(query, page, size)).mappings()]
    return Page(items=items, page=page, page_size=size, total=total)


def get_security(
    db: Session, scope: ShopAdmin, event_id: UUID, source: SecuritySource | None = None,
) -> SecurityEntry:
    fields, query = security_query(scope)
    query = query.where(fields.id == event_id)
    if source is not None:
        query = query.where(fields.source == source)
    row = db.execute(query.order_by(fields.source).limit(1)).mappings().first()
    if row is None:
        raise missing("本店安全事件不存在")
    return security_entry(scope, row)


def update_security_inbox(db: Session, scope: ShopAdmin, payload: SecurityInboxUpdate) -> None:
    keys = sorted({(event.source, event.id) for event in payload.events})
    stream = security_stream(scope.store.id).c
    owned = set(db.execute(sa.select(stream.source, stream.id).where(
        sa.tuple_(stream.source, stream.id).in_(keys),
    )))
    if owned != set(keys):
        raise missing("部分安全事件不存在")

    state = SecurityInboxState
    now = clock(db)
    field = "deleted_at" if payload.action == "delete" else "read_at"
    entries = [{
        "store_id": scope.store.id, "employee_id": scope.account.id,
        "source": source, "event_id": event_id, field: None if payload.action == "unread" else now,
    } for source, event_id in keys]
    upsert = insert(state).values(entries)
    value = upsert.excluded[field]
    if payload.action != "unread":
        value = sa.func.coalesce(getattr(state, field), value)
    db.execute(upsert.on_conflict_do_update(
        index_elements=[state.store_id, state.employee_id, state.source, state.event_id],
        set_={field: value},
    ))
    db.commit()
