import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import {createHash} from "node:crypto";
import {routingContext} from "./build-navigation-pilot.mjs";
import {publishNavigationCatalog,refreshPublishedNavigationPacks} from "./build-navigation-catalog.mjs";

const app = await fs.readFile(new URL("../site/app.js",import.meta.url),"utf8");
const get = async f => fs.readFile(new URL("../site/"+f,import.meta.url),"utf8");
const directory = JSON.parse(await get("navigation-index.json"));
const context = await routingContext();
for(const name of ["navigationRegionTiles","joinNavigationRegionGraphs","loadNavigationRegionCatalog","loadNavigationRegionPack","loadNavigationTransitPack","loadRegionalNavigation","loadNavigationPilot"]){
  const source = app.match(new RegExp("  (?:async )?function "+name+"\\([^]*?\\n  \\}","u"));
  assert.ok(source,name);
  vm.runInContext(source[0],context);
}
const visited = new Map();
Object.assign(context,{navigationRegionCatalogPromise:null,navigationRegionPacks:new Map(),loadHuaxiaNavigation:async()=>null,
  NAVIGATION_PILOT_BOUNDS:[0,0,0.001,0.001],loadLegacyNavigationPilot:async()=>null,
  fetchJson:async url=>{
    visited.set(url,(visited.get(url)||0)+1);
    const contents=await get(url.slice(2));
    if(url.includes("/roads-")) {
      const entry=Object.values(directory.tiles).find(item=>item.file===url.slice(2));
      assert.equal(createHash("sha256").update(contents).digest("hex"),entry.sha256);
    }
    return JSON.parse(contents);
  }
});
const samples = [
  [{lat:24.1337736,lng:142.1051157},{lat:24.1421477,lng:142.1286782}],
  [{lat:12.452507,lng:148.317785}],
  [{lat:14.633,lng:152.963}],
];
const results=[];
for(const endpoints of samples){
  const packets = await context.loadNavigationPilot(endpoints);
  assert.ok(packets?.regionPacks.length);
  const graph=context.getNavigationPilotGraph(packets,"walking");
  let [a,b]=endpoints;
  if(!b){
    const line=graph.segments.find(seg=>seg.distance>40 && seg.distance<500 && [seg.first,seg.second].every(p=>context.navigationPilotCovers(packets,p)));
    assert.ok(line);
    a={lat:line.first.lat,lng:line.first.lon};
    b={lat:line.second.lat,lng:line.second.lon};
  }
  const route=context.findNavigationPilotRoute(packets,a,b,"walking",{from:3,to:3});
  assert.ok(route?.geometry.coordinates.length>1);
  results.push({lat:a.lat,lon:a.lng,meters:Math.round(route.distance),packs:packets.regionPacks.length});
}
assert.ok(results[0].meters>2800 && results[0].meters<3300);
assert.ok(results[0].packs>=2);
assert.equal(await context.loadNavigationPilot([{lat:-40,lng:4},{lat:-40.01,lng:4.01}]),null);
assert.ok([...visited.values()].every(count=>count===1));
const wrap=context.navigationRegionTiles([{lat:3,lng:179.99},{lat:3.001,lng:-179.99}]);
assert.ok(wrap.length<30 && wrap.every(id=>Number(id.split("/")[0])>16375 || Number(id.split("/")[0])<8));
const reportDirectory=await fs.mkdtemp(path.join(os.tmpdir(),"huayu-navigation-regions-"));
try {
  const file=path.join(reportDirectory,"navigation-index.json");
  const before=await get("navigation-index.json");
  await fs.writeFile(file,before);
  const bad=await publishNavigationCatalog(reportDirectory,[{x:14659,y:7059,payload:{remark:"partial",osm3s:{timestamp_osm_base:"2026-12-18T00:00:00Z"},elements:[]}}]);
  assert.equal(bad.rejected.length,1);
  const offline=await refreshPublishedNavigationPacks(reportDirectory,async()=>{throw Error("HTTP 504")});
  assert.equal(offline.unavailable.length,Object.keys(directory.tiles).length);
  assert.equal(await fs.readFile(file,"utf8"),before);
} finally {await fs.rm(reportDirectory,{recursive:true,force:true});}
console.log(JSON.stringify({results,missingCoverage:"preserved",totalTiles:Object.keys(directory.tiles).length}));
