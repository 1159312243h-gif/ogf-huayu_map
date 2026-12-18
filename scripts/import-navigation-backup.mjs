import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {spawn} from "node:child_process";
import {tmpdir} from "node:os";
import {navigationRoadBounds} from "./navigation-refresh-sources.mjs";
import {navigationTransitBounds} from "./build-navigation-catalog.mjs";

const types={n:"node",w:"way",r:"relation"};
const extentIncludes = ([south,west,north,east],point) => point && point.lat>=south && point.lat<=north && point.lon>=west && point.lon<=east;
const decode = str => str.replace(/%([0-9a-f]{2,6})%/giu,(_,hex)=>String.fromCodePoint(parseInt(hex,16)));
const key = (type,id) => type+":"+id;
const objectId = s => {
  const id=Number(s);
  if(!/^[1-9]\d*$/u.test(s) || !Number.isSafeInteger(id))throw Error("Invalid OGF object ID");
  return id;
};

export function parseOgfOpl(text) {
  const elements=new Map();
  for(const line of text.split(/\r?\n/u)) {
    if(!line.trim())continue;
    const [identifier,...rest]=line.trim().split(/ +/u);
    const type=types[identifier[0]];
    if(!type)throw Error("Invalid OGF OPL object");
    const id=objectId(identifier.slice(1));
    const fields=new Map(rest.map(field=>[field[0],field.slice(1)]));
    if(fields.get("d")==="D")throw Error("Use a current OGF backup without history records");
    const tags=Object.fromEntries((fields.get("T")||"").split(",").filter(Boolean).map(entry=>{
      const split=entry.indexOf("=");
      if(split<1)throw Error("Invalid OGF tag");
      return [decode(entry.slice(0,split)),decode(entry.slice(split+1))];
    }));
    let element={type,id,tags};
    if(type==="node") {
      if(!fields.get("x") || !fields.get("y"))throw Error("Missing OGF node coordinate");
      const lon=Number(fields.get("x")),lat=Number(fields.get("y"));
      if(!Number.isFinite(lon)||!Number.isFinite(lat)||Math.abs(lat)>90||Math.abs(lon)>180)throw Error("Invalid OGF node coordinate");
      element={...element,lat,lon};
    } else if(type==="way"){
      const nodes=(fields.get("N")||"").split(",").filter(Boolean).map(node=>{
        const match=node.match(/^n([1-9]\d*)(?:x[\d.-]+y[\d.-]+)?$/u);
        if(!match)throw Error("Invalid OGF way node");
        return objectId(match[1]);
      });
      element={...element,nodes};
    } else {
      const members=(fields.get("M")||"").split(",").filter(Boolean).map(member=>{
        const ref=member.match(/^([nwr])([1-9]\d*)@(.*)$/u);
        if(!ref)throw Error("Invalid OGF relation member");
        return {type:types[ref[1]],ref:objectId(ref[2]),role:decode(ref[3])};
      });
      element={...element,members};
    }
    if(elements.has(key(type,id)))throw Error("Duplicate OGF object");
    elements.set(key(type,id),element);
  }
  return elements;
}

function hydratedWay(map,way) {
  if(way.nodes.length<2)throw Error("OGF road has too few nodes "+way.id);
  const geometry=way.nodes.map(id=>{
    const node=map.get(key("node",id));
    if(!node)throw Error("OGF way has a missing node "+way.id+"/"+id);
    return {lat:node.lat,lon:node.lon};
  });
  return {...way,geometry};
}

export function countedOgfPacket(elements, time) {
  if(!Number.isFinite(Date.parse(time)))throw Error("OGF backup source time required");
  const counts={total:String(elements.length)};
  for(const type of Object.values(types))counts[type+"s"]=String(elements.filter(element=>element.type===type).length);
  return {osm3s:{timestamp_osm_base:new Date(time).toISOString()},elements:[...elements,{type:"count",id:0,tags:counts}]};
}

export function roadPacketFromBackup(map,x,y,time) {
  const bounds=navigationRoadBounds(x,y);
  const ways=[...map.values()].filter(element=>element.type==="way" && element.tags.highway && element.tags.area!=="yes"
    && element.nodes.some(id=>extentIncludes(bounds,map.get(key("node",id)))));
  if(!ways.length)throw Error("No verified OGF roads in tile");
  const signals=new Map();
  for(const way of ways)for(const id of way.nodes){
    const node=map.get(key("node",id));
    if(node?.tags.highway==="traffic_signals")signals.set(id,node);
  }
  return countedOgfPacket([...ways.map(way=>hydratedWay(map,way)),...signals.values()],time);
}

