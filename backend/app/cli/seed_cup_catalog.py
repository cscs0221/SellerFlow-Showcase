"""Replace the local demo shops' solar listings with cupware and public guides."""

import argparse
from dataclasses import dataclass
from decimal import Decimal

import sqlalchemy as sa

from app.core.database import database_url, get_session_factory
from app.models.accounts import Store
from app.models.catalog import Product, ProductCategory
from app.models.commerce import FbaInventorySnapshot
from app.models.conversations import KnowledgeChunk, KnowledgeDocument
from app.services.buyer_knowledge import EMBEDDING_MODEL, EMBEDDING_VERSION, embed

from .seed_buyer_catalog import ALT_PRODUCTS, PRODUCTS

MANUAL_VERSION = "v1.0"
SOLAR_SKUS = tuple(f"SF-DEMO-{row[2]}" for row in (*PRODUCTS, *ALT_PRODUCTS))


@dataclass(frozen=True)
class Cup:
    code: str
    category: str
    sku_prefix: str
    name: str
    rating: str
    us: tuple[int, str, int]
    eu: tuple[int, str, int]
    manual: tuple[str, str]
    faq: tuple[str, str]
    us_alternate: tuple[str, int]
    eu_alternate: tuple[str, int]


CUPS = (
    Cup(
        "travel", "保温杯", "VK", "通勤保温杯", "4.9", (350, "24.90", 144), (480, "26.90", 160),
        ("304 不锈钢内胆，旋拧式杯盖带硅胶密封圈。装饮品时留出顶部空间，盖紧后直立携带。",
         "清洗时取下杯盖和硅胶密封圈，用温水和中性洗涤剂手洗，晾干后装回。杯身不适合微波加热。"),
        ("杯盖和密封圈能拆洗吗？可以。旋下杯盖，轻取密封圈，分别洗净并晾干再装回。拧紧杯盖后直立携带，杯盖仅防泼溅，不能保证倒置防漏。",
         "可以横放或倒放在通勤包里吗？建议直立放入侧袋。饮口设计用于防泼溅，不能保证倒置时完全防漏。"),
        ("27.90", 132), ("23.90", 140),
    ),
    Cup(
        "ceramic", "陶瓷杯", "CM", "陶瓷马克杯", "4.8", (360, "12.90", 120), (420, "14.90", 116),
        ("釉面陶瓷配大手柄，可装咖啡、茶和其他日常冷热饮。避免从冰箱直接移到高温环境。",
         "杯面无金属装饰，可在微波炉内短时加热。可用洗碗机上层清洗，装载时留出间距以免碰撞。"),
        ("早上用这个马克杯热牛奶可以吗？可以用微波炉短时加热杯内的牛奶，取用时注意杯身温度。",
         "可以和盘子一起机洗吗？可以放在洗碗机上层。刚加热的杯子先放凉再清洗，避免骤冷骤热。"),
        ("14.90", 105), ("12.90", 110),
    ),
    Cup(
        "glass", "玻璃杯", "DG", "双层玻璃杯", "4.8", (450, "16.90", 100), (300, "13.90", 92),
        ("双层耐热玻璃，中空夹层有助于降低握持时的热感。轻拿轻放，避免玻璃相互碰撞。",
         "用软海绵和中性洗涤剂手洗，避免浸泡杯底。待杯子恢复室温后清洗，勿冷冻。"),
        ("玻璃杯适合什么饮品？可用于日常咖啡、茶和冷饮。不要把热水倒进刚冰镇过的杯子。",
         "能放洗碗机或长时间泡水吗？建议用软海绵手洗，不要长时间浸泡杯底，以免影响双层结构。"),
        ("14.90", 95), ("16.90", 88),
    ),
    Cup(
        "sport", "运动水壶", "SB", "翻盖运动水壶", "4.7", (650, "15.90", 180), (750, "17.90", 200),
        ("Tritan 透明壶身配翻盖饮口，适合运动和日常饮水。加水时留出空间，确认翻盖扣紧。",
         "使用后用温水、中性洗涤剂和软刷清洁壶身及饮口。这款水壶用于冷水和常温饮品。"),
        ("健身时可以装开水吗？请装冷水或常温饮品。壶身和翻盖不适合沸水或微波加热。",
         "打开喝水方便吗？使用翻盖饮口即可饮用。收进背包前请扣紧翻盖，并尽量保持直立。"),
        ("17.90", 165), ("15.90", 180),
    ),
    Cup(
        "straw", "吸管杯", "ST", "冷饮吸管杯", "4.8", (700, "18.90", 128), (900, "21.90", 138),
        ("带可拆吸管和通气孔杯盖，适合冰咖啡、冷泡茶等冷饮，杯中请勿倒入滚烫饮品。",
         "取下杯盖与吸管分开清洗，用细软刷清理吸管内壁和饮口。杯盖有通气孔，携带时保持直立。"),
        ("奶茶和果粒饮品可以装吗？适合冷饮。果粒较大或饮品较稠时，可取下吸管后饮用。",
         "可以把它横放到包里吗？不建议，吸管口和通气孔可能渗漏。杯盖和吸管可以拆开清洗。"),
        ("21.90", 110), ("18.90", 124),
    ),
    Cup(
        "flask", "保温壶", "TF", "大容量提环保温壶", "4.9", (950, "32.90", 84), (1200, "36.90", 96),
        ("304 不锈钢内胆，旋盖带提环，适合长时间外出携带热水。装好后拧紧壶盖并直立放置。",
         "清洁时用温水、中性洗涤剂和软刷手洗，打开壶盖晾干。壶身不能用于微波炉。"),
        ("可以装气泡水一起带去郊游吗？不要装碳酸饮料，密闭后压力可能升高。这款保温壶适合普通饮用水。",
         "怎么清理壶身内部？用长柄软刷配合温水和中性洗涤剂清洁，最后打开壶盖，充分晾干。"),
        ("36.90", 76), ("32.90", 84),
    ),
)


