import hashlib
import json
from decimal import Decimal, ROUND_HALF_UP
from uuid import UUID

import sqlalchemy as sa

from app.core.api_errors import ApiError
from app.models.commerce import BuyerWriteReceipt

FOUR_PLACES = Decimal("0.0001")


def money(amount: Decimal | int, currency: str) -> dict:
    return {"amount": str(Decimal(amount).quantize(FOUR_PLACES, rounding=ROUND_HALF_UP)),
            "currency": currency}


def conflict(message: str, code: str = "STATE_CONFLICT") -> ApiError:
    return ApiError(409, code, message)


def missing(message: str) -> ApiError:
    return ApiError(404, "NOT_FOUND", message)


def paginate(db, query, page: int, size: int, project):
    total = db.scalar(sa.select(sa.func.count()).select_from(query.order_by(None).subquery()))
    rows = db.execute(query.limit(size).offset((page - 1) * size))
    return {"items": [project(*row) for row in rows], "page": page, "page_size": size, "total": total}


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def write_once(db, buyer_id: UUID, key: str, operation: str, payload: dict, run):
    # The caller acquires the buyer and session row locks before mutation.
    key_hash = digest(key)
    signature = digest(json.dumps([operation, payload], sort_keys=True, separators=(",", ":")))
    receipt = db.scalar(sa.select(BuyerWriteReceipt).filter_by(buyer_account_id=buyer_id, request_key=key_hash))
    if receipt is not None:
        if receipt.request_digest != signature:
            raise conflict("请求编号已用于其他操作", "IDEMPOTENCY_CONFLICT")
        return receipt.response_data
    response = run()
    db.add(BuyerWriteReceipt(
        buyer_account_id=buyer_id, request_key=key_hash, request_digest=signature,
        response_data=response,
    ))
    db.commit()
    return response
