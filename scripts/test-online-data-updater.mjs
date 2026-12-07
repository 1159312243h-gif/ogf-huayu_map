import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { assessRun, createApi, parseOptions, repository, resolveToken, updateOnlineData } from './update-online-data.mjs';

const epoch = Date.parse('2026-12-07T04:00:00Z');
const run = (extra = {}) => ({ id: 306, run_number: 306, head_branch: 'main', head_sha: 'abc',
  path: '.github/workflows/data-refresh.yml', created_at: new Date(epoch).toISOString(),
  status: 'completed', conclusion: 'success', event: 'workflow_dispatch', ...extra });
const job = (name, conclusion, steps = []) => ({ run_id: 306, name, conclusion, status: 'completed', steps });
const steps = [ { name: 'Run cloudflare/wrangler-action@v3', conclusion: 'success' },
  { name: 'Verify production', conclusion: 'success' } ];
const complete = [job('refresh', 'success'), job('deploy', 'success', steps)];
const opts = extra => ({ ...parseOptions([]), ...extra });
const status = async (r, jobs, options = {}) => updateOnlineData(opts({ status: true, wait: false, ...options }), {
  log() {}, now: () => epoch, api: async (route, method = 'GET') => {
    assert.equal(method, 'GET', 'status mode must not dispatch');
    if (route.includes('/workflows/')) return { total_count: 1, workflow_runs: [r] };
    if (route.includes('/jobs?')) return { total_count: jobs.length, jobs };
    return r;
  },
});

assert.equal(parseOptions(['--help']).help, true);
assert.equal(parseOptions(['--status']).wait, false);
assert.equal(parseOptions(['--status', '--wait']).wait, true);
assert.equal(parseOptions(['--run', '306']).status, true);
for (const args of [['--repo', 'evil/repo'], ['--token', 'secret'], ['--run', 'NaN'], ['--timeout-minutes', '0'], ['--timeout-minutes', '721']]) {
  assert.throws(() => parseOptions(args));
}
assert.equal(resolveToken({ environment: { GH_TOKEN: 'in-memory' }, execute() { assert.fail('must not read credentials when env provided'); } }), 'in-memory');
const credentials = [];
assert.equal(resolveToken({ environment: {}, execute(command, args, options) {
  credentials.push({ command, args, options });
  return command === 'gh' ? { status: 1 } : { status: 0, stdout: 'username=test\npassword=saved-secret\n' };
} }), 'saved-secret');
assert.equal(credentials[1].options.env.GIT_TERMINAL_PROMPT, '0');
assert.equal(credentials[1].options.env.GCM_INTERACTIVE, 'Never');
assert.ok(credentials[1].options.input.includes(`path=${repository}.git`));
assert.ok(credentials.every(c => !c.args.some(arg => arg.includes('secret'))));
let hostFallback = 0;
assert.equal(resolveToken({ environment: {}, execute(command, args, options) {
  if (command === 'gh' || options.input?.includes('path=')) return { status: 1 };
  hostFallback++; return { status: 0, stdout: 'password=host-secret\n' };
} }), 'host-secret');
assert.equal(hostFallback, 1, 'host-scoped GCM logins remain compatible');
assert.throws(() => resolveToken({ environment: {}, execute: () => ({ status: 1, stdout: 'private' }) }), /未找到 GitHub/u);

assert.equal((await status(run(), complete)).state, 'deployed');
assert.equal((await status(run({ status: 'in_progress', conclusion: null }), [])).state, 'running');
assert.equal(assessRun(run({ conclusion: 'failure' }), [job('refresh', 'failure'), complete[1]]).state, 'failed', 'early catalog deployment cannot mask national failure');
for (const jobs of [[], [complete[0]], [complete[0], job('deploy', 'skipped')], [complete[0], job('deploy', 'success')],
  [complete[0], job('deploy', 'success', [steps[0]])], [complete[0], job('deploy', 'success', [steps[1]])]]) {
  assert.notEqual(assessRun(run(), jobs).state, 'deployed', 'require actual deploy plus production verification');
}
assert.equal((await status(run(), [complete[0], job('deploy', 'skipped')])).exitCode, 2);
await assert.rejects(() => status(run({ head_branch: 'other' }), complete), /身份/u);
await assert.rejects(() => status(run(), [job('refresh', 'success'), { ...complete[1], run_id: 999 }]), /步骤不完整/u);
await assert.rejects(() => status(run({ conclusion: 'failure' }), [job('refresh', 'failure', [{ name: 'source check', conclusion: 'failure' }])])
  .then(report => { assert.deepEqual(report.failures, ['refresh: source check']); throw Error('asserted failure report'); }), /asserted failure report/u);

