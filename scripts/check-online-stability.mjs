import fs from "node:fs/promises";
import path from "node:path";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
const {validateManifest}=createRequire(import.meta.url)("../apps/desktop/local-client.cjs");
const root=path.resolve(fileURLToPath(new URL("../",import.meta.url)));
export const requiredChecks=["entry","application","administrative","authentication","shared-feature-info","shared-datasets","buildings","structures","basemap","transit","terrain"];
export function evaluateRounds(rounds,expectedEntry,origin){
 return rounds.length===3&&rounds.every(row=>row.exitCode===0&&row.report?.status==="passed"&&row.report.expectedEntry===expectedEntry&&row.report.origin===origin
  &&row.report.checks?.length===requiredChecks.length&&new Set(row.report.checks.map(c=>c.name)).size===requiredChecks.length
  &&requiredChecks.every(name=>row.report.checks.some(c=>c.name===name&&c.status==="passed")));
}
export async function codeSignature(read=fs.readFile){const files=["scripts/check-online-stability.mjs","site/desktop-assets.json","release.json","scripts/verify-online.mjs","scripts/lib/public-read.mjs","scripts/lib/http2-public-read.mjs","scripts/lib/system-public-read.mjs","scripts/lib/verification-checks.mjs"];
 const manifest=validateManifest(JSON.parse((await read(path.join(root,"site","desktop-assets.json"))).toString("utf8")));
 files.push(...manifest.files.filter(file=>file.kind==="code").map(file=>"site/"+file.path));
 const hash=createHash("sha256");for(const file of [...new Set(files)].sort()){hash.update(file+"\0");hash.update(await read(path.join(root,file)));hash.update("\0");}return hash.digest("hex");}
export async function runStability(){
 await fs.mkdir(path.join(root,".data-update"),{recursive:true});
 const directory=await fs.mkdtemp(path.join(root,".data-update","online-stability-"));
 const releaseFile=path.resolve(process.env.VERIFY_RELEASE_PATH||path.join(root,"release.json"));
 const release=JSON.parse(await fs.readFile(releaseFile,"utf8")),origin=String(process.env.OGF_ATLAS_URL||release.productionUrl).replace(/\/$/u,"");
 const signature=await codeSignature(),rounds=[];
 const save=async()=>{const unchanged=await codeSignature()===signature;const result={startedAt,completedAt:new Date().toISOString(),scope:"Three complete published-service rounds; not all-device or long-term certification",expectedEntry:release.entryScript,origin,codeSignature:signature,unchanged,intervalMs:60000,status:unchanged&&evaluateRounds(rounds,release.entryScript,origin)?"passed":"failed",rounds};await fs.writeFile(path.join(directory,"summary.json"),JSON.stringify(result,null,2)+"\n");return result;};
 const startedAt=new Date().toISOString();console.log(JSON.stringify({directory,startedAt,rounds:3,expectedEntry:release.entryScript,origin}));
 for(let n=1;n<=3;n++){
  const reportFile=path.join(directory,"round-"+n+".json"),logFile=path.join(directory,"round-"+n+".log"),log=await fs.open(logFile,"wx");let exitCode;
  try{exitCode=await new Promise((resolve,reject)=>{const child=spawn(process.execPath,[path.join(root,"scripts/verify-online.mjs")],{cwd:root,windowsHide:true,stdio:["ignore",log.fd,log.fd],env:{...process.env,VERIFY_ATTEMPTS:"1",VERIFY_RELEASE_PATH:releaseFile,VERIFY_REPORT_PATH:reportFile}});child.once("error",reject);child.once("close",resolve);});}finally{await log.close();}
  let report;try{report=JSON.parse(await fs.readFile(reportFile,"utf8"));}catch(error){report={status:"failed",error:"Verification report missing or invalid"};}
  rounds.push({round:n,exitCode,report});await save();console.log(JSON.stringify({round:n,exitCode,status:report.status,passed:report.checks?.filter(c=>c.status==="passed").length||0,failed:report.checks?.filter(c=>c.status!=="passed").map(c=>c.name)||[]}));
  if(n<3)await new Promise(resolve=>setTimeout(resolve,60000));
 }
 const result=await save();console.log(JSON.stringify({directory,status:result.status,rounds:rounds.length}));return result;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){const result=await runStability();if(result.status!=="passed")process.exitCode=1;}
