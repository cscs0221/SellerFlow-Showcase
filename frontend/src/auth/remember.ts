import type { Portal } from '../api/types';

const REMEMBER_KEYS: Record<Portal, string> = {
  buyer: 'sf.remember.buyer.account',
  employee: 'sf.remember.employee.account',
};

export function readRememberedAccount(portal: Portal): string {
  try {
    return localStorage.getItem(REMEMBER_KEYS[portal]) ?? '';
  } catch {
    return '';
  }
}

export function saveRememberedAccount(
  portal: Portal,
  account: string,
  remember: boolean,
): void {
  try {
    if (remember && account) {
      localStorage.setItem(REMEMBER_KEYS[portal], account);
    } else {
      localStorage.removeItem(REMEMBER_KEYS[portal]);
    }
  } catch {
    // 记住账号仅是便利功能，失败不影响登录。
  }
}
