from dataclasses import replace
from types import SimpleNamespace

from app.cli.evaluate_retrieval import fixture
from app.services import buyer_guide as guide, buyer_store_assistant as store


def test_showcase_is_opt_in(monkeypatch):
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    monkeypatch.delenv("SELLERFLOW_DEMO", raising=False)
    monkeypatch.setenv("SELLERFLOW_AI_ENABLED", "0")
    assert not guide.enabled() and not store.enabled()
    monkeypatch.setenv("SELLERFLOW_DEMO", "1")
    assert guide.enabled() and store.enabled()
    product = SimpleNamespace(title="通勤杯", currency="USD", price_amount=25)
    text = guide.demo_catalog([(product, None, None, 327, object(), None)])
    assert "USD 25.00" in text and "有货" in text and "327" not in text
    assert "暂未找到" in guide.demo_catalog([])


def test_showcase_requires_lexical_evidence_and_one_product(monkeypatch):
    monkeypatch.setenv("SELLERFLOW_DEMO", "1")
    monkeypatch.setattr(store, "structured_answer", lambda *_: 1 / 0)
    first = replace(fixture()[1][0], content="陶瓷杯\n可以放入洗碗机上层。")
    other = replace(first, product_id=fixture()[1][-1].product_id)
    assert store.choose_passage("可以用洗碗机吗", [first]) == first
    assert store.choose_passage("可以用洗碗机吗", [first, other]) is None
    assert store.choose_passage("能冷冻吗", [first]) is None
    assert store.choose_passage("你好", [first]) is None
