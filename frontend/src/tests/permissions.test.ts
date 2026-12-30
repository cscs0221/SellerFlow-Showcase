import { describe, expect, it } from 'vitest';
import type { EmployeeProfile, EmployeeStore } from '../api/types';
import {
  canAccessOpsPath,
  defaultOpsPath,
  employeeHomePath,
  getActiveStores,
  getCurrentStore,
  safeBuyerReturnTo,
  safeOpsReturnTo,
} from '../auth/permissions';

const activeUS: EmployeeStore = {
  id: 'store_us',
  name: 'SellerFlow US',
  code: 'US',
  authorization_status: 'active',
};

const activeDE: EmployeeStore = {
  id: 'store_de',
  name: 'SellerFlow DE',
  code: 'DE',
  authorization_status: 'active',
};

const revokedUK: EmployeeStore = {
  id: 'store_uk',
  name: 'SellerFlow UK',
  code: 'UK',
  authorization_status: 'revoked',
};

function profile(
  role: EmployeeProfile['role'],
  currentStoreId: string | null = null,
): EmployeeProfile {
  return {
    id: 'employee_1',
    username: 'tester',
    role,
    status: 'active',
    stores: [activeUS, activeDE, revokedUK],
    current_store_id: currentStoreId,
    must_change_password: false,
  };
}

describe('运营端固定角色路由权限', () => {
  it('运营可以访问四个业务板块，不能访问治理与员工权限', () => {
    expect(canAccessOpsPath('operations', '/ops/workbench')).toBe(true);
    expect(canAccessOpsPath('operations', '/ops/confirmations')).toBe(true);
    expect(canAccessOpsPath('operations', '/ops/purchase')).toBe(true);
    expect(canAccessOpsPath('operations', '/ops/logistics')).toBe(true);
    expect(canAccessOpsPath('operations', '/ops/service')).toBe(true);
    expect(canAccessOpsPath('operations', '/ops/purchase-orders')).toBe(true);
    expect(canAccessOpsPath('operations', '/ops/agent')).toBe(true);
    expect(canAccessOpsPath('operations', '/ops/staff')).toBe(false);
    expect(canAccessOpsPath('operations', '/ops/governance')).toBe(false);
    expect(canAccessOpsPath('operations', '/ops/settings')).toBe(true);
  });

  it('店铺管理员只能访问治理台，不进入日常运营', () => {
    expect(canAccessOpsPath('store_admin', '/ops/governance')).toBe(true);
    expect(
      canAccessOpsPath('store_admin', '/ops/governance/security'),
    ).toBe(true);
    expect(canAccessOpsPath('store_admin', '/ops/staff')).toBe(true);
    expect(canAccessOpsPath('store_admin', '/ops/settings')).toBe(true);
    expect(canAccessOpsPath('store_admin', '/ops/workbench')).toBe(false);
    expect(canAccessOpsPath('store_admin', '/ops/notifications')).toBe(false);
    expect(canAccessOpsPath('store_admin', '/ops/confirmations')).toBe(false);
    expect(canAccessOpsPath('store_admin', '/ops/purchase')).toBe(false);
    expect(canAccessOpsPath('store_admin', '/ops/after-sales')).toBe(false);
  });

  it('店铺选择与通用页面对两种角色开放', () => {
    expect(canAccessOpsPath('operations', '/ops/stores')).toBe(true);
    expect(canAccessOpsPath('store_admin', '/ops/stores')).toBe(true);
    expect(canAccessOpsPath('operations', '/ops/forbidden')).toBe(true);
    expect(canAccessOpsPath('store_admin', '/ops/forbidden')).toBe(true);
  });

  it('前缀匹配不会把相似路径误判为可访问', () => {
    expect(canAccessOpsPath('operations', '/ops/workbench-extra')).toBe(false);
    expect(canAccessOpsPath('store_admin', '/ops/governance-fake')).toBe(false);
    expect(canAccessOpsPath('store_admin', '/ops/staff-directory')).toBe(false);
  });
});

describe('店铺范围与默认入口', () => {
  it('只把有效授权店铺纳入可选范围', () => {
    expect(getActiveStores(profile('operations')).map((store) => store.code)).toEqual([
      'US',
      'DE',
    ]);
  });

  it('当前店铺必须是有效授权店铺', () => {
    expect(getCurrentStore(profile('operations', 'store_us'))?.code).toBe('US');
    expect(getCurrentStore(profile('operations', 'store_uk'))).toBeUndefined();
  });

  it('根据固定角色和店铺状态决定默认入口', () => {
    expect(defaultOpsPath('operations', true)).toBe('/ops/workbench');
    expect(defaultOpsPath('store_admin', true)).toBe('/ops/governance');
    expect(defaultOpsPath('operations', false)).toBe('/ops/stores');
    expect(employeeHomePath(profile('store_admin'))).toBe('/ops/governance');
  });

  it('过期后的返回路径保留业务上下文并校验归一化路由', () => {
    expect(safeOpsReturnTo('operations', '/ops/purchase-orders/order-1?execution_id=exec-1#details')).toBe(
      '/ops/purchase-orders/order-1?execution_id=exec-1#details',
    );
    expect(safeOpsReturnTo('operations', '/ops/purchase/%2e%2e/staff')).toBeUndefined();
    expect(safeBuyerReturnTo('/buyer/a/../../ops/inventory')).toBe('/buyer/home');
    expect(safeBuyerReturnTo('/buyer/orders/order-1?store=store-1')).toBe('/buyer/orders/order-1?store=store-1');
  });

  it('只允许安全的运营端返回地址', () => {
    expect(safeOpsReturnTo('operations', '/ops/purchase')).toBe('/ops/purchase');
    expect(safeOpsReturnTo('store_admin', '/ops/staff')).toBe('/ops/staff');
    expect(safeOpsReturnTo('operations', '/ops/staff')).toBeUndefined();
    expect(safeOpsReturnTo('store_admin', '/ops/workbench')).toBeUndefined();
    expect(safeOpsReturnTo('operations', '/ops/stores')).toBeUndefined();
    expect(safeOpsReturnTo('operations', '/ops/login')).toBeUndefined();
    expect(safeOpsReturnTo('operations', '/buyer/home')).toBeUndefined();
    expect(safeOpsReturnTo('operations', null)).toBeUndefined();
  });

  it('买家登录返回地址只能落在买家端受保护页面', () => {
    expect(safeBuyerReturnTo('/buyer/orders')).toBe('/buyer/orders');
    expect(safeBuyerReturnTo('/buyer/login')).toBe('/buyer/home');
    expect(safeBuyerReturnTo('/buyer/register')).toBe('/buyer/home');
    expect(safeBuyerReturnTo('/ops/workbench')).toBe('/buyer/home');
    expect(safeBuyerReturnTo(undefined)).toBe('/buyer/home');
  });
});
