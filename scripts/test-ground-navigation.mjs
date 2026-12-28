import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const app = await readFile(new URL("../site/app.js", import.meta.url), "utf8");
const context = vm.createContext({
  ROAD_ENDPOINT_SNAP_METERS:Infinity, ROAD_CONNECTION_SNAP_METERS:3,
  WALKING_SPEED_KMH:4.5, CYCLING_SPEED_KMH:15, ROUTING_URL:"https://routing.example", OVERPASS_URL:"https://roads.example",
  setTimeout, clearTimeout, queueMicrotask, AbortSignal, huayuLiveBasemapTileRevision:0, stationAccessData:null, multimodalWaysById:new Map(), GROUND_ROAD_CHECK_MS:500, GROUND_ROAD_READ_MS:24000, GROUND_ROAD_SNAPSHOT_TTL_MS:120000, HUAYU_LIVE_BASEMAP_SNAPSHOT_CACHE_MS:10800000, groundRoadSnapshots:new Map(),
  huayuLiveBasemapSharedTileCache:new Map(),
  huayuLiveBuildingTileBounds:()=>({south:-1,west:-1,north:1,east:1}),
  huayuBasemapSourceAuthority:()=>({compare:()=>0,accepts:()=>true}),
  routeConnectorMode:"auto", groundConnectorCache:new Map(),
  clamp: (x, min, max) => Math.max(min, Math.min(max, x)),
  distanceMeters: (a, b) => Math.hypot(a.lat - b.lat, a.lon - b.lon) * 111320,
});
for (const name of [
  "navigationRoadWayComplete", "roadFallbackWayAllowed", "navigationRoadDirection", "roadFallbackSpeedKmh",
  "buildNavigationRoadGraph", "navigationRoadComponents", "localRoadRouteSteps", "navigationRoadSnaps", "findNavigationRoadRoute",
  "projectPointToTransitSegment", "pushRailQueue", "popRailQueue", "verifiedDrivingRoadRoute", "fetchVerifiedDrivingRoadRoute", "findModeRoadRoute",
  "navigationWalkingBatch", "findNavigationWalkingBatch", "resumeGroundSearchOnTile", "groundRoadTilePacket", "saveGroundRoadTile", "readGroundRoadTile", "mergeGroundRoadSources",
  "groundRoadQueryRegions", "splitGroundRoadRegion", "groundRoadRequestQueue", "groundRoadRegionQuery", "readGroundRoadRegion", "loadGroundRoadSnapshot", "createGroundRoutingSession", "navigationWaysFromBasemap", "groundConnectorBasemapTiles", "indexNavigationRoadGraph", "nearbyGroundAccessSegments",
  "estimateGroundConnector", "unavailableRoadConnector", "roadConnectorFromRoute", "fetchRoadConnector",
  "automaticGroundConnectorPriority", "compareAutomaticGroundConnectors", "routeTransitTransfer",
  "enrichPlanGroundConnectors", "stationSourcePoint",
]) {
  const match = app.match(new RegExp("  (?:async )?function " + name + "\\([^]*?\\n  \\}", "u"));
  assert.ok(match, name);
  vm.runInContext(match[0], context);
}
vm.runInContext(app.match(/const ROAD_CONNECTION_SNAP_METERS = [^;]+;/)[0],context);
const plain = (value) => JSON.parse(JSON.stringify(value));
const point = (lon, lat) => ({lon, lat});
const endpoint = (lng, lat) => ({lng, lat});
const way = (id, nodes, geometry, tags = {}) => ({id,nodes,geometry,tags:{highway:"residential",...tags}});
const west = way("west", [1,2], [point(0,0),point(0,0.004)]);
const east = way("east", [3,4], [point(0.008,0),point(0.008,0.004)]);
const bridge = way("bridge", [2,5,4], [point(0,0.004),point(0.004,0.006),point(0.008,0.004)], {bridge:"yes"});
const origin = endpoint(0,0.001), destination = endpoint(0.008,0.001);
const search = (ways, mode, from=origin, to=destination, limits) =>
  context.findNavigationRoadRoute(context.buildNavigationRoadGraph(ways,mode),from,to,mode,limits);
