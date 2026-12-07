import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import railwayRefresh from "./data-update/builders/refresh-railway-ways.cjs";
import transitCurrentSources from "./data-update/builders/verify-transit-current-sources.cjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const site = path.join(root, "site");
const stateRoot = path.join(root, ".data-update");
const builderSource = path.join(root, "scripts", "data-update", "builders");
export const datasetNames = [
  "transit-preload.json",
  "transit-relations.json",
  "railway-routing.json",
  "railway-connections.json",
  "station-access.json",
  "airports.json",
  "terrain-preload.json.gz",
];

export async function transitAcceptanceFingerprint(projectRoot = root) {
  const hash = createHash("sha256");
  for (const name of ["scripts/test-transit-display.mjs", "scripts/lib/transit-display-acceptance.mjs",
    "scripts/fixtures/transit-display-station-regression.json", "scripts/test-transit-atlas-options.mjs",
    "scripts/lib/transit-freight-acceptance.mjs", "scripts/fixtures/transit-freight-station-regression.json"]) {
    hash.update(name);
    hash.update(await fs.readFile(path.join(projectRoot, name)));
  }
  return hash.digest("hex");
}

function printHelp() {
  console.log(`华域地图统一数据更新

用法：
  npm run data:update          联网生成、校验、备份并替换全部静态数据
  npm run data:update:dry      联网生成和校验，但不替换 site/ 文件
  npm run data:update:resume   从最近一次失败的分块继续
  npm run data:update:check    不联网，只检查当前 site/ 数据
  node scripts/update-all-data.mjs --help

要求：Node.js 20 或更高版本。脚本不依赖浏览器、Codex 或任何大模型，
不会部署网站。地形与交通一起生成发布快照；建筑和近距底图由 Worker
按需读取 OGF，本命令只探测其共同数据源，不生成永久建筑瓦片。`);
}

function timestampId(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !["generatedAt", "checkedAt", "updatedAt"].includes(key))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, child]) => [key, stableValue(child)]));
}

export function semanticHash(value) {
  return createHash("sha256").update(JSON.stringify(stableValue(value))).digest("hex");
}

function validDate(value, label) {
  const time = Date.parse(String(value || ""));
  assert.ok(Number.isFinite(time), `${label} 缺少有效 generatedAt`);
  assert.ok(time <= Date.now() + 24 * 60 * 60 * 1000, `${label} 的 generatedAt 位于未来`);
}

function uniqueCount(values) {
  return new Set(values.map(String)).size;
}

function validateTransitPreload(payload, label) {
  validDate(payload.generatedAt, label);
  assert.ok(Array.isArray(payload.snapshots) && payload.snapshots.length >= 3, `${label} 快照不足`);
  assert.equal(uniqueCount(payload.snapshots.map((item) => item.id)), payload.snapshots.length, `${label} 快照 ID 重复`);
  const counts = {};
  for (const snapshot of payload.snapshots) {
    const network = snapshot.network;
    assert.ok(network?.format === 2, `${label}/${snapshot.id} 不是紧凑网络格式 2`);
    assert.ok(Array.isArray(network.routeTable) && network.routeTable.length, `${label}/${snapshot.id} 没有线路`);
    assert.ok(Array.isArray(network.lines) && network.lines.length, `${label}/${snapshot.id} 没有线路几何`);
    assert.ok(Array.isArray(network.stops) && network.stops.length, `${label}/${snapshot.id} 没有站点`);
    assert.equal(uniqueCount(network.lines.map((line) => line[0])), network.lines.length,
      `${label}/${snapshot.id} 线路几何 ID 重复`);
    assert.equal(uniqueCount(network.stops.map((stop) => stop[0])), network.stops.length,
      `${label}/${snapshot.id} 站点 ID 重复`);
    for (const line of network.lines) {
      assert.ok(Array.isArray(line[1]) && line[1].length >= 2, `${label}/${snapshot.id} 存在空线路几何`);
      assert.ok((line[2] || []).every((index) => Number.isInteger(index) && index >= 0 && network.routeTable[index]),
        `${label}/${snapshot.id} 存在线路索引越界`);
    }
    for (const stop of network.stops) {
      assert.ok(Number.isFinite(stop[1]) && Number.isFinite(stop[2]), `${label}/${snapshot.id} 存在无效站点坐标`);
      assert.ok([...(stop[8] || []), ...(stop[11] || [])].every((index) =>
        Number.isInteger(index) && index >= 0 && network.routeTable[index]),
      `${label}/${snapshot.id} 站点 ${stop[5] || stop[0]} 存在导航或显示线路索引越界`);
    }
    if (network.displayStops !== undefined) {
      assert.ok(Array.isArray(network.displayStops) && network.displayStops.length,
        `${label}/${snapshot.id} 缺少独立站体显示来源`);
      assert.equal(uniqueCount(network.displayStops.map((stop) => stop[0])), network.displayStops.length,
        `${label}/${snapshot.id} 显示来源 ID 重复`);
      for (const stop of network.displayStops) {
        assert.ok(Number.isFinite(stop[1]) && Number.isFinite(stop[2]), `${label}/${snapshot.id} 显示来源坐标无效`);
        assert.ok([...(stop[8] || []), ...(stop[11] || [])].every((index) =>
          Number.isInteger(index) && index >= 0 && network.routeTable[index]),
          `${label}/${snapshot.id} 显示线路索引越界`);
        assert.ok(!stop[14] || ["metro", "tram", "railway", "bus"].includes(stop[14]),
          `${label}/${snapshot.id} 显示站点系统无效`);
        assert.ok(!stop[15] || (Array.isArray(stop[15])
          && stop[15].every((system) => ["metro", "tram", "railway", "bus"].includes(system))),
          `${label}/${snapshot.id} 共享站体系统无效`);
      }
    }
    counts[snapshot.id] = {
      routes: network.routeTable.length,
      lines: network.lines.length,
      stops: network.stops.length,
    };
  }
  return counts;
}

