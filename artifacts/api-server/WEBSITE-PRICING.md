# Website display prices

The existing PostgreSQL database holds `website_prices`. This table is separate
from Android products, purchased credits and checkout. Nothing reads Google Play.
The public `GET /api/pricing` endpoint only reads this table.

## Edit prices without changing code

Open the database data editor and edit `amount` for the desired `currency` and
`minutes` row in `website_prices`. Amounts use major currency units: `1.99` means
USD 1.99 or EUR 1.99, and `199.00` means INR 199. Preserve all 16 active rows.
The server reads changed data within 30 seconds; reload Pricing afterward.
No rebuild or server restart is required.

Edit the database used by the relevant environment. Development edits do not
automatically change published data. Approved catalog replacements use a
versioned startup migration in each environment; republish to apply this update
to the live server. It replaces old display rows once, including the retained
60-minute row's price, and preserves later administrator edits and free minutes.

Active packs: 15 / 60 / 150 / 400 minutes. See
`scripts/GOOGLE-PLAY-MINUTE-PACKS.md` for the approved amounts and store IDs.

The approved INR replacement is ₹199 / ₹699 / ₹1,699 / ₹4,499.
`approvedIndianPrices` applies these four rows once per database environment at
startup, including production. Other currencies, minute counts, credit settings,
customer balances and later administrator edits remain unchanged.
Website Pricing and translation cost estimates consume the same backend
table/API. Android purchase totals are independent: they come
from RevenueCat's Google Play product metadata, not this table.
Totals use two decimals except whole INR totals; per-minute rates always use
two decimals, including fractional INR. The private administration test area
shows all four currencies from this same table.

## Country selection

India uses INR; the UK uses GBP; eurozone countries and their eurozone territories
use EUR (including Bulgaria); all other or unknown countries use USD.
Host geo headers are preferred, followed by a local IP-country database. No
third-party IP lookup calls are made. VPNs/proxies can affect the estimate.
There is no currency selector or override. This estimate is never used to
authorize purchases or decide a final checkout charge.

`GET /api/pricing?currency=GBP` returns 400: currency is country-selected only.
Missing/invalid database prices return 503 rather
than fictitious prices. Responses are private/no-store to avoid country cache
leaks; server-side price rows are cached globally for 30 seconds.

The table is an interim website price source. Later a web payment provider can
replace it without changing the endpoint's country/currency/pack contract.

## Future web checkout

Web payments are not connected. The internal `web-checkout-policy.ts` helper
accepts only server-verified payment details, never an IP or display currency.
The future payment adapter MUST retrieve card issuer country and verified
billing details from the payment provider, obtain a server quote before creating
the charge, and bind that exact currency/minor-unit amount to the payment.
If the payment method changes, verify it again and regenerate the quote before
confirmation. Grant credits only after the provider verifies successful payment.
Do not expose this helper as an endpoint accepting client-asserted card countries.

Indian cards and verified Indian UPI/netbanking methods qualify for INR.
Foreign cards use their international billing country's price; an Indian
billing address on a foreign card falls back to that card's international country.
Unknown card origin fails closed rather than granting an Indian discount.
Card-backed wallets use their underlying verified card. Unsupported payment
methods require a verified adapter; do not infer eligibility from wallet names.
No VPN detection or blocking is used.
