// New app only. Never repoint/delete the sharetest app or change its offering.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { getUncachableRevenueCatClient } from "./revenueCatClient.mjs";

const projectId = process.env.REVENUECAT_PROJECT_ID;
assert(projectId, "REVENUECAT_PROJECT_ID must be configured.");
const base = `/projects/${projectId}`;
const packageName = "com.anyvideotranslate.app";
const offeringKey = "android_final";
const packs = [
  ["avt_minutes_15", 15, 199],
  ["avt_minutes_60b", 60, 699],
  ["avt_minutes_150", 150, 1699],
  ["avt_minutes_400", 400, 4499],
];
async function api(path, method = "GET", body) {
  const client = getUncachableRevenueCatClient();
  const result = await client[method.toLowerCase()]({
    url: path, ...(body ? { body, headers: { "Content-Type": "application/json" } } : {}),
  });
  if (result.error) throw new Error(`${method} ${path}: ${result.response.status}`);
  return result.data;
}
async function main() {
  const apps = (await api(`${base}/apps?limit=100`)).items;
  const legacy = apps.find(a => a.play_store?.package_name === "com.anyvideotranslate.sharetest");
  assert(legacy, "Existing sharetest app must be present before configuring final.");
  const productsBefore = (await api(`${base}/products?limit=100`)).items;
  const oldProducts = productsBefore.filter(p => p.app_id === legacy.id);
  const offeringsBefore = (await api(`${base}/offerings?limit=100`)).items;
  const currentBefore = offeringsBefore.filter(o => o.is_current);
  const currency = (await api(`${base}/virtual_currencies?limit=100`)).items.find(c => c.code === "minutes");
  assert(currency?.product_grants, "Existing minutes currency/grants must be available.");
  if (!process.argv.includes("--apply")) {
    console.log(JSON.stringify({ projectId, legacyPackage: legacy.play_store.package_name,
      finalAppExists: apps.some(a => a.play_store?.package_name === packageName),
      offering: offeringKey, packs, apply: false }, null, 2));
    return;
  }
  let app = apps.find(a => a.play_store?.package_name === packageName);
  if (!app) app = await api(`${base}/apps`, "POST", {
    name: "Any Video Translate Android Final", type: "play_store",
    play_store: { package_name: packageName },
  });
  const products = [];
  for (const [identifier, minutes] of packs) {
    let product = productsBefore.find(p => p.app_id === app.id && p.store_identifier === identifier);
    if (!product) product = await api(`${base}/products`, "POST", {
      app_id: app.id, store_identifier: identifier, type: "consumable",
      display_name: `${minutes} translation minutes - final Android`,
    });
    assert(product.type === "one_time" && product.one_time?.is_consumable, "Must be consumable.");
    products.push({ product, minutes });
  }
  // Updates replace grants: retain every existing grant exactly in supported fields.
  const retained = currency.product_grants.map(g => ({
    product_ids: g.product_ids, amount: g.amount, trial_amount: g.trial_amount,
    expire_at_cycle_end: g.expire_at_cycle_end,
  }));
  const existingGranted = new Set(retained.flatMap(g => g.product_ids));
  const additions = products.filter(p => !existingGranted.has(p.product.id)).map(p => ({
    product_ids: [p.product.id], amount: p.minutes, expire_at_cycle_end: false,
  }));
  if (additions.length) await api(`${base}/virtual_currencies/minutes`, "POST", {
    name: currency.name, description: currency.description,
    product_grants: [...retained, ...additions],
  });
  let offering = offeringsBefore.find(o => o.lookup_key === offeringKey);
  if (!offering) offering = await api(`${base}/offerings`, "POST", {
    lookup_key: offeringKey, display_name: "Final Android translation minute packs",
  });
  const packages = (await api(`${base}/offerings/${offering.id}/packages?limit=100`)).items;
  for (const [position, { product, minutes }] of products.entries()) {
    let pkg = packages.find(p => p.lookup_key === product.store_identifier);
    if (!pkg) pkg = await api(`${base}/offerings/${offering.id}/packages`, "POST", {
      lookup_key: product.store_identifier, display_name: `${minutes} minutes`,
      position: position + 1,
    });
    await api(`${base}/packages/${pkg.id}/actions/attach_products`, "POST", {
      products: [{ product_id: product.id, eligibility_criteria: "all" }],
    });
  }
  const keys = (await api(`${base}/apps/${app.id}/public_api_keys`)).items;
  const publicKey = keys.find(k => (k.key ?? k.api_key)?.startsWith("goog_"));
  assert(publicKey, "New Google Play public SDK key was not returned.");
  const appsAfter = (await api(`${base}/apps?limit=100`)).items;
  assert.deepEqual(appsAfter.find(a => a.id === legacy.id), legacy, "Legacy app changed.");
  const productsAfter = (await api(`${base}/products?limit=100`)).items;
  assert.deepEqual(productsAfter.filter(p => p.app_id === legacy.id), oldProducts, "Legacy products changed.");
  const offeringsAfter = (await api(`${base}/offerings?limit=100`)).items;
  assert.deepEqual(offeringsAfter.filter(o => o.is_current), currentBefore, "Current offering changed.");
  const currencyAfter = (await api(`${base}/virtual_currencies?limit=100`)).items.find(c => c.code === "minutes");
  // RevenueCat coalesces products with identical grant policies into one group.
  for (const old of retained) for (const id of old.product_ids) {
    assert(currencyAfter.product_grants.some(g => g.product_ids.includes(id) &&
      g.amount === old.amount && g.trial_amount === old.trial_amount &&
      g.expire_at_cycle_end === old.expire_at_cycle_end), "Existing product grant changed.");
  }
  const config = { packageName, scheme: "anyvideotranslate", versionCode: 1,
    revenueCatProjectId: projectId, revenueCatAppId: app.id,
    revenueCatPublicKey: publicKey.key ?? publicKey.api_key, offering: offeringKey };
  // Public SDK key only; never store the server secret in native configuration.
  await writeFile(new URL("../artifacts/blank-expo-app/android-final.json", import.meta.url),
    JSON.stringify(config, null, 2) + "\n");
  console.log(JSON.stringify({ packageName, revenueCatAppId: app.id, offering: offeringKey,
    products: products.map(p => p.product.store_identifier), legacyAppUnchanged: true,
    legacyProductsUnchanged: true, currentOfferingUnchanged: true, oldGrantsPreserved: true,
    googlePlayCredentials: "Must be connected in RevenueCat after new Play app is created." }, null, 2));
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
