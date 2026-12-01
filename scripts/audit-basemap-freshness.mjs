import {appendFile,readFile,writeFile,mkdir} from "node:fs/promises";
import {setTimeout as wait} from "node:timers/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import vm from "node:vm";
import {createHttp2PublicReader} from "./lib/http2-public-read.mjs";
import {readPublicResource,decodedBody,jsonBody} from "./lib/public-read.mjs";

const root=path.resolve(fileURLToPath(new URL("../",import.meta.url)));
// These are real mapped locality nodes/anchors, not administrative bbox centres.
export const samples=[
  {name:"津川",lat:14.63709,lon:152.93387,anchor:"existing map regression window"},
  {name:"上京都",node:126401531,lat:12.49166,lon:148.4176544,relation:28660},
  {name:"南滨市",node:183520901,lat:9.4800352,lon:153.4459619,relation:363176},
  {name:"高阳府",node:298541103,lat:9.4838375,lon:155.8363718,relation:347805},
  {name:"北沪市",node:437492137,lat:24.053362,lon:142.1205132,relation:309351},
  {name:"荣坳市（原西省）",node:408977963,lat:19.6093769,lon:142.3239004,relation:309347},
  {name:"Nyerqak（卡达赫）",node:399244466,lat:57.5144148,lon:148.2904371,relation:305055},
  {name:"Yaladaam（卡达赫）",node:399518301,lat:57.734014,lon:148.7846402,relation:305055},
  {name:"Othaki（Hespi-Szaja）",node:125634235,lat:51.4029847,lon:0.0799169,relation:43812},
  {name:"龙川市（AR925）",lat:-0.0120003,lon:141.869562,anchor:"existing ferry-stop regression window"},
];

const recheckDelays = [120000, 240000];
const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);
const transientErrors = new Set([
  "TimeoutError", "READ_CONNECT", "READ_IDLE", "READ_DEADLINE", "ECONNRESET", "ECONNREFUSED",
  "EPIPE", "ETIMEDOUT", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH",
  "ERR_HTTP2_STREAM_CANCEL", "ERR_HTTP2_STREAM_ERROR", "ERR_HTTP2_GOAWAY_SESSION",
]);

async function saveReport(output, report) {
  if (!output) return;
  const target = path.resolve(root, output);
  if (target === root || !target.startsWith(root + path.sep)) throw Error("Audit output must be inside this workspace");
  await mkdir(path.dirname(target), {recursive: true});
  await writeFile(target, JSON.stringify(report, null, 2) + "\n");
}

export function tileAt(sample,z){return {z,x:Math.floor((sample.lon+180)/360*2**z),
  y:Math.floor((1-Math.asinh(Math.tan(sample.lat*Math.PI/180))/Math.PI)/2*2**z)};}
export function inspectPacket(payload,response,now=Date.now()){
  if(!response.ok)throw Error(`HTTP ${response.status}: ${payload?.error || "source unavailable"}`);
  if(payload?.remark || !Array.isArray(payload?.elements))throw Error(payload?.remark || "incomplete source packet");
  const source=Date.parse(payload.osm3s?.timestamp_osm_base),fetched=Date.parse(response.headers.get("X-OGF-Basemap-Fetched-At") || "");
  if(!Number.isFinite(source))throw Error("source timestamp missing");
  const counts=payload.elements.filter(e=>e.type==="count"),elements=payload.elements.filter(e=>e.type!=="count");
  const validCounts=counts.length===1 && ["nodes","ways","relations","total"].every(key=>/^\d+$/u.test(String(counts[0].tags?.[key]??"")))
    && Number(counts[0].tags.total)===elements.length
    && ["node","way","relation"].every(type=>Number(counts[0].tags[type+"s"])===elements.filter(e=>e.type===type).length)
    && elements.every(e=>["node","way","relation"].includes(e.type)&&Number.isSafeInteger(e.id)&&e.id>0)
    && new Set(elements.map(e=>`${e.type}:${e.id}`)).size===elements.length;
  if(counts.length&&!validCounts)throw Error("source count/identity mismatch");
  return {sourceTime:new Date(source).toISOString(),fetchedAt:Number.isFinite(fetched)?new Date(fetched).toISOString():null,
    sourceAgeMinutes:Math.round(Math.max(0,now-source)/600)/100,
    fetchedAgeMinutes:Number.isFinite(fetched)?Math.round(Math.max(0,now-fetched)/600)/100:null,
    sourceComplete:validCounts,legacyUncounted:!counts.length,cache:response.headers.get("X-OGF-Basemap-Cache"),
    policy:response.headers.get("X-OGF-Basemap-Policy"),refreshAfter:response.headers.get("X-OGF-Basemap-Refresh-After"),
    objects:elements.length,roads:elements.filter(e=>e.tags?.highway).length,
    water:elements.filter(e=>e.tags?.waterway||e.tags?.natural==="water"||e.tags?.landuse==="reservoir").length,
    namedObjects:elements.filter(e=>e.tags?.name).length,
    contentHash:createHash("sha256").update(JSON.stringify(elements)).digest("hex"),
    examples:elements.filter(e=>e.tags?.name&&(e.tags.highway||e.tags.waterway||e.tags.natural==="water"))
      .slice(0,3).map(e=>({id:`${e.type}:${e.id}`,name:e.tags.name,kind:e.tags.highway||e.tags.waterway||"water"}))};
}

