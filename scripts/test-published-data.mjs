import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {syncPublishedData,currentPublishedGeneration,mergedPublicManifest} from "./sync-published-data.mjs";
const root=path.resolve(new URL("../",import.meta.url).pathname.replace(/^\/(?:([A-Za-z]:))/u,"$1"));
const local=JSON.parse(await fs.readFile(path.join(root,"site/desktop-assets.json"),"utf8"));
const temp=await fs.mkdtemp(path.join(os.tmpdir(),"huayu-published-data-")),directory=path.join(temp,"baseline");
let mode="ok",requests=0;
const reader=async url=>{requests++;if(url.endsWith("/desktop-assets.json"))return {status:200,bytes:Buffer.from(JSON.stringify(local))};
 const name=new URL(url).pathname.slice(1),bytes=await fs.readFile(path.join(root,"site",name));
 return {status:200,bytes:mode==="corrupt"&&name==="station-access.json"?Buffer.from("{}"):bytes};};
try{
 const result=await syncPublishedData({directory,localSite:path.join(root,"site"),read:reader,maximumAgeHours:336});
 assert.equal(result.status,"passed");assert.ok(result.files>10);assert.equal(result.downloaded,0);
 const loaded=await currentPublishedGeneration(directory);assert.equal(loaded.publication.signature,result.signature);
 const pointer=await fs.readFile(path.join(directory,"current.json"),"utf8");
 await assert.rejects(syncPublishedData({directory,read:reader,maximumAgeHours:.01}),/freshness/u);assert.equal(await fs.readFile(path.join(directory,"current.json"),"utf8"),pointer);
 await fs.writeFile(path.join(loaded.directory,"station-access.json"),"{}");
 await assert.rejects(currentPublishedGeneration(directory),/PUBLICATION_SIZE/u);
 assert.equal(await fs.readFile(path.join(directory,"current.json"),"utf8"),pointer,"corruption never promotes a partial generation");
 const other=path.join(temp,"other");mode="corrupt";
 await assert.rejects(syncPublishedData({directory:other,localSite:path.join(temp,"absent"),read:reader,maximumAgeHours:336}),/PUBLIC_FILE_SIZE/u);
 await assert.rejects(fs.readFile(path.join(other,"current.json")),{code:"ENOENT"});
 // The alternate source is pinned, public, and still must match production hashes.
 mode="ok";let repositoryFiles=0;
 const repositoryRead=async(url,options)=>{
  if(url.startsWith("https://api.github.com/"))return {status:200,bytes:Buffer.from(JSON.stringify({sha:"a".repeat(40)}))};
  if(url.startsWith("https://raw.githubusercontent.com/")){assert.ok(url.includes("/"+"a".repeat(40)+"/site/"));repositoryFiles++;return reader("https://ogf-atlas.pages.dev/"+url.split("/site/")[1]);}
  return reader(url,options);
 };
 const alternate=await syncPublishedData({directory:path.join(temp,"alternate"),localSite:path.join(temp,"absent"),read:repositoryRead,repository:true,maximumAgeHours:336});
 assert.equal(alternate.repositoryReused,alternate.files);assert.equal(alternate.downloaded,0);assert.equal(repositoryFiles,alternate.files);
 let manifestReads=0;
 const changedReader=async(url,options)=>{
  if(url.endsWith("/desktop-assets.json")&&++manifestReads===2){const changed=structuredClone(local);changed.files.find(f=>f.kind==="data").sha256="0".repeat(64);return {status:200,bytes:Buffer.from(JSON.stringify(changed))};}
  return reader(url,options);
 };
 const mixed=path.join(temp,"mixed");await assert.rejects(syncPublishedData({directory:mixed,read:changedReader,maximumAgeHours:336}),/Publication changed/u);
 await assert.rejects(fs.readFile(path.join(mixed,"current.json")),{code:"ENOENT"});
 const clean=await syncPublishedData({directory:path.join(temp,"clean"),localSite:path.join(root,"site"),read:reader,maximumAgeHours:336});
 const m=mergedPublicManifest(local,await currentPublishedGeneration(path.join(temp,"clean")));assert.equal(m.files.filter(f=>f.kind==="code").length,local.files.filter(f=>f.kind==="code").length);
 console.log("Published baseline passed: real snapshot validators, hash/size checks, code preservation, source-age rejection, corrupt/incomplete failure retention and atomic pointer.");
}finally{assert.ok(path.resolve(temp).startsWith(path.resolve(os.tmpdir())+path.sep+"huayu-published-data-"));await fs.rm(temp,{recursive:true,force:true});}

