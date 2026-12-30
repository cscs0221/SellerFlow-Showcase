const USERNAME_PATTERN = /^[A-Za-z0-9_]+$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeAccount(value: string): string {
  return value.trim();
}

export function getUsernameError(value: unknown): string | undefined {
  const username = typeof value === 'string' ? value.trim() : '';
  if (!username) return '请输入用户名';
  if (username.length < 3 || username.length > 20) {
    return '用户名需为 3—20 个字符';
  }
  if (!USERNAME_PATTERN.test(username)) {
    return '用户名仅支持字母、数字和下划线';
  }
  return undefined;
}

export function getEmailError(value: unknown): string | undefined {
  const email = typeof value === 'string' ? value.trim() : '';
  if (!email) return '请输入邮箱';
  if (email.length > 254) return '邮箱不能超过 254 个字符';
  if (!EMAIL_PATTERN.test(email)) return '请输入有效的邮箱地址';
  return undefined;
}

export function getPasswordError(value: unknown): string | undefined {
  const password = typeof value === 'string' ? value : '';
  if (!password) return '请输入密码';
  const length = [...password].length;
  if (length < 8 || length > 20) {
    return '密码需为 8—20 个字符';
  }
  // Match the backend's Unicode whitespace and valid text checks.
  if (/[\p{White_Space}\u001C-\u001F]/u.test(password)) return '密码不能包含空白字符';
  if (/[\u0000\uD800-\uDFFF]/u.test(password)) return '密码包含无效字符';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return '密码需同时包含字母和数字';
  }
  return undefined;
}

export function getConfirmPasswordError(
  value: unknown,
  password: unknown,
): string | undefined {
  const confirmPassword = typeof value === 'string' ? value : '';
  if (!confirmPassword) return '请再次输入密码';
  if (confirmPassword !== password) return '两次输入的密码不一致';
  return undefined;
}

export function getLoginAccountError(value: unknown): string | undefined {
  const account = typeof value === 'string' ? value.trim() : '';
  if (!account) return '请输入用户名或邮箱';
  if (account.length > 254) return '账号长度超出限制';
  return undefined;
}

export function getLoginPasswordError(value: unknown): string | undefined {
  const password = typeof value === 'string' ? value : '';
  if (!password) return '请输入密码';
  return undefined;
}

export interface RegisterValues {
  username: string;
  email: string;
  password: string;
  confirmPassword: string;
  agreement: boolean;
}

export interface LoginValues {
  account: string;
  password: string;
}

export function validateRegister(values: RegisterValues): Record<string, string> {
  const errors: Record<string, string> = {};
  const username = getUsernameError(values.username);
  const email = getEmailError(values.email);
  const password = getPasswordError(values.password);
  const confirmPassword = getConfirmPasswordError(
    values.confirmPassword,
    values.password,
  );
  if (username) errors.username = username;
  if (email) errors.email = email;
  if (password) errors.password = password;
  if (confirmPassword) errors.confirmPassword = confirmPassword;
  if (!values.agreement) errors.agreement = '请先确认模拟购物说明';
  return errors;
}
