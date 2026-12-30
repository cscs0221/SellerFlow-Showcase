import { ApiError } from './client';
import type {
  BuyerProfile,
  ChangePasswordRequest,
  EmployeeProfile,
  EmployeeRole,
  EmployeeStore,
  LoginRequest,
  LoginResult,
  RegisterRequest,
  RegisterResult,
} from './types';
import {
  getConfirmPasswordError,
  getEmailError,
  getPasswordError,
  getUsernameError,
} from '../auth/validation';
import type { BuyerHomeData, WorkbenchData } from './homeTypes';
import {
  buildMockBuyerHome,
  buildMockWorkbench,
  MOCK_RECENT_SEARCHES,
} from './mockHomeData';

const MOCK_STORAGE_KEY = 'sf.mock.state.v1';
const MOCK_SESSION_SECONDS = 28_800;
const MOCK_BUYER_IDLE_SECONDS = 1_800;

interface MockBuyer {
  id: string;
  username: string;
  email: string;
  display_name: string;
  status: 'active' | 'disabled';
  password_hash?: string;
  demo_password?: string;
}

interface MockEmployee {
  id: string;
  username: string;
  email: string;
  display_name: string;
  role: EmployeeRole;
  status: 'active' | 'disabled';
  stores: EmployeeStore[];
  must_change_password: boolean;
  password_hash?: string;
  demo_password?: string;
}

interface MockToken {
  portal: 'buyer' | 'employee';
  subjectId: string;
  expiresAt: number;
  currentStoreId: string | null;
}

interface MockState {
  version: 1;
  buyers: MockBuyer[];
  employees: MockEmployee[];
  tokens: Record<string, MockToken>;
  recent_searches?: Record<string, string[]>;
}

const STORE_US: EmployeeStore = {
  id: 'store_us',
  name: 'SellerFlow US 旗舰店',
  code: 'US',
  site: '亚马逊美国站',
  currency: 'USD',
  timezone: 'America/Los_Angeles',
  authorization_status: 'active',
};

const STORE_DE: EmployeeStore = {
  id: 'store_de',
  name: 'SellerFlow DE 站点店',
  code: 'DE',
  site: '亚马逊德国站',
  currency: 'EUR',
  timezone: 'Europe/Berlin',
  authorization_status: 'active',
};

const STORE_UK_REVOKED: EmployeeStore = {
  id: 'store_uk',
  name: 'SellerFlow UK 站点店',
  code: 'UK',
  site: '亚马逊英国站',
  currency: 'GBP',
  timezone: 'Europe/London',
  authorization_status: 'revoked',
  revoked_at: '2026-11-15T00:00:00Z',
};

function createSeedState(): MockState {
  return {
    version: 1,
    buyers: [
      {
        id: 'buyer_lin_xiao',
        username: 'lin_xiao',
        email: 'lin.xiao@example.com',
        display_name: '林晓',
        status: 'active',
        demo_password: 'Seller2026',
      },
    ],
    employees: [
      {
        id: 'employee_zhang_qi',
        username: 'zhang_qi',
        email: 'zhang.qi@sellerflow.com',
        display_name: '张琦',
        role: 'operations',
        status: 'active',
        stores: [STORE_US, STORE_DE, STORE_UK_REVOKED],
        must_change_password: false,
        demo_password: 'Ops2026abc',
      },
      {
        id: 'employee_wang_min',
        username: 'wang_min',
        email: 'wang.min@sellerflow.com',
        display_name: '王敏',
        role: 'store_admin',
        status: 'active',
        stores: [STORE_US, { ...STORE_DE, authorization_status: 'revoked' }],
        must_change_password: false,
        demo_password: 'Ops2026abc',
      },
      {
        id: 'employee_chen_ke',
        username: 'chen_ke',
        email: 'chen.ke@sellerflow.com',
        display_name: '陈可',
        role: 'operations',
        status: 'active',
        stores: [STORE_US],
        must_change_password: true,
        demo_password: 'Ops2026abc',
      },
    ],
    tokens: {},
    recent_searches: {
      buyer_lin_xiao: [...MOCK_RECENT_SEARCHES],
    },
  };
}

