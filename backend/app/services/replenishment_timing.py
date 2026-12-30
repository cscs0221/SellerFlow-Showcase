from math import ceil

import sqlalchemy as sa

from app.models.logistics import Shipment, ShipmentLine
from app.models.procurement import PurchaseOrder, PurchaseOrderLine, PurchaseReceipt, PurchaseReceiptLine


def lead_time_evidence(db, store_id, product_id, rule, now, today):
    mode = rule.config.get("lead_time_mode", "auto")
    evidence = {
        "lead_time_days": rule.lead_time_days,
        "configured_lead_time_days": rule.lead_time_days,
        "lead_time_source": "manual" if mode == "manual" else "fallback",
    }
    if mode == "manual":
        return evidence

    purchases = db.execute(sa.select(
        sa.func.max(PurchaseReceipt.received_at - PurchaseOrder.created_at),
        sa.func.count(sa.distinct(PurchaseOrder.id)),
    ).select_from(PurchaseReceiptLine)
        .join(PurchaseReceipt, PurchaseReceipt.id == PurchaseReceiptLine.receipt_id)
        .join(PurchaseOrderLine, PurchaseOrderLine.id == PurchaseReceiptLine.purchase_order_line_id)
        .join(PurchaseOrder, PurchaseOrder.id == PurchaseOrderLine.purchase_order_id)
        .where(PurchaseOrder.store_id == store_id, PurchaseReceipt.store_id == store_id,
               PurchaseReceipt.purchase_order_id == PurchaseOrder.id, PurchaseReceipt.status == "posted",
               PurchaseOrderLine.product_id == product_id, PurchaseOrderLine.received_qty >= PurchaseOrderLine.quantity,
               PurchaseReceipt.received_at >= PurchaseOrder.created_at, PurchaseReceipt.received_at <= now)).one()
    duration, count = purchases
    if duration is not None:
        evidence["procurement_timing"] = {"days": max(1, ceil(duration.total_seconds() / 86400)), "samples": count}

    shipping = db.execute(sa.select(
        Shipment.channel, sa.func.max(Shipment.available_on - Shipment.dispatched_on),
        sa.func.count(sa.distinct(Shipment.id)),
    ).join(ShipmentLine, ShipmentLine.shipment_id == Shipment.id)
      .where(Shipment.store_id == store_id, ShipmentLine.product_id == product_id,
             Shipment.status == "fulfillable", Shipment.channel.is_not(None),
             Shipment.dispatched_on.is_not(None), Shipment.available_on >= Shipment.dispatched_on,
             Shipment.available_on <= today)
      .group_by(Shipment.channel).order_by(Shipment.channel)).all()
    if shipping:
        evidence["transport_timing"] = [{"channel": channel, "days": max(1, days), "samples": samples}
                                        for channel, days, samples in shipping]
    if duration is not None and shipping:
        evidence["lead_time_days"] = evidence["procurement_timing"]["days"] + max(
            sample["days"] for sample in evidence["transport_timing"]
        )
        evidence["lead_time_source"] = "historical"
    return evidence
