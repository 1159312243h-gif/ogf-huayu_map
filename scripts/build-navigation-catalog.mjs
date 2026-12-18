import fs from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
import {fileURLToPath} from "node:url";
import {buildNavigationPilot,makeNavigationPilotTransit,navigationPilotTransitQuery,routingContext} from "./build-navigation-pilot.mjs";
import {navigationRoadBounds,readNavigationRoadSource} from "./navigation-refresh-sources.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const hash = data => createHash("sha256").update(data).digest("hex");
const header = payload => payload?.osm3s?.timestamp_osm_base;

export function navigationTransitBounds(x,y) {
  const lon = column => column / 16384 * 360 - 180;
  const lat = row => Math.atan(Math.sinh(Math.PI * (1-2*row/16384))) * 180 / Math.PI;
  const margin = 0.064;
  return [Math.max(-85,lat(y+1)-margin),Math.max(-180,lon(x)-margin),
    Math.min(85,lat(y)+margin),Math.min(180,lon(x+1)+margin)];
}

export async function publishedTransitPacket(site, entry) {
  if(!entry || !/^navigation\/roads-[a-z0-9-]+\.json$/u.test(entry.file)) return null;
  const bytes=await fs.readFile(path.join(site,entry.file)).catch(()=>null);
  return bytes && hash(bytes)===entry.sha256 ? JSON.parse(bytes.toString("utf8")).transit || null : null;
}

export async function publishNavigationCatalog(site, inputs) {
  const manifestPath = path.join(site,"navigation-index.json");
  const previous = await fs.readFile(manifestPath,"utf8").then(JSON.parse).catch(error => {
    if(error.code!=="ENOENT") throw error;
    return {format:1,tiles:{}};
  });
  if(previous.format!==1 || !previous.tiles) throw Error("Invalid navigation manifest");
  const entries = {...previous.tiles};
  const rejected = [];
  const verified = [];
  for(const {x,y,payload,transitPayload} of inputs) {
    const id = x+"/"+y;
    try {
      if(!Number.isInteger(x) || !Number.isInteger(y) || x<0 || y<0 || x>=16384 || y>=16384)
        throw Error("Invalid zoom 14 coordinates");
      if(entries[id] && Date.parse(header(payload)) < Date.parse(entries[id].sourceTime))
        throw Error("Older source time");

      let transit=await publishedTransitPacket(site,entries[id]);
      if (transitPayload) {
        try {
          const next=makeNavigationPilotTransit(transitPayload,navigationTransitBounds(x,y));
          if (!transit || Date.parse(next.sourceTime)>=Date.parse(transit.sourceTime)) transit=next;
          else rejected.push({id,mode:"transit",message:"Older transit source time"});
        } catch(error) { rejected.push({id,mode:"transit",message:error.message}); }
      }
      const pack = await buildNavigationPilot([{x,y,payload}],transit,"OGF 14/"+id);

      const bounds = pack.coverage[0];
      if (!Object.values(pack.nodes).some(([lat,lon])=>lat>=bounds[0] && lat<=bounds[2] && lon>=bounds[1] && lon<=bounds[3]))
        throw Error("No road nodes inside declared tile");
      const data = JSON.stringify(pack)+"\n";
      const checksum = hash(data);
      const file = "navigation/roads-"+x+"-"+y+"-"+checksum.slice(0,16)+".json";
      if (Buffer.byteLength(data)>16*1024*1024) throw Error("Road pack exceeds static size");
      verified.push({id,data,file,record:{file,sha256:checksum,sourceTime:pack.sourceTime,transitTime:transit?.sourceTime??null,bounds,ways:pack.stats.ways}});
    } catch(error){rejected.push({id,message:error.message});}
  }
  if(!verified.length) return {accepted:[],rejected,tiles:Object.keys(entries).length};
  await fs.mkdir(path.join(site,"navigation"),{recursive:true});
  for(const {id,data,file,record} of verified) {
    const output=path.join(site,file);
    try {await fs.writeFile(output,data,{flag:"wx"});}
    catch(error){
      if(error.code!=="EEXIST" || hash(await fs.readFile(output))!==record.sha256) throw error;
    }
    entries[id]=record;
  }
  const next = {...previous,tiles:Object.fromEntries(Object.entries(entries).sort(([a],[b])=>a.localeCompare(b)))};
  const temp = manifestPath+".tmp";
  await fs.writeFile(temp,JSON.stringify(next)+"\n");
  await fs.rename(temp,manifestPath);
  const retained = new Set([...Object.values(entries),...Object.values(previous.tiles)].map(entry=>entry.file));
  for(const name of await fs.readdir(path.join(site,"navigation"))) {
    if(/^roads-\d+-\d+-[a-f0-9]{16}\.json$/u.test(name) && !retained.has("navigation/"+name))
      await fs.unlink(path.join(site,"navigation",name));
  }
  return {accepted:verified.map(({id,record})=>({id,...record})),rejected,tiles:Object.keys(entries).length};
}

