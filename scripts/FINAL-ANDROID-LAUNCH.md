# Final Android setup — com.anyvideotranslate.app

## Prepared in this workspace / RevenueCat

- Final Android is a **new package**, not a rename/update of sharetest.
- New RevenueCat Google Play app: **Any Video Translate Android Final**,
  package `com.anyvideotranslate.app`, in the **same existing project**.
- Four new-app consumable catalog entries and their non-expiring minute grants
  are configured. A separate **android_final** offering holds these entries.
- Final builds explicitly select that app's public SDK key and offering.
  They do not fall back to sharetest or the Test Store.
- Sharetest's app settings, products, current offering, build profiles, package,
  version code and callback remain unchanged. All existing grants are retained.
- Same production Clerk tenant, stable signed-in user ID, backend and minutes
  currency: no account migration, balance reset or new welcome-grant policy.
- Final sign-in return URI: `anyvideotranslate://sso-callback`.
  Old URI: `any-video-translate://sso-callback`. Keep both authorized.
- Build profiles: **final-internal** (APK), **final-production** (store AAB).
  Separate EAS channels; same EAS project with package-specific signing credentials.

**Current internal build:** version **1.0.1 (7)** uses
`https://anyvideotranslate.com/api/translation` and production Clerk proxy
`https://anyvideotranslate.com/api/__clerk`. A single **final-internal** APK
has finished on EAS and its packaged manifest/configuration have been inspected.
The requested removals are confirmed, but dependencies still declare CAMERA,
USE_BIOMETRIC and USE_FINGERPRINT despite no app usage. The creator has chosen to
keep this APK for phone testing; do not build a replacement APK. In the next Play
AAB, include fixes from that phone test, block these three unused permissions,
and show the final packaged merged permission list before the creator uploads it.
See [internal APK report](../docs/android/internal-apk-report.html).
The final package has its own EAS-generated signing credentials.

**Not done:** no Play Console app/product/price changes, Play upload/submission,
publication, live purchase, or native sign-in verification has been performed.
RevenueCat catalog creation does not create Google Play products or connect
Google Play credentials. Production callback authorization must be verified.

## Approved product matrix — NEW Play app only

| Exact product ID | Minutes | India INR | USD | EUR | GBP |
|---|---:|---:|---:|---:|---:|
| avt_minutes_15 | 15 | ₹199 | $3.99 | €3.99 | £3.49 |
| avt_minutes_60b | 60 | ₹699 | $9.99 | €9.99 | £8.49 |
| avt_minutes_150 | 150 | ₹1,699 | $19.99 | €19.99 | £16.99 |
| avt_minutes_400 | 400 | ₹4,499 | $44.99 | €44.99 | £38.99 |

These same IDs belong to the **new package**. Do not change the old app's prices.
Native checkout prices are Google's localized metadata, not the website/IP
estimate. Verify the actual India tax-inclusive customer price before saving.

## A. Google Play Console — you do these steps

1. Open **All apps → Create app**. Create a separate **Any Video Translate**
   app, choose its default language, select **App**, and **Free** (the app sells
   minute packs through in-app purchases). Accept the required declarations.
   Do not open/edit the sharetest listing.
2. Complete the new app's required setup: developer/merchant payments setup,
   store listing, icon/screenshots, support contact, privacy policy, account
   deletion information/URL, target audience, content rating, app access and
   Data safety. Declare the actual account, purchase and uploaded audio/video
   processing. Supply a dedicated reviewer account if required; never an admin.
   Existing policies must actually cover this new app.
3. Prepare a **final-production AAB**, with a **new package-specific upload
   keystore**. Do not select/change sharetest's signing credentials.
   From artifacts/blank-expo-app:

   ```
   pnpm dlx eas-cli build --platform android --profile final-production
   ```

   This build uploads current workspace source; it does not publish the API
   or submit to Play. Check the API and sign-in gate in section C before using
   it as a release candidate.
4. Open the **new app → Test and release → Testing → Internal testing**,
   create a draft release, enable **Play App Signing**, and upload that AAB.
   Google obtains/reserves `com.anyvideotranslate.app` from the uploaded bundle;
   the display name alone does not set the package. Verify package and version
    code **7** before continuing. Review Google's current account-specific testing
   and production-access requirements; internal testing alone is not launch approval.
   For subsequent releases, increment **android-final.json → versionCode**;
   do not change sharetest's app.json/version code.
5. Open **Monetize with Play → Products → One-time products** (older UI:
   **In-app products**). Create all four exact IDs in the matrix as consumable
   one-time minute purchases, **not subscriptions**. If asked, configure an
   active **Buy** purchase option and make it available in intended countries.
   RevenueCat already has catalog entries but Play still needs its own products.