function validateTransitRelations(payload, label) {
  validDate(payload.generatedAt, label);
  assert.ok(Array.isArray(payload.snapshots) && payload.snapshots.length >= 3, `${label} 快照不足`);
  const counts = {};
  for (const snapshot of payload.snapshots) {
    assert.ok(Array.isArray(snapshot.elements) && snapshot.elements.length, `${label}/${snapshot.id} 没有要素`);
    const keys = snapshot.elements.map((item) => `${item.type}:${item.id}`);
    assert.equal(uniqueCount(keys), keys.length, `${label}/${snapshot.id} 存在重复 OGF 要素`);
    counts[snapshot.id] = { elements: snapshot.elements.length };
  }
  return counts;
}

function validateRailwayRouting(payload, label) {
  validDate(payload.generatedAt, label);
  assert.equal(payload.format, 1, `${label} 格式错误`);
  assert.ok(Array.isArray(payload.ways) && payload.ways.length >= 8000, `${label} 铁路段不足`);
  assert.ok(Array.isArray(payload.stations) && payload.stations.length, `${label} 没有车站`);
  assert.equal(uniqueCount(payload.ways.map((way) => way[0])), payload.ways.length, `${label} 铁路段 ID 重复`);
  for (const way of payload.ways) {
    assert.ok(Array.isArray(way[1]) && Array.isArray(way[2]) && way[1].length === way[2].length
      && way[2].length >= 2, `${label} 存在不完整铁路几何`);
  }
  assert.ok(payload.coverage?.complete !== false, `${label} 声明铁路覆盖不完整`);
  return { ways: payload.ways.length, stations: payload.stations.length };
}

function validateRailwayConnections(payload, label) {
  validDate(payload.generatedAt, label);
  assert.equal(payload.format, 1, `${label} 格式错误`);
  assert.ok(Array.isArray(payload.ways), `${label} 缺少补充铁路段`);
  assert.ok(Array.isArray(payload.links), `${label} 缺少推定连接数组`);
  return { ways: payload.ways.length, links: payload.links.length };
}

function validateStationAccess(payload, label) {
  validDate(payload.generatedAt, label);
  assert.equal(payload.format, 1, `${label} 格式错误`);
  assert.ok(Array.isArray(payload.elements) && payload.elements.length, `${label} 没有站口数据`);
  const keys = payload.elements.map((item) => `${item.type}:${item.id}`);
  assert.equal(uniqueCount(keys), keys.length, `${label} 存在重复要素`);
  return { elements: payload.elements.length };
}

