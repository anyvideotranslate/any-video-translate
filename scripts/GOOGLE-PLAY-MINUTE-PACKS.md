# Google Play products for Any Video Translate

**Archived sharetest instructions. Do not apply the price/catalog editing steps
below to sharetest.** The creator now requires that app to remain untouched.
For the new `com.anyvideotranslate.app` app, use
[FINAL-ANDROID-LAUNCH.md](FINAL-ANDROID-LAUNCH.md) instead. Do not rerun the old
sharetest seed script as part of final-app setup.

The RevenueCat Android app currently points to `com.anyvideotranslate.sharetest`.
Use the matching app in Play Console. Do not silently change this package name.

Create these four **one-time, consumable in-app products**, not subscriptions.
Each purchase adds non-expiring `minutes` currency in RevenueCat:

| Product ID (exact) | Suggested name | Minutes granted | USD | EUR | GBP | INR |
|---|---|---:|---:|---:|---:|---:|
| `avt_minutes_15` | 15 translation minutes | 15 | 3.99 | 3.99 | 3.49 | 199 |
| `avt_minutes_60b` | 60 translation minutes | 60 | 9.99 | 9.99 | 8.49 | 699 |
| `avt_minutes_150` | 150 translation minutes | 150 | 19.99 | 19.99 | 16.99 | 1699 |
| `avt_minutes_400` | 400 translation minutes | 400 | 44.99 | 44.99 | 38.99 | 4499 |

**Staged development prices only:** the new INR column is NOT applied to Google
Play, RevenueCat or the published database. Applying India price edits in Play
can change the store's live charge without publishing a new APK. Wait for launch
approval (or use separately configured testing products).

For the INR-only update, edit the **existing** exact product IDs above. In Play
Console, select the matching app, open Monetize with Play → Products → One-time
products (In-app products in the older UI), open the active Buy purchase option,
and override only India's INR price to the listed total. Review the tax-inclusive
customer price before saving. Do not change the base USD price, automatically
recalculate other countries, create replacement SKUs, or modify grants/minutes.

RevenueCat → Product catalog: keep these same four Google Play products and the
same `default` offering/package attachments. Google Play-backed prices come from
the store/SDK; do not create a separate RevenueCat INR price. Refresh/import store
product details if the dashboard offers it after Play's prices propagate. Under
virtual currency `minutes`, confirm grants remain 15, 60, 150 and 400; preserve
all legacy grants. Do not delete/replace Test Store products as a workaround:
Test Store prices are separate and immutable. A fresh store reload in the Android
app must display Play's new India metadata before a purchase is confirmed.

60 minutes is Most popular; 400 minutes is Best value.

1. In the app's Monetize / Products / One-time products area, create each exact
   product ID and provide its name and description. Configure a Buy purchase
   option if the console requests one.
2. Set and activate the regional prices yourself. Explicitly override India,
   the UK and eurozone prices; automatic currency conversion does not reproduce
   this approved matrix. Set the international USD base price as listed.
3. Activate the products/purchase options and make them available in the app's
   intended release/testing track. RevenueCat creation does not create or
   activate products in Google Play.
4. Finish RevenueCat's Google Play service-account connection. Catalog access
   alone does not establish working store credentials or runtime credit access.
5. Release the updated Android app with the new product choices and verify a
   Google Play test purchase. Native prices and currency come from Play's
   localized product metadata, not the website's display/IP estimate.

RevenueCat's current `default` offering contains only these four products.
Existing `avt_minutes_10`, `avt_minutes_60`, `avt_minutes_200` and
`avt_minutes_500` products and their original minute grants are retained.
Do not delete them or detach their grants: historical and pending purchases
must still be processed. Already credited balances remain unchanged.

Web checkout is not connected. When it is, verified card/billing data must
select the charged price; Indian pricing requires an Indian card or verified
Indian payment method. IP-based currency is display-only. No VPN blocking.