6. For each new product, set its USD base price and explicitly set India, UK
   and eurozone prices to the matrix. Do not rely on automatic conversion.
   Review the India customer total including taxes. Activate the products and
   their purchase options. Do not edit any products under sharetest.
7. Configure the Google service account described in section B. In Play
   **Users and permissions**, give it access to **this new app** with the
   permissions specified in RevenueCat's current official credentials guide.
   Do not broaden/revoke permissions for the old app unnecessarily.
8. Add internal testers and the Google accounts used for billing to **license
   testing**. Roll out the new internal test release, share its opt-in link,
   and install it **from Play** using an opted-in tester account.
   A sideloaded APK is not proof of functioning Play purchases.

## B. RevenueCat — remaining console steps for you

1. Select the existing RevenueCat project, then **Apps & providers → Any
   Video Translate Android Final**. Confirm package `com.anyvideotranslate.app`.
   **Do not repoint** the sharetest app or create another RevenueCat project.
2. Follow RevenueCat's [Google Play service credentials guide](https://www.revenuecat.com/docs/service-credentials/creating-play-service-credentials).
   Enable the required Google APIs, create/configure the service account,
   grant access to the **new Play app**, and upload its JSON credential directly
   into this **new RevenueCat app**. Do not paste that JSON into chat or the
   mobile client. Wait for Google's permission propagation and a passing
   RevenueCat credentials check.
3. In **Product catalog**, filter/select the **new Android app**. Confirm the
   four store IDs match the active Play products exactly and refresh/import
   store details if necessary. Resolve any purchase-option mapping requested
   by the modern one-time-product UI against the actual Play Buy option.
   Prices must be edited in Play, not as independent RevenueCat INR prices.
4. Under **Offerings → android_final**, verify four packages with lookup keys
   matching the four IDs. Each must reference a product from the **new app**.
   **Do not make it the project's current offering** or detach old products
   from `default`; final code selects android_final explicitly.
5. Under virtual currency **minutes**, verify the new product grants are
    **900 / 3600 / 9000 / 24000 seconds** (15 / 60 / 150 / 400 minutes),
    with no expiry. The seconds ledger uses unit version 2. All legacy/sharetest grants must
   remain. RevenueCat may group products sharing identical grants; check
   each product's effective amount rather than assuming one row per product.
6. Keep the project's existing server billing/customer permissions and
   webhook integration if already configured. Verify events from the new app
   reach the same account/credit system. Never grant credits twice by adding
   a second manual webhook crediting path.

## C. Sign-in and release checks — mandatory before launch

The final build currently uses the existing published API. Today's Android
setup does **not** publish development backend changes, including the approved
Malayalam timing/meaning changes or staged website INR display prices. Confirm
the intended backend release separately before calling this a launch build.

1. Keep the existing **production Clerk tenant** and Google sign-in provider.
   Do not create new authentication accounts/tenants just for this package.
2. Verify the production native redirect authorization includes
   **anyvideotranslate://sso-callback**, alongside the untouched legacy URI
   **any-video-translate://sso-callback**. The client URI has been updated,
   but that alone is not proof that the production tenant allows it.
   Use the Replit-managed native authentication configuration; if it does not
   expose this allowlist, server-side tenant registration is still a blocker.
   Do not replace Google OAuth credentials as a workaround.
3. Install both apps. In the final app, test Google sign-in from signed-out,
   cancellation, retry, background/return and restart. The browser must return
   to the **final** app, not sharetest. Check an existing account's minute
   balance is retained and that signing in does not grant welcome minutes twice.
4. Check Play supplies the correct regional currency/price before confirmation.
   Make a **license-tester purchase of each pack**, checking one grant of
   15/60/150/400, consumable repurchase, duplicate callback handling, pending
   and cancelled purchase states, and unchanged old-app operation.
   New package purchases are distinct store transactions; old credited account
   minutes remain account-owned. An old subscription/purchase is not automatically
   transferred to a new Play package.
5. Verify translation, Android incoming shares, Library playback/export,
   exact-cost confirmation and credit settlement on the final build.
   Existing unlimited owner testing must not hide real tester billing errors.
6. Review/release to production only after console setup and device checks pass.
   No production rollout or backend publication is authorized by this checklist.

### Current verification scope

Local checks prove resolved package/version/origin/scheme/key/offering separation,
permission blocking, min:sec reserved displays, and that legacy build configuration
is unchanged. Save/share, preparation, audio, intake, preview isolation, minute-pack
and error-message checks pass. They cannot prove installed-device OAuth, Play
credentials, localized checkout or real purchases.

Data-safety worksheet: [Draft — not submitted](../docs/android/play-data-safety-draft.html).
Processor/log/device-record retention and a public deletion-request resource are
explicit review gates, not assumed complete.
