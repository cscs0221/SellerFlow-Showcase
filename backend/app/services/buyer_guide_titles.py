"""Short, stable guide titles derived from the buyer's opening questions."""

import re

import sqlalchemy as sa

from app.models.conversations import ConversationMessage

TITLE_LIMIT = 28
GREETING = re.compile(r"^(?:您好?|哈[喽啰]|嗨|在吗|谢谢|好的?|嗯+|hello|hi|thanks)[!！。？?\s]*$", re.I)
REQUEST_PREFIX = re.compile(
    r"^(?:可以|能够?|能否|请)?(?:给我|帮我|我想|还想)?"
    r"(?:有没有推荐的?|有什么推荐的?|有推荐的?|推荐(?:一下)?|有没有适合的?)"
    r"(?:一款|一个|一种|几个|几款|一些)?\s*"
)
REQUEST_SUFFIX = re.compile(r"^(?:有没有|有)?\s*(.+?)(?:有|可以)?推荐(?:吗)?$")
SHOPPING_PREFIX = re.compile(r"^(?:我)?(?:想买|想选|想找|需要|打算买)(?:一个|一款|一只|个|款|些)?\s*")
POLITE_PREFIX = re.compile(r"^(?:您好|你好|请问|想问一下|我想问|帮我看看)\s*")
EMPTY_TOPIC = re.compile(r"^(?:一些|一下|一款|一个|有什么|什么|几款|哪个|哪些|吗|呢|一下吧)$")


def subject(phrase):
    return re.sub(r"(?:可以吗|好吗|怎么样|吗|呢|吧)$", "", phrase).strip()


def shortened(phrase):
    return phrase if len(phrase) <= TITLE_LIMIT else phrase[:TITLE_LIMIT - 1].rstrip() + "…"


def extract_title(question):
    clauses = [part.strip() for part in re.split(r"[。！？；，!?;,\n]+", question)]
    fallback = None
    for clause in clauses:
        phrase = POLITE_PREFIX.sub("", " ".join(clause.split())).strip()
        if not phrase or GREETING.fullmatch(phrase) or EMPTY_TOPIC.fullmatch(phrase):
            continue
        if fallback is None:
            fallback = phrase
        if match := REQUEST_PREFIX.match(phrase):
            item = subject(phrase[match.end():])
            if item and not EMPTY_TOPIC.fullmatch(item):
                return shortened(item + "推荐")
            continue
        if match := REQUEST_SUFFIX.match(phrase):
            item = subject(match[1])
            if item and not EMPTY_TOPIC.fullmatch(item):
                return shortened(item + "推荐")
        if match := SHOPPING_PREFIX.match(phrase):
            item = subject(phrase[match.end():])
            if item and not EMPTY_TOPIC.fullmatch(item):
                return shortened(item + "选购")
    return shortened(fallback) if fallback else None


def guide_titles(db, conversation_ids):
    if not conversation_ids:
        return {}
    message = ConversationMessage
    opening = sa.select(
        message.conversation_id, message.content,
        sa.func.row_number().over(
            partition_by=message.conversation_id, order_by=(message.created_at, message.id),
        ).label("position"),
    ).where(
        message.conversation_id.in_(conversation_ids), message.sender_type == "buyer",
        message.visibility == "buyer",
    ).subquery()
    results = {}
    for id_, content in db.execute(sa.select(opening.c.conversation_id, opening.c.content)
                                   .where(opening.c.position <= 6)
                                   .order_by(opening.c.conversation_id, opening.c.position)):
        if id_ not in results and (title := extract_title(content)):
            results[id_] = title
    return results
