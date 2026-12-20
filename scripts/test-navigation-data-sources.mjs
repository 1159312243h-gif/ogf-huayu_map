import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import {navigationRoadBounds,readNavigationRoadSource,roadOnlyNavigationQuery,combineNavigationChildren} from "./navigation-refresh-sources.mjs";
import {buildNavigationPilot,makeNavigationPilotTransit,routingContext} from "./build-navigation-pilot.mjs";
import {parseOgfOpl,roadPacketFromBackup,transitPacketFromBackup,backupTimestampFromFilename} from "./import-navigation-backup.mjs";
import {navigationTransitBounds,refreshPublishedNavigationPacks,publishNavigationCatalog,publishRegionalTransitCatalog} from "./build-navigation-catalog.mjs";

const sourceTime="2026-12-17T14:58:44Z", beforeTime="2026-12-16T14:21:22Z";
const x=14948,y=7618;
const opl=[
  "n10 dV Tpublic_transport=stop_position,name=起点%20%站 x148.45 y12.495",
  "n11 dV Thighway=traffic_signals x148.454 y12.497",
  "n12 dV Tpublic_transport=stop_position,name=终点站 x148.456 y12.499",
  "w50 dV Thighway=residential,name=测试路 Nn10,n11,n12",
  "r60 dV Ttype=route,route=bus,ref=X1 Mn10@stop,w50@,n12@stop",
].join("\n");
const map=parseOgfOpl(opl);
assert.equal(map.get("node:10").tags.name,"起点 站");
assert.equal(backupTimestampFromFilename("20261212_000100UTC_ogf-planet.osm.pbf"),"2026-12-12T00:01:00Z");
assert.equal(backupTimestampFromFilename("ogf-planet.osm.pbf"),null);
assert.equal(backupTimestampFromFilename("20260230_000100UTC_ogf-planet.osm.pbf"),null);
assert.throws(()=>parseOgfOpl(opl+"\nn10 dV T x148.46 y12.5"),/Duplicate/u);
const roads=roadPacketFromBackup(map,x,y,sourceTime);
const transit=transitPacketFromBackup(map,x,y,sourceTime);
const bus=makeNavigationPilotTransit(transit,navigationTransitBounds(x,y));
assert.equal(bus.batches[0].elements.find(element=>element.id===60).members.length,3);
assert.equal(roads.elements.find(element=>element.type==="way").nodes[1],11);
assert.throws(()=>roadPacketFromBackup(parseOgfOpl(opl.split("\n").filter(l=>!l.startsWith("n11")).join("\n")),x,y,sourceTime),/missing node/u);
assert.throws(()=>makeNavigationPilotTransit({...transit,elements:transit.elements.map(item=>item.id===60
  ? {...item,members:item.members.filter(member=>member.ref!==12)}:item)},navigationTransitBounds(x,y)),/stops or route paths/u);
assert.throws(()=>transitPacketFromBackup(parseOgfOpl(opl.replace("n12@stop","n99@stop")),x,y,sourceTime),/Missing bus relation member/u);
assert.match(roadOnlyNavigationQuery(x,y),/\.data out body geom;\.data out count;$/);
const core=await routingContext();
const fallback=await readNavigationRoadSource(x,y,{
  loadEdge:async()=>{throw Error("HTTP 504");},
  loadRoadOnly:async query=>{assert.equal(query,roadOnlyNavigationQuery(x,y));return {...roads,elements:roads.elements.slice(0,-1)};},
  loadBackup:async()=>roads,validate:core.validateHuayuBasemapPayload,minimumSourceTime:beforeTime,
});
assert.equal(fallback.source,"backup");
const alternate=await readNavigationRoadSource(x,y,{
  loadEdge:async()=>({...roads,osm3s:{timestamp_osm_base:beforeTime}}),
  loadRoadOnly:async()=>roads,validate:core.validateHuayuBasemapPayload,minimumSourceTime:sourceTime,
});
assert.equal(alternate.source,"overpass-roads");
await assert.rejects(readNavigationRoadSource(x,y,{loadEdge:async()=>{throw Error("HTTP 504");},
  loadRoadOnly:async()=>{throw Error("timeout");},validate:core.validateHuayuBasemapPayload}),/basemap.*504.*overpass.*timeout/u);
const readChildren=[];
const joined=await combineNavigationChildren(x,y,async(cx,cy)=>{readChildren.push(cx+"/"+cy);return roads;},core.validateHuayuBasemapPayload);
assert.equal(new Set(readChildren).size,4);
assert.deepEqual(joined.elements.at(-1).tags,roads.elements.at(-1).tags);
await assert.rejects(combineNavigationChildren(x,y,async(cx,cy)=>{
  if(cx===x*2+1&&cy===y*2+1)throw Error("Missing child");
  return roads;
},core.validateHuayuBasemapPayload),/Missing child/u);
await assert.rejects(combineNavigationChildren(x,y,async(cx)=>cx===x*2 ? roads :
  {...roads,osm3s:{timestamp_osm_base:beforeTime}},core.validateHuayuBasemapPayload),/different OGF generations/u);
