import { ApiError } from '../api/client';
import type { AuthAlertTone } from '../components/AuthAlert';

export const LOGOUT_FAILED_MESSAGE = '退出未完成，当前登录状态可能仍然有效，请稍后重试';

export type AuthErrorContext =
  | 'buyerLogin'
  | 'employeeLogin'
  | 'register'
  | 'changePassword';

export interface AuthErrorState {
  tone: AuthAlertTone;
  title: string;
  description: string;
}

export function describeAuthError(
  error: unknown,
  context: AuthErrorContext,
): AuthErrorState {
  if (!(error instanceof ApiError)) {
    return {
      tone: 'bad',
      title: '操作未完成',
      description: '发生未知错误，请稍后重试。',
    };
  }

  if (error.status === 401) {
    if (context === 'changePassword') {
      const passwordError = getFieldErrors(error, ['old_password']).old_password;
      return passwordError
        ? { tone: 'bad', title: passwordError, description: '请重新输入当前密码。' }
        : { tone: 'warn', title: '登录已失效', description: error.message };
    }
    return {
      tone: 'bad',
      title:
        context === 'employeeLogin'
          ? '员工账号或密码错误'
          : context === 'register'
            ? '注册未完成'
            : '账号或密码错误',
      description: '请检查后重试。员工账号与买家账号互不通用。',
    };
  }

  if (error.status === 403) {
    return {
      tone: 'warn',
      title: context === 'register' ? '当前入口不允许注册' : '无法登录',
      description: error.message,
    };
  }

  if (error.status === 409) {
    return {
      tone: 'warn',
      title: context === 'register' ? '账号已存在' : '操作冲突',
      description: error.message,
    };
  }

  if (error.status === 422) {
    return {
      tone: 'bad',
      title: '请检查填写内容',
      description: error.message,
    };
  }

  if (error.status === 429) {
    return {
      tone: 'warn',
      title: '尝试次数过多',
      description: error.message || '请稍后再试。',
    };
  }

  if (error.status === 0 || error.status >= 500) {
    return {
      tone: 'bad',
      title: '服务暂时不可用',
      description:
        error.status === 0
          ? `${error.message}。填写内容已保留，不会使用缓存身份登录。`
          : '服务暂时不可用，请稍后重试。填写内容已保留，不会显示成功。',
    };
  }

  return {
    tone: 'bad',
    title: '操作未完成',
    description: error.message,
  };
}

export function getFieldErrors(
  error: unknown,
  allowedFields: string[],
): Record<string, string> {
  if (!(error instanceof ApiError) || !error.details) return {};
  if (typeof error.details !== 'object') return {};

  const details = error.details as Record<string, unknown>;
  const source =
    details.fields && typeof details.fields === 'object'
      ? (details.fields as Record<string, unknown>)
      : details;

  const fields: Record<string, string> = {};
  for (const field of allowedFields) {
    const value = source[field];
    if (typeof value === 'string' && value) fields[field] = value;
  }
  return fields;
}
