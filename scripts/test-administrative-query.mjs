import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import '../site/admin-query.js';
import '../site/admin-catalog.js';
import worker from '../site/_worker.js';
const api=globalThis.HuayuAdministrativeQueries;
execFileSync(process.execPath,[fileURLToPath(new URL('./sync-administrative-queries.mjs',import.meta.url)),'--check']);
const input={id:307796,mode:'levels'},child=id=>({type:'relation',id,tags:{boundary:'administrative',admin_level:'6',name:'下级'+id},
 members:[{type:'way',ref:id,role:'outer',geometry:[{lon:152.9,lat:14.6},{lon:153,lat:14.6},{lon:153,lat:14.7},{lon:152.9,lat:14.6}]}]});
const packet=(value=input,children=[child(1),child(2)])=>({osm3s:{timestamp_osm_base:'2026-11-28T10:00:00Z'},elements:[
 {type:'relation',id:value.id,tags:{boundary:'administrative',admin_level:'5',name:'测试市'}},
 {type:'count',tags:{areas:'1',nodes:'0',ways:'0',relations:'0',total:'1'}},...children,
 {type:'count',tags:{areas:'0',nodes:'0',ways:'0',relations:String(children.length),total:String(children.length)}}]});
assert.equal(api.validate(packet(),input).elements.length,5);
assert.equal(api.validate(packet(input,[]),input).elements.length,3,'complete zero-child packet remains distinguishable from a failure');
for(const mutate of [p=>{p.remark='timeout';},p=>{delete p.osm3s;},p=>{p.elements.pop();},p=>{p.elements[1].tags.areas='0';},
 p=>{p.elements[0].id=7;},p=>{p.elements[3].id=1;},p=>{p.elements.at(-1).tags.total='999';},p=>{p.elements[2].type='node';}]){
 const p=packet();mutate(p);assert.throws(()=>api.validate(p,input));
}
for(const query of ['?id=1;out&mode=levels','?id=1&mode=arbitrary','?id=1&mode=levels&query=rel(1)',
 '?id=1&mode=divisions&levels=6,6','?id=1&mode=levels&levels=6','?id=1&id=2&mode=levels'])
 assert.throws(()=>api.parse(new URL('https://local.test/api/administrative'+query)));
const division={id:307796,mode:'divisions',levels:[8,6]};
assert.match(api.query(division),/\^\(6\|8\)\$/u);assert.match(api.query(input),/out tags center 20001/u);
assert.match(api.query(division),/\.root out body geom;/u,'parent and children must come from the same geometry query');
assert.match(api.query(input),/\.root out tags center;/u,'level discovery remains lightweight');
const completeDivision=packet(division);completeDivision.elements[0].members=child(999).members;
assert.equal(api.validate(completeDivision,division),completeDivision);
for(const damage of [p=>{delete p.elements[0].members;},p=>{p.elements[0].members[0].geometry[1]=null;},
 p=>{p.elements[0].members[0].geometry[1].lon=181;},p=>{p.elements[0].members[0].type='relation';},
 p=>{p.elements[0].members.push(structuredClone(p.elements[0].members[0]));}]){
 const p=structuredClone(completeDivision);damage(p);assert.throws(()=>api.validate(p,division),/ADMIN_INCOMPLETE/u);
}
assert.throws(()=>api.validate(packet(input),{...division,levels:[8]}));
let calls=[],waits=[];
const original=packet();
const getRequest=()=>new Request('https://local.test/api/administrative?id=307796&mode=levels');
const answer=await api.handle(getRequest(),{sleep:async ms=>waits.push(ms),fetcher:async(url,options)=>{
 calls.push({url,options});if(calls.length===1)throw new TypeError('connection failed');return Response.json(original);}});
assert.equal(answer.status,200);assert.deepEqual(await answer.json(),original);
assert.equal(calls.length,2);assert.equal(calls[0].options.method,'GET');assert.equal(calls[1].options.method,'POST');
assert.equal(new URL(calls[0].url).searchParams.get('data'),new URLSearchParams(calls[1].options.body).get('data'));
for(const {url,options} of calls){assert.equal(new URL(url).origin,'https://overpass.opengeofiction.net');
 assert.equal(options.credentials,'omit');assert.equal(options.redirect,'manual');assert.equal(options.headers.Authorization,undefined);}
assert.equal(answer.headers.get('cache-control'),'no-store');
for(const status of [301,400,401,403,404]){let count=0;const response=await api.handle(getRequest(),{fetcher:async()=>{count++;return new Response('',{status});}});
 assert.equal(count,1,'permanent denial/redirect never retried');assert.equal(response.status,502);}
let count=0;
const limited=await api.handle(getRequest(),{sleep:async ms=>assert.equal(ms,1000),fetcher:async()=>++count===1
 ? new Response('',{status:429,headers:{'Retry-After':'1'}}):Response.json(original)});
