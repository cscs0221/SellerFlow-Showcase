"""Store-scoped operational signals and evidence-based management decisions."""

import re
from collections import defaultdict
from calendar import monthrange
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

import sqlalchemy as sa

from app.models.catalog import Product
from app.models.after_sales import ServiceTicket
from app.models.logistics import LogisticsEvent, Shipment, ShipmentLine
from app.models.operations import AuditLog, SecurityEvent
from app.models.procurement import ReplenishmentAlert, ReplenishmentCalculation
from app.services import promotion_review
from app.services.auth_limits import clock
from app.services.governance_analytics import daily_sales, order_metrics, ranked_sales
from app.services.ops_inventory import ACTIVE_ALERT_STATUSES

ACTIVE_SHIPMENTS = ("shipped", "in_transit", "customs", "exception")
DAILY_REPORT = "ai_daily_shop_report"
REPORT_SCHEMA = 3


def logistics_signals(db, store, now):
    today = now.astimezone(ZoneInfo(store.timezone)).date()
    last_event = sa.select(sa.func.max(LogisticsEvent.occurred_at)).where(
        LogisticsEvent.shipment_id == Shipment.id, LogisticsEvent.occurred_at <= now,
    ).correlate(Shipment).scalar_subquery()
    last_update = sa.func.coalesce(last_event, Shipment.created_at)
    overdue = Shipment.eta_date < today
    silent = last_update < now - timedelta(hours=72)
    rows = db.execute(sa.select(Shipment, last_update.label("last_event")).where(
        Shipment.store_id == store.id, Shipment.status.in_(ACTIVE_SHIPMENTS),
        sa.or_(Shipment.status == "exception", overdue, silent),
    ).order_by(Shipment.updated_at.desc(), Shipment.id).limit(50)).all()
    by_shipment = {}
    if rows:
        for shipment_id, product_id in db.execute(sa.select(ShipmentLine.shipment_id, ShipmentLine.product_id).where(
            ShipmentLine.shipment_id.in_([row.Shipment.id for row in rows]),
        )):
            by_shipment.setdefault(shipment_id, set()).add(str(product_id))
    return [{
        "id": str(shipment.id), "number": shipment.shipment_no,
        "reasons": [reason for matched, reason in (
            (shipment.status == "exception", "货件已标记异常"),
            (shipment.eta_date is not None and shipment.eta_date < today, "超过预计到货日"),
            (updated < now - timedelta(hours=72), "超过 72 小时无物流节点"),
        ) if matched],
        "data_as_of": updated.isoformat(),
        "product_ids": sorted(by_shipment.get(shipment.id, ())),
    } for shipment, updated in rows]


def inventory_findings(db, store, now):
    calc = ReplenishmentCalculation
    latest = sa.select(calc.id).where(
        calc.store_id == store.id, calc.product_id == Product.id,
    ).order_by(calc.calculation_at.desc(), calc.id.desc()).limit(1).correlate(Product).scalar_subquery()
    rows = db.execute(sa.select(Product, calc).outerjoin(calc, calc.id == latest).where(
        Product.store_id == store.id, Product.status == "active",
    ).order_by(Product.id)).all()
    blocked, missing, ready = {}, {}, 0
    products = {}
    for product, calculation in rows:
        product_id = str(product.id)
        products[product_id] = {"sku": product.internal_sku, "title": product.title}
        if (
            calculation is None or calculation.result_snapshot.get("data_quality") != "ready"
            or now - calculation.data_as_of > timedelta(hours=24)
        ):
            missing[product_id] = product.title
        else:
            ready += 1
            if calculation.risk_level != "none" or (calculation.result_snapshot.get("quantity_gap") or 0) > 0:
                blocked[product_id] = product.title
    count = db.scalar(sa.select(sa.func.count()).select_from(ReplenishmentAlert).where(
        ReplenishmentAlert.store_id == store.id, ReplenishmentAlert.status.in_(ACTIVE_ALERT_STATUSES),
    ))
    return blocked, missing, ready, count, products


def calendar_bounds(zone, now, calendar):
    today = now.astimezone(zone).date()
    if calendar in ("today", "yesterday"):
        start = today if calendar == "today" else today - timedelta(days=1)
        end = start
    elif calendar in ("this_week", "last_week"):
        start = today - timedelta(days=today.weekday())
        if calendar == "last_week":
            start -= timedelta(days=7)
        end = min(today, start + timedelta(days=6))
    else:
        start = today.replace(day=1)
        if calendar == "last_month":
            start = (start - timedelta(days=1)).replace(day=1)
        end = min(today, start.replace(day=monthrange(start.year, start.month)[1]))
    return start, end


