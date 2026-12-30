from datetime import date
from typing import Annotated
from uuid import UUID

from time import perf_counter

import sqlalchemy as sa
from pydantic import BaseModel, ConfigDict, Field
from fastapi import APIRouter, Depends, Query

from app.api.auth import Database, Token
from app.api.governance import IdempotencyKey, Keyword, PageNumber, PageSize
from app.core.api_errors import ApiError, forbidden
from app.models.accounts import Store
from app.models.catalog import Product, ProductCategory
from app.services.buyer_catalog import visible_listing
from app.models.operations import AuditLog
from app.schemas.auth import Envelope
from app.schemas.governance import Page
from app.services import auth, ops_catalog, governance, ops_inventory as inventory, ops_policies, ops_replenishment, ops_supply as supply, ops_workbench

from app.services import buyer_knowledge, ops_logistics, product_copy, retrieval_ranking
from app.services.auth_limits import clock
from app.services.shop_intelligence import logistics_signals
from app.services.shop_monitoring import SCAN_ACTION

router = APIRouter(prefix="/ops", tags=["运营业务查询"])
Filter = Annotated[str | None, Query(max_length=64, pattern=r"^[^\x00]*$")]
PageResponse = Envelope[Page[dict]]
RecordResponse = Envelope[dict]


def authorized_store(db: Database, token: Token) -> UUID:
    account, _, session = auth.authenticated_employee(db, token)
    auth.require_password_changed(account)
    if session.current_store_id is None:
        raise forbidden("请先选择店铺")
    return session.current_store_id


def operations_store(db: Database, token: Token) -> UUID:
    _, store_id = auth.require_employee_store(db, token, role="operations")
    return store_id


Shop = Annotated[UUID, Depends(authorized_store)]
OperationsShop = Annotated[UUID, Depends(operations_store)]


@router.get("/workbench")
def workbench(db: Database, store: OperationsShop) -> RecordResponse:
    return RecordResponse(message="查询成功", data=ops_workbench.overview(db, store))


