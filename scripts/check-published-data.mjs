import path from "node:path";
import fs from "node:fs/promises";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
import {currentPublishedGeneration} from "./sync-published-data.mjs";
import {checkFreshness} from "./check-data-freshness.mjs";
const root=path.resolve(fileURLToPath(new URL("../",import.meta.url)));
const baseline=await currentPublishedGeneration();
const freshness=await checkFreshness({directory:baseline.directory,maximumAgeHours:6});
const report={status:freshness.status,signature:baseline.publication.signature,files:baseline.files.length,freshness,counts:baseline.counts};
await fs.writeFile(path.join(root,".data-update","published-data-check.json"),JSON.stringify(report,null,2)+"\n");
console.log(JSON.stringify(report,null,2));assert.equal(report.status,"passed","Published data is stale; run data:sync:published");