function cloud({ national = [], catalog = [], incomplete = false, dispatchFails = false, race = false } = {}) {
  let sent = 0, inspections = 0;
  return { get sent() { return sent; }, api: async (route, method = 'GET', body) => {
    if (method === 'POST') {
      sent++; assert.equal(route, '/actions/workflows/data-refresh.yml/dispatches'); assert.deepEqual(body, { ref: 'main' });
      if (dispatchFails) throw Error('dispatch response lost');
      return null;
    }
    if (route.includes('/jobs?')) return { total_count: complete.length, jobs: complete };
    if (/^\/actions\/runs\/\d+$/u.test(route)) return run({ status: national[0]?.status || 'completed' });
    if (route.includes('event=workflow_dispatch')) return { total_count: sent ? 1 : 0, workflow_runs: sent ? [run()] : [] };
    const name = route.includes('brand-refresh.yml') ? 'brand-refresh.yml' : 'data-refresh.yml';
    const list = name === 'brand-refresh.yml' ? catalog : national;
    if (route.includes('per_page=1') && !route.includes('per_page=100')) {
      inspections++;
      const latest = race && inspections > 2 && name === 'data-refresh.yml' ? run({ status: 'queued' }) : list[0];
      return { total_count: latest ? 1 : 0, workflow_runs: latest ? [latest] : [] };
    }
    const state = new URL('https://example.invalid' + route).searchParams.get('status');
    const filtered = list.filter(r => r.status === state);
    return { total_count: incomplete ? filtered.length + 1 : filtered.length, workflow_runs: filtered };
  } };
}
for (const state of ['in_progress', 'queued', 'waiting', 'pending', 'requested']) {
  const mock = cloud({ national: [run({ status: state })] });
  await updateOnlineData(opts({ wait: false }), { api: mock.api, log() {}, now: () => epoch });
  assert.equal(mock.sent, 0, `must reuse ${state}`);
}
const busy = cloud({ catalog: [run({ path: '.github/workflows/brand-refresh.yml', status: 'in_progress' })] });
assert.equal((await updateOnlineData(opts({ wait: false }), { api: busy.api, log() {}, now: () => epoch })).state, 'catalogs-busy');
assert.equal(busy.sent, 0, 'shared writer lock must not replace a pending run');
const manual = cloud();
assert.equal((await updateOnlineData(opts({ wait: false }), { api: manual.api, log() {}, now: () => epoch })).state, 'deployed');
assert.equal(manual.sent, 1);
const raced = cloud({ race: true });
await updateOnlineData(opts({ wait: false }), { api: raced.api, log() {}, now: () => epoch });
assert.equal(raced.sent, 0, 'recheck latest before dispatch');
const truncated = cloud({ incomplete: true });
await assert.rejects(() => updateOnlineData(opts({ wait: false }), { api: truncated.api, wait: async () => {}, log() {}, now: () => epoch }), /截断/u);
assert.equal(truncated.sent, 0);
const lost = cloud({ dispatchFails: true });
await assert.rejects(() => updateOnlineData(opts(), { api: lost.api, log() {}, now: () => epoch }), /dispatch response lost/u);
assert.equal(lost.sent, 1);
let clock = epoch;
const running = cloud({ national: [run({ status: 'in_progress' })] });
await assert.rejects(() => updateOnlineData(opts({ timeoutMinutes: 1 }), { api: running.api,
  log() {}, now: () => clock, wait: async ms => { clock += ms; } }), /云端任务没有取消/u);
assert.equal(running.sent, 0);

let sends = 0;
const api = createApi('fake-secret', { wait: async () => {}, fetcher: async (url, options) => {
  sends++; assert.ok(url.startsWith(`https://api.github.com/repos/${repository}/actions/`));
  assert.equal(options.redirect, 'error'); assert.equal(options.headers.Authorization, 'Bearer fake-secret');
  throw Error('fake-secret');
} });
await assert.rejects(() => api('/actions/workflows/data-refresh.yml/dispatches', 'POST', { ref: 'main' }), error =>
  /可能已启动/u.test(error.message) && !error.message.includes('fake-secret'));
assert.equal(sends, 1, 'never replay dispatch on transport failure');
await assert.rejects(() => api('/actions/runs/306/cancel', 'POST'), /拒绝/u);
for (const code of [401, 403, 404]) {
  let count = 0;
  const denied = createApi('secret', { fetcher: async () => { count++; return new Response('private', { status: code }); } });
  await assert.rejects(() => denied('/actions/runs/306'), new RegExp(`HTTP ${code}`));
  assert.equal(count, 1);
}
let reads = 0;
const retry = createApi('secret', { wait: async () => {}, fetcher: async () => ++reads === 1
  ? new Response('temporary', { status: 503 }) : Response.json({ ok: true }) });
assert.deepEqual(await retry('/actions/runs/306'), { ok: true });
assert.equal(reads, 2);
const noDeploy = await status(run(), [complete[0], job('deploy', 'success', [])]);
assert.equal(noDeploy.state, 'not-deployed');
for (const name of ['update-online-data.cmd', 'update-online-data.sh']) {
  const text = await fs.readFile(new URL(`../${name}`, import.meta.url), 'utf8');
  assert.ok(text.includes('scripts') && text.includes('update-online-data.mjs'));
  assert.ok(!text.includes('update-all-data.mjs'), 'online entry must not run local rebuild');
}
console.log('Online update CLI: dispatch/reuse, shared lock, auth, bounded reads, no POST replay, failure and deployment evidence passed.');
