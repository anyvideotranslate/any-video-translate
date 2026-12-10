import {pool} from "@workspace/db";
import {billingConfiguration} from "./billing-units";
import {backupHash,databaseSnapshot,money,writeLedger} from "./billing-cutover";
import {rawWallet,currencyGrants} from "./billing-cutover-provider";
import {providerSecondsPlan,grantPolicyIdentity} from "../../../../scripts/billing-seconds/provider-plan.mjs";
import {simulateConversion} from "../../../../scripts/billing-seconds/reconcile.mjs";
type Json=Record<string,unknown>;
type Evidence={
  run:{id:string;status:string;backup_hash:string;snapshot:{provider:Json;development:{hash:string};database:Json}},
  configuration:{version:number;paused:boolean;cutoverAt:string|null},
  wallets:{operation_key:string;user_id:string;before_amount:number;expected_amount:number;status:string}[],
};
function match(a:unknown,b:unknown,message:string){if(backupHash(a)!==backupHash(b))throw Error(message);}
export async function developmentBackup(database:Pick<typeof pool,"connect">=pool){
  const client=await database.connect();
  try{
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    if(!(await billingConfiguration(client)).paused)throw Error("Development must be frozen before its cutover backup.");
    const holds=await client.query("SELECT 1 FROM translation_credit_reservations WHERE status=ANY($1::text[]) LIMIT 1",
      [["reserved","settling","settlement_uncertain","settlement_applied","cancel_requested","refund_pending"]]);
    if(holds.rows.length)throw Error("Development jobs must finish before backup.");
    const snapshot=await databaseSnapshot(client);
    const guest=Number((await client.query("SELECT coalesce(sum(guest_remaining_minutes),0)::text AS value FROM translation_starter_grants")).rows[0].value);
    if(guest!==10)throw Error("STOP: development funds differ from the approved 10 minutes.");
    await client.query("COMMIT");
    return {snapshot,hash:backupHash(snapshot),guest_before_minutes:guest};
  }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
}
// This function NEVER dispatches a provider write. The shared wallets were
// already converted once by the production coordinator.
export async function convertDevelopment(snapshot:Json,evidence:Evidence,recover=false,database:Pick<typeof pool,"connect">=pool){
  const client=await database.connect();
  try{
    const lock=await client.query("SELECT pg_try_advisory_lock(hashtextextended('billing-currency-cutover-v2',0)) AS acquired");
    if(!lock.rows[0]?.acquired)throw Error("Another development operation is running.");
    const cfg=await billingConfiguration(client);
    if(!cfg.paused)throw Error("Development financial activity must remain paused.");
    if(backupHash(snapshot)!==evidence.run.snapshot.development.hash)throw Error("Development backup hash does not match the frozen run.");
    const plan=providerSecondsPlan(evidence.run.snapshot.provider);
    if(evidence.wallets.length!==plan.wallets.length)throw Error("Shared-wallet evidence is incomplete.");
    for(const planned of plan.wallets){
      const wallet=evidence.wallets.find(w=>w.user_id===planned.customer_id);
      if(!wallet||wallet.before_amount!==planned.before||wallet.expected_amount!==planned.expected_after||
        wallet.status!==(recover?"restored":"verified"))throw Error("Shared-wallet evidence does not match its approved values.");
      await new Promise(resolve=>setTimeout(resolve,250));
      if(await rawWallet(wallet.user_id)!==(recover?wallet.before_amount:wallet.expected_amount))
        throw Error("Actual shared-wallet balance does not match.");
    }
    if(recover){
      if(evidence.run.status!=="restored"||evidence.configuration.version!==1||!evidence.configuration.paused)
        throw Error("Production must complete verified pre-activation recovery first.");
    }else{
      if(evidence.run.status!=="converted"||evidence.configuration.version!==2||!evidence.configuration.paused||!evidence.configuration.cutoverAt)
        throw Error("Production must be converted and still paused.");
      match(grantPolicyIdentity((await currencyGrants()).product_grants),grantPolicyIdentity(plan.product_grants),"Shared grant policy is not in verified seconds.");
    }
    const converted=simulateConversion(snapshot,evidence.run.snapshot.provider).db;
    const before=await databaseSnapshot(client);
    match(money(before),money(cfg.version===2?converted:snapshot),"Development ledger changed after its frozen backup.");
    if(recover&&cfg.version!==2)throw Error("Development recovery requires its converted version-2 ledger.");
    await client.query("BEGIN");
    try{
      if(cfg.version===1||recover)await writeLedger(client,recover?snapshot:converted,recover?1:2,recover?null:evidence.configuration.cutoverAt);
      for(const wallet of evidence.wallets)await client.query(`INSERT INTO billing_unit_conversions
        (operation_key,user_id,unit_version,before_amount,expected_amount,status,verified_at)
        VALUES($1,$2,2,$3,$4,$5,now()) ON CONFLICT(operation_key) DO UPDATE SET status=EXCLUDED.status`,
        [wallet.operation_key,wallet.user_id,wallet.before_amount,wallet.expected_amount,wallet.status]);
      const measured=await databaseSnapshot(client);
      match(money(measured),money(recover?snapshot:converted),"Measured development conversion differs by record.");
      const guest=Number((await client.query("SELECT coalesce(sum(guest_remaining_minutes),0)::text AS value FROM translation_starter_grants")).rows[0].value);
      if(guest!==(recover?10:600))throw Error("Development guest reconciliation failed.");
      await client.query("COMMIT");
      return {unit_version:recover?1:2,financial_state:"paused",guest_measured:guest,per_record_difference:0,
        proof_hash:backupHash({snapshot:measured,run_id:evidence.run.id,guest_measured:guest})};
    }catch(error){await client.query("ROLLBACK");throw error;}
  }finally{
    await client.query("SELECT pg_advisory_unlock(hashtextextended('billing-currency-cutover-v2',0))");
    client.release();
  }
}
export async function activateDevelopment(evidence:Evidence){
  if(evidence.run.status!=="active"||evidence.configuration.version!==2||
    evidence.configuration.paused)throw Error("Production must be verified and active first.");
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const cfg=await billingConfiguration(client);
    if(cfg.version!==2)throw Error("Development is not in seconds.");
    const plan=providerSecondsPlan(evidence.run.snapshot.provider);
    for(const wallet of plan.wallets){
      const proof=await client.query(`SELECT 1 FROM billing_unit_conversions WHERE user_id=$1
        AND before_amount=$2 AND expected_amount=$3 AND status='verified'`,
        [wallet.customer_id,wallet.before,wallet.expected_after]);
      if(!proof.rows.length)throw Error("Development shared-wallet proof is missing.");
    }
    await client.query("UPDATE translation_credit_settings SET financial_state='active' WHERE id=1 AND unit_version=2");
    await client.query("COMMIT");return {unit_version:2,active:true,balances_unchanged:true};
  }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
}
