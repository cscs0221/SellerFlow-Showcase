from collections import defaultdict
from uuid import UUID

import sqlalchemy as sa

from app.core.api_errors import ApiError
from app.models.accounts import Store
from app.models.catalog import Product, ProductCategory, ProductContentVersion
from app.models.conversations import KnowledgeChunk, KnowledgeDocument
from app.models.commerce import FbaInventorySnapshot
from app.services.buyer_common import missing, money, paginate
from app.services.buyer_shipping import shipping_filter
from app.services import buyer_stock
from app.services.store_discounts import active_discounts, applicable_products, public_offer

Stock = FbaInventorySnapshot
FAMILY_SLUG = Product.attributes["variant_family"].astext
CATALOG_KEY = sa.func.coalesce(sa.func.nullif(FAMILY_SLUG, ""), sa.cast(Product.id, sa.Text))


def visible_listing():
    return sa.and_(Product.status == "active", Store.status == "active", ProductCategory.status == "active")


def store_ref(store: Store) -> dict:
    return {"id": str(store.id), "name": store.name, "slug": store.slug, "status": store.status,
            "simulated_rating": str(store.simulated_rating) if store.simulated_rating is not None else None}


def latest_stock(*, demo_only: bool = False):
    query = sa.select(Stock.fulfillable_qty, Stock.data_as_of, Stock.source).where(
        Stock.product_id == Product.id, Stock.store_id == Product.store_id,
        Stock.data_as_of <= sa.func.now(),
    )
    if demo_only:
        query = query.where(Stock.source == "demo")
    return query.order_by(Stock.data_as_of.desc(), Stock.version.desc(), Stock.id).limit(1)


def stock_for_product(*, demo_only: bool):
    return latest_stock(demo_only=demo_only).lateral()


def product_query(*, demo_only=False, include_unavailable=False):
    stock = stock_for_product(demo_only=demo_only)
    qty = sa.func.coalesce(stock.c.fulfillable_qty, 0)
    stmt = sa.select(Product, Store, ProductCategory, qty, stock.c.data_as_of, stock.c.source).join(
        Store, Store.id == Product.store_id
    ).join(ProductCategory, ProductCategory.id == Product.category_id).outerjoin(stock, sa.true())
    if not include_unavailable:
        stmt = stmt.where(visible_listing())
    return stmt, qty


def product_summary(product, store, as_of, source) -> dict:
    image = product.attributes.get("image_url")
    tags = product.attributes.get("tags")
    return {
        "id": str(product.id), "store": store_ref(store), "title": product.title,
        "internal_sku": product.internal_sku, "price": money(product.price_amount, product.currency),
        "stock_source": source,
        "data_as_of": as_of.isoformat() if as_of else None,
        "simulated_rating": str(product.simulated_rating) if product.simulated_rating is not None else None,
        "tags": [tag for tag in tags if isinstance(tag, str)][:8] if isinstance(tags, list) else [],
        "image_url": image if isinstance(image, str) else None,
    }


def find_product(db, product_id: UUID, *, store_id=None, market=None):
    query, _ = product_query()
    query = query.where(Product.id == product_id, shipping_filter(market))
    if store_id is not None:
        query = query.where(Product.store_id == store_id)
    result = db.execute(query).first()
    if result is None:
        raise missing("商品不存在、已下架或暂不配送到当前地址")
    return result


def public_store(db, store_id: UUID, *, market=None) -> Store:
    store = db.scalar(sa.select(Store).where(
        Store.id == store_id, Store.status == "active", shipping_filter(market),
    ))
    if store is None:
        raise missing("店铺不在当前可配送范围内")
    return store


def effective(query, model):
    return query.where(
        model.status == "active",
        sa.or_(model.effective_from.is_(None), model.effective_from <= sa.func.now()),
        sa.or_(model.effective_to.is_(None), model.effective_to > sa.func.now()),
    )


def public_versions(db, product_ids):
    model = ProductContentVersion
    query = effective(sa.select(model).where(model.product_id.in_(product_ids)), model).where(
        model.content["visibility"].astext == "buyer",
    ).distinct(model.product_id).order_by(model.product_id, model.version_no.desc())
    return {version.product_id: version for version in db.scalars(query)}


LISTING_FIELDS = ("description", "specifications", "usage", "faq")


