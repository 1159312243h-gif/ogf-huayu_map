import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import api from "../apps/desktop/package-update.cjs";
const {newer,select,save}=api;
assert.ok(newer("9.0.10","9.0.5"));
assert.ok(!newer("9.0.5","9.0.5")&&!newer("9.0.4","9.0.5"));
const release="apps-v9.0.6-preview.1",filename="Huayu-Atlas-9.0.6-win-x64.exe",data=Buffer.from("verified");
const item={version:"9.0.6",platform:"windows",arch:"x64",filename,url:"https://github.com/1159312243h-gif/ogf-huayu_map/releases/download/"+release+"/"+filename,bytes:data.length,sha256:crypto.createHash("sha256").update(data).digest("hex")};
const manifest={schema:"huayu-app-releases-v1",release,items:[item]};
assert.equal(select(manifest,"windows","x64"),item);
for(const bad of [{filename:"../../other.exe"},{url:"https://example.com/a.exe"},{bytes:0},{sha256:"bad"},{version:"9.0.3"}])
  assert.throws(()=>select({...manifest,items:[{...item,...bad}]},"windows","x64"));
const dir=await fs.mkdtemp(path.join(os.tmpdir(),"huayu-test-"));
try{
  let pct;
  await save([data.subarray(0,2),data.subarray(2)],path.join(dir,"ok"),item,p=>pct=p);
  assert.equal(pct,100);
  for(const bad of [Buffer.from("tampered"),data.subarray(1),Buffer.concat([data,data])])
    await assert.rejects(save([bad],path.join(dir,"bad"+bad.length),item,()=>{}));
  const mock=api.create({window:{isFocused:()=>false,isDestroyed:()=>false},local:{},version:"9.0.5"});
  const query=origin=>mock.handle(new Request("https://ogf-atlas.pages.dev/api/desktop-update?action=status",{method:"POST",headers:{Origin:origin,"X-Huayu-Update":"1"}}));
  assert.equal(query("https://example.org").status,403);
  assert.equal((await query("https://ogf-atlas.pages.dev").json()).version,"9.0.5");
} finally {await fs.rm(dir,{recursive:true,force:true});}
console.log("Native update policy, size, integrity, status and origin verified");