export async function audit({origin="https://ogf-atlas.pages.dev",zooms=[14,15],localWorker=false,output,selected=samples,fetcher=null,sourceProbe=null}={}){
  const client=!fetcher&&!localWorker?createHttp2PublicReader({origin}):null;
  fetcher ||= async (url,options)=>{const result=await readPublicResource(url,{timeoutMs:65000,signal:options.signal,http2Read:client?.read});const response=new Response(decodedBody(result.bytes),{status:result.status,headers:result.headers});response.readAttempts=result.attempts;return response;};
  let sourcePromise;
  async function upstream(){
    sourcePromise ||= (async()=>{try{
      const query="[out:json][timeout:5];node(126401531);out count;";
      const payload=sourceProbe?await sourceProbe():jsonBody(await readPublicResource("https://overpass.opengeofiction.net/api/interpreter?data="+encodeURIComponent(query),{timeoutMs:10000,maxBytes:64*1024}));
      const sourceTime=payload?.osm3s?.timestamp_osm_base;
      if(payload.remark||!Number.isFinite(Date.parse(sourceTime))||!Array.isArray(payload.elements)||payload.elements.length!==1||payload.elements[0].type!=="count"||!["nodes","ways","relations","total"].every(k=>/^\d+$/u.test(String(payload.elements[0].tags?.[k]??""))))throw Error("incomplete_source_probe");
      return {sourceTime,sourceAgeMinutes:Math.round(Math.max(0,Date.now()-Date.parse(sourceTime))/600)/100};
    }catch(error){return {error:error.code||error.message};}})();return sourcePromise;
  }
  const app=await readFile(path.join(root,"site/app.js"),"utf8"),runtime=vm.createContext({});
  vm.runInContext(app.match(/  function validateHuayuBasemapPayload\([^]*?\n  \}/u)[0],runtime);
  let worker,context;
  if(localWorker){const cache=new Map();globalThis.caches={default:{match:async req=>cache.get(req.url)?.clone(),put:async(req,res)=>{cache.set(req.url,res.clone());}}};
    worker=(await import("../site/_worker.js")).default;context={waitUntil(promise){promise.catch(()=>{});}};}
  const work=selected.flatMap(sample=>zooms.map(z=>({sample,tile:tileAt(sample,z)}))),results=[];
  async function run(){for(;;){const next=work.shift();if(!next)return;const {sample,tile}=next,started=Date.now();
    const tileKey=`${tile.z}/${tile.x}/${tile.y}`,url=`${origin}/api/live-basemap/${tileKey}.json`;
    let row={name:sample.name,anchorNode:sample.node||null,relation:sample.relation||null,location:[sample.lon,sample.lat],tile:tileKey};
    let responseStatus;
    try{const response=localWorker?await worker.fetch(new Request(url),{ASSETS:{fetch:async()=>new Response("missing",{status:404})}},context)
      :await fetcher(url,{cache:"no-cache",signal:AbortSignal.timeout(tile.z<=13?65000:40000)});
      responseStatus = response.status;
      const payload=await response.json();row={...row,...inspectPacket(payload,response),readAttempts:response.readAttempts};
      if(row.sourceComplete)runtime.validateHuayuBasemapPayload(payload);
      const sourceBudget=tile.z>=15?15:195;
      row.status=!row.sourceComplete?"unverified":row.sourceAgeMinutes>sourceBudget?"source-lagging":"passed";
      if(row.status==="source-lagging"){row.upstream=await upstream();row.diagnosis=row.upstream.error?"upstream-diagnosis-unavailable"
        :Date.parse(row.upstream.sourceTime)<=Date.parse(row.sourceTime)?"upstream-replication-lag":"packet-behind-upstream";}
    } catch (error) {
      row.status = "failed";
      row.error = error.message;
      row.phase = error.phase;
      row.readAttempts = error.attempts;
      row.httpStatus = responseStatus;
      row.code = error.code || error.name;
      row.transient = transientStatuses.has(responseStatus) || transientErrors.has(error.code) || transientErrors.has(error.name);
    }
    row.elapsedMs=Date.now()-started;results.push(row);console.log(JSON.stringify(row));
  }}
  try{await Promise.all([run(),run()]);}finally{client?.close();}
  results.sort((a,b)=>selected.findIndex(s=>s.name===a.name)-selected.findIndex(s=>s.name===b.name)||Number(a.tile.split("/")[0])-Number(b.tile.split("/")[0]));
  const report={checkedAt:new Date().toISOString(),mode:localWorker?"local-current-worker":"deployed-worker",origin,
    scope:"Ten locality windows in multiple countries; not every city and not an edit-to-render guarantee",
    status:results.every(row=>row.status==="passed")?"passed":"attention-required",results,
    summary:Object.fromEntries(["passed","unverified","source-lagging","failed"].map(status=>[status,results.filter(row=>row.status===status).length]))};
  await saveReport(output, report);
  return report;
}
// Preserve every round, and only confirm recovery from a complete new round.
export async function auditWithRecovery({output, sleep = wait, ...auditOptions} = {}) {
  const rounds = [];
  const latestByTile = new Map();
  for (const delay of [0, ...recheckDelays]) {
    if (delay) {
      console.log("Rechecking all sampled tiles in " + delay / 1000 + " seconds.");
      await sleep(delay);
    }
    const check = await audit(auditOptions);
    const regressions = [];
    for (const tile of check.results) {
      if (tile.status !== "passed" && tile.status !== "source-lagging") continue;
      const timestamp = Date.parse(tile.sourceTime);
      const previous = latestByTile.get(tile.tile);
      if (previous && timestamp < previous.timestamp) {
        regressions.push({tile: tile.tile, previousSourceTime: previous.sourceTime, sourceTime: tile.sourceTime});
      } else {
        latestByTile.set(tile.tile, {timestamp, sourceTime: tile.sourceTime});
      }
    }
    rounds.push({...check, regressions});
    const passed = check.status === "passed" && regressions.length === 0;
    const status = passed ? (rounds.length === 1 ? "passed" : "recovered") : "attention-required";
    const report = {...check, status, rounds};
    await saveReport(output, report);
    console.log(JSON.stringify({round: rounds.length, status, summary: check.summary, regressions}));
    const permanent = regressions.length > 0 || check.results.some(tile =>
      tile.status === "unverified" || (tile.status === "failed" && !tile.transient));
    if (passed || permanent || rounds.length === recheckDelays.length + 1) return report;
  }
}