def sales_findings(db, store, now, days, bounds):
    zone = ZoneInfo(store.timezone)
    if bounds:
        start, end = bounds
        days = (end - start).days + 1
    else:
        end = now.astimezone(zone).date() - timedelta(days=1)
        start = end - timedelta(days=days - 1)
    current = daily_sales(db, store, start, end, now)
    previous = daily_sales(db, store, start - timedelta(days=days), start - timedelta(days=1), now)
    orders = order_metrics(db, store, datetime.combine(start, time.min, tzinfo=zone),
                          min(now, datetime.combine(end + timedelta(days=1), time.min, tzinfo=zone) - timedelta(microseconds=1)))
    periods = []
    for points in (current, previous):
        days_with_sales = [point for point in points if point.units_sold is not None]
        periods.append((len(days_with_sales), sum(point.units_sold for point in days_with_sales),
                        {source for point in days_with_sales for source in point.sources}))
    (recent_count, recent_units, recent_sources), (prev_count, prev_units, prev_sources) = periods
    comparable = recent_count == prev_count == days and recent_sources == prev_sources and end < now.astimezone(zone).date()
    reason = f"已记录销量由上一期 {prev_units} 件变为本期 {recent_units} 件。" if comparable else (
        f"本期销量有 {recent_count}/{days} 天记录，上一期有 {prev_count}/{days} 天记录，暂不能可靠比较。"
    )
    if "demo" in recent_sources or "demo" in prev_sources:
        reason += "销量包含预置数据。"
    return {
        "reason": reason, "incomplete": not comparable, "period": (start, end),
        "metrics": (("订单", f"{orders.orders} 笔"), ("已付款金额", f"{orders.paid_amount:.2f} {store.currency}"),
                    ("销量记录覆盖", f"{recent_count}/{days} 天"), ("统计日期", f"{start} 至 {end}" if start != end else str(start))) +
                   ((("其中预置订单", f"{orders.simulated_orders} 笔"),) if orders.simulated_orders else ()),
    }


def campaign_sales(db, store, period, now):
    """One grouped query over the same latest revisions as the shop totals."""
    start, end = period
    days = (end - start).days + 1
    rows = ranked_sales(store, start - timedelta(days=days), end, now).c
    current = (rows.stat_date >= start).label("current_period")
    query = sa.select(rows.product_id, rows.marketplace, rows.source, current,
                      sa.func.count().label("days"), sa.func.sum(rows.units_sold).label("units")).where(
        rows.rank == 1,
    ).group_by(rows.product_id, rows.marketplace, rows.source, current)
    periods = defaultdict(lambda: [{}, {}])
    for record in db.execute(query):
        periods[str(record.product_id)][int(record.current_period)][record.marketplace, record.source] = (
            record.days, int(record.units)
        )
    return {"periods": dict(periods), "days": days, "closed": end < now.astimezone(ZoneInfo(store.timezone)).date()}


def section(id_, title, reason, sources, *, metrics=(), action=None, attention=False, breakdown=(), urgency=1):
    return {
        "id": id_, "title": title, "reason": reason, "sources": list(sources),
        "metrics": [{"label": label, "value": str(value)} for label, value in metrics],
        "action": action, "attention": attention, "breakdown": list(breakdown),
        "urgency": urgency if attention else 0,
    }


TOPIC_NAMES = {
    "sales": "经营分析", "inventory": "库存与补货", "logistics": "物流与库存协同",
    "marketing": "促销约束审核", "security": "安全风险", "service": "客服时效",
}
SECURITY_TYPES = {
    "login_failed": ("登录失败", "核对登录时间和来源，确认是否为本人尝试。"),
    "login_locked": ("连续登录失败锁定", "核对被锁定账号及近期登录行为。"),
    "suspicious_login": ("异常登录来源", "向账号本人确认登录来源。"),
    "disabled_employee_login": ("停用账号登录尝试", "核对账号停用记录和访问来源。"),
    "cross_store_denied": ("跨店访问被拒绝", "核对对应员工的店铺授权。"),
    "role_access_denied": ("角色权限不足", "核对员工角色与操作是否匹配。"),
    "agent_access_denied": ("Agent 请求被拦截", "核对该工具请求是否符合店铺授权。"),
    "audit_alert": ("审计告警", "查看原始告警及涉及操作。"),
    "data_quality": ("数据质量异常", "核对来源与更新时间。"),
    "policy_changed": ("关键规则变更", "核对规则变更记录。"),
}


