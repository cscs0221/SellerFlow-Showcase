import { FilterOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Checkbox, Input, Select } from 'antd';
import { useState } from 'react';
import type { BuyerSearchQuery } from '../../api/buyerSearch';
import type { BuyerHomeData } from '../../api/homeTypes';

export function searchRangeError({ price_min, price_max, rating_min }: BuyerSearchQuery) {
  if ([price_min, price_max].some((value) => value && (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value))))) {
    return '请填写大于或等于 0 的金额。';
  }
  if (price_min && price_max && Number(price_min) > Number(price_max)) return '最低金额不能大于最高金额。';
  if (rating_min && (!/^\d+(?:\.\d+)?$/.test(rating_min) || Number(rating_min) < 0 || Number(rating_min) > 5)) {
    return '评分须在 0 到 5 之间。';
  }
  return '';
}

export function BuyerSearchForm({ initial = {}, options, expanded = false, onSearch }: {
  initial?: BuyerSearchQuery;
  options?: Pick<BuyerHomeData, 'categories'>;
  expanded?: boolean;
  onSearch: (query: BuyerSearchQuery) => void;
}) {
  const [query, setQuery] = useState(initial);
  const [open, setOpen] = useState(expanded || !!(initial.price_min || initial.price_max ||
    initial.rating_min || initial.in_stock || initial.category_id));
  const [error, setError] = useState('');
  const update = (field: keyof BuyerSearchQuery, value: string | undefined) =>
    setQuery((current) => ({ ...current, [field]: value }));

  return <form noValidate onSubmit={(event) => {
    event.preventDefault();
    const normalized = { ...query, q: query.q?.trim(), page: undefined };
    const problem = searchRangeError(normalized);
    setError(problem);
    if (problem) setOpen(true);
    else onSearch(normalized);
  }}>
    <div className="sf-home-search-row">
      <Input size="large" allowClear prefix={<SearchOutlined />} value={query.q ?? ''}
        onChange={(event) => update('q', event.target.value)} placeholder="搜索商品或用途"
        aria-label="搜索商品" />
      <Button type="primary" htmlType="submit">{open ? '应用筛选' : '搜索'}</Button>
      <Button icon={<FilterOutlined />} aria-expanded={open} onClick={() => setOpen((value) => !value)}>筛选</Button>
    </div>
    {open && <div className="sf-search-filters">
      <div className="sf-search-filter-fields">
        <fieldset>
          <legend>金额区间</legend>
          <div className="sf-search-amounts">
            <Input aria-label="最低金额" placeholder="最低金额" inputMode="decimal" maxLength={18}
              value={query.price_min ?? ''} onChange={(event) => update('price_min', event.target.value.trim())} />
            <span aria-hidden="true">至</span>
            <Input aria-label="最高金额" placeholder="最高金额" inputMode="decimal" maxLength={18}
              value={query.price_max ?? ''} onChange={(event) => update('price_max', event.target.value.trim())} />
          </div>
        </fieldset>
        <label>评分
          <Select aria-label="最低评分" placeholder="不限评分" allowClear value={query.rating_min}
            onChange={(value) => update('rating_min', value)}
            options={[{ value: '4', label: '4.0 及以上' }, { value: '4.5', label: '4.5 及以上' }, { value: '4.8', label: '4.8 及以上' }]} />
        </label>
        {!!(options?.categories.length || query.category_id) && <label>类目
          <Select aria-label="类目" placeholder="全部类目" allowClear value={query.category_id}
            onChange={(value) => update('category_id', value)}
            options={options?.categories.map((cat) => ({ value: cat.id, label: cat.name }))} />
        </label>}
      </div>
      <div className="sf-search-filter-foot">
        <span>金额按商品标示币种筛选。</span>
        <Checkbox checked={query.in_stock === 'true'} onChange={(event) => update('in_stock', event.target.checked ? 'true' : undefined)}>仅有货</Checkbox>
        <Button type="link" onClick={() => {
          const reset = { q: query.q?.trim() };
          setQuery(reset);
          setError('');
          if (expanded) onSearch(reset);
        }}>清除筛选</Button>
      </div>
      {error && <p role="alert" className="sf-search-range-error">{error}</p>}
    </div>}
  </form>;
}