def reference_listing(db, product):
    doc, chunk = KnowledgeDocument, KnowledgeChunk
    rows = db.execute(effective(sa.select(doc.doc_type, chunk.content).join(
        chunk, sa.and_(chunk.document_id == doc.id, chunk.store_id == doc.store_id),
    ).where(doc.store_id == product.store_id, doc.product_id == product.id,
            doc.source_type == "demo", doc.source_uri.startswith("sellerflow://catalog/"),
            doc.visibility == "public", chunk.visibility == "public"), doc)
        .order_by(doc.doc_type, doc.effective_from.desc().nullslast(), chunk.chunk_index, chunk.id).limit(12))
    passages = {}
    for kind, full_text in rows:
        text = full_text.split("\n", 1)[-1] if " · " in full_text.split("\n", 1)[0] else full_text
        if text not in passages.setdefault(kind, []):
            passages[kind].append(text)
    manual = passages.get("product_manual", [])
    return {key: value for key, value in {
        "description": manual[0] if manual else "",
        "usage": "\n".join(manual[1:]),
        "faq": "\n".join(passages.get("faq", [])),
    }.items() if value}


def listing_material(db, product, version):
    return version.content if version else reference_listing(db, product)


def attach_listing_material(db, data, product, version):
    material = listing_material(db, product, version)
    for key in LISTING_FIELDS:
        if isinstance(material.get(key), str) and material[key]:
            data[key] = material[key]
    if material and version is None:
        data["source"] = "预置商品资料"


def published_offers(policies, currency, ids):
    offers = []
    for policy in policies:
        if policy.config.get("currency") == currency and applicable_products(policy.config, ids):
            try:
                offers.append(public_offer(policy, currency))
            except ApiError:
                continue
    return offers


def product_offers(db, rows):
    grouped = active_discounts(db, {row[1].id for row in rows})
    return {product.id: published_offers(grouped[str(store.id)], product.currency, (str(product.id),))
            for product, store, *_ in rows}


def variant_summary(row, versions, offers=None):
    product, store, _, quantity, as_of, source = row
    data = product_summary(product, store, as_of, source)
    data["stock_status"] = buyer_stock.status(quantity, as_of)
    if offers and offers.get(product.id):
        data["discount_offers"] = offers[product.id]
    capacity = product.attributes.get("capacity_ml")
    if type(capacity) is int and capacity > 0:
        data["capacity_ml"] = capacity
    version = versions.get(product.id)
    if version:
        if isinstance(description := version.content.get("description"), str):
            data["description"] = description
        data.update(content_version=f"v{version.version_no}", source=version.source,
                    updated_at=version.updated_at.isoformat())
    return data


def family_ref(product):
    family = product.attributes.get("variant_family")
    title = product.attributes.get("family_title")
    if isinstance(family, str) and family and isinstance(title, str) and title:
        return {"slug": family, "title": title}
    return None


def grouped_summary(rows, versions=None, offers=None):
    versions = versions or {}
    first = rows[0]
    data = variant_summary(first, versions, offers)
    family = family_ref(first[0])
    if family is None:
        return data
    # A delivery market may have more than one offer for a capacity. The catalog's
    # order (or the explicitly opened SKU) determines which offer is presented.
    choices = {}
    for row in rows:
        capacity = row[0].attributes.get("capacity_ml")
        if type(capacity) is int and capacity > 0 and capacity not in choices:
            choices[capacity] = variant_summary(row, versions, offers)
    if choices:
        data["family"] = family
        data["variants"] = [choices[capacity] for capacity in sorted(choices)]
    return data


def family_rows(db, slug, market, preferred=None):
    query, qty = product_query()
    ordering = [(qty > 0).desc(), Store.slug, Product.title, Product.id]
    if preferred is not None:
        ordering.insert(0, (Product.id == preferred).desc())
    return db.execute(query.where(FAMILY_SLUG == slug, shipping_filter(market))
                      .order_by(*ordering)).all()


def family_detail(db, family, *, market=None, preferred=None):
    rows = family_rows(db, family, market, preferred)
    if not rows:
        raise missing("商品不存在、已下架或暂不配送到当前地址")
    versions = public_versions(db, [row[0].id for row in rows])
    data = grouped_summary(rows, versions, product_offers(db, rows))
    by_id = {str(row[0].id): row[0] for row in rows}
    for item in (data, *data.get("variants", [])):
        product = by_id[item["id"]]
        attach_listing_material(db, item, product, versions.get(product.id))
    return data


def product_detail(db, product_id, *, market=None):
    row = find_product(db, product_id, market=market)
    family = row[0].attributes.get("variant_family")
    if isinstance(family, str) and family:
        return family_detail(db, family, market=market, preferred=product_id)
    versions = public_versions(db, [product_id])
    data = variant_summary(row, versions, product_offers(db, [row]))
    attach_listing_material(db, data, row[0], versions.get(product_id))
    return data


