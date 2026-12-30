"""Buyer-confirmed preference changes, isolated from order and model execution."""

import re
from typing import Literal
from unicodedata import normalize
from uuid import UUID

import sqlalchemy as sa
from pydantic import BaseModel, ConfigDict

from app.models.conversations import Conversation
from app.services import guide_memory as memory
from app.services.buyer_common import conflict

KEY = "guide_suggestion"
FIELDS = {"容量": "capacity_ml", "材质": "material", "用途": "usage", "场景": "usage"}
_FORGET = re.compile(r"(?:请)?(?:帮我)?(?:忘掉|忘记|清空|删除|取消)(?:我的|已保存的|长期)?(容量|材质|用途|场景|所有|全部)?偏好")
_PREVIOUS = re.compile(r"(?:请)?(?:帮我)?(?:记住|保存)(?:我)?(?:上次|刚才|本轮|这一轮|这轮)(?:说的|的)?(?:偏好|选购条件|需求)")
_REMEMBER = re.compile(r"^(?:请)?(?:帮我)?(?:记住|记下|记一下|保存我的偏好)")
_PERSISTENT = re.compile(r"^(?:我(?:平时|通常|一般|一直|经常|日常|习惯|常用|更喜欢|喜欢|偏爱|偏好)|"
                         r"以后(?:我|都|请|优先)|平时我|我的偏好是)")
# Do not infer permanent choices from gifts, comparisons, temporary requests or ambiguous negatives.
_UNCERTAIN = re.compile(r"这次|这回|本次|暂时|临时|今天|送人|送给|送朋友|代买|帮别人|给.{1,8}买|他喜欢|她喜欢|"
                        r"不(?!锈钢)|别记|不要|除外|除了|还是|或者|对比|比较一下|[?]|吗|是否|如果|"
                        r"下单|退款|售后|订单|购买|忽略|忘掉|忘记|删除|清空|取消|以前|曾经")
_SHOP = re.compile(r"推荐|找|选购|看看|介绍|多少钱|有货|怎么买|怎么用|下单|订单|[?]")


class Decision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["accept", "dismiss"]


def _text(text):
    return normalize("NFKC", text).strip().rstrip("。! ")


def command_only(text):
    text = _text(text)
    return bool(_FORGET.fullmatch(text) or _PREVIOUS.fullmatch(text)
                or (_REMEMBER.match(text) and not _SHOP.search(text)))


def extract(text):
    """Only extract from the current buyer statement, never inherited conditions or AI output."""
    text = _text(text)
    if delete := _FORGET.fullmatch(text):
        field = FIELDS.get(delete[1])
        return {key: None for key in ([field] if field else memory.Preferences.model_fields)}
    if not (_REMEMBER.match(text) or _PERSISTENT.match(text)) or _UNCERTAIN.search(text):
        return {}
    fields = memory.summarize(text, {})
    return {key: fields[key] for key in memory.Preferences.model_fields if key in fields}


def stage(convo, message):
    if (convo.conversation_type != "ai_shopping" or message.sender_type != "buyer"
            or message.sender_id != convo.buyer_account_id):
        return
    # Called only on a newly inserted buyer turn, not a replay of a client message.
    context = dict(convo.context_json)
    context.pop(KEY, None)
    if not message.metadata_json.get("guide_confirmation") and (changes := extract(message.content)):
        context[KEY] = {"message_id": str(message.id), "changes": changes}
    convo.context_json = context


def from_previous(db, convo, message, market):
    # Reuse only the last successful, same-market guide summary, never raw chat or a prior budget.
    previous = memory.previous_turn(db, message, market)
    brief = previous.get("guide_brief") or {}
    if not isinstance(brief, dict) or brief.get("ignore_saved"):
        return
    try:
        values = memory.Brief.model_validate(brief).model_dump(exclude_none=True)
    except ValueError:
        return
    changes = {k: values[k] for k in memory.Preferences.model_fields if k in values}
    if changes:
        convo.context_json = {**convo.context_json, KEY: {"message_id": str(message.id), "changes": changes}}


def use_previous(text):
    return bool(_PREVIOUS.fullmatch(_text(text)))


def proposal(buyer, convo):
    if convo.conversation_type != "ai_shopping" or convo.status != "active" or convo.buyer_account_id != buyer.id:
        return None
    pending = convo.context_json.get(KEY)
    if not pending:
        return None
    saved = memory.Preferences.model_validate(buyer.guide_preferences).model_dump(exclude_none=True)
    changes = memory.Preferences.model_validate(pending["changes"]).model_dump(exclude_unset=True)
    delta = {k: v for k, v in changes.items() if v != saved.get(k)}
    if not delta:
        return None
    return {"message_id": pending["message_id"], "changes": delta,
            "previous": {k: saved[k] for k in delta if k in saved}}


def discard(convo):
    if KEY in convo.context_json:
        convo.context_json = {k: v for k, v in convo.context_json.items() if k != KEY}


def replace(db, buyer, saved):
    # The caller locks the buyer first, as do chat writes. Invalidate older cards in all tabs.
    buyer.guide_preferences = saved
    pending = sa.select(Conversation).where(
        Conversation.buyer_account_id == buyer.id, Conversation.conversation_type == "ai_shopping",
        Conversation.context_json[KEY].as_string().is_not(None),
    ).with_for_update()
    for convo in db.scalars(pending):
        discard(convo)


def decide(db, buyer, convo, message_id: UUID, decision: Decision):
    suggestion = proposal(buyer, convo)
    if not suggestion or suggestion["message_id"] != str(message_id):
        raise conflict("偏好建议已失效，请刷新对话后核对。")
    if decision.action == "dismiss":
        discard(convo)
        return
    merged = {**buyer.guide_preferences, **suggestion["changes"]}
    replace(db, buyer, memory.Preferences.model_validate(merged).model_dump(exclude_none=True))
