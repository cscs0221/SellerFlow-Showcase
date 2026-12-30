"""Compare store retrieval, or run the same ranking on the cup fixture without PostgreSQL."""

import argparse
import json
import math
import os
from dataclasses import replace
from statistics import mean
from time import perf_counter
from uuid import NAMESPACE_URL, uuid4, uuid5

import httpx
import sqlalchemy as sa

from app.cli.seed_cup_catalog import CUPS
from app.core.database import get_session_factory
from app.models.accounts import Store
from app.models.catalog import Product
from app.services import agent_trace as trace, retrieval_ranking as ranking
from app.services.buyer_knowledge import (
    MAX_DISTANCE, QUERY_INSTRUCTION, Candidates, KnowledgeHit, embed, lexical_terms, rank_candidates, recall,
)

# A correct passage must match both the SKU and an answer-bearing phrase.
CASES = (
    ("VK350", "350毫升通勤保温杯倒着放会完全防漏吗", "不能保证倒置"),
    ("VK480", "480 mL 通勤保温杯怎么拆洗密封圈", "晾干"),
    ("CM360", "360ml陶瓷马克杯放洗碗机的哪一层", "洗碗机上层"),
    ("CM420", "420毫升陶瓷马克杯可以加热牛奶吗", "短时加热"),
    ("DG450", "450毫升双层玻璃杯清洗时能长时间浸泡杯底吗", "浸泡杯底"),
    ("DG300", "300 mL 双层玻璃杯可以冷冻吗", "勿冷冻"),
    ("SB650", "650毫升翻盖运动水壶健身时可不可以装开水", "常温饮品"),
    ("SB750", "750ml翻盖运动水壶的壶身是什么材质", "Tritan"),
    ("ST700", "700毫升冷饮吸管杯横放在包里会不会渗漏", "可能渗漏"),
    ("ST900", "900 mL 冷饮吸管杯的吸管内壁怎么清洗", "细软刷"),
    ("TF950", "950毫升大容量提环保温壶能否装碳酸饮料", "不要装碳酸饮料"),
    ("TF1200", "1200ml大容量提环保温壶怎么清洗壶身内部", "长柄软刷"),
)


# The product is already selected by the buyer. Each strategy receives the SAME SQL scope.
FOLLOWUPS = (
    ("DG450", "第二款能机洗吗", "手洗"),
    ("DG300", "那它可以冻起来吗", "勿冷冻"),
    ("CM360", "这款机洗放哪层", "洗碗机上层"),
    ("CM420", "那这个能用微波炉吗", "微波炉"),
    ("ST700", "它侧放会漏水吗", "可能渗漏"),
    ("ST900", "这款吸管怎么刷", "细软刷"),
    ("VK480", "第二款的胶圈可拆吗", "轻取密封圈"),
    ("VK350", "那它倒着放呢", "不能保证倒置"),
    ("TF950", "它能装苏打水吗", "不要装碳酸饮料"),
    ("TF1200", "这款内部怎么打理", "长柄软刷"),
    ("SB650", "那它能装刚烧开的水吗", "不适合沸水"),
    ("SB750", "这个壶身怎么洗", "清洁壶身"),
)


def fixture():
    products, chunks = {}, []
    for cup in CUPS:
        for volume in (cup.us[0], cup.eu[0]):
            sku = cup.sku_prefix + str(volume)
            products[sku] = uuid5(NAMESPACE_URL, sku)
            for label, passages in (("使用说明", cup.manual), ("常见问题", cup.faq)):
                title = f"{volume} mL {cup.name}"
                doc = uuid5(products[sku], label)
                for i, passage in enumerate(passages):
                    chunks.append(KnowledgeHit(uuid5(doc, str(i)), doc, products[sku], f"{title} {label}",
                                               "v1.0", f"{title} · {label}\n{passage}", MAX_DISTANCE))
    return products, chunks


def unit(raw):
    vector = json.loads(raw)
    length = math.hypot(*vector)
    if not length:
        raise ValueError("zero embedding")
    return [x / length for x in vector]


def offline_search(chunks, lexical_only):
    vectors = []
    if not lexical_only:
        for i in range(0, len(chunks), 8):
            vectors.extend(unit(v) for v in embed([hit.content for hit in chunks[i:i + 8]]))

    def search(question, strategy, product=None):
        terms = lexical_terms(question)
        lexical, semantic = [], []
        if strategy != "semantic" and terms:
            scored = [(sum(term in hit.content.lower() for term in terms), hit) for hit in chunks
                      if product is None or hit.product_id == product]
            scored.sort(key=lambda pair: (-pair[0], pair[1].chunk_id))
            lexical = [hit for score, hit in scored if score >= min(len(terms), 2)][:12]
        if strategy != "lexical" and vectors:
            query = unit(embed([f"Instruct: {QUERY_INSTRUCTION}\nQuery: {question}"])[0])
            for hit, vector in zip(chunks, vectors, strict=True):
                if product is not None and hit.product_id != product:
                    continue
                distance = 1 - sum(a * b for a, b in zip(query, vector, strict=True))
                if distance <= MAX_DISTANCE:
                    semantic.append(replace(hit, distance=distance))
            semantic.sort(key=lambda hit: (hit.distance, hit.chunk_id))
        return Candidates(lexical, semantic[:12], "ready" if vectors else "disabled")
    return search


