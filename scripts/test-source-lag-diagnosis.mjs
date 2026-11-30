import assert from "node:assert/strict";
import {audit} from "./audit-basemap-freshness.mjs";
const count={type:"count",tags:{nodes:"0",ways:"0",relations:"0",total:"0"}};
const old=new Date(Date.now()-20*60000).toISOString();
let probes=0;
const payload={osm3s:{timestamp_osm_base:old},elements:[count]};
for(const [source,expected]of [[old,"upstream-replication-lag"],[new Date().toISOString(),"packet-behind-upstream"]]){
 const result=await audit({selected:[{name:"fixture-a",lat:14,lon:152},{name:"fixture-b",lat:15,lon:153}],zooms:[15],
 fetcher:async()=>Response.json(payload,{headers:{"X-OGF-Basemap-Fetched-At":new Date().toISOString()}}),
 sourceProbe:async()=>{probes++;return {osm3s:{timestamp_osm_base:source},elements:[count]};}});
 assert.equal(result.status,"attention-required");assert.equal(result.summary["source-lagging"],2);assert.ok(result.results.every(r=>r.diagnosis===expected));
}
assert.equal(probes,2,"one upstream diagnosis per audit, not per tile");
const failed=await audit({selected:[{name:"fixture",lat:14,lon:152}],zooms:[15],fetcher:async()=>Response.json(payload),sourceProbe:async()=>{throw Error("unavailable");}});
assert.equal(failed.results[0].diagnosis,"upstream-diagnosis-unavailable");assert.equal(failed.status,"attention-required");
console.log("Source lag diagnosis passed: unchanged freshness/count checks, one bounded official probe, upstream/packet separation and honest unavailable status.");

