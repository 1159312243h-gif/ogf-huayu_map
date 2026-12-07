import assert from "node:assert/strict";

export function assertCurrentFreightStations(api,preload,services) {
  const before=JSON.stringify(preload),rows=preload.snapshots.flatMap(snapshot=>snapshot.network.stops);
  const proof=preload.currentSourceVerification;
  const removed=new Map((proof?.removed||[]).map(item=>[item.type+":"+item.id,item]));
  const official=new Map((proof?.officialChecks||[]).map(item=>[item.type+":"+item.id,item]));
  const ids=new Set((services.railOperatingRules||[]).flatMap(rule=>rule.nonPassengerStationIds||[]));
  const results=[];
  for(const id of ids){
    const row=rows.find(stop=>stop[0]===id),removal=removed.get("node:"+id);
    if(!row){
      assert.ok(removal&&["deleted","no-longer-transit"].includes(removal.reason)
        &&official.get("node:"+id)?.status===(removal.reason==="deleted"?410:200),
      `freight ${id}: missing current source needs official evidence`);
      results.push({id,status:"officially-removed"});continue;
    }
    assert.ok(!removal,`freight ${id}: deleted source reintroduced`);
    const item={type:"node",id,lat:row[3],lon:row[4],tags:{name:row[5],railway:"station",train:"yes"}};
    assert.equal(api.railStationIsPassengerEligible(item),false,`${id}: freight remains excluded from passenger routing`);
    assert.equal(api.transitAtlasMainlineStation(item),true,`${id}: atlas keeps existing freight stations`);
    results.push({id,name:row[5],status:"passed"});
  }
  assert.equal(JSON.stringify(preload),before,"freight acceptance must not rewrite current source data");
  return results;
}