for (const mode of ["walking","cycling","driving"]) {
  assert.equal(search([west,east],mode),null, mode + " cannot cross disconnected river banks");
  const stop=endpoint(0.00835,0.001);
  const limits=vm.runInContext("({to:ROAD_CONNECTION_SNAP_METERS})",context);
  assert.equal(search([west,east],mode,origin,stop,limits),null,"off-road stop still needs a bridge");
  const nearStop=search([west,east,bridge],mode,origin,stop,limits);
  assert.ok(nearStop.endpointOffsets[1]>25 && nearStop.distance>1300);
  assert.equal(nearStop.geometry.coordinates.at(-1)[0],0.008,"end on the road, never draw the snap gap");
  const route=search([west,east,bridge],mode);
  assert.ok(route && route.distance > 1300, mode + " takes the actual curved bridge");
  assert.ok(route.geometry.coordinates.some(([lng,lat])=>lng===0.004&&lat===0.006));
  const partial=search([east],mode,endpoint(0.0081,0.001),endpoint(0.008,0.003));
  assert.ok(partial && partial.endpointOffsets[0]>8);
  assert.ok(partial.geometry.coordinates.every(([lng])=>Math.abs(lng-0.008)<1e-8), "no off-road snap connector is drawn");
  assert.equal(search([east],mode,endpoint(0.0081,0.001),endpoint(0.008,0.003),{from:3}),null);
}
const oneWay=way("oneway",[1,2],[point(0,0),point(0,0.004)],{oneway:"yes","oneway:bicycle":"no"});
assert.equal(search([oneWay],"driving",endpoint(0,0.003),endpoint(0,0.001)),null,"no driving against one-way streets");
assert.ok(search([oneWay],"cycling",endpoint(0,0.003),endpoint(0,0.001)),"honor explicit bicycle exceptions");
assert.ok(search([oneWay],"walking",endpoint(0,0.003),endpoint(0,0.001)),"a vehicle one-way does not by itself restrict walking");
const footDirection=(tags,reverse=false)=>{
  const endpoints=[endpoint(0,0.001),endpoint(0,0.003)];
  return search([way("via",[1,2],oneWay.geometry,tags)],"walking",...reverse?endpoints.reverse():endpoints);
};
assert.ok(footDirection({oneway:"-1"}));
assert.ok(footDirection({junction:"roundabout"},true));
assert.equal(footDirection({"oneway:foot":"yes"},true),null);
assert.equal(footDirection({"oneway:foot":"-1"}),null);
assert.equal(footDirection({"foot:backward":"no"},true),null);
assert.equal(footDirection({"foot:forward":"no","foot:backward":"no"}),null);
assert.ok(footDirection({oneway:"yes","foot:forward":"no"},true));
const walkingOnlyBridge = {...bridge,tags:{highway:"footway",bridge:"yes",bicycle:"no"}};
assert.ok(search([west,east,walkingOnlyBridge],"walking"));
assert.equal(search([west,east,walkingOnlyBridge],"cycling"),null);
assert.equal(search([west,east,walkingOnlyBridge],"driving"),null);
const disconnectedBridge={...bridge,nodes:[20,50,40]};
assert.equal(search([west,east,disconnectedBridge],"walking"),null,"a grade-separated crossing with different OGF nodes does not connect");
const slowStreet=way("slow",[30,31],[point(0,0),point(0.01,0)], {maxspeed:"10"});
const fastDetour=way("fast",[30,32,31],[point(0,0),point(0.005,0.004),point(0.01,0)], {maxspeed:"80"});
const driveGraph=context.indexNavigationRoadGraph(context.buildNavigationRoadGraph([slowStreet,fastDetour],"driving"));
const driveFrom=endpoint(0,0),driveTo=endpoint(0.01,0);
const fastRoute=context.findNavigationRoadRoute(driveGraph,driveFrom,driveTo,"driving");
assert.ok(fastRoute.geometry.coordinates.some(([lng,lat])=>lng===0.005&&lat===0.004),
  "destination-directed search still finds the faster road around a detour");
assert.deepEqual(plain(context.findNavigationRoadRoute(driveGraph,driveFrom,driveTo,"driving")),plain(fastRoute),
  "repeated endpoint snaps return the same route");
assert.equal(context.findNavigationRoadRoute(driveGraph,endpoint(0,-0.0001),driveTo,"driving",{from:3}),null);
assert.ok(context.findNavigationRoadRoute(driveGraph,endpoint(0,-0.0001),driveTo,"driving",{from:25}),
  "the saved entrance snap keeps the original distance tolerance");
