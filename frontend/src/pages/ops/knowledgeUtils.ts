import { ApiError } from '../../api/client';
import type { ImportJob, KnowledgeCreate } from '../../api/knowledgeTypes';

export type DocumentInput = Pick<KnowledgeCreate, 'title' | 'content' | 'doc_type' | 'visibility'> & {
  effective_from?: string;
  effective_to?: string;
};

export function documentPayload(input: DocumentInput, filename: string): KnowledgeCreate {
  const title = input.title.trim();
  if (!title || title.length > 200 || !input.content.trim()) {
    throw new Error('请填写 1–200 字的标题及正文。');
  }
  const from = input.effective_from ? new Date(input.effective_from) : undefined;
  const to = input.effective_to ? new Date(input.effective_to) : undefined;
  if ((from && !Number.isFinite(from.getTime())) || (to && !Number.isFinite(to.getTime()))) {
    throw new Error('请选择有效的生效时间和失效时间。');
  }
  if (from && to && from >= to) throw new Error('失效时间必须晚于生效时间。');
  return {
    title, content: input.content, doc_type: input.doc_type, visibility: input.visibility,
    source_type: 'upload', source_uri: filename || undefined,
    effective_from: from?.toISOString(), effective_to: to?.toISOString(),
  };
}

// J6 的状态枚举尚未展开。保留未知原值，并以已返回的结束时间停止轮询。
const TASK_STATUS: Record<string, string> = {
  queued: '排队中', pending: '排队中', processing: '处理中', running: '处理中',
  succeeded: '已完成', success: '已完成', completed: '已完成', failed: '处理失败',
  partial_failed: '部分失败', cancelled: '已取消',
};
const TERMINAL = new Set(['succeeded', 'success', 'completed', 'failed', 'partial_failed', 'cancelled']);

export function jobLabel(status: string) {
  return Object.hasOwn(TASK_STATUS, status) ? TASK_STATUS[status] : status || '状态未返回';
}

export function jobFinished(job: Pick<ImportJob, 'status' | 'finished_at'>) {
  return Boolean(job.finished_at) || TERMINAL.has(job.status);
}

export function knowledgeWriteUnknown(error: unknown) {
  return !(error instanceof ApiError) || error.status === 0 || error.status >= 500 ||
    ['INVALID_RESPONSE', 'RESULT_UNKNOWN'].includes(error.code);
}

export function knowledgeError(error: unknown) {
  if (!(error instanceof ApiError)) return '请求未完成，请重试。';
  if (error.status === 403) return '当前账号或店铺无权执行此操作。';
  if (error.status === 409) return '资料已进入处理或发生状态冲突。请刷新确认当前状态。';
  if (error.status === 422) return error.message || '资料校验失败，请核对后重新提交。';
  return error.message;
}

export function formatKnowledgeTime(value?: string | null, timeZone?: string) {
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  const options = { dateStyle: 'short', timeStyle: 'short' } as const;
  try {
    return date.toLocaleString('zh-CN', { ...options, timeZone: timeZone || 'UTC' });
  } catch {
    return date.toLocaleString('zh-CN', { ...options, timeZone: 'UTC' });
  }
}
