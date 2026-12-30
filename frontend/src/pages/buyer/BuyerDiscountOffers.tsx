import type { DiscountOffer } from '../../api/homeTypes';
import { formatMoney } from './buyerHomeUtils';

export function offerTerms(offer: DiscountOffer) {
  const conditions = [];
  if (offer.min_quantity > 0) conditions.push('满 ' + offer.min_quantity + ' 件');
  if (Number(offer.min_subtotal.amount) > 0) conditions.push('满 ' + formatMoney(offer.min_subtotal));
  const benefit = offer.amount ? '减 ' + formatMoney(offer.amount) : '减 ' + Number(offer.percentage) + '%';
  const cap = offer.max_discount ? ' · 上限 ' + formatMoney(offer.max_discount) : '';
  return (conditions.length ? conditions.join('且') + ' ' : '') + benefit + cap;
}

export function DiscountOffers({ offers, applied }: { offers: DiscountOffer[]; applied?: string | null }) {
  if (!offers.length) return null;
  return <section className="sf-buyer-offers" aria-label="店铺优惠">
    <h3>店铺优惠</h3>
    <ul>{offers.map((offer) => <li key={offer.id}>
      <b>{offer.name}</b>
      <span>{offerTerms(offer)}</span>
      <small>{offer.scope === 'products' ? '门槛按指定商品计算' : '全店商品'}</small>
      {offer.id === applied && <b className="sf-offer-applied">已使用</b>}
    </li>)}</ul>
    <p>每家店自动使用减免金额最高的一张优惠券。</p>
  </section>;
}

