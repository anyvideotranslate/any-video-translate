// Only active purchase choices; RevenueCat retains legacy purchase grants.
export const productIds = ['avt_minutes_15', 'avt_minutes_60b', 'avt_minutes_150', 'avt_minutes_400'] as const;
export type ProductId = typeof productIds[number];
export const minutesForProduct: Record<ProductId, number> = {
  avt_minutes_15: 15, avt_minutes_60b: 60, avt_minutes_150: 150, avt_minutes_400: 400,
};

export function packageProductId(item: { product: { identifier: string } }): ProductId | null {
  const product = item.product.identifier.split(':')[0];
  return productIds.find(id => id === product) ?? null;
}

export function storePerMinute(price: number, currency: string, minutes: number): string {
  if (!Number.isFinite(price) || price <= 0 || !/^[A-Z]{3}$/.test(currency) || minutes <= 0) {
    throw new Error('Google Play returned an invalid price. Please reload Minutes.');
  }
  return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency', currency, currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(price / minutes);
}
