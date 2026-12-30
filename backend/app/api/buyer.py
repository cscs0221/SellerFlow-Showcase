from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

import sqlalchemy as sa
from fastapi import APIRouter, BackgroundTasks, Depends, Query, Request, Response
from fastapi.security import HTTPAuthorizationCredentials

from app.api.auth import Database, Token, bearer_scheme, bearer_token
from app.api.governance import IdempotencyKey, Keyword, PageNumber, PageSize
from app.models.accounts import Store
from app.models.after_sales import ServiceTicket
from app.models.commerce import SalesOrder
from app.models.conversations import Conversation
from app.schemas import buyer as dto
from app.schemas.auth import Envelope
from app.services import buyer_catalog as catalog, buyer_checkout as checkout, buyer_support as support
from app.services import buyer_shipping as shipping, buyer_guide as guide, buyer_guide_orders
from app.services.auth import authenticated_buyer, buyer_context
from app.services.buyer_common import paginate, write_once
from app.services import guide_suggestions
from app.services.guide_memory import Preferences
from app.services.buyer_guide_titles import guide_titles

router = APIRouter(prefix="/buyer", tags=["买家商城、售后与消息"])
Credentials = Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)]
Sort = Literal["relevance", "price_asc", "price_desc", "rating", "newest"]
OrderStatus = Literal["pending_payment", "paid", "processing", "shipped", "completed", "cancelled", "after_sales"]
CaseStatus = Literal["waiting_assignment", "processing", "waiting_buyer", "waiting_confirmation", "resolved", "closed", "transferred"]
Price = Annotated[Decimal | None, Query(ge=0, max_digits=18, decimal_places=6)]
BrowseCountry = Annotated[str | None, Query(pattern=r"^[A-Z]{2}$")]


def literal_result(data):
    return Envelope(message="成功", data=data)


def optional_account(db, request, credentials, *, lock=False):
    if request.headers.get("authorization"):
        return buyer_context(db, bearer_token(credentials, request), lock=lock)[0]
    return None


@router.get("/guide/preferences")
def read_preferences(db: Database, token: Token):
    buyer = authenticated_buyer(db, token)
    return literal_result(Preferences.model_validate(buyer.guide_preferences).model_dump(exclude_none=True))


@router.put("/guide/preferences")
def replace_preferences(payload: Preferences, db: Database, token: Token):
    buyer, _ = buyer_context(db, token, lock=True)
    saved = payload.model_dump(exclude_none=True)
    guide_suggestions.replace(db, buyer, saved)
    db.commit()
    return literal_result(saved)


@router.put("/conversations/{conversation_id}/guide-preferences/{message_id}")
def decide_preferences(conversation_id: UUID, message_id: UUID, payload: guide_suggestions.Decision,
                       db: Database, token: Token):
    buyer, _ = buyer_context(db, token, lock=True)
    convo = support.own_conversation(db, buyer, conversation_id, lock=True)
    guide_suggestions.decide(db, buyer, convo, message_id, payload)
    db.commit()
    return literal_result({"action": payload.action})


@router.get("/home")
def home(db: Database, request: Request, credentials: Credentials,
         recent_limit: Annotated[int, Query(ge=0, le=20)] = 8, browse_country: BrowseCountry = None):
    account = optional_account(db, request, credentials)
    market = shipping.market_for_buyer(db, account, browse_country)
    return literal_result(catalog.home(db, account, recent_limit, market=market))


@router.get("/search")
def search(
    db: Database, request: Request, credentials: Credentials, page: PageNumber = 1, page_size: PageSize = 20,
    q: Keyword = None, category_id: UUID | None = None, store_id: UUID | None = None,
    price_min: Price = None, price_max: Price = None,
    rating_min: Annotated[Decimal | None, Query(ge=0, le=5)] = None,
    in_stock: bool | None = None, sort: Sort = "relevance", browse_country: BrowseCountry = None,
):
    account = optional_account(db, request, credentials, lock=bool(q and q.strip()))
    return literal_result(catalog.search(db, account, page=page, size=page_size, q=q,
                                         category_id=category_id, store_id=store_id,
                                         low=price_min, high=price_max, rating=rating_min, in_stock=in_stock, sort=sort,
                                         market=shipping.market_for_buyer(db, account, browse_country)))


@router.get("/stores")
def stores(db: Database, request: Request, credentials: Credentials,
           page: PageNumber = 1, page_size: PageSize = 20,
           q: Keyword = None, category_id: UUID | None = None, browse_country: BrowseCountry = None):
    account = optional_account(db, request, credentials)
    return literal_result(catalog.stores(db, page=page, size=page_size, q=q, category_id=category_id,
                                        market=shipping.market_for_buyer(db, account, browse_country)))


