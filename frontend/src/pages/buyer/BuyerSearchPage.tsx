import { useDeliveryAddress } from './BuyerDeliveryAddress';
import { Alert, Pagination } from 'antd';
import { useCallback } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { searchBuyerProducts, type BuyerSearchQuery } from '../../api/buyerSearch';
import { ApiError, isMockMode } from '../../api/client';
import { buyerHomeApi } from '../../api/home';
import { useAuth } from '../../auth/AuthContext';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { ProductCard } from './BuyerCatalogCard';
import { BuyerOrderFeedback, useBuyerOrderResource } from './BuyerOrderCommon';
import { BuyerSearchForm, searchRangeError } from './BuyerSearchForm';
import { buildBuyerSearchUrl } from './buyerHomeUtils';

export function BuyerSearchPage() {
  const { selected, browseCountry } = useDeliveryAddress();
  return <BuyerSearchContent key={selected?.id ?? browseCountry ?? 'catalog'} />;
}

function BuyerSearchContent() {
  const { buyer } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const page = Number(params.get('page'));
  const query: BuyerSearchQuery = {
    q: params.get('q') ?? undefined,
    category_id: params.get('category_id') || undefined,
    price_min: params.get('price_min') || undefined,
    price_max: params.get('price_max') || undefined,
    rating_min: params.get('rating_min') || undefined,
    in_stock: params.get('in_stock') === 'true' ? 'true' : undefined,
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  };
  if (!buyer) return null;
  const url = buildBuyerSearchUrl({ ...query });
  return <PageContainer title="商品搜索" actions={<Link className="btn" to="/buyer/home">返回商品首页</Link>}>
    <section className="card sf-home-search-card"><div className="card-body">
      <SearchControls token={buyer.token} url={url} query={query} />
    </div></section>
    <SearchResults key={`${buyer.token}:${url}`} token={buyer.token} query={query}
      onPage={(next) => navigate(buildBuyerSearchUrl({ ...query, page: next }))} />
  </PageContainer>;
}

function SearchControls({ token, url, query }: { token: string; url: string; query: BuyerSearchQuery }) {
  const navigate = useNavigate();
  const { browseCountry } = useDeliveryAddress();
  const options = useBuyerOrderResource(useCallback(
    () => buyerHomeApi.getHome(token, 0, browseCountry), [token, browseCountry],
  ));
  return <BuyerSearchForm key={url} initial={query} options={options.data} expanded
    onSearch={(value) => navigate(buildBuyerSearchUrl({ ...value }))} />;
}

function SearchResults({ token, query, onPage }: { token: string; query: BuyerSearchQuery; onPage: (page: number) => void }) {
  const { browseCountry } = useDeliveryAddress();
  const validation = searchRangeError(query);
  const { q, category_id, price_min, price_max, rating_min, in_stock, page } = query;
  const result = useBuyerOrderResource(useCallback((signal) => {
    if (validation) return Promise.reject(new ApiError(422, 'VALIDATION_ERROR', validation));
    return searchBuyerProducts(token, { q, category_id, price_min, price_max, rating_min, in_stock, page }, signal, browseCountry);
  }, [token, browseCountry, validation, q, category_id, price_min, price_max, rating_min, in_stock, page]));

  return <section className="sf-search-results" aria-labelledby="buyer-results-title">
    <header className="sf-panel-heading">
      <h2 id="buyer-results-title">搜索结果</h2>
      {result.data && <span className="sf-panel-count">{result.data.total} 件商品</span>}
      {isMockMode && <span className="tag sand">演示数据</span>}
    </header>
    {validation ? <Alert showIcon type="warning" title={validation} /> :
      !result.data ? <BuyerOrderFeedback resource={result} label="搜索结果" /> :
        <>
          {result.error && <Alert showIcon type="warning" title={result.error} />}
          {result.data.items.length ? <div className="prod-grid">{result.data.items.map((item) => <ProductCard key={item.id} product={item} />)}</div> :
            <div className="card"><StateFeedback kind="empty" title="没有匹配的商品" description="可调整关键词或放宽筛选条件。" /></div>}
          {result.data.total > result.data.page_size && <Pagination className="sf-catalog-pagination"
            current={result.data.page} total={result.data.total} pageSize={result.data.page_size}
            onChange={onPage} showSizeChanger={false} />}
        </>}
  </section>;
}