def route_topic(topic):
    patterns = {
        "sales": r"经营|销量|利润|订单|转化|销售|销售额",
        "inventory": r"库存|补货|缺货|周转",
        "logistics": r"物流|到货|供应链|在途|货件",
        "marketing": r"营销|促销|优惠|打折|活动",
        "security": r"安全|权限|登录|锁定|账号|越权|跨店访问|审计",
        "service": r"售后|客服|时效|退款|服务",
    }
    matches = {key for key, pattern in patterns.items() if re.search(pattern, topic)}
    if re.search(r"优化方案|综合|经营情况|经营报告|经营日报|经营与风险|全店风险", topic):
        matches = set(patterns)
    if not matches and re.search(r"风险|异常", topic):
        matches = {"inventory", "logistics", "security", "service"}
    explicit_days = re.search(r"(?:近(?:期)?|最近|过去)?\s*(\d{1,3})\s*天", topic)
    if explicit_days:
        days = min(90, max(1, int(explicit_days[1])))
    else:
        days = 30 if re.search(r"三十天|近一月|最近一?个?月|过去一?个?月|近一?个?月", topic) else 7
    return matches, days


def security_section(db, store, now, days, security_filter, bounds):
    event = SecurityEvent
    start_time, end_time = now - timedelta(days=days), now
    period_label = f"过去 {days} 天"
    if bounds:
        start, end = bounds
        zone = ZoneInfo(store.timezone)
        start_time = datetime.combine(start, time.min, tzinfo=zone)
        end_time = min(now, datetime.combine(end + timedelta(days=1), time.min, tzinfo=zone) - timedelta(microseconds=1))
        period_label = str(start) if start == end else f"{start} 至 {end}"
    condition = [event.store_id == store.id, event.status == "open",
                 event.severity.in_(("warning", "high", "critical")),
                 event.occurred_at.between(start_time, end_time)]
    if security_filter == "login_failed":
        condition.append(event.event_type == "login_failed")
    elif security_filter == "login":
        condition.append(event.event_type.in_(("login_failed", "login_locked", "suspicious_login", "disabled_employee_login")))
    rows = db.execute(sa.select(event.event_type, sa.func.count().label("count"),
                                sa.func.count().filter(event.severity.in_(("high", "critical"))).label("urgent"))
                      .where(*condition).group_by(event.event_type)
                      .order_by(sa.desc("urgent"), sa.desc("count"), event.event_type)).all()
    total = sum(row.count for row in rows)
    urgent = sum(row.urgent for row in rows)
    breakdown = []
    for kind, count, _ in rows:
        label, detail = SECURITY_TYPES.get(kind, ("其他安全事件", "查看安全监控中的事件详情。"))
        breakdown.append({"label": label, "count": count, "detail": detail})
    kind_label = {"login_failed": "登录失败事件", "login": "登录事件"}.get(security_filter, "安全事件")
    headline = (f"{period_label}有 {total} 条警告及以上{kind_label}仍需核对，其中高危及严重 {urgent} 条。"
                if total else f"{period_label}未发现待关注的{kind_label}。")
    return section("security", TOPIC_NAMES["security"], headline, ("本店安全事件",),
                   metrics=(("待关注", f"{total} 条"), ("高危及严重", f"{urgent} 条")),
                   action=("优先核对高危及严重事件。" if urgent else
                           "在安全监控核对事件来源和对应账号。" if total else None),
                   attention=total > 0, breakdown=breakdown, urgency=3 if urgent else 2)


def service_section(db, store, now):
    ticket = ServiceTicket
    active = (ticket.store_id == store.id, ticket.status.not_in(("resolved", "closed")))
    overdue = db.scalar(sa.select(sa.func.count()).select_from(ticket).where(
        *active, ticket.first_response_at.is_(None), ticket.sla_due_at < now,
    ))
    untracked = db.scalar(sa.select(sa.func.count()).select_from(ticket).where(
        *active, ticket.first_response_at.is_(None), ticket.sla_due_at.is_(None),
    ))
    reason = ("请优先跟进超过首次响应时限的工单。" if overdue else "当前计入时效的工单均未超过首次响应时限。")
    if untracked:
        reason += f"另有 {untracked} 张未首次回复的工单缺少响应期限。"
    return section("service", TOPIC_NAMES["service"], reason, ("客服与售后工单",),
                   metrics=(("首次响应超时", f"{overdue} 张"), ("缺少响应期限", f"{untracked} 张")),
                   action="请运营核对未回复工单及适用的服务 SLA。" if overdue or untracked else None,
                   attention=bool(overdue or untracked), urgency=2 if overdue else 1)


