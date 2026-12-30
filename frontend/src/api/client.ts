import type { ApiEnvelope, Portal } from './types';

const rawBaseUrl = import.meta.env.VITE_API_BASE_URL ?? '/api/v1';
export const API_BASE_URL = rawBaseUrl.replace(/\/+$/, '');
export const isMockMode = import.meta.env.VITE_USE_MOCK === 'true';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  token?: string;
  portal?: Portal;
  signal?: AbortSignal;
  timeoutMs?: number;
  skipUnauthorizedEvent?: boolean;
  headers?: Record<string, string>;
}

const DEFAULT_TIMEOUT_MS = 15_000;

type UnauthorizedListener = (portal: Portal, token: string) => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

export function subscribeUnauthorized(listener: UnauthorizedListener) {
  unauthorizedListeners.add(listener);
  return () => { unauthorizedListeners.delete(listener); };
}

export function emitUnauthorized(portal: Portal, token: string) {
  for (const listener of unauthorizedListeners) listener(portal, token);
}

export async function request<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  const abortFromCaller = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', abortFromCaller, { once: true });
  }

  const headers: Record<string, string> = {
    ...options.headers,
    Accept: 'application/json',
  };
  const file = options.body instanceof Blob ? options.body : undefined;
  if (file) headers['Content-Type'] = file.type || 'application/octet-stream';
  else if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  let response: Response;
  let text: string;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: file ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
      signal: controller.signal,
    });
    text = await response.text();
  } catch {
    if (options.signal?.aborted) {
      throw new ApiError(0, 'REQUEST_ABORTED', '请求已取消');
    }
    throw new ApiError(
      0,
      timedOut ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR',
      timedOut ? '请求超时，请稍后重试' : '网络连接失败，请检查网络后重试',
    );
  } finally {
    clearTimeout(timeoutId);
    options.signal?.removeEventListener('abort', abortFromCaller);
  }

  let envelope: ApiEnvelope<unknown> | null = null;
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && 'code' in parsed && typeof parsed.code === 'string') {
        envelope = parsed as ApiEnvelope<unknown>;
      }
    } catch {
      envelope = null;
    }
  }

  if (!response.ok) {
    const code = envelope?.code ?? `HTTP_${response.status}`;
    const message =
      envelope?.message || '请求未完成，请稍后重试';
    if (
      response.status === 401 &&
      options.portal && options.token &&
      !options.skipUnauthorizedEvent
    ) {
      emitUnauthorized(options.portal, options.token);
    }
    throw new ApiError(response.status, code, message, envelope?.data);
  }

  if (!envelope) {
    throw new ApiError(
      response.status,
      'INVALID_RESPONSE',
      '服务返回格式异常，请稍后重试',
    );
  }

  if (envelope.code !== 'OK') {
    throw new ApiError(
      response.status,
      envelope.code,
      envelope.message || '请求未完成，请稍后重试',
      envelope.data,
    );
  }

  if (!Object.hasOwn(envelope, 'data')) {
    throw new ApiError(response.status, 'INVALID_RESPONSE', '服务响应缺少数据字段，请核对接口结果。');
  }
  return envelope.data as T;
}
