import { describe, expect, it } from 'vitest';
import {
  getConfirmPasswordError,
  getEmailError,
  getLoginAccountError,
  getPasswordError,
  getUsernameError,
  validateRegister,
  type RegisterValues,
} from '../auth/validation';

describe('买家注册字段校验', () => {
  it('接受合法用户名并拒绝非法字符和长度', () => {
    expect(getUsernameError('buyer_001')).toBeUndefined();
    expect(getUsernameError('ab')).toContain('3—20');
    expect(getUsernameError('buyer name')).toContain('字母、数字和下划线');
    expect(getUsernameError('buyer-001')).toContain('字母、数字和下划线');
    expect(getUsernameError('')).toBe('请输入用户名');
  });

  it('校验邮箱格式和长度', () => {
    expect(getEmailError('buyer@example.com')).toBeUndefined();
    expect(getEmailError('buyer@')).toContain('有效的邮箱');
    expect(getEmailError('buyer example.com')).toContain('有效的邮箱');
    expect(getEmailError('')).toBe('请输入邮箱');
  });

  it('密码必须为 8—20 位且同时包含字母和数字', () => {
    expect(getPasswordError('Seller2026')).toBeUndefined();
    expect(getPasswordError('seller2026')).toBeUndefined();
    expect(getPasswordError('12345678')).toContain('字母和数字');
    expect(getPasswordError('1234567')).toContain('8—20');
    expect(getPasswordError('Seller 2026')).toContain('空白');
    expect(getPasswordError('')).toBe('请输入密码');
  });

  it('确认密码必须与密码完全一致', () => {
    expect(getConfirmPasswordError('Seller2026', 'Seller2026')).toBeUndefined();
    expect(getConfirmPasswordError('Seller2027', 'Seller2026')).toContain(
      '不一致',
    );
    expect(getConfirmPasswordError('', 'Seller2026')).toBe(
      '请再次输入密码',
    );
  });
});

describe('注册表单整体校验', () => {
  const validValues: RegisterValues = {
    username: 'buyer_001',
    email: 'buyer@example.com',
    password: 'Seller2026',
    confirmPassword: 'Seller2026',
    agreement: true,
  };

  it('合法表单没有错误', () => {
    expect(validateRegister(validValues)).toEqual({});
  });

  it('同时返回多个字段错误并保留错误优先级', () => {
    const errors = validateRegister({
      username: 'ab',
      email: 'bad-email',
      password: 'short',
      confirmPassword: 'different',
      agreement: false,
    });
    expect(errors.username).toBeDefined();
    expect(errors.email).toBeDefined();
    expect(errors.password).toBeDefined();
    expect(errors.confirmPassword).toBeDefined();
    expect(errors.agreement).toBe('请先确认模拟购物说明');
  });

  it('登录账号只要求非空并限制最大长度', () => {
    expect(getLoginAccountError('lin.xiao@example.com')).toBeUndefined();
    expect(getLoginAccountError('  ')).toBe('请输入用户名或邮箱');
    expect(getLoginAccountError('a'.repeat(255))).toContain('长度');
  });
});
