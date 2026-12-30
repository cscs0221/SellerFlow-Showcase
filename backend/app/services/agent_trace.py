"""Opt-in, local diagnostics. Never serialize graph state, arguments or exceptions."""

import hashlib
import json
import logging
import os
import stat
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
from time import perf_counter
from uuid import UUID

from app.core.api_errors import ApiError

logger = logging.getLogger(__name__)
_current = ContextVar("agent_trace", default=None)
_DEPTH = ContextVar("agent_trace_depth", default=0)
MAX_STEPS = 48

# The viewer and recorder share this allowlist. Only counters and fixed labels cross the boundary.
LABELS = {
    "guide": "导购入口", "store": "店铺对话入口", "generate": "后台回复", "cancel": "停止生成",
    "preference_command": "核对长期偏好建议",
    "guide_intent": "判断购买意图", "store_after_sales": "判断售后意图", "prepare_purchase": "准备下单",
    "approval_pause": "保存待确认事项", "approval_resume": "恢复买家确认流程",
    "queue_reply": "安排后台回复", "human": "人工接待中", "disabled": "自动回复未开启",
    "load_memory": "读取偏好和上轮推荐", "find_candidates": "筛选候选商品", "prepare_prompt": "构建导购提示",
    "clarify": "请买家明确商品", "explain_empty_budget": "预算内没有可售商品",
    "resolve_store": "店铺客服处理", "handoff": "转人工", "policy": "查询店铺政策",
    "collect_details": "补齐售后信息", "confirm_application": "确认售后申请", "cancel_draft": "取消售后草稿",
    "acknowledge_order": "接收分享的订单", "query_progress": "查询售后进度",
    "get_order": "查询本人订单", "get_stock": "查询价格与库存", "get_after_sales": "查询本人售后",
    "search_products": "搜索在售商品", "match_product": "匹配下单商品", "checkout": "创建待付款订单",
    "retrieve": "知识检索", "rank": "融合排序与去重", "vector_offline": "向量服务不可用，改用关键词",
    "vector_disabled": "未启用向量检索", "vector_empty": "无匹配范围内的向量",
    "variant_mismatch": "当前商品与提问规格不一致", "store_eval": "店铺对话与回复准备",
    "query_rewrite": "补全检索词", "passage_rerank": "按正文相关性重排",
    "local_rerank": "本地模型重排", "rerank_fallback": "重排不可用，沿用规则排序",
    "review_evidence": "核对规格和正文依据", "retry_evidence": "按原商品补查关键词",
    "retry_found": "补查找到可用候选", "retry_empty": "补查后依据仍不足",
    "choose_passage": "选择回答依据", "no_evidence": "没有足够依据，未引用资料", "selector_offline": "选段模型不可用，检查强匹配",
    "review_answer": "检查回答与业务依据", "rewrite_answer": "按检查结果重写一次", "safe_answer": "改用可核对的答复",
    "price_conflict": "标价或币种不符", "stock_conflict": "库存陈述不符", "citation_conflict": "引用不匹配",
    "unsupported_usage": "用法缺少原文依据", "action_claim": "声称已执行业务操作", "too_long": "回答超出长度限制",
    "guide_eval": "导购回答评测",
    "model": "流式生成", "first_delta": "收到首段文本", "budget_options": "改用预算内商品列表",
    "save": "保存最终回复", "stopped": "回复已停止或失效", "timeout": "超过生成期限",
    "resume_queue": "接手排队回复", "REPLY_INTERRUPTED": "生成意外中断", "REPLY_TIMEOUT": "生成超时",
    "MODEL_AUTH": "模型认证失败", "MODEL_BALANCE": "模型余额不足",
    "MODEL_RATE_LIMIT": "模型限流", "MODEL_FAILED": "回复生成失败", "support_fallback": "客服异常转人工",
    "mcp": "MCP 只读工具", "unavailable": "查询不可用", "rejected": "请求被拒绝",
}
COUNTERS = {"accepted": "通过核对", "discarded": "已排除", "lexical": "关键词命中", "semantic": "向量命中", "kept": "最终保留", "products": "候选商品",
            "prompt_chars": "模型输入字符数", "conditions": "选购条件数",
            "references": "引用商品", "preferences": "偏好项", "chars": "回复字数", "sources": "所用资料"}


def _append(path, record):
    if not path.endswith(".jsonl"):
        raise ValueError("invalid trace destination")
    data = (json.dumps(record, separators=(",", ":")) + "\n").encode()
    flags = os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NONBLOCK | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path, flags, 0o600)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError("not a regular file")
        if os.write(fd, data) != len(data):
            raise OSError("incomplete trace")
    finally:
        os.close(fd)


def _ms(start):
    return round((perf_counter() - start) * 1000, 2)


@contextmanager
def capture(message_id, phase, *, sink=None):
    path = os.getenv("SELLERFLOW_TRACE_FILE")
    if (not path and sink is None) or phase not in LABELS:
        yield
        return
    try:
        ref = hashlib.sha256(UUID(str(message_id)).bytes).hexdigest()[:20]
    except ValueError:
        yield
        return
    start = perf_counter()
    record = {"id": ref, "phase": phase, "at": datetime.now(timezone.utc).isoformat(),
              "status": "ok", "steps": []}
    token = _current.set((record, start))
    depth = _DEPTH.set(0)
    try:
        yield
    except Exception as exc:
        record["status"] = "blocked" if isinstance(exc, ApiError) else "error"
        raise
    finally:
        _DEPTH.reset(depth)
        _current.reset(token)
        record["ms"] = _ms(start)
        try:
            if sink is None:
                _append(path, record)
            else:
                sink(record)
        except (OSError, ValueError, TypeError):
            logger.warning("Agent trace unavailable; skipping diagnostics")


@contextmanager
def span(name, status="ok", **counts):
    current = _current.get()
    metrics = {}
    if current is None or name not in LABELS or len(current[0]["steps"]) >= MAX_STEPS:
        yield metrics
        return
    record, origin = current
    start = perf_counter()
    step = {"name": name, "status": status if status in ("ok", "fallback", "error", "blocked") else "ok",
            "offset": _ms(origin), "depth": _DEPTH.get()}
    record["steps"].append(step)
    token = _DEPTH.set(_DEPTH.get() + 1)
    try:
        yield metrics
    except Exception as exc:
        step["status"] = "blocked" if isinstance(exc, ApiError) else "error"
        raise
    finally:
        _DEPTH.reset(token)
        step["ms"] = _ms(start)
        step["counts"] = {k: v for k, v in (counts | metrics).items() if k in COUNTERS and type(v) is int}
        if step["status"] != "ok" and record["status"] != "error":
            record["status"] = step["status"]


def mark(name, status="ok", **counts):
    with span(name, status, **counts):
        pass
