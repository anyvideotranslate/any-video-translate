import { currencyForCountry, getWebsitePricing, normalizeCountry, PACK_MINUTES } from "./website-pricing";

/**
 * Future payment adapters must populate this from the provider's SERVER-side
 * payment-method/billing records, never request bodies, IPs or browser locale.
 * Wallets backed by cards use the underlying verified card country.
 */
export type VerifiedPayment =
  | { method: "card"; cardCountry: string | null; billingCountry: string | null }
  | { method: "upi" | "netbanking"; paymentCountry: string };

export function checkoutCountry(payment: VerifiedPayment): string {
  if (payment.method === "upi" || payment.method === "netbanking") {
    if (normalizeCountry(payment.paymentCountry) !== "IN") throw new Error("Indian payment-method verification is required.");
    return "IN";
  }
  if (payment.method !== "card") throw new Error("This payment method is not configured.");
  const card = normalizeCountry(payment.cardCountry);
  const billing = normalizeCountry(payment.billingCountry);
  // An entered Indian billing address does not make a foreign/unknown card
  // eligible for Indian prices. Require provider-verified card origin.
  if (!card) throw new Error("The payment card country could not be verified.");
  if (card === "IN") return "IN";
  return billing && billing !== "IN" ? billing : card;
}

export async function getVerifiedWebCheckoutQuote(minutes: number, payment: VerifiedPayment) {
  if (!PACK_MINUTES.includes(minutes as typeof PACK_MINUTES[number])) throw new Error("Choose an active minute pack.");
  const country = checkoutCountry(payment);
  const currency = currencyForCountry(country);
  const prices = await getWebsitePricing(country);
  const pack = prices.packs.find(p => p.minutes === minutes)!;
  return {
    minutes, country, currency, amount: pack.amount,
    amountMinor: Math.round(pack.amount * 100),
    countrySource: "verified_payment" as const,
  };
}
