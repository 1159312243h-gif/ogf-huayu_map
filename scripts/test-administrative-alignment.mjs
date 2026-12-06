import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import '../site/admin-query.js';
import '../site/admin-catalog.js';
const api=globalThis.HuayuAdministrativeQueries,plain=value=>JSON.parse(JSON.stringify(value));
const app=await readFile(new URL('../site/app.js',import.meta.url),'utf8');
const declaration=name=>{const text=app.match(new RegExp(`  (?:async )?function ${name}\\([^]*?\\n  \\}`,'u'))?.[0];assert.ok(text,name);return text;};
const ring=[[10,10],[12,10],[12,12],[10,12],[10,10]],hole=[[10.2,10.2],[10.4,10.2],[10.4,10.4],[10.2,10.4],[10.2,10.2]],
 island=[[13,10],[13.2,10],[13.2,10.2],[13,10.2],[13,10]];
const way=(ref,coordinates,role='outer')=>({type:'way',ref,role,geometry:coordinates.map(([lon,lat])=>({lon,lat}))});
const relation=(id,level,members)=>({type:'relation',id,tags:{boundary:'administrative',admin_level:String(level),name:'原始名称'+id},members});
const root=relation(100,6,[way(1,ring),way(2,hole,'inner'),way(3,island)]);
// Includes an original child outside the root: no clipping or union may hide a real source discrepancy.
const child=relation(101,8,[way(4,[[10,11],[12,11],[12,12],[10,12],[10,11]])]);
const outside=relation(102,8,[way(5,[[14,10],[15,10],[15,11],[14,11],[14,10]])]);
const packet=(children=[child,outside],date='2026-12-06T13:30:19Z')=>({osm3s:{timestamp_osm_base:date},elements:[structuredClone(root),
 {type:'count',tags:{areas:'1',total:'1'}},...structuredClone(children),
 {type:'count',tags:{areas:'0',nodes:'0',ways:'0',relations:String(children.length),total:String(children.length)}}]});
let payload=packet(),fail=false,pending=null,reads=0,failLayer=false;
const layer=()=>({items:[],clearLayers(){this.items=[];},addData(data){
 if(failLayer&&this===context.placeSubdivisionLayer){failLayer=false;throw Error('draw failed');}
 this.items.push(...(data.type==='FeatureCollection'?data.features:[data]));return this;
}});
const oldGeometry={type:'Polygon',coordinates:[[[10,10],[11,10],[11,11],[10,11],[10,10]]]};
const oldBoundary=()=>({osmId:100,label:'选中的县',selectionKey:'relation:100',adminLevel:6,geometry:structuredClone(oldGeometry),
 areaSquareMeters:1,feature:{type:'Feature',properties:{name:'选中的县',osm_id:100,admin_level:6,
 admin_center:{coordinates:[10.5,10.5],name:'县城'}},geometry:structuredClone(oldGeometry)},divisions:[],selectedLevels:[]});
const status=[],elements={boundaryLoadButton:{},boundaryLevelStatus:{}};
let levels=[8],uiUpdates=0;
const context=vm.createContext({window:{HuayuAdministrativeQueries:{message:api.message,load:async input=>{
 reads++;if(fail)throw Error('ADMIN_NETWORK');const response=pending?await pending():structuredClone(payload);return api.validate(response,input);
 }},L:{}},elements,selectedAdministrativeBoundary:oldBoundary(),selectedAdministrativeLevels:()=>levels,
 administrativeDivisionCache:new globalThis.HuayuAdministrativeCatalog.QueryCache(),administrativeExportSelections:new Map(),
 administrativeExportCenterCache:new Map(),administrativeDeclaredCenterChecks:new Map(),currentView:'download',
 setStatus:(_element,message,error)=>status.push({message,error}),resetAdministrativeDivisionHover:()=>{},
 administrativeDivisionRenderOrder:items=>[...items],administrativeDivisionInteractionOrder:items=>[...items],
 updateSelectedPlaceBoundaryDescription:()=>uiUpdates++,updateAdministrativeBoundaryControls:()=>uiUpdates++,
 renderAdministrativeExportSelections:()=>uiUpdates++,renderAdministrativeCenterMarkers:()=>uiUpdates++,syncMapLayers:()=>uiUpdates++,
 supplementAdministrativeCenters:async()=>{},isAdministrativeBoundaryResult:r=>r.type==='administrative'&&r.category==='boundary',
 setFeatureInfoSelection:()=>{},applyCachedAdministrativeCenters:()=>{},administrativeCenterFromPlaceResult:()=>null,
 clearAdministrativeBoundary:()=>{},fitAdministrativeBoundary:()=>{throw Error('must not move camera');}});
