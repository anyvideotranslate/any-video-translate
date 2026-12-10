import { ReplitConnectors } from "@replit/connectors-sdk";

// Run once (and safely rerun) with `node scripts/seed-minute-packs.mjs`.
// Store prices are intentionally NOT created here: Google Play owns local prices.
const connector = new ReplitConnectors();
const packs = [
  { minutes: 15, identifier: "avt_minutes_15" },
  { minutes: 60, identifier: "avt_minutes_60b" },
  { minutes: 150, identifier: "avt_minutes_150" },
  { minutes: 400, identifier: "avt_minutes_400" },
];
const legacyIds = new Set(["avt_minutes_10", "avt_minutes_60", "avt_minutes_200", "avt_minutes_500"]);

async function api(path, method = "GET", body) {
  const response = await connector.proxy("revenuecat", `/v2${path}`, {
    method,
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  const result = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(result)}`);
  return result;
}

async function main() {
  const projects = await api("/projects?limit=100");
  const project = projects.items.find((item) => item.name === "project-Ewf5dn4D");
  if (!project) throw new Error("Existing Any Video Translate RevenueCat project was not found.");
  const path = `/projects/${project.id}`;
  const apps = await api(`${path}/apps?limit=100`);
  let play = apps.items.find((app) => app.type === "play_store" && app.play_store?.package_name === "com.anyvideotranslate.sharetest");
  if (!play) {
    play = await api(`${path}/apps`, "POST", {
      name: "Any Video Translate Android",
      type: "play_store",
      play_store: { package_name: "com.anyvideotranslate.sharetest" },
    });
  }
  const existingProducts = (await api(`${path}/products?limit=100`)).items;
  const products = [];
  for (const { minutes, identifier } of packs) {
    let product = existingProducts.find((item) => item.app_id === play.id && item.store_identifier === identifier);
    if (!product) product = await api(`${path}/products`, "POST", {
      app_id: play.id,
      store_identifier: identifier,
      type: "consumable",
      display_name: `${minutes} translation credits (${identifier})`,
    });
    // RevenueCat normalizes Google Play consumables to one_time with this flag.
    if (product.type !== "one_time" || product.one_time?.is_consumable !== true) {
      throw new Error(`${identifier} is not consumable.`);
    }
    products.push({ minutes, product });
  }
  const currencyList = await api(`${path}/virtual_currencies?limit=100`);
  const grants = products.map(({ minutes, product }) => ({
    product_ids: [product.id], amount: minutes, expire_at_cycle_end: false,
  }));
  const currency = currencyList.items.find((item) => item.code === "minutes");
  if (currency) {
    // Updating product_grants replaces the list: retain legacy and unrelated
    // grants, including expiry/trial policy, so old purchases still work.
    const activeIds = new Set(products.map(({ product }) => product.id));
    const retained = currency.product_grants.map(g => ({
      product_ids: g.product_ids.filter(id => !activeIds.has(id)),
      amount: g.amount, trial_amount: g.trial_amount,
      expire_at_cycle_end: g.expire_at_cycle_end,
    })).filter(g => g.product_ids.length > 0);
    await api(`${path}/virtual_currencies/minutes`, "POST", {
      name: currency.name, description: currency.description, product_grants: [...retained, ...grants],
    });
  } else {
    await api(`${path}/virtual_currencies`, "POST", {
      code: "minutes", name: "Minutes",
      description: "Non-expiring translation credits", product_grants: grants,
    });
  }
  const offerings = (await api(`${path}/offerings?limit=100`)).items;
  let offering = offerings.find((item) => item.lookup_key === "default");
  if (!offering) offering = await api(`${path}/offerings`, "POST", {
    lookup_key: "default", display_name: "Translation minute packs",
  });
  const packages = (await api(`${path}/offerings/${offering.id}/packages?limit=100`)).items;
  for (const { minutes, product } of products) {
    const identifier = product.store_identifier;
    let pkg = packages.find((item) => item.lookup_key === identifier);
    if (!pkg) pkg = await api(`${path}/offerings/${offering.id}/packages`, "POST", {
      lookup_key: identifier, display_name: `${minutes} minutes${minutes === 60 ? " - Most popular" : minutes === 400 ? " - Best value" : ""}`, position: packs.findIndex(p => p.minutes === minutes) + 1,
    });
    await api(`${path}/packages/${pkg.id}/actions/attach_products`, "POST", {
      products: [{ product_id: product.id, eligibility_criteria: "all" }],
    });
  }
  // Only remove packages from the display offering. Never delete/archive the
  // legacy products or detach their virtual-currency grants.
  for (const pkg of packages.filter(p => legacyIds.has(p.lookup_key))) {
    await api(`${path}/packages/${pkg.id}`, "DELETE");
  }
  if (!offering.is_current) {
    await api(`${path}/offerings/${offering.id}`, "POST", { is_current: true });
  }
  const keys = await api(`${path}/apps/${play.id}/public_api_keys`);
  // Public SDK key is intentionally not printed to logs; configure it with
  // EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY in workspace environment settings.
  console.log(JSON.stringify({
    projectId: project.id, playAppId: play.id,
    products: products.map(({ minutes, product }) => ({ minutes, id: product.id, identifier: product.store_identifier })),
    currency: "minutes", offering: "default", legacyProductsPreserved: true, publicKeyAvailable: keys.items.length > 0,
  }, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });