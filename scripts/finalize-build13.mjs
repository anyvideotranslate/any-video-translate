import {readFile} from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {execFileSync} from 'node:child_process';
const root='generated-artifacts/build13';
let result;
for(let n=0;n<270;n++){
  try {result=JSON.parse(await readFile(`${root}/result.json`,'utf8'));break;}
  catch(error){if(error.code!=='ENOENT')throw error;}
  await new Promise(resolve=>setTimeout(resolve,10000));
}
if(!result || result.status!=='FINISHED' || !result.apkUrl) throw Error('No successful build artifact available');
const response=await fetch(result.apkUrl,{signal:AbortSignal.timeout(120000)});
if(!response.ok)throw Error(`APK download returned ${response.status}`);
await pipeline(Readable.fromWeb(response.body),createWriteStream(`${root}/any-video-translate-v1.0.3-build13-test.apk`));
execFileSync('python3',['scripts/verify-build13-apk.py'],{stdio:'inherit'});
execFileSync('node',['scripts/build13-report.mjs'],{stdio:'inherit'});
console.log('APK inspected; report ready.');
