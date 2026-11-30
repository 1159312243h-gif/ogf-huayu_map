import assert from "node:assert/strict";
import {runVerificationChecks} from "./lib/verification-checks.mjs";
const visited=[],reported=[];
await assert.rejects(runVerificationChecks([
 ["network",async()=>{visited.push(1);throw Object.assign(Error("READ_IDLE"),{phase:"body",resource:"/public.json"});}],
 ["working",async()=>{visited.push(2);return {objects:3};}],
 ["assertion",async()=>{visited.push(3);assert.equal(1,2,"original assertion");}],
 ["later",async()=>{visited.push(4);return {done:true};}],
],{onResult:row=>reported.push(row)}),error=>{
 assert.ok(error instanceof AggregateError);assert.equal(error.errors.length,2);assert.deepEqual(error.checks.map(r=>r.status),["failed","passed","failed","passed"]);assert.equal(error.checks[0].phase,"body");return true;
});
assert.deepEqual(visited,[1,2,3,4]);assert.equal(reported.length,4);
const passed=await runVerificationChecks([["valid",async()=>({objects:3})]]);assert.equal(passed[0].value.objects,3);
console.log("Verification checks passed: all checks run, original assertion/network failures remain fatal, per-check evidence and success values retained.");

// Exercise the actual production verifier: a network failure must not hide other families.
const {verify}=await import("./verify-online.mjs");const requests=[],checks=[];
await assert.rejects(verify({fetcher:async url=>{requests.push(url);throw Error("injected network failure");},onResult:row=>checks.push(row)}),error=>error instanceof AggregateError&&error.errors.length===11);
assert.equal(requests.length,11);assert.equal(checks.length,11);assert.ok(checks.every(row=>row.status==="failed"));
console.log("Actual production verifier reached all eleven mandatory check families without accepting any failed read.");
