import fs from "node:fs/promises";
import path from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const [root, output] = process.argv.slice(2);
const read = name => fs.readFile(path.join(root,name));
const current = JSON.parse(await read("current.json"));
const objects = JSON.parse(await read("objects.json"));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const target = path.join(output,current.generation);
await fs.mkdir(target,{recursive:true});
await fs.copyFile(path.join(root,"current.json"),path.join(output,"current.json"));
const directories = new Map();
let parts=[], size=0, pack=0;
async function flush(){
  if (!size) return;
  await fs.writeFile(path.join(target,pack+".bin"),Buffer.concat(parts));
  pack++;
  size=0;
  parts=[];
}
for (const record of objects) {
  const [,kind,x,file]=record.name.split("/");
  const y=Number(file.split(".")[0]);
  const shift={road:6,transit:2,index:0}[kind];
  const directory=(Number(x)>>shift)+"-"+(y>>shift);
  if(!directories.has(directory))directories.set(directory,{});
  const raw=await read(record.name);
  assert.equal(digest(raw),record.sha256);
  const compressed=gzipSync(raw,{level:3});
  if(size+compressed.length>4*1024*1024)await flush();
  assert.ok(compressed.length<24*1024*1024);
  assert.equal(digest(gunzipSync(compressed)),record.sha256);
  directories.get(directory)[record.name]=[pack,size,compressed.length,digest(compressed)];
  parts.push(compressed);
  size+=compressed.length;
}
await flush();
for(const [key,records] of directories){
  await fs.writeFile(path.join(target,key+".json"),JSON.stringify(records));
}
assert.equal(directories.size,current.indexRegions);
assert.ok(pack+directories.size+3<20000);
await fs.writeFile(path.join(output,"404.html"),"Missing navigation data");
await fs.writeFile(path.join(output,"_headers"),"/"+current.generation+"/*\n  Cache-Control: public, max-age=31536000, immutable\n");
console.log("Verified compressed packs",pack,"directories",directories.size);