assert.equal(limited.status,200);assert.equal(count,2);
count=0;const partial=await api.handle(getRequest(),{fetcher:async()=>{count++;const p=packet();p.remark='timeout';return Response.json(p);}});
assert.equal(count,1);assert.equal(partial.status,502);assert.equal((await partial.json()).error,'ADMIN_INCOMPLETE');
count=0;const truncated=await api.handle(getRequest(),{sleep:async()=>{},fetcher:async()=>{count++;return count===1?new Response('{"elements":['):Response.json(original);}});
assert.equal(truncated.status,200);assert.equal(count,2);
count=0;const controller=new AbortController();const cancelled=await api.handle(new Request(getRequest(),{signal:controller.signal}),
 {fetcher:async()=>{count++;controller.abort();throw new TypeError('cancelled');}});
assert.equal(count,1);assert.equal(cancelled.status,408);
let clock=0;count=0;const expired=await api.handle(getRequest(),{now:()=>clock,fetcher:async()=>{count++;clock=45000;throw new TypeError('offline');}});
assert.equal(expired.status,502);assert.equal(count,1,'shared request deadline cannot reset on retry');
let clientUrl;
assert.deepEqual(await api.load(input,{fetcher:async(url,options)=>{clientUrl=url;assert.equal(options.cache,'no-store');return Response.json(original);}}),original);
assert.ok(clientUrl.startsWith('/api/administrative?'));assert.ok(!clientUrl.includes('overpass'));
await assert.rejects(api.load(input,{fetcher:async()=>Response.json({error:'ADMIN_AREA_UNAVAILABLE'},{status:502})}),/ADMIN_AREA_UNAVAILABLE/u);
assert.match(api.message(Error('ADMIN_RATE_LIMIT')),/繁忙/u);assert.match(api.message(Error('ADMIN_AREA_UNAVAILABLE')),/查询范围/u);
// Execute the actual routed Worker, not only the factory.
const savedFetch=globalThis.fetch;globalThis.fetch=async(url,options)=>{assert.equal(options.redirect,'manual');return Response.json(original);};
try {const routed=await worker.fetch(getRequest(),{},{});assert.equal(routed.status,200);assert.deepEqual(await routed.json(),original);
 assert.equal((await worker.fetch(new Request('https://local.test/api/administrative?id=1&mode=levels&url=https://other.test'),{},{})).status,400);
}finally{globalThis.fetch=savedFetch;}
const app=await readFile(new URL('../site/app.js',import.meta.url),'utf8');
const declaration=name=>app.match(new RegExp(`  (?:async )?function ${name}\\([^]*?\\n  \\}`,'u'))?.[0];
let fail=false,reads=0,resolveOld;
const boundary={osmId:307796,feature:{properties:{}},adminLevel:5,divisions:[{id:'old'}]},status=[];
const elements={boundaryLevelsButton:{},boundaryLevelStatus:{},boundaryLoadButton:{}};
const context=vm.createContext({window:{HuayuAdministrativeQueries:{load:async()=>{reads++;if(fail)throw Error('ADMIN_RATE_LIMIT');return original;},message:api.message}},
 selectedAdministrativeBoundary:boundary,elements,administrativeLevelCache:new globalThis.HuayuAdministrativeCatalog.QueryCache(),
 setStatus:(_element,message,error)=>status.push({message,error}),renderAdministrativeLevelOptions:catalog=>{context.catalog=catalog;},
 updateAdministrativeBoundaryControls:()=>{},renderAdministrativeExportSelections:()=>{}});
vm.runInContext(declaration('loadAdministrativeLevelCatalog'),context);
await context.loadAdministrativeLevelCatalog({type:'click'});assert.equal(context.catalog[0].count,2);assert.equal(reads,1);
await context.loadAdministrativeLevelCatalog();assert.equal(reads,1,'five-minute complete cache remains reusable');
fail=true;await context.loadAdministrativeLevelCatalog({type:'click'});assert.equal(reads,2);assert.match(status.at(-1).message,/繁忙/u);
assert.equal(boundary.levelCatalog[0].count,2,'failed reload retains the previous complete catalog');assert.deepEqual(boundary.divisions,[{id:'old'}]);
assert.equal(elements.boundaryLevelsButton.disabled,false);
fail=false;context.window.HuayuAdministrativeQueries.load=()=>new Promise(resolve=>{resolveOld=resolve;});
const pending=context.loadAdministrativeLevelCatalog({type:'click'});const replacement={...boundary,feature:{properties:{}},levelCatalog:[{level:8,count:77}]};
context.selectedAdministrativeBoundary=replacement;context.catalog=replacement.levelCatalog;resolveOld(original);await pending;
assert.equal(replacement.levelCatalog[0].count,77,'a late response cannot replace a different selection even with the same relation ID');
assert.equal(context.catalog,replacement.levelCatalog,'late same-ID selections must not render an older catalog into the new selection');
console.log('Administrative queries passed: same-origin real handler, fixed root/area/count checks, exact geometry/source bytes, bounded retry/cancel, permanent rejection, current cache, retained boundaries and late-selection protection.');
await import('./test-administrative-alignment.mjs');