function validateAirports(payload, label) {
  validDate(payload.generatedAt, label);
  assert.ok(Array.isArray(payload.airports) && payload.airports.length, `${label} 没有机场`);
  assert.equal(uniqueCount(payload.airports.map((item) => item.id)), payload.airports.length, `${label} 机场 ID 重复`);
  for (const airport of payload.airports) {
    assert.ok(airport.name && Number.isFinite(airport.lat) && Number.isFinite(airport.lon), `${label} 存在无效机场`);
  }
  return { airports: payload.airports.length };
}

function validateTerrainPreload(payload, label) {
  validDate(payload.generatedAt, label);
  assert.equal(payload.format, 1, `${label} 格式错误`);
  assert.equal(payload.schema, "open-small-mountains-v1", `${label} 山体规则版本错误`);
  assert.ok(Array.isArray(payload.coverage) && payload.coverage.length >= 3
    && payload.coverage.every((region) => region.complete === true
      && Array.isArray(region.bounds) && region.bounds.length === 2
      && region.bounds.every((corner) => Array.isArray(corner) && corner.length === 2
        && corner.every(Number.isFinite))), `${label} 覆盖不完整`);
  assert.ok(Array.isArray(payload.features) && payload.features.length > 0, `${label} 没有山体`);
  assert.equal(uniqueCount(payload.features.map((feature) => feature.id)), payload.features.length,
    `${label} 要素 ID 重复`);
  let surfaces = 0;
  const elevationObservations = new Set();
  const validCoordinates = (coordinates) => Array.isArray(coordinates) && coordinates.length > 0
    && (typeof coordinates[0] === "number" ? coordinates.length === 2 && coordinates.every(Number.isFinite)
      : coordinates.every(validCoordinates));
  for (const feature of payload.features) {
    assert.ok(feature.type === "Feature" && feature.id && feature.geometry
      && validCoordinates(feature.geometry.coordinates), `${label} 无效要素`);
    if (feature.properties?.reliefRole === "surface") {
      surfaces++;
      assert.ok(["Polygon", "MultiPolygon"].includes(feature.geometry.type)
        && Number.isFinite(feature.properties.reliefArea) && feature.properties.reliefArea > 0
        && Number.isFinite(feature.properties.reliefHeight) && feature.properties.reliefHeight > 0,
        `${label} 山体参数错误`);
      if (feature.properties.reliefSamples !== undefined) {
        const samples = JSON.parse(feature.properties.reliefSamples);
        assert.ok(Array.isArray(samples) && samples.every(sample => Array.isArray(sample.coordinates)
          && sample.coordinates.length === 2 && sample.coordinates.every(Number.isFinite)
          && Number.isFinite(sample.elevation) && sample.elevation >= -500 && sample.elevation <= 12000),
          `${label} 高程约束损坏`);
        samples.forEach(sample => elevationObservations.add(sample.id || JSON.stringify(sample.coordinates)));
      }
    } else if (feature.properties?.terrainContext === 1) assert.ok(
      ["water", "building", "garden"].includes(feature.properties.materialOcclusion)
      && ["water", "waterway", "terrain-context"].includes(feature.properties.renderKind)
      && ["Polygon", "MultiPolygon", "LineString", "MultiLineString"].includes(feature.geometry.type),
      `${label} 山上要素参数错误`);
    else assert.ok(feature.properties?.renderKind === "important-label"
      && feature.geometry.type === "Point" && ["mountain", "peak"].includes(feature.properties.featureClass),
      `${label} 非地形要素`);
  }
  assert.ok(surfaces > 0, `${label} 没有山体面`);
  return {surfaces, features: payload.features.length, regions: payload.coverage.length, elevationObservations: elevationObservations.size};
}

const validators = {
  "transit-preload.json": validateTransitPreload,
  "transit-relations.json": validateTransitRelations,
  "railway-routing.json": validateRailwayRouting,
  "railway-connections.json": validateRailwayConnections,
  "station-access.json": validateStationAccess,
  "airports.json": validateAirports,
  "terrain-preload.json.gz": validateTerrainPreload,
};

export function validateDataset(name, payload) {
  const validator = validators[name];
  assert.ok(validator, `没有 ${name} 的校验器`);
  return validator(payload, name);
}

export async function readDatasetFile(filename) {
  const body = await fs.readFile(filename);
  assert.ok(body.length > 20, `${path.basename(filename)} 文件为空`);
  return JSON.parse((filename.endsWith(".gz") ? gunzipSync(body) : body).toString("utf8"));
}