assert.equal(context.roadFallbackWayAllowed({highway:"footway",foot:"private"},"walking"),false);
assert.equal(context.roadFallbackWayAllowed({highway:"cycleway",foot:"yes"},"walking"),true);
for (const mode of ["walking", "cycling", "ebike"]) {
  assert.equal(context.roadFallbackWayAllowed({highway:"motorway"},mode),false);
}
assert.equal(context.roadFallbackWayAllowed({highway:"motorway"},"motorcycle"),true);
assert.equal(context.roadFallbackWayAllowed({highway:"motorway",motorcycle:"no"},"motorcycle"),false);
const motorway = way("motorway", [30,31], [point(0,0),point(0.01,0)], {highway:"motorway",lanes:"6"});
const coveredDetour = {...fastDetour,tags:{highway:"residential",maxspeed:"20",covered:"yes"}};
const tollGraph=context.buildNavigationRoadGraph([motorway,coveredDetour],"driving");
const motorwayRoute=context.findNavigationRoadRoute(tollGraph,driveFrom,driveTo,"driving");
assert.ok(motorwayRoute.roadMetrics.toll>0.6);
for (const objective of ["cheapest","shade"]) {
  const alternate=context.findNavigationRoadRoute(tollGraph,driveFrom,driveTo,"driving",{objective});
  assert.equal(alternate.roadMetrics.toll,0);
  assert.ok(alternate.roadMetrics.shade>1000);
}

const validDriving={geometry:{type:"LineString",coordinates:[[0,0.001],[0,0.004],[0.004,0.006],[0.008,0.004],[0.008,0.001]]},distance:1660,duration:210};
assert.ok(context.verifiedDrivingRoadRoute(validDriving,origin,destination,{}));
assert.equal(context.verifiedDrivingRoadRoute(validDriving,origin,endpoint(0.01,0.001),{}),null,"distant provider snaps are rejected");
assert.equal(context.verifiedDrivingRoadRoute({...validDriving,geometry:{type:"LineString",coordinates:[[0,0.001]]}},origin,destination,{}),null);
let remoteCalls=0;
const consultedModes=[];
Object.assign(context,{
  fetchJson:async()=>{remoteCalls+=1;return {routes:[validDriving]};},
  groundAccessGraph:()=>context.buildNavigationRoadGraph([west,east],"walking"),
  buildLocalRoadFallbackRoute:async(from,to,mode,limits)=>{consultedModes.push(mode);return search([west,east,bridge],mode,from,to,limits);},
});
for(const mode of ["walking","cycling"]){
  const route=await context.findModeRoadRoute(origin,destination,mode);
  assert.ok(route && route.localFallback);
}
assert.deepEqual(consultedModes,["walking","cycling"]);
assert.equal(remoteCalls,0,"walking and cycling never query the car-only router");
assert.ok(await context.findModeRoadRoute(origin,destination,"driving"));
assert.equal(remoteCalls,1);
const taxi=await context.fetchRoadConnector(origin,destination,"taxi");
assert.equal(taxi.mode,"taxi");
assert.equal(taxi.roadProfile,"driving");
assert.deepEqual(plain(taxi.geometry),plain(validDriving.geometry.coordinates.map(([lon,lat])=>({lat,lon}))));
context.buildLocalRoadFallbackRoute=async()=>null;
for(const mode of ["walking","cycling"]){
  const refused=await context.fetchRoadConnector(origin,destination,mode);
  assert.equal(refused.roadGeometryUnavailable,true);
  assert.deepEqual(plain(refused.geometry),[]);
}
assert.equal(remoteCalls,2,"missing walking or cycling roads do not fall back to driving");
context.fetchJson=async()=>({routes:[]});
context.groundConnectorCache.clear();
assert.equal((await context.fetchRoadConnector(origin,destination,"taxi")).roadGeometryUnavailable,true,"failed taxi routes have no straight fallback");
const refusedTransfer=await context.routeTransitTransfer(point(0,0.001),point(0.008,0.001));
assert.equal(refusedTransfer.roadGeometryUnavailable,true);
assert.equal((await context.routeTransitTransfer(point(0,0.001),point(0,0.001))).roadGeometryUnavailable,true,
  "distinct platforms do not become connected solely by coincident coordinates");