def offers(store, cup):
    if store.shipping_market == "US":
        return cup.us, (cup.eu[0], *cup.us_alternate)
    return cup.eu, (cup.us[0], *cup.eu_alternate)


def seed_product(db, store, cup, now, offer):
    volume, price, quantity = offer
    category_code = f"demo-cup-{cup.code}"
    category = db.scalar(sa.select(ProductCategory).filter_by(code=category_code))
    if category is None:
        category = ProductCategory(code=category_code, name=cup.category, path=f"/{category_code}/")
        db.add(category)
        db.flush()

    sku = f"SF-DEMO-{cup.sku_prefix}{volume}"
    product = db.scalar(sa.select(Product).filter_by(store_id=store.id, internal_sku=sku))
    if product is None:
        product = Product(
            store_id=store.id, category_id=category.id, status="active",
            internal_sku=sku, title=f"{volume} mL {cup.name}", currency=store.currency,
            price_amount=Decimal(price), simulated_rating=Decimal(cup.rating),
            rating_source="demo", rating_updated_at=now,
            attributes={"image_url": f"/demo-products/cup-{cup.code}.jpg", "tags": ["演示商品"]},
        )
        db.add(product)
        db.flush()
    specs = {"variant_family": category_code, "family_title": cup.name, "capacity_ml": volume}
    if any(product.attributes.get(key) != value for key, value in specs.items()):
        product.attributes = {**product.attributes, **specs}
    snapshot = db.scalar(sa.select(FbaInventorySnapshot.id).filter_by(
        product_id=product.id, store_id=store.id, source="demo",
    ).limit(1))
    if snapshot is None:
        db.add(FbaInventorySnapshot(
            store_id=store.id, product_id=product.id, marketplace=store.shipping_market,
            fulfillable_qty=quantity, source="demo", data_as_of=now,
        ))
    return product


def public_chunks(db, product, doc_type, label, passages):
    source = f"sellerflow://catalog/{product.internal_sku}/{doc_type}"
    doc = db.scalar(sa.select(KnowledgeDocument).filter_by(
        store_id=product.store_id, source_type="demo", source_uri=source, version=MANUAL_VERSION,
    ))
    if doc is None:
        doc = KnowledgeDocument(
            store_id=product.store_id, product_id=product.id, title=f"{product.title} {label}",
            doc_type=doc_type, source_type="demo", source_uri=source,
            version=MANUAL_VERSION, status="active", visibility="public",
        )
        db.add(doc)
        db.flush()

    # Regenerate only missing vectors for the current model version.
    if doc.status != "active" or doc.visibility != "public":
        return []
    existing = {
        chunk.chunk_index: chunk for chunk in db.scalars(sa.select(KnowledgeChunk).filter_by(
            document_id=doc.id, embedding_version=EMBEDDING_VERSION,
        ))
    }
    pending = []
    for index, text in enumerate(passages):
        chunk = existing.get(index)
        if chunk is None:
            chunk = KnowledgeChunk(
                document_id=doc.id, store_id=product.store_id, chunk_index=index,
                content=f"{product.title} · {label}\n{text}", visibility="public",
                embedding_model=EMBEDDING_MODEL, embedding_version=EMBEDDING_VERSION,
            )
            db.add(chunk)
        if chunk.visibility == "public" and chunk.embedding is None:
            pending.append(chunk)
    return pending


def seed_cups(db, stores, *, with_vectors=True):
    # Catalog queries compare stock to the current transaction timestamp.
    now = db.scalar(sa.select(sa.func.now()))
    pending = []
    for store in stores:
        for cup in CUPS:
            for offer in offers(store, cup):
                product = seed_product(db, store, cup, now, offer)
                pending.extend(public_chunks(db, product, "product_manual", "使用说明", cup.manual))
                pending.extend(public_chunks(db, product, "faq", "常见问题", cup.faq))

    if not with_vectors:
        pending = []  # Text remains searchable without Ollama.
    for start in range(0, len(pending), 8):
        batch = pending[start:start + 8]
        for chunk, vector in zip(batch, embed([chunk.content for chunk in batch]), strict=True):
            chunk.embedding = vector

    archived = db.execute(sa.update(Product).where(
        Product.store_id.in_([store.id for store in stores]), Product.internal_sku.in_(SOLAR_SKUS),
        Product.status == "active", Product.rating_source == "demo",
    ).values(status="archived")).rowcount
    return len(pending), archived


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--store-slug", action="append", required=True)
    args = parser.parse_args()
    target = database_url()
    if target.host not in {"127.0.0.1", "localhost", "::1"} or target.database != "sellerflow":
        parser.error("Use the local sellerflow development database")
    slugs = set(args.store_slug)
    if not all(slug.startswith("auth-demo-") for slug in slugs):
        parser.error("Choose existing auth-demo stores only")
    with get_session_factory().begin() as db:
        db.execute(sa.text("SELECT pg_advisory_xact_lock(53108742)"))
        stores = db.scalars(sa.select(Store).where(
            Store.slug.in_(slugs), Store.status == "active", Store.shipping_market.in_(("US", "EU")),
        )).all()
        if len(stores) != len(slugs):
            parser.error("One or more active US/EU demo stores were not found")
        chunks, archived = seed_cups(db, stores)
    print(f"Cupware catalog ready: {chunks} public passages embedded, {archived} solar listings archived")


if __name__ == "__main__":
    main()