async function loadDatasets(directory) {
  const datasets = {};
  for (const name of datasetNames) {
    datasets[name] = await readDatasetFile(path.join(directory, name));
  }
  return datasets;
}

export function compareCounts(candidate, baseline, minimumRatio, label) {
  for (const [key, baselineValue] of Object.entries(baseline)) {
    const candidateValue = candidate[key];
    if (typeof baselineValue === "number") {
      assert.ok(Number.isFinite(candidateValue), `${label}/${key} 缺少计数`);
      assert.ok(candidateValue >= Math.floor(baselineValue * minimumRatio),
        `${label}/${key} 从 ${baselineValue} 降至 ${candidateValue}，超过安全阈值`);
    } else {
      assert.ok(candidateValue, `${label} 缺少基线分组 ${key}`);
      compareCounts(candidateValue, baselineValue, minimumRatio, `${label}/${key}`);
    }
  }
}

export function validateAll(candidateDatasets, baselineDatasets = null) {
  transitCurrentSources.assertReconciled(candidateDatasets["transit-preload.json"], candidateDatasets["transit-relations.json"]);
  const counts = {};
  for (const name of datasetNames) counts[name] = validateDataset(name, candidateDatasets[name]);
  const routing = candidateDatasets["railway-routing.json"];
  const supplement = candidateDatasets["railway-connections.json"];
  if (supplement.routingGeneratedAt) assert.equal(supplement.routingGeneratedAt, routing.generatedAt,
    "铁路基础设施与补充几何必须来自同代构建");
  const removedRailIds = new Set((routing.coverage?.baselineVerification?.removed || []).map(item => item.id));
  assert.ok(![...routing.ways, ...supplement.ways].some(way => removedRailIds.has(way[0])),
    "已由当前源确认移除的铁路不能被补充包重新加入");
  if (baselineDatasets) {
    railwayRefresh.assertBaselineRetention(
      new Set(baselineDatasets["railway-routing.json"].ways.map(way => way[0])),
      new Set(routing.ways.map(way => way[0])), routing.coverage?.baselineVerification);
    const baselineCounts = {};
    for (const name of datasetNames) baselineCounts[name] = validateDataset(name, baselineDatasets[name]);
    const thresholds = {
      "transit-preload.json": 0.65,
      "transit-relations.json": 0.55,
      "railway-routing.json": 0.75,
      "station-access.json": 0.55,
      "airports.json": 0.55,
      "terrain-preload.json.gz": 0.65,
    };
    for (const name of datasetNames.filter((item) => item !== "railway-connections.json")) {
      compareCounts(counts[name], baselineCounts[name], thresholds[name], name);
    }
    compareCounts(
      { links: counts["railway-connections.json"].links },
      { links: baselineCounts["railway-connections.json"].links },
      0.5,
      "railway-connections.json",
    );
    const candidateRailIds = new Set([
      ...candidateDatasets["railway-routing.json"].ways,
      ...candidateDatasets["railway-connections.json"].ways,
    ].map((way) => String(way[0])));
    const baselineSupplementIds = baselineDatasets["railway-connections.json"].ways.map((way) => String(way[0]));
    const retainedSupplementIds = baselineSupplementIds.filter((id) => candidateRailIds.has(id));
    assert.ok(retainedSupplementIds.length >= Math.floor(baselineSupplementIds.length * 0.8),
      `铁路补充几何保留率过低：${retainedSupplementIds.length}/${baselineSupplementIds.length}`);
  }
  return counts;
}

async function copyDatasets(source, destination) {
  await fs.mkdir(destination, { recursive: true });
  for (const name of datasetNames) await fs.copyFile(path.join(source, name), path.join(destination, name));
}

async function runCommand(label, command, args, cwd, logDirectory) {
  const logPath = path.join(logDirectory, `${label}.log`);
  await fs.mkdir(logDirectory, { recursive: true });
  const log = await fs.open(logPath, "w");
  console.log(`\n[${label}] ${command} ${args.join(" ")}`);
  const directLog = process.platform === "win32";
  await new Promise((resolve, reject) => {
    // Some Windows hosts deny new anonymous pipe handles. Direct file handles
    // preserve command diagnostics without requiring those pipes.
    const child = spawn(command, args, { cwd, env: { ...process.env, FORCE_COLOR: "0" }, windowsHide: true,
      stdio: directLog ? ["ignore", log.fd, log.fd] : ["ignore", "pipe", "pipe"] });
    const forward = (chunk, target) => {
      target.write(chunk);
      log.write(chunk).catch(() => {});
    };
    if (!directLog) {
      child.stdout.on("data", (chunk) => forward(chunk, process.stdout));
      child.stderr.on("data", (chunk) => forward(chunk, process.stderr));
    }
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`${label} 失败，退出码 ${code}`)));
  }).finally(async () => {
    await log.close();
    if (directLog) process.stdout.write(await fs.readFile(logPath, "utf8"));
  });
}

