from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
import sqlalchemy as sa

from app.cli.demo_promotion import mixed_campaign
from app.models.commerce import DailySale
from app.services import promotion_review as promo
from app.services.shop_assistant import AdviceQuestion, resolve_question
from app.services.shop_intelligence import campaign_sales, section


def findings():
    return [section(key, key, "待核对", (), attention=key != "sales") for key in promo.TOPICS]


def test_conflicts_survive_model_timeout_and_invalid_choice(monkeypatch):
    data = mixed_campaign()
    called = {}

    def choose(role, facts, choices):
        called[role] = facts["metrics"]
        if role == "销售分析":
            return 1
        if role == "库存核对":
            raise httpx.ReadTimeout("offline")
        return True  # bool is not an action index

    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "1")
    monkeypatch.setattr(promo, "choose_action", choose)
    result = promo.analyze(findings(), data)
    assert set(result) == {"promotion", "summary", "recommendations"}
    assert {r["title"]: r["mode"] for r in result["recommendations"]} == {
        "销售分析": "model", "库存核对": "rules", "物流核对": "rules",
    }
    assert called["销售分析"][0] == {"label": "销量增长", "value": "3 个 SKU"}
    assert "DEMO-01" not in str(called) and "库存风险" not in str(called["销售分析"])
    plan = result["promotion"]
    assert plan["counts"] == {"hold": 2, "check": 1, "candidate": 1}
    assert plan["conflicts"] == 2
    assert [r["sku"] for r in plan["rows"]] == ["VK480", "ST700", "SB750", "DG300"]
    assert "加急" in plan["rows"][0]["action"]
    assert "过期" in plan["rows"][1]["inventory"]
    assert "DEMO-01" in plan["rows"][2]["logistics"]
    assert "DEMO-01" not in str(plan["rows"][3])
    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "0")
    assert promo.analyze(list(reversed(findings())), data)["promotion"] == plan


@pytest.mark.parametrize("issue", ["partial", "missing", "source", "market", "zero", "today",
                                   "unlinked", "capped"])
def test_ambiguous_evidence_cannot_promote_a_sku(monkeypatch, issue):
    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "0")
    campaign = mixed_campaign()
    sales = campaign["sales"]
    current = sales["periods"]["b"][1]
    if issue == "partial":
        current["EU", "demo"] = (6, 20)
    elif issue == "source":
        sales["periods"]["b"][1] = {("EU", "platform"): (7, 20)}
    elif issue == "market":
        sales["periods"]["b"][1] = {("US", "demo"): (7, 20)}
    elif issue == "missing":
        del sales["periods"]["b"]
    elif issue == "zero":
        current["EU", "demo"] = (7, 0)
    elif issue == "today":
        sales["closed"] = False
    elif issue == "unlinked":
        campaign["logistics"].append({"number": "no-products", "product_ids": []})
    else:
        campaign["logistics"] *= 50
    plan = promo.analyze(findings(), campaign)["promotion"]
    assert plan["counts"] == {"hold": 2, "check": 2, "candidate": 0}


def test_group_counts_cover_all_products_and_limit_history(monkeypatch):
    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "0")
    data = mixed_campaign()
    for i in range(21):
        data["products"][str(i)] = {"sku": f"A{i}", "title": "杯子"}
        data["inventory"]["missing"].add(str(i))
    plan = promo.analyze(findings(), data)["promotion"]
    assert plan["counts"]["hold"] == 23
    assert len(plan["rows"]) == 12
    assert plan["rows"][0]["sku"] == "VK480"
    assert plan["rows"][-1]["sku"] == "DG300"
    data["products"] = {}
    assert promo.analyze(findings(), data)["promotion"]["rows"] == []


def test_campaign_uses_latest_store_scoped_sales_without_adding_revisions():
    store = SimpleNamespace(id=uuid4(), timezone="UTC")
    now = datetime(2026, 12, 11, 9, tzinfo=timezone.utc)
    end = now.date() - timedelta(days=1)
    pid = uuid4()

    def sale(day, units, version=1, shop=store.id, at=now):
        return dict(id=uuid4(), product_id=pid, store_id=shop, marketplace="EU", stat_date=day,
                    source="demo", units_sold=units, data_as_of=at, version=version)

    with sa.create_engine("sqlite://").begin() as db:
        DailySale.__table__.create(db)
        db.execute(sa.insert(DailySale), [
            sale(end - timedelta(days=1), 3), sale(end, 5), sale(end, 9, 2),
            sale(end, 200, 3, at=now + timedelta(days=1)), sale(end, 999, shop=uuid4()),
        ])
        result = campaign_sales(db, store, (end, end), now)
    signal, = promo.role_signals("sales", [str(pid)], result).values()
    assert signal == ("growth", "上期 3 件，本期 9 件（含演示）")


def test_selection_followup_and_topic_switch():
    first, _ = resolve_question(AdviceQuestion(question="近 7 天哪些商品适合促销？"))
    second, _ = resolve_question(AdviceQuestion(question="那近 30 天呢", context=first))
    last, _ = resolve_question(AdviceQuestion(question="查看优惠券使用情况", context=second))
    assert first.promotion_plan and second.promotion_plan and second.days == 30
    assert not last.promotion_plan
