// Maintainer CLI: dispatch the existing verified production update, never upload local data.
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repository = '1159312243h-gif/ogf-huayu_map';
const apiRoot = `https://api.github.com/repos/${repository}`;
const webRoot = `https://github.com/${repository}`;
const workflow = 'data-refresh.yml';
const catalogs = 'brand-refresh.yml';
const activeStates = ['in_progress', 'queued', 'waiting', 'pending', 'requested'];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const runUrl = id => `${webRoot}/actions/runs/${id}`;

export function parseOptions(args) {
  const options = { wait: true, status: false, timeoutMinutes: 240 };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--status') { options.status = true; options.wait = false; }
    else if (arg === '--wait') options.wait = true;
    else if (arg === '--no-wait') options.wait = false;
    else if (arg === '--run' || arg === '--timeout-minutes') {
      const value = Number(args[++i]);
      if (!Number.isSafeInteger(value) || value <= 0 || (arg === '--timeout-minutes' && value > 720)) {
        throw Error(`${arg} 需要正整数${arg === '--timeout-minutes' ? '，最多720分钟' : ''}`);
      }
      if (arg === '--run') { options.runId = value; options.status = true; }
      else options.timeoutMinutes = value;
    } else throw Error(`未知参数；请使用 --help 查看用法`);
  }
  return options;
}

