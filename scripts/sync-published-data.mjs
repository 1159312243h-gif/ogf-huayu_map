import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {readPublicResource,jsonBody,decodedBody} from "./lib/public-read.mjs";
import {datasetNames,readDatasetFile,validateAll} from "./update-all-data.mjs";
import "../site/brand-data.js";
import "../site/admin-catalog.js";
const require=createRequire(import.meta.url);
const {validateManifest,codeId,digest}=require("../apps/desktop/local-client.cjs");
const root=path.resolve(fileURLToPath(new URL("../",import.meta.url)));
const ORIGIN="https://ogf-atlas.pages.dev";
const signature=files=>createHash("sha256").update(JSON.stringify(files.map(f=>[f.path,f.bytes,f.sha256]))).digest("hex");
export async function verifyPublishedGeneration(directory){
 const publication=JSON.parse(await fs.readFile(path.join(directory,"publication.json"),"utf8"));
 const manifest=validateManifest(publication.manifest),files=manifest.files.filter(f=>f.kind==="data");
 assert.equal(signature(files),publication.signature,"PUBLICATION_SIGNATURE");
 for(const f of files){const b=await fs.readFile(path.join(directory,f.path));assert.equal(b.length,f.bytes,"PUBLICATION_SIZE "+f.path);assert.equal(digest(b),f.sha256,"PUBLICATION_HASH "+f.path);}
 const packets=Object.fromEntries(await Promise.all(datasetNames.map(async name=>[name,await readDatasetFile(path.join(directory,name))])));
 const counts=validateAll(packets);
 const brand=globalThis.HuayuBrandData.validateCatalog(JSON.parse(await fs.readFile(path.join(directory,"brand-catalog.json"),"utf8")));
 const index=globalThis.HuayuBrandData.validateSearchIndex(JSON.parse(await fs.readFile(path.join(directory,"brand-search-index.json"),"utf8")));
 assert.deepEqual(index,globalThis.HuayuBrandData.buildSearchIndex(brand),"PUBLIC_CATALOG_INDEX_MISMATCH");
 const terrain=JSON.parse(await fs.readFile(path.join(directory,"terrain-preload-manifest.json"),"utf8"));
 assert.equal(terrain.generatedAt,packets["terrain-preload.json.gz"].generatedAt,"PUBLIC_TERRAIN_GENERATION");
 for(const entry of [...(terrain.chunks||[]),...(terrain.renderBlocks||[]),...(terrain.contextSnapshot?[terrain.contextSnapshot]:[])]){const f=files.find(f=>f.path===entry.url?.replace(/^\.\//u,""));assert.ok(f,"PUBLIC_TERRAIN_REFERENCE");assert.equal(f.bytes,entry.bytes,"PUBLIC_TERRAIN_SIZE");}
 globalThis.HuayuAdministrativeCatalog.validate(JSON.parse(await fs.readFile(path.join(directory,"huaxia-admin-catalog.json"),"utf8")));
 return {directory,manifest,files,publication,counts,brand};
}
export async function currentPublishedGeneration(directory=path.join(root,".data-update","published-data")){
 const pointer=JSON.parse(await fs.readFile(path.join(directory,"current.json"),"utf8"));
 assert.match(pointer.generation,/^generation-[a-f0-9]{64}-[a-z0-9-]+$/u,"INVALID_PUBLICATION_POINTER");
 const loaded=await verifyPublishedGeneration(path.join(directory,pointer.generation));
 assert.equal(loaded.publication.signature,pointer.signature);return loaded;
}
export async function syncPublishedData({directory=path.join(root,".data-update","published-data"),localSite=path.join(root,"site"),
 read=readPublicResource,now=Date.now,maximumAgeHours=6,onProgress=()=>{},repository=false}={}){
 directory=path.resolve(directory);localSite=path.resolve(localSite);
 assert.ok(directory!==localSite&&!directory.startsWith(localSite+path.sep),"Do not replace working source snapshots");
 const getManifest=async()=>{const r=await read(ORIGIN+"/desktop-assets.json",{timeoutMs:30000,maxBytes:512*1024});assert.equal(r.status,200,"PUBLIC_MANIFEST_HTTP");return validateManifest(jsonBody(r));};
 const manifest=await getManifest(),files=manifest.files.filter(f=>f.kind==="data"),hash=signature(files);
 assert.ok(datasetNames.every(n=>files.some(f=>f.path===n))&&["brand-catalog.json","brand-search-index.json","huaxia-admin-catalog.json"].every(n=>files.some(f=>f.path===n)),"INCOMPLETE_PUBLIC_MANIFEST");
 let repositoryCommit=null;
 if(repository){const r=await read("https://api.github.com/repos/1159312243h-gif/ogf-huayu_map/commits/main",{timeoutMs:15000,maxBytes:1024*1024,headers:{"User-Agent":"Huayu-public-data-check","Accept":"application/vnd.github+json"}});assert.equal(r.status,200,"PUBLIC_REPOSITORY_HTTP");repositoryCommit=jsonBody(r).sha;assert.match(repositoryCommit,/^[a-f0-9]{40}$/u);}
 await fs.mkdir(directory,{recursive:true});
 let previous;try{previous=await currentPublishedGeneration(directory);}catch(e){if(e.code!=="ENOENT")throw e;}
 // Reuse only a fully hash-verified generation. Source-age checks still run.
 const staging=previous?.publication.signature===hash?previous.directory:await fs.mkdtemp(path.join(directory,"staging-"));
 const partialDirectories=(await fs.readdir(directory,{withFileTypes:true})).filter(e=>e.isDirectory()&&/^staging-[a-zA-Z0-9]+$/u.test(e.name)).map(e=>path.join(directory,e.name)).filter(p=>p!==staging).slice(-32);
 let reused=0,downloaded=0,repositoryReused=0;
 if(staging!==previous?.directory){
  let cursor=0,failed;
  async function worker(){while(!failed&&cursor<files.length){const f=files[cursor++];try{
   let b;for(const candidate of [previous?.directory,localSite,...partialDirectories].filter(Boolean)){try{const v=await fs.readFile(path.join(candidate,f.path));if(v.length===f.bytes&&digest(v)===f.sha256){b=v;reused++;break;}}catch{}}
   const transferDeadline=Date.now()+90000;
   const fileBytes=r=>{let value=r.bytes;if((value.length!==f.bytes||digest(value)!==f.sha256)&&r.headers?.get("content-encoding")==="gzip")value=decodedBody(value);return value;};
   const matches=value=>value.length===f.bytes&&digest(value)===f.sha256;
   if(!b&&repositoryCommit){
    try{const r=await read("https://raw.githubusercontent.com/1159312243h-gif/ogf-huayu_map/"+repositoryCommit+"/site/"+f.path,{timeoutMs:Math.min(60000,transferDeadline-Date.now()),maxBytes:Math.max(Math.ceil(f.bytes*1.01)+1024,1),attempts:1});
     if(r.status===200){const value=fileBytes(r);if(matches(value)){b=value;repositoryReused++;}}}
    catch(error){onProgress({path:f.path,repositoryReadError:error.code||error.name});}
   }
   if(!b){const left=transferDeadline-Date.now();assert.ok(left>0,"PUBLIC_FILE_DEADLINE "+f.path);const r=await read(ORIGIN+"/"+f.path,{timeoutMs:left,maxBytes:Math.max(Math.ceil(f.bytes*1.01)+1024,1)});assert.equal(r.status,200,"PUBLIC_FILE_HTTP "+f.path);b=fileBytes(r);downloaded++;}
   assert.equal(b.length,f.bytes,"PUBLIC_FILE_SIZE "+f.path);assert.equal(digest(b),f.sha256,"PUBLIC_FILE_HASH "+f.path);
   const target=path.join(staging,f.path);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,b);
   onProgress({path:f.path,reused,repositoryReused,downloaded,total:files.length});
  }catch(e){failed=e;}}}
  await Promise.all([worker(),worker()]);if(failed)throw failed;
  await fs.writeFile(path.join(staging,"publication.json"),JSON.stringify({origin:ORIGIN,repositoryCommit,signature:hash,manifest,receivedAt:new Date(now()).toISOString()},null,2)+"\n");
 }
 const checked=await verifyPublishedGeneration(staging);
 const {checkFreshness}=await import("./check-data-freshness.mjs");
 const freshness=await checkFreshness({directory:staging,maximumAgeHours,now:now()});
 assert.equal(freshness.status,"passed","Published source snapshots exceed freshness budget");
 if(previous){
  for(const f of checked.files){const old=previous.files.find(v=>v.path===f.path);if(old?.sourceTime&&f.sourceTime)assert.ok(Date.parse(f.sourceTime)>=Date.parse(old.sourceTime),"PUBLIC_SOURCE_ROLLBACK "+f.path);}
  const oldPackets=Object.fromEntries(await Promise.all(datasetNames.map(async n=>[n,await readDatasetFile(path.join(previous.directory,n))])));
  const packets=Object.fromEntries(await Promise.all(datasetNames.map(async n=>[n,await readDatasetFile(path.join(staging,n))])));validateAll(packets,oldPackets);
 }
 assert.equal(signature((await getManifest()).files.filter(f=>f.kind==="data")),hash,"Publication changed during download; keep previous generation");
 const lock=path.join(directory,"promotion.lock");let handle;
 try{
  handle=await fs.open(lock,"wx");
  const currentPointer=await fs.readFile(path.join(directory,"current.json"),"utf8").catch(e=>{if(e.code==="ENOENT")return null;throw e;});
  assert.equal(currentPointer?JSON.parse(currentPointer).signature:null,previous?.publication.signature||null,"Concurrent baseline advanced; keep complete generations");
  const generation=staging===previous?.directory?path.basename(staging):"generation-"+hash+"-"+now().toString(36);
  const target=path.join(directory,generation);if(target!==staging)await fs.rename(staging,target);
  const temporary=path.join(directory,"current-"+process.pid+"-"+now()+".tmp");
  await fs.writeFile(temporary,JSON.stringify({generation,signature:hash,verifiedAt:new Date(now()).toISOString()},null,2)+"\n",{flag:"wx"});
  await fs.rename(temporary,path.join(directory,"current.json"));
  return {status:"passed",directory:target,files:files.length,reused,repositoryReused,repositoryCommit,downloaded,signature:hash,freshness,counts:checked.counts};
 }finally{if(handle){await handle.close();await fs.unlink(lock);}}
}
export function mergedPublicManifest(localManifest,published){
 const manifest=structuredClone(validateManifest(localManifest));manifest.files=[...manifest.files.filter(f=>f.kind==="code"),...published.files].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 manifest.revision=codeId(manifest.files);assert.equal(manifest.revision,localManifest.revision,"Local code order changed");return validateManifest(manifest);
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2),options={};
 for(let i=0;i<args.length;i++){if(args[i]==="--repository")options.repository=true;else if(args[i]==="--directory"&&args[i+1])options.directory=args[++i];else throw Error("Use --directory PATH and/or --repository (fixed public GitHub snapshot, no credentials)");}
 console.log(JSON.stringify(await syncPublishedData({...options,onProgress:p=>console.log(JSON.stringify(p))}),null,2));
}

