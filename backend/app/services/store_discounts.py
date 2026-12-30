from collections import defaultdict
from decimal import Decimal, InvalidOperation

import sqlalchemy as sa

from app.models.accounts import StorePolicy
from app.services.buyer_common import conflict, money

ZERO = Decimal("0")


def active_discounts(db, store_ids):
    grouped = defaultdict(list)
    if store_ids:
        model = StorePolicy
        query = sa.select(model).where(
            model.store_id.in_(store_ids), model.policy_type == "discount", model.status == "active",
            sa.or_(model.effective_from.is_(None), model.effective_from <= sa.func.now()),
            sa.or_(model.effective_to.is_(None), model.effective_to > sa.func.now()),
        ).order_by(model.version_no.desc())
        for policy in db.scalars(query):
            grouped[str(policy.store_id)].append(policy)
    return grouped


def applicable_products(config, ids):
    return config.get("scope", "store") == "store" or any(value in config.get("product_ids", []) for value in ids)


def parse_config(cfg, currency):
    try:
        mode = cfg["type"]
        value = Decimal(str(cfg["value"]))
        threshold = Decimal(str(cfg.get("min_subtotal", 0)))
        quantity = int(cfg.get("min_quantity", 0))
        cap = Decimal(str(cfg["max_discount"])) if cfg.get("max_discount") is not None else None
        if cfg["currency"] != currency or cfg.get("scope", "store") not in ("store", "products"):
            raise ValueError()
        if any(not amount.is_finite() or amount < 0 for amount in (threshold, value, cap or ZERO)) or quantity < 0:
            raise ValueError()
        if mode not in ("fixed", "percentage") or (mode == "percentage" and value > 100):
            raise ValueError()
        return mode, value, threshold, quantity, cap
    except (KeyError, TypeError, ValueError, InvalidOperation):
        raise conflict("本店优惠设置需要核对，暂时无法结算") from None


def public_offer(policy, currency):
    mode, value, threshold, quantity, cap = parse_config(policy.config, currency)
    return {
        "id": str(policy.id), "name": policy.config.get("name") or "店铺优惠",
        "scope": policy.config.get("scope", "store"),
        "amount": money(value, currency) if mode == "fixed" else None,
        "percentage": str(value) if mode == "percentage" else None,
        "min_subtotal": money(threshold, currency), "min_quantity": quantity,
        "max_discount": money(cap, currency) if cap is not None else None,
        "valid_to": policy.effective_to.isoformat() if policy.effective_to else None,
    }


def discount_amount(items, offer, currency):
    total = sum((Decimal(item["line_total"]["amount"]) for item in items), ZERO)
    if total < Decimal(offer["min_subtotal"]["amount"]) or sum(item["quantity"] for item in items) < offer["min_quantity"]:
        return ZERO
    amount = (Decimal(offer["amount"]["amount"]) if offer["amount"]
              else total * Decimal(offer["percentage"]) / 100)
    cap = Decimal(offer["max_discount"]["amount"]) if offer["max_discount"] else total
    return Decimal(money(min(total, cap, amount), currency)["amount"])