export function transitPacketFromBackup(map,x,y,time,supplements=[]) {
  const bounds=navigationTransitBounds(x,y);
  const referencesBounds=member=>{
    const item=map.get(key(member.type,member.ref));
    return item?.type==="node" ? extentIncludes(bounds,item)
      : item?.type==="way" && item.nodes.some(id=>extentIncludes(bounds,map.get(key("node",id))));
  };
  const candidates=[...map.values()].filter(e=>e.type==="relation" && e.tags.type==="route" && ["bus","ferry"].includes(e.tags.route));
  const selected=candidates.filter(relation=>relation.members.some(referencesBounds)
    // A relation with a missing member and no known in-scope member is
    // ambiguous. Refuse the batch instead of treating it as excluded.
    || relation.members.some(member=>!map.has(key(member.type,member.ref))));
  if(!selected.some(route=>route.tags.route==="bus"))throw Error("No verified bus relation in region");
  const output=new Map();
  function append(element){
    const id=key(element.type,element.id);
    if(output.has(id))return;
    output.set(id,element.type==="way"?hydratedWay(map,element):element);
    if(element.type==="relation")for(const member of element.members){
      const item=map.get(key(member.type,member.ref));
      if(!item)throw Error("Missing bus relation member "+element.id+"/"+member.ref);
      append(item);
    }
  }
  for(const route of selected)append(route);
  for(const rule of supplements)for(const id of rule.wayIds||[])if(output.has(key("relation",rule.relationId))){
    const way=map.get(key("way",id));
    if(!way)throw Error("Missing verified bus way supplement "+id);
    append(way);
  }
  // Route masters are useful only when their full member list is available.
  for(const master of map.values()){
    if(master.type==="relation"&&master.tags.type==="route_master"&&master.members.length
      &&master.members.every(member=>output.has(key(member.type,member.ref))))append(master);
  }
  return countedOgfPacket([...output.values()],time);
}

function runOsmium(args) {
  return new Promise((resolve,reject)=>{
    const child=spawn("osmium",args,{shell:false,windowsHide:true,stdio:["ignore","pipe","inherit"]});
    let result="";
    child.stdout.setEncoding("utf8").on("data",chunk=>{result+=chunk;});
    child.once("error",reject);
    child.once("close",code=>code===0?resolve(result):reject(Error("osmium exited "+code)));
  });
}

export function backupTimestampFromFilename(name) {
  const match=path.basename(name).match(/^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})UTC_ogf-planet(?:-[a-z]+)?\.osm\.pbf$/u);
  if(!match)return null;
  const [,year,month,day,hour,minute,second]=match;
  const value=`${year}-${month}-${day}T${hour}:${minute}:${second}Z`;
  const parsed=Date.parse(value);
  return Number.isFinite(parsed)&&new Date(parsed).toISOString().replace(".000Z","Z")===value?value:null;
}

async function extractBackup(input, ids) {
  const filenameTime=backupTimestampFromFilename(input);
  const fileTime=(await runOsmium(["fileinfo","-g","header.option.osmosis_replication_timestamp",input])).trim();
  const timestamps=[fileTime,filenameTime].map(value=>Date.parse(value)).filter(Number.isFinite);
  const source=timestamps.length ? new Date(Math.min(...timestamps)).toISOString() : null;
  if(!Number.isFinite(Date.parse(source))||Date.parse(source)>Date.now()+300000)throw Error("Cannot confirm OGF backup timestamp");
  const windows=ids.map(([x,y])=>navigationTransitBounds(x,y));
  const common=[Math.min(...windows.map(a=>a[1])),Math.min(...windows.map(a=>a[0])),
    Math.max(...windows.map(a=>a[3])),Math.max(...windows.map(a=>a[2]))];
  // Split geographically distant regions into separate runs rather than
  // extracting a bounding rectangle that spans most of the planet.
  if(common[2]-common[0]>1||common[3]-common[1]>1)throw Error("Extract groups of nearby tiles separately");
  const temp=await fs.mkdtemp(path.join(tmpdir(),"huayu-ogf-"));
  try {
    const file=path.join(temp,"regional.osm.pbf");
    await runOsmium(["extract","-s","smart","-S","types=route,route_master","-b",common.join(","),
      "-o",file,input]);
    const text=await runOsmium(["cat",file,"-f","opl"]);
    return {map:parseOgfOpl(text),source};
  } finally {
    await fs.rm(path.join(temp,"regional.osm.pbf"),{force:true});
    await fs.rmdir(temp);
  }
}

if(typeof process!=="undefined"&&process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [input,output,...keys]=process.argv.slice(2);
  if(!input||!output||!keys.length)throw Error("Usage: node scripts/import-navigation-backup.mjs <OGF .osm.pbf> <output directory> x/y ...");
  const ids=keys.map(id=>{
    if(!/^\d+\/\d+$/u.test(id))throw Error("Invalid tile coordinate "+id);
    const values=id.split("/").map(Number);
    navigationRoadBounds(...values);
    return values;
  });
  const {map,source}=await extractBackup(path.resolve(input),ids);
  const serviceFile=new URL("../site/transit-services.json",import.meta.url);
  const rules=JSON.parse(await fs.readFile(serviceFile,"utf8")).busRouteWaySupplements||[];
  await fs.mkdir(output,{recursive:true});
  const outcomes=[];
  for(const [x,y] of ids)for(const [kind,suffix,build] of [
    ["road",".json",roadPacketFromBackup],
    ["transit","-transit.json",transitPacketFromBackup],
  ]){
    try {
      const packet=build(map,x,y,source,rules);
      const name=path.join(output,x+"-"+y+suffix);
      await fs.writeFile(name,JSON.stringify(packet)+"\n",{flag:"wx"});
      outcomes.push({id:x+"/"+y,kind,source,status:"complete",count:packet.elements.length-1});
    } catch(error){outcomes.push({id:x+"/"+y,kind,source,status:"unavailable",reason:error.message});}
  }
  console.log(JSON.stringify(outcomes,null,2));
  if(!outcomes.some(r=>r.status==="complete"))process.exitCode=1;
}
