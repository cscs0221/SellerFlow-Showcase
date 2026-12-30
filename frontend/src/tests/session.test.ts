import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isSessionExpired,
  loadSession,
  removeSession,
  saveSession,
  sessionStorageKey,
  toExpiresAt,
} from '../auth/session';

class MemoryStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  clear(): void {
    this.values.clear();
  }
}

describe('会话有效期', () => {
  it('到期和非法时间按过期处理', () => {
    const now = 1_000_000;
    expect(isSessionExpired(now + 1, now)).toBe(false);
    expect(isSessionExpired(now, now)).toBe(true);
    expect(isSessionExpired(now - 1, now)).toBe(true);
    expect(isSessionExpired(Number.NaN, now)).toBe(true);
  });

  it('按服务端 expires_in 计算到期时间', () => {
    expect(toExpiresAt(28_800, 1_000)).toBe(1_000 + 28_800_000);
    expect(toExpiresAt(-1, 1_000)).toBe(1_000);
  });
});

describe('买家与员工会话分开存储', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new MemoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('两套账号使用不同存储键，退出一方不影响另一方', () => {
    saveSession('buyer', { token: 'buyer-token', expiresAt: 111 });
    saveSession('employee', { token: 'employee-token', expiresAt: 222 });

    expect(sessionStorageKey('buyer')).not.toBe(sessionStorageKey('employee'));
    expect(loadSession('buyer')?.token).toBe('buyer-token');
    expect(loadSession('employee')?.token).toBe('employee-token');

    removeSession('buyer');
    expect(loadSession('buyer')).toBeNull();
    expect(loadSession('employee')?.token).toBe('employee-token');
  });

  it('持久化时不写入用户资料，只保留凭证与到期时间', () => {
    const sessionWithProfile = {
      token: 'buyer-token',
      expiresAt: 123,
      profile: { id: 'buyer_1', role: 'buyer', username: 'tester' },
    };
    saveSession('buyer', sessionWithProfile);
    const raw = localStorage.getItem(sessionStorageKey('buyer'));
    expect(raw).not.toContain('profile');
    expect(raw).not.toContain('tester');
    expect(JSON.parse(raw ?? '{}')).toEqual({
      token: 'buyer-token',
      expiresAt: 123,
    });
  });

  it('损坏的存储内容不会恢复为有效会话', () => {
    localStorage.setItem(sessionStorageKey('buyer'), '{not-json');
    expect(loadSession('buyer')).toBeNull();

    localStorage.setItem(
      sessionStorageKey('buyer'),
      JSON.stringify({ token: '', expiresAt: 1 }),
    );
    expect(loadSession('buyer')).toBeNull();
  });
});
