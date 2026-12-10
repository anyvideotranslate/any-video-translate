import {Router} from "express";
import {pool} from "@workspace/db";
import {billingReleasePhase} from "../lib/billing-release-phase";
import {billingConfiguration} from "../lib/billing-units";
import {prepareCutover,convertCutover,rollbackCutover,cutoverStatus,verifyCutoverForActivation,cutoverEvidence} from "../lib/billing-cutover";
import {adminAuthBootstrap,renderAdminPage} from "../lib/private-admin-page";
const router=Router();
// Mounted ONLY after the existing primary-owner, session, lifecycle and
// durable-audit guard. These operations have no worker/HMAC auth alternative.
router.get("/",(req,res)=>res.type("html").send(renderAdminPage(`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Private billing cutover</title>
<style>body{font:16px system-ui;max-width:900px;margin:40px auto;padding:20px}input,button{font:inherit;padding:12px;margin:8px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere}label{display:block}button{display:block}</style>
<h1>Private billing upgrade</h1><p>Keep a signed-in website tab open. Do not convert until the Agent has restore-tested this run’s fresh backup and confirmed 87 minutes.</p>
<p>Keep translations, cost checks and purchases paused until both environments are reconciled. No pending store checkout may remain.</p>
<label>Fresh development backup SHA-256<input id="dev" size="64"></label>
<button data-action="prepare">Prepare frozen backup (no fund changes)</button>
<label>Restore-tested run ID<input id="run" size="42"></label>
<label>Exact backup hash confirmed by Agent<input id="hash" size="64"></label>
<label><input type="checkbox" id="confirmed"> Agent confirmed an exact 87-minute restore and no pending checkout</label>
<button data-action="convert">Convert / resume verified run</button>
<label>Development after-conversion proof SHA-256<input id="after" size="64"></label>
<label><input type="checkbox" id="devconfirmed"> Agent measured 600 development guest seconds, version 2, zero per-record differences, still paused</label>
<button data-action="development">Attach verified development proof</button>
<button data-action="activate">Open billing ONLY AFTER second Publish and final reconciliation</button>
<button data-action="pause">Pause billing without changing any balances</button>
<button data-action="rollback">Recover pre-activation data ONLY on Agent’s instruction</button>
<button data-action="status">Refresh status</button><pre id="result" role="status"></pre>
<script>
const output=document.getElementById("result");
${adminAuthBootstrap}
document.querySelectorAll("button").forEach(button=>button.onclick=async()=>{
const action=button.dataset.action;
if(["convert","rollback","activate"].includes(action)&&!confirm("Only continue on the Agent’s current instruction. Continue?"))return;
button.disabled=true;output.textContent="Checking…";
try{
const body={id:document.getElementById("run").value.trim(),hash:document.getElementById("hash").value.trim(),
developmentHash:document.getElementById("dev").value.trim(),afterHash:document.getElementById("after").value.trim(),
restoreMinutes:document.getElementById("confirmed").checked?87:null,developmentConfirmed:document.getElementById("devconfirmed").checked};
const clerk=await adminAuth;
const token=await clerk.session?.getToken({skipCache:true});
if(!token){output.textContent="Sign in again on the website, then reopen this private console.";return;}
const send=token=>fetch("/api/admin/billing-cutover/"+action,{method:action==="status"?"GET":"POST",credentials:"same-origin",
headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},...(action==="status"?{}:{body:JSON.stringify(body)})});
let response=await send(token);
// Only a rejected authentication request is retried. Network failures and
// conversion errors may represent accepted work and must never be replayed.
if(response.status===401){const fresh=await clerk.session?.getToken({skipCache:true});if(fresh)response=await send(fresh);}
const data=await response.json();output.textContent=JSON.stringify(data,null,2);
if(action==="prepare"&&response.ok){document.getElementById("run").value=data.id;document.getElementById("hash").value=data.hash;}
}catch{output.textContent="The request did not finish in this browser. Refresh status; do not blindly repeat a financial operation."}
finally{button.disabled=false;}
});
</script></html>`,req)));
router.get("/status",async(_req,res)=>{
  try{res.json({phase:billingReleasePhase,configuration:await billingConfiguration(),run:await cutoverStatus()});}
  catch{res.status(503).json({error:"Cutover status is unavailable. Keep billing paused."});}
});
router.get("/evidence/:id",async(req,res)=>{
  try{res.json(await cutoverEvidence(req.params.id));}
  catch{res.status(409).json({error:"Protected cutover evidence is not available."});}
});
router.post("/:action",async(req,res)=>{
  const origin=req.header("origin");
  if(origin && new URL(origin).host!==String(req.headers["x-forwarded-host"]??req.headers.host).split(",")[0].trim()){
    res.status(403).json({error:"Use the signed-in private console on this website."});return;
  }
  try{
    const {id,hash,restoreMinutes,developmentHash,afterHash,developmentConfirmed}=req.body??{};
    switch(req.params.action){
      case "prepare":
        res.json(await prepareCutover(res.locals.adminUserId,String(developmentHash??"")));return;
      case "convert":
        res.json(await convertCutover(String(id),String(hash),restoreMinutes));return;
      case "rollback":
        res.json(await rollbackCutover(String(id)));return;
      case "development":
        if(developmentConfirmed!==true || !/^[a-f0-9]{64}$/.test(afterHash) || !/^[a-f0-9]{64}$/.test(hash))
          throw new Error("Matching measured development evidence is required.");
        if(!(await billingConfiguration()).paused)throw new Error("Billing must remain paused.");
        const result=await pool.query(`UPDATE billing_cutover_runs SET development_verified=true,
          snapshot=jsonb_set(snapshot,'{development_after_hash}',to_jsonb($3::text))
          WHERE id=$1 AND backup_hash=$2 AND status='converted' RETURNING id`,[id,hash,afterHash]);
        if(result.rowCount!==1)throw new Error("Converted run/backup hash not found.");
        res.json({development_verified:true});return;
      case "activate":
        if(billingReleasePhase!=="seconds")throw new Error("The second, seconds release must be published before opening billing.");
        await verifyCutoverForActivation(String(id));
        res.json({active:true,unit_version:2});return;
      case "pause":
        await pool.query("UPDATE translation_credit_settings SET financial_state='paused' WHERE id=1");
        res.json({paused:true,balances_unchanged:true});return;
      default:res.status(404).json({error:"Unknown cutover action."});
    }
  }catch(error){
    // No raw provider payload, SQL details or private backup rows in responses.
    res.status(409).json({error:error instanceof Error?error.message.split("\n")[0]:"Cutover stopped. Keep billing paused."});
  }
});
export default router;
