import { describe, expect, it } from 'vitest';
import {
  buildAiGuideUrl,
  buildBuyerSearchUrl,
  buildProductPath,
  formatMoney,
  formatQueryTime,
  getStockPresentation,
} from '../pages/buyer/buyerHomeUtils';

describe('买家首页展示工具', () => {
  it('价格按币种展示并保留服务端金额', () => {
    const usd = formatMoney({ amount: '89.00', currency: 'USD' });
    expect(usd).toContain('89.00');
    expect(usd).toContain('US$');

    const jpy = formatMoney({ amount: '27800', currency: 'JPY' });
    expect(jpy).toContain('27,800');
  });

  it('库存展示只使用库存状态', () => {
    expect(getStockPresentation({ stock_status: 'out_of_stock' })).toEqual({
      label: '暂时缺货',
      className: 'tag gray',
    });
    expect(getStockPresentation({ stock_status: 'unknown' })).toEqual({
      label: '库存待确认',
      className: 'tag gray',
    });
    expect(getStockPresentation({ stock_status: 'in_stock' })).toEqual({
      label: '有货',
      className: 'tag ok',
    });
  });

  it('搜索入口只传递非空筛选条件', () => {
    const url = buildBuyerSearchUrl({
      q: '车顶 200W',
      store_id: 'store_us',
      category_id: undefined,
      page: 1,
    });
    expect(url).toContain('/buyer/search?');
    expect(url).toContain('q=%E8%BD%A6%E9%A1%B6+200W');
    expect(url).toContain('store_id=store_us');
    expect(url).toContain('page=1');
    expect(url).not.toContain('category_id');
    expect(buildBuyerSearchUrl({})).toBe('/buyer/search');
  });

  it('商品详情和 AI 咨询入口携带正确上下文', () => {
    expect(buildProductPath('prod_1')).toBe('/buyer/products/prod_1');
    expect(
      buildAiGuideUrl({ productId: 'prod_1', storeId: 'store_us' }),
    ).toBe('/buyer/ai-guide?product_id=prod_1&store_id=store_us');
    expect(buildAiGuideUrl()).toBe('/buyer/ai-guide');
  });

  it('查询时间无效时明确显示未知', () => {
    expect(formatQueryTime('not-a-date')).toBe('时间未知');
  });
});
