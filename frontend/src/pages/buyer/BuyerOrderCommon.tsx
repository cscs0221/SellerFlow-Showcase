import { Alert, Button } from 'antd';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, isMockMode } from '../../api/client';
import { newIdempotencyKey } from '../../api/idempotency';
import { StateFeedback } from '../../components/StateFeedback';
import { isUnknownStatus, labelOf, orderReadError } from './buyerOrderUtils';
import { formatQueryTime } from './buyerHomeUtils';

type ResourceState<T> = {
  data?: T; loading: boolean; denied?: boolean; error?: string;
  request?: (signal: AbortSignal) => Promise<T>;
};

export function useBuyerOrderResource<T>(request: (signal: AbortSignal) => Promise<T>, listLabel?: string) {
  const controller = useRef<AbortController | undefined>(undefined);
  const [state, setState] = useState<ResourceState<T>>({ loading: true });
  const refresh = useCallback(async () => {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    setState((previous) => ({ request, loading: true, data: previous.request === request ? previous.data : undefined }));
    try {
      const data = await request(next.signal);
      if (next.signal.aborted) return undefined;
      setState({ request, data, loading: false });
      return data;
    } catch (cause) {
      if (!next.signal.aborted) {
        const failure = orderReadError(cause, listLabel);
        setState({ request, denied: failure.denied, error: failure.text, loading: false });
      }
      return undefined;
    }
  }, [request, listLabel]);
  useEffect(() => {
    void refresh();
    return () => controller.current?.abort();
  }, [refresh]);
  return { ...(state.request === request ? state : { loading: true } as ResourceState<T>), refresh };
}

export function BuyerOrderFeedback({ resource, label }: {
  resource: { loading: boolean; denied?: boolean; error?: string; refresh: () => Promise<unknown> };
  label: string;
}) {
  return <div className="card"><StateFeedback kind={resource.loading ? 'loading' : resource.denied ? 'denied' : 'error'}
    title={resource.loading ? `正在加载${label}` : resource.denied ? '无法访问此记录' : `${label}加载失败`}
    description={resource.error} action={resource.error && !resource.denied ? <Button onClick={() => void resource.refresh()}>重试</Button> : undefined} /></div>;
}

export function OrderStatus({ value, labels }: { value?: string; labels: Record<string, string> }) {
  const tone = isUnknownStatus(value) || value === 'waiting_buyer' ? 'warn'
    : value === 'succeeded' || value === 'completed' || value === 'resolved' ? 'ok'
      : value === 'failed' ? 'bad' : value ? 'info' : 'gray';
  return <span className={`tag ${tone}`}>{labelOf(labels, value)}</span>;
}

export function RecordSource({ source, simulated, label = '演示' }: { source?: string; simulated?: boolean; label?: string }) {
  const displayed = simulated || ['demo', 'simulated', 'mock'].includes(source ?? '') ? label : source;
  return displayed ? <span className="tag gray">{displayed}</span> : null;
}

export function OrderTimestamp({ time }: { time?: string }) {
  return <>{time ? formatQueryTime(time) : '时间未返回'}</>;
}

export function OrderSection({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return <section className="card sf-buyer-order-section">
    <div className="card-head row-between wrap"><b>{title}</b>{extra}</div>
    <div className="card-body">{children}</div>
  </section>;
}

type Attempt<T> = { key: string; payload: T };

function loadAttempt<T>(storageKey: string): Attempt<T> | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as Attempt<T> | null;
    return value?.key && value.payload ? value : undefined;
  } catch { return undefined; }
}

export function useBuyerCaseAction<T, R>(scope: string, send: (payload: T, key: string) => Promise<R>,
  onAccepted: (result: R) => void) {
  const storageKey = `sf.buyer-case.${isMockMode ? 'demo' : 'api'}.${scope}`;
  const [pending, setPending] = useState(() => loadAttempt<T>(storageKey));
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cause, setCause] = useState<ApiError>();
  const active = useRef(false);
  const running = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  function retain(attempt: Attempt<T> | undefined) {
    try {
      if (attempt) sessionStorage.setItem(storageKey, JSON.stringify(attempt));
      else sessionStorage.removeItem(storageKey);
    } catch { /* the active page still holds the attempt */ }
  }

  async function run(attempt: Attempt<T>) {
    if (running.current) return;
    running.current = true;
    setSaving(true);
    setChecked(false);
    setCause(undefined);
    retain(attempt);
    try {
      const result = await send(attempt.payload, attempt.key);
      retain(undefined);
      if (active.current) { setPending(undefined); onAccepted(result); }
    } catch (error) {
      const known = error instanceof ApiError && error.status > 0 && error.status < 500 &&
        !['INVALID_RESPONSE', 'RESULT_UNKNOWN'].includes(error.code);
      if (known) {
        retain(undefined);
        if (active.current) { setPending(undefined); setCause(error); }
      } else if (active.current) setPending(attempt);
    } finally {
      running.current = false;
      if (active.current) setSaving(false);
    }
  }

  return {
    pending, saving, cause, checked, setChecked,
    clearError: () => setCause(undefined),
    send: (payload: T) => pending ? undefined : run({ payload, key: newIdempotencyKey('buyer-case') }),
    replay: () => pending && checked ? run(pending) : undefined,
  };
}

export function PendingBuyerAction({ checked, saving, verify, replay, children }: {
  checked: boolean; saving: boolean; verify: () => Promise<void>; replay: () => void; children?: ReactNode;
}) {
  const [checking, setChecking] = useState(false);
  return <Alert className="mb14" type="warning" showIcon title="提交结果待核对"
    description={<>暂未收到完整回执。请先查阅最新记录。需要重试时，会使用原提交内容和请求编号。{children}</>}
    action={<div className="row gap8 wrap">
      <Button size="small" disabled={saving} loading={checking} onClick={async () => {
        setChecking(true);
        try { await verify(); } finally { setChecking(false); }
      }}>刷新核对</Button>
      <Button size="small" type="primary" disabled={!checked || checking} loading={saving} onClick={replay}>核对原请求</Button>
    </div>} />;
}