@router.get("/stores/{store_id}")
def store_detail(db: Database, request: Request, credentials: Credentials, store_id: UUID,
                 page: PageNumber = 1, page_size: PageSize = 20,
                 sort: Sort = "relevance", browse_country: BrowseCountry = None):
    account = optional_account(db, request, credentials)
    return literal_result(catalog.store_detail(db, store_id, page, page_size, sort,
                                               market=shipping.market_for_buyer(db, account, browse_country)))


@router.get("/products/{product_id}")
def product(db: Database, request: Request, credentials: Credentials, product_id: UUID,
            browse_country: BrowseCountry = None):
    account = optional_account(db, request, credentials)
    return literal_result(catalog.product_detail(db, product_id, market=shipping.market_for_buyer(db, account, browse_country)))


@router.get("/product-families/{family}")
def product_family(db: Database, request: Request, credentials: Credentials, family: str,
                   browse_country: BrowseCountry = None, preferred_variant: UUID | None = None):
    account = optional_account(db, request, credentials)
    return literal_result(catalog.family_detail(
        db, family, market=shipping.market_for_buyer(db, account, browse_country),
        preferred=preferred_variant,
    ))


@router.get("/shipping-addresses")
def shipping_addresses(db: Database, token: Token, response: Response):
    buyer = authenticated_buyer(db, token)
    response.headers["Cache-Control"] = "no-store"
    return literal_result(shipping.address_book(db, buyer.id))


@router.post("/shipping-addresses", status_code=201)
def add_shipping_address(db: Database, token: Token, response: Response, payload: dto.ShippingAddressCreate):
    buyer, _ = buyer_context(db, token, lock=True)
    result = shipping.add_address(db, buyer.id, payload.model_dump())
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return literal_result(result)


@router.put("/shipping-addresses/{address_id}/selection")
def select_shipping_address(db: Database, token: Token, response: Response, address_id: UUID):
    buyer, _ = buyer_context(db, token, lock=True)
    result = shipping.select_address(db, buyer.id, address_id)
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return literal_result(result)


@router.delete("/recent-searches")
def clear_history(db: Database, token: Token):
    buyer, _ = buyer_context(db, token, lock=True)
    buyer.recent_searches = []
    db.commit()
    return literal_result(None)


@router.get("/cart")
def cart(db: Database, token: Token, refresh: bool = False):
    buyer, _ = buyer_context(db, token)
    return literal_result(checkout.cart(db, buyer))


def mutate_cart(db, token, key, action, resource_id, quantity=None):
    buyer, session = buyer_context(db, token, lock=True)
    receipt = write_once(
        db, buyer.id, key, f"cart:{session.id}:{action}:{resource_id}", {"quantity": quantity},
        lambda: checkout.change_cart(db, buyer, action, resource_id, quantity),
    )
    return literal_result(checkout.public_cart_receipt(receipt))


@router.post("/cart/items")
def add_cart_item(db: Database, token: Token, key: IdempotencyKey, payload: dto.CartAdd):
    return mutate_cart(db, token, key, "add", payload.product_id, payload.quantity)


@router.patch("/cart/items/{item_id}")
def update_cart_item(db: Database, token: Token, key: IdempotencyKey, item_id: UUID, payload: dto.CartQuantity):
    return mutate_cart(db, token, key, "set", item_id, payload.quantity)


@router.delete("/cart/items/{item_id}")
def remove_cart_item(db: Database, token: Token, key: IdempotencyKey, item_id: UUID):
    return mutate_cart(db, token, key, "remove", item_id)


@router.post("/checkouts/preview")
def preview(db: Database, token: Token, payload: dto.Preview):
    buyer, session = buyer_context(db, token, lock=True)
    return literal_result(checkout.preview(db, buyer, session, payload))


@router.post("/checkouts", status_code=201)
def create_checkout(db: Database, token: Token, key: IdempotencyKey, payload: dto.CheckoutCreate):
    buyer, session = buyer_context(db, token, lock=True)
    return literal_result(write_once(db, buyer.id, key, "checkout:create", payload.model_dump(mode="json"),
                                     lambda: checkout.new_checkout(db, buyer, session, payload, key)))


@router.post("/checkouts/{checkout_id}/payments")
def pay(db: Database, token: Token, key: IdempotencyKey, checkout_id: UUID, payload: dto.PaymentRequest):
    buyer, _ = buyer_context(db, token, lock=True)
    return literal_result(write_once(db, buyer.id, key, f"checkout:pay:{checkout_id}", payload.model_dump(),
                                     lambda: checkout.pay(db, buyer, checkout_id, payload.currency)))


