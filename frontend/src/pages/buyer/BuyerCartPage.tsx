import { MinusOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Input, Modal, Space, Table, Tag } from 'antd';
import { useCallback, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { type Address, buyerCartApi, type CartItem, type CheckoutPreview, type CheckoutReceipt } from '../../api/buyerCart';
import { ApiError, isMockMode } from '../../api/client';
import { newIdempotencyKey } from '../../api/idempotency';
import { useAuth } from '../../auth/AuthContext';
import { PageContainer } from '../../components/PageContainer';
import { StateFeedback } from '../../components/StateFeedback';
import { BuyerOrderFeedback, useBuyerOrderResource } from './BuyerOrderCommon';
import { DiscountOffers } from './BuyerDiscountOffers';
import { formatMoney } from './buyerHomeUtils';
import { orderPath } from './buyerOrderUtils';
import { deliveryAddressText, useDeliveryAddress } from './BuyerDeliveryAddress';

export function BuyerCartPage() {
  const { buyer } = useAuth();
  const [params] = useSearchParams();
  const product = params.get('product');
  const { selected } = useDeliveryAddress();
  if (!buyer) return null;
  return isMockMode ? <PageContainer title="购物车">
    <section className="card"><StateFeedback kind="empty" title="购物车需要连接本地后端" /></section>
  </PageContainer> : <Cart key={`${buyer.token}:${selected?.id}`} token={buyer.token} product={product} />;
}

function Cart({ token, product }: { token: string; product: string | null }) {
  const { selected, openPicker } = useDeliveryAddress();
  const resource = useBuyerOrderResource(useCallback(signal => buyerCartApi.read(token, signal), [token]));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [stockErrors, setStockErrors] = useState<Record<string, boolean>>({});
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [receipt, setReceipt] = useState<CheckoutReceipt>();
  const locked = useRef(false);
  const retries = useRef(new Map<string, string>());
  const groups = resource.data?.stores ?? [];
  const scoped = product ? groups.flatMap(group => group.items.filter(item => item.product_id === product)) : [];
  const items = product ? scoped : groups.flatMap(group => group.items);
  const checkoutItems = items.filter(item => item.stock_status !== 'not_deliverable');
  const unmatched = items.length - checkoutItems.length;
  const unsettled = checkoutItems.some(item => drafts[item.id] !== undefined);
  const selectAddress = () => { setCheckoutOpen(false); openPicker(); };

  function clearDraft(id: string) {
    setStockErrors(current => ({ ...current, [id]: false }));
    setDrafts(current => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  function commitQuantity(item: CartItem, draft: string) {
    const quantity = readCartQuantity(draft);
    if (quantity === item.quantity) {
      clearDraft(item.id);
    } else if (quantity !== undefined && !cartQuantityError(draft)) {
      void change(item, quantity);
    }
  }

  const change = async (item: CartItem, quantity?: number) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    const signature = JSON.stringify([item.id, quantity]);
    const key = retries.current.get(signature) ?? newIdempotencyKey('cart');
    retries.current.set(signature, key);
    try {
      if (quantity === undefined) await buyerCartApi.remove(token, item.id, key);
      else await buyerCartApi.update(token, item.id, quantity, key);
      retries.current.delete(signature);
      await resource.refresh();
      clearDraft(item.id);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'INSUFFICIENT_STOCK' && quantity !== undefined) {
        setStockErrors(current => ({ ...current, [item.id]: true }));
      } else {
        setError(cause instanceof ApiError ? cause.message : '操作暂未完成，请重试。');
      }
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  return <PageContainer title="购物车" description="按店铺结算。下单前核对价格、优惠和库存。"
    actions={<Link className="btn" to="/buyer/home">继续逛店</Link>}>
    {selected && <div className="card mb14"><div className="card-body row-between gap8 wrap">
      <span><b>收货地址</b> · {deliveryAddressText(selected.address)}</span>
      <Button onClick={selectAddress}>切换地址</Button>
    </div></div>}
    {unmatched > 0 && <Alert className="mb14" type="info"
      message="暂不配送至当前地址的商品会留在购物车中，可以切换地址后购买。" />}
    {error && <Alert type="error" showIcon message={error} className="mb14" />}
    {product && items.length > 0 && <Alert className="mb14" type="info"
      message="本次仅结算从详情页选中的商品。" action={<Link to="/buyer/cart">查看全部购物车</Link>} />}
    {(!resource.data && resource.loading) || resource.error ? <BuyerOrderFeedback resource={resource} label="购物车" />
      : !groups.length ? <section className="card"><StateFeedback kind="empty" title="购物车还是空的"
        action={<Link className="btn" to="/buyer/home">浏览商品</Link>} /></section>
      : groups.map(group => <section className="card sf-cart-shop" key={group.store.id}>
        <div className="card-head"><Link to={`/buyer/stores/${group.store.id}`}>{group.store.name}</Link></div>
        <div className="card-body">
          <Table<CartItem> rowKey="id" pagination={false} size="middle" scroll={{ x: 740 }} dataSource={group.items}
            columns={[
              { title: '商品', render: (_, item) => <Link to={`/buyer/products/${item.product_id}`}>{item.product.title}</Link> },
              { title: '单价', width: 138, render: (_, item) => <>{formatMoney(item.unit_price)}{item.price_changed && <Tag color="gold">价格已变化</Tag>}</> },
              { title: '数量', width: 174, render: (_, item) => <CartQuantity item={item} busy={busy} draft={drafts[item.id]} stockError={stockErrors[item.id]}
                onDraft={value => {
                  setDrafts(current => ({ ...current, [item.id]: value }));
                  if (stockErrors[item.id]) setStockErrors(current => ({ ...current, [item.id]: false }));
                }}
                onCommit={value => commitQuantity(item, value)} /> },
              { title: '库存', width: 100, render: (_, item) => stockErrors[item.id] ? <Tag color="gold">库存不足</Tag> : item.stock_status === 'available'
                ? <span>有货</span> : <Tag color="gold">{item.stock_status === 'insufficient' ? '库存不足'
                  : item.stock_status === 'not_deliverable' ? '当前地址不可配送' : '不可购买'}</Tag> },
              { title: '小计', width: 100, render: (_, item) => formatMoney(item.line_total) },
              { title: '操作', width: 80, render: (_, item) => <Button type="link" danger disabled={busy} onClick={() => void change(item)}>移除</Button> },
            ]}
          />
          <DiscountOffers offers={group.discount_offers ?? []} applied={group.applied_discount_id} />
          {group.items.every(item => item.stock_status !== 'not_deliverable') && <div className="sf-cart-total">
            {Number(group.discount.amount) > 0 && <span className="sf-offer-applied">优惠 −{formatMoney(group.discount)}</span>}
            {group.discount_note && <span>{group.discount_note}</span>}
            <span>本店应付 <b>{formatMoney(group.payable)}</b></span>
          </div>}
        </div>
      </section>)}
    {groups.length > 0 && <div className="sf-cart-total">
      <Button type="primary" disabled={busy || unsettled || !checkoutItems.length || checkoutItems.some(item => item.stock_status !== 'available')}
        onClick={() => {
          if (!selected) { selectAddress(); return; }
          setReceipt(undefined);
          setCheckoutOpen(true);
        }}>
        {selected ? '去结算' : '选择收货地址结算'}
      </Button>
    </div>}
    {checkoutOpen && selected && <CheckoutDialog token={token} itemIds={checkoutItems.map(item => item.id)}
      address={selected.address} onChangeAddress={selectAddress} receipt={receipt} onReceipt={setReceipt} onClose={() => { setCheckoutOpen(false); void resource.refresh(); }} />}
  </PageContainer>;
}

const CART_QUANTITY_LIMIT = 100000;

function readCartQuantity(raw: string) {
  const text = raw.trim();
  const value = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

function cartQuantityError(raw: string) {
  const value = readCartQuantity(raw);
  if (value === undefined) return '请输入正整数';
  if (value > CART_QUANTITY_LIMIT) return '单件商品最多可填 100,000 件';
  return undefined;
}

function CartQuantity({ item, busy, draft, stockError, onDraft, onCommit }: {
  item: CartItem; busy: boolean; draft?: string; stockError?: boolean;
  onDraft: (value: string) => void; onCommit: (value: string) => void;
}) {
  const error = draft === undefined ? undefined : cartQuantityError(draft) ?? (stockError ? '库存不足，请调整数量' : undefined);
  const hintId = 'cart-quantity-' + item.id;
  const quantity = (draft === undefined ? undefined : readCartQuantity(draft)) ?? item.quantity;
  const disabled = busy || item.stock_status === 'unavailable' || item.stock_status === 'not_deliverable';

  function step(offset: number) {
    const next = String(quantity + offset);
    onDraft(next);
    onCommit(next);
  }

  return <div className="sf-cart-quantity">
    <Space.Compact className="sf-cart-stepper">
      <Button aria-label={'减少 ' + item.product.title + ' 数量'} icon={<MinusOutlined />}
        disabled={disabled || quantity <= 1} onClick={() => step(-1)}
        onMouseDown={event => { if (event.button === 0) event.preventDefault(); }} />
      <Input aria-label={item.product.title + ' 数量'} inputMode="numeric" autoComplete="off"
        value={draft ?? String(item.quantity)} status={error ? 'error' : undefined}
        aria-invalid={Boolean(error)} aria-describedby={error ? hintId : undefined}
        disabled={disabled}
        onChange={event => onDraft(event.target.value)}
        onBlur={event => { if (draft !== undefined) onCommit(event.target.value); }}
        onPressEnter={event => { event.preventDefault(); event.currentTarget.blur(); }} />
      <Button aria-label={'增加 ' + item.product.title + ' 数量'} icon={<PlusOutlined />}
        disabled={disabled || quantity >= CART_QUANTITY_LIMIT} onClick={() => step(1)}
        onMouseDown={event => { if (event.button === 0) event.preventDefault(); }} />
    </Space.Compact>
    {error && <span id={hintId} className="sf-cart-quantity-error" role="status">{error}</span>}
  </div>;
}

function CheckoutDialog({ token, itemIds, address, receipt, onReceipt, onClose, onChangeAddress }: {
  token: string; itemIds: string[]; address: Address; receipt?: CheckoutReceipt;
  onReceipt: (value: CheckoutReceipt) => void; onClose: () => void; onChangeAddress: () => void;
}) {
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<{ data: CheckoutPreview; address: Address; key: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const paymentKeys = useRef(new Map<string, string>());

  const perform = async (action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'DATA_STALE') setPreview(undefined);
      setError(cause instanceof ApiError ? cause.message : '暂未收到回执，请重试核对。');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const trial = () => {
    const shipping = { ...address, note: note.trim() || undefined };
    void perform(async () => setPreview({
      data: await buyerCartApi.preview(token, shipping, itemIds), address: shipping, key: newIdempotencyKey('checkout'),
    }));
  };

  return <Modal title={receipt ? '模拟订单已创建' : '确认结算'} open width={680} onCancel={busy ? undefined : onClose}
    keyboard={!busy} mask={{ closable: false }} footer={receipt
      ? <Link className="btn" to="/buyer/orders">查看我的订单</Link>
      : <Space>
        <Button disabled={busy} onClick={preview ? () => setPreview(undefined) : onClose}>{preview ? '返回' : '取消'}</Button>
        <Button type="primary" loading={busy} onClick={() => {
          if (preview) void perform(async () => onReceipt(await buyerCartApi.checkout(token, preview.address,
            preview.data.checkout_token, preview.key)));
          else trial();
        }}>{preview ? '创建模拟订单' : '核对价格与优惠'}</Button>
      </Space>}>
    <Alert type="info" showIcon message="演示支付仅用于本地验收。" className="mb14" />
    {receipt ? <div>
      {receipt.orders.map(order => <div key={order.order_id} className="sf-cart-total">
        <Link to={orderPath(order.order_id)}>{order.store.name} · {order.order_no}</Link>
        <b>{formatMoney(order.total)}</b>
      </div>)}
      {receipt.payments.map(payment => <div key={payment.payment_id} className="sf-cart-total">
        <span>{payment.currency} · {formatMoney(payment.amount)}</span>
        <Button disabled={busy || payment.status === 'succeeded'} onClick={() => {
          const key = paymentKeys.current.get(payment.currency) ?? newIdempotencyKey('demo-payment');
          paymentKeys.current.set(payment.currency, key);
          void perform(async () => {
            const result = await buyerCartApi.pay(token, receipt.checkout_id, payment.currency, key);
            onReceipt({ ...receipt, payments: receipt.payments.map(entry =>
              entry.payment_id === payment.payment_id ? { ...entry, ...result } : entry) });
          });
        }}>{payment.status === 'succeeded' ? '演示支付成功' : `模拟支付 ${payment.currency}`}</Button>
      </div>)}
    </div> : preview ? <div>
      {preview.data.stores.map(group => <div key={group.store.id} className="sf-cart-total">
        <div><b>{group.store.name}</b><div>{group.items.map(item => `${item.product.title} × ${item.quantity}`).join('、')}</div>
          <small>{group.discount_note}</small></div>
        <div>{Number(group.discount.amount) > 0 && <small className="sf-offer-applied">优惠 −{formatMoney(group.discount)}</small>}
          <div>{formatMoney(group.payable)}</div></div>
      </div>)}
      <p>按币种应付 · {preview.data.currencies.map(formatMoney).join(' / ')}</p>
    </div> : <div className="sf-checkout-address">
      <b>{address.name} · {address.phone}</b>
      <div>{deliveryAddressText(address)}</div>
      <Button type="link" onClick={onChangeAddress} disabled={busy}>更换收货地址</Button>
      <label htmlFor="checkout-note">订单备注（选填）</label>
      <Input.TextArea id="checkout-note" value={note} disabled={busy} maxLength={500}
        onChange={event => setNote(event.target.value)} />
    </div>}
    {error && <Alert type="error" showIcon message={error} />}
  </Modal>;
}
