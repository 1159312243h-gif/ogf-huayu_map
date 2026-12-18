export function navigationRoadBounds(x,y) {
  if (![x,y].every(value => Number.isSafeInteger(value) && value>=0 && value<16384)) throw Error("Invalid navigation tile");
  const lon = column => column/16384*360-180;
  const lat = row => Math.atan(Math.sinh(Math.PI*(1-2*row/16384)))*180/Math.PI;
  return [lat(y+1),lon(x),lat(y),lon(x+1)];
}

export function roadOnlyNavigationQuery(x,y) {
  const box = navigationRoadBounds(x,y).map(value=>value.toFixed(7)).join(",");
  return `[out:json][timeout:20][maxsize:67108864];way["highway"]["area"!="yes"](${box})->.roads;`
    + 'node(w.roads)["highway"="traffic_signals"]->.signals;(.roads;.signals;)->.data;.data out body geom;.data out count;';
}

export async function combineNavigationChildren(x,y,loadChild,validate) {
  const boxes=[[x*2,y*2],[x*2+1,y*2],[x*2,y*2+1],[x*2+1,y*2+1]];
  navigationRoadBounds(x,y);
  const elements=new Map();
  let sourceTime;
  function roadKey(item){
    if(item.type==="node")return JSON.stringify([item.lat,item.lon,item.tags?.highway]);
    return JSON.stringify([item.nodes,item.geometry?.map(p=>[p?.lat,p?.lon]),
      Object.entries(item.tags||{}).sort(([a],[b])=>a.localeCompare(b))]);
  }
  for(const [cx,cy] of boxes){
    const packet=await loadChild(cx,cy);
    validate(packet);
    const time=packet.osm3s.timestamp_osm_base;
    if(sourceTime&&Date.parse(time)!==Date.parse(sourceTime))throw Error("Child tiles are from different OGF generations");
    sourceTime=time;
    for(const item of packet.elements) {
      if(!(item.type==="way"&&item.tags?.highway&&item.tags.area!=="yes")
        &&!(item.type==="node"&&item.tags?.highway==="traffic_signals"))continue;
      const key=item.type+":"+item.id;
      const previous=elements.get(key);
      if(previous&&roadKey(previous)!==roadKey(item))throw Error("Child tiles disagree on road or node "+key);
      elements.set(key,item);
    }
  }
  const all=[...elements.values()];
  const tags={total:String(all.length),nodes:String(all.filter(e=>e.type==="node").length),
    ways:String(all.filter(e=>e.type==="way").length),relations:"0"};
  return {osm3s:{timestamp_osm_base:sourceTime},elements:[...all,{type:"count",id:0,tags}]};
}

export async function readNavigationRoadSource(x,y,{loadEdge,loadRoadOnly,validate,minimumSourceTime,loadBackup,loadChild,validatePacket=validate}) {
  const failures=[];
  const options=[["basemap",()=>loadEdge(x,y)],["overpass-roads",()=>loadRoadOnly(roadOnlyNavigationQuery(x,y))]];
  if(loadChild)options.push(["four-child-tiles",()=>combineNavigationChildren(x,y,loadChild,validatePacket)]);
  // A locally verified extract is independent of the live Overpass service.
  if(loadBackup)options.push(["backup",()=>loadBackup(x,y)]);
  for(const [source,read] of options) {
    try {
      const payload = await read();
      validate(payload);
      if (Date.parse(payload.osm3s.timestamp_osm_base) < Date.parse(minimumSourceTime)) throw Error("Source timestamp regressed");
      return {payload,source};
    } catch(error) {
      failures.push(source+": "+error.message);
    }
  }
  throw Error(failures.join(" | "));
}