def evidence_rank(hits, expected, phrase):
    return next((i for i, hit in enumerate(hits, 1)
                 if hit.product_id == expected and phrase in hit.content.partition("\n")[2]), 0)


def evaluate(search, products, strategy, *, titles=None, lexical_only=False):
    ranks, elapsed, misses, records = [], [], [], []
    for sku, question, phrase in (FOLLOWUPS if titles else CASES):
        product = products[sku] if titles else None
        start = perf_counter()
        query = question
        if strategy in ("rewrite", "hybrid", "local"):
            query = ranking.rewrite(question, titles[sku] if titles else None)
        source = "lexical" if lexical_only else strategy if strategy in ("lexical", "semantic") else "hybrid"
        candidates = search(query, source, product)
        if source != "lexical" and candidates.vector_status != "ready":
            return {"skipped": candidates.vector_status}
        if strategy == "local":
            with trace.capture(uuid4(), "guide_eval", sink=records.append):
                hits = rank_candidates(candidates, question, local=True)
        else:
            hits = rank_candidates(candidates, question, "baseline" if strategy == "rewrite" else strategy)
        elapsed.append((perf_counter() - start) * 1000)
        rank = evidence_rank(hits, products[sku], phrase)
        ranks.append(rank)
        if not rank:
            misses.append(sku)
    result = {
        "cases": len(ranks), "hit_at_3": round(mean(map(bool, ranks)), 3),
        "mrr_at_3": round(mean(1 / rank if rank else 0 for rank in ranks), 3),
        "mean_ms": round(mean(elapsed), 2), "missed_skus": misses, "ranks": ranks,
    }
    if records:
        steps = [step["name"] for record in records for step in record["steps"]]
        result.update(model_calls=steps.count("local_rerank"), fallbacks=steps.count("rerank_fallback"))
    return result


def compare(search, products, titles, lexical_only, local):
    methods = ["lexical"] if lexical_only else ["lexical", "semantic", "rrf"]
    methods.extend(["baseline", "rewrite", "hybrid"])
    if local:
        methods.append("local")

    def group(scope):
        return {s: evaluate(search, products, s, titles=scope, lexical_only=lexical_only) for s in methods}

    return {**group(None), "followups": group(titles)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--store-slug")
    source.add_argument("--offline", action="store_true", help="Use seeded text and in-memory cosine distance")
    parser.add_argument("--lexical-only", action="store_true", help="Skip Ollama")
    parser.add_argument("--local-rerank", action="store_true", help="Also test loopback listwise reranking")
    args = parser.parse_args()
    lexical_only = args.lexical_only or os.getenv("SELLERFLOW_EMBEDDING_ENABLED") == "0"
    if args.offline:
        products, chunks = fixture()
        try:
            search = offline_search(chunks, lexical_only)
            by_id = {hit.product_id: hit.content.split(" · ")[0] for hit in chunks}
            titles = {sku: by_id[id_] for sku, id_ in products.items()}
            results = compare(search, products, titles, lexical_only, args.local_rerank)
        except (httpx.HTTPError, KeyError, ValueError, TypeError) as error:
            parser.error(f"Local embeddings failed ({type(error).__name__}). Try --offline --lexical-only")
    else:
        with get_session_factory()() as db:
            db.execute(sa.text("SET TRANSACTION READ ONLY"))
            store = db.scalar(sa.select(Store).filter_by(slug=args.store_slug, status="active"))
            if not store:
                parser.error("No matching active store")
            assortment = db.execute(
                sa.select(Product.internal_sku, Product.id, Product.title).where(
                    Product.store_id == store.id, Product.status == "active", Product.internal_sku.startswith("SF-DEMO-"),
                )).all()
            products = {sku.removeprefix("SF-DEMO-"): id_ for sku, id_, _ in assortment}
            titles = {sku.removeprefix("SF-DEMO-"): title for sku, _, title in assortment}
            if any(sku not in products for sku, _, _ in CASES):
                parser.error("The shop does not contain the benchmark assortment")

            def search(question, strategy, product=None):
                return recall(db, question, None, store_id=store.id, strategy=strategy,
                              product_ids=[product] if product else None)
            results = compare(search, products, titles, lexical_only, args.local_rerank)
    results["semantic_available"] = "cases" in results.get("semantic", {})
    print(json.dumps({"source": "fixture" if args.offline else "postgresql", **results}, ensure_ascii=False))


if __name__ == "__main__":
    main()
