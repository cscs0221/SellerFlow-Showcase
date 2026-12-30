import { App as AntdApp } from 'antd';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { buyerAuthApi, employeeAuthApi } from '../api/auth';
import { ApiError, subscribeUnauthorized } from '../api/client';
import type {
  BuyerProfile,
  EmployeeProfile,
  LoginRequest,
  Portal,
  RegisterRequest,
} from '../api/types';
import {
  isSessionExpired,
  loadSession,
  removeSession,
  saveSession,
  sessionStorageKey,
  toExpiresAt,
  type StoredSession,
} from './session';
import { markSessionExpired } from './notices';
import { getFieldErrors } from './authErrors';

export interface BuyerSession extends StoredSession {
  profile: BuyerProfile;
}

export interface EmployeeSession extends StoredSession {
  profile: EmployeeProfile;
}

interface AuthContextValue {
  restoring: boolean;
  buyer: BuyerSession | null;
  employee: EmployeeSession | null;
  loginBuyer: (payload: LoginRequest) => Promise<BuyerProfile>;
  registerBuyer: (payload: RegisterRequest) => Promise<void>;
  logoutBuyer: () => Promise<void>;
  loginEmployee: (payload: LoginRequest) => Promise<EmployeeProfile>;
  logoutEmployee: () => Promise<void>;
  selectEmployeeStore: (storeId: string) => Promise<EmployeeProfile>;
  refreshEmployee: () => Promise<EmployeeProfile>;
  changeEmployeePassword: (
    oldPassword: string,
    newPassword: string,
  ) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const { message } = AntdApp.useApp();
  const [restoring, setRestoring] = useState(true);
  const [buyer, setBuyer] = useState<BuyerSession | null>(null);
  const [employee, setEmployee] = useState<EmployeeSession | null>(null);
  const buyerRef = useRef<BuyerSession | null>(null);
  const employeeRef = useRef<EmployeeSession | null>(null);
  const messageRef = useRef(message);
  messageRef.current = message;

  const applyBuyer = useCallback((session: BuyerSession | null) => {
    buyerRef.current = session;
    setBuyer(session);
    if (session) saveSession('buyer', session);
    else removeSession('buyer');
  }, []);

  const applyEmployee = useCallback((session: EmployeeSession | null) => {
    employeeRef.current = session;
    setEmployee(session);
    if (session) saveSession('employee', session);
    else removeSession('employee');
  }, []);

  const expireSession = useCallback(
    (portal: Portal, token: string) => {
      const current = portal === 'buyer' ? buyerRef.current : employeeRef.current;
      if (current?.token !== token) return;

      markSessionExpired(portal);
      if (portal === 'buyer') applyBuyer(null);
      else applyEmployee(null);

      const label = portal === 'buyer' ? '买家账号' : '员工账号';
      messageRef.current.warning(`${label}登录已过期，请重新登录`);
    },
    [applyBuyer, applyEmployee],
  );

  useEffect(() => {
    let cancelled = false;

    async function restoreBuyer() {
      const stored = loadSession('buyer');
      if (!stored) return;
      if (isSessionExpired(stored.expiresAt)) {
        removeSession('buyer');
        markSessionExpired('buyer');
        return;
      }
      try {
        const { expires_in, ...profile } = await buyerAuthApi.me(stored.token);
        if (cancelled) return;
        if (profile.status !== 'active') {
          removeSession('buyer');
          markSessionExpired('buyer');
          return;
        }
        applyBuyer({ ...stored, expiresAt: toExpiresAt(expires_in), profile });
      } catch (error) {
        if (!cancelled && error instanceof ApiError && error.status === 401) {
          removeSession('buyer');
          markSessionExpired('buyer');
        }
      }
    }

    async function restoreEmployee() {
      const stored = loadSession('employee');
      if (!stored) return;
      if (isSessionExpired(stored.expiresAt)) {
        removeSession('employee');
        markSessionExpired('employee');
        return;
      }
      try {
        const profile = await employeeAuthApi.me(stored.token);
        if (cancelled) return;
        if (profile.status !== 'active') {
          removeSession('employee');
          markSessionExpired('employee');
          return;
        }
        const session = { ...stored, profile };
        employeeRef.current = session;
        setEmployee(session);
      } catch (error) {
        if (!cancelled && error instanceof ApiError && error.status === 401) {
          removeSession('employee');
          markSessionExpired('employee');
        }
      }
    }

    void Promise.all([restoreBuyer(), restoreEmployee()]).finally(() => {
      if (!cancelled) setRestoring(false);
    });

    return () => {
      cancelled = true;
    };
  }, [applyBuyer]);

