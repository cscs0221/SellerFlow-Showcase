import { formatTimezone } from './workbenchUtils';
import {
  ArrowRightOutlined,
  LockOutlined,
  ReloadOutlined,
  ShopOutlined,
} from '@ant-design/icons';
import { App as AntdApp, Button } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ApiError } from '../../api/client';
import type { EmployeeStore } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import {
  defaultOpsPath,
  getActiveStores,
  getCurrentStore,
  ROLE_LABELS,
  safeOpsReturnTo,
} from '../../auth/permissions';
import { AuthAlert } from '../../components/AuthAlert';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';

type LoadStatus = 'loading' | 'ready' | 'error';

function formatDate(value?: string): string {
  if (!value) return '时间未返回';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('zh-CN');
}

export function OpsStoresPage() {
  const {
    employee,
    refreshEmployee,
    selectEmployeeStore,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { message } = AntdApp.useApp();
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [loadError, setLoadError] = useState('');
  const [selectingId, setSelectingId] = useState<string | null>(null);
  const [selectError, setSelectError] = useState('');
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setStatus('loading');
    setLoadError('');
    setSelectError('');
    try {
      await refreshEmployee();
      if (requestRef.current !== requestId) return;
      setStatus('ready');
    } catch (error) {
      if (requestRef.current !== requestId) return;
      if (error instanceof ApiError && error.status === 401) return;
      setLoadError(
        error instanceof ApiError
          ? error.message
          : '店铺授权加载失败，请稍后重试',
      );
      setStatus('error');
    }
  }, [refreshEmployee]);

  useEffect(() => {
    void load();
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  if (!employee) return null;

  const profile = employee.profile;
  const activeStores = getActiveStores(profile);
  const revokedStores = profile.stores.filter(
    (store) => store.authorization_status === 'revoked',
  );
  const currentStore = getCurrentStore(profile);
  const roleLabel = ROLE_LABELS[profile.role];
  const displayName = profile.display_name || profile.username;
  const state = location.state as { returnTo?: unknown } | null;
  const returnTo =
    typeof state?.returnTo === 'string' ? state.returnTo : undefined;

  const enterStore = async (store: EmployeeStore) => {
    if (selectingId) return;
    setSelectingId(store.id);
    setSelectError('');
    try {
      const updatedProfile = await selectEmployeeStore(store.id);
      const target =
        safeOpsReturnTo(updatedProfile.role, returnTo) ??
        defaultOpsPath(updatedProfile.role, true);
      message.success(`已进入 ${store.name}`);
      navigate(target, { replace: true });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return;
      setSelectError(
        error instanceof ApiError
          ? error.message
          : '进入店铺失败，请稍后重试',
      );
    } finally {
      setSelectingId(null);
    }
  };

  const description = `${displayName}，你在 ${activeStores.length} 个店铺有有效授权。店铺是权限与数据边界；进入后只能访问该店铺数据，角色固定，不提供身份切换。`;

  return (
    <PageContainer
      title="选择店铺"
      description={description}
      actions={
        <>
          <Button
            icon={<ReloadOutlined />}
            onClick={() => void load()}
            loading={status === 'loading'}
            disabled={Boolean(selectingId)}
          >
            刷新授权
          </Button>
        </>
      }
    >
      {status === 'loading' ? (
        <div className="card">
          <StateFeedback
            kind="loading"
            title="正在获取店铺授权"
            description="正在向服务端重新校验当前员工账号的店铺范围。"
          />
        </div>
      ) : status === 'error' ? (
        <div className="card">
          <StateFeedback
            kind="error"
            title="店铺授权加载失败"
            description={`${loadError}。页面不会默认进入任何店铺。`}
            action={
              <Button type="primary" onClick={() => void load()}>
                重新加载
              </Button>
            }
          />
        </div>
      ) : (
        <>
          {selectError ? (
            <div className="sf-store-error">
              <AuthAlert
                tone="bad"
                title="未能进入店铺"
                description={selectError}
              />
            </div>
          ) : null}

          {activeStores.length === 0 ? (
            <div className="card">
              <StateFeedback
                kind="empty"
                title="暂无有效店铺授权"
                description="员工账号至少需要在一个店铺有有效授权才能进入运营端。请联系店铺管理员授权后再试。"
                action={
                  <Button icon={<ReloadOutlined />} onClick={() => void load()}>
                    重新检查授权
                  </Button>
                }
              />
            </div>
          ) : (
            <div className="sf-store-grid">
              {activeStores.map((store) => {
                const isCurrent = currentStore?.id === store.id;
                return (
                  <article className="card sf-store-card" key={store.id}>
                    <div className="card-body">
                      <div className="row-between sf-store-head">
                        <div className="row gap10 sf-store-identity">
                          <div className="sb-logo sf-store-logo" aria-hidden="true">
                            <ShopOutlined />
                          </div>
                          <div>
                            <div className="f13 strong">{store.name}</div>
                            <div className="f11 dim">
                              {store.code}
                              {store.site ? ` · ${store.site}` : ''}
                            </div>
                          </div>
                        </div>
                        <div className="row gap6 wrap">
                          {isCurrent ? (
                            <span className="tag ok">当前店铺</span>
                          ) : null}
                          <span className="tag brand">{roleLabel}</span>
                        </div>
                      </div>

                      <div className="sf-store-meta">
                        <div>
                          <span>币种</span>
                          <b>{store.currency || '接口未返回'}</b>
                        </div>
                        <div>
                          <span>时区</span>
                          <b title={store.timezone}>{formatTimezone(store.timezone ?? undefined)}</b>
                        </div>
                        <div>
                          <span>授权状态</span>
                          <b>有效</b>
                        </div>
                      </div>

                      <div className="alert neutral sf-store-scope">
                        <ShopOutlined />
                        <div>
                          <b>进入后的授权范围</b>
                          <div className="sf-page-note-desc">
                            {profile.role === 'store_admin'
                              ? '员工与权限、店铺规则、经营与安全监控、AI 建议；不进入日常运营。'
                              : '补货、采购确认、物流、客服与售后、商品内容。'}
                          </div>
                        </div>
                      </div>

                      <div className="sf-store-actions">
                        <Button
                          type="primary"
                          loading={selectingId === store.id}
                          disabled={
                            Boolean(selectingId) &&
                            selectingId !== store.id
                          }
                          onClick={() => void enterStore(store)}
                        >
                          {profile.role === 'store_admin'
                            ? '进入治理'
                            : '进入店铺'}
                          <ArrowRightOutlined />
                        </Button>
                        <span className="f11 dim">
                          进入时会由服务端重新校验授权
                        </span>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {revokedStores.length > 0 ? (
            <section className="sf-store-section">
              <div className="sf-section-head">
                <div>
                  <div className="section-t">已撤销授权</div>
                  <div className="section-sub">
                    以下店铺不可进入，也不展示任何经营数据。
                  </div>
                </div>
                <span className="tag gray">{revokedStores.length} 个</span>
              </div>
              <div className="sf-store-grid">
                {revokedStores.map((store) => (
                  <article
                    className="card sf-store-card is-revoked"
                    key={store.id}
                  >
                    <div className="card-body">
                      <div className="row-between sf-store-head">
                        <div className="row gap10 sf-store-identity">
                          <div className="sb-logo sf-store-logo muted" aria-hidden="true">
                            <ShopOutlined />
                          </div>
                          <div>
                            <div className="f13 strong">{store.name}</div>
                            <div className="f11 dim">
                              {store.code}
                              {store.site ? ` · ${store.site}` : ''}
                            </div>
                          </div>
                        </div>
                        <span className="tag gray">未授权</span>
                      </div>
                      <div className="alert neutral sf-store-scope">
                        <LockOutlined />
                        <div>
                          <b>该店铺授权已撤销</b>
                          <div className="sf-page-note-desc">
                            {store.revoked_at
                              ? `撤销时间：${formatDate(store.revoked_at)}。`
                              : '撤销时间未返回。'}
                            撤销后不能查看该店铺任何数据，也不能通过修改链接进入。
                          </div>
                        </div>
                      </div>
                      <div className="sf-store-actions">
                        <Button disabled>无权进入</Button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          ) : null}

          <div className="card flat sf-store-guide">
            <div className="card-body grid g3">
              <div>
                <div className="f12 strong mb4">为什么需要选店铺</div>
                <div className="f11 dim sf-line-height">
                  店铺是权限与数据边界。员工账号只有一个固定角色，可被授权多个店铺；进入不同店铺不会改变角色。
                </div>
              </div>
              <div>
                <div className="f12 strong mb4">角色与权限</div>
                <div className="f11 dim sf-line-height">
                  运营负责日常补货、采购确认、物流、客服与售后；店铺管理员负责员工权限、店铺规则、经营与安全监控。
                </div>
              </div>
              <div>
                <div className="f12 strong mb4">只切换店铺</div>
                <div className="f11 dim sf-line-height">
                  每次进入店铺都会重新校验授权；页面不提供角色切换，也不会保留上一店铺的业务数据。
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </PageContainer>
  );
}
