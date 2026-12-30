import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PromotionBreakdown, type Promotion } from './PromotionBreakdown';

it('groups SKU evidence, highlights conflicts and discloses the sample limit', () => {
  const promotion: Promotion = {
    counts: { hold: 11, check: 0, candidate: 1 }, conflicts: 1,
    rows: ['candidate', 'hold'].map((status, i) => ({
      status: status as 'candidate' | 'hold', sku: 'SKU-' + i, title: '旅行杯', conflict: i === 1,
      sales: '本期 30 件', inventory: '库存依据', logistics: '货件依据', action: '核对数量',
    })),
  };
  const markup = renderToStaticMarkup(createElement(PromotionBreakdown, { promotion }));
  expect(markup).toContain('暂缓促销 · 11 个 SKU');
  expect(markup).toContain('展示前 1 个');
  expect(markup).not.toContain('待核对');
  expect(markup.indexOf('SKU-1')).toBeLessThan(markup.indexOf('SKU-0'));
  expect(markup).toContain('销量增长，供货有风险');
  expect(markup).toContain('货件依据');
  expect(renderToStaticMarkup(createElement(PromotionBreakdown, {
    promotion: { ...promotion, rows: [] },
  }))).toBe('');
});