@router.get("/orders")
def orders(db: Database, token: Token, page: PageNumber = 1, page_size: PageSize = 20,
           status: OrderStatus | None = None, store_id: UUID | None = None, checkout_id: UUID | None = None):
    buyer = authenticated_buyer(db, token)
    query = sa.select(SalesOrder, Store).join(Store).where(SalesOrder.buyer_account_id == buyer.id)
    for field, value in (("status", status), ("store_id", store_id), ("checkout_id", checkout_id)):
        if value is not None:
            query = query.where(getattr(SalesOrder, field) == value)
    return literal_result(paginate(
        db, query.order_by(SalesOrder.created_at.desc(), SalesOrder.id.desc()), page, page_size,
        lambda order, store: checkout.summarize_order(db, order, store),
    ))


@router.get("/orders/{order_id}")
def order_detail(db: Database, token: Token, order_id: UUID):
    buyer = authenticated_buyer(db, token)
    return literal_result(support.order_detail(db, *checkout.own_order(db, buyer, order_id)))


@router.post("/orders/{order_id}/cancel")
def cancel(db: Database, token: Token, key: IdempotencyKey, order_id: UUID, payload: dto.Cancel):
    buyer, _ = buyer_context(db, token, lock=True)
    return literal_result(write_once(db, buyer.id, key, f"order:cancel:{order_id}", payload.model_dump(),
                                     lambda: checkout.cancel(db, buyer, order_id, payload.reason)))


@router.get("/after-sales")
def cases(db: Database, token: Token, page: PageNumber = 1, page_size: PageSize = 20,
          status: CaseStatus | None = None):
    buyer = authenticated_buyer(db, token)
    query = support.case_query(buyer.id)
    if status:
        query = query.where(ServiceTicket.status == status)
    return literal_result(paginate(db, query.order_by(ServiceTicket.updated_at.desc(), ServiceTicket.id.desc()),
                                   page, page_size, lambda *row: support.case_details(db, *row)))


@router.post("/after-sales", status_code=201)
def create_case(db: Database, token: Token, key: IdempotencyKey, payload: dto.CaseCreate):
    buyer, _ = buyer_context(db, token, lock=True)
    return literal_result(write_once(db, buyer.id, key, "case:create", payload.model_dump(mode="json"),
                                     lambda: support.create_case(db, buyer, payload)))


@router.get("/after-sales/{ticket_id}")
def case_detail(db: Database, token: Token, ticket_id: UUID):
    buyer = authenticated_buyer(db, token)
    return literal_result(support.case_details(db, *support.find_case(db, buyer, ticket_id), detail=True))


@router.post("/after-sales/{ticket_id}/supplements")
def supplement(db: Database, token: Token, key: IdempotencyKey, ticket_id: UUID, payload: dto.Supplement):
    buyer, _ = buyer_context(db, token, lock=True)
    return literal_result(write_once(db, buyer.id, key, f"case:supplement:{ticket_id}", payload.model_dump(mode="json"),
                                     lambda: support.supplement(db, buyer, ticket_id, payload)))


@router.get("/conversations")
def conversations(db: Database, token: Token, page: PageNumber = 1, page_size: PageSize = 20,
                  type: dto.ConversationKind = "store_consultation"):
    buyer = authenticated_buyer(db, token)
    query = sa.select(Conversation).where(Conversation.buyer_account_id == buyer.id,
                                          Conversation.conversation_type == type)
    if type == "ai_shopping":
        query = query.where(Conversation.status != "archived")
    result = paginate(
        db, query.order_by(sa.func.coalesce(Conversation.last_message_at, Conversation.created_at).desc(),
                           Conversation.id.desc()),
        page, page_size, lambda convo: support.conversation_view(db, convo),
    )
    result["generation_available"] = type == "ai_shopping" and guide.enabled()
    if type == "ai_shopping":
        titles = guide_titles(db, [UUID(item["id"]) for item in result["items"]])
        for item in result["items"]:
            item["title"] = titles.get(UUID(item["id"])) or "新导购会话"
    return literal_result(result)


@router.post("/conversations", status_code=201, responses={200: {"description": "已有活动咨询"}})
def create_conversation(db: Database, token: Token, key: IdempotencyKey, payload: dto.ConversationCreate,
                        response: Response):
    buyer, _ = buyer_context(db, token, lock=True)
    body = payload.model_dump(mode="json")
    if payload.after_sales_id is None:
        body.pop("after_sales_id")
    data = write_once(db, buyer.id, key, "chat:create", body,
                      lambda: support.create_conversation(db, buyer, payload))
    if data.get("reused"):
        response.status_code = 200
    return literal_result(data)