let memoryState: MockState | null = null;

function loadState(): MockState {
  if (memoryState) return memoryState;
  try {
    const raw = localStorage.getItem(MOCK_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MockState>;
      if (parsed.version === 1 && Array.isArray(parsed.buyers)) {
        memoryState = {
          version: 1,
          buyers: parsed.buyers,
          employees: parsed.employees ?? [],
          tokens: parsed.tokens ?? {},
          recent_searches:
            parsed.recent_searches ?? {
              buyer_lin_xiao: [...MOCK_RECENT_SEARCHES],
            },
        };
        return memoryState;
      }
    }
  } catch {
    // 存储损坏时重建演示数据，不影响真实 API 模式。
  }
  memoryState = createSeedState();
  saveState(memoryState);
  return memoryState;
}

function saveState(state: MockState): void {
  memoryState = state;
  try {
    localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 存储不可用时保留内存态；刷新后恢复种子数据。
  }
}

function delay(ms = 450): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function newId(prefix: string): string {
  const random =
    typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${random}`;
}

async function hashPassword(password: string): Promise<string> {
  const bytes = new TextEncoder().encode(password);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

async function verifyPassword(
  record: { password_hash?: string; demo_password?: string },
  password: string,
): Promise<boolean> {
  if (record.password_hash) {
    return record.password_hash === (await hashPassword(password));
  }
  if (record.demo_password) {
    const matches = record.demo_password === password;
    if (matches) {
      record.password_hash = await hashPassword(password);
      delete record.demo_password;
    }
    return matches;
  }
  return false;
}

function createToken(
  state: MockState,
  portal: 'buyer' | 'employee',
  subjectId: string,
): { token: string; expiresAt: number } {
  const token = newId('mock_token');
  const lifetime = portal === 'buyer' ? MOCK_BUYER_IDLE_SECONDS : MOCK_SESSION_SECONDS;
  const expiresAt = Date.now() + lifetime * 1000;
  state.tokens[token] = {
    portal,
    subjectId,
    expiresAt,
    currentStoreId: null,
  };
  return { token, expiresAt };
}

function requireToken(
  state: MockState,
  portal: 'buyer' | 'employee',
  token: string | undefined,
): MockToken {
  if (!token) {
    throw new ApiError(401, 'AUTH_REQUIRED', '请先登录');
  }
  const session = state.tokens[token];
  if (!session || session.portal !== portal) {
    throw new ApiError(401, 'AUTH_INVALID', '登录状态已失效，请重新登录');
  }
  if (session.expiresAt <= Date.now()) {
    delete state.tokens[token];
    saveState(state);
    throw new ApiError(401, 'SESSION_EXPIRED', '登录已过期，请重新登录');
  }
  return session;
}

function buyerProfile(buyer: MockBuyer): BuyerProfile {
  return {
    id: buyer.id,
    username: buyer.username,
    display_name: buyer.display_name,
    email: buyer.email,
    role: 'buyer',
    status: buyer.status,
  };
}

function employeeProfile(
  employee: MockEmployee,
  currentStoreId: string | null,
): EmployeeProfile {
  return {
    id: employee.id,
    username: employee.username,
    display_name: employee.display_name,
    email: employee.email,
    role: employee.role,
    status: employee.status,
    stores: employee.stores.map((store) => ({ ...store })),
    current_store_id: currentStoreId,
    must_change_password: employee.must_change_password,
  };
}

function findBuyerByAccount(
  state: MockState,
  account: string,
): MockBuyer | undefined {
  const normalized = account.trim().toLowerCase();
  return state.buyers.find(
    (buyer) =>
      buyer.email.toLowerCase() === normalized ||
      buyer.username.toLowerCase() === normalized,
  );
}

function findEmployeeByAccount(
  state: MockState,
  account: string,
): MockEmployee | undefined {
  const normalized = account.trim().toLowerCase();
  return state.employees.find(
    (employee) =>
      employee.email.toLowerCase() === normalized ||
      employee.username.toLowerCase() === normalized,
  );
}

export async function mockBuyerRegister(
  payload: RegisterRequest,
): Promise<RegisterResult> {
  await delay();
  const errors: Record<string, string> = {};
  const usernameError = getUsernameError(payload.username);
  const emailError = getEmailError(payload.email);
  const passwordError = getPasswordError(payload.password);
  const confirmError = getConfirmPasswordError(
    payload.confirm_password,
    payload.password,
  );
  if (usernameError) errors.username = usernameError;
  if (emailError) errors.email = emailError;
  if (passwordError) errors.password = passwordError;
  if (confirmError) errors.confirm_password = confirmError;
  if (Object.keys(errors).length > 0) {
    throw new ApiError(422, 'VALIDATION_ERROR', '请检查填写内容', errors);
  }

  const state = loadState();
  const username = payload.username.trim();
  const email = payload.email.trim().toLowerCase();
  const duplicated = state.buyers.some(
    (buyer) =>
      buyer.username.toLowerCase() === username.toLowerCase() ||
      buyer.email.toLowerCase() === email,
  );
  if (duplicated) {
    throw new ApiError(409, 'STATE_CONFLICT', '用户名或邮箱已被注册');
  }

  const buyer: MockBuyer = {
    id: newId('buyer'),
    username,
    email,
    display_name: username,
    status: 'active',
    password_hash: await hashPassword(payload.password),
  };
  state.buyers.push(buyer);
  saveState(state);
  return { buyer_id: buyer.id, status: 'active' };
}

export async function mockBuyerLogin(
  payload: LoginRequest,
): Promise<LoginResult<BuyerProfile>> {
  await delay();
  const state = loadState();
  const buyer = findBuyerByAccount(state, payload.account);
  const valid = buyer ? await verifyPassword(buyer, payload.password) : false;
  if (!buyer || !valid) {
    throw new ApiError(401, 'AUTH_INVALID', '账号或密码错误');
  }
  if (buyer.status !== 'active') {
    throw new ApiError(403, 'FORBIDDEN', '该买家账号已停用，请联系平台运维');
  }
  saveState(state);
  const { token } = createToken(state, 'buyer', buyer.id);
  saveState(state);
  return {
    access_token: token,
    token_type: 'bearer',
    expires_in: MOCK_BUYER_IDLE_SECONDS,
    profile: buyerProfile(buyer),
  };
}

export async function mockBuyerLogout(token: string | undefined): Promise<null> {
  await delay(150);
  const state = loadState();
  if (token) {
    delete state.tokens[token];
    saveState(state);
  }
  return null;
}

export async function mockBuyerMe(
  token: string | undefined,
): Promise<BuyerProfile & { expires_in: number }> {
  await delay(180);
  const state = loadState();
  const session = requireToken(state, 'buyer', token);
  const buyer = state.buyers.find((item) => item.id === session.subjectId);
  if (!buyer) {
    delete state.tokens[token as string];
    saveState(state);
    throw new ApiError(401, 'AUTH_INVALID', '登录状态已失效，请重新登录');
  }
  return { ...buyerProfile(buyer), expires_in: (session.expiresAt - Date.now()) / 1000 };
}

export async function mockBuyerActivity(token: string, elapsedMs: number) {
  const state = loadState();
  const session = requireToken(state, 'buyer', token);
  const now = Date.now();
  session.expiresAt = Math.max(session.expiresAt, now + MOCK_BUYER_IDLE_SECONDS * 1000 - elapsedMs);
  saveState(state);
  return { expires_in: (session.expiresAt - now) / 1000 };
}

export async function mockEmployeeLogin(
  payload: LoginRequest,
): Promise<LoginResult<EmployeeProfile>> {
  await delay();
  const state = loadState();
  const employee = findEmployeeByAccount(state, payload.account);
  const valid = employee
    ? await verifyPassword(employee, payload.password)
    : false;
  if (!employee || !valid) {
    throw new ApiError(401, 'AUTH_INVALID', '员工账号或密码错误');
  }
  if (employee.status !== 'active') {
    throw new ApiError(403, 'FORBIDDEN', '账号已停用，请联系店铺管理员');
  }
  const activeStores = employee.stores.filter(
    (store) => store.authorization_status === 'active',
  );
  if (activeStores.length === 0) {
    throw new ApiError(
      403,
      'FORBIDDEN',
      '该员工账号没有有效店铺授权，请联系店铺管理员',
    );
  }
  saveState(state);
  const { token } = createToken(state, 'employee', employee.id);
  saveState(state);
  return {
    access_token: token,
    token_type: 'bearer',
    expires_in: MOCK_SESSION_SECONDS,
    profile: employeeProfile(employee, null),
  };
}

export async function mockEmployeeLogout(
  token: string | undefined,
): Promise<null> {
  await delay(150);
  const state = loadState();
  if (token) {
    delete state.tokens[token];
    saveState(state);
  }
  return null;
}

export async function mockEmployeeMe(
  token: string | undefined,
): Promise<EmployeeProfile> {
  await delay(180);
  const state = loadState();
  const session = requireToken(state, 'employee', token);
  const employee = state.employees.find(
    (item) => item.id === session.subjectId,
  );
  if (!employee) {
    delete state.tokens[token as string];
    saveState(state);
    throw new ApiError(401, 'AUTH_INVALID', '登录状态已失效，请重新登录');
  }

  const currentStoreIsActive = employee.stores.some(
    (store) =>
      store.id === session.currentStoreId &&
      store.authorization_status === 'active',
  );
  if (!currentStoreIsActive && session.currentStoreId !== null) {
    session.currentStoreId = null;
    saveState(state);
  }

  return employeeProfile(employee, session.currentStoreId);
}

export async function mockSelectStore(
  token: string | undefined,
  storeId: string,
): Promise<EmployeeProfile> {
  await delay();
  const state = loadState();
  const session = requireToken(state, 'employee', token);
  const employee = state.employees.find(
    (item) => item.id === session.subjectId,
  );
  if (!employee) {
    throw new ApiError(401, 'AUTH_INVALID', '登录状态已失效，请重新登录');
  }
  if (employee.must_change_password) {
    throw new ApiError(403, 'FORBIDDEN', '请先修改初始密码');
  }
  const store = employee.stores.find(
    (item) =>
      item.id === storeId && item.authorization_status === 'active',
  );
  if (!store) {
    throw new ApiError(403, 'FORBIDDEN', '无该店铺授权，不能进入');
  }
  session.currentStoreId = store.id;
  saveState(state);
  return employeeProfile(employee, session.currentStoreId);
}

export async function mockChangePassword(
  token: string | undefined,
  payload: ChangePasswordRequest,
): Promise<null> {
  await delay();
  const state = loadState();
  const session = requireToken(state, 'employee', token);
  const employee = state.employees.find(
    (item) => item.id === session.subjectId,
  );
  if (!employee) {
    throw new ApiError(401, 'AUTH_INVALID', '登录状态已失效，请重新登录');
  }
  const validOldPassword = await verifyPassword(
    employee,
    payload.old_password,
  );
  if (!validOldPassword) {
    throw new ApiError(401, 'AUTH_INVALID', '当前密码不正确', {
      fields: { old_password: '当前密码不正确' },
    });
  }
  const newPasswordError = getPasswordError(payload.new_password);
  if (newPasswordError) {
    throw new ApiError(422, 'VALIDATION_ERROR', newPasswordError);
  }
  if (payload.old_password === payload.new_password) {
    throw new ApiError(422, 'VALIDATION_ERROR', '新密码不能与当前密码相同');
  }
  employee.password_hash = await hashPassword(payload.new_password);
  delete employee.demo_password;
  employee.must_change_password = false;
  for (const [token, value] of Object.entries(state.tokens)) {
    if (value.portal === 'employee' && value.subjectId === employee.id) {
      delete state.tokens[token];
    }
  }
  saveState(state);
  return null;
}

export function requireMockBuyerId(token: string): string {
  const state = loadState();
  return requireToken(state, 'buyer', token).subjectId;
}

export async function mockBuyerHome(
  token: string | undefined,
  recentLimit = 8,
): Promise<BuyerHomeData> {
  await delay(420);
  const state = loadState();
  const session = requireToken(state, 'buyer', token);
  const recentSearches = state.recent_searches?.[session.subjectId] ?? [];
  return buildMockBuyerHome(recentSearches, recentLimit);
}

export async function mockClearBuyerRecentSearches(
  token: string | undefined,
): Promise<null> {
  await delay(220);
  const state = loadState();
  const session = requireToken(state, 'buyer', token);
  state.recent_searches = {
    ...(state.recent_searches ?? {}),
    [session.subjectId]: [],
  };
  saveState(state);
  return null;
}

export interface MockOpsContext {
  employeeId: string;
  displayName: string;
  role: EmployeeRole;
  store: EmployeeStore;
}

/** 供库存/采购 Mock 复用认证与店铺校验；不是公开生产 API。 */
export function getMockOpsContext(
  token: string | undefined,
): MockOpsContext {
  const state = loadState();
  const session = requireToken(state, 'employee', token);
  const employee = state.employees.find(
    (item) => item.id === session.subjectId,
  );
  if (!employee) {
    throw new ApiError(401, 'AUTH_INVALID', '登录状态已失效，请重新登录');
  }
  if (!session.currentStoreId) {
    throw new ApiError(403, 'FORBIDDEN', '请先选择授权店铺');
  }
  const store = employee.stores.find(
    (item) =>
      item.id === session.currentStoreId &&
      item.authorization_status === 'active',
  );
  if (!store) {
    throw new ApiError(403, 'FORBIDDEN', '当前店铺授权已失效，请重新选择');
  }
  return {
    employeeId: employee.id,
    displayName: employee.display_name,
    role: employee.role,
    store,
  };
}

export function mockAssigneesForStore(storeId: string) {
  return loadState().employees.filter((employee) => employee.status === 'active' &&
    employee.role === 'operations' && employee.stores.some((store) => store.id === storeId &&
      store.authorization_status === 'active')).map((employee) => ({
    id: employee.id, display_name: employee.display_name, eligible: true,
  }));
}

export async function mockOpsWorkbench(
  token: string | undefined,
): Promise<WorkbenchData> {
  await delay(480);
  const state = loadState();
  const session = requireToken(state, 'employee', token);
  const employee = state.employees.find(
    (item) => item.id === session.subjectId,
  );
  if (!employee) {
    throw new ApiError(401, 'AUTH_INVALID', '登录状态已失效，请重新登录');
  }
  if (employee.role !== 'operations') {
    throw new ApiError(403, 'FORBIDDEN', '运营工作台仅向运营开放。');
  }
  if (!session.currentStoreId) {
    throw new ApiError(403, 'FORBIDDEN', '请先选择授权店铺');
  }
  const store = employee.stores.find(
    (item) =>
      item.id === session.currentStoreId &&
      item.authorization_status === 'active',
  );
  if (!store) {
    throw new ApiError(403, 'FORBIDDEN', '当前店铺授权已失效，请重新选择');
  }
  return buildMockWorkbench(store.code);
}
