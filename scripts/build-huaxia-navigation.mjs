import fs from "node:fs/promises";
import {createReadStream} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {createInterface} from "node:readline";
import {spawn} from "node:child_process";
import {tmpdir} from "node:os";
import {buildNavigationPilot,makeNavigationPilotTransit,routingContext} from "./build-navigation-pilot.mjs";
import {parseOgfOpl,countedOgfPacket,backupTimestampFromFilename} from "./import-navigation-backup.mjs";
import {huaxiaBoundaryMembers,huaxiaBoundaryGeometry,prepareHuaxiaScope,HUAXIA_RELATION,NAVIGATION_AREAS} from "./lib/huaxia-boundary.mjs";

const ROAD_Z=14, TRANSIT_Z=10, CAT_Z=8, TRANSIT_PAD=0.064;
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
export function huaxiaTile(lat,lon,z) {
  const n=2**z, limit=value=>Math.max(0,Math.min(n-1,Math.floor(value*n)));
  const clamped=Math.max(-85.05112878,Math.min(85.05112878,lat));
  return [limit((lon+180)/360),limit((1-Math.asinh(Math.tan(clamped*Math.PI/180))/Math.PI)/2)];
}
function tileBounds(x,y,z,pad=0) {
  const n=2**z, lon=column=>column/n*360-180;
  const lat=row=>Math.atan(Math.sinh(Math.PI*(1-2*row/n)))*180/Math.PI;
  return [Math.max(-85.05112878,lat(y+1)-pad),Math.max(-180,lon(x)-pad),
    Math.min(85.05112878,lat(y)+pad),Math.min(180,lon(x+1)+pad)];
}
const pairKey=(x,y)=>x+"/"+y;
const transitRoute=e=>e?.type==="relation"&&e.tags?.type==="route"&&["bus","ferry"].includes(e.tags?.route);
const transitParent=e=>e?.type==="relation"&&["route_master","collection"].includes(e.tags?.type);