def shop_report(db, store, topic, *, now=None, selection=None, promotion_plan=False):
    now = now or clock(db)
    if selection is None:
        requested, days = route_topic(topic)
        security_filter = "login" if re.search(r"登录|锁定", topic) and not re.search(r"权限|越权|综合|日报", topic) else None
        calendar = None
    else:
        requested, days, security_filter, calendar = selection
    if promotion_plan:
        requested = requested | promotion_review.TOPICS
    bounds = calendar_bounds(ZoneInfo(store.timezone), now, calendar) if calendar else None
    sections = []
    if "sales" in requested:
        sales = sales_findings(db, store, now, days, bounds)
        sections.append(section("sales", TOPIC_NAMES["sales"], sales["reason"], ("店铺订单", "日销量记录"),
                                metrics=sales["metrics"], attention=sales["incomplete"],
                                action="补齐销量记录后再比较趋势。" if sales["incomplete"] else None))
    if requested & {"inventory", "marketing", "logistics"}:
        blocked, missing, ready, alerts, products = inventory_findings(db, store, now)
        if "inventory" in requested:
            reason = (f"{len(blocked)} 个 SKU 存在补货风险。" if blocked else
                      "近期计算未发现补货风险。" if ready else "暂无可用的近期计算，当前无法判断缺货风险。")
            if missing:
                reason += f"另有 {len(missing)} 个 SKU 缺少可用计算。"
            sections.append(section("inventory", TOPIC_NAMES["inventory"], reason,
                                    ("补货计算快照", "补货预警"),
                                    metrics=(("未结束预警", f"{alerts} 条"), ("数据待补", f"{len(missing)} 个 SKU")),
                                    action="请运营先更新库存和销量，再重新运行补货扫描。" if missing else
                                    "请运营核对预警涉及的 SKU 和到货计划。" if blocked else None,
                                    attention=bool(missing or blocked or not ready), urgency=2 if blocked else 1))
        if "logistics" in requested:
            signals = logistics_signals(db, store, now)
            affected = {product_id for signal in signals for product_id in signal["product_ids"]}
            conflicts = set(blocked) & affected
            count = "至少 50" if len(signals) == 50 else str(len(signals))
            reason = f"有 {count} 票待核对货件。" if signals else "当前未发现逾期、异常或超过 72 小时未更新的在途货件。"
            if conflicts:
                reason += f"其中关联 {len(conflicts)} 个存在补货风险的 SKU。"
            details = []
            for signal in signals:
                impacted = [blocked[sku] for sku in signal["product_ids"] if sku in conflicts]
                if impacted:
                    details.append({"label": signal["number"], "count": len(impacted),
                                    "detail": "、".join(signal["reasons"]) + "。关联商品包括" + "、".join(impacted[:3]) + "。"})
            sections.append(section("logistics", TOPIC_NAMES["logistics"], reason,
                                    ("头程货件", "物流事件", "补货计算快照"),
                                    metrics=(("待核对货件", f"{count} 票"), ("关联补货风险", f"{len(conflicts)} 个 SKU")),
                                    action="核对到货时间，优先评估相关 SKU 的加急或调拨。" if conflicts else
                                    "请运营核对异常货件的最新到货信息。" if signals else None,
                                    breakdown=details[:5], attention=bool(signals), urgency=3 if conflicts else 2))
        if "marketing" in requested:
            held = {**missing, **blocked}
            names = "、".join(dict.fromkeys(list(held.values())[:3]))
            reason = f"建议暂缓安排 {len(held)} 个库存有风险或缺少近期计算的 SKU 参与促销。" if held else \
                "本次库存检查未发现需要暂缓的 SKU。"
            if not ready and not held:
                reason = "当前没有可核对的在售商品，无法评估促销库存。"
            if names:
                reason += f"优先核对 {names}。"
            sections.append(section("marketing", TOPIC_NAMES["marketing"], reason,
                                    ("补货计算快照",),
                                    action="设置优惠前核对采购与履约成本、毛利要求和活动预算。",
                                    attention=bool(held or not ready)))
    if "service" in requested:
        sections.append(service_section(db, store, now))
    if "security" in requested:
        sections.append(security_section(db, store, now, days, security_filter, bounds))
    report = {"items": sections, "data_as_of": now.isoformat(), "schema_version": REPORT_SCHEMA,
              "range_days": ((bounds[1] - bounds[0]).days + 1 if bounds else days) if requested else None}
    if promotion_plan:
        report.update(promotion_review.analyze(sections, {
            "products": products, "inventory": {"blocked": set(blocked), "missing": set(missing)},
            "sales": campaign_sales(db, store, sales["period"], now), "logistics": signals,
        }))
    return report


def last_daily_report(db, store):
    row = db.scalar(sa.select(AuditLog).filter_by(store_id=store.id, action=DAILY_REPORT)
                    .order_by(AuditLog.created_at.desc(), AuditLog.id.desc()).limit(1))
    return row.after_data if row else None

