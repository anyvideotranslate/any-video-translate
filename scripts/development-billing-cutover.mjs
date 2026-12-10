// Development-only operator command. Production DML goes through the private
// audited owner controls, never through this command or a production SQL API.
import {build} from "../artifacts/api-server/node_modules/esbuild/lib/main.js";
import {mkdtemp,writeFile,readFile,mkdir,chmod,rm} from "node:fs/promises";
import {resolve,join,dirname} from "node:path";
import {tmpdir} from "node:os";
import {spawnSync} from "node:child_process";
const [mode,backupPath,evidencePath]=process.argv.slice(2);
if(!["backup","convert","recover","activate"].includes(mode)||!backupPath||(!evidencePath&&mode!=="backup"))
  throw Error("Use: backup BACKUP.json | convert/recover/activate BACKUP.json EVIDENCE.json");
const backupFile=resolve(backupPath);
if(!backupFile.startsWith(resolve(".migration-backup")+ "/"))throw Error("Private backup must stay in .migration-backup.");
if(process.env.NODE_ENV==="production")throw Error("This command is for the development database only.");
const directory=await mkdtemp(join(tmpdir(),"development-cutover-"));
try{
  await mkdir(dirname(backupFile),{recursive:true});await chmod(dirname(backupFile),0o700);
  const entry=join(directory,"entry.mjs"),out=join(directory,"run.mjs");
  await writeFile(entry,`
import{developmentBackup,convertDevelopment,activateDevelopment}from${JSON.stringify(resolve("artifacts/api-server/src/lib/billing-cutover-development.ts"))};
import{pool}from"@workspace/db";
import{readFile,writeFile}from"node:fs/promises";
try{
const mode=${JSON.stringify(mode)},path=${JSON.stringify(backupFile)};
if(mode==="backup"){
const data=await developmentBackup();
await writeFile(path,JSON.stringify(data),{mode:0o600,flag:"wx"});
console.log(JSON.stringify({backup_hash:data.hash,guest_before_minutes:data.guest_before_minutes}));
}else{
const data=JSON.parse(await readFile(path,"utf8"));
const evidence=JSON.parse(await readFile(${JSON.stringify(resolve(evidencePath||backupPath))},"utf8"));
const result=mode==="activate"?await activateDevelopment(evidence):await convertDevelopment(data.snapshot,evidence,mode==="recover");
await writeFile(path+".after.json",JSON.stringify(result),{mode:0o600});
console.log(JSON.stringify(result));
}
}finally{await pool.end();}
`);
  await build({entryPoints:[entry],outfile:out,bundle:true,platform:"node",format:"esm",
    banner:{js:`import{createRequire as cr}from"node:module";const require=cr(${JSON.stringify(resolve("artifacts/api-server/package.json"))});`},
    plugins:[{name:"development-pool",setup(b){
      b.onResolve({filter:/^@workspace\/db$/},()=>({path:"pool",namespace:"runtime"}));
      b.onLoad({filter:/.*/,namespace:"runtime"},()=>({loader:"js",contents:
        `import{createRequire}from"node:module";const rq=createRequire(${JSON.stringify(resolve("lib/db/package.json"))});const{Pool}=rq("pg");export const pool=new Pool({connectionString:process.env.DATABASE_URL,max:4});`}));
    }}]});
  const result=spawnSync(process.execPath,[out],{stdio:"inherit",env:process.env});process.exitCode=result.status??1;
}finally{await rm(directory,{recursive:true,force:true})}
