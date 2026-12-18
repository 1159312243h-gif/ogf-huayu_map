import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const pilotTiles = [[14658,7062],[14660,7062],[14660,7061],[14659,7059],[14660,7059]];
const transitBounds = [24.065,142.05,24.160,142.166];

export async function routingContext() {
  const source = await fs.readFile(path.join(root,"site","app.js"),"utf8");
  const context = vm.createContext({WALKING_SPEED_KMH:4.5,CYCLING_SPEED_KMH:15,
    ROAD_ENDPOINT_SNAP_METERS:25, ROAD_CONNECTION_SNAP_METERS:3, queueMicrotask});
  for (const name of ["distanceMeters","clamp","validateHuayuBasemapPayload","navigationRoadWayComplete","huayuLiveBuildingTileBounds",
    "groundRoadTilePacket","mergeGroundRoadSources","roadFallbackWayAllowed","navigationRoadDirection","roadFallbackSpeedKmh",
    "buildNavigationRoadGraph","indexNavigationRoadGraph","navigationRoadComponents","navigationPilotContains","navigationPilotCovers",
    "findNavigationPilotRoute","getNavigationPilotGraph","navigationRoadSnaps","nearbyGroundAccessSegments","projectPointToTransitSegment",
    "pushRailQueue","popRailQueue","localRoadRouteSteps","findNavigationRoadRoute","findNavigationWalkingBatch","navigationWalkingBatch"]) {
    const match = source.match(new RegExp("  (?:async )?function "+name+"\\([^]*?\\n  \\}","u"));
    if (!match) throw Error("Missing navigation function "+name);
    vm.runInContext(match[0],context);
  }
  return context;
}

export async function buildNavigationPilot(inputs, transit, region = "初始导航试点", context = null) {
  const core = context || await routingContext();
  const packets = inputs.map(({x,y,payload}) => {
    if (![x,y].every(n=>Number.isInteger(n)&&n>=0&&n<16384)) throw Error("Invalid zoom 14 tile");
    core.validateHuayuBasemapPayload(payload);
    const signalIds = new Set(payload.elements.filter(e => e.type === "node" && e.tags?.highway === "traffic_signals").map(e => e.id));
    const source = core.groundRoadTilePacket({z:14,x,y},payload);
    if (!source.complete || !source.ways.length) throw Error("Incomplete navigation tile "+x+"/"+y);
    for (const way of source.ways) way.geometry.forEach((point,index) => {if (signalIds.has(way.nodes[index])) point.trafficSignal = true;});
    const {south,west,north,east} = source.bounds;
    return {...source,key:x+"/"+y,boundsArray:[south,west,north,east]};
  });
  if (!packets.length || new Set(packets.map(packet => packet.key)).size !== packets.length) throw Error("Empty or duplicate pilot coverage");
  const ways = core.mergeGroundRoadSources(packets).ways;
  const nodes = {};
  const profiles = {};
  const segments = [];
  const physicalIndices = new Map();
  for (const mode of ["walking","cycling","ebike"]) {
    const graph = core.indexNavigationRoadGraph(core.buildNavigationRoadGraph(ways,mode));
    if (!graph.consistentNodes) throw Error("Invalid graph for "+mode);
    if (!graph.segments.length) continue;
    for (const [id,{lat,lon,trafficSignal}] of graph.nodes)
      nodes[id] = [lat,lon,Boolean(trafficSignal || nodes[id]?.[2])];
    const indices = new Map(graph.segments.map((segment,index) => [segment,index]));
    const rows = graph.segments.map(edge => {
      const entry = [edge.from,edge.to,edge.wayId,edge.name,edge.distance,edge.shade];
      const key = JSON.stringify(entry);
      if (!physicalIndices.has(key)) {
        physicalIndices.set(key,segments.length);
        segments.push(entry);
      }
      return [physicalIndices.get(key),edge.duration,Number(edge.forward) | (Number(edge.reverse) << 1)];
    });
    const cells = [...graph.segmentCells].map(([key,segments]) => [key,segments.map(segment => indices.get(segment))]);
    profiles[mode] = {rows,cells,long:graph.longSegments.map(segment => indices.get(segment)),
      components:[...core.navigationRoadComponents(graph)],maxSpeed:graph.maxSpeed,longitudeScale:graph.longitudeScale};
  }
  return {format:1,source:"OpenGeofiction",region,
    sourceTime:new Date(Math.min(...packets.map(packet => packet.sourceTime))).toISOString(),
    tiles:packets.map(packet => ({id:packet.key,sourceTime:new Date(packet.sourceTime).toISOString()})),
    coverage:packets.map(packet => packet.boundsArray),stats:{ways:ways.length,nodes:Object.keys(nodes).length},
    nodes,segments,profiles,...(transit ? {transit} : {})};
}

export function navigationPilotTransitQuery(supplementIds = [], bounds = transitBounds) {
  const bbox = bounds.join(",");
  const supplements = supplementIds.length ? `way(id:${supplementIds.join(",")});` : "";
  return `[out:json][timeout:45][maxsize:134217728];(rel["type"="route"]["route"~"^(bus|ferry)$"](${bbox});`
    + `node["highway"="bus_stop"](${bbox});node["public_transport"]["bus"="yes"](${bbox});)->.local;`
    + `(.local;rel(bn.local)["type"="route"]["route"="bus"];)->.routes;`
    + `rel(br.routes)["type"="route_master"]->.masters;(.routes;.masters;)->.roots;`
    + `(.roots;.roots >>;${supplements})->.all;.all out body geom;.all out count;`;
}

