import assert from "node:assert/strict";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { buildNavigationPilot, routingContext, makeNavigationPilotTransit, refreshNavigationPilot } from "./build-navigation-pilot.mjs";

const pilot = JSON.parse(await readFile(new URL("../site/navigation-pilot.json",import.meta.url),"utf8"));
pilot.graphs = new Map();
const engine = await routingContext();
const point = (lat,lng) => ({lat,lng});
const origin = point(24.133774,142.105116);
const destination = point(24.142148,142.128678);
const route = engine.findNavigationPilotRoute(pilot,origin,destination,"walking",{from:3,to:3});
assert.ok(route && route.distance > 2900 && route.distance < 3100);
assert.ok(route.geometry.coordinates.length > 50);
assert.equal(engine.findNavigationPilotRoute(pilot,origin,point(0,0),"walking",{}),null);
assert.equal(engine.findNavigationPilotRoute(pilot,origin,destination,"driving",{}),null);
const walkGraph = engine.getNavigationPilotGraph(pilot,"walking");
const ends = route.geometry.coordinates.slice(12,40,2).map(([lng,lat])=>point(lat,lng));
for (const reverse of [false,true]) {
  const batch = engine.findNavigationWalkingBatch(walkGraph,origin,ends,reverse);
  batch.forEach((result,index) => {
    const expected = reverse
      ? engine.findNavigationRoadRoute(walkGraph,ends[index],origin,"walking",{from:3})
      : engine.findNavigationRoadRoute(walkGraph,origin,ends[index],"walking",{to:3});
    assert.equal(Boolean(result),Boolean(expected));
    assert.ok(expected && Math.abs(expected.distance-result.distance)<0.1);
    assert.deepEqual(result.geometry.coordinates[0],expected.geometry.coordinates[0]);
    assert.deepEqual(result.geometry.coordinates.at(-1),expected.geometry.coordinates.at(-1));
  });
}
const group = engine.navigationWalkingBatch(pilot);
const start = performance.now();
const many = await Promise.all(ends.map(end => group(origin,end,"walking",{to:3})));
const batchMs = performance.now()-start;
assert.ok(many.every(Boolean));
const singleStart=performance.now();
for (const end of ends) assert.ok(engine.findNavigationRoadRoute(walkGraph,origin,end,"walking",{to:3}));
const singleMs=performance.now()-singleStart;
assert.equal(group(origin,point(0,0),"walking",{to:3}),null);
const make = (id,nodes,geometry,tags) => ({id,nodes,tags,geometry:geometry.map(([lat,lon])=>({lat,lon}))});
const first = make(1,[1,2],[[0,0],[0,0.002]],{highway:"footway","oneway:foot":"yes"});
const second = make(2,[2,3],[[0,0.002],[0,0.004]],{highway:"footway","oneway:foot":"yes"});
const privateRoad = make(3,[3,4],[[0,0.004],[0,0.006]],{highway:"footway",access:"private"});
const separated = make(4,[5,6],[[0,0.008],[0,0.01]],{highway:"footway"});
const g = engine.indexNavigationRoadGraph(engine.buildNavigationRoadGraph([first,second,privateRoad,separated],"walking"));
const forward = engine.findNavigationWalkingBatch(g,point(0,0.0002),[point(0,0.001),point(0,0.003),point(0,0.005),point(0,0.009)]);
assert.deepEqual(Array.from(forward,Boolean),[true,true,false,false]);
const incoming = engine.findNavigationWalkingBatch(g,point(0,0.003),[point(0,0.0002),point(0,0.001),point(0,0.0039)],true);
assert.deepEqual(Array.from(incoming,Boolean),[true,true,false]);
assert.ok(incoming[0].geometry.coordinates[0][0] < incoming[0].geometry.coordinates.at(-1)[0]);
const weak = {...pilot,graphs:new Map(),profiles:{walking:{...pilot.profiles.walking,rows:[[pilot.segments.length,3,1]]}}};
assert.equal(engine.getNavigationPilotGraph(weak,"walking"),null);

const transitElements = [
  {type:"node",id:1,lat:24.1,lon:142.11},
  {type:"node",id:2,lat:24.1001,lon:142.1101},
  {type:"way",id:3,nodes:[1,2],geometry:[{lat:24.1,lon:142.11},{lat:24.1001,lon:142.1101}]},
  {type:"relation",id:100,tags:{type:"route",route:"bus"},members:[{type:"node",ref:1,role:"stop"},{type:"node",ref:2,role:"stop"},{type:"way",ref:3}]},
];
const counted = {osm3s:{timestamp_osm_base:"2026-12-16T13:00:00Z"},
  elements:[...transitElements,{type:"count",tags:{total:"4",nodes:"2",ways:"1",relations:"1"}}]};
assert.equal(makeNavigationPilotTransit(counted).batches[0].elements.length,4);
const omitted = {...counted,elements:[...counted.elements.slice(1,-1),{type:"count",tags:{total:"3",nodes:"1",ways:"1",relations:"1"}}]};
assert.throws(() => makeNavigationPilotTransit(omitted), /incomplete/u);
const scratch = await mkdtemp(fileURLToPath(new URL("./.pilot-test-",import.meta.url)));
const output = scratch+"/navigation-pilot.json";
const original=JSON.stringify(pilot);
try {
  await writeFile(output,original);
  await assert.rejects(refreshNavigationPilot({output,readTile:async()=>{throw Error("http 504")},readTransit:async()=>counted}),/http 504/u);
  assert.equal(await readFile(output,"utf8"),original);
} finally {
  await rm(output,{force:true});
  await rm(scratch,{recursive:true,force:true});
}
console.log(JSON.stringify({realRoadMeters:Math.round(route.distance),stations:many.length,batchMs:Math.round(batchMs*10)/10,
  independentQueriesMs:Math.round(singleMs*10)/10,restrictions:"passed",outagePreservesPrevious:"passed"}));
