"""Local embeddings, shop-scoped vector retrieval and persisted sources."""

import json
import logging
import math
import os
import re
from collections import defaultdict
from dataclasses import dataclass
from decimal import Decimal
from uuid import UUID

import httpx
import sqlalchemy as sa

from app.models.accounts import Store
from app.models.catalog import Product, ProductCategory
from app.models.conversations import KnowledgeChunk, KnowledgeDocument, MessageCitation
from app.models.embedding import EMBEDDING_DIMENSIONS, EmbeddingVector
from app.services import agent_trace as trace, retrieval_ranking as ranking
from app.services.buyer_shipping import shipping_filter

EMBEDDING_MODEL = "qwen3-embedding:0.6b"
EMBEDDING_VERSION = "qwen3-0.6b-1024-v1"
EMBEDDING_URL = "http://127.0.0.1:11434/api/embed"
MAX_DISTANCE = 0.56
QUERY_INSTRUCTION = "Given a shopping question, retrieve the public product manual or FAQ passage that answers it."
SOURCE_TYPES = ("product_manual", "faq")
SOURCE_LABELS = {"product_manual": "公开商品说明书", "faq": "公开商品 FAQ"}
logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class KnowledgeHit:
    chunk_id: UUID
    document_id: UUID
    product_id: UUID
    title: str
    version: str
    content: str
    distance: float


def vector_value(values):
    if len(values) != EMBEDDING_DIMENSIONS or any(not math.isfinite(value) for value in values):
        raise ValueError("invalid embedding")
    return json.dumps(values, separators=(",", ":"))


def embed(texts):
    with httpx.Client(timeout=httpx.Timeout(12, connect=1), trust_env=False) as client:
        result = client.post(EMBEDDING_URL, json={
            "model": EMBEDDING_MODEL, "input": texts, "truncate": False,
        })
        result.raise_for_status()
        vectors = result.json()["embeddings"]
    if len(vectors) != len(texts):
        raise ValueError("invalid embedding batch")
    return [vector_value(values) for values in vectors]


def active_document():
    doc = KnowledgeDocument
    return sa.and_(
        doc.visibility == "public", doc.status == "active", doc.doc_type.in_(SOURCE_TYPES),
        sa.or_(doc.effective_from.is_(None), doc.effective_from <= sa.func.now()),
        sa.or_(doc.effective_to.is_(None), doc.effective_to > sa.func.now()),
    )


def lexical_terms(question):
    terms = re.findall(r"[a-z0-9]{3,}", question.lower())
    for run in re.findall(r"[\u4e00-\u9fff]{2,}", question):
        terms.extend(run[index:index + 2] for index in range(len(run) - 1))
    return list(dict.fromkeys(terms))[:28]


@dataclass(frozen=True)
class Candidates:
    lexical: list[KnowledgeHit]
    semantic: list[KnowledgeHit]
    vector_status: str


