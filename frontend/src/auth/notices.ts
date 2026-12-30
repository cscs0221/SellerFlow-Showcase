import type { Portal } from '../api/types';

const EMPLOYEE_PASSWORD_CHANGED = 'sf.notice.employee.passwordChanged';
const EXPIRED_KEYS: Record<Portal, string> = {
  buyer: 'sf.notice.buyer.expired',
  employee: 'sf.notice.employee.expired',
};

export function markSessionExpired(portal: Portal): void {
  try {
    sessionStorage.setItem(EXPIRED_KEYS[portal], '1');
  } catch {
    // 提示标记失败不影响会话清理。
  }
}

export function hasSessionExpiredNotice(portal: Portal) {
  try {
    return sessionStorage.getItem(EXPIRED_KEYS[portal]) === '1';
  } catch {
    return false;
  }
}

export function consumeSessionExpired(portal: Portal): boolean {
  try {
    const key = EXPIRED_KEYS[portal];
    const value = sessionStorage.getItem(key) === '1';
    sessionStorage.removeItem(key);
    return value;
  } catch {
    return false;
  }
}

export function markEmployeePasswordChanged(): void {
  try {
    sessionStorage.setItem(EMPLOYEE_PASSWORD_CHANGED, '1');
  } catch {
    // 提示标记失败不影响密码修改结果。
  }
}

export function consumeEmployeePasswordChanged(): boolean {
  try {
    const value = sessionStorage.getItem(EMPLOYEE_PASSWORD_CHANGED) === '1';
    sessionStorage.removeItem(EMPLOYEE_PASSWORD_CHANGED);
    return value;
  } catch {
    return false;
  }
}
