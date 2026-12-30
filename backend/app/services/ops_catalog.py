from decimal import Decimal
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID

import sqlalchemy as sa
from pydantic import AwareDatetime, BaseModel, ConfigDict, StringConstraints, Field, field_validator

from app.core.api_errors import ApiError
from app.models.accounts import Store
from app.models.catalog import Product, ProductCategory, ProductContentVersion
from app.models.operations import AuditLog
from app.services import buyer_catalog, product_images
from app.services.auth_limits import clock
from app.services.buyer_common import conflict, missing
from app.services.buyer_knowledge import stage_listing

Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200, pattern=r"^[^\x00]+$")]
Sku = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64, pattern=r"^[^\s\x00]+$")]
Description = Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000, pattern=r"^[^\x00]*$")]


class ListingMaterial(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Title
    description: Description = ""
    specifications: Description = ""
    usage: Description = ""
    faq: Description = ""
    image_id: UUID | None = None
    image_url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2048)] = ""

    @field_validator("image_url")
    @classmethod
    def validate_image_url(cls, value):
        if value:
            url = urlsplit(value)
            if url.scheme != "https" or not url.hostname or url.username or url.password or any(c.isspace() for c in value):
                raise ValueError("请填写有效的 HTTPS 图片地址")
        return value


class NewListing(ListingMaterial):
    internal_sku: Sku
    category_id: UUID
    price_amount: Annotated[Decimal, Field(gt=0, max_digits=12, decimal_places=2)]


class EditListing(ListingMaterial):
    expected_updated_at: AwareDatetime


