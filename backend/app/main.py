from fastapi import FastAPI

from app.api.auth import router as auth_router
from app.api.buyer import router as buyer_router
from app.api.customer_service import router as customer_service_router
from app.api.guide_events import router as guide_events_router
from app.api.governance import router as governance_router
from app.api.ops_procurement_assistant import router as ops_procurement_assistant_router
from app.api.ops_read import router as ops_read_router
from app.api.product_images import router as product_images_router
from app.core.api_errors import install_error_handlers

from app.services.shop_monitoring import monitoring_lifespan

app = FastAPI(title="SellerFlow", version="0.1.0", lifespan=monitoring_lifespan)
install_error_handlers(app)
app.include_router(auth_router, prefix="/api/v1")
app.include_router(governance_router, prefix="/api/v1")
app.include_router(buyer_router, prefix="/api/v1")
app.include_router(customer_service_router, prefix="/api/v1")
app.include_router(ops_read_router, prefix="/api/v1")
app.include_router(ops_procurement_assistant_router, prefix="/api/v1")
app.include_router(guide_events_router, prefix="/api/v1")
app.include_router(product_images_router, prefix="/api/v1")
