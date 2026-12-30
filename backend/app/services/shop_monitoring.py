"""Run due inventory scans and store a daily management report per shop."""

import asyncio
import logging
import os
from contextlib import asynccontextmanager, suppress
from datetime import timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

import sqlalchemy as sa

from app.core.database import get_session_factory
from app.models.accounts import Store
from app.models.catalog import Product
from app.models.after_sales import ServiceTicket
from app.models.conversations import Conversation
from app.models.operations import AuditLog
from app.models.procurement import ReplenishmentCalculation, ReplenishmentRule
from app.services import reply_recovery
from app.services.auth_limits import clock
from app.services.buyer_support import (
    HUMAN_SERVICE_PROMPT_DELAY, HUMAN_SERVICE_RESPONSE_WINDOW, sync_human_service,
)
from app.services.buyer_knowledge import index_pending_listings
from app.services.ops_replenishment import calculate, reopen_due_alerts
from app.services.shop_intelligence import DAILY_REPORT, REPORT_SCHEMA, last_daily_report, shop_report

logger = logging.getLogger(__name__)
SCAN_ACTION = "ai_scheduled_inventory_scan"
POLL_TIME = 60


def run_store_monitoring(db, store):
    locked = db.scalar(sa.text("SELECT pg_try_advisory_xact_lock(hashtextextended(:key, 0))"),
                       {"key": "ops-store:" + str(store.id)})
    if not locked:
        return
    now = clock(db)
    reopen_due_alerts(db, store.id, now)
    rule, calc = ReplenishmentRule, ReplenishmentCalculation
    last = sa.select(sa.func.max(calc.calculation_at)).where(
        calc.store_id == store.id, calc.product_id == Product.id,
    ).correlate(Product).scalar_subquery()
    products = db.scalars(sa.select(Product).join(rule, sa.and_(
        rule.store_id == store.id, rule.product_id == Product.id, rule.status == "active",
    )).where(Product.store_id == store.id, Product.status == "active", rule.scan_interval_hours > 0,
             sa.or_(last.is_(None), last <= now - rule.scan_interval_hours * sa.literal(timedelta(hours=1))))
        .order_by(last.asc().nullsfirst(), Product.id).limit(100)).all()
    if products:
        batch = uuid4()
        incomplete = sum(calculate(db, store, product, batch, now) for product in products)
        db.add(AuditLog(
            store_id=store.id, actor_type="system", action=SCAN_ACTION,
            target_type="replenishment_scan", target_id=batch,
            after_data={"processed": len(products), "incomplete": incomplete, "data_as_of": now.isoformat()},
        ))
        db.flush()

    day = now.astimezone(ZoneInfo(store.timezone)).date().isoformat()
    previous = last_daily_report(db, store)
    if not previous or previous.get("report_date") != day or previous.get("schema_version") != REPORT_SCHEMA:
        report = shop_report(db, store, "近 30 天经营日报", now=now)
        db.add(AuditLog(
            store_id=store.id, actor_type="system", action=DAILY_REPORT,
            target_type="store", target_id=store.id, after_data={**report, "report_date": day},
        ))


def scan_cycle():
    factory = get_session_factory()
    with factory() as db:
        ids = db.scalars(sa.select(Store.id).where(Store.status == "active").order_by(Store.id)).all()
    for store_id in ids:
        try:
            with factory.begin() as db:
                store = db.get(Store, store_id)
                if store and store.status == "active":
                    run_store_monitoring(db, store)
        except Exception as exc:
            logger.error("Store monitoring failed for %s (%s)", store_id, type(exc).__name__)


async def run_scheduled_monitoring():
    while True:
        try:
            await asyncio.to_thread(scan_cycle)
            await asyncio.to_thread(index_pending_listings)
        except Exception as exc:
            logger.error("Monitoring cycle failed (%s)", type(exc).__name__)
        await asyncio.sleep(POLL_TIME)


def consultation_cycle():
    with get_session_factory().begin() as db:
        now = clock(db)
        waiting_since = sa.case(
            (ServiceTicket.buyer_continued_at >= ServiceTicket.last_reply_at, ServiceTicket.buyer_continued_at),
            else_=ServiceTicket.idle_prompted_at,
        )
        ids = db.scalars(sa.select(Conversation.id).join(
            ServiceTicket, ServiceTicket.conversation_id == Conversation.id,
        ).where(
            Conversation.conversation_type == "store_consultation", Conversation.status == "active",
            ServiceTicket.status == "waiting_buyer", ServiceTicket.ticket_type != "after_sales",
            sa.or_(waiting_since <= now - HUMAN_SERVICE_RESPONSE_WINDOW, sa.and_(
                waiting_since.is_(None), ServiceTicket.last_reply_at <= now - HUMAN_SERVICE_PROMPT_DELAY,
            )),
        ).order_by(Conversation.id).limit(100).with_for_update(of=Conversation, skip_locked=True)).unique().all()
        for conversation_id in ids:
            sync_human_service(db, db.get_one(Conversation, conversation_id), now)


async def run_consultation_monitoring():
    while True:
        try:
            await asyncio.to_thread(consultation_cycle)
        except Exception as exc:
            logger.error("Consultation monitoring failed (%s)", type(exc).__name__)
        await asyncio.sleep(12)


@asynccontextmanager
async def monitoring_lifespan(_app):
    tasks = [asyncio.create_task(run_consultation_monitoring())]
    if os.getenv("SELLERFLOW_REPLY_RECOVERY_ENABLED", "1") != "0":
        tasks.append(asyncio.create_task(reply_recovery.monitor()))
    if os.getenv("SELLERFLOW_MONITORING_ENABLED", "1") != "0":
        tasks.append(asyncio.create_task(run_scheduled_monitoring()))
    try:
        yield
    finally:
        for task in tasks:
            task.cancel()
        for task in tasks:
            with suppress(asyncio.CancelledError):
                await task