class ListingStatus(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["active", "inactive"]


def listing_categories(db):
    table = ProductCategory
    return [{"id": row.id, "name": row.name} for row in db.scalars(sa.select(table).where(
        table.status == "active",
    ).order_by(table.sort_order, table.name, table.id))]


def record_action(db, store_id, actor_id, action, target_type, target_id, *, before=None, after=None, reason=None, key=None):
    db.add(AuditLog(store_id=store_id, actor_type="employee", actor_id=actor_id, action=action,
                    target_type=target_type, target_id=target_id, before_data=before, after_data=after,
                    reason=reason, request_id=key))


def lock_store_writes(db, store_id):
    db.execute(sa.text("SELECT pg_advisory_xact_lock(hashtextextended(:store_key, 0))"),
               {"store_key": "ops-store:" + str(store_id)})


def create_listing(db, store_id, actor_id, payload, key):
    lock_store_writes(db, store_id)
    store = db.get_one(Store, store_id)
    snapshot = payload.model_dump(mode="json", exclude_defaults=True)
    replay = db.scalar(sa.select(AuditLog).filter_by(store_id=store.id, actor_id=actor_id,
                       action="product_created", request_id=key))
    if replay is not None:
        if NewListing.model_validate(replay.after_data["listing"]).model_dump(mode="json", exclude_defaults=True) != snapshot:
            raise conflict("该请求编号已用于另一件商品", "IDEMPOTENCY_CONFLICT")
        return replay.after_data["receipt"]
    if db.scalar(sa.select(Product.id).filter_by(store_id=store.id, internal_sku=payload.internal_sku)):
        raise conflict("本店已有相同 SKU")
    if db.scalar(sa.select(ProductCategory.id).filter_by(id=payload.category_id, status="active")) is None:
        raise ApiError(422, "VALIDATION_ERROR", "请选择已启用的商品类目")
    image = product_images.attached_url(db, store_id, payload.image_id) if payload.image_id else payload.image_url
    product = Product(store_id=store.id, title=payload.title, currency=store.currency, status="active",
                      internal_sku=payload.internal_sku, category_id=payload.category_id, price_amount=payload.price_amount,
                      attributes={"image_url": image} if image else {})
    db.add(product)
    db.flush()
    material = {key: getattr(payload, key) for key in buyer_catalog.LISTING_FIELDS if getattr(payload, key)}
    if material:
        publish_material(db, product, actor_id, material, 1)
    receipt = {"id": str(product.id), "status": product.status}
    record_action(db, store.id, actor_id, "product_created", "product", product.id,
                  after={"listing": snapshot, "receipt": receipt}, key=key)
    return receipt


def publish_material(db, product, actor_id, material, version):
    db.add(ProductContentVersion(product_id=product.id, version_no=version, status="active", source="manual",
                                 created_by_employee_id=actor_id, content={**material, "visibility": "buyer"}))
    text = "\n".join(material[key] for key in buyer_catalog.LISTING_FIELDS if isinstance(material.get(key), str))
    stage_listing(db, product, text.strip(), version)


def product_details(db, store_id, product_id):
    query, _ = buyer_catalog.product_query(include_unavailable=True)
    row = db.execute(query.where(Product.id == product_id, Product.store_id == store_id)).first()
    if row is None:
        raise missing("商品不存在")
    product, store, category, qty, as_of, source = row
    version = buyer_catalog.public_versions(db, [product.id]).get(product.id)
    material = buyer_catalog.listing_material(db, product, version)
    return {
        "product": {**buyer_catalog.product_summary(product, store, as_of, source),
                    "status": product.status, "available_qty": qty if as_of else None},
        "category": {"id": category.id, "name": category.name},
        "capacity_ml": product.attributes.get("capacity_ml"),
        "updated_at": product.updated_at.isoformat(),
        "version": version.version_no if version else None,
        "source": version.source if version else "demo" if material else None,
        "content": {key: material[key] for key in buyer_catalog.LISTING_FIELDS if key in material},
    }


def edit_listing(db, store_id, actor_id, product_id, payload, key):
    lock_store_writes(db, store_id)
    payload_record = payload.model_dump(mode="json", exclude_unset=True)
    request = {"product_id": str(product_id), **payload_record}
    replay = db.scalar(sa.select(AuditLog).filter_by(store_id=store_id, actor_id=actor_id,
                                                   action="product_edited", request_id=key))
    if replay:
        if replay.after_data["request"] != request:
            raise conflict("该请求编号已用于另一项商品编辑", "IDEMPOTENCY_CONFLICT")
        return replay.after_data["receipt"]
    product = db.scalar(sa.select(Product).where(
        Product.id == product_id, Product.store_id == store_id, Product.status != "archived",
    ).with_for_update())
    if product is None:
        raise missing("商品不存在")
    if product.updated_at != payload.expected_updated_at:
        raise conflict("商品资料已有更新，请刷新后再编辑", "VERSION_CONFLICT")

    previous = buyer_catalog.public_versions(db, [product.id]).get(product.id)
    material = dict(buyer_catalog.listing_material(db, product, previous))
    before = {"title": product.title, "image_url": product.attributes.get("image_url"),
              "version": previous.version_no if previous else None}
    product.title = payload.title
    if payload.image_id:
        product.attributes = {**product.attributes, "image_url": product_images.attached_url(db, store_id, payload.image_id)}
    elif "image_url" in payload.model_fields_set:
        attrs = dict(product.attributes)
        attrs.pop("image_url", None)
        if payload.image_url:
            attrs["image_url"] = payload.image_url
        product.attributes = attrs
    for field in buyer_catalog.LISTING_FIELDS:
        if field in payload.model_fields_set:
            material[field] = getattr(payload, field)

    version_model = ProductContentVersion
    version = (db.scalar(sa.select(sa.func.max(version_model.version_no)).where(version_model.product_id == product.id)) or 0) + 1
    db.execute(sa.update(version_model).where(
        version_model.product_id == product.id, version_model.status == "active",
        version_model.content["visibility"].astext == "buyer",
    ).values(status="expired"))
    publish_material(db, product, actor_id, material, version)
    product.updated_at = clock(db)
    receipt = {"id": str(product.id), "version": version, "updated_at": product.updated_at.isoformat()}
    record_action(db, store_id, actor_id, "product_edited", "product", product.id,
                  before=before, after={"request": request, "receipt": receipt}, key=key)
    return receipt


def change_listing(db, store_id, actor_id, product_id, status):
    product = db.scalar(sa.select(Product).where(
        Product.id == product_id, Product.store_id == store_id, Product.status != "archived",
    ).with_for_update())
    if product is None:
        raise missing("商品不存在")
    if product.status != status:
        if status == "active" and db.scalar(sa.select(ProductCategory.id).filter_by(
            id=product.category_id, status="active",
        )) is None:
            raise conflict("请先启用商品类目")
        before = product.status
        product.status = status
        record_action(db, store_id, actor_id, "product_listing_changed", "product", product.id,
                      before={"status": before}, after={"status": status})
    return {"id": str(product.id), "status": product.status}
