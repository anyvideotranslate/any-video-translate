import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { reconcile } from "./reconcile.mjs";
import { providerSecondsPlan } from "./provider-plan.mjs";

const root = ".migration-backup/seconds-billing/";
const inputs = ["production-refreshed-before.json", "revenuecat-refreshed-before.json", "development-refreshed-before.json"];
const raw = await Promise.all(inputs.map(name => readFile(root + name, "utf8")));
const [db, provider, development] = raw.map(text => JSON.parse(text));
const combined = { ...db, captured_at: {production:db.captured_at,development:development.captured_at} };
for (const [key,value] of Object.entries(db)) if(Array.isArray(value)) {
  if(!Array.isArray(development[key]))throw Error(`Missing development ledger ${key}`);
  combined[key]=[...value,...development[key]];
}
if(db.unit_version!==development.unit_version)throw Error("The databases have different billing units.");
const report = reconcile(combined, provider);
report.database_environments=["production","development"];
report.per_database = {
  production: reconcile(db, {...provider,customers:[]}),
  development: reconcile(development, {...provider,customers:[]}),
};
const plan = providerSecondsPlan(provider);
// Customer-level instructions stay private; downloadable reports are aggregates.
await writeFile(`${root}provider-seconds-plan.json`, JSON.stringify(plan,null,2), {mode:0o600});
report.provider_grants = plan.product_grants.map((g,i) => ({
  products:g.product_ids.length, before_minutes:plan.before_product_grants[i].amount,
  expected_seconds:plan.before_product_grants[i].amount*60, proposed_seconds:g.amount, difference_seconds:0,
  trial_before:plan.before_product_grants[i].trial_amount, trial_after:g.trial_amount,
  expiry_preserved:g.expire_at_cycle_end === plan.before_product_grants[i].expire_at_cycle_end }));
report.scope = "entire-shared-revenuecat-project";
report.backup_files = inputs.map((name, i) => ({ name, sha256: createHash("sha256").update(raw[i]).digest("hex") }));
const out = "generated-artifacts/seconds-billing";
await mkdir(out, { recursive: true });
await writeFile(`${out}/dry-run-reconciliation.json`, JSON.stringify(report, null, 2));
await writeFile(`${out}/dry-run-reconciliation.csv`,
  "Category,Records,Before minutes,Expected seconds,Proposed seconds,Difference seconds\n" +
  report.categories.map(r => [r.category, r.records, r.before_minutes, r.expected_seconds,
    r.proposed_seconds, r.difference_seconds].join(",")).join("\n") + "\n");
const productionIds = new Set(Object.values(db).filter(Array.isArray)
  .flatMap(rows => rows.map(r => r.user_id)).filter(Boolean));
const scopedProvider = { ...provider, customers: provider.customers.filter(c => productionIds.has(c.id)) };
const scopedReport = reconcile(db, scopedProvider);
scopedReport.scope = "production-linked-wallets-only";
scopedReport.backup_files = report.backup_files;
scopedReport.excluded_provider_wallets = provider.customers.length - scopedProvider.customers.length;
scopedReport.excluded_balance_minutes = report.total_balance_before_minutes - scopedReport.total_balance_before_minutes;
await writeFile(`${out}/dry-run-production-linked.json`, JSON.stringify(scopedReport, null, 2));
await writeFile(`${out}/dry-run-production-linked.csv`,
  "Category,Records,Before minutes,Expected seconds,Proposed seconds,Difference seconds\n" +
  scopedReport.categories.map(r => [r.category, r.records, r.before_minutes, r.expected_seconds,
    r.proposed_seconds, r.difference_seconds].join(",")).join("\n") + "\n");
console.log(JSON.stringify(report, null, 2));
