import {createHash,randomUUID} from "node:crypto";
import {pool} from "@workspace/db";
import {billingConfiguration} from "./billing-units";
import {simulateConversion} from "../../../../scripts/billing-seconds/reconcile.mjs";
import {providerSecondsPlan,grantPolicyIdentity} from "../../../../scripts/billing-seconds/provider-plan.mjs";
import {convertWallet,restoreWallet,type CutoverWallet} from "./billing-cutover-wallets";
import {providerSnapshot,rawWallet,cutoverAdjustment,currencyGrants,setCurrencyGrants} from "./billing-cutover-provider";
type Json=Record<string,unknown>;
type Client=Pick<typeof pool,"query">;
const fields:Record<string,string[]>={
  translation_credit_reservations:["minutes","promo_minutes","partial_original_minutes","refunded_paid_minutes"],
  translation_starter_grants:["granted_minutes","guest_remaining_minutes"],
  translation_promo_grants:["minutes","remaining_minutes"],translation_promo_allocations:["minutes"],
  translation_credit_settings:["welcome_minutes"],african_minute_grants:["minutes"],
};
const keys:Record<string,string[]>={
  translation_credit_reservations:["job_id"],translation_starter_grants:["user_id"],
  translation_promo_grants:["id"],translation_promo_allocations:["job_id","grant_id"],
  translation_credit_settings:["id"],african_minute_grants:["id"],
  translation_web_history:["job_id"],account_deletion_state:["user_id"],minute_history_references:["reference"],
  translation_billing_worker:["worker_name"],
};
function rows(snapshot:Json,table:string):Json[] {
  const data=snapshot[table];
  if(!Array.isArray(data))throw new Error("Missing backup table.");
  return data as Json[];
}
function canonical(v:unknown):string {
  if(v===null||typeof v!=="object")return JSON.stringify(v);
  if(Array.isArray(v))return `[${v.map(canonical).join(",")}]`;
  const obj=v as Json;
  return `{${Object.keys(obj).sort().map(k=>`${JSON.stringify(k)}:${canonical(obj[k])}`).join(",")}}`;
}
export const backupHash=(v:unknown)=>createHash("sha256").update(canonical(v)).digest("hex");
function same(a:unknown,b:unknown,message:string) {
  if(canonical(a)!==canonical(b))throw new Error(message);
}
export async function databaseSnapshot(client:Client) {
  const snapshot:Json={unit_version:1,captured_at:new Date().toISOString()};
  for(const table of Object.keys(keys))
    snapshot[table]=(await client.query(`SELECT to_jsonb(t) AS row FROM "${table}" t`)).rows.map(r=>r.row);
  return snapshot;
}
export function money(snapshot:Json) {
  return [
    ...Object.entries(fields).map(([table,names])=>rows(snapshot,table).map(row=>
      Object.fromEntries([...keys[table],...names].map(name=>[name,row[name]]))).sort((a,b)=>canonical(a).localeCompare(canonical(b)))),
    rows(snapshot,"translation_web_history").map(row=>{
      const state=row.state as Json|null;
      return {job_id:row.job_id,state:state ? Object.fromEntries(
        ["minutes","consumed_minutes","released_minutes","unit_version"].filter(k=>Object.hasOwn(state,k)).map(k=>[k,state[k]])) : null};
    }).sort((a,b)=>String(a.job_id).localeCompare(String(b.job_id))),
  ];
}
async function requirePaused(client:Client) {
  const configuration=await billingConfiguration(client);
  if(!configuration.paused)throw new Error("Financial maintenance is required.");
  const holds=await client.query(`SELECT 1 FROM translation_credit_reservations WHERE status=ANY($1::text[]) LIMIT 1`,
    [["reserved","settling","settlement_uncertain","settlement_applied","cancel_requested","refund_pending"]]);
  if(holds.rows.length)throw new Error("Finish or safely cancel existing jobs before cutover.");
  return configuration;
}
async function exclusive<T>(fn:(client:Client)=>Promise<T>) {
  const client=await pool.connect();
  const lock=await client.query("SELECT pg_try_advisory_lock(hashtextextended('billing-currency-cutover-v2',0)) AS acquired");
  if(!lock.rows[0]?.acquired){client.release();throw new Error("Another cutover operation is running.");}
  try{return await fn(client);}
  finally {await client.query("SELECT pg_advisory_unlock(hashtextextended('billing-currency-cutover-v2',0))");client.release();}
}
export async function prepareCutover(actor:string,developmentHash:string) {
  if(!/^[a-f0-9]{64}$/.test(developmentHash))throw new Error("A fresh development backup SHA-256 is required.");
  return exclusive(async client=>{
    if((await requirePaused(client)).version!==1)throw new Error("This ledger is not in minutes.");
    const existing=await client.query("SELECT id FROM billing_cutover_runs LIMIT 1");
    if(existing.rows.length)throw new Error("A cutover run already exists. Resume or recover it; do not replace its evidence.");
    const db=await databaseSnapshot(client),provider=await providerSnapshot();
    for(const [table,names]of Object.entries(keys))for(const row of rows(db,table))
      if(names.some(name=>row[name]===undefined||row[name]===null))throw new Error("Backup primary-key mapping is incomplete.");
    const plan=providerSecondsPlan(provider);
    const guest=rows(db,"translation_starter_grants").reduce((n,r)=>n+Number(r.guest_remaining_minutes??0),0);
    const promos=rows(db,"translation_promo_grants").filter(r=>new Date(String(r.expires_at))>new Date()).reduce((n,r)=>n+Number(r.remaining_minutes),0);
    const total=plan.wallets.reduce((n,w)=>n+w.before,0)+guest+promos+10;
    if(total!==87)throw new Error("STOP: fresh balances do not match the approved 87 minutes.");
    const after=simulateConversion(db,provider);
    for(const [table,names]of Object.entries(fields))for(const row of rows(after.db,table))for(const name of names)
      if(row[name]!==null && (!Number.isSafeInteger(row[name]) || Number(row[name])>2147483647))
        throw new Error("Converted ledger amount exceeds supported bounds.");
    for(const wallet of plan.wallets)
      if(await rawWallet(wallet.customer_id)!==wallet.before)throw new Error("Wallet changed while preparing backup.");
    const snapshot={database:db,provider,development:{hash:developmentHash,before_minutes:10},total_before_minutes:total};
    const id=randomUUID(),hash=backupHash(snapshot);
    await client.query("BEGIN");
    try {
      await client.query(`INSERT INTO billing_cutover_runs(id,status,backup_hash,snapshot,authorized_by)
        VALUES($1,'prepared',$2,$3::jsonb,$4)`,[id,hash,JSON.stringify(snapshot),actor]);
      for(const wallet of plan.wallets)await client.query(`INSERT INTO billing_unit_conversions
        (operation_key,user_id,unit_version,before_amount,expected_amount,status)
        VALUES($1,$2,2,$3,$4,'prepared')`,
        [`seconds-billing:v2:${id}:wallet:${wallet.customer_id}`,wallet.customer_id,wallet.before,wallet.expected_after]);
      await client.query("COMMIT");
    } catch(error) {await client.query("ROLLBACK");throw error;}
    return {id,hash,total_before_minutes:total};
  });
}
async function run(client:Client,id:string) {
  const data=(await client.query("SELECT * FROM billing_cutover_runs WHERE id=$1",[id])).rows[0];
  if(!data)throw new Error("Cutover run not found.");
  return data as {id:string;status:string;backup_hash:string;snapshot:{database:Json;provider:Json};restored:boolean;development_verified:boolean};
}
async function wallets(client:Client,id:string) {
  return (await client.query(`SELECT * FROM billing_unit_conversions WHERE operation_key LIKE $1 ORDER BY user_id`,
    [`seconds-billing:v2:${id}:wallet:%`])).rows as CutoverWallet[];
}
function walletIO(client:Client) {
  return {read:rawWallet,adjust:cutoverAdjustment,mark:async(key:string,status:string)=>{
    await client.query("UPDATE billing_unit_conversions SET status=$2,verified_at=CASE WHEN $2='verified' THEN now() ELSE verified_at END WHERE operation_key=$1",[key,status]);
  }};
}
export async function writeLedger(client:Client,snapshot:Json,version:number,cutoverAt:string|null) {
  for(const [table,names]of Object.entries(fields))for(const row of rows(snapshot,table)) {
    const params=[...keys[table].map(k=>row[k]),...names.map(k=>row[k])];
    const result=await client.query(`UPDATE "${table}" SET ${names.map((name,i)=>`"${name}"=$${keys[table].length+i+1}`).join(",")}
      WHERE ${keys[table].map((k,i)=>`"${k}"=$${i+1}`).join(" AND ")}`,params);
    if(result.rowCount!==1)throw new Error("Ledger row changed. Keep billing paused.");
  }
  for(const row of rows(snapshot,"translation_web_history")) {
    const state=row.state as Json|null;
    const owned=["minutes","consumed_minutes","released_minutes","unit_version"];
    const patch=state ? Object.fromEntries(owned.filter(k=>Object.hasOwn(state,k)).map(k=>[k,state[k]])) : {};
    // Do not overwrite watched flags, refreshed media URLs or other read-side
    // metadata which may legitimately change while saved videos remain usable.
    await client.query(`UPDATE translation_web_history SET state=CASE WHEN state IS NULL THEN NULL
      ELSE (state-$3::text[]) || $2::jsonb END WHERE job_id=$1`,
      [row.job_id,JSON.stringify(patch),owned]);
  }
  await client.query("UPDATE translation_credit_settings SET unit_version=$1,financial_state='paused',seconds_cutover_at=$2 WHERE id=1",[version,cutoverAt]);
}
export async function convertCutover(id:string,hash:string,restoreMinutes:number) {
  return exclusive(async client=>{
    const cfg=await requirePaused(client),data=await run(client,id);
    if(data.backup_hash!==hash||restoreMinutes!==87)throw new Error("Matching successful 87-minute restore proof is required.");
    if(data.status==="restored")throw new Error("This recovered run cannot be replayed.");
    const plan=providerSecondsPlan(data.snapshot.provider);
    const ws=await wallets(client,id);
    if(ws.length!==plan.wallets.length)throw new Error("Wallet journal is incomplete.");
    const target=simulateConversion(data.snapshot.database,data.snapshot.provider).db;
    if(cfg.version===1)same(money(await databaseSnapshot(client)),money(data.snapshot.database),"Ledger changed after backup.");
    else same(money(await databaseSnapshot(client)),money(target),"Converted ledger differs from its approved values.");
    const current=await currencyGrants(),original=(data.snapshot.provider.currencies as Json[]).find(c=>c.code==="minutes")!;
    if(grantPolicyIdentity(current.product_grants)===grantPolicyIdentity(original.product_grants))
      await setCurrencyGrants(String(current.code),plan.product_grants);
    else same(grantPolicyIdentity(current.product_grants),grantPolicyIdentity(plan.product_grants),"Grant policy changed outside the cutover.");
    same(grantPolicyIdentity((await currencyGrants()).product_grants),grantPolicyIdentity(plan.product_grants),"Updated grants were not verified.");
    await client.query("UPDATE billing_cutover_runs SET restored=true,status='converting' WHERE id=$1",[id]);
    for(const wallet of ws)await convertWallet(wallet,walletIO(client));
    if(cfg.version===1) {
      await client.query("BEGIN");
      try{
        await writeLedger(client,target,2,new Date().toISOString());
        same(money(await databaseSnapshot(client)),money(target),"Measured ledger reconciliation failed.");
        await client.query("UPDATE billing_cutover_runs SET status='converted' WHERE id=$1",[id]);
        await client.query("COMMIT");
      }catch(error){await client.query("ROLLBACK");throw error;}
    }else await client.query("UPDATE billing_cutover_runs SET status='converted' WHERE id=$1",[id]);
    return measureCutover(client,id);
  });
}
async function measureCutover(client:Client,id:string) {
  const data=await run(client,id),ws=await wallets(client,id);
  // Avoid a simultaneous burst of customer-balance reads after conversion.
  // Reporting and activation must not exhaust the provider's read quota.
  const actual:number[]=[];
  for(const wallet of ws){
    await new Promise(resolve=>setTimeout(resolve,250));
    actual.push(await rawWallet(wallet.user_id));
  }
  ws.forEach((w,i)=>{if(actual[i]!==w.expected_amount)throw new Error("Measured provider balance differs from plan.");});
  const guest=Number((await client.query("SELECT coalesce(sum(guest_remaining_minutes),0)::text AS amount FROM translation_starter_grants")).rows[0].amount);
  return {run_id:id,provider_before_minutes:ws.reduce((n,w)=>n+w.before_amount,0),
    provider_measured_seconds:actual.reduce((a,b)=>a+b,0),production_guest_measured_seconds:guest,
    development_verified:data.development_verified,financial_state:"paused",unit_version:(await billingConfiguration(client)).version};
}
export async function verifyCutoverForActivation(id:string) {
  return exclusive(async client=>{
    const cfg=await requirePaused(client),data=await run(client,id);
    if(cfg.version!==2||data.status!=="converted"||!data.restored||!data.development_verified)
      throw new Error("Both environments must have verified seconds ledgers and matching restored backups.");
    const target=simulateConversion(data.snapshot.database,data.snapshot.provider).db;
    same(money(await databaseSnapshot(client)),money(target),"Ledger changed before activation.");
    const plan=providerSecondsPlan(data.snapshot.provider);
    same(grantPolicyIdentity((await currencyGrants()).product_grants),grantPolicyIdentity(plan.product_grants),"Grant policy does not match.");
    const ws=await wallets(client,id);
    if(ws.length!==plan.wallets.length||ws.some(w=>w.status!=="verified"))
      throw new Error("Every existing wallet must have verified conversion evidence.");
    const report=await measureCutover(client,id);
    if(report.provider_measured_seconds+report.production_guest_measured_seconds+600!==5220)
      throw new Error("Final measured funds do not match 87 minutes / 5,220 seconds.");
    await client.query("BEGIN");
    try {
      await client.query("UPDATE translation_credit_settings SET financial_state='active' WHERE id=1 AND unit_version=2");
      await client.query("UPDATE billing_cutover_runs SET status='active' WHERE id=$1",[id]);
      await client.query("COMMIT");
    }catch(error){await client.query("ROLLBACK");throw error;}
    return report;
  });
}
export async function rollbackCutover(id:string) {
  return exclusive(async client=>{
    const cfg=await requirePaused(client),data=await run(client,id);
    if(data.status==="active")throw new Error("Post-activation recovery requires a compatible seconds release; do not restore old balances.");
    const expected=simulateConversion(data.snapshot.database,data.snapshot.provider).db;
    same(money(await databaseSnapshot(client)),money(cfg.version===2?expected:data.snapshot.database),
      "Post-backup transactions exist. Do not restore the old ledger.");
    const original=(data.snapshot.provider.currencies as Json[]).find(c=>c.code==="minutes")!;
    const current=await currencyGrants();
    const plan=providerSecondsPlan(data.snapshot.provider);
    if(grantPolicyIdentity(current.product_grants)!==grantPolicyIdentity(original.product_grants))
      same(grantPolicyIdentity(current.product_grants),grantPolicyIdentity(plan.product_grants),"Grant policy changed outside this cutover. Do not overwrite it.");
    const ws=await wallets(client,id);
    // Validate the entire recovery before undoing the first wallet.
    for(const wallet of ws) {
      const expectedAmount=["prepared","restored","undo_submitted"].includes(wallet.status)
        ? wallet.before_amount : wallet.expected_amount;
      if(await rawWallet(wallet.user_id)!==expectedAmount)
        throw new Error("Wallet activity or an uncertain operation prevents automatic recovery. Keep billing paused.");
    }
    for(const wallet of ws)await restoreWallet(wallet,walletIO(client));
    await setCurrencyGrants(String(current.code),original.product_grants as unknown[]);
    same(grantPolicyIdentity((await currencyGrants()).product_grants),grantPolicyIdentity(original.product_grants),"Original grants were not verified.");
    await client.query("BEGIN");
    try{
      await writeLedger(client,data.snapshot.database,1,null);
      same(money(await databaseSnapshot(client)),money(data.snapshot.database),"Restored ledger does not match.");
      await client.query("UPDATE billing_cutover_runs SET status='restored' WHERE id=$1",[id]);
      await client.query("COMMIT");
    }catch(error){await client.query("ROLLBACK");throw error;}
    return {restored:true,financial_state:"paused",unit_version:1};
  });
}
export async function cutoverStatus() {
  return (await pool.query(`SELECT id,status,backup_hash,restored,development_verified,created_at FROM billing_cutover_runs ORDER BY created_at DESC LIMIT 1`)).rows[0]??null;
}
export async function cutoverEvidence(id:string) {
  return exclusive(async client=>{
    const data=await run(client,id);
    return {run:data,configuration:await billingConfiguration(client),wallets:await wallets(client,id)};
  });
}