export function makeNavigationPilotTransit(payload, bounds = transitBounds) {
  if (payload?.remark || !Array.isArray(payload?.elements) || !Number.isFinite(Date.parse(payload.osm3s?.timestamp_osm_base)))
    throw Error("Incomplete pilot transit source");
  const counts = payload.elements.at(-1);
  const elements = payload.elements.slice(0,-1);
  const kinds = ["node","way","relation"];
  const byId = new Map(elements.map(element => [element.type+":"+element.id,element]));
  if (counts?.type !== "count" || Number(counts.tags?.total) !== elements.length || byId.size !== elements.length
    || kinds.some(type => Number(counts.tags?.[type+"s"]) !== elements.filter(item => item.type === type).length))
    throw Error("Pilot transit count mismatch");
  const routes = elements.filter(e => e.type === "relation" && e.tags?.type === "route" && ["bus","ferry"].includes(e.tags.route));
  const completeRoute = route => {
    if (!Array.isArray(route.members)) return false;
    const stops=new Set();
    let paths=0;
    for (const member of route.members) {
      const element=byId.get(member.type+":"+member.ref);
      if(!element)return false;
      const role=String(member.role||"").toLowerCase();
      const tags=element.tags||{};
      if(member.type==="node"){
        if(!Number.isFinite(element.lat)||!Number.isFinite(element.lon))return false;
        if(/(?:stop|platform|station)/u.test(role)||!role&&(tags.highway==="bus_stop"||tags.amenity==="ferry_terminal"
          ||["stop_position","platform","station"].includes(tags.public_transport)))stops.add(member.ref);
      }
      if(member.type==="way"){
        if(!(element.geometry?.length>1&&element.geometry.every(point=>Number.isFinite(point?.lat)&&Number.isFinite(point?.lon))))return false;
        if(!/(?:stop|platform|station)/u.test(role)&&tags.area!=="yes"&&!tags.building
          &&!["platform","station","stop_position"].includes(tags.public_transport))paths++;
      }
    }
    return stops.size>=2&&paths>0;
  };
  if (!routes.some(route => route.tags.route === "bus") || !routes.every(completeRoute))
    throw Error("Pilot transit stops or route paths are incomplete");
  return {sourceTime:payload.osm3s.timestamp_osm_base,batches:[{bounds,sourceTime:payload.osm3s.timestamp_osm_base,elements}]};
}

export async function refreshNavigationPilot({output, readTile, readTransit, supplements = [], onTransitFailure = () => {}}) {
  const previous = await fs.readFile(output,"utf8").then(JSON.parse).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const inputs = [];
  for (const [x,y] of pilotTiles) inputs.push({x,y,payload:await readTile(x,y)});
  let transit = previous?.transit;
  try {
    const supplementIds = [...new Set(supplements.flatMap(rule => rule.wayIds || []))].filter(Number.isSafeInteger);
    const nextTransit = makeNavigationPilotTransit(await readTransit(navigationPilotTransitQuery(supplementIds)));
    if (Date.parse(nextTransit.sourceTime) < Date.parse(transit?.sourceTime)) throw Error("Pilot transit source is older");
    const elements = nextTransit.batches[0].elements;
    const ids = new Set(elements.filter(element => element.type === "way" && element.geometry?.length > 1).map(element => element.id));
    const relations = new Set(elements.filter(element => element.type === "relation").map(element => element.id));
    if (supplements.some(rule => relations.has(rule.relationId) && rule.wayIds.some(id => !ids.has(id)))) throw Error("Missing verified bus path supplement");
    transit = nextTransit;
  } catch (error) {
    onTransitFailure(error);
  }
  const candidate = await buildNavigationPilot(inputs,transit);
  if (previous && previous.tiles.some(tile => {
    const next = candidate.tiles.find(candidateTile => candidateTile.id === tile.id);
    return !next || Date.parse(next.sourceTime) < Date.parse(tile.sourceTime);
  })) throw Error("Pilot road coverage or source timestamp regressed");
  if (JSON.stringify(previous) === JSON.stringify(candidate)) return candidate;
  const temporary = output + ".tmp";
  await fs.writeFile(temporary,JSON.stringify(candidate)+"\n");
  await fs.rename(temporary,output);
  return candidate;
}

if (typeof process !== "undefined" && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const {readPublicResource,jsonBody} = await import("./lib/public-read.mjs");
  const readTile = async (x,y) => jsonBody(await readPublicResource(new URL(`https://ogf-atlas.pages.dev/api/live-basemap/14/${x}/${y}.json`),
    {timeoutMs:50000,maxBytes:16*1024*1024}));
  const {default: overpass} = await import("./data-update/builders/overpass-network.cjs");
  const readTransit = async query => {
    const response = await overpass.fetchWithRetry("https://overpass.opengeofiction.net/api/interpreter",{
      method:"POST",body:new URLSearchParams({data:query}),signal:AbortSignal.timeout(55000),
    },{label:"navigation-pilot"});
    if (!response.ok) throw Error("Pilot transit HTTP "+response.status);
    return response.json();
  };
  const {busRouteWaySupplements} = JSON.parse(await fs.readFile(path.join(root,"site","transit-services.json"),"utf8"));
  const pilot = await refreshNavigationPilot({output:path.join(root,"site","navigation-pilot.json"),readTile,readTransit,
    supplements:busRouteWaySupplements,onTransitFailure:error => console.warn("Pilot transit retained:",error.message)});
  console.log(JSON.stringify({region:pilot.region,sourceTime:pilot.sourceTime,transitTime:pilot.transit?.sourceTime??null,...pilot.stats}));
}