def recall(db, question, market, *, store_id=None, product_ids=None, strategy="hybrid", alternatives=False):
    if product_ids == []:
        return Candidates([], [], "empty")
    doc, chunk = KnowledgeDocument, KnowledgeChunk
    query = sa.select(
        chunk.id, doc.id, doc.product_id, doc.title, doc.version, chunk.content,
    ).select_from(chunk).join(doc, sa.and_(chunk.document_id == doc.id, chunk.store_id == doc.store_id)).join(
        Product, sa.and_(Product.id == doc.product_id, Product.store_id == doc.store_id),
    ).join(Store, Store.id == Product.store_id).join(ProductCategory, ProductCategory.id == Product.category_id).where(
        active_document(), chunk.visibility == "public",
        Store.status == "active", Product.status == "active", ProductCategory.status == "active",
        shipping_filter(market),
    )
    if store_id is not None:
        query = query.where(Product.store_id == store_id)
    if product_ids is not None:
        query = query.where(Product.id.in_(product_ids))

    semantic = []
    enabled = os.getenv("SELLERFLOW_EMBEDDING_ENABLED", "1") != "0"
    status = "disabled" if not enabled or strategy == "lexical" else "empty"
    vectors = query.where(chunk.embedding.is_not(None), chunk.embedding_version == EMBEDDING_VERSION)
    eligible = vectors.with_only_columns(chunk.id).limit(1)
    if status == "empty" and db.scalar(eligible) is not None:
        try:
            query_vector, = embed([f"Instruct: {QUERY_INSTRUCTION}\nQuery: {question}"])
        except (httpx.HTTPError, ValueError, TypeError, KeyError):
            status = "unavailable"
            logger.warning("Local embedding lookup unavailable")
        else:
            status = "ready"
            distance = chunk.embedding.op("<=>", return_type=sa.Float())(
                sa.cast(sa.bindparam("query_vector", query_vector, type_=sa.Text()), EmbeddingVector()),
            )
            semantic = [KnowledgeHit(*row) for row in db.execute(
                vectors.add_columns(distance).where(distance <= MAX_DISTANCE).order_by(distance, chunk.id).limit(12)
            )]
    lexical = []
    # A scoped recovery query contains explicit alternatives, not natural language.
    terms = question.lower().split() if alternatives else lexical_terms(question)
    minimum = 1 if alternatives else min(len(terms), 2)
    if terms and strategy != "semantic":
        score = sum(sa.case((sa.func.strpos(sa.func.lower(chunk.content), term) > 0, 1), else_=0) for term in terms)
        lexical = [KnowledgeHit(*row, MAX_DISTANCE) for row in db.execute(
            query.where(score >= minimum).order_by(score.desc(), chunk.id).limit(12)
        )]
    return Candidates(lexical, semantic, status)


_CAPACITY = re.compile(r"(?<![.0-9])([0-9]{1,5})\s*(?:ml(?![a-z])|毫升)", re.I)


def capacity(text):
    values = {int(value) for value in _CAPACITY.findall(text)}
    return values.pop() if len(values) == 1 else None


def rank_candidates(candidates, question, strategy="hybrid", *, local=False):
    """Rank once per chunk, then keep one passage per document. No model or I/O."""
    rankings = {"lexical": candidates.lexical, "semantic": candidates.semantic}
    if strategy in rankings:
        rankings = {strategy: rankings[strategy]}
    elif strategy not in ("rrf", "baseline", "hybrid"):
        raise ValueError("unknown retrieval strategy")
    scores = defaultdict(float)
    hits = {}
    for channel in rankings.values():
        for index, hit in enumerate(channel, 1):
            hits[hit.chunk_id] = hit
            scores[hit.chunk_id] += 1 / (60 + index)
    # Keep broad questions and comparisons on the original RRF order.
    target = capacity(question) if strategy in ("baseline", "hybrid") else None
    if re.search(r"以上|以下|至少|最多|左右|大于|小于|超过|[0-9]\s*[-~至到]", question):
        target = None

    by_document = {}
    ordered = [hits[k] for k in sorted(hits, key=lambda k: (-scores[k], hits[k].distance, str(k)))]
    if strategy == "hybrid":
        ordered = ranking.rerank(ordered, question, local=local)
    for hit in ordered:
        by_document.setdefault(hit.document_id, hit)
    ordered = list(by_document.values())
    if target:
        # Reorder only within a title family. A different kind of cup cannot
        # jump ahead just because its volume happens to match the question.
        slots = defaultdict(list)
        for i, hit in enumerate(ordered):
            title = hit.content.partition("\n")[0].split(" · ")[0].lower()
            family = _CAPACITY.sub("", title).strip()
            if family and capacity(title) is not None:
                slots[family].append(i)
        for positions in slots.values():
            family_hits = [ordered[i] for i in positions]
            family_hits.sort(key=lambda h: capacity(h.content.partition("\n")[0]) != target)
            for i, hit in zip(positions, family_hits, strict=True):
                ordered[i] = hit
    return ordered[:3]


def retrieve(db, question, market, *, store_id=None, product_ids=None, strategy="hybrid", title=None):
    with trace.span("retrieve") as metrics:
        resolved = title if len(product_ids or ()) == 1 else None
        query = ranking.rewrite(question, resolved) if strategy == "hybrid" else question
        if query != question:
            trace.mark("query_rewrite")
        candidates = recall(db, query, market, store_id=store_id, product_ids=product_ids, strategy=strategy)
        metrics.update(lexical=len(candidates.lexical), semantic=len(candidates.semantic))
        if candidates.vector_status == "unavailable":
            trace.mark("vector_offline", "fallback")
        elif candidates.vector_status == "disabled":
            trace.mark("vector_disabled")
        elif candidates.vector_status == "empty":
            trace.mark("vector_empty")
        with trace.span("rank") as counts:
            hits = rank_candidates(candidates, question, strategy, local=ranking.local_enabled())
            counts["kept"] = len(hits)
            return hits


