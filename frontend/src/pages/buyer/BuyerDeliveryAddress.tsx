import { EnvironmentOutlined } from '@ant-design/icons';
import { Alert, Button, Form, Input, Modal, Select, Space, Spin } from 'antd';
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { Address } from '../../api/buyerCart';
import { buyerShippingApi, type ShippingAddress, type ShippingAddressBook } from '../../api/buyerShipping';
import { ApiError, isMockMode } from '../../api/client';
import { findBuyerCountry } from './buyerCountry';

const countryNames = new Intl.DisplayNames(['zh-CN'], { type: 'region' });
const countries = [
  'US', 'DE', 'FR', 'GB', 'CA', 'AU', 'JP', 'CN', 'SG', 'KR', 'NZ',
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'GR', 'HU', 'IE', 'IT',
  'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
];
const countryOptions = countries.map(value => ({ value, label: countryNames.of(value) ?? value }));

interface AddressContext {
  selected?: ShippingAddress;
  browseCountry?: string;
  openPicker: () => void;
}

const DeliveryContext = createContext<AddressContext | null>(null);

export function useDeliveryAddress() {
  const value = useContext(DeliveryContext);
  if (!value) throw new Error('BuyerDeliveryProvider is required');
  return value;
}

export function BuyerDeliveryProvider({ token, children }: { token: string; children: ReactNode }) {
  const [book, setBook] = useState<ShippingAddressBook>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [open, setOpen] = useState(false);
  const [locatedCountry, setLocatedCountry] = useState<string>();
  const selected = book?.items.find(item => item.id === book.selected_id);
  const loading = !isMockMode && !book && !error;

  useEffect(() => {
    if (isMockMode) return;
    const controller = new AbortController();
    void buyerShippingApi.list(token, controller.signal).then((data) => {
      if (!controller.signal.aborted) setBook(data);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof ApiError ? cause.message : '无法读取收货地址，请重试。');
    });
    return () => controller.abort();
  }, [revision, token]);

  const { pathname } = useLocation();
  const catalogPage = pathname === '/buyer/home' || pathname === '/buyer/search'
    || pathname.startsWith('/buyer/products/') || pathname.startsWith('/buyer/stores/');
  const locateBuyer = catalogPage && !isMockMode && !loading && !selected && !locatedCountry;
  useEffect(() => {
    if (!locateBuyer || !navigator.geolocation) return;
    const controller = new AbortController();
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (controller.signal.aborted) return;
      void findBuyerCountry(coords, controller.signal).then((country) => {
        if (!controller.signal.aborted) setLocatedCountry(country);
      }).catch(() => { /* The catalog stays available when region data cannot load. */ });
    }, () => { /* Permission is optional for browsing. */ }, {
      enableHighAccuracy: false, timeout: 4000, maximumAge: 300000,
    });
    return () => controller.abort();
  }, [locateBuyer]);

  const browseCountry = selected ? undefined : locatedCountry;
  return <DeliveryContext.Provider value={{ selected, browseCountry, openPicker: () => setOpen(true) }}>
    {children}
    {!isMockMode && open && <DeliveryPicker token={token} book={book} error={error} loading={loading}
      retry={() => { setError(''); setRevision(n => n + 1); }}
      close={() => setOpen(false)} complete={(updated) => { setBook(updated); setOpen(false); }} />}
  </DeliveryContext.Provider>;
}

export function DeliveryLocationButton() {
  const { selected, openPicker } = useDeliveryAddress();
  if (isMockMode) return null;
  const label = selected
    ? `配送至 ${countryNames.of(selected.address.country)} · ${selected.address.city}`
    : '选择收货地址';
  return <button type="button" className="tb-btn sf-delivery-button" title={label} onClick={openPicker}>
    <EnvironmentOutlined aria-hidden="true" />
    <span>{label}</span>
  </button>;
}

export function deliveryRegionName(country: string) {
  return countryNames.of(country) ?? country;
}

export function deliveryAddressText(address: Address) {
  return [countryNames.of(address.country), address.state, address.city, address.postal_code,
    address.line1, address.line2].filter(Boolean).join(' · ');
}

const addressFields: { name: keyof Address; label: string; optional?: boolean; span?: boolean }[] = [
  { name: 'name', label: '收货人' }, { name: 'phone', label: '联系电话' },
  { name: 'state', label: '州／省' }, { name: 'city', label: '城市' },
  { name: 'postal_code', label: '邮编' }, { name: 'line1', label: '街道地址', span: true },
  { name: 'line2', label: '地址补充', optional: true, span: true },
];

function DeliveryPicker({ token, book, error, loading, close, complete, retry }: {
  token: string; book?: ShippingAddressBook; error: string; loading: boolean;
  close: () => void; complete: (data: ShippingAddressBook) => void; retry: () => void;
}) {
  const [form] = Form.useForm<Address>();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const pending = useRef(false);
  const showForm = !!book && (adding || !book.items.length);

  async function save(run: () => Promise<ShippingAddressBook>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice('');
    try {
      complete(await run());
    } catch (cause) {
      setNotice(cause instanceof ApiError ? cause.message : '未收到地址保存回执，请重试。');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function submit(values: Address) {
    const address = { ...values, line2: values.line2?.trim() || undefined };
    void save(() => buyerShippingApi.add(token, address));
  }

  return <Modal open title="收货地址" width={620} footer={null}
    onCancel={busy ? undefined : close} closable={!busy} keyboard={!busy} mask={{ closable: false }}>
    {loading && <Spin aria-label="正在加载收货地址" />}
    {error && <Alert type="error" message={error} action={<Button size="small" onClick={retry}>重试</Button>} />}
    {showForm ? <Form<Address> form={form} layout="vertical" onFinish={submit} disabled={busy} className="sf-delivery-form">
      <Form.Item name="country" label="国家或地区" rules={[{ required: true, message: '请选择国家或地区' }]}>
        <Select showSearch optionFilterProp="label" options={countryOptions} placeholder="请选择国家或地区" />
      </Form.Item>
      {addressFields.map(field => <Form.Item key={field.name} name={field.name} label={field.label}
        className={field.span ? 'sf-delivery-form-wide' : undefined}
        rules={field.optional ? [] : [{ required: true, whitespace: true, message: `请填写${field.label}` }]}>
        <Input maxLength={160} />
      </Form.Item>)}
      <Space className="sf-delivery-form-wide">
        {book?.items.length ? <Button onClick={() => { setAdding(false); setNotice(''); }}>返回地址列表</Button> : null}
        <Button type="primary" htmlType="submit" loading={busy}>保存并使用</Button>
      </Space>
    </Form> : book ? <>
      <div className="sf-delivery-options">
        {book.items.map(({ id, address }) => <button className="sf-delivery-option" type="button" key={id}
          disabled={busy} onClick={() => void save(() => buyerShippingApi.select(token, id))}>
          <span>
            <b>{address.name} · {address.phone}</b>
            <small>{deliveryAddressText(address)}</small>
          </span>
          <span className={id === book.selected_id ? 'tag ok' : 'f12'}>{id === book.selected_id ? '当前地址' : '使用此地址'}</span>
        </button>)}
      </div>
      <Button onClick={() => { setAdding(true); setNotice(''); }} disabled={busy}>新增地址</Button>
    </> : null}
    {notice && <Alert className="mt12" type="error" showIcon message={notice} />}
  </Modal>;
}