export async function buildHuaxiaNavigation({elements,geometry,sourceTime,output,
  areas=[{...NAVIGATION_AREAS[0],geometry}],dbPath=":memory:",supplements=[],admin=[],sourceDigest=""}) {
  if(!Number.isFinite(Date.parse(sourceTime)))throw Error("Official OGF backup source timestamp required");
  if(Date.parse(sourceTime)>Date.now()+300000)throw Error("OGF backup date is in the future");
  const source=new Date(sourceTime).toISOString(), scope=prepareHuaxiaScope(geometry);
  const regions=areas.map(({id,name,geometry},i)=>({
    id,name,mask:1<<i,scope:prepareHuaxiaScope(geometry),roads:new Set(),transit:new Set()
  }));
  const recordTile=(mask,kind,key)=>{
    for(const region of regions)if(region.mask & mask)region[kind].add(key);
  };
  const compiler=await fs.readFile(new URL("./build-navigation-pilot.mjs",import.meta.url));
  const application=await fs.readFile(new URL("../site/app.js",import.meta.url));
  const version=hash(JSON.stringify([geometry,areas.map(area=>area.id),sourceDigest,hash(compiler),hash(application),
    hash(await fs.readFile(new URL(import.meta.url)))]));
  const generation="hx-"+source.slice(0,19).replace(/\D/g,"")+"-"+version.slice(0,16);
  // Outputs stay outside the Pages program bundle. The current pointer is
  // written only after the full set of input objects and output hashes exist.
  await fs.mkdir(output,{recursive:true});
  const existing=await fs.readdir(output);
  if(existing.length)throw Error("Use an empty directory for a new Huaxia generation");
  const db=new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA temp_store=FILE;
    CREATE TABLE nodes(id INTEGER PRIMARY KEY, inside INTEGER, lat REAL, lon REAL, value TEXT);
    CREATE TABLE ways(id INTEGER PRIMARY KEY, value TEXT);
    CREATE TABLE relations(id INTEGER PRIMARY KEY, value TEXT);
    CREATE TABLE road_tiles(x INTEGER,y INTEGER,way INTEGER,PRIMARY KEY(x,y,way)) WITHOUT ROWID;
    CREATE TABLE transit_regions(x INTEGER,y INTEGER,route INTEGER,PRIMARY KEY(x,y,route)) WITHOUT ROWID;
    CREATE TABLE transit_parents(child INTEGER,parent INTEGER,PRIMARY KEY(child,parent)) WITHOUT ROWID;
  `);
  const addNode=db.prepare("INSERT INTO nodes VALUES (?,?,?,?,?)");
  const addWay=db.prepare("INSERT INTO ways VALUES (?,?)");
  const addRelation=db.prepare("INSERT INTO relations VALUES (?,?)");
  const addRoadTile=db.prepare("INSERT OR IGNORE INTO road_tiles VALUES (?,?,?)");
  const addTransitRegion=db.prepare("INSERT OR IGNORE INTO transit_regions VALUES (?,?,?)");
  const addParent=db.prepare("INSERT OR IGNORE INTO transit_parents VALUES (?,?)");
  const readNode=db.prepare("SELECT inside,lat,lon,value FROM nodes WHERE id=?");
  const readWay=db.prepare("SELECT value FROM ways WHERE id=?");
  const readRelation=db.prepare("SELECT value FROM relations WHERE id=?");
  const manifests=new Map(), ledger=[], omittedTransit=[];
  const createCatalogue=(x,y,z)=>{
    const key=pairKey(x >> (z-CAT_Z),y >> (z-CAT_Z));
    if(!manifests.has(key))manifests.set(key,{format:1,generation,sourceTime:source,roads:[],transit:[]});
    return manifests.get(key);
  };
  const save=async (name,value)=>{
    const data=JSON.stringify(value)+"\n";
    const bytes=Buffer.byteLength(data);
    if(bytes>16*1024*1024)throw Error("Navigation asset exceeds supported size "+name);
    const file=path.join(output,name);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,data,{flag:"wx"});
    ledger.push({name,bytes,sha256:hash(data)});
  };
  const nodeCache=new Map();
  const node=id=>{
    if(!nodeCache.has(id)){
      nodeCache.set(id,readNode.get(id)||null);
      if(nodeCache.size>16000)nodeCache.delete(nodeCache.keys().next().value);
    }
    return nodeCache.get(id);
  };
  const requestedRoads=tags=>tags?.highway && tags.area!=="yes";
  const geom=way=>way.nodes.map(id=>{
    const point=node(id);
    if(!point)throw Error("Incomplete way "+way.id+" missing node "+id);
    return {lat:point.lat,lon:point.lon};
  });
  const object=(type,id)=>{
    const row=type==="node"?node(id):type==="way"?readWay.get(id):readRelation.get(id);
    return row ? JSON.parse(row.value) : null;
  };
  try{
    let read=0,phase=0;
    const unmappedTransit=[], singleNodeRoads=[];
    db.exec("BEGIN");
    for await(const e of elements){
      const currentPhase={node:0,way:1,relation:2}[e.type];
      if(currentPhase===undefined||currentPhase<phase)throw Error("OGF extract is not ordered by object type");
      phase=currentPhase;
      if(e.type==="node"){
        let inside=0;
        for(const region of regions)if(region.scope.contains(e.lat,e.lon))inside|=region.mask;
        addNode.run(e.id,inside,e.lat,e.lon,JSON.stringify(e));
      }else if(e.type==="way"){
        addWay.run(e.id,JSON.stringify(e));
        if(requestedRoads(e.tags)){
          const points=e.nodes.map(id=>node(id));
          if(points.some(p=>p?.inside)){
            if(e.nodes.length===1){
              singleNodeRoads.push(e.id);
            }else{
              const missing=points.findIndex(point=>!point);
              if(missing!==-1)throw Error("Incomplete road "+e.id+" missing node "+e.nodes[missing]);
              for(const p of points)if(p.inside){
                const [x,y]=huaxiaTile(p.lat,p.lon,ROAD_Z);
                addRoadTile.run(x,y,e.id);
                recordTile(p.inside,"roads",pairKey(x,y));
              }
            }
          }
        }
      }else if(e.type==="relation"){
        addRelation.run(e.id,JSON.stringify(e));
        if(transitParent(e))for(const member of e.members)if(member.type==="relation")addParent.run(member.ref,e.id);
        if(transitRoute(e)){
          // Index all regions where an actual member touches the national extract.
          // A failed relation will be recorded for that region, never counted as empty.
          const keys=new Set();
          const addPoint=p=>{
            if(!p?.inside)return;
            const [left,top]=huaxiaTile(p.lat+TRANSIT_PAD,p.lon-TRANSIT_PAD,TRANSIT_Z);
            const [right,bottom]=huaxiaTile(p.lat-TRANSIT_PAD,p.lon+TRANSIT_PAD,TRANSIT_Z);
            for(let x=left;x<=right;x++)for(let y=top;y<=bottom;y++){
              const key=pairKey(x,y);
              keys.add(key);
              recordTile(p.inside,"transit",key);
            }
          };
          for(const m of e.members) {
            if(m.type==="node")addPoint(node(m.ref));
            if(m.type==="way")for(const id of object("way",m.ref)?.nodes||[])addPoint(node(id));
          }
          if(!keys.size&&e.members.some(m=>m.type!=="relation"&&!object(m.type,m.ref)))unmappedTransit.push(e.id);
          for(const key of keys)addTransitRegion.run(...key.split("/").map(Number),e.id);
        }
      }
      read++;
      if(read%100000===0){db.exec("COMMIT; BEGIN");}
    }
    db.exec("COMMIT");
    const roadTiles=db.prepare("SELECT DISTINCT x,y FROM road_tiles ORDER BY x,y");
    const roadWays=db.prepare("SELECT way FROM road_tiles WHERE x=? AND y=? ORDER BY way");
    const transitRegions=db.prepare("SELECT DISTINCT x,y FROM transit_regions ORDER BY x,y");
    const regionRoutes=db.prepare("SELECT route FROM transit_regions WHERE x=? AND y=? ORDER BY route");
    const parents=db.prepare("SELECT parent FROM transit_parents WHERE child=?");
    const core=await routingContext();
    let roads=0,transit=0,roadOccurrences=0;
    const nonRoutingTiles=[],boundaryLimitedTransit=[];
    for(const {x,y} of roadTiles.iterate()){
      const features=[],signals=new Map();
      for(const {way:id} of roadWays.iterate(x,y)){
        const way=object("way",id);
        features.push({...way,geometry:geom(way)});
        for(const n of way.nodes){const point=object("node",n);if(point?.tags?.highway==="traffic_signals")signals.set(n,point);}
      }
      const packet=countedOgfPacket([...features,...signals.values()],source);
      const data=await buildNavigationPilot([{x,y,payload:packet}],null,"华夏 14/"+x+"/"+y,core);
      if(!Object.keys(data.profiles).length){nonRoutingTiles.push(pairKey(x,y));continue;}
      await save(generation+"/road/"+x+"/"+y+".json",data);
      createCatalogue(x,y,ROAD_Z).roads.push(pairKey(x,y));
      roads++;
      roadOccurrences+=features.length;
    }
    if(!roads)throw Error("No routable roads in the national extract");
    for(const {x,y} of transitRegions.iterate()){
      try {
        const selected=new Map();
        function append(type,id){
          const key=type+":"+id;
          if(selected.has(key))return;
          const e=object(type,id);
          if(!e)throw Error("Missing "+key);
          selected.set(key,e.type==="way"?{...e,geometry:geom(e)}:e);
          if(e.type==="relation")for(const m of e.members)append(m.type,m.ref);
        }
        const routeIds=regionRoutes.all(x,y).map(r=>r.route);
        for(const id of routeIds)append("relation",id);
        for(const rule of supplements)if(selected.has("relation:"+rule.relationId))
          for(const id of rule.wayIds||[])append("way",id);
        const seenParents=new Set();
        for(const id of routeIds)for(const {parent} of parents.all(id)){
          if(seenParents.has(parent))continue;
          seenParents.add(parent);
          const info=object("relation",parent);
          if(info?.members.length&&info.members.every(m=>selected.has(m.type+":"+m.ref)))append("relation",parent);
        }
        const bounds=tileBounds(x,y,TRANSIT_Z,TRANSIT_PAD);
        const data=makeNavigationPilotTransit(countedOgfPacket([...selected.values()],source),bounds);
        const [s,w,n,e]=bounds;
        if(!scope.coversBox([w,s,e,n])){
          data.batches[0].boundaryLimited=true;
          boundaryLimitedTransit.push(pairKey(x,y));
        }
        await save(generation+"/transit/"+x+"/"+y+".json",{format:1,id:pairKey(x,y),...data});
        createCatalogue(x,y,TRANSIT_Z).transit.push(pairKey(x,y));
        transit++;
      } catch(error){omittedTransit.push({id:pairKey(x,y),reason:error.message});}
    }
    for(const [key,value] of [...manifests].sort(([a],[b])=>a.localeCompare(b))){
      value.roads.sort();value.transit.sort();
      await save(generation+"/index/"+key+".json",value);
    }
    const provinceSamples=admin.filter(e=>String(e.tags?.admin_level)==="4"&&e.center).map(e=>{
      const [x,y]=huaxiaTile(e.center.lat,e.center.lon,ROAD_Z);
      const region=manifests.get(pairKey(x>>(ROAD_Z-CAT_Z),y>>(ROAD_Z-CAT_Z)));
      return {id:e.id,name:e.tags.name,pointInBoundary:scope.contains(e.center.lat,e.center.lon),
        roadDataAtCenter:Boolean(region?.roads.includes(pairKey(x,y)))};
    });
    const skippedRoads=new Set(nonRoutingTiles);
    const skippedTransit=new Set(omittedTransit.map(entry=>entry.id));
    const regionCoverage=regions.map(({id,name,scope,roads,transit})=>({
      id,name,bounds:scope.bounds,
      roadTiles:[...roads].filter(key=>!skippedRoads.has(key)).length,
      transitRegions:[...transit].filter(key=>!skippedTransit.has(key)).length,
      incompleteTransit:[...transit].filter(key=>skippedTransit.has(key)).length
    }));
    for(const region of regionCoverage){
      if(!region.roadTiles)throw Error("No routable roads for "+region.name+" "+region.id);
    }
    const current={format:1,countryRelation:HUAXIA_RELATION,generation,sourceTime:source,scopeBounds:scope.bounds,regionCoverage,
      sourceObjects:read,singleNodeRoadCount:singleNodeRoads.length,roadTiles:roads,roadOccurrences,roadTilesWithoutSupportedAccess:nonRoutingTiles.length,transitRegions:transit,transitUnlocatedIncomplete:unmappedTransit.length,
      transitRegionsIncomplete:omittedTransit.length,transitBoundaryLimited:boundaryLimitedTransit.length,indexRegions:manifests.size,roadZoom:ROAD_Z,transitZoom:TRANSIT_Z,indexZoom:CAT_Z};
    await fs.writeFile(path.join(output,"coverage.json"),JSON.stringify({...current,singleNodeRoads,provinceSamples,omittedTransit,nonRoutingTiles,unmappedTransit,boundaryLimitedTransit},null,2)+"\n");
    await fs.writeFile(path.join(output,"objects.json"),JSON.stringify(ledger,null,2)+"\n");
    await fs.writeFile(path.join(output,"current.json"),JSON.stringify(current)+"\n",{flag:"wx"});
    return current;
  }finally{db.close();}
}

const runOsmium=(args,{capture=false}={})=>new Promise((resolve,reject)=>{
  const child=spawn("osmium",args,{windowsHide:true,shell:false,stdio:["ignore",capture?"pipe":"ignore","inherit"]});
  const chunks=[];
  if(capture)child.stdout.on("data",chunk=>chunks.push(chunk));
  child.once("error",reject);
  child.once("close",code=>code===0?resolve(capture?Buffer.concat(chunks).toString("utf8"):undefined)
    :reject(Error("Osmium "+args[0]+" exited "+code)));
});
async function readBoundary(input,temp){
  const list=path.join(temp,"boundary-members.txt"),target=path.join(temp,"boundary-piece.osm.pbf");
  let more=NAVIGATION_AREAS.map(area=>area.id);
  const objects=new Map();
  const inspected=new Set();
  while(more.length){
    await fs.writeFile(list,more.map(id=>"r"+id).join("\n")+"\n");
    await runOsmium(["getid","--id-file",list,"-O","-o",target,input]);
    for(const [key,value] of parseOgfOpl(await runOsmium(["cat",target,"-f","opl"],{capture:true})))objects.set(key,value);
    const pending=[];
    for(const id of more){
      const relation=objects.get("relation:"+id);
      if(!relation)throw Error("Country boundary relation not found "+id);
      inspected.add(id);
      for(const member of relation.members)
        if(member.type==="relation"&&["outer","inner",""].includes(member.role||"")&&!inspected.has(member.ref))pending.push(member.ref);
    }
    more=[...new Set(pending)].filter(id=>!inspected.has(id));
  }
  const groups=NAVIGATION_AREAS.map(({id,name})=>{
    const relation=objects.get("relation:"+id);
    console.log("Navigation boundary",id,relation.tags.name,relation.tags.admin_level);
    const members=huaxiaBoundaryMembers(relation,(type,ref)=>objects.get(type+":"+ref),id);
    return {id,name,members};
  });
  await fs.writeFile(list,[...new Set(groups.flatMap(({members})=>[...members.outer,...members.inner]))].map(id=>"w"+id).join("\n")+"\n");
  await runOsmium(["getid","-r","--id-file",list,"-O","-o",target,input]);
  for(const [key,value] of parseOgfOpl(await runOsmium(["cat",target,"-f","opl"],{capture:true})))objects.set(key,value);
  return groups.map(({id,name,members})=>({id,name,geometry:huaxiaBoundaryGeometry(members,objects)}));
}

async function* oplObjects(input){
  const child=spawn("osmium",["cat",input,"-f","opl"],{windowsHide:true,shell:false,stdio:["ignore","pipe","inherit"]});
  const exited=new Promise(resolve=>{
    child.once("error",error=>resolve({error}));
    child.once("close",code=>resolve({code}));
  });
  try {
    for await(const line of createInterface({input:child.stdout,crlfDelay:Infinity}))
      for(const e of parseOgfOpl(line).values())yield e;
    const status=await exited;
    if(status.error||status.code!==0)throw status.error||Error("Incomplete OGF extract read");
  } finally {
    if(child.exitCode===null)child.kill();
  }
}

if(typeof process!=="undefined"&&process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [, , planet, output]=process.argv;
  if(!planet||!output)throw Error("Usage: node scripts/build-huaxia-navigation.mjs <official OGF .osm.pbf> <empty data output directory>");
  const input=path.resolve(planet);
  const sourceTimes=[backupTimestampFromFilename(input), (await runOsmium(["fileinfo","-g","header.option.osmosis_replication_timestamp",input],{capture:true})).trim()]
    .map(value=>Date.parse(value)).filter(Number.isFinite);
  if(!sourceTimes.length)throw Error("Could not verify OGF source timestamp");
  const sourceTime=new Date(Math.min(...sourceTimes)).toISOString();
  const temp=await fs.mkdtemp(path.join(tmpdir(),"huaxia-nav-"));
  try {
    const areas=await readBoundary(input,temp);
    const geometry={type:"MultiPolygon",coordinates:areas.flatMap(area=>area.geometry.coordinates)};
    const polygon=path.join(temp,"huaxia.geojson");
    const country=path.join(temp,"huaxia.osm.pbf"),dbPath=path.join(temp,"navigation.sqlite");
    await fs.writeFile(polygon,JSON.stringify({type:"Feature",properties:{},geometry}));
    await runOsmium(["extract","-s","smart","-S","types=route,route_master",
      "-S","tags=route=bus,route=ferry,route_master=bus,route_master=ferry","-p",polygon,"-o",country,input]);
    const services=JSON.parse(await fs.readFile(new URL("../site/transit-services.json",import.meta.url),"utf8"));
    const admin=JSON.parse(await fs.readFile(new URL("../site/huaxia-admin-catalog.json",import.meta.url),"utf8"));
    const checksum=createHash("sha256");
    for await(const chunk of createReadStream(input))checksum.update(chunk);
    const result=await buildHuaxiaNavigation({elements:oplObjects(country),geometry,areas,sourceTime,output:path.resolve(output),dbPath,sourceDigest:checksum.digest("hex"),
      supplements:services.busRouteWaySupplements||[],admin:admin.elements||[]});
    console.log(JSON.stringify(result,null,2));
  }finally{
    if(path.dirname(temp)===tmpdir()&&path.basename(temp).startsWith("huaxia-nav-"))
      await fs.rm(temp,{recursive:true,force:true});
  }
}
