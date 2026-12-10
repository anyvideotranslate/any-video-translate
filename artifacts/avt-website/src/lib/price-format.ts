const symbols = { USD: "$", EUR: "€", GBP: "£", INR: "₹" } as const;
export type PriceCurrency = keyof typeof symbols;

function formatter(currency: PriceCurrency, minimumFractionDigits: number, maximumFractionDigits: number) {
  return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", {
    style: "currency", currency, currencyDisplay: "narrowSymbol",
    minimumFractionDigits, maximumFractionDigits,
  });
}

// Pack totals use standard whole rupees or two decimal places.
// Never use the browser's locale for website price formatting.
export function formatPackPrice(amount: number, currency: PriceCurrency) {
  const decimals = currency === "INR" ? 0 : 2;
  return formatter(currency, decimals, decimals).format(amount);
}

// A fractional per-minute rate is not a whole-rupee checkout total.
// Rates always have two decimals, including fractional rupees.
export function formatPerMinutePrice(amount: number, minutes: number, currency: PriceCurrency) {
  return formatter(currency, 2, 2).format(amount / minutes);
}