for(const name of ['placeBoundaryHaloLayer','placeBoundaryLayer','placeSubdivisionHaloLayer','placeSubdivisionLayer','placeSubdivisionHitLayer'])context[name]=layer();
for(const name of ['polygonFeatureGeometry','administrativeBoundaryGeometry','administrativeRingAreaSquareMeters','administrativeAreaSquareMeters',
 'sameAdministrativeCoordinate','pointInAdministrativeRing','stitchAdministrativeRings','overpassRelationFeature','overpassAdministrativeFeatures',
 'loadSelectedAdministrativeDivisions','renderAdministrativeBoundaryBatch','administrativeBoundaryFeatureKey','administrativeExportBoundaries',
 'administrativeExportFeatures','administrativeCoastSignature','administrativeExportManifest','administrativeLevelLabel','administrativeLevelColor',
 'drawAdministrativeCanvasFeature','administrativeShapeRecord','administrativeSignedArea','buildAdministrativeOsmXml','xmlEscape','showAdministrativeBoundary'])
 vm.runInContext(declaration(name),context);
const boundary=context.selectedAdministrativeBoundary,originalFeature=boundary.feature;
context.administrativeExportSelections.set(boundary.selectionKey,boundary);
const previousCoast=context.administrativeCoastSignature();
await context.loadSelectedAdministrativeDivisions({type:'click'});
assert.equal(status.at(-1).error,undefined,status.at(-1).message);
assert.notEqual(boundary.feature,originalFeature,'a new generation must not share the previous centre enrichment target');
assert.equal(boundary.feature.properties.name,'选中的县');assert.deepEqual(boundary.feature.properties.admin_center,originalFeature.properties.admin_center);
assert.equal(boundary.geometrySourceTime,payload.osm3s.timestamp_osm_base);assert.equal(boundary.geometrySourceTime,boundary.divisionSourceTime);
assert.equal(boundary.geometry,boundary.feature.geometry);assert.equal(boundary.geometry.type,'MultiPolygon');
assert.equal(boundary.geometry.coordinates[0].length,2,'holes are preserved');assert.equal(boundary.geometry.coordinates.length,2,'islands are preserved');
assert.equal(boundary.areaSquareMeters,context.administrativeAreaSquareMeters(boundary.geometry));
assert.equal(boundary.feature.properties.area_square_meters,boundary.areaSquareMeters);assert.ok(boundary.areaSquareMeters>1);
assert.equal(context.placeBoundaryLayer.items[0],boundary.feature);assert.equal(context.placeBoundaryHaloLayer.items[0],boundary.feature);
assert.deepEqual(plain(boundary.divisions[0].geometry.coordinates[0]),child.members[0].geometry.map(p=>[p.lon,p.lat]));
assert.equal(boundary.divisions[1].geometry.coordinates[0][0][0],14,'a child outside the original parent stays unchanged');
assert.equal(context.administrativeExportSelections.get(boundary.selectionKey),boundary);
assert.equal(context.administrativeExportFeatures()[0],boundary.feature);assert.notEqual(context.administrativeCoastSignature(),previousCoast);
const report=context.administrativeExportManifest(context.administrativeExportFeatures(),[],'test','',{includePoints:false});
assert.ok(report.boundarySources.every(source=>source.source_time===boundary.geometrySourceTime));
const points=[];const canvas=new Proxy({moveTo:(x,y)=>points.push([x,y]),lineTo:(x,y)=>points.push([x,y])},{get:(target,key)=>target[key]||(()=>{})});
context.drawAdministrativeCanvasFeature(canvas,boundary.feature,p=>p,true);
assert.deepEqual(points,plain(boundary.geometry.coordinates.flat(2)),'the real PNG path uses the refreshed whole root');
const shape=context.administrativeShapeRecord(boundary.feature);assert.equal(shape.parts.length,3);
assert.deepEqual(new Set(plain(shape.parts).flat().map(p=>p.join(','))),new Set(points.map(p=>p.join(','))));
assert.match(context.buildAdministrativeOsmXml([boundary.feature],[],'',{includePoints:false}),/lon="13.2"/u);
assert.match(context.buildAdministrativeOsmXml([boundary.feature],[],'',{includePoints:false}),/role="inner"/u);
await context.loadSelectedAdministrativeDivisions();assert.equal(reads,1,'complete same-batch cache is reused');
const baseline=JSON.stringify(boundary),layersBefore=JSON.stringify(context.placeBoundaryLayer.items),beforeUI=uiUpdates;
for(const damage of [p=>{delete p.elements[0].members;},p=>{p.elements[0].members.push(way(80,[[20,20],[21,20]]));},
 p=>{p.elements[0].members[1].geometry.pop();},p=>{p.elements[0].members[1]=way(81,[[20,20],[21,20],[21,21],[20,20]],'inner');},
 p=>{p.osm3s.timestamp_osm_base='2026-12-06T12:00:00Z';}]){
 payload=packet();damage(payload);await context.loadSelectedAdministrativeDivisions({type:'click'});
 assert.equal(status.at(-1).error,true);assert.equal(JSON.stringify(boundary),baseline,'incomplete or older roots retain the entire previous batch');
 assert.equal(JSON.stringify(context.placeBoundaryLayer.items),layersBefore);
}
payload=packet();fail=true;await context.loadSelectedAdministrativeDivisions({type:'click'});fail=false;
assert.equal(JSON.stringify(boundary),baseline);assert.equal(uiUpdates,beforeUI,'failed loads do not replace area or download views');
failLayer=true;await context.loadSelectedAdministrativeDivisions({type:'click'});
assert.equal(status.at(-1).error,true);assert.equal(JSON.stringify(boundary),baseline);assert.equal(JSON.stringify(context.placeBoundaryLayer.items),layersBefore,'drawing failure restores the previous root');
let resolve;pending=()=>new Promise(done=>{resolve=done;});
const late=context.loadSelectedAdministrativeDivisions({type:'click'}),replacement=oldBoundary();
context.selectedAdministrativeBoundary=replacement;resolve(packet());await late;
assert.deepEqual(replacement.geometry,oldGeometry,'late same-ID selection cannot overwrite a reselected county');
context.selectedAdministrativeBoundary=boundary;pending=null;
// Saved selections must not revert to the old geocoder root while keeping the newer children.
assert.equal(context.showAdministrativeBoundary(oldGeometry,boundary.label,false,{osm_type:'relation',osm_id:100,admin_level:6}),true);
assert.deepEqual(plain(context.selectedAdministrativeBoundary.geometry),plain(boundary.geometry));
assert.equal(context.selectedAdministrativeBoundary.divisions,boundary.divisions);
assert.equal(context.selectedAdministrativeBoundary.divisionSourceTime,boundary.divisionSourceTime);
// A complete zero-child response still refreshes the root, area, centre markers, and exports.
payload=packet([],'2026-12-06T13:31:00Z');await context.loadSelectedAdministrativeDivisions({type:'click'});
assert.equal(context.selectedAdministrativeBoundary.divisions.length,0);assert.equal(context.selectedAdministrativeBoundary.geometrySourceTime,payload.osm3s.timestamp_osm_base);
assert.equal(context.placeSubdivisionLayer.items.length,0);assert.equal(context.administrativeExportFeatures().length,1);
// Later requests for the same object win even if an older request finishes last.
const resolvers=[];pending=()=>new Promise(done=>resolvers.push(done));
const first=context.loadSelectedAdministrativeDivisions({type:'click'}),second=context.loadSelectedAdministrativeDivisions({type:'click'});
resolvers[1](packet([child],'2026-12-06T13:33:00Z'));await second;
resolvers[0](packet([outside],'2026-12-06T13:34:00Z'));await first;
assert.equal(context.selectedAdministrativeBoundary.divisions[0].properties.osm_id,101);
assert.equal(context.selectedAdministrativeBoundary.geometrySourceTime,'2026-12-06T13:33:00Z');
console.log('Administrative alignment passed: same-batch parent/children, unchanged original edges, holes/islands, area, canvas/SHP/OSM and source metadata, coast invalidation, saved reselection, incomplete/stale/draw/network retention, zero children and late requests.');
