import fs from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {setTimeout as wait} from "node:timers/promises";

const sources=["https://97f87db0.ogf-atlas.pages.dev/","https://ogf-atlas.pages.dev/navigation-data/"];
const root=path.resolve("site/navigation-data");
const manifest=JSON.parse(await fs.readFile(new URL("./navigation-pages-inventory.json",import.meta.url),"utf8"));
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const packs=new Map();
async function materialize(name,check){
  const file=path.join(root,name);
  if(!file.startsWith(root+path.sep))throw Error("Invalid navigation path");
  await fs.mkdir(path.dirname(file),{recursive:true});
  const cached=await fs.readFile(file).catch(()=>null);
  if(cached&&check(cached))return cached;
  for(let attempt=0;attempt<5;attempt++){
    try{
      const response=await fetch(new URL(name,sources[attempt%sources.length]),{
        redirect:"error",signal:AbortSignal.timeout(60000)
      });
      if(!response.ok)throw Error("HTTP "+response.status);
      const body=Buffer.from(await response.arrayBuffer());
      if(!check(body))throw Error("Invalid checksum");
      await fs.writeFile(file,body);
      return body;
    }catch(error){
      if(attempt===4)throw Error(name+": "+error.message);
      await wait(1000*(attempt+1));
    }
  }
}
async function parallel(entries,action){
  const iterator=entries[Symbol.iterator]();
  async function worker(){
    for(const entry of iterator)await action(entry);
  }
  await Promise.all(Array.from({length:6},worker));
}
const pointer="current.json";
const current=JSON.parse(await materialize(pointer,body=>hash(body)===manifest[pointer]));
const prefix=current.generation+"/";
const assets=new Set();
await parallel(Object.entries(manifest).filter(([name])=>name!==pointer),async ([name,digest])=>{
  assert.ok(name.startsWith(prefix));
  const directory=JSON.parse(await materialize(name,body=>hash(body)===digest));
  for(const [key,[pack,start,length,checksum]] of Object.entries(directory)){
    assert.ok(key.startsWith(prefix)&&!assets.has(key));
    assets.add(key);
    if(!packs.has(pack))packs.set(pack,[]);
    packs.get(pack).push({start,length,checksum});
  }
});
assert.equal(assets.size,current.roadTiles+current.transitRegions+current.indexRegions);
await parallel(packs,async ([pack,records])=>{
  records.sort((a,b)=>a.start-b.start);
  const valid=body=>{
    let offset=0;
    for(const {start,length,checksum} of records){
      if(start!==offset||hash(body.subarray(start,start+length))!==checksum)return false;
      offset+=length;
    }
    return body.length===offset;
  };
  await materialize(prefix+pack+".bin",valid);
});
console.log("Staged verified navigation",current.generation,assets.size,packs.size);