def stage_listing(db, product, description, version=1):
    source_uri = f"sellerflow:product:{product.id}"
    db.execute(sa.update(KnowledgeDocument).where(
        KnowledgeDocument.store_id == product.store_id,
        KnowledgeDocument.product_id == product.id,
        KnowledgeDocument.source_uri == source_uri, KnowledgeDocument.status == "active",
    ).values(status="disabled"))
    if not description:
        return
    document = KnowledgeDocument(
        store_id=product.store_id, product_id=product.id,
        title=(product.title[:193] + " 商品资料"), doc_type="faq", source_type="import",
        source_uri=source_uri, version=f"v{version}", visibility="public", status="active",
    )
    db.add(document)
    db.flush()
    db.add(KnowledgeChunk(
        store_id=product.store_id, document_id=document.id, chunk_index=0,
        content=f"{product.title}\n{description}", visibility="public",
        embedding_model=EMBEDDING_MODEL, embedding_version=EMBEDDING_VERSION,
    ))


def index_pending_listings():
    if os.getenv("SELLERFLOW_EMBEDDING_ENABLED", "1") == "0":
        return
    from app.core.database import get_session_factory

    factory = get_session_factory()
    chunk, doc = KnowledgeChunk, KnowledgeDocument
    with factory() as db:
        batch = db.execute(sa.select(chunk.id, chunk.content).join(
            doc, sa.and_(doc.id == chunk.document_id, doc.store_id == chunk.store_id),
        ).join(Product, sa.and_(Product.id == doc.product_id, Product.store_id == doc.store_id)).where(
            active_document(), Product.status == "active", doc.source_uri.startswith("sellerflow:product:"),
            chunk.embedding.is_(None), chunk.embedding_version == EMBEDDING_VERSION, chunk.visibility == "public",
        ).order_by(chunk.created_at, chunk.id).limit(4)).all()
    if not batch:
        return
    try:
        vectors = embed([row.content for row in batch])
    except (httpx.HTTPError, ValueError, TypeError, KeyError):
        logger.warning("Pending listing embeddings will retry")
        return
    with factory.begin() as db:
        for row, vector in zip(batch, vectors, strict=True):
            db.execute(sa.update(chunk).where(chunk.id == row.id, chunk.embedding.is_(None)).values(embedding=vector))


def save_citations(db, message_id, hits, reply):
    for number in sorted({int(marker) for marker in re.findall(r"\[([1-3])\]", reply)}):
        if number <= len(hits):
            hit = hits[number - 1]
            db.add(MessageCitation(
                message_id=message_id, chunk_id=hit.chunk_id, rank=number,
                score=Decimal(str(1 - hit.distance)).quantize(Decimal("0.000001")),
                quote=hit.content,
            ))


def citations_for(db, message_ids):
    if not message_ids:
        return {}
    citation, chunk, doc = MessageCitation, KnowledgeChunk, KnowledgeDocument
    query = sa.select(citation, doc).join(
        chunk, chunk.id == citation.chunk_id,
    ).join(doc, sa.and_(doc.id == chunk.document_id, doc.store_id == chunk.store_id)).where(
        citation.message_id.in_(message_ids), chunk.visibility == "public", active_document(),
    ).order_by(citation.message_id, citation.rank, citation.id)
    result = defaultdict(list)
    for entry, book in db.execute(query):
        result[entry.message_id].append({
            "document_id": str(book.id), "chunk_id": str(entry.chunk_id),
            "title": book.title, "version": book.version, "rank": entry.rank,
            "source": ("演示资料 · " if book.source_type == "demo" else "") + SOURCE_LABELS[book.doc_type],
            "snippet": entry.quote, "visibility": "public", "updated_at": book.updated_at.isoformat(),
        })
    return result
