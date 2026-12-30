"""Decode seller uploads and serve canonical image bytes."""

from io import BytesIO
from uuid import UUID

import sqlalchemy as sa
from PIL import Image, ImageOps, UnidentifiedImageError

from app.core.api_errors import ApiError
from app.models.catalog import ProductImage
from app.services.buyer_common import missing

MAX_BYTES = 5 * 1024 * 1024
MAX_PIXELS = 16_000_000
URL_PREFIX = "/api/v1/product-images/"


def normalize(data):
    if len(data) > MAX_BYTES:
        raise ApiError(413, "FILE_TOO_LARGE", "商品图片不能超过 5 MB")
    try:
        with Image.open(BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as source:
            if source.width * source.height > MAX_PIXELS or getattr(source, "is_animated", False):
                raise ApiError(422, "VALIDATION_ERROR", "请选择不超过 1600 万像素的静态图片")
            image = ImageOps.exif_transpose(source)
            image.thumbnail((1800, 1800))
            normalized = image.convert("RGBA" if "A" in image.getbands() or "transparency" in image.info else "RGB")
            normalized.info.clear()
            output = BytesIO()
            normalized.save(output, "WEBP", quality=88)
            return output.getvalue()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as exc:
        raise ApiError(422, "VALIDATION_ERROR", "请选择有效的 JPG、PNG 或 WebP 图片") from exc


def stage(db, store_id, data):
    image = ProductImage(store_id=store_id, data=normalize(data))
    db.add(image)
    db.flush()
    return {"id": str(image.id), "url": URL_PREFIX + str(image.id)}


def attached_url(db, store_id, image_id):
    image = db.scalar(sa.select(ProductImage).where(ProductImage.id == image_id, ProductImage.store_id == store_id))
    if image is None:
        raise missing("上传图片不存在")
    image.published = True
    return URL_PREFIX + str(image.id)


def display(db, image_id: UUID):
    data = db.scalar(sa.select(ProductImage.data).where(ProductImage.id == image_id, ProductImage.published.is_(True)))
    if data is None:
        raise missing("商品图片不存在")
    return data
