import { Alert, Button } from 'antd';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, isMockMode } from '../../api/client';
import { newIdempotencyKey } from '../../api/idempotency';
import { StateFeedback } from '../../components/StateFeedback';
import { describeLogisticsError } from './logisticsUtils';

type QueryState<T> = { data?: T; loading: boolean; denied?: boolean; error?: string };

export function useLogisticsQuery<T>(fetchData: () => Promise<T>, pollInterval?: number) {
  const [state, setState] = useState<QueryState<T> & { source?: () => Promise<T> }>({ loading: true });
  const request = useRef(0);
  const refresh = useCallback(async (quiet = false) => {
    const id = ++request.current;
    if (!quiet) {
      setState((previous) => ({ data: previous.source === fetchData ? previous.data : undefined, loading: true, source: fetchData }));
    }
    try {
      const data = await fetchData();
      if (request.current !== id) return false;
      setState({ loading: false, data, source: fetchData });
      return true;
    } catch (error) {
      if (request.current === id) {
        const denied = error instanceof ApiError && error.status === 403;
        setState((previous) => quiet && !denied && previous.source === fetchData && previous.data !== undefined
          ? { ...previous, loading: false }
          : { loading: false, source: fetchData, denied, error: describeLogisticsError(error) });
      }
      return false;
    }
  }, [fetchData]);
  useEffect(() => {
    void refresh();
    return () => { request.current += 1; };
  }, [refresh]);
  useEffect(() => {
    if (!pollInterval) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh(true);
    }, pollInterval);
    return () => window.clearInterval(timer);
  }, [pollInterval, refresh]);
  return state.source === fetchData ? { ...state, refresh } : { loading: true, refresh, data: undefined, error: undefined };
}

export function LogisticsFeedback({ query, title }: {
  query: Pick<QueryState<unknown>, 'loading' | 'denied' | 'error'> & { refresh: () => Promise<boolean> };
  title: string;
}) {
  return <StateFeedback compact kind={query.loading ? 'loading' : query.denied ? 'denied' : 'error'}
    title={query.loading ? `正在加载${title}` : query.denied ? `无权查看${title}` : `${title}加载失败`}
    description={query.error}
    action={!query.loading && !query.denied ? <Button onClick={() => void query.refresh()}>重新加载</Button> : undefined} />;
}

export function LogisticsCard({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return <section className="card sf-logistics-card">
    <div className="card-head row-between wrap"><b>{title}</b>{extra}</div>
    <div className="card-body">{children}</div>
  </section>;
}

interface PendingWrite<T> { key: string; payload: T }

function readPending<T>(key: string): PendingWrite<T> | null {
  try {
    const entry = JSON.parse(sessionStorage.getItem(key) ?? 'null') as PendingWrite<T> | null;
    return entry && typeof entry.key === 'string' && entry.payload ? entry : null;
  } catch {
    return null;
  }
}

export function useLogisticsWrite<T, R>(
  scope: string,
  send: (payload: T, key: string) => Promise<R>,
  refresh: () => Promise<boolean>,
  operation = 'logistics',
  describeError = describeLogisticsError,
) {
  const storageKey = `sf.${operation}.pending.${isMockMode ? 'demo' : 'api'}.${scope}`;
  const [pending, setPending] = useState(() => readPending<T>(storageKey));
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function run(attempt: PendingWrite<T>) {
    if (inFlight.current) return undefined;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setChecked(false);
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(attempt));
    } catch {
      // 当前页面仍保留本次请求信息。
    }
    try {
      const result = await send(attempt.payload, attempt.key);
      clearPending();
      return mounted.current ? result : undefined;
    } catch (cause) {
      if (!(cause instanceof ApiError) || cause.status === 0 || cause.status === 401 || cause.status >= 500 ||
          cause.code === 'INVALID_RESPONSE' || cause.code === 'RESULT_UNKNOWN') {
        setPending(attempt);
        setError('服务端处理结果未知。请先刷新核对记录，再使用原请求核对，避免重复登记。');
      } else {
        clearPending();
        setError(describeError(cause));
        if (cause.status === 409 || cause.status === 403) await refresh();
      }
      return undefined;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function clearPending() {
    setPending(null);
    try { sessionStorage.removeItem(storageKey); } catch { /* 页面内状态已清除 */ }
  }

  return {
    busy, pending, checked, error, setError, clearPending,
    submit: (payload: T) => pending ? undefined : run({ payload, key: newIdempotencyKey(operation) }),
    replay: () => pending && checked ? run(pending) : undefined,
    check: async () => setChecked(await refresh()),
  };
}

export function PendingLogisticsWrite({
  busy, checked, check, replay,
  title = '登记结果待核对',
  description = '刷新后检查业务记录。如仍需核对，系统将按原参数和原幂等键再次请求。',
}: {
  busy: boolean; checked: boolean; check: () => Promise<void>; replay: () => void;
  title?: string; description?: string;
}) {
  const [refreshing, setRefreshing] = useState(false);
  return <Alert className="mb14" type="warning" showIcon title={title}
    description={description}
    action={<div className="row gap8 wrap">
      <Button size="small" disabled={busy} loading={refreshing} onClick={async () => {
        setRefreshing(true);
        try { await check(); } finally { setRefreshing(false); }
      }}>刷新核对</Button>
      <Button size="small" type="primary" disabled={!checked || refreshing} loading={busy} onClick={replay}>用原请求核对</Button>
    </div>} />;
}
