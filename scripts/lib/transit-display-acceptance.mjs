import assert from "node:assert/strict";

// Historical source IDs select a test location; current names and complete
// current source groups decide its expected labels and memberships. Missing
// identities are left to the updater's independent official deletion proofs.
export function assertCurrentStationGroups(api,network,elements,groups,snapshotId,proof) {
  const before=JSON.stringify(network);
  const sourceId=stop=>String(stop.sourceId??stop.id);
  const display=api.getTransitDisplayNetwork(network);
  const directIds=new Set(elements.filter(e=>e.type==="relation"&&["route","route_master"].includes(e.tags?.type))
    .flatMap(e=>(e.members||[]).filter(m=>m.type==="node").map(m=>String(m.ref))));
  const result=[];
  for(const group of groups){
    const ids=new Set(group.sourceIds);
    const seeds=network.displayStops.filter(stop=>stop.displaySystem==="metro"&&ids.has(sourceId(stop)));
    if(!seeds.length){
      const key=id=>/^\d+$/u.test(id)?"node:"+id:id;
      const removals=new Map((proof?.removed||[]).map(item=>[item.type+":"+item.id,item]));
      const official=new Map((proof?.officialChecks||[]).map(item=>[item.type+":"+item.id,item]));
      assert.ok([...ids].every(id=>{
        const removed=removals.get(key(id)),check=official.get(key(id));
        return removed&&["deleted","no-longer-transit"].includes(removed.reason)
          &&check?.status===(removed.reason==="deleted"?410:200);
      }),`${snapshotId}/${group.name}: missing historical identities require official current-source evidence`);
      result.push({snapshotId,previousName:group.name,status:"officially-removed"});continue;
    }
    for(const name of new Set(seeds.map(stop=>stop.name))){
      const anchors=seeds.filter(stop=>stop.name===name);
      // Separate distant namesakes; never assume one station for an entire country.
      const sources=network.displayStops.filter(stop=>stop.displaySystem==="metro"&&!/^(way|relation):/.test(sourceId(stop))&&stop.name===name
        &&anchors.some(anchor=>api.distanceMeters({lat:stop.sourceLat??stop.lat,lon:stop.sourceLon??stop.lon},
          {lat:anchor.sourceLat??anchor.lat,lon:anchor.sourceLon??anchor.lon})<=350));
      const sourceIds=new Set(sources.map(sourceId));
      const stations=display.stops.filter(stop=>stop.name===name&&stop.displaySystem==="metro"
        &&stop.displaySourceIds.some(id=>sourceIds.has(String(id))));
      const label=`${snapshotId}/${name}`;
      assert.equal(stations.length,1,`${label}: one marker for the current source group`);
      const station=stations[0];
      assert.ok(sources.every(stop=>station.displaySourceIds.includes(sourceId(stop))),`${label}: preserve every current source ID`);
      const hasDirect=sources.some(stop=>directIds.has(sourceId(stop)));
      if(hasDirect)assert.ok(directIds.has(sourceId(station)),`${label}: a formal member anchors the marker`);
      const details=api.transitStationDetailRoutes(station),formal=sources.flatMap(stop=>stop.routes).filter(route=>!route.isFallback);
      assert.ok(formal.every(route=>details.some(detail=>detail.id===route.id||detail.routeMasterId===route.id||route.routeMasterId===detail.id)),
        `${label}: retain every current formal line and service`);
      const ownLines=display.lines.filter(line=>line.routes.some(route=>station.routes.some(own=>own.identity===route.identity)));
      assert.ok(api.nearestPointOnTransitLines(station,ownLines)?.distance<0.01,`${label}: marker remains on its own line`);
      result.push({snapshotId,previousName:group.name,name,sources:sources.length,status:"passed"});
    }
  }
  assert.equal(JSON.stringify(network),before,`${snapshotId}: current-data acceptance never mutates navigation or source data`);
  return result;
}
