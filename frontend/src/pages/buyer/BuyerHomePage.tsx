import { deliveryRegionName, useDeliveryAddress } from './BuyerDeliveryAddress';
import {
  ArrowRightOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  ReloadOutlined,
  RobotOutlined,
  ShoppingCartOutlined,
} from '@ant-design/icons';
import {
  App as AntdApp,
  Button,
  Popconfirm,
  Skeleton,
} from 'antd';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { isMockMode, ApiError } from '../../api/client';
import { buyerHomeApi } from '../../api/home';
import type {
  BuyerHomeData,
} from '../../api/homeTypes';
import { useAuth } from '../../auth/AuthContext';
import { getBuyerPageMeta } from '../../config/nav';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { ProductCard } from './BuyerCatalogCard';
import { BuyerSearchForm } from './BuyerSearchForm';
import {
  buildBuyerSearchUrl,
  formatQueryTime,
} from './buyerHomeUtils';

interface HomeError {
  title: string;
  description: string;
}

function BuyerHomeSkeleton() {
  return (
    <div className="sf-buyer-home-skeleton" aria-busy="true" aria-live="polite">
      <div className="card">
        <div className="card-body">
          <Skeleton active paragraph={{ rows: 2 }} title={false} />
        </div>
      </div>
      <div className="grid g3">
        {[0, 1, 2].map((item) => (
          <div className="card" key={item}>
            <div className="card-body">
              <Skeleton active paragraph={{ rows: 2 }} />
            </div>
          </div>
        ))}
      </div>
      <div className="card">
        <div className="card-body">
          <Skeleton active paragraph={{ rows: 6 }} />
        </div>
      </div>
    </div>
  );
}

export function BuyerHomePage() {
  const { selected, browseCountry } = useDeliveryAddress();
  return <BuyerHomeContent key={selected?.id ?? browseCountry ?? 'catalog'} />;
}