const root=await fs.mkdtemp(path.join(os.tmpdir(),"huayu-source-check-"));
try {
  let releaseRoad;
  const roadStall=new Promise(resolve=>{releaseRoad=resolve;});
  const report=await Promise.race([
    refreshPublishedNavigationPacks(root,
      async()=>{await roadStall;throw Error("HTTP 504");},
      async()=>{releaseRoad();return transit;},{seed:[x+"/"+y]}),
    new Promise((_,reject)=>setTimeout(()=>reject(Error("Bus refresh waited on a blocked road read")),750)),
  ]);
  assert.equal(report.accepted.length,0);
  assert.equal(report.transit.accepted.length,1);
  let manifest=JSON.parse(await fs.readFile(path.join(root,"navigation-index.json"),"utf8"));
  assert.equal(manifest.tiles[x+"/"+y],undefined);
  const fixture=manifest.transit[x+"/"+y];
  assert.ok(fixture.file.startsWith("navigation/transit-"));
  const retained=await publishRegionalTransitCatalog(root,[{x,y,payload:{...transit,osm3s:{timestamp_osm_base:beforeTime}}}]);
  assert.equal(retained.rejected.length,1);
  await publishNavigationCatalog(root,[{x,y,payload:roads}]);
  manifest=JSON.parse(await fs.readFile(path.join(root,"navigation-index.json"),"utf8"));
  assert.equal(manifest.transit[x+"/"+y].sha256,fixture.sha256);
  assert.ok(manifest.tiles[x+"/"+y]);
  const source=await fs.readFile(new URL("../site/app.js",import.meta.url),"utf8");
  for(const name of ["navigationRegionTiles","loadNavigationRegionCatalog","loadNavigationTransitPack","loadRegionalNavigation","loadNavigationPilot","mergeTransitBusRoutingPacket"]){
    const match=source.match(new RegExp("  (?:async )?function "+name+"\\([^]*?\\n  \\}","u"));
    assert.ok(match,name);
    vm.runInContext(match[0],core);
  }
  const fetched=[];
  Object.assign(core,{navigationRegionCatalogPromise:null,navigationRegionPacks:new Map(),loadHuaxiaNavigation:async()=>null,
    NAVIGATION_PILOT_BOUNDS:[-1,-1,1,1],fetchJson:async file=>{
      fetched.push(file);
      if(file==="./navigation-index.json")return {format:1,tiles:{},transit:manifest.transit};
      return JSON.parse(await fs.readFile(path.join(root,file.slice(2)),"utf8"));
    }
  });
  const endpoints=[{lat:12.495,lng:148.45},{lat:12.499,lng:148.456}];
  const snapshot=await core.loadNavigationPilot(endpoints,true);
  assert.equal(snapshot.regionPacks.length,0);
  assert.equal(snapshot.transit.batches[0].elements.find(e=>e.id===60).tags.ref,"X1");
  assert.equal(await core.loadNavigationPilot(endpoints,false),null);
  assert.equal(fetched.length,2);
const items=snapshot.transit.batches[0].elements;
const bounds=snapshot.transit.batches[0].bounds;
const network={stops:[]};
Object.assign(core,{
  transitBusRoutingElements:new Map(),stationConnectorCache:new Map(),
  collectTransitNetwork(received,extent,withBus){
    assert.equal(received,items);
    assert.equal(extent,bounds);
    assert.equal(withBus,true);
    return {stops:[{id:"fixture"}]};
  },
  mergeTransitDisplaySources:(_network,packet)=>packet.stops,
  mergeTransitStops:stops=>stops,
  invalidateTransitRoutingCaches(){}
});
core.mergeTransitBusRoutingPacket(network,items,bounds);
assert.equal(network.stops[0].id,"fixture");
assert.equal(core.transitBusRoutingElements.get("relation:60").tags.ref,"X1");
}finally{
  if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith("huayu-source-check-"))await fs.rm(root,{recursive:true,force:true});
}
const pack=await buildNavigationPilot([{x,y,payload:fallback.payload}]);
assert.ok(pack.profiles.walking.rows.length);
assert.ok(navigationRoadBounds(x,y)[1]<148.45);
console.log("Navigation data source checks passed: counted fallback, historical backup geometry, independent bus snapshot, stalled roads, stale transit rejection, and browser transit-only read.");
