import { adminAuthBootstrap } from "./private-admin-page";

export const providerAlertsPage = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Private provider alerts</title>
<style>body{font:16px system-ui;max-width:950px;margin:36px auto;padding:20px;background:#faf8f5;color:#211833}
input,button{font:inherit;padding:12px}label{display:block;margin:20px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:white;padding:16px;border:1px solid #ddd}
button{cursor:pointer}#status{min-height:24px}</style>
<h1>Private provider alerts</h1><p>Billing and authentication failures are emailed immediately, at most once per provider per hour. Technical details stay here and in private logs.</p>
<p>Recipient: the server-configured owner alert inbox, or your verified owner email if no separate inbox is configured. No customer media or transcript is emailed.</p>
<form id="setup"><label>Verified sending address (optional display name) <input id="sender" type="text" required maxlength="320" placeholder="Any Video Translate Alerts &lt;alerts@your-verified-domain.com&gt;"></label>
<button id="save">Save and send a sender-check email</button></form>
<p id="status" role="status">Checking configuration…</p>
<h2>Latest provider incidents</h2><pre id="incidents">Loading…</pre>
<script>${adminAuthBootstrap}
const status=document.getElementById('status'),incidents=document.getElementById('incidents');
async function api(path,body){const clerk=await adminAuth;const token=await clerk.session?.getToken({skipCache:true});
if(!token)throw Error('Sign in as the owner on the website, then reopen this private page.');
const r=await fetch('/api/admin/provider-alerts'+path,{method:body?'POST':'GET',credentials:'same-origin',
headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
const data=await r.json();if(!r.ok)throw Error(data.error||'Provider alerts could not be loaded.');return data}
async function refresh(){const d=await api('/data');status.textContent=d.settings?'Alerts configured for '+d.settings.recipient:'Email alerts are not active: configure a verified sender.';
if(d.settings)document.getElementById('sender').value=d.settings.sender;
incidents.textContent=d.incidents.length?d.incidents.map(i=>i.created_at+' | '+i.provider+' | '+i.status+' | '+(i.reference||'No job reference')+'\\n'+i.detail+'\\n'+(i.sent_at?'Email sent':'Email pending')).join('\\n\\n'):'No incidents recorded.'}
document.getElementById('setup').onsubmit=async e=>{e.preventDefault();const button=document.getElementById('save');button.disabled=true;
try{await api('/settings',{sender:document.getElementById('sender').value.trim(),sendSetupEmail:true});await refresh();status.textContent+=' — sender-check email accepted.'}
catch(e){status.textContent=e.message}finally{button.disabled=false}};
refresh().catch(e=>{status.textContent=e.message});
</script></html>`;
