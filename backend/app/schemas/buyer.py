from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from app.schemas.auth import required_text


def clean_text(value: str) -> str:
    return required_text(value.strip(), "请填写内容")


Text = Annotated[str, Field(min_length=1, max_length=500), AfterValidator(clean_text)]
Quantity = Annotated[int, Field(strict=True, gt=0, le=100000)]
Currency = Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
Files = Annotated[list[UUID], Field(max_length=10)]
ConversationKind = Literal["store_consultation", "ai_shopping"]
Issue = Literal["not_fit", "missing", "damaged", "usage", "refund", "return"]
Resolution = Literal["refund", "return_refund", "replacement", "repair", "other"]


class RequestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CartQuantity(RequestBody):
    quantity: Quantity


class CartAdd(CartQuantity):
    product_id: UUID


class Address(RequestBody):
    name: Text
    phone: Text
    line1: Text
    line2: Text | None = None
    city: Text
    state: Text
    postal_code: Text
    country: Text
    note: Text | None = None


class ShippingAddressCreate(Address):
    country: Annotated[str, Field(pattern=r"^[A-Z]{2}$")]


class Preview(RequestBody):
    shipping_address: Address
    cart_item_ids: list[UUID] = Field(default_factory=list, max_length=100)


class CheckoutCreate(RequestBody):
    checkout_token: UUID
    shipping_address: Address
    payment_method: Literal["demo"]


class PaymentRequest(RequestBody):
    currency: Currency


class Cancel(RequestBody):
    reason: Text


class CaseCreate(RequestBody):
    order_id: UUID
    order_item_id: UUID
    quantity: Quantity
    issue_type: Issue
    requested_resolution: Resolution
    description: Text
    attachments: Files = Field(default_factory=list)


class Supplement(RequestBody):
    message: Text
    attachments: Files = Field(default_factory=list)


class ConversationCreate(RequestBody):
    conversation_type: ConversationKind
    store_id: UUID | None = None
    product_id: UUID | None = None
    order_id: UUID | None = None
    after_sales_id: UUID | None = None


class MessageContext(RequestBody):
    product_id: UUID | None = None
    confirmed_bundle: list[CartAdd] = Field(default_factory=list, max_length=20)
    shared_order_id: UUID | None = None
    after_sales_confirmation: UUID | None = None
    guide_confirmation: UUID | None = None


class MessageSend(RequestBody):
    client_message_id: Annotated[str, Field(min_length=1, max_length=128, pattern=r"^[!-~]+$")]
    content: Annotated[str, Field(min_length=1, max_length=4000), AfterValidator(clean_text)]
    attachments: Files = Field(default_factory=list)
    context: MessageContext | None = None
    browse_country: Annotated[str, Field(pattern=r"^[A-Z]{2}$")] | None = None


class GuideCancel(RequestBody):
    message_id: UUID | None = None


class Handoff(RequestBody):
    store_id: UUID
    reason: Text
    product_id: UUID | None = None


class HumanServiceAction(RequestBody):
    ticket_id: UUID
    action: Literal["continue", "end"]


class MarkRead(RequestBody):
    last_message_id: UUID
