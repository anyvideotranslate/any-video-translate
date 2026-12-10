import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
const origin = `https://${process.env.REPLIT_DEV_DOMAIN}`;
const results = [];
let token;
async function call(method, path, body, extra = {}) {
  const response = await fetch(origin + path, {
    method, headers: { ...(token ? {'X-Guest-Token':token,'X-Billing-Unit-Version':'2'} : {}),
      ...(body && !(body instanceof FormData) ? {'Content-Type':'application/json'} : {}), ...extra },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data; try { data=JSON.parse(text); } catch { data={text:text.slice(0,200)}; }
  results.push({method,path,status:response.status,
    ...(data.detail ? {detail:data.detail} : {})});
  console.log(method,path,response.status,data.detail ?? '');
  return {status:response.status,data};
}
const session=await call('POST','/api/guest/session',{deviceId:'build13-api-audit-'+randomUUID()});
token=session.data.token;
if (!token) throw Error('No guest session');
if(process.argv.includes('--preparation-management-only')){
  await call('GET','/api/translation/previews');
  await call('DELETE','/api/translation/previews');
  const file='generated-artifacts/build13/api-staging-check.json';
  const earlier=JSON.parse(await readFile(file,'utf8'));
  await writeFile(file,JSON.stringify([...earlier,...results.filter(x=>
    !earlier.some(r=>r.method===x.method&&r.path===x.path))],null,2));
  process.exit(0);
}
await call('GET','/api/guest/credits');
await call('GET','/api/languages');
await call('GET','/api/translation/health');
const schema=await call('GET','/api/translation/openapi.json');
const requiredWorkerRoutes = [
  ['post','/previews'],['get','/previews'],['delete','/previews'],
  ['post','/previews/{key}/prepare'],['post','/previews/{key}/quote'],
  ['get','/previews/{key}/status'],['post','/previews/{key}/heartbeat'],['delete','/previews/{key}'],
  ['post','/upload-intents'],['delete','/upload-intents/{upload_id}'],
  ['post','/jobs'],['get','/jobs'],['get','/jobs/{job_id}'],['delete','/jobs/{job_id}'],
  ['post','/jobs/{job_id}/retry'],['post','/jobs/{job_id}/stop'],['get','/jobs/{job_id}/stop-quote'],
  ['get','/jobs/{job_id}/result'],['get','/jobs/{job_id}/original'],['get','/jobs/{job_id}/{kind}'],
];
for(const [method,path] of requiredWorkerRoutes) {
  if(!schema.data.paths?.[path]?.[method]) throw Error(`Missing worker endpoint ${method} ${path}`);
}
const intent=await call('POST','/api/translation/upload-intents');
if(intent.data.upload_id) await call('DELETE','/api/translation/upload-intents/'+intent.data.upload_id);
await call('GET','/api/translation/jobs');
await call('GET','/api/credits/settings');
await call('GET','/api/pricing');
await call('GET','/api/billing/status');
await call('POST','/api/auth-diagnostics',{});
// Route/ownership probes only: deliberately nonexistent IDs, no real translation.
const missing='f'.repeat(32);
for(const [method,path] of [
  ['GET',`/jobs/${missing}`],['DELETE',`/jobs/${missing}`],
  ['GET',`/jobs/${missing}/result`],['GET',`/jobs/${missing}/original`],
  ['GET',`/jobs/${missing}/captions`],['GET',`/jobs/${missing}/srt`],
  ['GET',`/jobs/${missing}/subtitles`],['GET',`/jobs/${missing}/stop-quote`],
  ['POST',`/jobs/${missing}/stop`],['POST',`/jobs/${missing}/retry`],
  ['POST','/jobs'],
]) await call(method,'/api/translation'+path,method==='POST'?{}:undefined);
// These must be protected, never exercised as account mutations in an audit.
for(const [method,path] of [
  ['GET','/api/account'],['PATCH','/api/account'],['DELETE','/api/account'],
  ['GET','/api/credits'],['GET','/api/credits/history'],
  ['POST','/api/credits/starter'],['POST','/api/credits/redeem-tester'],
  ['POST','/api/credits/purchase-confirmed'],['POST','/api/guest/transfer'],
  ['GET','/api/translation/jobs/'+ 'f'.repeat(32)+'/rating'],
  ['POST','/api/translation/jobs/'+ 'f'.repeat(32)+'/rating'],
]) await call(method,path,method==='POST'||method==='PATCH'?{}:undefined);
let staged={status:200};
if(!process.argv.includes('--routes-only')) {
const form = new FormData();
form.append('file',new Blob([await readFile('generated-artifacts/retry-loop-fix/private/input.mp4')],{type:'video/mp4'}),'input.mp4');
form.append('stage_only','true');
form.append('preparation_id',randomUUID().replaceAll('-',''));
form.append('target_lang','en');
form.append('source_lang','auto');
staged=await call('POST','/api/translation/previews',form);
if(staged.data.preview_id) {
  const path='/api/translation/previews/'+staged.data.preview_id;
  await call('GET',path+'/status');
  await call('POST',path+'/heartbeat');
  if(process.argv.includes('--prepare')) {
    await call('POST',path+'/prepare',{target_lang:'hi',source_lang:'auto',audio_mode:'mute'});
    await call('POST',path+'/quote',{target_lang:'hi',source_lang:'en',audio_mode:'mute'});
  }
  await call('DELETE',path);
}
} else {
  const earlier=JSON.parse(await readFile('generated-artifacts/build13/api-staging-check.json','utf8'));
  results.push(...earlier.filter(x=>!results.some(r=>r.method===x.method&&r.path===x.path)));
}
await mkdir('generated-artifacts/build13',{recursive:true});
await writeFile('generated-artifacts/build13/api-staging-check.json',JSON.stringify(results,null,2));
await writeFile('generated-artifacts/build13/worker-route-contract.json',JSON.stringify(requiredWorkerRoutes.map(([method,path])=>({method:method.toUpperCase(),path,status:'present in running worker OpenAPI'})),null,2));
if(results.some(r=>r.status>=500) || staged.status !== 200) throw Error('API audit did not pass');