function tileKey(x,y) {
  navigationRoadBounds(x,y);
  return x+"/"+y;
}

export async function publishRegionalTransitCatalog(site, inputs, supplements = []) {
  const file=path.join(site,"navigation-index.json");
  const previous=await fs.readFile(file,"utf8").then(JSON.parse).catch(error=>{
    if(error.code!=="ENOENT")throw error;
    return {format:1,tiles:{}};
  });
  if(previous.format!==1 || !previous.tiles)throw Error("Invalid navigation manifest");
  const transit={...previous.transit};
  const accepted=[],rejected=[];
  await fs.mkdir(path.join(site,"navigation"),{recursive:true});
  for(const {x,y,payload} of inputs) {
    const id=tileKey(x,y);
    try {
      const packet=makeNavigationPilotTransit(payload,navigationTransitBounds(x,y));
      const batch=packet.batches[0];
      const last=transit[id];
      if(last && Date.parse(packet.sourceTime)<Date.parse(last.sourceTime)) throw Error("Transit source timestamp regressed");
      const routes=new Set(batch.elements.filter(item=>item.type==="relation").map(item=>item.id));
      const roads=new Set(batch.elements.filter(item=>item.type==="way" && item.geometry?.length>1
        && item.geometry.every(point=>Number.isFinite(point?.lat)&&Number.isFinite(point?.lon))).map(item=>item.id));
      if(supplements.some(rule=>routes.has(rule.relationId) && rule.wayIds.some(way=>!roads.has(way))))
        throw Error("Missing verified route way supplement");
      const data=JSON.stringify({format:1,id,...packet})+"\n";
      if(Buffer.byteLength(data)>16*1024*1024)throw Error("Transit data exceeds static asset size");
      const checksum=hash(data);
      const name="navigation/transit-"+x+"-"+y+"-"+checksum.slice(0,16)+".json";
      const destination=path.join(site,name);
      try {await fs.writeFile(destination,data,{flag:"wx"});}
      catch(error) {
        if(error.code!=="EEXIST" || hash(await fs.readFile(destination))!==checksum)throw error;
      }
      const keep={file:name,sha256:checksum,sourceTime:packet.sourceTime,bounds:batch.bounds};
      transit[id]=keep;
      accepted.push({id,...keep});
    }catch(error){rejected.push({id,mode:"transit",message:error.message});}
  }
  if(accepted.length){
    const tmp=file+".tmp";
    const next={...previous,transit:Object.fromEntries(Object.entries(transit).sort(([a],[b])=>a.localeCompare(b)))};
    await fs.writeFile(tmp,JSON.stringify(next)+"\n");
    await fs.rename(tmp,file);
    const retained=new Set([...Object.values(transit),...Object.values(previous.transit||{})].map(entry=>entry.file));
    for(const name of await fs.readdir(path.join(site,"navigation"))) {
      if(/^transit-\d+-\d+-[a-f0-9]{16}\.json$/u.test(name) && !retained.has("navigation/"+name))
        await fs.unlink(path.join(site,"navigation",name));
    }
  }
  return {accepted,rejected,tiles:Object.keys(transit).length};
}

export async function refreshPublishedNavigationPacks(site, loadPacket, loadTransit=null, options={}) {
  const index=await fs.readFile(path.join(site,"navigation-index.json"),"utf8").then(JSON.parse).catch(error=>{
    if(error.code!=="ENOENT")throw error;
    return {format:1,tiles:{}};
  });
  const ids=[...new Set([...Object.keys(index.tiles),...(options.seed||[])])];
  const busCoverage=[...new Set([...Object.keys(index.transit||{}),...(options.seed||[]),...ids])];
  const start=busCoverage.length ? Math.floor(Date.now()/(3*60*60*1000))%busCoverage.length : 0;
  const transitIds=loadTransit && busCoverage.length
    ? [...new Set([busCoverage[start],busCoverage[(start+1)%busCoverage.length]])]
    : [];
  const roads=[],transit=[],unavailable=[];
  const roadQueue=ids.map(id=>({id,kind:"road"}));
  const transitQueue=transitIds.map(id=>({id,kind:"transit"}));
  const read=async queue => {
    for(let task;(task=queue.shift());){
      const {id,kind}=task;
      const [x,y]=id.split("/").map(Number);
      try {
        tileKey(x,y);
        if(kind==="road"){
          const result=await loadPacket(x,y,index.tiles[id]?.sourceTime);
          roads.push({x,y,payload:result.payload||result,source:result.source});
        } else {
          transit.push({x,y,payload:await loadTransit(x,y,navigationTransitBounds(x,y))});
        }
      }catch(error){unavailable.push({id,mode:kind,message:error.message});}
    }
  };
  await Promise.all([read(roadQueue),read(transitQueue.length ? transitQueue : roadQueue)]);
  const roadResult=await publishNavigationCatalog(site,roads);
  const transitResult=await publishRegionalTransitCatalog(site,transit,options.supplements);
  return {...roadResult,transit:transitResult,unavailable};
}

