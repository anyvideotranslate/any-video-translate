// Restore verification ONLY. The only writes are to disposable development
// schemas; no production connections, provider writes, conversion or publication.
import assert from "node:assert/strict";
import {readFile,writeFile,mkdir} from "node:fs/promises";
import {createRequire} from "node:module";
import {randomUUID,createHash} from "node:crypto";
import {resolve} from "node:path";
const requireDb=createRequire(resolve("lib/db/package.json"));
const {Pool}=requireDb("pg");
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:1});
const root=process.argv[2];
assert.match(root??"",/^\.migration-backup\/seconds-billing\/restore-check-[a-zA-Z0-9-]+$/);
const tables=["translation_web_history","translation_promo_grants","translation_billing_worker",
  "translation_starter_grants","translation_credit_settings","translation_promo_allocations",
  "translation_credit_reservations","african_minute_grants","account_deletion_state","minute_history_references"];
const canonical=v=>v===null||typeof v!=="object"?JSON.stringify(v):
  Array.isArray(v)?`[${v.map(canonical).join(",")}]`:
  `{${Object.keys(v).sort().map(k=>`${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
const ordered=rows=>rows.map(canonical).sort();
const schemas=[];
const checksums=[];
const restoredRows={};
const report={purpose:"read-only live backups restored into disposable development copies",
  financially_paused:false,is_cutover_backup:false,expected_minutes:87,table_checks:[],backup_files:checksums};
async function backup(name){
  const raw=await readFile(`${root}/${name}`,"utf8");
  checksums.push({name,sha256:createHash("sha256").update(raw).digest("hex")});
  return JSON.parse(raw);
}
try{
  const prod=await backup("production.json"),dev=await backup("development.json");
  const prodColumns=await backup("production-columns.json"),devColumns=await backup("development-columns.json");
  const provider=await backup("revenuecat.json");
  assert.equal(provider.complete,true,"Provider snapshot is incomplete.");
  assert.equal(provider.unit_version,1,"Provider units are not minutes.");
  // LIKE copies below are only valid if their development source columns match
  // production. Refuse a partial, guessed or schema-incompatible restoration.
  assert.deepEqual(prodColumns,devColumns,"Production/development billing columns differ.");
  for(const [environment,data] of [["production",prod],["development",dev]]){
    assert.equal(data.unit_version,1);
    const schema=`seconds_restore_${randomUUID().replaceAll("-","")}`;
    await pool.query(`CREATE SCHEMA "${schema}"`);schemas.push(schema);
    restoredRows[environment]={};
    for(const table of tables){
      assert.ok(Array.isArray(data[table]),`Missing backup table ${table}`);
      assert.ok(prodColumns[table]?.length,`Missing column definitions ${table}`);
      const names=prodColumns[table].map(c=>c.name);
      for(const row of data[table])assert.deepEqual(Object.keys(row).sort(),[...names].sort(),`Incomplete backup row ${table}`);
      // Restore the exported schema, not today's public schema, which may
      // already contain the release's additional compatibility columns.
      // No defaults/sequences are copied: restoring cannot advance public IDs.
      const definitions=prodColumns[table].map(column=>{
        assert.match(column.name,/^[a-z_][a-z0-9_]*$/);
        assert.ok(["text","integer","timestamp with time zone","character varying","jsonb","boolean","bigint"].includes(column.type));
        const width=column.type==="character varying"&&column.length!==null?`(${Number(column.length)})`:"";
        return `"${column.name}" ${column.type}${width}${column.nullable==="NO"?" NOT NULL":""}`;
      });
      await pool.query(`CREATE TABLE "${schema}"."${table}" (${definitions.join(",")})`);
      if(data[table].length)await pool.query(
        `INSERT INTO "${schema}"."${table}" SELECT * FROM jsonb_populate_recordset(NULL::"${schema}"."${table}",$1::jsonb)`,
        [JSON.stringify(data[table])]);
      const rows=(await pool.query(`SELECT to_jsonb(t) AS row FROM "${schema}"."${table}" t`)).rows.map(r=>r.row);
      assert.deepEqual(ordered(rows),ordered(data[table]),`Restored row mismatch ${environment}.${table}`);
      restoredRows[environment][table]=rows;
      report.table_checks.push({environment,table,backup_rows:data[table].length,restored_rows:rows.length,exact_match:true});
    }
  }
  const providerSchema=schemas[0];
  await pool.query(`CREATE TABLE "${providerSchema}".provider_backup(snapshot jsonb NOT NULL)`);
  await pool.query(`INSERT INTO "${providerSchema}".provider_backup VALUES($1::jsonb)`,[JSON.stringify(provider)]);
  const restoredProvider=(await pool.query(`SELECT snapshot FROM "${providerSchema}".provider_backup`)).rows[0].snapshot;
  assert.deepEqual(restoredProvider,provider,"Restored provider policy/customer records differ.");
  const walletSql=`SELECT coalesce(sum((b->>'balance')::numeric),0)::text AS amount
    FROM "${providerSchema}".provider_backup p,
    LATERAL jsonb_array_elements(p.snapshot->'customers') c,
    LATERAL jsonb_array_elements(c->'balances') b
    WHERE coalesce(b->>'currency_code',b->>'code',b->'currency'->>'code')='minutes'`;
  const rc=Number((await pool.query(walletSql)).rows[0].amount);
  const categories=[{type:"RevenueCat wallets",before_minutes:provider.customers.reduce((n,c)=>
    n+c.balances.filter(b=>b.currency_code==="minutes").reduce((a,b)=>a+Number(b.balance),0),0),restored_minutes:rc}];
  for(const [i,environment,data] of [[0,"production",prod],[1,"development",dev]]){
    const schema=schemas[i];
    const guest=Number((await pool.query(`SELECT coalesce(sum(guest_remaining_minutes),0)::text AS amount
      FROM "${schema}".translation_starter_grants`)).rows[0].amount);
    const promo=Number((await pool.query(`SELECT coalesce(sum(remaining_minutes),0)::text AS amount
      FROM "${schema}".translation_promo_grants WHERE expires_at>$1::timestamptz`,[data.captured_at])).rows[0].amount);
    const holds=Number((await pool.query(`SELECT count(*)::int AS count FROM "${schema}".translation_credit_reservations
      WHERE status=ANY($1::text[])`,[["reserved","settling","settlement_uncertain","settlement_applied","cancel_requested","refund_pending"]])).rows[0].count);
    report[`${environment}_open_reservations`]=holds;
    categories.push({type:`${environment} guest trials`,before_minutes:data.translation_starter_grants.reduce((n,g)=>n+Number(g.guest_remaining_minutes??0),0),restored_minutes:guest});
    categories.push({type:`${environment} active promos`,before_minutes:data.translation_promo_grants.filter(g=>new Date(g.expires_at)>new Date(data.captured_at)).reduce((n,g)=>n+g.remaining_minutes,0),restored_minutes:promo});
  }
  for(const row of categories){row.difference_minutes=row.restored_minutes-row.before_minutes;assert.equal(row.difference_minutes,0);}
  report.categories=categories;
  report.backup_total_minutes=categories.reduce((n,r)=>n+r.before_minutes,0);
  report.restored_total_minutes=categories.reduce((n,r)=>n+r.restored_minutes,0);
  report.provider_customers=restoredProvider.customers.length;
  report.provider_policy_exact_match=true;
  report.backup_times={production:prod.captured_at,development:dev.captured_at,revenuecat:provider.captured_at};
  assert.equal(report.restored_total_minutes,87,"STOP: restored total no longer matches the approved 87-minute baseline.");
  report.matches_approved_total=true;
  report.restore_test_passed=true;
}catch(error){
  // Assertion diffs may contain private restored rows; publish only the label.
  report.restore_test_passed=false;report.error=error.message.split("\n")[0];process.exitCode=1;
}finally{
  for(const schema of schemas)await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
  await pool.end();
  report.scratch_copies_removed=true;
  const output="generated-artifacts/seconds-billing";
  await mkdir(output,{recursive:true});
  await writeFile(`${output}/restore-check.json`,JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
}
