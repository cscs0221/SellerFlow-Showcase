import type { Money } from './homeTypes';

// Compare decimal amounts without converting money to floating point.
export function moneyUnits(value?: Money): bigint | undefined {
  if (!value?.currency || typeof value.amount !== 'string' || !/^\d{1,14}(?:\.\d{1,4})?$/.test(value.amount)) return;
  const [whole, fraction = ''] = value.amount.split('.');
  return BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, '0'));
}

export function withinRefundBalance(amount: Money, balance?: Money) {
  const units = moneyUnits(amount);
  if (units === undefined || units <= 0n) return false;
  if (!balance) return true;
  const limit = moneyUnits(balance);
  return amount.currency === balance.currency && limit !== undefined && units <= limit;
}


export function formatAfterSalesMoney(value?: Money | null) {
  return typeof value?.amount === 'string' && typeof value.currency === 'string'
    ? `${value.currency} ${value.amount}` : '未返回';
}
