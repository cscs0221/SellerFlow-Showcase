import type { Portal } from '../api/types';

export interface StoredSession {
  token: string;
  expiresAt: number;
}

const STORAGE_KEYS: Record<Portal, string> = {
  buyer: 'sf.buyer.session',
  employee: 'sf.employee.session',
};

export function sessionStorageKey(portal: Portal): string {
  return STORAGE_KEYS[portal];
}

export function isSessionExpired(
  expiresAt: number,
  now: number = Date.now(),
): boolean {
  return !Number.isFinite(expiresAt) || expiresAt <= now;
}

export function toExpiresAt(
  expiresInSeconds: number,
  now: number = Date.now(),
): number {
  return now + Math.max(0, expiresInSeconds) * 1000;
}

export function loadSession(portal: Portal): StoredSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS[portal]);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const candidate = parsed as Partial<StoredSession>;
    if (
      typeof candidate.token !== 'string' ||
      !candidate.token ||
      typeof candidate.expiresAt !== 'number'
    ) {
      return null;
    }
    return { token: candidate.token, expiresAt: candidate.expiresAt };
  } catch {
    return null;
  }
}

export function saveSession(portal: Portal, session: StoredSession): void {
  try {
    // 只持久化登录凭证和到期时间；用户资料每次刷新都由服务端重新获取。
    localStorage.setItem(
      STORAGE_KEYS[portal],
      JSON.stringify({
        token: session.token,
        expiresAt: session.expiresAt,
      }),
    );
  } catch {
    // 浏览器禁用存储时仅保留当前内存会话，不伪造持久化成功。
  }
}

export function removeSession(portal: Portal): void {
  try {
    localStorage.removeItem(STORAGE_KEYS[portal]);
  } catch {
    // 忽略存储不可用。
  }
}