function step(name, ...args) {
  return { name, script: name, args };
}

function isBuilderInput(name) {
  return name.endsWith(".cjs") || name === "huaxia-country-boundary.json";
}

async function seedTransitRelations(stagedSite) {
  const preload = JSON.parse(await fs.readFile(path.join(stagedSite, "transit-preload.json"), "utf8"));
  const relations = {
    generatedAt: preload.generatedAt,
    snapshots: preload.snapshots.map(({ id, label, bounds, elements }) => ({ id, label, bounds, elements })),
  };
  await fs.writeFile(path.join(stagedSite, "transit-relations.json"), JSON.stringify(relations));
}

async function prepareRun(runDirectory) {
  const stagedSite = path.join(runDirectory, "outputs", "ogf-atlas");
  const work = path.join(runDirectory, "work");
  const baseline = path.join(runDirectory, "baseline");
  await fs.mkdir(path.dirname(stagedSite), { recursive: true });
  await fs.cp(site, stagedSite, { recursive: true });
  await fs.cp(builderSource, work, { recursive: true });
  await copyDatasets(site, baseline);
  await fs.copyFile(path.join(root, "release", "SHA256.txt"), path.join(baseline, "SHA256.txt"));

  const publishedBaseline = path.join(work, "history-feeder-compare", "ogf-atlas-v2.1.5-2026-09-19");
  const publicTransitBaseline = path.join(work, "preload-refresh-v3036-baseline");
  await fs.mkdir(publishedBaseline, { recursive: true });
  await fs.mkdir(publicTransitBaseline, { recursive: true });
  for (const name of ["transit-preload.json", "railway-routing.json", "railway-connections.json"]) {
    await fs.copyFile(path.join(site, name), path.join(publishedBaseline, name));
  }
  await fs.copyFile(path.join(site, "transit-preload.json"), path.join(publicTransitBaseline, "transit-preload.json"));
  return { stagedSite, work, baseline };
}

export async function refreshCandidateProgram(stagedSite, sourceSite = site) {
  const manifest = JSON.parse(await fs.readFile(path.join(sourceSite,"desktop-assets.json"),"utf8"));
  assert.ok(Array.isArray(manifest.files), "Missing public program manifest");
  const files = [...new Map([...manifest.files.filter(file => file.kind === "code"),
    {path:"_worker.js",kind:"code"}].map(file => [file.path,file])).values()].sort((a,b) => a.path.localeCompare(b.path));
  assert.ok(files.some(file => file.path === "app.js") && files.some(file => file.path === "_worker.js"), "Missing current candidate runtime");
  const fingerprint = createHash("sha256");
  for (const file of files) {
    assert.ok(typeof file.path === "string" && !path.isAbsolute(file.path) && !/[\\:]/u.test(file.path) && !file.path.split("/").includes(".."), "Unsafe program path");
    const source = path.join(sourceSite,file.path), target = path.join(stagedSite,file.path);
    const bytes = await fs.readFile(source);
    fingerprint.update(file.path); fingerprint.update(bytes);
    await fs.mkdir(path.dirname(target),{recursive:true});
    await fs.writeFile(target,bytes);
  }
  return fingerprint.digest("hex");
}

