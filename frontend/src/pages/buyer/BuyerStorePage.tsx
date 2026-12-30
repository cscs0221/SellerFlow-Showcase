import { useDeliveryAddress } from './BuyerDeliveryAddress';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { buyerChatApi } from '../../api/buyerChat';
import { useAuth } from '../../auth/AuthContext';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { ProductCard } from './BuyerCatalogCard';
import { StartBuyerConversation } from './BuyerConversationsPage';
import { chatError } from './buyerChatUtils';

export function BuyerStorePage() {
  const { buyer } = useAuth();
  const { storeId } = useParams();
  const { selected, browseCountry } = useDeliveryAddress();
  if (!buyer || !storeId) return null;
  return <StoreConsultation key={`${buyer.token}:${storeId}:${selected?.id ?? browseCountry ?? 'catalog'}`} token={buyer.token} id={storeId} />;
}

function StoreConsultation({ token, id }: { token: string; id: string }) {
  const { browseCountry } = useDeliveryAddress();
  const [data, setData] = useState<Awaited<ReturnType<typeof buyerChatApi.store>>>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void buyerChatApi.store(token, id, controller.signal, browseCountry).then((response) => {
      if (controller.signal.aborted) return;
      if (response?.store?.id !== id) { setError('店铺资料未返回。'); return; }
      setData(response);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(chatError(cause, '店铺暂时无法加载。'));
    });
    return () => controller.abort();
  }, [token, id, browseCountry]);
  const products = Array.isArray(data?.products) ? data.products : data?.products?.items ?? [];
  return <PageContainer title={data?.store.name ?? '店铺详情'} actions={<>
    <Link className="btn" to="/buyer/home">返回商品首页</Link>
    {data && <StartBuyerConversation token={token} label="咨询店铺" type="primary"
      payload={{ conversation_type: 'store_consultation', store_id: data.store.id }} />}
  </>}>
    {data ? <section className="card"><div className="card-head"><b>店铺商品</b></div>
      <div className="card-body prod-grid">
        {products.filter((product) => product.store?.id === data.store.id).map((product) => <ProductCard key={product.id} product={product} />)}
        {!products.length && <StateFeedback compact kind="empty" title="暂无店铺商品" />}
      </div></section> : <div className="card"><StateFeedback kind={error ? 'error' : 'loading'}
        title={error ? '无法打开店铺' : '正在加载店铺'} description={error} /></div>}
  </PageContainer>;
}
