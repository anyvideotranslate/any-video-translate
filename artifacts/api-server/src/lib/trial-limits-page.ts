import { adminAuthBootstrap } from "./private-admin-page";

export const trialLimitsPage = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive">
<title>Private free-trial limits</title>
<style>body{font:16px system-ui;max-width:950px;margin:36px auto;padding:20px;background:#faf8f5;color:#211833}
input,button{font:inherit;padding:12px}label{display:block;margin:20px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:white;padding:16px;border:1px solid #ddd}
button{cursor:pointer}#status{min-height:24px}table{border-collapse:collapse;width:100%;background:white}td,th{padding:10px;text-align:left;border-bottom:1px solid #ddd}</style>
<p>PRIVATE · VERIFIED ADMINISTRATORS ONLY</p><h1>Free-trial daily limit</h1>
<p>Free translations across all trial accounts and devices stop for the day when this site-wide cap is reached. Paid minutes are not affected. The day resets at 00:00 UTC.</p>
<form id="setup"><label>Daily free-trial cap (minutes) <input id="cap" type="number" min="1" step="1" required disabled></label>
<button id="save" disabled>Save daily cap</button></form>
<p id="status" role="status">Loading…</p>
<h2>Today</h2><pre id="usage">Loading…</pre>
<h2>Usage alerts (80% and 100%)</h2><p id="sender"></p><div id="alerts">Loading…</div>
<script>${adminAuthBootstrap}
const status=document.getElementById('status'),cap=document.getElementById('cap'),save=document.getElementById('save');
async function api(path,body){const clerk=await adminAuth;const token=await clerk.session?.getToken({skipCache:true});
if(!token)throw Error('Sign in as the owner on the website, then reopen this private page.');
const r=await fetch('/api/admin/trial-limits'+path,{method:body?'POST':'GET',credentials:'same-origin',
headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
let data={};try{data=await r.json()}catch(_){}if(!r.ok)throw Error(data.error||'Trial limits could not be loaded.');return data}
function clock(s){s=Math.max(0,Math.floor(Number(s)||0));return Math.floor(s/60)+':'+String(s%60).padStart(2,'0')}
function nextReset(){const n=new Date();return new Date(Date.UTC(n.getUTCFullYear(),n.getUTCMonth(),n.getUTCDate()+1)).toISOString().replace('.000Z','Z')}
async function refresh(){const d=await api('/data');if(document.activeElement!==cap)cap.value=d.dailyMinutes;cap.disabled=false;save.disabled=false;
const capSec=d.dailyMinutes*60,pct=capSec>0?(d.usedSeconds/capSec*100):0;
document.getElementById('usage').textContent='UTC day: '+d.day+'\nUsed: '+clock(d.usedSeconds)+' of '+d.dailyMinutes+':00 (min:sec), '+pct.toFixed(1)+'%\nRemaining: '+clock(Math.max(0,capSec-d.usedSeconds))+'\nResets: '+nextReset()+' (00:00 UTC)'+(d.usedSeconds>=capSec?'\nFree translations are paused until the reset.':'');
document.getElementById('sender').textContent=d.emailConfigured?'Alert emails go to your verified owner email using the provider-alerts sender.':'Sender not configured: alerts are recorded here but no email is sent. Configure a verified sender on the private provider alerts page.';
const el=document.getElementById('alerts');const list=d.alerts||[];if(!list.length){el.textContent='No alerts today.';return}
const t=document.createElement('table'),h=document.createElement('tr');for(const f of ['Threshold','Reached','Email'])h.append(Object.assign(document.createElement('th'),{textContent:f}));t.append(h);
for(const a of list){const tr=document.createElement('tr');for(const v of [a.threshold+'%',a.created_at,a.sent_at?'Sent '+a.sent_at:(d.emailConfigured?'Not sent yet':'Not sent: sender not configured')])tr.append(Object.assign(document.createElement('td'),{textContent:v}));t.append(tr)}el.replaceChildren(t)}
document.getElementById('setup').onsubmit=async e=>{e.preventDefault();const n=Number(cap.value);if(!Number.isInteger(n)||n<1){status.textContent='Enter a whole number of minutes, 1 or more.';return}
save.disabled=true;status.textContent='Saving…';try{await api('/settings',{dailyMinutes:n});await refresh();status.textContent='Daily cap saved: '+n+' minutes.'}catch(e){status.textContent=e.message}finally{save.disabled=false}};
refresh().then(()=>{status.textContent='Updated'}).catch(e=>{status.textContent=e.message});
</script></html>`;
