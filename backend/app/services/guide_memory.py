"""Separate saved preferences, temporary shopping conditions and ordered product references."""

import re
from decimal import Decimal
from typing import Literal
from unicodedata import normalize
from uuid import UUID

import sqlalchemy as sa
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.models.accounts import BuyerAccount
from app.services.retrieval_ranking import carry_topic
from app.models.conversations import ConversationMessage as Message


class Preferences(BaseModel):
    model_config = ConfigDict(extra="forbid")
    capacity_ml: int | None = Field(default=None, strict=True, ge=1, le=10000)
    material: Literal["玻璃", "陶瓷", "不锈钢", "塑料"] | None = None
    usage: Literal["通勤", "运动", "居家", "户外"] | None = None


def effective_preferences(saved, question):
    if _IGNORE.search(question):
        return {}
    return _unmentioned(saved, question)


def _unmentioned(saved, question):
    selected = Preferences.model_validate(saved or {}).model_dump(exclude_none=True)
    # A one-off requirement overrides only the relevant dimension.
    if re.search(r"容量|大小|大杯|小杯|大一点|小一点|\d\s*(?:毫升|升|ml|l\b)", question, re.I):
        selected.pop("capacity_ml", None)
    if re.search(r"材质|玻璃|陶瓷|不锈钢|金属|塑料|钛|硅胶|tritan", question, re.I):
        selected.pop("material", None)
    if re.search(r"用途|场景|通勤|运动|健身|居家|户外|办公|上班|爬山|旅行|露营", question):
        selected.pop("usage", None)
    return selected


ORDINAL = re.compile(r"第\s*([一二三四五六七八九]|[1-9][0-9]?)\s*[款个件只]")
_PRONOUN = re.compile(r"^(?:那|请问|刚才(?:推荐的)?|上面(?:推荐的)?|[，,\s])*(?:这款|那款|这个|那个|它)(?!店铺|店家|平台|问题|订单)")
CLARIFY = "请告诉我具体的商品名称或 SKU，方便我核对你说的是哪一款。"


CURRENCIES = {"€": "EUR", "欧元": "EUR", "$": "USD", "US$": "USD", "美元": "USD",
              "£": "GBP", "英镑": "GBP", "¥": "CNY", "元": "CNY", "人民币": "CNY"}
CURRENCY = r"(?:US\$|[€$£¥]|EUR|USD|GBP|CNY|欧元|美元|英镑|人民币|元)"
AMOUNT = rf"(?P<prefix>{CURRENCY})?\s*(?P<amount>\d{{1,12}}(?:[.,]\d{{1,2}})?)(?!\d|[.,]\d)\s*(?P<suffix>{CURRENCY})?"
BUDGET = re.compile(
    rf"(?:预算\s*(?:是|在|为|改成|调到)?\s*[:：]?\s*|(?:不超过|最多|不高于|\b(?:under|up to|max(?:imum)?|budget(?: is)?)\b)\s*){AMOUNT}"
    rf"|{AMOUNT.replace('prefix', 'leading').replace('amount', 'ceiling').replace('suffix', 'trailing')}\s*(?:以内|以下|之内|之下)",
    re.I,
)


_BUDGET_EDIT = re.compile(
    rf"(?:那|把价格)?(?:改成|换成|调到|提高到|降到)\s*(?P<value>{AMOUNT})(?:呢|吧|左右)?[？?。！!]*", re.I
)


def budget_query(question, *, has_limit=False):
    text = normalize("NFKC", question).strip()
    if has_limit and (edit := _BUDGET_EDIT.fullmatch(text)):
        text = "预算" + edit["value"]
    match = next((m for m in BUDGET.finditer(text)
                  if not re.match(r"\s*(?:ml|毫升|升|l\b|件|个|只)", text[m.end():], re.I)), None)
    if match is None:
        return None, text
    amount = match["amount"] or match["ceiling"]
    currency = match["prefix"] or match["suffix"] or match["leading"] or match["trailing"]
    code = CURRENCIES.get(currency.upper(), currency.upper()) if currency else None
    tail = re.sub(r"^\s*(?:以内|以下|之内|之下)", "", text[match.end():])
    return (Decimal(amount.replace(",", ".")), code), text[:match.start()] + " " + tail


class Brief(Preferences):
    """Only normalized shopping conditions may cross turns, never chat text."""
    category: Literal["杯", "壶", "碗", "锅", "瓶"] | None = None
    limit: str | None = Field(default=None, pattern=r"^\d{1,12}(?:\.\d{1,2})?$")
    currency: Literal["CNY", "USD", "EUR", "GBP"] | None = None
    ignore_saved: Literal[True] | None = None


RESET = "清空本轮需求"
_NEW = re.compile(r"重新选|重新开始|换个话题|从头开始|忘掉之前|按(?:照)?我的偏好|送人|送给|帮别人")
_IGNORE = re.compile(r"忽略.{0,4}偏好|不(?:用|要|考虑|参考|按).{0,5}偏好|不按之前|送人|送给|帮别人")
_FOLLOW = re.compile(r"^(?:那|还是|也|再|改|换|要|只看|有没有|预算|不超过|最多|不高于|便宜|其他|别的|继续|还有|容量|材质|价格|大一点|小一点|不限|不限制|取消|不要|不考虑|去掉)|呢[？?。！!]*$")
_VOLUME = re.compile(r"(?<![\d.])(\d{1,5}(?:\.\d{1,3})?)\s*(毫升|ml|升|l\b)", re.I)
_UNLIMITED = re.compile(r"(?:预算|价格)(?:不限制?|不限|无上限)|(?:不限(?:制)?|取消|去掉|不考虑)(?:预算|价格)")
_NEGATIVE = re.compile(r"(?:不要|不想要|不考虑|不喜欢|排除|不选|除了?|非)\s*$")


