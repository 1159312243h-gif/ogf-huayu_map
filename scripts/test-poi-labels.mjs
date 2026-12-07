import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";

const app=await readFile(new URL("../site/app.js",import.meta.url),"utf8");
const plain=value=>JSON.parse(JSON.stringify(value));
const ids=["poi-level-1","poi-level-2","poi-level-3","huayu-poi-facilities","huayu-poi-toilets"];
for(const file of ["huayu-style.json","huayu-night-style.json"]){
 const style=JSON.parse(await readFile(new URL("../site/"+file,import.meta.url),"utf8"));
 const layers=new Map(style.layers.map(layer=>[layer.id,structuredClone(layer)])),sources=new Map();
 const original=new Map(ids.map(id=>[id,structuredClone(layers.get(id))]));
 const updates=[];
 const gl={style:{},getLayersOrder:()=>[...layers.keys()],getLayer:id=>layers.get(id),
  getSource:id=>sources.get(id),addSource:(id,source)=>sources.set(id,source),
  getLayoutProperty:(id,key)=>layers.get(id).layout?.[key],
  setLayoutProperty:(id,key,value)=>{(layers.get(id).layout||={})[key]=value;updates.push([id,key]);},
  addLayer:layer=>layers.set(layer.id,layer)};
 const context=vm.createContext({Object,JSON,
  HUAYU_SUPPLEMENTAL_POI_SOURCE:"ogf-atlas-huayu-supplemental-pois",
  HUAYU_SUPPLEMENTAL_POI_LAYER:"ogf-atlas-huayu-supplemental-pois",
  HUAYU_SUPPLEMENTAL_TOILET_LAYER:"supplemental-toilets",
  HUAYU_SUPPLEMENTAL_POI_AREA_LAYERS:{fill:"supplemental-areas",outline:"supplemental-outline"},
  HUAYU_SUBWAY_ENTRANCE_MODEL_LAYER:"subway-model",huayuLiveBuildingStates:new WeakMap(),
  ensureHuayuPoiImages(){},ensureHuayuGardenLayers(){},ensureHuayuSportsLayers(){},
  syncHuayuBuildingReplacementLayers(){},ensureHuayuBusFacilityLayers(){},ensureHuayuFountainLayers(){},
  huayuOverlayPalette:()=>({night:file.includes("night"),textHalo:"#fff"})});
 for(const name of ["huayuPoiLabelTextField","huayuPoiLabelPlacement","ensureHuayuSupplementalPoiLayer"]){
  const code=app.match(new RegExp(`  function ${name}\\([^]*?\\n  \\}`,"u"))?.[0];
  assert.ok(code,"Missing shipped POI handler "+name);vm.runInContext(code,context);
 }
 assert.equal(context.ensureHuayuSupplementalPoiLayer(gl),true);
 for(const id of [...ids,"ogf-atlas-huayu-supplemental-pois"]){
  const layer=layers.get(id),layout=layer.layout;
  assert.equal(layout["icon-optional"],true,"a missing sprite cannot suppress a named POI: "+id);
  assert.equal(layout["text-variable-anchor"].length,8,"try all neighboring label positions: "+id);
  assert.equal(layout["text-radial-offset"],.8);
  assert.notEqual(layout["icon-allow-overlap"],true,"preserve collision placement");
  assert.notEqual(layout["text-allow-overlap"],true,"do not force overlapping labels");
  if(original.has(id)){
   assert.deepEqual(layer.filter,original.get(id).filter,"classification, rank, floors and station rules are unchanged");
   assert.equal(layer.minzoom,original.get(id).minzoom,"do not expose street-level POIs at small scales");
   assert.deepEqual(layer.paint,original.get(id).paint,"day/night colors remain unchanged");
  }
 }
 const before=updates.filter(([,key])=>key!=="text-field").length;
 context.ensureHuayuSupplementalPoiLayer(gl);
 assert.equal(updates.filter(([,key])=>key!=="text-field").length,before,"unchanged placement does not rebuild symbol buckets");
 assert.ok(JSON.stringify(plain(context.huayuPoiLabelTextField())).includes("wideIndex"),"preserve grouped parentheses in long names");
}
console.log("POI label handlers passed: day/night, ordinary and supplemental layers, alternate anchors, missing-sprite text fallback, original filters/scales/colors and stable layouts.");
