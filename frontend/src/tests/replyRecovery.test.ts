import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type { ChatMessage } from '../api/buyerChatTypes';
import { mergeBuyerMessages } from '../pages/buyer/buyerChatUtils';
import { messageCursor, pollReply } from '../pages/buyer/replyRecovery';

const snapshot: ChatMessage = {
  id: 'm', conversation_id: 'c', sender: { type: 'agent' }, source: 'ai', visibility: 'buyer',
  created_at: '2026-12-29T10:00:00Z', status: 'running', content: '这款🧊', seq: 4,
};

describe('导购回复恢复', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('连接中断后可等到第 75 秒，直接采用最终快照', async () => {
    const start = Date.now();
    const final = { ...snapshot, status: 'succeeded' as const, content: '这款🧊可以冷藏', seq: 9 };
    const read = vi.fn(async () => Date.now() - start < 75_000 ? snapshot : final);
    const pending = pollReply(new AbortController().signal, read, vi.fn());
    await vi.advanceTimersByTimeAsync(80_000);
    expect(await pending).toBe(final);
    expect(read.mock.calls.length).toBeLessThan(31);
    expect(messageCursor(snapshot)).toEqual({ cursor: 'm:4', seq: 4 });
  });

  it('不会用迟到的快照覆盖取消、完成、失败或更新的文字', () => {
    for (const status of ['succeeded', 'failed', 'cancelled', 'running'] as const) {
      const current = { ...snapshot, seq: 8, status, content: '完整内容' };
      expect(mergeBuyerMessages([current], [snapshot], 'c')).toEqual([current]);
    }
    expect(mergeBuyerMessages([snapshot], [{ ...snapshot, visibility: 'internal' }], 'c')).toEqual([]);
  });

  it('网络短暂失败后仍能拿到取消回执，连续失败时停止', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ...snapshot, status: 'cancelled' });
    const pending = pollReply(new AbortController().signal, read, vi.fn());
    await vi.advanceTimersByTimeAsync(1200);
    expect((await pending)?.status).toBe('cancelled');
    const missing = vi.fn(async () => undefined);
    const offline = pollReply(new AbortController().signal, missing, vi.fn());
    await vi.advanceTimersByTimeAsync(4000);
    expect(await offline).toBeUndefined();
    expect(missing).toHaveBeenCalledTimes(3);
  });

  it('权限失效立即停止，切换会话清理计时器', async () => {
    const controller = new AbortController();
    const denied = vi.fn().mockRejectedValue(new ApiError(403, 'DENIED', '不可访问'));
    await expect(pollReply(controller.signal, denied, vi.fn())).rejects.toMatchObject({ status: 403 });
    expect(denied).toHaveBeenCalledTimes(1);
    const read = vi.fn(async () => snapshot);
    const pending = pollReply(controller.signal, read, vi.fn());
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    expect(await pending).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('服务一直返回生成中时有等待上限', async () => {
    const read = vi.fn(async () => snapshot);
    const pending = pollReply(new AbortController().signal, read, vi.fn());
    await vi.advanceTimersByTimeAsync(81_000);
    expect(await pending).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