async function buildCandidate(runDirectory, stagedSite, resume = false) {
  const programFingerprint = await refreshCandidateProgram(stagedSite);
  const logDirectory = path.join(runDirectory, "logs");
  const stepDirectory = path.join(runDirectory, "steps");
  await fs.mkdir(stepDirectory, { recursive: true });
  if (resume) {
    for (const name of (await fs.readdir(builderSource)).filter(isBuilderInput)) {
      await fs.copyFile(path.join(builderSource, name), path.join(runDirectory, "work", name));
    }
  }
  const pipelineHash = createHash("sha256");
  pipelineHash.update(programFingerprint);
  for (const name of (await fs.readdir(path.join(runDirectory, "work")))
    .filter(isBuilderInput).sort()) {
    pipelineHash.update(name);
    pipelineHash.update(await fs.readFile(path.join(runDirectory, "work", name)));
  }
  for (const name of ["app.js", "_worker.js"]) pipelineHash.update(await fs.readFile(path.join(stagedSite, name)));
  pipelineHash.update(await fs.readFile(fileURLToPath(import.meta.url)));
  pipelineHash.update(await fs.readFile(path.join(stagedSite, "app.js")));
  pipelineHash.update(await fs.readFile(path.join(stagedSite, "_worker.js")));
  const pipelineFingerprint = pipelineHash.digest("hex");
  const acceptanceFingerprint = createHash("sha256").update(pipelineFingerprint)
    .update(await transitAcceptanceFingerprint()).digest("hex");
  const runTask = async (name, action, stepFingerprint = pipelineFingerprint) => {
    const marker = path.join(stepDirectory, `${name}.done.json`);
    if (resume) {
      try {
        const state = JSON.parse(await fs.readFile(marker, "utf8"));
        if (state.pipelineFingerprint === stepFingerprint) {
          console.log(`\n[${name}] 已在本次运行中完成，跳过`);
          return;
        }
      } catch {}
    }
    await action();
    await fs.writeFile(marker, `${JSON.stringify({
      completedAt: new Date().toISOString(),
      pipelineFingerprint: stepFingerprint,
    })}\n`, "utf8");
  };
  const run = async ({ name, script, args }) => {
    const label = name.replace(/\.cjs$/u, "");
    await runTask(label, () => runCommand(
      label,
      process.execPath,
      [path.join("work", script), ...args],
      runDirectory,
      logDirectory,
    ));
  };

  await run(step("build-huaxia-transit-preload.cjs", ...(resume ? ["--resume"] : [])));
  await runTask("seed-transit-relations", () => seedTransitRelations(stagedSite));
  for (const item of [
    step("fetch-huaxia-full-railways-once.cjs"),
    step("fetch-huaxia-railway-ids-once.cjs", ...(resume ? ["--resume"] : [])),
    step("fetch-cardahe-rail-once.cjs", ...(resume ? ["--resume"] : [])),
    step("fetch-ar925-longchuan-transit-once.cjs", ...(resume ? ["--resume"] : [])),
    step("build-cardahe-railway-snapshot.cjs"),
    step("build-ar925-longchuan-snapshot.cjs"),
    step("precompute-transit-preload-node.cjs"),
    step("reconcile-mainline-stations.cjs"),
    step("compact-transit-preload.cjs", "--write"),
    step("build-railway-routing.cjs", "--fetch-missing-once"),
    step("restore-v215-railway-stations.cjs"),
    step("repair-explicit-mainline-interchanges.cjs", "--write"),
    step("reconcile-compact-transit-stations.cjs"),
    step("package-public-transit-rail-infrastructure.cjs", "--write"),
    step("build-huaxia-airports.cjs", ...(resume ? ["--resume"] : [])),
    step("build-rail-connections.cjs"),
    step("enforce-transit-service-rules.cjs"),
    step("preserve-transit-display-stations.cjs"),
    step("verify-transit-current-sources.cjs"),
    step("build-station-access.cjs"),
  ]) await run(item);
  await runTask("validate-transit-route-indexes", async () => {
    validateDataset("transit-preload.json", await readDatasetFile(path.join(stagedSite, "transit-preload.json")));
  });
  await runTask("validate-transit-behavior", () => runCommand(
    "validate-transit-behavior", process.execPath,
    [path.join(root, "scripts", "test-transit-display.mjs"), path.join(stagedSite, "transit-preload.json")],
    root, logDirectory,
  ), acceptanceFingerprint);
  await runTask("validate-transit-atlas-behavior", () => runCommand(
    "validate-transit-atlas-behavior", process.execPath,
    [path.join(root, "scripts", "test-transit-atlas-options.mjs"), path.join(stagedSite, "transit-preload.json")],
    root, logDirectory,
  ), acceptanceFingerprint);
  await run(step("build-terrain-preload.cjs", ...(resume ? ["--resume"] : [])));
}

