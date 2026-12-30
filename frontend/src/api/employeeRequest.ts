import { request } from './client';
import { idempotencyHeaders } from './idempotency';

export const employeeRequest = <T>(
  path: string,
  token: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    timeoutMs?: number;
    idempotencyKey?: string;
    query?: Record<string, string | number | undefined>;
  } = {},
): Promise<T> => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const query = params.toString();
  return request<T>(`${path}${query ? `?${query}` : ''}`, {
    method: options.method ?? 'GET',
    body: options.body,
    timeoutMs: options.timeoutMs,
    token,
    portal: 'employee',
    headers: options.idempotencyKey
      ? idempotencyHeaders(options.idempotencyKey)
      : undefined,
  });
};