if(typeof process!=="undefined" && process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [input,...extra] = process.argv.slice(2);
  const site = path.join(root,"site");
  const services=JSON.parse(await fs.readFile(path.join(site,"transit-services.json"),"utf8"));
  const supplements=(services.busRouteWaySupplements||[]).filter(rule=>Array.isArray(rule.wayIds));
  if (input==="--refresh") {
    const {readPublicResource,jsonBody}=await import("./lib/public-read.mjs");
    const {default:overpass}=await import("./data-update/builders/overpass-network.cjs");
    const wayIds=[...new Set(supplements.flatMap(rule=>rule.wayIds))].filter(Number.isSafeInteger);
    const readSource=async query => {
      const response=await overpass.fetchWithRetry("https://overpass.opengeofiction.net/api/interpreter",
        {method:"POST",body:new URLSearchParams({data:query}),signal:AbortSignal.timeout(45000)});
      if(!response.ok) throw Error("OGF HTTP "+response.status);
      return response.json();
    };
    const core=await routingContext();
    const loadTile=async (z,x,y) => {
      const response=await readPublicResource("https://ogf-atlas.pages.dev/api/live-basemap/"+z+"/"+x+"/"+y+".json",
        {timeoutMs:40000,maxBytes:16*1024*1024});
      if(response.status!==200) throw Error("Edge HTTP "+response.status);
      return jsonBody(response);
    };
    const result=await refreshPublishedNavigationPacks(site,(x,y,minimumSourceTime)=>readNavigationRoadSource(x,y,{
      loadEdge:(x,y)=>loadTile(14,x,y),loadChild:(x,y)=>loadTile(15,x,y),loadRoadOnly:readSource,minimumSourceTime,
      validatePacket:core.validateHuayuBasemapPayload,
      validate(payload){
        core.validateHuayuBasemapPayload(payload);
        const packet=core.groundRoadTilePacket({z:14,x,y},payload);
        const [s,w,n,e]=navigationRoadBounds(x,y);
        if(!packet.complete||!packet.ways.some(way=>way.geometry.some(p=>p.lat>=s&&p.lat<=n&&p.lon>=w&&p.lon<=e)))
          throw Error("Missing verified roads in requested bounds");
      },
      loadBackup:process.env.OGF_NAVIGATION_BACKUP_DIR
        ? (x,y)=>fs.readFile(path.join(process.env.OGF_NAVIGATION_BACKUP_DIR,x+"-"+y+".json"),"utf8").then(JSON.parse)
        : null,
    }),(_x,_y,bounds)=>readSource(navigationPilotTransitQuery(wayIds,bounds)),{seed:extra,supplements});
    console.log(JSON.stringify(result,null,2));
  } else {
    if(!input) throw Error("Usage: node scripts/build-navigation-catalog.mjs <OGF JSON folder> | --refresh [x/y...]");
    const files=(await fs.readdir(input)).sort();
    const packets=await Promise.all(files.filter(name=>/^\d+-\d+\.json$/u.test(name)).map(async name=>{
      const [x,y]=name.slice(0,-5).split("-").map(Number);
      return {x,y,payload:JSON.parse(await fs.readFile(path.join(input,name),"utf8"))};
    }));
    const transit=await Promise.all(files.filter(name=>/^\d+-\d+-transit\.json$/u.test(name)).map(async name=>{
      const [x,y]=name.split("-").map(Number);
      return {x,y,payload:JSON.parse(await fs.readFile(path.join(input,name),"utf8"))};
    }));
    const roads=await publishNavigationCatalog(site,packets);
    const transitResult=await publishRegionalTransitCatalog(site,transit,supplements);
    console.log(JSON.stringify({...roads,transit:transitResult},null,2));
    if(!roads.accepted.length&&!transitResult.accepted.length)process.exitCode=1;
  }
}
