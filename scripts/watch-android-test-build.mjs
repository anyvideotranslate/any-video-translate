import {execFileSync} from 'node:child_process';
import {writeFile,mkdir} from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {Readable} from 'node:stream';
const [id,number]=process.argv.slice(2);
if(!id || !/^\d+$/.test(number))throw Error('Usage: watch-android-test-build.mjs BUILD_ID BUILD_NUMBER');
const root=`generated-artifacts/build${number}`;
await mkdir(root,{recursive:true});
for(let count=0;count<60;count++){
  const b=JSON.parse(execFileSync('pnpm',['exec','eas','build:view',id,'--json'],{
    cwd:'artifacts/blank-expo-app',encoding:'utf8',stdio:['ignore','pipe','inherit'],
  }));
  console.log(new Date().toISOString(),b.status);
  if(['FINISHED','ERRORED','CANCELED'].includes(b.status)){
    const result={id,status:b.status,appVersion:b.appVersion,buildNumber:b.appBuildVersion,
      profile:b.buildProfile,apkUrl:b.artifacts?.buildUrl};
    await writeFile(`${root}/result.json`,JSON.stringify(result,null,2));
    if(b.status!=='FINISHED')throw Error(`Cloud build ${b.status}`);
    const r=await fetch(result.apkUrl,{signal:AbortSignal.timeout(180000)});
    if(!r.ok)throw Error(`APK download returned ${r.status}`);
    await pipeline(Readable.fromWeb(r.body),createWriteStream(`${root}/any-video-translate-v${b.appVersion}-build${number}-test.apk`));
    execFileSync('python3',['scripts/verify-build13-apk.py',number],{stdio:'inherit'});
    console.log(JSON.stringify(result));
    process.exit(0);
  }
  await new Promise(r=>setTimeout(r,45000));
}
throw Error('Build has not completed within 45 minutes.');