async function replaceDatasetsAtomically(candidateDirectory, runDirectory) {
  const moved = [];
  let committed = false;
  const suffix = timestampId();
  const terrainManifest = JSON.parse(await fs.readFile(path.join(candidateDirectory, "terrain-preload-manifest.json"), "utf8"));
  const terrainAssets = [...terrainManifest.chunks, ...(terrainManifest.renderBlocks || []),
    ...(terrainManifest.contextSnapshot ? [terrainManifest.contextSnapshot] : [])].map(entry =>
    String(entry.url).replace(/^\.\//u, ""));
  try {
    // Install immutable assets before swapping their manifest. Keeping old
    // content until verification also makes rollback restore a complete snapshot.
    for (const name of terrainAssets) {
      assert.match(name, /^terrain-(?:preload-chunks|render-cache)\/[a-z\d-]+\.json\.gz$/u);
      const target = path.join(site, name);
      await fs.mkdir(path.dirname(target), {recursive:true});
      await fs.copyFile(path.join(candidateDirectory, name), target);
    }
    for (const name of [...datasetNames, "terrain-preload-manifest.json"]) {
      const target = path.join(site, name);
      const next = path.join(site, `.${name}.${suffix}.next`);
      const previous = path.join(site, `.${name}.${suffix}.previous`);
      await fs.copyFile(path.join(candidateDirectory, name), next);
      await fs.rename(target, previous);
      try {
        await fs.rename(next, target);
      } catch (error) {
        await fs.rename(previous, target);
        throw error;
      }
      moved.push({ name, target, previous });
    }
    await runCommand("update-manifest", process.execPath, [path.join("scripts", "update-manifest.mjs")], root,
      path.join(runDirectory, "logs"));
    await runCommand("verify-package", process.execPath, [path.join("scripts", "verify-package.mjs")], root,
      path.join(runDirectory, "logs"));
    committed = true;
    await Promise.all(moved.map(({ previous }) => fs.rm(previous, { force: true })));
    const retained = new Set(terrainAssets);
    for (const directory of ["terrain-preload-chunks", "terrain-render-cache"]) {
      for (const name of await fs.readdir(path.join(site, directory))) {
        if (name.endsWith(".json.gz") && !retained.has(`${directory}/${name}`)) {
          await fs.unlink(path.join(site, directory, name));
        }
      }
    }
    // Pruning removes only obsolete content-addressed files, so update the
    // package inventory after the complete new snapshot has passed validation.
    await runCommand("update-manifest", process.execPath, [path.join("scripts", "update-manifest.mjs")], root,
      path.join(runDirectory, "logs"));
  } catch (error) {
    if (committed) throw error; // Cleanup failures must not roll back verified data after pruning old assets.
    for (const { target, previous } of moved.reverse()) {
      await fs.rm(target, { force: true });
      await fs.rename(previous, target);
    }
    await fs.copyFile(path.join(runDirectory, "baseline", "SHA256.txt"), path.join(root, "release", "SHA256.txt"));
    throw error;
  } finally {
    const entries = await fs.readdir(site);
    await Promise.all(entries.filter((name) => name.includes(`.${suffix}.next`))
      .map((name) => fs.rm(path.join(site, name), { force: true })));
  }
}

export {replaceDatasetsAtomically};

async function writeReport(runDirectory, report) {
  await fs.mkdir(runDirectory, { recursive: true });
  await fs.writeFile(path.join(runDirectory, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await fs.writeFile(path.join(stateRoot, "latest-report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

async function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has("--help") || args.has("-h")) return printHelp();
  for (const arg of args) assert.ok(["--dry-run", "--check", "--resume"].includes(arg), `未知参数：${arg}`);
  assert.ok(Number(process.versions.node.split(".")[0]) >= 20, "需要 Node.js 20 或更高版本");
  assert.ok(!(args.has("--dry-run") && args.has("--check")), "--dry-run 与 --check 不能同时使用");
  assert.ok(!(args.has("--resume") && (args.has("--dry-run") || args.has("--check"))),
    "--resume 会沿用失败运行的模式，不能再与 --dry-run 或 --check 组合");

  const startedAt = new Date();
  let previousReport = null;
  if (args.has("--resume")) {
    previousReport = JSON.parse(await fs.readFile(path.join(stateRoot, "latest-report.json"), "utf8"));
    assert.equal(previousReport.status, "failed", "最近一次运行不是失败状态，无需继续");
    assert.ok(["update", "dry-run"].includes(previousReport.mode), "最近一次失败不是数据构建运行");
  }
  const runId = `${args.has("--check") ? "check" : "run"}-${timestampId(startedAt)}`;
  const runDirectory = previousReport ? path.resolve(previousReport.runDirectory) : path.join(stateRoot, "runs", runId);
  const allowedRunsRoot = `${path.resolve(stateRoot, "runs")}${path.sep}`;
  assert.ok(`${runDirectory}${path.sep}`.startsWith(allowedRunsRoot), "恢复目录不在 .data-update/runs 内");
  await fs.mkdir(runDirectory, { recursive: true });
  const baselineDatasets = await loadDatasets(site);

  if (args.has("--check")) {
    const counts = validateAll(baselineDatasets);
    const report = {
      status: "passed",
      mode: "check",
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      counts,
      dynamicData: "建筑与近距底图由 Worker 按需读取 OGF，不需要生成静态文件",
    };
    await writeReport(runDirectory, report);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  let report;
  try {
    let stagedSite;
    if (previousReport) {
      stagedSite = path.join(runDirectory, "outputs", "ogf-atlas");
      await fs.cp(builderSource, path.join(runDirectory, "work"), { recursive: true, force: true });
      // Reclassify cached source geometry with the current published rules.
      for (const name of ["app.js", "_worker.js"]) await fs.copyFile(path.join(site, name), path.join(stagedSite, name));
      const originalBaseline = await loadDatasets(path.join(runDirectory, "baseline"));
      for (const name of datasetNames) {
        assert.equal(semanticHash(baselineDatasets[name]), semanticHash(originalBaseline[name]),
          `${name} 在失败后已改变，请开始一次新的更新，不要恢复旧候选`);
      }
    } else {
      ({ stagedSite } = await prepareRun(runDirectory));
    }
    await buildCandidate(runDirectory, stagedSite, Boolean(previousReport));
    const candidateDatasets = await loadDatasets(stagedSite);
    const counts = validateAll(candidateDatasets, baselineDatasets);
    const changedFiles = datasetNames.filter((name) =>
      semanticHash(candidateDatasets[name]) !== semanticHash(baselineDatasets[name])
      || (name === "terrain-preload.json.gz"
        && candidateDatasets[name].generatedAt !== baselineDatasets[name].generatedAt));
    const dryRun = previousReport ? previousReport.mode === "dry-run" : args.has("--dry-run");
    const backupDirectory = path.join(stateRoot, "backups", runId);

    if (!dryRun && changedFiles.length) {
      await copyDatasets(site, backupDirectory);
      await fs.copyFile(path.join(root, "release", "SHA256.txt"), path.join(backupDirectory, "SHA256.txt"));
      await replaceDatasetsAtomically(stagedSite, runDirectory);
    }

    report = {
      status: "passed",
      mode: dryRun ? "dry-run" : "update",
      startedAt: startedAt.toISOString(),
      resumedFrom: previousReport?.startedAt || null,
      completedAt: new Date().toISOString(),
      changedFiles,
      replaced: !dryRun && changedFiles.length > 0,
      counts,
      candidateDirectory: stagedSite,
      backupDirectory: !dryRun && changedFiles.length ? backupDirectory : null,
      preservedFiles: ["transit-services.json"],
      deployed: false,
      dynamicData: "建筑与近距底图使用同一 OGF 数据源按需更新，本次已通过联网构建验证数据源可用",
    };
    await writeReport(runDirectory, report);
    console.log(`\n统一数据更新完成：${dryRun ? "候选包已保留，未替换生产文件" : changedFiles.length ? "已安全替换数据文件" : "数据无语义变化，无需替换"}`);
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    report = {
      status: "failed",
      mode: previousReport?.mode || (args.has("--dry-run") ? "dry-run" : "update"),
      startedAt: startedAt.toISOString(),
      resumedFrom: previousReport?.startedAt || null,
      failedAt: new Date().toISOString(),
      error: error.stack || error.message,
      productionFilesPreserved: true,
      runDirectory,
      deployed: false,
    };
    await writeReport(runDirectory, report);
    throw error;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main().catch((error) => {
  console.error(`\n数据更新失败，site/ 原文件已保留：${error.message}`);
  process.exitCode = 1;
});
