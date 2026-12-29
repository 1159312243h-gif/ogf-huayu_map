import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../site/app.js", import.meta.url), "utf8");
const html = await readFile(new URL("../site/index.html", import.meta.url), "utf8");
const context = vm.createContext({
  AbortController,
  WALKING_SPEED_KMH: 4.5,
  CYCLING_SPEED_KMH: 15,
  METRO_ROUTE_TYPES: new Set(["subway", "light_rail", "monorail"]),
  LOCAL_TRANSIT_ROUTE_TYPES: new Set(["subway", "light_rail", "monorail", "tram", "bus"]),
  TRANSIT_MAX_PATH_VARIANTS: 3,
  TRANSIT_MAX_DISPLAY_PLANS: 10,
  TRANSIT_MAX_CONNECTOR_PLANS: 18,
  TRANSIT_MAX_ROUTING_STATIONS: 24,
  TRANSIT_SORT_PROFILES: ["recommended", "fastest", "cheapest", "few-transfers", "less-walking"],
  routeConnectorMode: "auto",
  loadNavigationPilot: async () => null,
  routeMode: "transit",
  publicTransitGraphCache: new WeakMap(),
  transitPathResultCache: new WeakMap(),
  multimodalRelationsById: new Map(),
  isUrbanRailTransitRoute: (route) => route.type === "train" && Boolean(route.publicTransitRailSystem),
  transitThroughConnection: () => false,
  transitRoutingRouteLabel: (route) => route.identity,
  transitEdgeEstimatedFare: (edge, previous) =>
    edge.kind === "ride" && edge.route.identity !== previous?.identity ? edge.route.fare : 0,
  multimodalEstimatedFare: (plan) => plan.fare ?? null,
  distanceMeters: (a, b) => Math.hypot(a.lat - b.lat, (a.lon ?? a.lng) - (b.lon ?? b.lng)) * 111000,
  window: { requestAnimationFrame: (callback) => callback(), setTimeout, clearTimeout },
});
for (const name of [
  "isLocalTransitRoute", "transitRoutingRouteIdentity", "transitPublicRouteName", "transitPassengerRouteIdentity",
  "isTransitPassengerRouteChange", "findRoutingStations", "publicTransitRideAllowed", "publicTransitPlanMatches",
  "publicTransitRoutingGraph", "transitRoutingStateKey", "transitRouteChangeSeconds", "transitRouteChangeWalkingMeters",
  "transitPathTransferSummary", "isOfficialTransitRouteChange", "compareTransitMetrics", "transitPathSignature",
  "transitPathRouteIdentities", "transitPathPassengerRouteIdentities", "transitPathDisplayRoutes",
  "multimodalPlanItineraryFingerprint", "findTransitPathVariants", "transitRecommendationBurden",
  "findTransitPathWithRouteState", "reconstructTransitPath", "transitEdgeTravelSeconds", "isPublicTransitPlan",
  "transitPlanUsesTrainRide", "transitPlanUsesNonTrainRide", "multimodalWalkingDistance",
  "transitAutoTaxiFallbackTier", "rankPublicTransitPlans", "publicTransitRouteSequence", "classifyPublicTransitPlans",
  "transitAccessPolicy", "transitAccessFits", "filterReasonableTransitAccessPlans",
  "hasExcessiveTransitFeederDetour", "isAutoTaxiDominatedTransitPlan", "preferCompletePublicTransitPlans",
  "preferDestinationCompletingTransitPlans",
  "selectTransitConnectorCandidates", "cloneTransitPath", "transitPathCacheFor", "cachedTransitPaths",
  "cachedTransitPathVariants", "cachedTransitSearch", "buildMultimodalPlans", "completeTransitPlansTowardDestination",
  "buildMultimodalPlansResponsive", "yieldForNavigationPaint", "estimateGroundConnector", "isTransitRoutingFallback",
  "hasTransitRideGeometry", "transitBusCorridorPoints", "transitConnectorVariantAvailable", "transitConnectorModeVariant",
]) {
  const match = source.match(new RegExp("  (?:async )?function " + name + "\\([^]*?\\n  \\}", "u"));
  assert.ok(match, name);
  vm.runInContext(match[0], context);
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const route = (identity, type, fare = 2, extra = {}) => ({ identity, type, fare, ...extra });
const bus = route("bus:direct", "bus");
const metro = ["red", "blue", "green"].map((name) => route("subway:" + name, "subway", 4));
const urban = route("train:urban", "train", 7, { publicTransitRailSystem: "regional", commuterRef: "HX:JR" });
const railway = route("train:national", "train");
const construction = route("bus:planned", "bus", 0, { nonOperationalFacility: true });
const points = { start: {lat:0, lon:0}, first: {lat:0.01, lon:0.015}, second: {lat:0.02, lon:0.025}, end: {lat:0.03, lon:0.03} };
const ride = (from, to, service, duration) => ({
  kind: "ride", to, route: service, duration, distance: 2100, geometrySegments: [[points[from], points[to]]],
});
const stops = new Map(Object.entries({
  start: [bus, metro[0], urban, railway, construction],
  first: [metro[0], metro[1]], second: [metro[1], metro[2]], end: [bus, metro[2], urban, railway, construction],
}).map(([id, routes]) => [id, { id, name: id, routes, ...points[id] }]));
const network = { stopsById: stops, adjacency: new Map([
  ["start", [ride("start", "end", bus, 1050), ride("start", "first", metro[0], 100),
    ride("start", "end", urban, 650), ride("start", "end", railway, 100), ride("start", "end", construction, 40)]],
  ["first", [ride("first", "second", metro[1], 100)]],
  ["second", [ride("second", "end", metro[2], 100)]],
]) };
const target = new Set(["end"]);
const pathTypes = (graph, profile) => plain(context.findTransitPathWithRouteState("start", target, graph, profile)
  .edges.map((edge) => edge.route.type));
const adjacent = new Map(stops);
adjacent.set("second",{...stops.get("second"),lat:0.015,lon:0.015});
const interchangeGraph=context.publicTransitRoutingGraph({...network,stopsById:adjacent},"mixed",false);
assert.ok(interchangeGraph.adjacency.get("first").some(e=>e.kind==="transfer" && e.to==="second" && e.distance>500));
assert.ok(!interchangeGraph.adjacency.get("first").some(e=>e.kind==="transfer" && e.to==="start"));
const mixed = context.publicTransitRoutingGraph(network, "mixed", false);
assert.strictEqual(context.publicTransitRoutingGraph(network, "mixed", false), mixed, "identical scope reuses its graph");
assert.deepEqual(pathTypes(mixed, "fastest"), ["subway", "subway", "subway"]);
assert.deepEqual(pathTypes(mixed, "recommended"), ["bus"], "two metro changes do not beat a slightly slower direct bus in recommended search");
assert.deepEqual(pathTypes(mixed, "few-transfers"), ["bus"]);
assert.deepEqual(pathTypes(mixed, "less-walking"), ["bus"]);
assert.deepEqual(pathTypes(context.publicTransitRoutingGraph(network, "mixed", true), "fastest"), ["train"], "only the recorded local train may participate");
assert.deepEqual(pathTypes(context.publicTransitRoutingGraph(network, "metro", true), "fastest"), ["subway", "subway", "subway"]);
assert.deepEqual(pathTypes(context.publicTransitRoutingGraph(network, "bus", true), "fastest"), ["bus"]);
assert.equal(context.publicTransitRideAllowed(railway, "mixed", true), false);
assert.equal(context.publicTransitRideAllowed({...urban, commuterRef:"HX:HR"}, "default", true), false);
assert.equal(context.publicTransitRideAllowed({...urban, commuterRef:"HX:JM"}, "default", true), true);
assert.equal(context.publicTransitRideAllowed(route("ferry:c1","ferry"), "default", false), true);
assert.equal(context.publicTransitRideAllowed(route("ferry:c1","ferry"), "mixed", false), false);
assert.equal(context.publicTransitRideAllowed(construction, "bus", false), false);
assert.equal(context.publicTransitPlanMatches({ path: { edges: [ride("start", "end", bus, 100), ride("start", "end", urban, 100)] } },
  (service) => context.publicTransitRideAllowed(service, "bus", false)), false, "all ride legs must match the mode");

const busGraph = context.publicTransitRoutingGraph(network, "bus", false);
const lineStops = [...stops.values()];
const startCandidates = context.findRoutingStations(lineStops, {lat:0, lng:0}, "transit", "origin", busGraph);
assert.deepEqual(plain(startCandidates.map(({stop}) => stop.id)), ["start"], "arrival-only and excluded mode stations cannot occupy a boarding slot");
const endCandidates = context.findRoutingStations(lineStops, {lat:0.03, lng:0.03}, "transit", "destination", busGraph);
assert.deepEqual(plain(endCandidates.map(({stop}) => stop.id)), ["end"]);
assert.equal(context.transitBusCorridorPoints({lat:0,lng:0}, {lat:0,lng:0.21}).length, 2);
assert.equal(context.transitBusCorridorPoints({lat:0,lng:0}, {lat:0,lng:0.02}).length, 0);

const buses = Array.from({length: 12}, (_, index) => route("bus:" + index, "bus", index === 4 ? 1 : 2));
const manyStops = new Map([
  ["start", {...stops.get("start"), routes: buses}],
  ["end", {...stops.get("end"), routes: buses}],
]);
const many = context.publicTransitRoutingGraph({stopsById: manyStops,
  adjacency: new Map([["start", buses.map((service, index) => ride("start", "end", service, 800 + index * 30))]])}, "bus", false);
const options = {connectorMode:"walking",busOnly:true,check:()=>{}};
const plans = await context.buildMultimodalPlansResponsive(
  points.start, points.end,
  [{stop: manyStops.get("start"), distance: 85}], [{stop: manyStops.get("end"), distance: 195}],
  many, options,
);
assert.ok(plans.length >= 10, "parallel bus lines survive preparation");
const limited = context.selectTransitConnectorCandidates(plans, "walking");
assert.ok(limited.length >= 10 && limited.length <= 18, "road refinement retains a bounded diverse candidate pool");
const visible = context.classifyPublicTransitPlans(limited, "recommended");
assert.equal(visible.length, 10);
assert.equal(new Set(visible.map(context.publicTransitRouteSequence)).size, 10, "prefer different bus lines over duplicates");
assert.equal(visible[0].path.edges[0].route.identity, "bus:0");
assert.ok(visible.every((plan) => [plan.accessConnector, plan.egressConnector].every((leg) => leg.mode === "walking")));
assert.equal(context.classifyPublicTransitPlans([visible[0]], "recommended").length, 1, "do not fill the list with invented routes");

function plan(service, duration, transfers, walking, fare) {
  const edge = ride("start", "end", service, duration);
  return {id: service.identity, path:{stops:["start","end"],edges:[edge]}, duration, transfers, fare,
    connectorPreference:"walking", accessConnector:{mode:"walking",distance:walking}, egressConnector:{mode:"walking",distance:0}};
}
const candidates = [
  plan(route("bus:time","bus"), 510, 2, 450, 8),
  plan(route("bus:fare","bus"), 740, 1, 100, 1),
  plan(route("bus:changes","bus"), 625, 0, 90, 3),
  plan(route("bus:walk","bus"), 600, 1, 70, null),
];
const expected = {
  recommended:["bus:changes","bus:walk","bus:fare","bus:time"],
  fastest:["bus:time","bus:walk","bus:changes","bus:fare"],
  cheapest:["bus:fare","bus:changes","bus:time","bus:walk"],
  "few-transfers":["bus:changes","bus:walk","bus:fare","bus:time"],
  "less-walking":["bus:walk","bus:changes","bus:fare","bus:time"],
};
for (const [preference, ids] of Object.entries(expected)) {
  assert.deepEqual(plain(context.classifyPublicTransitPlans(candidates, preference).map((item) => item.id)), ids, preference);
}
assert.match(html, /id="urban-rail-toggle"[^>]+type="checkbox"/);
for (const service of ["mixed", "metro", "bus"]) assert.ok(html.includes('data-public-transit-mode="' + service + '"'));
for (const profile of Object.keys(expected)) assert.ok(html.includes('data-route-preference="' + profile + '"'));
// Check the real acceptance stage before the workflow mocks below.
{
  const make = (service, first, last, mode="cycling", lat=0) => ({
    ...plan(service,900,0,0,2), connectorPreference:"auto",groundConnectorsReady:true,
    origin:{lat,lng:120},destination:{lat,lng:120.07},ride:6300,access:first,egress:last,
    accessConnector:{distance:first,mode},egressConnector:{distance:last,mode},
  });
  const retain = list => context.filterReasonableTransitAccessPlans(list,"auto");
  for(const latitude of [-32,0,24,53]){
    const short = make(buses[0],280,260,"walking",latitude);
    const over = make(buses[1],7000,4000,"cycling",latitude);
    assert.equal(retain([over]).length,0,"never restore a long feeder when all near options fail");
    assert.equal(retain([make(buses[1],2050,1500,"ebike",latitude)]).length,0);
    assert.equal(retain([make(buses[1],2600,10,"taxi",latitude)]).length,0);
    assert.equal(retain([make(buses[1],1501,10,"walking",latitude)]).length,0);
    assert.equal(retain([{...short,ride:800,accessConnector:{mode:"cycling",distance:1100}}]).length,0);
    const duplicate={...short,id:"different stop same service",connectorPreference:"cycling",
      accessConnector:{mode:"cycling",distance:430}};
    for(const profile of Object.keys(expected)){
      const shown = context.classifyPublicTransitPlans(retain([over,short,duplicate]),profile);
      assert.equal(shown.length,1);
      assert.equal(context.publicTransitRouteSequence(shown[0]),context.publicTransitRouteSequence(short));
    }
  }
  const near=make(buses[0],220,350,"walking"), far=make(buses[1],1400,150);
  far.duration=300;
  assert.equal(context.rankPublicTransitPlans([far,near],"recommended")[0],near);
  assert.equal(context.rankPublicTransitPlans([far,near],"fastest")[0],far);
  let comparisons=0;
  const routing={directCycle:()=>{comparisons++;return {distance:1900};}};
  const local={...make(buses[2],1000,950),destination:{lat:0,lng:120.014}};
  assert.equal(context.transitAccessFits(local,routing),false);
  assert.equal(context.transitAccessFits({...local},routing),false);
  assert.equal(comparisons,1,"one direct road comparison per vehicle, not per candidate");
  assert.equal(context.transitAccessFits({...local},{directCycle:()=>({distance:3800})}),true,
    "a river detour must be compared against riding the actual road");
  const count = context.classifyPublicTransitPlans(retain([near,far]),"recommended").length;
  assert.equal(count,2,"two useful itineraries stay two");
}
const networkForWorkflow = { ...network, stops: [...stops.values()] };
const workflowOrigin = {lat:0, lng:0};
const workflowDestination = {lat:0.03, lng:0.03};
let busReads = 0;
let supplementalRailReads = 0;
let displayed;
let cancelled = false;
let cancelDuringRefinement = false;
Object.assign(context, {
  transitNetworkData: networkForWorkflow,
  publicTransitMode: "metro",
  includeUrbanRail: true,
  elements: {routeStatus: {}},
  setStatus: () => {},
  prepareTransitRoutingContext: () => {},
  buildTransitRoutingGraph: () => network,
  loadTransitBusStopsForRouting: async () => { busReads += 1; return true; },
  publicTransitRailSupplementRelevant: () => true,
  ensureRailwayRoutingLoaded: async () => { supplementalRailReads += 1; return false; },
  filterReasonableTransitAccessPlans: (plans) => plans,
  preferVerifiedTransitRelations: (plans) => plans,
  verifyGroundConnectors: async (plans, network, origin, destination, check) => {
    cancelled ||= cancelDuringRefinement;
    check();
    return {incomplete: false};
  },
  enrichTimetablePlans: async (plans) => plans,
  showMultimodalPlans: (plans) => { displayed = plans; },
});
const runWorkflow = vm.runInContext(source.match(/  async function runPublicTransitRouteSearch\([^]*?\n  \}/u)[0]
  + "\nrunPublicTransitRouteSearch", context);
const guard = () => { if (cancelled) throw Error("superseded"); };
await runWorkflow(workflowOrigin, workflowDestination, guard);
assert.ok(displayed.length > 0 && displayed.every((item) => item.path.edges.every((edge) => edge.route.type === "subway")));
assert.equal(busReads, 0, "metro-only routing does not request bus coverage");
assert.equal(supplementalRailReads, 0, "the combined-mode checkbox does not leak into metro-only routing");
context.publicTransitMode = "mixed";
context.includeUrbanRail = false;
await runWorkflow(workflowOrigin, workflowDestination, guard);
assert.ok(displayed.some((item) => item.path.edges.every((edge) => edge.route.type === "bus")));
assert.ok(displayed.every((item) => item.path.edges.every((edge) => edge.route.type !== "train")));
assert.equal(busReads, 1);
{
  const close={id:"near",name:"near",lat:0,lon:0,routes:[bus]};
  const last={...close,id:"line-end",name:"line-end",lon:0.06};
  const dense=Array.from({length:48},(_,n)=>({...close,id:"dense"+n,lon:0.1+n*0.0001,routes:[buses[n%12]]}));
  const kept=context.findRoutingStations([...dense,last],{lat:0,lng:0.1},"transit","destination",null,[{stop:close,distance:140}]);
  assert.ok(kept.some(p=>p.stop.id===last.id));
  assert.equal(context.estimateGroundConnector(1200,"auto").mode,"cycling");
  assert.equal(context.estimateGroundConnector(1200,"walking").mode,"walking");
}
assert.equal(supplementalRailReads, 0);
context.includeUrbanRail = true;
await runWorkflow(workflowOrigin, workflowDestination, guard);
assert.ok(displayed.some((item) => item.path.edges.some((edge) => edge.route.type === "train")));
assert.equal(supplementalRailReads, 1);
displayed = null;
cancelDuringRefinement = true;
await assert.rejects(runWorkflow(workflowOrigin, workflowDestination, guard), /superseded/);
assert.equal(displayed, null, "an older search cannot publish after the travel mode changes");

let releaseSlowPlan;
const slowPlanGate=new Promise((resolve)=>{releaseSlowPlan=resolve;});
let notifyProvisional;
const provisional=new Promise((resolve)=>{notifyProvisional=resolve;});
let done=false;
const firstPlan={id:"known route"};
const nextPlan={id:"slow alternative"};
Object.assign(context,{
  groundPointsForPlans:()=>[],
  createGroundRoutingSession:()=>({signal:new AbortController().signal}),
  enrichPlanGroundConnectors:async (plan)=>{ if(plan===nextPlan)await slowPlanGate;plan.groundAccessUnavailable=false; },
});
const verify=vm.runInContext(source.match(/  async function verifyGroundConnectors\([^]*?\n  \}/u)[0]+"\nverifyGroundConnectors",context);
const pendingRefresh=verify([firstPlan,nextPlan],networkForWorkflow,workflowOrigin,workflowDestination,()=>{},undefined,notifyProvisional)
  .then(()=>{done=true;});
assert.equal(await provisional,firstPlan,"a valid route can be displayed while other candidates still wait");
assert.equal(done,false);
releaseSlowPlan();
await pendingRefresh;
assert.equal(done,true);
{
  const near=plan(route("bus:close","bus"),1050,1,150,2);
  const far=plan(route("bus:distant","bus"),750,0,1150,2);
  assert.equal(context.rankPublicTransitPlans([far,near],"recommended")[0].id,near.id);
  assert.equal(context.rankPublicTransitPlans([far,near],"fastest")[0].id,far.id);
  const trip=(access,egress,duration)=>({...near,duration,connectorPreference:"auto",
    accessConnector:{mode:access>900?"cycling":"walking",distance:access},
    egressConnector:{mode:"cycling",distance:egress}});
  const longBike=trip(7000,4000,2600),nearby=trip(280,1100,3200),distant=trip(2200,500,2800);
  assert.equal(context.rankPublicTransitPlans([longBike,distant,nearby],"recommended")[0],nearby);
  assert.equal(context.rankPublicTransitPlans([longBike,distant,nearby],"fastest")[0],longBike);
  assert.equal(context.rankPublicTransitPlans([longBike,nearby],"less-walking")[0],longBike);
  const before=context.filterReasonableTransitAccessPlans;
  const oldEnrich=context.enrichPlanGroundConnectors;
  const tested=new Set();
  context.filterReasonableTransitAccessPlans=list=>list.filter(p=>!p.groundAccessUnavailable);
  context.enrichPlanGroundConnectors=async p=>{
    assert.ok(!tested.has(p.id));
    tested.add(p.id);
    p.groundAccessUnavailable=tested.size<=4;
  };
  const pool=limited.slice(0,10);
  const first=pool.slice(0,6);
  await verify(first,networkForWorkflow,workflowOrigin,workflowDestination,()=>{},null,null,null,pool);
  const valid=context.filterReasonableTransitAccessPlans(first);
  assert.equal(new Set(valid.map(context.publicTransitRouteSequence)).size,6);
  assert.equal(context.classifyPublicTransitPlans(valid.slice(0,2),"recommended").length,2);
  context.enrichPlanGroundConnectors=oldEnrich;
  context.filterReasonableTransitAccessPlans=before;
}

console.log("Public transit routing passed: mode eligibility, route diversity, all five sort orders, progressive first result, and superseded-result protection.");

let notifyPreview;
const renderedPreview = new Promise(resolve => {notifyPreview=resolve;});
let resolveBusRead;
const busRead = new Promise(resolve => {resolveBusRead=resolve;});
const earlyPlan = {id:"verified metro"};
let previewInvocations = 0;
let snapshotChecks = 0;
Object.assign(context,{
  publicTransitMode:"mixed",includeUrbanRail:false,
  loadNavigationPilot:async () => ({stats:{ways:1}}),
  measurePilotStations:(pilot,endpoint,stations)=>stations,
  previewPilotMetro:async () => {previewInvocations++;return earlyPlan;},
  loadTransitBusStopsForRouting:()=>busRead,
  showMultimodalPlans:plans=>{displayed=plans;if(plans[0]===earlyPlan)notifyPreview();},
});
cancelled=false;
cancelDuringRefinement=false;
const pendingBus = runWorkflow(workflowOrigin,workflowDestination,guard);
await renderedPreview;
assert.equal(displayed[0],earlyPlan);
assert.equal(earlyPlan.busDataIncomplete,true);
resolveBusRead(true);
await pendingBus;
assert.ok(displayed.some(candidate => candidate.path.edges.every(edge => edge.route.type==="bus")));
Object.assign(context,{
  loadNavigationPilot:async()=>({transit:{}}),
  loadTransitBusStopsForRouting:()=>{throw Error("cached bus should bypass live reads");},
  applyNavigationPilotTransit:()=>{snapshotChecks++;return true;},
});
await runWorkflow(workflowOrigin,workflowDestination,guard);
assert.equal(snapshotChecks,1);
assert.equal(previewInvocations,1,"a complete snapshot bypasses the provisional metro-only result");
assert.ok(displayed.every(plan => !plan.busDataIncomplete));
