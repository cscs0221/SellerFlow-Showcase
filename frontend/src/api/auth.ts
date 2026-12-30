import { isMockMode, request } from './client';
import {
  mockBuyerActivity,
  mockBuyerLogin,
  mockBuyerLogout,
  mockBuyerMe,
  mockBuyerRegister,
  mockChangePassword,
  mockEmployeeLogin,
  mockEmployeeLogout,
  mockEmployeeMe,
  mockSelectStore,
} from './mock';
import type {
  BuyerProfile,
  ChangePasswordRequest,
  EmployeeProfile,
  LoginRequest,
  LoginResult,
  RegisterRequest,
  RegisterResult,
} from './types';

export const buyerAuthApi = {
  async register(payload: RegisterRequest): Promise<RegisterResult> {
    if (isMockMode) return mockBuyerRegister(payload);
    return request<RegisterResult>('/buyer/auth/register', {
      method: 'POST',
      body: payload,
    });
  },

  async login(payload: LoginRequest): Promise<LoginResult<BuyerProfile>> {
    if (isMockMode) return mockBuyerLogin(payload);
    return request<LoginResult<BuyerProfile>>('/buyer/auth/login', {
      method: 'POST',
      body: payload,
      skipUnauthorizedEvent: true,
    });
  },

  async logout(token: string): Promise<null> {
    if (isMockMode) return mockBuyerLogout(token);
    return request<null>('/buyer/auth/logout', {
      method: 'POST',
      token,
      portal: 'buyer',
      skipUnauthorizedEvent: true,
    });
  },

  async activity(token: string, elapsedMs: number) {
    if (isMockMode) return mockBuyerActivity(token, elapsedMs);
    return request<{ expires_in: number }>('/buyer/auth/activity', {
      method: 'POST', token, portal: 'buyer', body: { elapsed_ms: elapsedMs },
    });
  },

  async me(token: string): Promise<BuyerProfile & { expires_in: number }> {
    if (isMockMode) return mockBuyerMe(token);
    return request<BuyerProfile & { expires_in: number }>('/buyer/me', {
      token,
      portal: 'buyer',
      skipUnauthorizedEvent: true,
    });
  },
};

export const employeeAuthApi = {
  async login(payload: LoginRequest): Promise<LoginResult<EmployeeProfile>> {
    if (isMockMode) return mockEmployeeLogin(payload);
    return request<LoginResult<EmployeeProfile>>('/employee/auth/login', {
      method: 'POST',
      body: payload,
      skipUnauthorizedEvent: true,
    });
  },

  async logout(token: string): Promise<null> {
    if (isMockMode) return mockEmployeeLogout(token);
    return request<null>('/employee/auth/logout', {
      method: 'POST',
      token,
      portal: 'employee',
      skipUnauthorizedEvent: true,
    });
  },

  async me(token: string): Promise<EmployeeProfile> {
    if (isMockMode) return mockEmployeeMe(token);
    return request<EmployeeProfile>('/employee/me', {
      token,
      portal: 'employee',
      skipUnauthorizedEvent: true,
    });
  },

  async selectStore(
    token: string,
    storeId: string,
  ): Promise<EmployeeProfile> {
    if (isMockMode) return mockSelectStore(token, storeId);
    return request<EmployeeProfile>('/employee/session/store', {
      method: 'POST',
      token,
      portal: 'employee',
      body: { store_id: storeId },
    });
  },

  async changePassword(
    token: string,
    payload: ChangePasswordRequest,
  ): Promise<null> {
    if (isMockMode) return mockChangePassword(token, payload);
    return request<null>('/employee/me/password', {
      method: 'POST',
      token,
      portal: 'employee',
      body: payload,
      // A9 对“当前密码不正确”也返回 401，不能按会话过期处理。
      skipUnauthorizedEvent: true,
    });
  },
};
