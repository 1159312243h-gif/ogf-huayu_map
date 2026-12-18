import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import {buildHuaxiaNavigation,huaxiaTile} from "./build-huaxia-navigation.mjs";
import {NAVIGATION_AREAS,huaxiaBoundaryMembers,huaxiaBoundaryGeometry,prepareHuaxiaScope} from "./lib/huaxia-boundary.mjs";
import {serveHuaxiaNavigation} from "../site/huaxia-navigation-server.js";
import {routingContext} from "./build-navigation-pilot.mjs";
import {verifyHuaxiaNavigationBundle,promoteHuaxiaNavigationBundle} from "./verify-huaxia-navigation.mjs";

const rectangles=[
  [142.07,24.08,142.16,24.19],
  [148.37,12.44,148.55,12.56],
  [152.92,14.57,153.05,14.70],
  [164.15,25.21,164.29,25.37],
];
const boundaryObjects=new Map(),members=[];
let id=100000;
function appendRing(box,role) {
  const [w,s,e,n]=box;
  const coords=[[w,s],[e,s],[e,n],[w,n]],nodes=[];
  for(const [lon,lat] of coords){
    const node={type:"node",id:++id,lon,lat};
    nodes.push(node.id);
    boundaryObjects.set("node:"+node.id,node);
  }
  const ways=[nodes.slice(0,3),[nodes[0],nodes[3],nodes[2]]];
  for(const refs of ways){
    const way={type:"way",id:++id,nodes:refs};
    boundaryObjects.set("way:"+way.id,way);
    members.push({type:"way",ref:way.id,role});
  }
}
rectangles.forEach(box=>appendRing(box,"outer"));
appendRing([142.13,24.12,142.14,24.14],"inner");
const rel={id:28652,type:"relation",tags:{boundary:"administrative"},members};
const selected=huaxiaBoundaryMembers(rel,()=>null);
const geometry=huaxiaBoundaryGeometry(selected,boundaryObjects);
const scope=prepareHuaxiaScope(geometry);
assert.equal(scope.contains(24.13,142.135),false);
assert.equal(scope.contains(25.25,164.22),true);
assert.equal(scope.contains(11,151),false);
assert.throws(()=>huaxiaBoundaryMembers({...rel,id:11},()=>null),/28652/u);
const pts=[[24.113,142.105],[12.493,148.43],[14.63,152.96],[25.29,164.215]];
const nodes=[],ways=[],routes=[],checks=[];
for(const [i,[lat,lon]] of pts.entries()){
  const [x]=huaxiaTile(lat,lon,14), seam=(x+1)/16384*360-180;
  const records=[seam-0.0018,seam-0.0007,seam+0.0008,seam+0.0018].map((lng,j)=>({
    type:"node",id:100*i+j+1,lat,lon:lng,tags:j===0||j===3?{highway:"bus_stop",name:"Fixture "+i+" "+j}:{} }));
  nodes.push(...records);
  const first={type:"way",id:3000+i*2,nodes:records.slice(0,3).map(n=>n.id),tags:{highway:"residential",name:"Fixture road "+i}};
  const second={type:"way",id:3001+i*2,nodes:records.slice(2).map(n=>n.id),tags:{highway:"residential"}};
  ways.push(first,second);
  routes.push({type:"relation",id:5000+i,tags:{type:"route",route:"bus",ref:"B"+i},members:[
    {type:"node",ref:records[0].id,role:"stop"},{type:"way",ref:first.id,role:""},
    {type:"way",ref:second.id,role:""},{type:"node",ref:records[3].id,role:"stop"},
  ]});
  checks.push(records.map(({lat,lon})=>({lat,lng:lon})));
}
ways.push({type:"way",id:8123,nodes:[nodes[0].id],tags:{highway:"service"}});
// A likely bus line with a missing member must not certify coverage.
routes[2].members.push({type:"way",ref:912345,role:""});
const off=[{type:"node",id:7000,lat:11,lon:151,tags:{}},{type:"node",id:7001,lat:11.001,lon:151,tags:{}}];
const outsideRoad={type:"way",id:7999,nodes:[7000,7001],tags:{highway:"primary"}};
const temp=await fs.mkdtemp(path.join(os.tmpdir(),"huaxia-nation-check-"));
try {
  const areas=NAVIGATION_AREAS.map((area,i)=>({
    ...area,geometry:{type:"MultiPolygon",coordinates:[geometry.coordinates[i]]}
  }));
  assert.deepEqual(areas.map(area=>area.id),[28652,478412,426157,305055]);
  for(const area of areas){
    assert.deepEqual(huaxiaBoundaryMembers({...rel,id:area.id},()=>null,area.id),selected);
  }
  const build=await buildHuaxiaNavigation({areas,elements:[...nodes,...off,...ways,outsideRoad,...routes],geometry,
    sourceTime:"2026-12-17T12:00:00Z",output:temp,sourceDigest:"fixture"});
  assert.equal(build.countryRelation,28652);
  assert.equal(build.singleNodeRoadCount,1);
  const report=JSON.parse(await fs.readFile(path.join(temp,"coverage.json"),"utf8"));
  assert.deepEqual(report.singleNodeRoads,[8123]);
  await assert.rejects(buildHuaxiaNavigation({
    elements:[nodes[0],{type:"way",id:8124,nodes:[nodes[0].id,99999],tags:{highway:"service"}}],
    geometry,sourceTime:"2026-12-17T12:00:00Z",output:path.join(temp,"incomplete"),sourceDigest:"fixture"
  }),/Incomplete road 8124 missing node 99999/u);
  assert.equal(build.roadTiles,8);
  assert.deepEqual(build.regionCoverage.map(region=>region.roadTiles),[2,2,2,2]);
  assert.ok(build.regionCoverage[2].incompleteTransit>0);
  assert.ok(build.regionCoverage[1].transitRegions>0);
  assert.ok(build.indexRegions>=4);
  assert.ok(build.transitRegions>0);
  assert.ok(build.transitRegionsIncomplete>0);
  const checked=await verifyHuaxiaNavigationBundle(temp);
  assert.equal(checked.current.roadTiles,8);
  let written=0,pointerWrites=0;
  await assert.rejects(promoteHuaxiaNavigationBundle(temp,{
    readCurrent:async()=>null,upload:async()=>{if(++written===3)throw Error("upload interrupted");},
    promote:async()=>{pointerWrites++;}
  }),/upload interrupted/u);
  assert.equal(pointerWrites,0);
  await assert.rejects(promoteHuaxiaNavigationBundle(temp,{
    readCurrent:async()=>({sourceTime:"2026-12-18T10:00:00Z"}),upload:async()=>{throw Error("upload should not start");},
    promote:async()=>{pointerWrites++;}
  }),/newer national generation/u);
  await promoteHuaxiaNavigationBundle(temp,{
    readCurrent:async()=>null,upload:async()=>{written++;},promote:async(value)=>{assert.equal(value.generation,build.generation);pointerWrites++;}
  });
  assert.equal(pointerWrites,1);
  const root="https://example.test/api/huaxia-navigation/";
  const keys=[];
  const bucket={get:async name=>{
    keys.push(name);
    const bytes=await fs.readFile(path.join(temp,name)).catch(()=>null);
    return bytes?{size:bytes.length,body:new Response(bytes).body,httpEtag:'"test"'}:null;
  }};
  const core=await routingContext();
  const app=await fs.readFile(new URL("../site/app.js",import.meta.url),"utf8");
  for(const name of ["navigationRegionTiles","joinNavigationRegionGraphs","readHuaxiaNavigationAsset","loadHuaxiaNavigationPointer","loadHuaxiaNavigation","applyNavigationPilotTransit"]){
    const match=app.match(new RegExp("  (?:async )?function "+name+"\\([^]*?\\n  \\}","u"));
    assert.ok(match,name);vm.runInContext(match[0],core);
  }
  Object.assign(core,{
    huaxiaNavigationAssets:new Map(),huaxiaNavigationPointer:null,huaxiaNavigationReadAt:0,
    fetchJson:async local=>{
      const request=new Request("https://example.test"+local);
      const response=await serveHuaxiaNavigation(request,{HUAXIA_NAVIGATION:bucket});
      if(!response.ok)throw Error(String(response.status));
      return response.json();
    },
  });
  for(const [i,points] of checks.entries()){
    const [start,, ,end]=points;
    const known=await core.loadHuaxiaNavigation([start,end],true);
    assert.ok(known?.regionPacks.length>=2);
    const route=core.findNavigationPilotRoute(known,start,end,"walking",{from:3,to:3});
    assert.ok(route?.distance>250&&route.distance<450);
    if(i===2)assert.equal(known.transit,null,"an incomplete relation cannot certify the region");
    else {
      assert.ok(known.transit?.batches[0].elements.some(e=>e.id===5000+i));
      assert.ok(known.transit.batches.every(batch=>batch.boundaryLimited));
      assert.equal(core.applyNavigationPilotTransit(known,{},[start,end]),false);
    }
  }
  assert.equal(await core.loadHuaxiaNavigation([{lat:11,lng:151}],false),null);
  assert.equal(keys.filter(k=>k==="current.json").length,1);
  const current=await serveHuaxiaNavigation(new Request(root+"current.json"),{HUAXIA_NAVIGATION:bucket});
  assert.equal(current.status,200);
  assert.equal((await current.json()).roadTiles,8);
  assert.equal((await serveHuaxiaNavigation(new Request(root+"current.json"),{})).status,404);
  assert.equal((await serveHuaxiaNavigation(new Request(root+"current.json",{method:"PUT"}),{HUAXIA_NAVIGATION:bucket})).status,405);
  assert.equal((await serveHuaxiaNavigation(new Request(root+build.generation+"/road/16384/0.json"),{HUAXIA_NAVIGATION:bucket})).status,404);
  console.log("Huaxia national pipeline passed: official relation scope, island parts, exclusion holes, R2 reads, stepping across tiles in four regions, and incomplete transit isolation.");
}finally{
  if(path.dirname(temp)===os.tmpdir()&&path.basename(temp).startsWith("huaxia-nation-check-"))await fs.rm(temp,{recursive:true,force:true});
}
