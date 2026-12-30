import { useDeliveryAddress } from './BuyerDeliveryAddress';
import { useEffect, useRef, useState } from 'react';
import { Alert, Button } from 'antd';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { buyerCartApi } from '../../api/buyerCart';
import { ApiError, isMockMode } from '../../api/client';
import { newIdempotencyKey } from '../../api/idempotency';
import { buyerChatApi } from '../../api/buyerChat';
import type { BuyerProductDetail } from '../../api/buyerChatTypes';
import { useAuth } from '../../auth/AuthContext';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { StartBuyerConversation } from './BuyerConversationsPage';
import { ChatProductCard } from './BuyerChatContent';
import { chatError } from './buyerChatUtils';
import { DiscountOffers } from './BuyerDiscountOffers';
import { BuyerCapacityOptions } from './BuyerCapacityOptions';

export function BuyerProductPage() {
  const { buyer } = useAuth();
  const { productId, familySlug } = useParams();
  const { state } = useLocation();
  const { selected, browseCountry } = useDeliveryAddress();
  const variantId = typeof state?.variantId === 'string' ? state.variantId : undefined;
  const capacityMl = typeof state?.capacityMl === 'number' ? state.capacityMl : undefined;
  const id = familySlug ?? productId;
  if (!buyer || !id) return null;
  return <ProductConsultation
    key={[buyer.token, id, selected?.id ?? browseCountry ?? 'catalog', variantId, capacityMl].join(':')}
    token={buyer.token} id={id} family={!!familySlug} preferredVariant={variantId} preferredCapacity={capacityMl}
  />;
}

function ProductConsultation({ token, id, family, preferredVariant, preferredCapacity }: {
  token: string; id: string; family: boolean; preferredVariant?: string; preferredCapacity?: number;
}) {
  const { browseCountry } = useDeliveryAddress();
  const [listing, setListing] = useState<BuyerProductDetail>();
  const [selectedId, selectId] = useState<string>();
  const product = listing?.variants?.find((variant) => variant.id === selectedId) ?? listing;
  const [cartNotice, setCartNotice] = useState<{ type: 'success' | 'error'; text: string }>();
  const [adding, setAdding] = useState(false);
  const retry = useRef(new Map<string, string>());
  const inFlight = useRef(false);
  const navigate = useNavigate();
  const add = async (buyNow: boolean) => {
    if (!product || product.stock_status === 'out_of_stock' || inFlight.current) return;
    const productId = product.id;
    inFlight.current = true;
    setAdding(true);
    const key = retry.current.get(productId) ?? newIdempotencyKey('product-cart');
    retry.current.set(productId, key);
    try {
      const existing = buyNow ? await buyerCartApi.read(token) : undefined;
      const cart = existing?.stores.some(shop => shop.items.some(item => item.product_id === productId))
        ? existing
        : await buyerCartApi.add(token, productId, 1, key);
      retry.current.delete(productId);
      const line = cart.stores.flatMap(shop => shop.items).find(item => item.product_id === productId);
      if (buyNow && line) navigate(`/buyer/cart?product=${encodeURIComponent(productId)}`);
      else setCartNotice({ type: 'success', text: '已加入购物车' });
    } catch (cause) {
      setCartNotice({ type: 'error', text: cause instanceof ApiError ? cause.message : '加购暂未收到回执。' });
    } finally {
      inFlight.current = false;
      setAdding(false);
    }
  };

  const [error, setError] = useState('');
  useEffect(() => {
    let controller: AbortController | undefined;
    const load = (refresh = false) => {
      controller?.abort();
      const pending = new AbortController();
      controller = pending;
      const request = family
        ? buyerChatApi.productFamily(token, id, pending.signal, browseCountry, preferredVariant)
        : buyerChatApi.product(token, id, pending.signal, browseCountry);
      void request.then((response) => {
        if (pending.signal.aborted) return;
        if (!response?.store?.id || (family ? response.family?.slug !== id : response.id !== id)) {
          setError('无法确认商品所属店铺。');
          return;
        }
        setListing(response);
        setError('');
        if (!refresh && preferredCapacity && response.id !== preferredVariant) {
          selectId(response.variants?.find((variant) => variant.capacity_ml === preferredCapacity)?.id);
        }
      }).catch((cause: unknown) => {
        if (pending.signal.aborted) return;
        if (cause instanceof ApiError && cause.status === 404) setListing(undefined);
        setError(chatError(cause, '商品暂时无法加载。'));
      });
    };
    load();
    const refresh = () => { if (!isMockMode) load(true); };
    window.addEventListener('focus', refresh);
    return () => {
      controller?.abort();
      window.removeEventListener('focus', refresh);
    };
  }, [token, id, family, preferredVariant, preferredCapacity, browseCountry]);

  return <PageContainer title={listing?.family?.title ?? product?.title ?? '商品详情'}
    actions={<Link className="btn" to="/buyer/home">返回商品首页</Link>}>
    {product ? <section className="card"><div className="card-body">
      <ChatProductCard product={product} linkTitle={false} />
      {listing?.variants?.length ? <div className="mt12">
        <BuyerCapacityOptions variants={listing.variants} value={product.id} disabled={adding}
          onChange={(value) => { selectId(value); setCartNotice(undefined); }} />
      </div> : null}
      <DiscountOffers offers={product.discount_offers ?? []} />
      {product.description && <p className="mt12">{product.description}</p>}
      {([{ title: '规格参数', text: product.specifications }, { title: '使用与保养', text: product.usage },
        { title: '常见问题', text: product.faq }]).filter((item) => item.text).map((item) => <section key={item.title} className="mt12">
        <h2 className="f14">{item.title}</h2><p style={{ whiteSpace: 'pre-line' }}>{item.text}</p>
      </section>)}
      {product.source && <p className="f12 dim">资料来源 {({ manual: '店铺维护', imported: '已导入资料' } as Record<string, string>)[product.source] ?? product.source} {product.content_version && `· ${product.content_version}`}</p>}
      {cartNotice && <Alert type={cartNotice.type} showIcon message={cartNotice.text} className="mt12" />}
      <div className="row gap8 wrap mt12">
        {!isMockMode && <>
          <Button type="primary" loading={adding} disabled={product.stock_status === 'out_of_stock'} onClick={() => void add(false)}>加入购物车</Button>
          <Button disabled={adding || product.stock_status === 'out_of_stock'} onClick={() => void add(true)}>立即购买</Button>
        </>}
        <StartBuyerConversation key={product.id} token={token} label="咨询店铺"
          payload={{ conversation_type: 'store_consultation', store_id: product.store.id, product_id: product.id }} />
        <Link className="btn" to={`/buyer/stores/${encodeURIComponent(product.store.id)}`}>查看店铺</Link>
      </div>
    </div></section> : <div className="card"><StateFeedback kind={error ? 'error' : 'loading'}
      title={error ? '无法打开商品详情' : '正在加载商品'} description={error} /></div>}
  </PageContainer>;
}
