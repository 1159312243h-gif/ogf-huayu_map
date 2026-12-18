import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";

const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
async function readJSON(root,file){return JSON.parse(await fs.readFile(path.join(root,file),"utf8"));}

export async function verifyHuaxiaNavigationBundle(root) {
  const [current,objects,coverage]=await Promise.all(["current.json","objects.json","coverage.json"].map(file=>readJSON(root,file)));
  if(current.format!==1||current.countryRelation!==28652||!/^hx-\d{14}-[a-f0-9]{16}$/u.test(current.generation)
    ||!Number.isFinite(Date.parse(current.sourceTime))||!Number.isSafeInteger(current.roadTiles)||current.roadTiles<1
    ||current.roadZoom!==14||current.transitZoom!==10||current.indexZoom!==8)throw Error("Invalid Huaxia generation pointer");
  if(Object.keys(current).some(key=>!same(current[key],coverage[key])))throw Error("Coverage report disagrees with the generation pointer");
  if(!Array.isArray(objects)||objects.length!==current.roadTiles+current.transitRegions+current.indexRegions)
    throw Error("Missing objects in national data inventory");
  if(current.regionCoverage){
    const ids=new Set();
    for(const region of current.regionCoverage){
      if(ids.has(region.id)||!Number.isSafeInteger(region.roadTiles)||region.roadTiles<1||region.roadTiles>current.roadTiles)
        throw Error("Invalid navigation coverage for "+region.id);
      ids.add(region.id);
    }
  }
  const paths=new Set(),road=new Set(),transit=new Set(),index=new Set(),indexedRoads=new Set(),indexedTransit=new Set();
  let bytes=0;
  const pattern=/^hx-\d{14}-[a-f0-9]{16}\/(road|transit|index)\/(\d{1,5})\/(\d{1,5})\.json$/u;
  const add=(set,key)=>{if(set.has(key))throw Error("Duplicate object "+key);set.add(key);};
  for(const record of objects){
    const match=pattern.exec(record.name);
    if(!match||!record.name.startsWith(current.generation+"/")||paths.has(record.name))throw Error("Invalid generation asset "+record.name);
    paths.add(record.name);
    const [kind,x,y]=match.slice(1),z={road:14,transit:10,index:8}[kind],id=x+"/"+y;
    if([x,y].some(value=>String(Number(value))!==value||Number(value)>=2**z))throw Error("Bad tile coordinate "+record.name);
    const body=await fs.readFile(path.join(root,record.name));
    if(body.length!==record.bytes||body.length>16*1024*1024||digest(body)!==record.sha256)throw Error("Navigation asset hash mismatch "+record.name);
    bytes+=body.length;
    const payload=JSON.parse(body);
    if(payload.format!==1||payload.sourceTime!==current.sourceTime)throw Error("Source generation mismatch "+record.name);
    if(kind==="road"){
      if(payload.tiles?.length!==1||payload.tiles[0]?.id!==id||!payload.coverage?.length
        ||!Object.values(payload.profiles||{}).some(value=>value.rows?.length>0))throw Error("Invalid road bundle "+id);
      add(road,id);
    }else if(kind==="transit"){
      if(payload.id!==id||payload.batches?.length!==1||!payload.batches[0]?.elements?.length)throw Error("Invalid transit bundle "+id);
      add(transit,id);
    }else {
      if(payload.generation!==current.generation||!Array.isArray(payload.roads)||!Array.isArray(payload.transit))
        throw Error("Invalid regional index "+id);
      for(const [items,dest,shift] of [[payload.roads,indexedRoads,6],[payload.transit,indexedTransit,2]])for(const key of items){
        if(!/^\d{1,5}\/\d{1,5}$/u.test(key)||key.split("/").map(v=>Number(v)>>shift).join("/")!==id)
          throw Error("Misindexed road or transit pack "+key);
        add(dest,key);
      }
      add(index,id);
    }
  }
  const equals=(left,right)=>left.size===right.size&&[...left].every(value=>right.has(value));
  if(road.size!==current.roadTiles||transit.size!==current.transitRegions||index.size!==current.indexRegions
    ||!equals(road,indexedRoads)||!equals(transit,indexedTransit))throw Error("Regional index coverage or completeness mismatch");
  return {current,objects,bytes,provinceSamples:coverage.provinceSamples,omittedTransit:coverage.omittedTransit};
}

export async function promoteHuaxiaNavigationBundle(root,{readCurrent,upload,promote}) {
  const verified=await verifyHuaxiaNavigationBundle(root);
  const previous=await readCurrent();
  if(previous&&Date.parse(previous.sourceTime)>Date.parse(verified.current.sourceTime))
    throw Error("Refusing to replace a newer national generation");
  for(const object of verified.objects)await upload(object.name,path.join(root,object.name),object);
  // The writer must compare and swap the observed pointer when implementing this
  // against shared storage. A failed upload can never flip the pointer.
  await promote(verified.current,previous);
  return verified.current;
}

if(typeof process!=="undefined"&&process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [, ,root]=process.argv;
  if(!root)throw Error("Usage: node scripts/verify-huaxia-navigation.mjs <national data directory>");
  const report=await verifyHuaxiaNavigationBundle(root);
  console.log(JSON.stringify({...report.current,bytes:report.bytes,provinceSamples:report.provinceSamples,
    incompleteTransit:report.omittedTransit},null,2));
}
