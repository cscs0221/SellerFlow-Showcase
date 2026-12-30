import { afterEach, describe, expect, it, vi } from 'vitest';
import { request, subscribeUnauthorized } from '../api/client';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('统一请求层', () => {
  it('只将失败请求本身的会话交给认证层，登录接口错误不触发退出', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })));
    const listener = vi.fn();
    const unsubscribe = subscribeUnauthorized(listener);
    try {
      await expect(request('/test', { portal: 'employee', token: 'original-token' })).rejects.toMatchObject({ status: 401 });
      await expect(request('/login', {
        portal: 'employee', token: 'original-token', skipUnauthorizedEvent: true,
      })).rejects.toMatchObject({ status: 401 });
      expect(listener).toHaveBeenCalledOnce();
      expect(listener).toHaveBeenCalledWith('employee', 'original-token');
    } finally {
      unsubscribe();
    }
  });

  it('响应头已经返回时，超时仍能中止等待的正文', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async (_url: string, options: RequestInit) => {
      const body = new ReadableStream({
        start(controller) {
          options.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
        },
      });
      return new Response(body);
    }));
    const assertion = expect(request('/test', { timeoutMs: 200 })).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(200);
    await assertion;
  });

  it('将格式不全的成功回执视为结果未知，保留合法的 null 响应', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'OK' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'OK', data: null })));
    vi.stubGlobal('fetch', fetch);
    await expect(request('/write', { method: 'POST' })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(request('/logout', { method: 'POST' })).resolves.toBeNull();
  });
});