const startStop={id:"a",lat:0.001,lon:0},endStop={id:"b",lat:0.001,lon:0.008};
Object.assign(context,{
  transitPlanEndpointStop:(plan,direction)=>direction==="entry"?startStop:endStop,
  fetchStationConnector:async()=>({external:{mode:"walking",distance:20,duration:16}}),
  transitPathTransferSummary:()=>({duration:0}),
  transitPathSignature:()=>"",
});
const interchange={id:"unreachable",origin,destination,originStop:startStop,destinationStop:endStop,
  path:{stops:["a","b"],edges:[{kind:"transfer",to:"b",distance:880}]}};
await context.enrichPlanGroundConnectors(interchange,{stops:[startStop,endStop]});
assert.equal(interchange.groundAccessUnavailable,true);
assert.equal(interchange.path.edges[0].geometrySegments,undefined);
console.log("Road navigation passed: real bridge detours, disconnected banks and grades, mode permissions, bounded endpoint snaps, no reverse driving, no cross-mode or straight-line fallback, and unreachable transfer rejection.");

const tripPoints = [point(0,0.001), point(0.008,0.001)];
assert.equal(context.groundRoadQueryRegions(tripPoints).boxes.length,1,"both sides of the candidate corridor use one bbox");
assert.equal(context.groundRoadQueryRegions([point(0,0),point(2,0)]).boxes.length,2,"long-distance feeder clusters are separate bounded areas");
let downloads=0;
const payloadWays=[west,east,bridge].map((item)=>({...item,type:"way"}));
context.fetchJson=async (url, timeout, {signal})=>{
  assert.ok(url.startsWith("https://roads.example?data="));
  const query = new URL(url).searchParams.get("data");
  assert.equal(query,'[out:json][timeout:19][maxsize:67108864];way["highway"]["area"!="yes"]('
    +context.groundRoadQueryRegions(tripPoints).boxes[0]+')->.roads;.roads out body geom;node(w.roads)["highway"="traffic_signals"];out skel;.roads out count;',
    "the actual URL contains valid Overpass statements with no dangling characters after the count");
  assert.equal(timeout,24000);
  assert.equal(signal.aborted,false);
  downloads+=1;
  return {elements:[...payloadWays,{type:"count",tags:{ways:"3"}}]};
};
const batch=context.createGroundRoutingSession(tripPoints);
const reads=Array.from({length:18},(_,index)=>context.fetchRoadConnector(endpoint(0,0.001+index*0.00002),destination,
  index%2===0?"walking":"cycling",{},batch));
const confirmed=await Promise.all(reads);
assert.equal(downloads,1,"eighteen candidates and two modes share a single road read");
assert.ok(confirmed.every((route)=>route.geometry.some((vertex)=>vertex.lon===0.004&&vertex.lat===0.006)));
await context.fetchRoadConnector(origin,destination,"walking",{},context.createGroundRoutingSession(tripPoints));
assert.equal(downloads,1,"the same corridor reuses a verified recent snapshot");
context.groundRoadSnapshots.clear();
context.fetchJson=async()=>{downloads+=1;throw Error("unavailable");};
const failed=context.createGroundRoutingSession(tripPoints);
const results=await Promise.all(Array.from({length:18},(_,index)=>context.fetchRoadConnector(
  endpoint(0,0.001+index*0.00002),destination,"walking",{},failed)));
assert.ok(results.every((route)=>route.roadGeometryUnavailable&&route.geometry.length===0));
assert.equal(downloads,2,"a failed corridor is not read again for each candidate");
assert.equal(failed.incomplete,true,"upstream failure is distinct from confirmed disconnection");

let tileDownloads=0;
context.fetchHuayuLiveBasemapTile=async(tile,signal)=>{
  assert.equal(tile.z,14);
  assert.equal(signal.aborted,false);
  tileDownloads++;
  // The last tile is the only one with a bridge. The first two contain separate banks.
  const index=tileDownloads===context.groundConnectorBasemapTiles(origin,destination).length ? 2 : (tileDownloads-1)%2;
  return {payload:{osm3s:{timestamp_osm_base:"2026-12-16T13:52:51Z"},elements:[payloadWays[index]]}};
};
const alternate=context.createGroundRoutingSession(tripPoints);
const recovered=await Promise.all(["walking","cycling"].map(mode=>context.fetchRoadConnector(origin,destination,mode,{},alternate)));
assert.ok(recovered.every(route=>route.geometry.some(vertex=>vertex.lon===0.004&&vertex.lat===0.006)),
  "an unavailable regional read can recover through actual intersecting basemap road tiles");