class RetrievalProbe(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    question: str = Field(min_length=1, max_length=300, pattern=r"^[^\x00]+$")
    product_id: UUID | None = None


@router.post("/knowledge/probe")
def probe_knowledge(payload: RetrievalProbe, db: Database, store: OperationsShop) -> RecordResponse:
    start = perf_counter()
    title = None
    if payload.product_id and retrieval_ranking.is_reference(payload.question):
        title = db.scalar(sa.select(Product.title).join(Store, Store.id == Product.store_id)
                          .join(ProductCategory, ProductCategory.id == Product.category_id)
                          .where(Product.store_id == store, Product.id == payload.product_id, visible_listing()))
    query = retrieval_ranking.rewrite(payload.question, title)
    local = retrieval_ranking.local_enabled()
    candidates = buyer_knowledge.recall(
        db, query, None, store_id=store,
        product_ids=[payload.product_id] if payload.product_id else None,
    )
    rankings = {}
    for strategy in ("lexical", "semantic", "rrf", "baseline", "hybrid"):
        hits = buyer_knowledge.rank_candidates(candidates, payload.question, strategy, local=local)
        rankings[strategy] = [
            {"chunk_id": str(hit.chunk_id), "title": hit.title, "version": hit.version,
             "snippet": hit.content[:600]} for hit in hits
        ]
    return RecordResponse(message="检索完成", data={
        "rankings": rankings, "vector_status": candidates.vector_status, "retrieval_query": query,
        "elapsed_ms": round((perf_counter() - start) * 1000, 1),
    })


@router.get("/products")
def products(
    db: Database, store: Shop, page: PageNumber = 1, page_size: PageSize = 20,
    keyword: Keyword = None, status: Filter = None,
) -> PageResponse:
    return PageResponse(message="查询成功", data=inventory.list_products(db, store, page, page_size, keyword, status))


@router.post("/products/copy-draft")
def listing_copy(payload: product_copy.DraftInput, store: OperationsShop) -> RecordResponse:
    return RecordResponse(message="文案草稿已生成", data=product_copy.generate_copy(payload))


@router.get("/products/categories")
def product_categories(db: Database, store: OperationsShop) -> RecordResponse:
    return RecordResponse(message="查询成功", data={"items": ops_catalog.listing_categories(db)})


@router.post("/products", status_code=201)
def publish_new_product(db: Database, token: Token, key: IdempotencyKey, payload: ops_catalog.NewListing) -> RecordResponse:
    actor, store_id = auth.require_employee_store(db, token, role="operations")
    result = ops_catalog.create_listing(db, store_id, actor.id, payload, key)
    db.commit()
    return RecordResponse(message="商品已上架", data=result)


@router.get("/products/{product_id}")
def listing_details(db: Database, store: OperationsShop, product_id: UUID) -> RecordResponse:
    return RecordResponse(message="查询成功", data=ops_catalog.product_details(db, store, product_id))


@router.patch("/products/{product_id}")
def save_listing_details(db: Database, token: Token, key: IdempotencyKey, product_id: UUID,
                         payload: ops_catalog.EditListing) -> RecordResponse:
    actor, store_id = auth.require_employee_store(db, token, role="operations")
    result = ops_catalog.edit_listing(db, store_id, actor.id, product_id, payload, key)
    db.commit()
    return RecordResponse(message="商品资料已更新", data=result)


@router.patch("/products/{product_id}/status")
def set_product_status(db: Database, token: Token, product_id: UUID, payload: ops_catalog.ListingStatus) -> RecordResponse:
    actor, store_id = auth.require_employee_store(db, token, role="operations")
    result = ops_catalog.change_listing(db, store_id, actor.id, product_id, payload.status)
    db.commit()
    return RecordResponse(message="商品状态已更新", data=result)


@router.get("/products/{product_id}/content")
def product_content(
    db: Database, store: OperationsShop, product_id: UUID,
    version: Annotated[int | None, Query(ge=1)] = None,
) -> RecordResponse:
    return RecordResponse(message="查询成功", data=inventory.product_content(db, store, product_id, version))


@router.get("/store-policies/{kind}")
def shop_policies(db: Database, token: Token, kind: ops_policies.PolicyKind) -> RecordResponse:
    account, _, session = auth.authenticated_employee(db, token)
    auth.require_password_changed(account)
    if session.current_store_id is None:
        raise forbidden("请先选择店铺")
    return RecordResponse(message="查询成功", data=ops_policies.list_policies(
        db, session.current_store_id, kind, admin=account.role == "store_admin",
    ))


@router.post("/store-policies/{kind}/drafts", status_code=201)
def save_policy_draft(db: Database, token: Token, kind: ops_policies.PolicyKind,
                      key: IdempotencyKey, payload: ops_policies.PolicyDraft) -> RecordResponse:
    scope = governance.admin_scope(db, token)
    result = ops_policies.save_draft(db, scope, kind, payload, key)
    db.commit()
    return RecordResponse(message="规则草稿已保存", data=result)


@router.post("/store-policies/{kind}/{policy_id}/publish")
def publish_policy(db: Database, token: Token, kind: ops_policies.PolicyKind, policy_id: UUID,
                   key: IdempotencyKey, payload: ops_policies.PublishPolicy) -> RecordResponse:
    scope = governance.admin_scope(db, token)
    result = ops_policies.publish_policy(db, scope, kind, policy_id, payload, key)
    db.commit()
    return RecordResponse(message="规则已发布", data=result)


@router.post("/store-policies/discount/{policy_id}/disable")
def disable_discount(db: Database, token: Token, policy_id: UUID, key: IdempotencyKey,
                     payload: ops_policies.StopDiscount) -> RecordResponse:
    scope = governance.admin_scope(db, token)
    result = ops_policies.stop_discount(db, scope, policy_id, payload, key)
    db.commit()
    return RecordResponse(message="优惠券已停用", data=result)


@router.get("/inventory/balances")
def balances(
    db: Database, store: Shop, page: PageNumber = 1, page_size: PageSize = 20, keyword: Keyword = None,
) -> PageResponse:
    return PageResponse(message="查询成功", data=inventory.list_balances(db, store, page, page_size, keyword))


@router.get("/fba-inventory")
def fba_inventory(
    db: Database, store: Shop, page: PageNumber = 1, page_size: PageSize = 20,
    product_id: UUID | None = None, marketplace: Filter = None,
) -> PageResponse:
    data = inventory.list_fba_inventory(db, store, page, page_size, product_id, marketplace)
    return PageResponse(message="查询成功", data=data)


@router.get("/daily-sales")
def sales(
    db: Database, store: Shop, page: PageNumber = 1, page_size: PageSize = 20,
    product_id: UUID | None = None, start: Annotated[date | None, Query(alias="from")] = None,
    end: Annotated[date | None, Query(alias="to")] = None,
) -> PageResponse:
    if start is not None and end is not None and start > end:
        raise ApiError(422, "VALIDATION_ERROR", "起始日期不能晚于截止日期")
    return PageResponse(message="查询成功", data=inventory.list_sales(db, store, page, page_size, product_id, start, end))


@router.get("/replenishment/rules")
def rules(
    db: Database, store: OperationsShop, page: PageNumber = 1, page_size: PageSize = 20,
    product_id: UUID | None = None,
) -> PageResponse:
    return PageResponse(message="查询成功", data=inventory.list_rules(db, store, page, page_size, product_id))


@router.put("/replenishment/rules/{product_id}")
def update_replenishment_rule(db: Database, token: Token, key: IdempotencyKey, product_id: UUID,
                              payload: ops_replenishment.RuleUpdate) -> RecordResponse:
    actor, store_id = auth.require_employee_store(db, token, role="operations")
    result = ops_replenishment.save_rule(db, store_id, actor.id, product_id, payload, key)
    db.commit()
    return RecordResponse(message="补货参数已保存", data=result)


@router.post("/replenishment/inputs/{product_id}")
def record_replenishment_inputs(db: Database, token: Token, key: IdempotencyKey, product_id: UUID,
                                payload: ops_replenishment.ReplenishmentInputs) -> RecordResponse:
    actor, store_id = auth.require_employee_store(db, token, role="operations")
    result = ops_replenishment.record_inputs(db, store_id, actor.id, product_id, payload, key)
    db.commit()
    return RecordResponse(message="补货数据已保存", data=result)


@router.post("/replenishment/scan")
def start_replenishment_scan(db: Database, token: Token, key: IdempotencyKey,
                             payload: ops_replenishment.ScanRequest) -> RecordResponse:
    actor, store_id = auth.require_employee_store(db, token, role="operations")
    result = ops_replenishment.start_scan(db, store_id, actor.id, payload, key)
    db.commit()
    return RecordResponse(message="扫描完成", data=result)


@router.get("/replenishment/scans/{batch_id}")
def replenishment_scan(db: Database, store: OperationsShop, batch_id: UUID) -> RecordResponse:
    return RecordResponse(message="查询成功", data=ops_replenishment.scan_progress(db, store, batch_id))


@router.get("/replenishment/calculations/{product_id}")
def calculations(
    db: Database, store: OperationsShop, product_id: UUID, limit: PageSize = 5,
) -> PageResponse:
    return PageResponse(message="查询成功", data=inventory.list_calculations(db, store, product_id, limit))


@router.get("/replenishment/alerts")
def alerts(
    db: Database, store: Shop, page: PageNumber = 1, page_size: PageSize = 20,
    status: Filter = None, risk_level: Filter = None,
) -> PageResponse:
    return PageResponse(message="查询成功", data=inventory.list_alerts(db, store, page, page_size, status, risk_level))


@router.post("/replenishment/alerts/{alert_id}/actions")
def update_alert_status(db: Database, token: Token, key: IdempotencyKey, alert_id: UUID,
                        payload: ops_replenishment.AlertAction) -> RecordResponse:
    actor, store = auth.require_employee_store(db, token, role="operations")
    result = ops_replenishment.act_on_alert(db, store, actor.id, alert_id, payload, key)
    db.commit()
    return RecordResponse(message="预警已更新", data=result)


@router.delete("/replenishment/alerts/{alert_id}")
def remove_resolved_alert(db: Database, token: Token, alert_id: UUID) -> RecordResponse:
    actor, store = auth.require_employee_store(db, token, role="operations")
    result = ops_replenishment.delete_resolved_alert(db, store, actor.id, alert_id)
    db.commit()
    return RecordResponse(message="预警已删除", data=result)


@router.post("/replenishment/alerts/{alert_id}/create-plan", status_code=201)
def create_replenishment_plan(db: Database, token: Token, key: IdempotencyKey, alert_id: UUID,
                              payload: supply.CreateReplenishmentPlan) -> RecordResponse:
    actor, store_id = auth.require_employee_store(db, token, role="operations")
    result = supply.create_plan_from_alert(db, store_id, actor.id, alert_id, payload, key)
    db.commit()
    return RecordResponse(message="补货方案草稿已保存", data=result)


@router.get("/purchase-plans")
def plans(
    db: Database, store: OperationsShop, page: PageNumber = 1, page_size: PageSize = 20, status: Filter = None,
) -> PageResponse:
    return PageResponse(message="查询成功", data=supply.list_plans(db, store, page, page_size, status))


@router.get("/purchase-plans/{plan_id}")
def plan(db: Database, store: OperationsShop, plan_id: UUID) -> RecordResponse:
    return RecordResponse(message="查询成功", data=supply.plan_detail(db, store, plan_id))


@router.post("/purchase-plan-versions/{version_id}/submit")
def submit_purchase_plan(db: Database, token: Token, key: IdempotencyKey, version_id: UUID,
                         payload: supply.SubmitPlan) -> RecordResponse:
    actor, store_id = auth.require_employee_store(db, token, role="operations")
    result = supply.submit_plan(db, store_id, actor.id, version_id, payload, key)
    db.commit()
    return RecordResponse(message="方案已提交待确认", data=result)


@router.delete("/purchase-plans/{plan_id}")
def remove_purchase_plan(db: Database, token: Token, plan_id: UUID) -> RecordResponse:
    actor, store_id = auth.require_employee_store(db, token, role="operations")
    result = supply.delete_plan(db, store_id, actor.id, plan_id)
    db.commit()
    return RecordResponse(message="采购方案已删除", data=result)


@router.post("/purchase-plan-versions/{version_id}/confirm", status_code=202)
def confirm_purchase_plan(db: Database, token: Token, key: IdempotencyKey, version_id: UUID,
                          payload: supply.ConfirmPlan) -> RecordResponse:
    actor, store_id = auth.require_employee_store(db, token, role="operations")
    result = supply.confirm_plan(db, store_id, actor.id, version_id, payload, key)
    db.commit()
    return RecordResponse(message="采购方案已确认，采购单已创建", data=result)


@router.get("/monitoring")
def monitoring(db: Database, store: OperationsShop) -> RecordResponse:
    now = clock(db)
    last_scan = db.scalar(sa.select(AuditLog).filter_by(store_id=store, action=SCAN_ACTION)
                         .order_by(AuditLog.created_at.desc(), AuditLog.id.desc()).limit(1))
    return RecordResponse(message="查询成功", data={
        "shipments": logistics_signals(db, db.get_one(Store, store), now),
        "last_scan": last_scan.after_data if last_scan else None,
        "data_as_of": now.isoformat(),
    })


@router.get("/purchase-orders")
def orders(
    db: Database, store: OperationsShop, page: PageNumber = 1, page_size: PageSize = 20,
    status: Filter = None, supplier_id: UUID | None = None,
) -> PageResponse:
    return PageResponse(message="查询成功", data=supply.list_orders(db, store, page, page_size, status, supplier_id))


@router.get("/purchase-orders/{purchase_order_id}")
def order(db: Database, store: OperationsShop, purchase_order_id: UUID) -> RecordResponse:
    return RecordResponse(message="查询成功", data=supply.order_detail(db, store, purchase_order_id))


@router.post("/purchase-orders/{purchase_order_id}/cancel")
def cancel_order(db: Database, token: Token, key: IdempotencyKey, purchase_order_id: UUID,
                 payload: supply.CancelPurchaseOrder) -> RecordResponse:
    actor, store = auth.require_employee_store(db, token, role="operations")
    result = supply.cancel_purchase_order(db, store, actor.id, purchase_order_id, payload, key)
    db.commit()
    return RecordResponse(message="采购单已取消", data=result)


@router.get("/purchase-orders/{purchase_order_id}/receipts")
def receipts(
    db: Database, store: OperationsShop, purchase_order_id: UUID, page: PageNumber = 1, page_size: PageSize = 20,
) -> PageResponse:
    return PageResponse(message="查询成功", data=supply.list_receipts(db, store, purchase_order_id, page, page_size))


@router.post("/purchase-orders/{purchase_order_id}/receipts", status_code=201)
def create_receipt(db: Database, token: Token, key: IdempotencyKey, purchase_order_id: UUID,
                   payload: ops_logistics.ReceiptInput) -> RecordResponse:
    actor, store = auth.require_employee_store(db, token, role="operations")
    result = ops_logistics.receive_order(db, store, actor.id, purchase_order_id, payload, key)
    db.commit()
    return RecordResponse(message="收货已登记", data=result)


@router.get("/executions/{execution_id}")
def execution(db: Database, store: OperationsShop, execution_id: UUID) -> RecordResponse:
    return RecordResponse(message="查询成功", data=supply.execution_detail(db, store, execution_id))


@router.get("/shipments")
def shipments(
    db: Database, store: Shop, page: PageNumber = 1, page_size: PageSize = 20,
    keyword: Keyword = None, status: Filter = None,
) -> PageResponse:
    return PageResponse(message="查询成功", data=supply.list_shipments(db, store, page, page_size, keyword, status))


@router.post("/shipments", status_code=201)
def create_shipment(db: Database, token: Token, key: IdempotencyKey,
                    payload: ops_logistics.ShipmentInput) -> RecordResponse:
    actor, store = auth.require_employee_store(db, token, role="operations")
    result = ops_logistics.create_shipment(db, store, actor.id, payload, key)
    db.commit()
    return RecordResponse(message="发运计划已创建", data=result)


@router.put("/shipments/{shipment_id}/quantities")
def update_shipment_quantities(db: Database, token: Token, key: IdempotencyKey, shipment_id: UUID,
                               payload: ops_logistics.ShipmentQuantitiesInput) -> RecordResponse:
    actor, store = auth.require_employee_store(db, token, role="operations")
    result = ops_logistics.update_shipment_quantities(db, store, actor.id, shipment_id, payload, key)
    db.commit()
    return RecordResponse(message="货件数量与库存已更新", data=result)


@router.post("/shipments/{shipment_id}/simulate-next")
def simulate_shipment_next(db: Database, token: Token, key: IdempotencyKey, shipment_id: UUID,
                           payload: ops_logistics.AdvanceShipmentInput) -> RecordResponse:
    actor, store = auth.require_employee_store(db, token, role="operations")
    result = ops_logistics.advance_shipment(db, store, actor.id, shipment_id, payload, key)
    db.commit()
    return RecordResponse(message="模拟节点已更新", data=result)


@router.get("/shipments/{shipment_id}")
def shipment(db: Database, store: Shop, shipment_id: UUID) -> RecordResponse:
    return RecordResponse(message="查询成功", data=supply.shipment_detail(db, store, shipment_id))


@router.get("/shipments/{shipment_id}/timeline")
def timeline(db: Database, store: Shop, shipment_id: UUID) -> RecordResponse:
    return RecordResponse(message="查询成功", data=supply.shipment_timeline(db, store, shipment_id))
