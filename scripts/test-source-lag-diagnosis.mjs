import assert from "node:assert/strict";
import {audit, auditWithRecovery, tileAt} from "./audit-basemap-freshness.mjs";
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

const current = new Date().toISOString();
const options = {
  selected: [{name: "first", lat: 14, lon: 152}, {name: "second", lat: 15, lon: 153}],
  zooms: [15],
  sourceProbe: async () => ({osm3s: {timestamp_osm_base: old}, elements: [count]}),
};
const tilePacket = timestamp => Response.json({osm3s: {timestamp_osm_base: timestamp}, elements: [count]});

let reads = 0;
const delays = [];
const healthy = await auditWithRecovery({
  ...options,
  sleep: async () => assert.fail("Healthy source must not schedule a recheck"),
  fetcher: async () => tilePacket(current),
});
assert.equal(healthy.status, "passed");
assert.equal(healthy.rounds[0].summary.passed, 2);
assert.equal(healthy.rounds.length, 1);

const recovered = await auditWithRecovery({
  ...options,
  sleep: async delay => { delays.push(delay); },
  fetcher: async () => {
    reads++;
    if (reads === 1) return tilePacket(old);
    if (reads === 2) throw new DOMException("Timed out", "TimeoutError");
    return tilePacket(current);
  },
});
assert.equal(recovered.status, "recovered");
assert.deepEqual(delays, [120000]);
assert.equal(reads, 4, "Recovery requires a complete new round");
assert.equal(recovered.rounds[0].summary["source-lagging"], 1);
assert.equal(recovered.rounds[0].summary.failed, 1);
assert.equal(recovered.rounds[1].summary.passed, 2);

delays.length = 0;
const persistent = await auditWithRecovery({
  ...options,
  sleep: async delay => { delays.push(delay); },
  fetcher: async () => tilePacket(old),
});
assert.equal(persistent.status, "attention-required");
assert.deepEqual(delays, [120000, 240000]);
assert.equal(persistent.rounds.length, 3);

for (const outage of [
  () => Response.json({error: "unavailable"}, {status: 503}),
  () => Response.json({error: "denied"}, {status: 403}),
  () => Response.json({osm3s: {timestamp_osm_base: current}, elements: []}),
  () => Response.json({osm3s: {timestamp_osm_base: current}, elements: [{type: "count", tags: {...count.tags, total: "1"}}]}),
]) {
  let requests = 0;
  const res = await auditWithRecovery({
    ...options,
    selected: options.selected.slice(0, 1),
    sleep: async () => {},
    fetcher: async () => ++requests === 1 ? outage() : tilePacket(current),
  });
  const temporary = res.rounds[0].results[0].httpStatus === 503;
  assert.equal(res.status, temporary ? "recovered" : "attention-required");
  assert.equal(requests, temporary ? 2 : 1);
}

const firstResponses = [tilePacket(current), tilePacket(old)];
const firstTile = tileAt(options.selected[0], 15);
const firstTilePath = "/" + firstTile.z + "/" + firstTile.x + "/" + firstTile.y + ".json";
const olderPassingTime = new Date(Date.parse(current) - 60_000).toISOString();
const rollback = await auditWithRecovery({
  ...options,
  sleep: async () => {},
  fetcher: async url => firstResponses.length ? firstResponses.shift()
    : tilePacket(url.endsWith(firstTilePath) ? olderPassingTime : current),
});
assert.equal(rollback.status, "attention-required");
assert.equal(rollback.rounds.length, 2);
assert.equal(rollback.rounds[1].regressions.length, 1);
console.log("Automatic freshness rechecks passed: full new rounds, retained incident history, strict time and count checks, bounded retry and no false recovery from rollback.");