assert.equal(tileDownloads,context.groundConnectorBasemapTiles(origin,destination).length,"both modes reuse one basemap read per tile");
assert.equal(alternate.incomplete,false,"successful checked routes need no missing-road notice");
delete context.fetchHuayuLiveBasemapTile;

const fullBox="0,-0.02,0.06,0.02";
const parts=plain(context.splitGroundRoadRegion(fullBox));
assert.equal(parts.length,2);
const observed=[];
const retrySignal=AbortSignal.timeout(600);
const enqueue=context.groundRoadRequestQueue(retrySignal);
context.fetchJson=async(url,timeout)=>{
  const q=new URL(url).searchParams.get("data");
  const used=([fullBox,...parts]).find((box)=>q.includes("("+box+")"));
  observed.push(used);
  if(used===fullBox) throw Object.assign(Error("slow"),{name:"TimeoutError"});
  assert.ok(timeout>=20000,"smaller boxes still receive a useful network window");
  const ways=used===parts[0]?payloadWays.slice(0,1):payloadWays.slice(1);
  return {elements:[...ways,{type:"count",tags:{ways:String(ways.length)}}]};
};
const split=await context.loadGroundRoadSnapshot(fullBox,retrySignal,enqueue);
assert.deepEqual(observed,[fullBox,...parts],"one timed-out corridor is retried as two overlapping pieces");
assert.ok(split.complete);
assert.equal(split.ways.length,3);
assert.equal((await context.loadGroundRoadSnapshot(fullBox,retrySignal,enqueue)).ways.length,3);
assert.equal(observed.length,3,"the rebuilt complete region is reused");
context.groundRoadSnapshots.clear();

let releaseOther;
const otherRegionWait=new Promise((resolve)=>{releaseOther=resolve;});
let regionReads=0;
context.fetchJson=async(url)=>{
  regionReads++;
  if(new URL(url).searchParams.get("data").includes("1.98"))await otherRegionWait;
  return {elements:[...payloadWays,{type:"count",tags:{ways:"3"}}]};
};
const separated=context.createGroundRoutingSession([...tripPoints,point(2,0.001),point(2.008,0.001)]);
const slowOther=context.fetchRoadConnector(endpoint(2,0.001),endpoint(2.008,0.001),"walking",{},separated);
const nearby=await context.fetchRoadConnector(origin,destination,"walking",{},separated);
assert.ok(nearby.geometry.length>2,"a slow distant request cannot hold up a ready local corridor");
releaseOther();await slowOther;
assert.equal(regionReads,2);
context.groundRoadSnapshots.clear();

context.GROUND_ROAD_CHECK_MS=40;
context.fetchJson=(url, timeout, {signal})=>new Promise((resolve,reject)=>{
  const fallback=setTimeout(()=>reject(Error("fixture requires session cancellation")),500);
  signal.addEventListener("abort",()=>{clearTimeout(fallback);reject(signal.reason);},{once:true});
});
const start=performance.now();
const slow=context.createGroundRoutingSession(tripPoints);
assert.equal((await context.fetchRoadConnector(origin,destination,"walking",{},slow)).roadGeometryUnavailable,true);
assert.ok(performance.now()-start<400,"one overall deadline cancels a stalled shared read");
assert.equal(slow.incomplete,true);
const controller=new AbortController();
const cancelled=context.createGroundRoutingSession(tripPoints,controller.signal);
const pending=context.fetchRoadConnector(origin,destination,"walking",{},cancelled);
controller.abort();
await assert.rejects(pending,{name:"AbortError"});

