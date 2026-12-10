import {execFileSync} from 'node:child_process';
import {writeFile,mkdir} from 'node:fs/promises';
const id='5384a7dc-e11a-4a22-82c3-013fd00a5e83';
for(let count=0;count<60;count++){
  const b=JSON.parse(execFileSync('pnpm',['exec','eas','build:view',id,'--json'],{
    cwd:'artifacts/blank-expo-app',encoding:'utf8',stdio:['ignore','pipe','inherit'],
  }));
  console.log(new Date().toISOString(),b.status);
  if(['FINISHED','ERRORED','CANCELED'].includes(b.status)){
    const result={id,status:b.status,appVersion:b.appVersion,buildNumber:b.appBuildVersion,
      profile:b.buildProfile,apkUrl:b.artifacts?.buildUrl};
    await mkdir('generated-artifacts/build13',{recursive:true});
    await writeFile('generated-artifacts/build13/result.json',JSON.stringify(result,null,2));
    console.log(JSON.stringify(result));
    process.exit(b.status==='FINISHED'?0:1);
  }
  await new Promise(r=>setTimeout(r,45000));
}
throw Error('Build has not completed within 45 minutes.');
