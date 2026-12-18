import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import vm from "node:vm";
import {routingContext} from "./build-navigation-pilot.mjs";
import {verifyHuaxiaNavigationBundle} from "./verify-huaxia-navigation.mjs";
import {NAVIGATION_AREAS} from "./lib/huaxia-boundary.mjs";
import {huaxiaTile} from "./build-huaxia-navigation.mjs";

const root=process.argv[2];
const {current,objects,omittedTransit}=await verifyHuaxiaNavigationBundle(root);
assert.deepEqual(current.regionCoverage.map(r=>r.id),NAVIGATION_AREAS.map(r=>r.id));
assert.equal(omittedTransit.length,current.transitRegionsIncomplete);
const app=await fs.readFile(new URL("../site/app.js",import.meta.url),"utf8");
const core=await routingContext();
for(const name of ["navigationRegionTiles","joinNavigationRegionGraphs","readHuaxiaNavigationAsset","loadHuaxiaNavigationPointer","loadHuaxiaNavigation"]){
  const match=app.match(new RegExp("  (?:async )?function "+name+"\\([^]*?\\n  \\}","u"));
  assert.ok(match,name);
  vm.runInContext(match[0],core);
}
const read=async name=>JSON.parse(await fs.readFile(path.join(root,name),"utf8"));
Object.assign(core,{huaxiaNavigationAssets:new Map(),huaxiaNavigationPointer:null,huaxiaNavigationReadAt:0,
  fetchJson:local=>read(local.replace(/^\/api\/huaxia-navigation\//u,""))
});
const roadFiles=objects.filter(record=>record.name.includes("/road/")).sort((a,b)=>b.bytes-a.bytes);
const modes=["walking","cycling","ebike"];
const routes=[];
for(const area of current.regionCoverage){
  const [w,s,e,n]=area.bounds;
  const [left,top]=huaxiaTile(n,w,14),[right,bottom]=huaxiaTile(s,e,14);
  const candidates=roadFiles.filter(({name})=>{
    const [, ,x,y]=name.slice(0,-5).split("/");
    return x>=left&&x<=right&&y>=top&&y<=bottom;
  });
  const found=new Set();
  for(const {name} of candidates.slice(0,50)){
    const packet=await read(name);
    for(const mode of modes){
      if(found.has(mode)||!packet.profiles[mode])continue;
      const samples=[];
      for(const [index] of packet.profiles[mode].rows){
        const [a,b]=packet.segments[index];
        for(const id of [a,b]){
          const [lat,lng]=packet.nodes[id];
          if(lng<w||lng>e||lat<s||lat>n||huaxiaTile(lat,lng,14).join("/")!==packet.tiles[0].id)continue;
          if(!samples.length||core.distanceMeters({lat:samples[0].lat,lon:samples[0].lng},{lat,lon:lng})>180)samples.push({lat,lng});
          if(samples.length>=20)break;
        }
        if(samples.length>=20)break;
      }
      if(samples.length<2)continue;
      const start=samples[0];
      for(const end of samples.slice(1)){
        const data=await core.loadHuaxiaNavigation([start,end],false);
        if(!data?.regionPacks.length)continue;
        const route=core.findNavigationPilotRoute(data,start,end,mode,{from:3,to:3});
        if(route?.distance>=150&&route.geometry.coordinates.length>=3){
          routes.push({area:area.id,mode,start,end,meters:Math.round(route.distance),points:route.geometry.coordinates.length});
          found.add(mode);
          break;
        }
      }
    }
    if(found.size===modes.length)break;
  }
  console.log("Accepted routes",area.name,JSON.stringify(routes.filter(r=>r.area===area.id)));
  assert.equal(found.size,modes.length,area.name);
}
let lines=0;
for(const {name} of objects.filter(record=>record.name.includes("/transit/"))){
  const batch=(await read(name)).batches[0];
  const relations=batch.elements.filter(e=>e.type==="relation"&&["bus","ferry"].includes(e.tags?.route));
  assert.ok(relations.length,name);
  lines+=relations.length;
}
assert.ok(lines>0);
console.log("Validated regional assets",current.generation,current.roadTiles,current.transitRegions,"excluded",omittedTransit.length);
await fs.writeFile("accepted-routes.json",JSON.stringify({current,routes},null,2));