function workflowSummary(report) {
  const rounds = report.rounds || [report];
  const rows = rounds.map((round, index) => {
    const lag = round.results.filter(tile => tile.status === "source-lagging");
    const upstream = lag.filter(tile => tile.diagnosis === "upstream-replication-lag").length;
    const behind = lag.filter(tile => tile.diagnosis === "packet-behind-upstream").length;
    return [index + 1, round.checkedAt, round.summary.passed, lag.length, upstream, behind,
      round.summary.unverified, round.summary.failed, round.regressions?.length || 0].join(" | ");
  });
  return [
    "### Live basemap freshness", "",
    "Result **" + report.status + "**", "",
    "Round | UTC | Passed | Late | Official source late | Tile behind official source | Unverified | Failed | Source regressions",
    "--- | --- | --- | --- | --- | --- | --- | --- | ---",
    ...rows, "",
  ].join("\n") + "\n";
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const value=(flag,fallback)=>{const i=process.argv.indexOf(flag);return i<0?fallback:process.argv[i+1];};
  const zooms=value("--zooms","14,15").split(",").map(Number);if(zooms.some(z=>![13,14,15].includes(z)))throw Error("Audit zooms must be 13,14,15");
  const options = {
    origin: value("--origin", "https://ogf-atlas.pages.dev"), zooms,
    localWorker: process.argv.includes("--local-worker"),
    output: value("--output", ".data-update/basemap-city-audit.json"),
  };
  const recover = process.argv.includes("--recover");
  if (recover && (options.origin !== "https://ogf-atlas.pages.dev" || options.localWorker || zooms.length !== 1 || zooms[0] !== 15)) {
    throw Error("Use --recover only for the fixed production zoom 15 audit");
  }
  const report = await (recover ? auditWithRecovery(options) : audit(options));
  console.log(JSON.stringify({status: report.status, checkedAt: report.checkedAt, summary: report.summary}));
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, workflowSummary(report));
  if (report.status === "attention-required") process.exitCode = 1;
}
