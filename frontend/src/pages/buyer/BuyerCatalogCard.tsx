import { offerTerms } from './BuyerDiscountOffers';
import { LoadingOutlined, ShopOutlined, ShoppingCartOutlined, StarFilled } from '@ant-design/icons';
import { App } from 'antd';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { buyerCartApi } from '../../api/buyerCart';
import { ApiError, isMockMode } from '../../api/client';
import type { ProductSummary } from '../../api/homeTypes';
import { newIdempotencyKey } from '../../api/idempotency';
import { useAuth } from '../../auth/AuthContext';
import { safeProductImage } from './buyerChatUtils';
import { BuyerCapacityOptions } from './BuyerCapacityOptions';
import { buildProductPath, formatMoney, formatRating, getStockPresentation } from './buyerHomeUtils';

function ProductImage({
  src,
  alt,
}: {
  src: string | null;
  alt: string;
}) {
  const [failed, setFailed] = useState(false);
  src = safeProductImage(src) ?? null;
  if (!src || failed) {
    return (
      <span className="sf-product-image-fallback" aria-hidden="true">
        <ShopOutlined />
      </span>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

export function ProductCard({ product }: { product: ProductSummary }) {
  const { buyer } = useAuth();
  const { message } = App.useApp();
  const [adding, setAdding] = useState(false);
  const pending = useRef(false);
  const keys = useRef(new Map<string, string>());
  const [selectedId, selectId] = useState<string>();
  const offer = product.variants?.find((variant) => variant.id === selectedId) ?? product;
  const title = product.family?.title ?? product.title;
  const stock = getStockPresentation(offer);
  const productPath = buildProductPath(offer.id, product.family?.slug);
  const unavailable = offer.stock_status === 'out_of_stock';

  async function addToCart() {
    if (!buyer || isMockMode || unavailable || pending.current) return;
    pending.current = true;
    setAdding(true);
    const key = keys.current.get(offer.id) ?? newIdempotencyKey('catalog-cart');
    keys.current.set(offer.id, key);
    try {
      await buyerCartApi.add(buyer.token, offer.id, 1, key);
      keys.current.delete(offer.id);
      void message.success('已加入购物车');
    } catch (cause) {
      void message.error(cause instanceof ApiError ? cause.message : '暂未收到加购回执，请重试。');
    } finally {
      pending.current = false;
      setAdding(false);
    }
  }

  return (
    <article className="prod-card sf-product-card">
      <div className="prod-thumb">
        <ProductImage key={offer.image_url} src={offer.image_url} alt={title} />
      </div>
      <div className="prod-body">
        <Link
          className="prod-store sf-product-store"
          to={`/buyer/stores/${encodeURIComponent(offer.store.id)}`}
        >
          <ShopOutlined />
          <b>{offer.store.name}</b>
        </Link>
        <Link className="prod-name" to={productPath} state={{ variantId: offer.id }}>
          {title}
        </Link>
        <BuyerCapacityOptions variants={product.variants} value={offer.id} onChange={selectId} disabled={adding} />
        <div className="prod-sku">{offer.internal_sku}</div>
        <div className="row gap4 wrap sf-product-tags">
          <span className={stock.className}>{stock.label}</span>
          {offer.tags.slice(0, 2).map((tag) => (
            <span className="tag gray" key={tag}>
              {tag}
            </span>
          ))}
          <span
            className="prod-rate"
            title="评分为模拟数据，仅用于演示"
          >
            <StarFilled /> {formatRating(offer.simulated_rating)}
          </span>
        </div>
        {!!offer.discount_offers?.length && <div className="row gap4 wrap">
          <span className="tag brand">{offerTerms(offer.discount_offers[0])}</span>
          {offer.discount_offers.length > 1 && <span className="f12 dim">共 {offer.discount_offers.length} 项优惠</span>}
        </div>}
        <div className="prod-price">
          <b>{formatMoney(offer.price)}</b>
          <span>{offer.price.currency} · {isMockMode || offer.stock_source === 'demo' ? '演示价格' : '商品价格'}</span>
        </div>
      </div>
      <div className="prod-foot">
        <Link className="btn btn-sm btn-primary" to={productPath} state={{ variantId: offer.id }}>
          查看详情
        </Link>
        <button
          type="button"
          className="btn btn-sm"
          disabled={!buyer || isMockMode || unavailable || adding}
          aria-busy={adding}
          onClick={() => void addToCart()}
        >
          {adding ? <LoadingOutlined spin /> : <ShoppingCartOutlined />}
          加入购物车
        </button>
      </div>
    </article>
  );
}