def summarize(question, previous):
    text = normalize("NFKC", question).strip()
    budget, rest = budget_query(text, has_limit="limit" in previous)
    fields = {}
    for key, pattern in (("material", "玻璃|陶瓷|不锈钢|塑料"), ("usage", "通勤|运动|居家|户外"),
                         ("category", "杯|壶|碗(?!机)|锅|瓶")):
        values = {m[0] for m in re.finditer(pattern, rest) if not _NEGATIVE.search(rest[:m.start()])}
        if len(values) == 1:
            fields[key] = values.pop()
    volumes = list(_VOLUME.finditer(rest))
    if (len(volumes) == 1 and not _NEGATIVE.search(rest[:volumes[0].start()])
            and not re.search(r"至少|最多|超过|以上|以内|以下|大于|小于|\d\s*(?:至|到|[-—~、/]|或)\s*\d", rest)):
        value, unit = volumes[0].groups()
        ml = Decimal(value) * (1000 if unit.lower() in ("l", "升") else 1)
        if 1 <= ml <= 10000 and int(ml) == ml:
            fields["capacity_ml"] = int(ml)
    if _IGNORE.search(text):
        fields["ignore_saved"] = True
    continuation = budget or _FOLLOW.search(text) or _UNLIMITED.search(text) or (
        fields and "category" not in fields and len(text) <= 14
    )
    same_topic = not (fields.get("category") and previous.get("category") not in (None, fields["category"]))
    carry = dict(previous) if continuation and same_topic and not _NEW.search(text) else {}
    # A changed or explicitly removed dimension cannot fall back to its old value.
    filtered = _unmentioned({k: carry[k] for k in Preferences.model_fields if k in carry}, text)
    for key in Preferences.model_fields:
        if key not in filtered:
            carry.pop(key, None)
    if budget:
        amount, currency = budget
        carry["limit"] = str(amount)
        if currency:
            carry["currency"] = currency
    elif _UNLIMITED.search(text):
        carry.pop("limit", None)
        carry.pop("currency", None)
    return Brief.model_validate({**carry, **fields}).model_dump(exclude_none=True)


def description(brief):
    # Display and prompt share the same allowlist. No free-form historical text.
    parts = [brief[key] for key in ("category", "usage", "material") if key in brief]
    if volume := brief.get("capacity_ml"):
        parts.append(f"{volume} mL")
    if "limit" in brief:
        parts.append(f"预算 ≤ {brief['limit']} {brief.get('currency', '')}".strip())
    if brief.get("ignore_saved"):
        parts.append("忽略已存偏好")
    return " · ".join(parts)


def previous_turn(db, message, market, *, skip_clarification=False):
    query = sa.select(Message.metadata_json).where(
        Message.conversation_id == message.conversation_id, Message.sender_type == "ai",
        Message.visibility == "buyer", Message.created_at < message.created_at,
        Message.metadata_json["preference_command"].as_string().is_(None),
    )
    if skip_clarification:
        query = query.where(Message.content != CLARIFY)
    previous = db.scalar(query.order_by(Message.created_at.desc(), Message.id.desc()).limit(1))
    if (not previous or "market" not in previous or previous.get("guide_state") != "succeeded"
            or previous["market"] != market):
        return {}
    return previous


def _reference(text, previous):
    ordinals = ORDINAL.findall(text)
    if not ordinals and not _PRONOUN.match(text):
        return None
    ids = previous.get("guide_product_ids", [])[:8]
    if not ordinals:
        return [UUID(ids[0])] if len(ids) == 1 else []
    ids = previous.get("guide_anchor_ids", ids)[:8]
    indices = [int(x) - 1 if x.isdecimal() else "一二三四五六七八九".index(x) for x in ordinals]
    if any(i >= len(ids) for i in indices):
        return []
    return list(dict.fromkeys(UUID(ids[i]) for i in indices))


def resolve_reference(db, message, market, *, label=None):
    """None starts a new topic. An empty list requires clarification."""
    text = (label or message.content).strip()
    return _reference(text, previous_turn(db, message, market, skip_clarification=bool(ORDINAL.search(text))))


def load(db, conversation, message, market):
    if conversation.conversation_type != "ai_shopping" or conversation.id != message.conversation_id:
        raise ValueError("invalid guide scope")
    text = message.content.strip()
    if text == RESET:
        return {"references": None, "preferences": {}, "reset": True}
    previous = previous_turn(db, message, market, skip_clarification=bool(ORDINAL.search(text)))
    try:
        prior = Brief.model_validate(previous.get("guide_brief", {})).model_dump(exclude_none=True)
    except ValidationError:
        prior = {}
    refs = _reference(text, previous)
    if refs is not None:
        if refs and (budget_query(text)[0] or _UNLIMITED.search(text)):
            prior = summarize(text, prior)
        topic = carry_topic(text, previous.get("guide_topic")) if len(refs) == 1 else None
        return {"references": refs, "preferences": {}, "brief": prior, "inherited_topic": topic,
                "anchors": previous.get("guide_anchor_ids", previous.get("guide_product_ids", []))[:8]}
    brief = summarize(text, prior)
    prefs = db.scalar(sa.select(BuyerAccount.guide_preferences).where(
        BuyerAccount.id == conversation.buyer_account_id, BuyerAccount.status == "active",
    ))
    selected = {} if brief.get("ignore_saved") else effective_preferences(prefs, text)
    return {"references": None, "preferences": {k: v for k, v in selected.items() if k not in brief},
            "brief": brief}