function BuyerHomeContent() {
  const { selected, browseCountry, openPicker } = useDeliveryAddress();
  const { buyer } = useAuth();
  const navigate = useNavigate();
  const { message } = AntdApp.useApp();
  const meta = getBuyerPageMeta('/buyer/home');
  const [data, setData] = useState<BuyerHomeData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);
  const [error, setError] = useState<HomeError | null>(null);
  const [fetchedAt, setFetchedAt] = useState<Date | null>(null);
  const requestRef = useRef(0);
  const token = buyer?.token;

  const load = useCallback(
    async (mode: 'initial' | 'refresh') => {
      if (!token) return;
      const requestId = requestRef.current + 1;
      requestRef.current = requestId;
      if (mode === 'initial') setLoading(true);
      else setRefreshing(true);
      setError(null);
      try {
        const result = await buyerHomeApi.getHome(token, 8, browseCountry);
        if (requestRef.current !== requestId) return;
        setData(result);
        setFetchedAt(new Date());
      } catch (caught) {
        if (requestRef.current !== requestId) return;
        if (caught instanceof ApiError && caught.status === 401) return;
        setData(null);
        setError({
          title: '商品数据暂时不可用',
          description:
            caught instanceof ApiError
              ? `${caught.message}。页面不会用缓存价格代替实时结果。`
              : '商品数据加载失败，请稍后重试。页面不会展示缓存价格。',
        });
      } finally {
        if (requestRef.current === requestId) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [token, browseCountry],
  );

  useEffect(() => {
    void load('initial');
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  if (!buyer) return null;

  const clearHistory = async () => {
    if (clearingHistory) return;
    setClearingHistory(true);
    try {
      await buyerHomeApi.clearRecentSearches(buyer.token);
      setData((current) =>
        current ? { ...current, recent_searches: [] } : current,
      );
      message.success('最近搜索已清除');
      // 清除成功后重新获取服务端推荐理由，避免继续展示基于旧历史的文案。
      void load('refresh');
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) return;
      message.error(
        caught instanceof ApiError
          ? caught.message
          : '清除最近搜索失败，请稍后重试',
      );
    } finally {
      setClearingHistory(false);
    }
  };

  return (
    <PageContainer
      title={meta?.title ?? '商品首页'}
      description={selected ? '浏览可配送到当前收货地址的商品。' : browseCountry && data
        ? data.catalog_market ? `当前浏览地区 · ${deliveryRegionName(browseCountry)}`
          : `${deliveryRegionName(browseCountry)}暂无在售商品，先看看其他地区。`
        : '结算时可选择收货地址。'}
      actions={
        <>
          <Link className="btn" to="/buyer/ai-guide">
            <RobotOutlined />
            让 AI 帮我选
          </Link>
          <Link className="btn btn-primary" to="/buyer/cart">
            <ShoppingCartOutlined />
            购物车
          </Link>
        </>
      }
    >
      {loading ? (
        <BuyerHomeSkeleton />
      ) : error ? (
        <div className="card">
          <StateFeedback
            kind="error"
            title={error.title}
            description={error.description}
            action={
              <Button
                type="primary"
                icon={<ReloadOutlined />}
                onClick={() => void load('initial')}
              >
                重新加载
              </Button>
            }
          />
        </div>
      ) : data ? (
        <>
          <section className="card sf-home-search-card">
            <div className="card-body">
              <BuyerSearchForm options={data} onSearch={(query) => navigate(buildBuyerSearchUrl({ ...query }))} />

              {data.recommendation_reason && <div className="sf-home-reason">
                <RobotOutlined />
                <div>
                  <b>推荐理由</b>
                  <span>
                    {data.recommendation_reason}
                  </span>
                </div>
              </div>}

              <div className="sf-home-search-meta">
                <div className="sf-recent-searches">
                  <span className="sf-meta-label">最近搜索</span>
                  {data.recent_searches.length > 0 ? (
                    <>
                      {data.recent_searches.map((term) => (
                        <Link
                          className="chip"
                          key={term}
                          to={buildBuyerSearchUrl({ q: term })}
                        >
                          {term}
                        </Link>
                      ))}
                      <Popconfirm
                        title="清除最近搜索？"
                        description="只清除当前买家账号的搜索历史。"
                        okText="清除"
                        cancelText="取消"
                        onConfirm={() => void clearHistory()}
                        disabled={clearingHistory}
                      >
                        <button
                          type="button"
                          className="link sf-clear-history"
                          disabled={clearingHistory}
                        >
                          <DeleteOutlined />
                          {clearingHistory ? '清除中…' : '清除历史'}
                        </button>
                      </Popconfirm>
                    </>
                  ) : (
                    <span className="f12 dim">暂无搜索历史</span>
                  )}
                </div>

              </div>
            </div>
          </section>

          <div className="catalog-layout sf-buyer-catalog">
            <aside className="cat-tree home-cat-tree">
              <div className="cat-tree-head">
                <b>商品分类</b>
                <span className="tag gray">
                  {data.categories.length} 个类目
                </span>
              </div>
              <div className="cat-tree-body">
                <Link
                  className="cat-node on"
                  to={buildBuyerSearchUrl({})}
                >
                  <span>全部商品</span>
                  <ArrowRightOutlined />
                </Link>
                {data.categories.map((category) => (
                  <Link
                    className="cat-node"
                    key={category.id}
                    to={buildBuyerSearchUrl({
                      category_id: category.id,
                    })}
                  >
                    <span>{category.name}</span>
                    {typeof category.product_count === 'number' ? (
                      <b>{category.product_count}</b>
                    ) : null}
                  </Link>
                ))}
              </div>
              <div className="cat-tree-foot">
                仅展示启用店铺中允许展示、未下架的商品。分类入口会带入筛选条件。
              </div>
            </aside>

            <section className="catalog-results">
              <div className="row-between sf-results-head">
                <div className="row gap8 wrap">
                  <b className="f14">为你推荐</b>
                  <span className="tag info">
                    推荐 {data.products.length} 件
                  </span>
                </div>
                <div className="row gap8 wrap">
                  <span className="f11 dim">
                    数据来源：商品首页接口
                  </span>
                  <Button
                    type="text"
                    size="small"
                    icon={<ReloadOutlined />}
                    loading={refreshing}
                    onClick={() => void load('refresh')}
                  >
                    刷新
                  </Button>
                </div>
              </div>

              {data.products.length === 0 ? (
                <div className="card">
                  <StateFeedback
                    kind="empty"
                    title={selected ? '当前地址暂无可配送商品' : '暂无在售商品'}
                    description={selected ? '可以切换其他收货地址。' : undefined}
                    action={
                      !isMockMode && <Button onClick={openPicker}>切换收货地址</Button>
                    }
                  />
                </div>
              ) : (
                <div className="prod-grid">
                  {data.products.map((product) => (
                    <ProductCard key={product.id} product={product} />
                  ))}
                </div>
              )}

              <div className="sf-data-source-line">
                <DatabaseOutlined />
                <div>
                  <b>数据来源与时间</b>
                  <span>
                    商品、价格、库存和评分来自服务端商品首页接口；
                    {fetchedAt
                      ? `本页查询于 ${formatQueryTime(fetchedAt)}。`
                      : '查询时间未知。'}
                    接口未返回业务截至时间，页面不以客户端查询时间替代业务数据时间。
                  </span>
                  {isMockMode ? (
                    <span className="sim-badge">当前为 Mock 演示数据</span>
                  ) : null}
                </div>
              </div>
            </section>
          </div>
        </>
      ) : null}
    </PageContainer>
  );
}
