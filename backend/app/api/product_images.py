from uuid import UUID

from fastapi import APIRouter, Request, Response
from starlette.concurrency import run_in_threadpool

from app.api.auth import Database, Token
from app.core.api_errors import ApiError
from app.schemas.auth import Envelope
from app.services import auth, product_images

router = APIRouter(tags=["商品图片"])


@router.post("/ops/products/images", status_code=201)
async def upload_product_image(request: Request, db: Database, token: Token):
    _, store_id = await run_in_threadpool(auth.require_employee_store, db, token, role="operations")
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > product_images.MAX_BYTES:
            raise ApiError(413, "FILE_TOO_LARGE", "商品图片不能超过 5 MB")
        data.extend(chunk)

    def persist():
        result = product_images.stage(db, store_id, data)
        db.commit()
        return result

    return Envelope(message="图片已上传", data=await run_in_threadpool(persist))


@router.get("/product-images/{image_id}")
def product_image(db: Database, image_id: UUID):
    return Response(product_images.display(db, image_id), media_type="image/webp",
                    headers={"Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff"})
