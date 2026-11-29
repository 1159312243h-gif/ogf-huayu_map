import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const source=await readFile(new URL('../site/admin-query.js',import.meta.url),'utf8');
const start='// BEGIN ADMINISTRATIVE QUERIES',end='// END ADMINISTRATIVE QUERIES';
const factory=source.slice(0,source.indexOf('globalThis.HuayuAdministrativeQueries ='));
const block=start+'\n'+factory+'const administrativeQueries = createHuayuAdministrativeQueries();\n'+end;
const url=new URL('../site/_worker.js',import.meta.url),worker=await readFile(url,'utf8');
if(process.argv.includes('--check'))assert.ok(worker.includes(block),'行政区查询前端与Worker不一致');
else await writeFile(url,worker.includes(start)?worker.slice(0,worker.indexOf(start))+block+worker.slice(worker.indexOf(end)+end.length):worker.replace('export default {',block+'\n\nexport default {'));