@router.delete("/conversations/{conversation_id}")
def delete_conversation(db: Database, token: Token, conversation_id: UUID):
    buyer, _ = buyer_context(db, token, lock=True)
    result = support.delete_guide_conversation(db, buyer, conversation_id)
    db.commit()
    return literal_result(result)


@router.get("/conversations/{conversation_id}/messages")
def messages(db: Database, token: Token, conversation_id: UUID, before: UUID | None = None,
             limit: Annotated[int, Query(ge=1, le=100)] = 30):
    buyer = authenticated_buyer(db, token)
    convo = support.own_conversation(db, buyer, conversation_id)
    market = shipping.market_for_buyer(db, buyer) if convo.conversation_type == "ai_shopping" else None
    ticket = None
    if convo.conversation_type == "store_consultation":
        convo = support.own_conversation(db, buyer, conversation_id, lock=True)
        ticket = support.sync_human_service(db, convo)
    result = support.chat_history(db, convo, before, limit, market=market, ticket=ticket)
    if not before and (suggestion := guide_suggestions.proposal(buyer, convo)):
        result["guide_suggestion"] = suggestion
    if convo.conversation_type == "store_consultation":
        db.commit()
    return literal_result(result)


@router.post("/conversations/{conversation_id}/messages", status_code=202)
def send(db: Database, token: Token, key: IdempotencyKey, conversation_id: UUID,
         payload: dto.MessageSend, background: BackgroundTasks):
    buyer, _ = buyer_context(db, token, lock=True)
    convo = support.own_conversation(db, buyer, conversation_id, lock=True)
    result = write_once(
        db, buyer.id, key, f"chat:send:{conversation_id}", payload.model_dump(mode="json", exclude={"browse_country"})
        | ({"browse_country": payload.browse_country} if payload.browse_country else {}),
        lambda: support.send_buyer(db, buyer, convo, payload),
    )
    if result.get("assistant_message_id"):
        background.add_task(guide.generate, UUID(result["assistant_message_id"]))
    return literal_result(result)


@router.get("/conversations/{conversation_id}/shareable-orders")
def shareable_orders(db: Database, token: Token, conversation_id: UUID, page: PageNumber = 1):
    buyer = authenticated_buyer(db, token)
    convo = support.own_conversation(db, buyer, conversation_id)
    return literal_result(support.buyer_chat_after_sales.shareable_orders(db, buyer, convo, page))


@router.post("/conversations/{conversation_id}/guide-orders/{message_id}/cancel")
def cancel_guide_order(db: Database, token: Token, key: IdempotencyKey, conversation_id: UUID, message_id: UUID):
    buyer, _ = buyer_context(db, token, lock=True)
    convo = support.own_conversation(db, buyer, conversation_id, lock=True)
    return literal_result(write_once(
        db, buyer.id, key, f"chat:guide-order-cancel:{conversation_id}:{message_id}", {},
        lambda: buyer_guide_orders.cancel(db, buyer, convo, message_id),
    ))


@router.post("/conversations/{conversation_id}/handoff", status_code=201,
             responses={200: {"description": "已有人工工单"}})
def handoff(db: Database, token: Token, key: IdempotencyKey, conversation_id: UUID,
            payload: dto.Handoff, response: Response):
    buyer, _ = buyer_context(db, token, lock=True)
    convo = support.own_conversation(db, buyer, conversation_id, lock=True)
    data = write_once(db, buyer.id, key, f"chat:handoff:{conversation_id}", payload.model_dump(mode="json"),
                      lambda: support.handoff(db, buyer, convo, payload))
    if data.get("reused"):
        response.status_code = 200
    return literal_result(data)


@router.post("/conversations/{conversation_id}/human-service")
def human_service(db: Database, token: Token, key: IdempotencyKey, conversation_id: UUID,
                  payload: dto.HumanServiceAction):
    buyer, _ = buyer_context(db, token, lock=True)
    convo = support.own_conversation(db, buyer, conversation_id, lock=True)
    return literal_result(write_once(
        db, buyer.id, key, f"chat:human-service:{conversation_id}", payload.model_dump(mode="json"),
        lambda: support.human_service_action(db, convo, payload),
    ))


@router.post("/conversations/{conversation_id}/read")
def read(db: Database, token: Token, conversation_id: UUID, payload: dto.MarkRead):
    buyer, _ = buyer_context(db, token, lock=True)
    convo = support.own_conversation(db, buyer, conversation_id, lock=True)
    result = support.mark_read(db, convo, payload.last_message_id)
    db.commit()
    return literal_result(result)
