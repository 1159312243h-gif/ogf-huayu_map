import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../site/admin-query.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const release = JSON.parse(await fs.readFile(path.join(root, "release.json"), "utf8"));
const attempts = Math.max(1, Number(process.env.VERIFY_ATTEMPTS || 1));
const delayMs = Math.max(1000, Number(process.env.VERIFY_DELAY_MS || 10000));
const baseUrl = String(process.env.OGF_ATLAS_URL || release.productionUrl).replace(/\/$/u, "");

const wait = (duration) => new Promise((resolve) => setTimeout(resolve, duration));

async function verify() {
  const cacheKey = `${release.releaseVersion}-${Date.now()}`;
  const entryResponse = await fetch(`${baseUrl}/?verify=${encodeURIComponent(cacheKey)}`, {
    signal: AbortSignal.timeout(30000),
  });
  const entry = await entryResponse.text();
  assert.equal(entryResponse.status, 200, "生产入口未返回 200");
  assert.ok(entry.includes(release.entryScript), "生产入口尚未加载目标版本");

  const appResponse = await fetch(`${baseUrl}/app.js?verify=${encodeURIComponent(cacheKey)}`, {
    signal: AbortSignal.timeout(30000),
  });
  const app = await appResponse.text();
  assert.equal(appResponse.status, 200, "生产 app.js 未返回 200");
  assert.ok(app.includes(`HUAYU_LIVE_BUILDING_MIN_ZOOM = ${release.expectedBuildingMinZoom}`),
    "生产 app.js 的建筑缩放门槛不一致");

  const administrativeResponse = await fetch(`${baseUrl}/api/administrative?id=307796&mode=levels`, {
    signal: AbortSignal.timeout(50000), cache:"no-store",
  });
  assert.equal(administrativeResponse.status,200,"生产下级行政区查询未成功");
  const administrative = globalThis.HuayuAdministrativeQueries.validate(await administrativeResponse.json(),{id:307796,mode:"levels"});

  const authResponse = await fetch(`${baseUrl}/api/auth/login?verify=${encodeURIComponent(cacheKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({
      username: `healthcheck_missing_${Date.now()}`,
      password: "healthcheck-password-not-an-account",
    }),
    signal: AbortSignal.timeout(30000),
  });
  const auth = await authResponse.json();
  assert.equal(authResponse.status, 401, "生产账号服务未完成密码哈希或 D1 用户查询");
  assert.equal(auth.error, "invalid_credentials", "生产账号服务返回了异常登录结果");

  const infoResponse = await fetch(`${baseUrl}/api/feature-info?type=relation&id=28652&limit=1`, {
    signal: AbortSignal.timeout(30000),
  });
  const info = await infoResponse.json();
  assert.equal(infoResponse.status,200,"生产共享词条数据库迁移未生效");
  assert.ok(Array.isArray(info.items) && Number.isSafeInteger(info.total) && info.total >= 0,
    "生产共享词条公开读取返回异常");
  assert.equal(infoResponse.headers.get("Cache-Control"),"no-store","共享词条不可使用公共缓存");
  const datasetsResponse=await fetch(`${baseUrl}/api/datasets?limit=1`,{signal:AbortSignal.timeout(30000)});
  const datasets=await datasetsResponse.json();
  assert.equal(datasetsResponse.status,200,"生产共享数据包迁移未生效");
  assert.ok(Array.isArray(datasets.items),"共享数据包公开目录异常");
  assert.equal(datasetsResponse.headers.get("Cache-Control"),"no-store","共享数据包不可使用公共缓存");

  const buildingResponse = await fetch(`${baseUrl}${release.buildingProbe}?verify=${encodeURIComponent(cacheKey)}`, {
    signal: AbortSignal.timeout(60000),
  });
  const building = await buildingResponse.json();
  assert.equal(buildingResponse.status, 200, "生产建筑 API 未返回 200");
  assert.ok(Array.isArray(building.elements) && building.elements.length > 0, "生产建筑 API 没有返回 OGF 要素");
  assert.equal(buildingResponse.headers.get("x-ogf-building-policy"), "live-2m", "生产建筑尚未启用两分钟更新");
  const structureResponse = await fetch(`${baseUrl}${release.structureProbe}?refresh=live-2m&verify=${encodeURIComponent(cacheKey)}`, {
    signal: AbortSignal.timeout(60000),
  });
  assert.equal(structureResponse.status, 200, "生产结构物 API 未返回 200");
  assert.ok(Array.isArray((await structureResponse.json()).elements), "生产结构物 API 数据不完整");
  assert.equal(structureResponse.headers.get("x-ogf-structure-policy"), "live-2m", "生产结构物尚未启用两分钟更新");

  const basemapResponse = await fetch(`${baseUrl}${release.liveBasemapProbe}?verify=${encodeURIComponent(cacheKey)}`, {
    signal: AbortSignal.timeout(60000),
  });
  const basemap = await basemapResponse.json();
  assert.equal(basemapResponse.status, 200, "生产实时底图 API 未返回 200");
  assert.ok(Array.isArray(basemap.elements) && basemap.elements.some((element) => element.tags?.highway
    || element.tags?.landuse || element.tags?.natural || element.tags?.railway), "生产实时底图 API 没有返回底图要素");

  const transitResponse = await fetch(`${baseUrl}${release.transitProbe}?verify=${encodeURIComponent(cacheKey)}`, {
    signal: AbortSignal.timeout(60000),
  });
  const transit = await transitResponse.json();
  assert.equal(transitResponse.status, 200, "生产交通分片 API 未返回 200");
  assert.ok(Array.isArray(transit.elements) && transit.elements.length > 0, "生产交通分片 API 没有返回 OGF 要素");
  assert.equal(transitResponse.headers.get("x-ogf-transit-policy"), "snapshot-3h",
    "生产交通分片没有使用三小时缓存策略");
  const terrainManifestResponse = await fetch(`${baseUrl}/terrain-preload-manifest.json?verify=${encodeURIComponent(cacheKey)}`, {
    signal: AbortSignal.timeout(30000),
  });
  const terrainManifest = await terrainManifestResponse.json();
  assert.equal(terrainManifestResponse.status,200,"生产地形快照清单未返回 200");
  assert.equal(terrainManifest.schema,"open-small-mountains-v1","生产地形快照规则不一致");
  assert.equal(terrainManifest.classification,"mountain-height-field-v1","生产快照仍在使用旧高度场分类");
  assert.equal(terrainManifest.heightField?.model,"mapped-elevation-v1","生产快照缺少高程约束高度场");
  assert.equal(terrainManifest.heightField?.scope,"mountains-only","生产高度场范围不一致");
  assert.equal(terrainManifest.heightField?.flatland,"deferred","生产快照未保留平地高度暂缓规则");
  assert.ok(terrainManifest.coverage?.every((region) => region.complete)
    && terrainManifest.chunks?.length>0,"生产地形快照清单缺少完整覆盖");
  const terrainChunkMeta = terrainManifest.chunks.find(chunk=>chunk.surfaces>0);
  assert.ok(terrainChunkMeta,"生产地形清单没有山体分片");
  const terrainResponse = await fetch(`${baseUrl}/${String(terrainChunkMeta.url).replace(/^\.\//u,"")}`, {
    signal: AbortSignal.timeout(30000),
  });
  const terrain = await terrainResponse.json();
  assert.equal(terrainResponse.status,200,"生产地形分片未返回 200");
  assert.equal(terrainResponse.headers.get("content-encoding"),"gzip","生产地形分片必须正确声明压缩传输");
  assert.equal(terrain.generatedAt,terrainManifest.generatedAt,"生产地形分片与清单版本不一致");
  assert.ok(terrain.features?.some((feature) => feature.properties?.reliefRole === "surface"),
    "生产地形分片没有山体面");

  return {
    status: "passed",
    url: baseUrl,
    release: release.releaseVersion,
    administrativeRelations: administrative.elements.filter(e=>e.type==="relation").length,
    administrativeSourceTime: administrative.osm3s.timestamp_osm_base,
    personalAuth: "PBKDF2/D1",
    sharedFeatureInfo: "D1/public-read",
    sharedDatasets: "D1/public-read-and-analysis",
    buildingElements: building.elements.length,
    buildingCache: buildingResponse.headers.get("x-ogf-building-cache"),
    liveBasemapElements: basemap.elements.length,
    liveBasemapCache: basemapResponse.headers.get("x-ogf-basemap-cache"),
    transitElements: transit.elements.length,
    transitCache: transitResponse.headers.get("x-ogf-transit-cache"),
    terrainFeatures: terrain.features.length,
    terrainNeighborFeatures: terrain.features.filter(feature => feature.properties?.reliefNeighbor === 1).length,
    terrainGeneratedAt: terrain.generatedAt,
    terrainHeightModel: terrainManifest.heightField.model,
    terrainElevationObservations: terrainManifest.heightField.mountainObservations,
  };
}

let lastError;
for (let attempt = 1; attempt <= attempts; attempt += 1) {
  try {
    console.log(JSON.stringify(await verify(), null, 2));
    process.exit(0);
  } catch (error) {
    lastError = error;
    if (attempt < attempts) await wait(delayMs);
  }
}
throw lastError;
