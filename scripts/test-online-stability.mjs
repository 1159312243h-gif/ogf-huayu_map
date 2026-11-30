import assert from "node:assert/strict";
import {evaluateRounds,requiredChecks,codeSignature} from "./check-online-stability.mjs";
const report=()=>({status:"passed",expectedEntry:"target",origin:"https://example.test",checks:requiredChecks.map(name=>({name,status:"passed"}))});
const rows=()=>[1,2,3].map(round=>({round,exitCode:0,report:report()}));
assert.equal(evaluateRounds(rows(),"target","https://example.test"),true);
for(const mutate of [r=>r.pop(),r=>r[0].exitCode=1,r=>r[0].report.status="failed",r=>r[0].report.checks[0].status="failed",r=>r[1].report.checks.pop(),r=>r[2].report.expectedEntry="old",r=>r[2].report.origin="https://other.test",r=>r[1].report.checks[1].name="entry"]){const r=rows();mutate(r);assert.equal(evaluateRounds(r,"target","https://example.test"),false);}
const r=rows();r[0].report.checks[0].status="failed";assert.equal(evaluateRounds(r,"target","https://example.test"),false,"later successful rounds never hide an earlier failure");
console.log("Online stability gate passed: three complete matching rounds mandatory, failures and missing/duplicate checks remain blocking, later success cannot erase failures.");

const fs=await import("node:fs/promises"),path=await import("node:path");const manifest=await fs.readFile(new URL("../site/desktop-assets.json",import.meta.url));let application="first actual app bytes";
const read=async file=>path.basename(file)==="desktop-assets.json"?manifest:Buffer.from(path.basename(file)==="app.js"?application:"other fixed code");
const before=await codeSignature(read);assert.equal(await codeSignature(read),before);application="changed app bytes without changing the manifest";assert.notEqual(await codeSignature(read),before,"real program bytes must be frozen, even if metadata has not been regenerated");
