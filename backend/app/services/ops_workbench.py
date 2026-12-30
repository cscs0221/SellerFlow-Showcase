import sqlalchemy as sa

from app.models.after_sales import ServiceTicket
from app.models.logistics import Shipment
from app.models.procurement import PurchasePlan, ReplenishmentAlert
from app.services.auth import clock
from app.services.ops_inventory import ACTIVE_ALERT_STATUSES, alert_query, alert_view


def overview(db, store_id):
    alerts = [
        alert_view(*row) for row in db.execute(alert_query(store_id).where(
            ReplenishmentAlert.status.in_(ACTIVE_ALERT_STATUSES),
        ))
    ]
    tickets = db.scalars(sa.select(ServiceTicket).where(
        ServiceTicket.store_id == store_id,
        ServiceTicket.status.in_(("waiting_assignment", "processing", "waiting_confirmation")),
    ))
    plans = db.scalars(sa.select(PurchasePlan).where(
        PurchasePlan.store_id == store_id, PurchasePlan.status == "pending_confirmation",
    ))
    shipments = db.scalars(sa.select(Shipment).where(
        Shipment.store_id == store_id, Shipment.status == "exception",
    ))
    todos = []
    for ticket in tickets:
        after_sales = ticket.ticket_type == "after_sales"
        todos.append({
            "id": ticket.id, "module": "after_sales" if after_sales else "service",
            "title": "处理售后工单" if after_sales else "处理客服工单",
            "target_type": "after_sales_ticket" if after_sales else "service_ticket", "target_id": ticket.id,
            "status": ticket.status, "priority": ticket.priority, "data_as_of": ticket.updated_at,
        })
    for plan in plans:
        todos.append({
            "id": plan.id, "module": "purchase", "title": plan.title,
            "target_type": "purchase_plan", "target_id": plan.id,
            "status": plan.status, "data_as_of": plan.updated_at,
        })
    for shipment in shipments:
        todos.append({
            "id": shipment.id, "module": "logistics", "title": f"处理货件异常 {shipment.shipment_no}",
            "target_type": "shipment", "target_id": shipment.id, "status": shipment.status,
            "priority": "high", "data_as_of": shipment.updated_at, "simulated": shipment.source == "demo",
        })
    todos.sort(key=lambda todo: (todo["data_as_of"], todo["id"]), reverse=True)
    return {"metrics": [], "alerts": alerts, "todos": todos, "quick_links": [], "data_as_of": clock(db)}