def catalog_page(db, query, sorting, page, size):
    ordering = (*sorting, Store.slug, Product.id)
    ranked = query.with_only_columns(
        CATALOG_KEY.label("family"),
        sa.func.row_number().over(partition_by=CATALOG_KEY, order_by=ordering).label("variant_rank"),
        sa.func.row_number().over(order_by=ordering).label("catalog_rank"),
    ).subquery()
    keys = paginate(db, sa.select(ranked.c.family).where(ranked.c.variant_rank == 1)
                    .order_by(ranked.c.catalog_rank), page, size, str)
    if keys["items"]:
        groups = defaultdict(list)
        for row in db.execute(query.add_columns(CATALOG_KEY)
                              .where(CATALOG_KEY.in_(keys["items"])).order_by(*ordering)):
            groups[row[-1]].append(row[:-1])
        offers = product_offers(db, [row for rows in groups.values() for row in rows])
        keys["items"] = [grouped_summary(groups[family], offers=offers) for family in keys["items"] if groups[family]]
    return keys


def home(db, buyer, recent_limit, *, market=None):
    query, _ = product_query()
    products = catalog_page(
        db, query.where(shipping_filter(market)),
        (Product.simulated_rating.desc().nulls_last(), Product.title), 1, 12,
    )["items"]
    categories = db.execute(
        sa.select(ProductCategory.id, ProductCategory.name, sa.func.count(sa.distinct(CATALOG_KEY)))
        .join(Product, Product.category_id == ProductCategory.id).join(Store, Store.id == Product.store_id)
        .where(visible_listing(), shipping_filter(market))
        .group_by(ProductCategory.id).order_by(ProductCategory.sort_order, ProductCategory.name)
    )
    stores = db.scalars(sa.select(Store).where(
        Store.status == "active", shipping_filter(market),
    ).order_by(Store.name, Store.id).limit(30))
    return {"categories": [{"id": str(id_), "name": name, "product_count": count} for id_, name, count in categories],
            "stores": [store_ref(store) for store in stores], "products": products, "catalog_market": market,
            "recent_searches": buyer.recent_searches[:recent_limit] if buyer else [],
            "recommendation_reason": "按已上架商品的评分排序" if products else ""}


def search(db, buyer, *, page, size, q, category_id, store_id, low, high, rating, in_stock, sort, market=None):
    if low is not None and high is not None and low > high:
        raise ApiError(422, "VALIDATION_ERROR", "最低价不能高于最高价")
    query, qty = product_query()
    query = query.where(shipping_filter(market))
    if q and q.strip():
        for word in q.split()[:12]:
            query = query.where(sa.or_(
                Product.title.icontains(word, autoescape=True),
                Product.internal_sku.icontains(word, autoescape=True),
                Store.name.icontains(word, autoescape=True),
                ProductCategory.name.icontains(word, autoescape=True),
            ))
        if buyer:
            value = " ".join(q.split())
            buyer.recent_searches = [value, *[s for s in buyer.recent_searches
                                               if s.casefold() != value.casefold()]][:20]
    for condition in (
        Product.category_id == category_id if category_id else None,
        Product.store_id == store_id if store_id else None,
        Product.price_amount >= low if low is not None else None,
        Product.price_amount <= high if high is not None else None,
        Product.simulated_rating >= rating if rating is not None else None,
        qty > 0 if in_stock is True else None,
    ):
        if condition is not None:
            query = query.where(condition)
    sorting = {
        "price_asc": (Product.currency, Product.price_amount),
        "price_desc": (Product.currency, Product.price_amount.desc()),
        "newest": (Product.created_at.desc(),),
    }.get(sort, (Product.simulated_rating.desc().nulls_last(), Product.title))
    result = catalog_page(db, query, sorting, page, size)
    result["facets"] = {}
    if buyer and q and q.strip():
        db.commit()
    return result


def stores(db, *, page, size, q, category_id, market=None):
    query = sa.select(Store).where(Store.status == "active", shipping_filter(market))
    if q:
        query = query.where(Store.name.icontains(q, autoescape=True))
    if category_id:
        query = query.where(sa.exists(sa.select(Product.id).join(ProductCategory).where(
            Product.store_id == Store.id, Product.status == "active",
            Product.category_id == category_id, ProductCategory.status == "active",
        )))
    return paginate(db, query.order_by(Store.name, Store.id), page, size, store_ref)


def store_detail(db, store_id, page, size, sort, *, market=None):
    store = public_store(db, store_id, market=market)
    return {"store": store_ref(store), "products": search(
        db, None, page=page, size=size, q=None, category_id=None, store_id=store_id, low=None,
        high=None, rating=None, in_stock=None, sort=sort, market=market,
    ), "policy_summary": None}
