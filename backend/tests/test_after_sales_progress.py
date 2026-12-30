from types import SimpleNamespace

import pytest

from app.core.api_errors import ApiError
from app.services.buyer_chat_after_sales import scoped_orders
from app.services.ops_after_sales import actions


def test_return_must_be_received_before_refund():
    item = SimpleNamespace(status="pending", requested_resolution="return_refund")
    case = {"status": "waiting_assignment", "refund_status": "none", "return_status": "none", "simulated": True}
    assert "refund" not in actions(item, case)
    assert "approve" in actions(item, case)
    item.status = "confirmed"
    case["status"] = "processing"
    assert actions(item, case) == ["receive"]
    item.status = "returned"
    case["return_status"] = "received"
    assert actions(item, case) == ["refund"]
    case["refund_status"] = "unknown"
    assert actions(item, case) == []


def test_refund_only_can_proceed_after_approval_in_demo():
    item = SimpleNamespace(status="confirmed", requested_resolution="refund")
    case = {"status": "processing", "refund_status": "none", "return_status": "none", "simulated": True}
    assert actions(item, case) == ["refund"]
    assert actions(item, {**case, "simulated": False}) == []
    assert actions(item, {**case, "status": "resolved", "reconciliation_required": False}) == ["close"]


def test_guide_conversation_cannot_share_an_order():
    with pytest.raises(ApiError) as failure:
        scoped_orders(SimpleNamespace(), SimpleNamespace(conversation_type="ai_shopping", store_id=None))
    assert failure.value.status == 403
