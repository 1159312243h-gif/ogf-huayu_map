import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readDatasetFile } from "./update-all-data.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const maximumAgeDays = Math.max(1, Number(process.env.DATA_MAX_AGE_DAYS || 14));
const maximumAgeHours = Number(process.env.DATA_MAX_AGE_HOURS || maximumAgeDays * 24);
assert.ok(Number.isFinite(maximumAgeHours) && maximumAgeHours > 0, "DATA_MAX_AGE_HOURS 无效");

export const freshnessDefinitions = [
  { file: "transit-preload.json", kind: "public-transit-overview" },
  { file: "transit-relations.json", kind: "public-transit-relations" },
  { file: "railway-routing.json", kind: "national-railway-routing" },
  { file: "railway-connections.json", kind: "national-railway-connections" },
  { file: "station-access.json", kind: "station-access" },
  { file: "airports.json", kind: "airports" },
  { file: "terrain-preload.json.gz", kind: "terrain-overview" },
  { file: "huaxia-admin-catalog.json", kind: "administrative-directory", timestampKey: "readAt", sourceKey: "sourceTime" },
  { file: "brand-catalog.json", kind: "brand-directory", sourceKey: "dbTimestamp" },
];

export async function checkFreshness({directory=path.join(root,"site"),maximumAgeHours:budget=maximumAgeHours,now=Date.now()}={}) {
assert.ok(Number.isFinite(budget)&&budget>0,"Invalid freshness budget");
const maximumAgeMs=budget*60*60*1000;
const results = [];
for (const definition of freshnessDefinitions) {
  const filePath = path.join(directory, definition.file);
  const payload = await readDatasetFile(filePath);
  const generatedAt = String(payload[definition.timestampKey || "generatedAt"] || "");
  const timestamp = Date.parse(generatedAt);
  assert.ok(Number.isFinite(timestamp), `${definition.file} 缺少有效 generatedAt`);
  assert.ok(timestamp<=now+60000,`${definition.file} generatedAt 在未来`);
  const ageMs = Math.max(0, now - timestamp);
  const sourceTime = definition.sourceKey ? payload[definition.sourceKey] : null;
  if(sourceTime!=null)assert.ok(Number.isFinite(Date.parse(sourceTime))&&Date.parse(sourceTime)<=now+60000,`${definition.file} 源时间无效或在未来`);
  const sourceAgeMs = Number.isFinite(Date.parse(sourceTime)) ? Math.max(0, now - Date.parse(sourceTime)) : ageMs;
  results.push({
    ...definition,
    generatedAt,
    sourceTime,
    sourceAgeHours: Number((sourceAgeMs / (60 * 60 * 1000)).toFixed(2)),
    ageDays: Number((ageMs / (24 * 60 * 60 * 1000)).toFixed(2)),
    status: Math.max(ageMs, sourceAgeMs) <= maximumAgeMs ? "fresh" : "stale",
  });
}

const report = {
  checkedAt: new Date(now).toISOString(),
  maximumAgeDays,
  maximumAgeHours:budget,
  directory:path.resolve(directory),
  status: results.every((item) => item.status === "fresh") ? "passed" : "stale",
  datasets: results,
};
return report;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2),options={};let output=path.join(root,"data-freshness-report.json");
 for(let i=0;i<args.length;i+=2){assert.ok(["--directory","--output"].includes(args[i])&&args[i+1],"Use --directory PATH and/or --output FILE");if(args[i]==="--directory")options.directory=path.resolve(args[i+1]);else output=path.resolve(args[i+1]);}
 const report=await checkFreshness(options);await fs.mkdir(path.dirname(output),{recursive:true});await fs.writeFile(output,JSON.stringify(report,null,2)+"\n");
 console.log(JSON.stringify(report,null,2));assert.equal(report.status,"passed",`发现超过 ${report.maximumAgeHours} 小时未生成的数据快照`);
}