export function resolveToken({ environment = process.env, execute = spawnSync, cwd = process.cwd() } = {}) {
  const supplied = environment.GH_TOKEN || environment.GITHUB_TOKEN;
  if (supplied?.trim()) return supplied.trim();
  // No shell, no credential arguments or token files. Suppress interactive GCM prompts.
  const commandOptions = { cwd, encoding: 'utf8', windowsHide: true, timeout: 30000,
    env: { ...environment, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' }, maxBuffer: 1024 * 1024 };
  const gh = execute('gh', ['auth', 'token', '--hostname', 'github.com'], commandOptions);
  if (gh.status === 0 && gh.stdout?.trim()) return gh.stdout.trim();
  for (const scoped of [true, false]) {
    const git = execute('git', [...(scoped ? ['-c', 'credential.useHttpPath=true'] : []), 'credential', 'fill'], {
      ...commandOptions, input: `protocol=https\nhost=github.com\n${scoped ? `path=${repository}.git\n` : ''}\n`,
    });
    const saved = git.status === 0 && git.stdout?.split(/\r?\n/u).find(line => line.startsWith('password='))?.slice(9);
    if (saved) return saved;
  }
  throw Error('未找到 GitHub 登录凭据。请先使用 gh auth login 登录有权限的账号，或按 docs/ONLINE_DATA_UPDATE_ZH.md 配置 GH_TOKEN；不要把令牌写入脚本。');
}

export function createApi(token, { fetcher = fetch, wait = sleep } = {}) {
  return async function api(route, method = 'GET', body) {
    if (!route.startsWith('/actions/') || !['GET', 'POST'].includes(method)
      || (method === 'POST' && route !== `/actions/workflows/${workflow}/dispatches`)) throw Error('拒绝非更新任务操作');
    for (let attempt = 0; attempt < 3; attempt++) {
      let response;
      try {
        response = await fetcher(apiRoot + route, { method, redirect: 'error', signal: AbortSignal.timeout(30000),
          headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
          body: body === undefined ? undefined : JSON.stringify(body) });
      } catch {
        if (method === 'GET' && attempt < 2) { await wait(1000 * (attempt + 1)); continue; }
        throw Error(method === 'POST'
          ? '触发请求的响应未确认，任务可能已启动；为防重复未再次发送。请运行 --status 或查看 Actions。'
          : '无法读取 GitHub 任务状态；已有云端任务不受影响，请稍后使用 --status 检查。');
      }
      if (method === 'GET' && [429, 500, 502, 503, 504].includes(response.status) && attempt < 2) {
        await response.body?.cancel();
        const retry = Number(response.headers.get('retry-after'));
        if (retry > 30) throw Error('GitHub 限流，请稍后使用 --status 检查。');
        await wait(Math.max(1000 * (attempt + 1), Number.isFinite(retry) ? retry * 1000 : 0)); continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        const hint = [401, 403, 404].includes(response.status)
          ? '请确认账号能访问仓库，令牌具有该仓库 Actions 读写权限，且工作流已启用。' : '请查看 GitHub Actions 后再尝试。';
        throw Error(`GitHub ${method} HTTP ${response.status}。${hint}`);
      }
      if (method === 'POST') {
        if (response.status !== 204) throw Error('未收到预期的派发确认；请先使用 --status 检查，勿重复触发。');
        return null;
      }
      try { return await response.json(); }
      catch { throw Error('GitHub 返回了不完整的状态数据，不能判定更新成功。'); }
    }
  };
}

function validateRun(run, expectedWorkflow = workflow) {
  if (!run || !Number.isSafeInteger(run.id) || run.id <= 0 || run.head_branch !== 'main'
    || run.path !== `.github/workflows/${expectedWorkflow}` || !['completed', ...activeStates].includes(run.status)
    || !Number.isFinite(Date.parse(run.created_at))) throw Error('GitHub 返回的任务身份或状态不完整，停止操作。');
  return run;
}

async function history(api, name, wait) {
  const prefix = `/actions/workflows/${name}/runs?branch=main&per_page=100`;
  const active = [];
  for (const status of activeStates) {
    let packet;
    for (let attempt = 0; attempt < 3; attempt++) {
      packet = await api(`${prefix}&status=${status}`);
      if (!Number.isSafeInteger(packet.total_count) || packet.total_count < 0 || !Array.isArray(packet.workflow_runs)) {
        throw Error('GitHub 活动任务列表不完整，未触发新更新。');
      }
      if (packet.total_count === packet.workflow_runs.length) break;
      if (attempt === 2) throw Error('GitHub 活动任务列表被截断，未触发新更新。');
      await wait(1000 * (attempt + 1));
    }
    for (const run of packet.workflow_runs) {
      validateRun(run, name);
      // A run can finish while the filtered list is being read: do not dispatch on uncertain state.
      if (run.status !== status) throw Error('GitHub 任务状态正在变化，请重新运行检查。');
      active.push(run);
    }
  }
  const recent = await api(`/actions/workflows/${name}/runs?branch=main&per_page=1`);
  if (!Number.isSafeInteger(recent.total_count) || recent.total_count < 0 || !Array.isArray(recent.workflow_runs)
    || recent.workflow_runs.length !== Math.min(recent.total_count, 1)) throw Error('GitHub 最新任务记录不完整。');
  if (recent.workflow_runs[0]) {
    const run = validateRun(recent.workflow_runs[0], name);
    if (activeStates.includes(run.status)) active.push(run);
  }
  return { active: [...new Map(active.map(run => [run.id, run])).values()], latest: recent.workflow_runs[0] };
}

export function assessRun(run, jobs) {
  validateRun(run);
  const refresh = jobs.find(job => job.name === 'refresh');
  const deploy = jobs.find(job => job.name === 'deploy');
  const failures = jobs.flatMap(job => (job.steps || []).filter(step => step.conclusion === 'failure')
    .map(step => `${job.name}: ${step.name}`));
  const common = { runId: run.id, runNumber: run.run_number, runUrl: runUrl(run.id), headSha: run.head_sha,
    workflowStatus: run.status, conclusion: run.conclusion, failures,
    jobs: jobs.map(job => ({ name: job.name, status: job.status, conclusion: job.conclusion,
      activeStep: job.steps?.find(step => step.status === 'in_progress')?.name || null })) };
  if (run.status !== 'completed') return { ...common, state: 'running', exitCode: 0,
    message: '线上更新尚未完成；任务链接可查看实时进度。' };
  if (run.conclusion !== 'success' || refresh?.conclusion !== 'success') return { ...common, state: 'failed', exitCode: 1,
    message: '全国更新未通过。已校验目录可能先行发布，但不能据此认定全国交通／地形已更新；请查看失败步骤和诊断产物。' };
  const steps = deploy?.steps || [];
  const deployed = deploy?.conclusion === 'success'
    && steps.some(step => /wrangler-action@/u.test(step.name) && step.conclusion === 'success')
    && steps.some(step => step.name === 'Verify production' && step.conclusion === 'success');
  return deployed ? { ...common, state: 'deployed', exitCode: 0,
    message: '本轮全国更新、Cloudflare 部署及生产核验均通过；具体源数据日期以任务报告为准。' }
    : { ...common, state: 'not-deployed', exitCode: 2,
      message: '数据流程已完成，但未确认本轮部署及生产核验。可能数据无变化，或部署凭据缺失／部署被跳过；请查看任务记录。' };
}

async function readRun(api, id) {
  const run = validateRun(await api(`/actions/runs/${id}`));
  const packet = await api(`/actions/runs/${id}/jobs?filter=latest&per_page=100`);
  if (!Number.isSafeInteger(packet.total_count) || !Array.isArray(packet.jobs) || packet.total_count !== packet.jobs.length
    || packet.jobs.some(job => job.run_id !== id || !Array.isArray(job.steps))) throw Error('GitHub 任务步骤不完整，不能确认发布结果。');
  return assessRun(run, packet.jobs);
}

export async function updateOnlineData(options, { api, now = Date.now, wait = sleep, log = console.log, pollMs = 30000 } = {}) {
  const deadline = now() + options.timeoutMinutes * 60000;
  const timeLeft = () => { if (now() >= deadline) throw Error('本机等待已到期；云端任务没有取消。请使用 --status 检查。'); };
  let runId = options.runId;
  if (!runId && options.status) {
    const packet = await api(`/actions/workflows/${workflow}/runs?branch=main&per_page=1`);
    if (!Number.isSafeInteger(packet.total_count) || packet.total_count < 1 || packet.workflow_runs?.length !== 1) {
      throw Error('未读到完整的最新全国更新记录。');
    }
    runId = validateRun(packet.workflow_runs[0]).id;
  }
  while (!runId) {
    timeLeft();
    const inspect = async () => Promise.all([history(api, workflow, wait), history(api, catalogs, wait)]);
    let [national, catalog] = await inspect();
    if (!national.active.length && !catalog.active.length) [national, catalog] = await inspect();
    if (national.active.length) {
      const run = national.active.sort((a, b) => activeStates.indexOf(a.status) - activeStates.indexOf(b.status) || a.id - b.id)[0];
      runId = run.id;
      log(`已有全国更新任务，复用它而不重复派发：${runUrl(runId)}`);
    } else if (catalog.active.length) {
      log(`目录更新正在占用同一更新锁：${runUrl(catalog.active[0].id)}`);
      if (!options.wait) return { state: 'catalogs-busy', exitCode: 2, runUrl: runUrl(catalog.active[0].id),
        message: '未派发全国更新；请等目录任务结束后重运行脚本。' };
      await wait(pollMs);
    } else {
      const previous = national.latest?.id || 0;
      const dispatchedAt = now();
      await api(`/actions/workflows/${workflow}/dispatches`, 'POST', { ref: 'main' });
      log('GitHub 已接受线上更新请求，正在取得任务编号；尚未完成构建或部署。');
      for (let attempt = 0; attempt < 24; attempt++) {
        timeLeft();
        const packet = await api(`/actions/workflows/${workflow}/runs?branch=main&event=workflow_dispatch&per_page=20`);
        if (!Number.isSafeInteger(packet.total_count) || !Array.isArray(packet.workflow_runs)
          || packet.workflow_runs.length !== Math.min(packet.total_count, 20)) throw Error('已派发，但任务列表不完整；请先使用 --status 检查。');
        const candidates = packet.workflow_runs.map(run => validateRun(run)).filter(run => run.id > previous
          && run.event === 'workflow_dispatch' && Date.parse(run.created_at) >= dispatchedAt - 60000);
        if (candidates.length > 1) throw Error('同时出现多个手动任务，不能确定本次编号；请查看 Actions，未重复派发。');
        if (candidates.length === 1) { runId = candidates[0].id; break; }
        await wait(5000);
      }
      if (!runId) throw Error(`请求已接受，但暂未查到任务编号；请运行 --status 或访问 ${webRoot}/actions/workflows/${workflow}。未再次派发。`);
    }
  }
  let previous;
  while (true) {
    timeLeft();
    const report = await readRun(api, runId);
    const signature = JSON.stringify([report.workflowStatus, report.conclusion, report.jobs]);
    if (signature !== previous) { log(`${report.runUrl}\n${report.message}`); for (const job of report.jobs) log(`  ${job.name}: ${job.activeStep || job.conclusion || job.status}`); previous = signature; }
    if (!options.wait || report.state !== 'running') return report;
    await wait(pollMs);
  }
}

const help = `华域地图：更新线上数据（Node.js 24 推荐）
  node scripts/update-online-data.mjs                 触发或复用全国更新，等待构建、部署与核验
  node scripts/update-online-data.mjs --no-wait       取得任务链接后返回
  node scripts/update-online-data.mjs --status        只查最新任务，不触发更新
  node scripts/update-online-data.mjs --status --wait 跟踪最新任务至结束
  node scripts/update-online-data.mjs --run 编号       跟踪指定全国任务，不触发更新
  --timeout-minutes 240                              本机最多等待分钟数（1–720）
范围：品牌／行政目录，以及交通、铁路、车站、机场、地形与配套资源。
沿用原 data-refresh.yml 的完整校验、失败保旧、提交和部署。不上传本地 site/，
不强制重建 OGF 官方底图，不修改共享用户数据库，不取消已有任务。
认证：GH_TOKEN / GITHUB_TOKEN、gh 登录或 Git 已保存的 GitHub 凭据。
说明：docs/ONLINE_DATA_UPDATE_ZH.md；Ctrl+C 只停止本机等待，云端继续。`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  let secrets;
  try {
    const options = parseOptions(process.argv.slice(2));
    if (options.help) console.log(help);
    else {
      secrets = resolveToken({ cwd: root });
      const result = await updateOnlineData(options, { api: createApi(secrets) });
      const report = { checkedAt: new Date().toISOString(), ...result };
      await fs.mkdir(path.join(root, '.data-update'), { recursive: true });
      await fs.writeFile(path.join(root, '.data-update/online-update-status.json'), JSON.stringify(report, null, 2) + '\n');
      for (const failure of report.failures || []) console.error(`失败步骤：${failure}`);
      if (!report.jobs) console.log(report.message);
      process.exitCode = report.exitCode;
    }
  } catch (error) {
    let message = String(error?.message || '更新操作失败');
    if (secrets) message = message.split(secrets).join('[REDACTED]');
    console.error(message);
    try {
      await fs.mkdir(path.join(root, '.data-update'), { recursive: true });
      await fs.writeFile(path.join(root, '.data-update/online-update-status.json'), JSON.stringify({
        checkedAt: new Date().toISOString(), state: 'error', exitCode: 1, message,
      }, null, 2) + '\n');
    } catch { /* A read-only checkout must not hide the original failure. */ }
    process.exitCode = 1;
  }
}
