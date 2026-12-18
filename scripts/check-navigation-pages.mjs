import assert from "node:assert/strict";
import worker from "../site/_worker.js";
import {huaxiaTile} from "./build-huaxia-navigation.mjs";

const origin=process.argv[2];
const assets={fetch:request=>{
  const url=new URL(request.url);
  url.host="97f87db0.ogf-atlas.pages.dev";
  url.pathname=url.pathname.replace(/^\/navigation-data\//u,"/");
  return fetch(new Request(url,request));
}};
async function get(key){
  const req=new Request((origin||"https://local.example")+"/api/huaxia-navigation/"+key);
  let response;
  for(let attempt=0;attempt<8;attempt++){
    response=origin?await fetch(req):await worker.fetch(req,{ASSETS:assets},{waitUntil(){}});
    if(response.ok)break;
    if(attempt<7)await new Promise(resolve=>setTimeout(resolve,5000));
  }
  assert.equal(response.status,200,key);
  return response.json();
}
const current=await get("current.json");
assert.equal(current.generation,"hx-20261217000011-07eb7277cdf10b4a");
const samples=[[28652,8.3225416,157.0378181],[478412,-0.0474598,141.833643],[426157,35.9318734,141.4162124],[305055,57.2593771,149.5235513]];
for(const [area,lat,lng] of samples){
  const [x,y]=huaxiaTile(lat,lng,14);
  const index=await get(current.generation+"/index/"+(x>>6)+"/"+(y>>6)+".json");
  assert.ok(index.roads.includes(x+"/"+y));
  const tile=await get(current.generation+"/road/"+x+"/"+y+".json");
  assert.equal(tile.tiles[0].id,x+"/"+y);
  assert.ok(tile.profiles.walking.rows.length);
  console.log("Pages navigation verified",area,tile.tiles[0].id,tile.segments.length);
}