context.GROUND_ROAD_CHECK_MS=500;
const cachedWays=[west,east,{...bridge,tags:{highway:"footway",bicycle:"no"}}];
context.huayuLiveBasemapSharedTileCache.set("15/0/0",{verifiedComplete:true,cachedAt:Date.now(),
  navigationRoadTags:new Map(cachedWays.map((way)=>[way.id,way.tags])),
  data:{features:cachedWays.map((way)=>({properties:{renderKind:"road",roadNodes:way.nodes,osmId:way.id},
    geometry:{type:"LineString",coordinates:way.geometry.map(({lon,lat})=>[lon,lat])}}))},
});
const offline=context.createGroundRoutingSession(tripPoints);
const localWalk=await context.fetchRoadConnector(origin,destination,"walking",{},offline);
assert.equal(localWalk.roadGeometryUnavailable,undefined,"an already downloaded basemap tile supplies original road topology");
assert.ok(localWalk.geometry.some((vertex)=>vertex.lon===0.004&&vertex.lat===0.006));
assert.equal((await context.fetchRoadConnector(origin,destination,"cycling",{},offline)).roadGeometryUnavailable,true,
  "reused tile ways retain mode restrictions");

console.log("Ground-road performance passed: one read for 18 candidates, offline reuse of verified map roads, split retry, independent regions, bounded timeout, and cancellation.");

context.huayuLiveBasemapSharedTileCache.clear();
context.groundRoadSnapshots.clear();
context.GROUND_ROAD_CHECK_MS=1600;
const stalledController=new AbortController();
let wakeRegion, earlyTiles=0;
context.fetchJson=()=>new Promise(resolve=>{wakeRegion=resolve;});
context.fetchHuayuLiveBasemapTile=async()=> {
  earlyTiles++;
  return {payload:{osm3s:{timestamp_osm_base:new Date().toISOString()},elements:payloadWays}};
};
const stalled=context.createGroundRoutingSession(tripPoints,stalledController.signal);
const earlyRoute=await Promise.race([
  context.fetchRoadConnector(origin,destination,"walking",{},stalled),
  new Promise(resolve=>setTimeout(()=>resolve(null),1050)),
]);
assert.ok(earlyRoute?.geometry.some(vertex=>vertex.lon===0.004&&vertex.lat===0.006),
  "a slow regional read does not block the first usable tile");
assert.equal(earlyTiles,1,"do not wait for unrelated tiles after the route is known");
assert.equal(stalled.incomplete,false);
wakeRegion({elements:[{type:"count",tags:{ways:0}}]});
await new Promise(resolve=>setTimeout(resolve,0));
context.groundRoadSnapshots.clear();
const connectorSource={ways:[west,east]};
const roadSource={ways:[bridge],sourceTime:1};
const unified=context.mergeGroundRoadSources([connectorSource,roadSource]);
assert.ok(search(unified.ways,"walking"),"join paths across sources on exact original node numbers");
const moved={...bridge,geometry:[point(0.001,0.004),...bridge.geometry.slice(1)]};
assert.equal(search(context.mergeGroundRoadSources([connectorSource,{ways:[moved],sourceTime:2}]).ways,"walking"),null,
  "moved node coordinates cannot cause a jump");
const removed={complete:true,ways:[],sourceTime:2,bounds:{west:0.003,east:0.005,south:0.005,north:0.007}};
assert.equal(search(context.mergeGroundRoadSources([connectorSource,roadSource,removed]).ways,"walking"),null,
  "newer complete data removes a deleted bridge");
const blocked={ways:[{...bridge,tags:{highway:"footway",foot:"no"}}],sourceTime:3};
assert.equal(search(context.mergeGroundRoadSources([connectorSource,roadSource,blocked]).ways,"walking"),null,
  "a newer access ban replaces the old permissions");

let networkAttempts=0;
context.fetchJson=context.fetchHuayuLiveBasemapTile=async()=>{networkAttempts++;throw Error("offline");};
context.stationAccessData={paths:[west,east]};
context.huayuLiveBasemapSharedTileCache.set("13/0/0",{verifiedComplete:true,cachedAt:Date.now(),
  roadPacket:roadSource});
const joined=context.createGroundRoutingSession(tripPoints);
const viaTwoSources=await context.fetchRoadConnector(origin,destination,"walking",{},joined);
assert.ok(viaTwoSources.geometry.some(vertex=>vertex.lon===0.004&&vertex.lat===0.006));
assert.equal(networkAttempts,0);
context.stationAccessData=null;
context.huayuLiveBasemapSharedTileCache.clear();

const disk=new Map();
const diskCache={match:async key=>disk.get(key)?.clone(),put:async(key,response)=>disk.set(key,response),
  keys:async()=>[...disk.keys()],delete:async key=>disk.delete(key)};