  useEffect(() => subscribeUnauthorized(expireSession), [expireSession]);

  useEffect(() => {
    const expirations = [
      buyerRef.current?.expiresAt,
      employeeRef.current?.expiresAt,
    ].filter((value): value is number => typeof value === 'number');
    if (expirations.length === 0) return;

    const nextExpiry = Math.min(...expirations);
    const delay = Math.max(0, nextExpiry - Date.now() + 200);
    const timeoutId = window.setTimeout(() => {
      const now = Date.now();
      const activeBuyer = buyerRef.current;
      const activeEmployee = employeeRef.current;
      if (activeBuyer && isSessionExpired(activeBuyer.expiresAt, now)) {
        expireSession('buyer', activeBuyer.token);
      }
      if (activeEmployee && isSessionExpired(activeEmployee.expiresAt, now)) {
        expireSession('employee', activeEmployee.token);
      }
    }, Math.min(delay, 2_147_483_647));

    return () => window.clearTimeout(timeoutId);
  }, [buyer?.expiresAt, employee?.expiresAt, expireSession]);

  const buyerToken = buyer?.token;
  useEffect(() => {
    if (!buyerToken) return;
    const interval = 10_000;
    const eventTypes = ['pointerdown', 'keydown', 'wheel', 'touchmove'] as const;
    let latestInteraction: number | undefined;
    let lastSent = -Infinity;
    let pending = false;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function schedule() {
      if (stopped || pending || timer !== undefined || latestInteraction === undefined) return;
      timer = setTimeout(send, Math.max(0, lastSent + interval - performance.now()));
    }

    function send() {
      timer = undefined;
      const interaction = latestInteraction;
      latestInteraction = undefined;
      if (stopped || interaction === undefined || !buyerToken || buyerRef.current?.token !== buyerToken) return;
      const now = performance.now();
      const elapsed = Math.floor(now - interaction);
      if (elapsed >= 30 * 60_000) return;
      lastSent = now;
      pending = true;
      void buyerAuthApi.activity(buyerToken, elapsed).then(({ expires_in }) => {
        const current = buyerRef.current;
        const deadline = toExpiresAt(expires_in);
        if (!stopped && current?.token === buyerToken && Number.isFinite(deadline) && deadline > current.expiresAt) {
          applyBuyer({ ...current, expiresAt: deadline });
        }
      }).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 401) expireSession('buyer', buyerToken);
      }).finally(() => {
        pending = false;
        schedule();
      });
    }

    function onInteraction(event: Event) {
      if (!event.isTrusted || document.visibilityState === 'hidden' ||
        !window.location.pathname.startsWith('/buyer/')) return;
      latestInteraction = performance.now();
      schedule();
    }

    function onStorage(event: StorageEvent) {
      if (event.key !== sessionStorageKey('buyer')) return;
      const current = buyerRef.current;
      const stored = loadSession('buyer');
      if (!current || !stored || current.token !== buyerToken || stored.token !== buyerToken || stored.expiresAt <= current.expiresAt) return;
      const session = { ...current, expiresAt: stored.expiresAt };
      buyerRef.current = session;
      setBuyer(session);
    }

    for (const eventType of eventTypes) window.addEventListener(eventType, onInteraction, { capture: true, passive: true });
    window.addEventListener('storage', onStorage);
    return () => {
      stopped = true;
      clearTimeout(timer);
      for (const eventType of eventTypes) window.removeEventListener(eventType, onInteraction, true);
      window.removeEventListener('storage', onStorage);
    };
  }, [buyerToken, applyBuyer, expireSession]);

  const loginBuyer = useCallback(
    async (payload: LoginRequest): Promise<BuyerProfile> => {
      const result = await buyerAuthApi.login(payload);
      const session: BuyerSession = {
        token: result.access_token,
        expiresAt: toExpiresAt(result.expires_in),
        profile: result.profile,
      };
      applyBuyer(session);
      return result.profile;
    },
    [applyBuyer],
  );

  const registerBuyer = useCallback(async (payload: RegisterRequest) => {
    await buyerAuthApi.register(payload);
  }, []);

  const logoutBuyer = useCallback(async () => {
    const current = buyerRef.current;
    if (!current) return;
    try {
      await buyerAuthApi.logout(current.token);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
    }
    if (buyerRef.current?.token === current.token) applyBuyer(null);
  }, [applyBuyer]);

  const loginEmployee = useCallback(
    async (payload: LoginRequest): Promise<EmployeeProfile> => {
      const result = await employeeAuthApi.login(payload);
      const session: EmployeeSession = {
        token: result.access_token,
        expiresAt: toExpiresAt(result.expires_in),
        profile: result.profile,
      };
      applyEmployee(session);
      return result.profile;
    },
    [applyEmployee],
  );

  const logoutEmployee = useCallback(async () => {
    const current = employeeRef.current;
    if (!current) return;
    try {
      await employeeAuthApi.logout(current.token);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
    }
    if (employeeRef.current?.token === current.token) applyEmployee(null);
  }, [applyEmployee]);

  const selectEmployeeStore = useCallback(
    async (storeId: string): Promise<EmployeeProfile> => {
      const current = employeeRef.current;
      if (!current) {
        throw new ApiError(401, 'AUTH_REQUIRED', '请先登录员工账号');
      }
      try {
        const profile = await employeeAuthApi.selectStore(
          current.token,
          storeId,
        );
        if (employeeRef.current?.token !== current.token) {
          throw new ApiError(401, 'AUTH_INVALID', '员工登录已变化，请重试');
        }
        applyEmployee({ ...current, profile });
        return profile;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          expireSession('employee', current.token);
        }
        throw error;
      }
    },
    [applyEmployee, expireSession],
  );

  const refreshEmployee = useCallback(async (): Promise<EmployeeProfile> => {
    const current = employeeRef.current;
    if (!current) {
      throw new ApiError(401, 'AUTH_REQUIRED', '请先登录员工账号');
    }
    try {
      const profile = await employeeAuthApi.me(current.token);
      // 店铺切换回执可能早于排队中的资料刷新返回。
      if (employeeRef.current !== current) {
        if (employeeRef.current?.token === current.token) return employeeRef.current.profile;
        throw new ApiError(401, 'AUTH_INVALID', '员工登录已变化，请重试');
      }
      applyEmployee({ ...current, profile });
      return profile;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        expireSession('employee', current.token);
      }
      throw error;
    }
  }, [applyEmployee, expireSession]);

  const changeEmployeePassword = useCallback(
    async (oldPassword: string, newPassword: string): Promise<void> => {
      const current = employeeRef.current;
      if (!current) {
        throw new ApiError(401, 'AUTH_REQUIRED', '请先登录员工账号');
      }
      try {
        await employeeAuthApi.changePassword(current.token, {
          old_password: oldPassword,
          new_password: newPassword,
        });
      } catch (error) {
        if (error instanceof ApiError && error.status === 401 &&
            !getFieldErrors(error, ['old_password']).old_password) {
          expireSession('employee', current.token);
        }
        throw error;
      }
      if (employeeRef.current?.token === current.token) applyEmployee(null);
    },
    [applyEmployee, expireSession],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      restoring,
      buyer,
      employee,
      loginBuyer,
      registerBuyer,
      logoutBuyer,
      loginEmployee,
      logoutEmployee,
      selectEmployeeStore,
      refreshEmployee,
      changeEmployeePassword,
    }),
    [
      restoring,
      buyer,
      employee,
      loginBuyer,
      registerBuyer,
      logoutBuyer,
      loginEmployee,
      logoutEmployee,
      selectEmployeeStore,
      refreshEmployee,
      changeEmployeePassword,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth 必须在 AuthProvider 内使用');
  }
  return context;
}