Object.assign(context,{caches:{open:async()=>diskCache},Response,TextEncoder,groundTileWrites:Promise.resolve()});
const saved=context.groundConnectorBasemapTiles(origin,destination)[0];
const savedKey=[saved.z,saved.x,saved.y].join("/");
const savedPacket=context.groundRoadTilePacket(saved,{osm3s:{timestamp_osm_base:new Date().toISOString()},elements:payloadWays});
context.saveGroundRoadTile(savedKey,savedPacket);
await context.groundTileWrites;
assert.equal(disk.size,1);
const reloaded=context.createGroundRoutingSession(tripPoints);
assert.ok((await context.fetchRoadConnector(origin,destination,"walking",{},reloaded)).geometry.length>2);
assert.equal(networkAttempts,0,"reload recovers validated roads without the network");
context.saveGroundRoadTile(savedKey,{...savedPacket,ways:[],sourceTime:savedPacket.sourceTime-1000});
await context.groundTileWrites;
assert.equal((await context.readGroundRoadTile(saved)).ways.length,3,"do not regress source time");
disk.get("/navigation-cache/"+savedKey).headers.set("X-Source-Time",String(Date.now()-10800001));
assert.equal(await context.readGroundRoadTile(saved),null,"persisted packets cannot outlive their original source");
delete context.caches;
console.log("Road recovery passed: stalled region, incremental tile completion, mixed source connectivity, edit/deletion handling, offline reload and expiry.");

let resumed=0;
const points=[{lat:0,lng:0,label:"A"},{lat:0,lng:0.008,label:"B"}];
Object.assign(context,{routeSearchId:1,routePoints:{origin:points[0],destination:points[1]},
  elements:{routeOrigin:{value:"A"},routeDestination:{value:"B"}},
  runRouteSearch:(event,recovering)=>{assert.ok(recovering);resumed++;},
  pendingRoadRecovery:{id:1,previous:new Map([["14/1/1",10]]),points}});
const changed={ways:payloadWays,sourceTime:11,bounds:{west:-1,east:1,south:-1,north:1},complete:true};
const tile={key:"14/1/1"};
context.resumeGroundSearchOnTile(tile,{...changed,sourceTime:10});
context.resumeGroundSearchOnTile(tile,{...changed,bounds:{south:2,north:3,west:5,east:6}});
assert.ok(!context.pendingRoadRecovery.timer);
context.resumeGroundSearchOnTile(tile,changed);
context.routeSearchId++;
await new Promise(resolve=>setTimeout(resolve,350));
assert.equal(resumed,0,"an older request must never restart after its inputs change");
context.pendingRoadRecovery={id:2,previous:new Map(),points};
context.resumeGroundSearchOnTile(tile,changed);
context.resumeGroundSearchOnTile(tile,changed);
await new Promise(resolve=>setTimeout(resolve,350));
assert.equal(resumed,1,"fresh data coalesces into a single recovery attempt");
assert.equal(context.pendingRoadRecovery,null);

assert.match(app,/const ROAD_ENDPOINT_SNAP_METERS = Infinity;/);
for (const mode of ["walking","cycling","driving"]) {
  const graph=context.indexNavigationRoadGraph(context.buildNavigationRoadGraph([west,east],mode));
  for (const lon of [-0.00055,-0.035]) {
    const route=context.findNavigationRoadRoute(graph,endpoint(lon,0.001),endpoint(0,0.003),mode);
    assert.ok(route.endpointOffsets[0]>60);
    assert.ok(route.geometry.coordinates.every(([x])=>Math.abs(x)<1e-9));
    assert.equal(context.findNavigationRoadRoute(graph,endpoint(lon,0.001),endpoint(0,0.003),mode,{from:3}),null);
  }
}
assert.ok(context.verifiedDrivingRoadRoute(validDriving,origin,endpoint(0.01,0.001),{},[{}, {location:[0.008,0.001]}]));
for(const style of ["huayu-style","huayu-night-style"]){
  const {layers}=JSON.parse(await readFile(new URL("../site/"+style+".json",import.meta.url),"utf8"));
  const county=layers.find(l=>l.id==="huayu-place-city-admin-level-6");
  for(const id of ["place-town","place-village","huayu-place-suburb"]){
    const child=layers.find(l=>l.id===id);
    assert.ok(county.minzoom<child.minzoom && layers.indexOf(county)>layers.indexOf(child));
  }
}
