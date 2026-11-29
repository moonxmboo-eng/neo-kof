import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createPracticeRelay } from './relay.mjs';

const path = '/api/practice/benchmark';
function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

async function fixture(t, handler, config = {}) {
  const upstream = createServer(async (req, res) => {
    if (req.url === '/api/practice/status') return send(res, 200, { practice: true });
    if (req.url === '/api/practice/limits') return send(res, 200, { deterministicMatches: 16384 });
    const buffers = [];
    for await (const chunk of req) buffers.push(chunk);
    return handler(JSON.parse(Buffer.concat(buffers)), res);
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const relay = createPracticeRelay({ upstreamPort: upstream.address().port, maxInFlight: 1, ...config });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  t.after(() => {
    relay.close();
    relay.closeAllConnections();
    upstream.close();
    upstream.closeAllConnections();
  });
  const base = 'http://127.0.0.1:' + relay.address().port;
  return {
    get: route => fetch(base + route),
    queue: async () => (await fetch(base + '/api/practice/queue')).json(),
    post: (id, init = {}) => fetch(base + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }), ...init,
    }),
  };
}

async function waitFor(get, predicate) {
  const end = performance.now() + 4000;
  do {
    const value = await get();
    if (predicate(value)) return value;
    await delay(10);
  } while (performance.now() < end);
  assert.fail('expected condition did not settle');
}

test('four upstream slots serve eight simultaneous requests with their individual reports', { timeout: 6000 }, async t => {
  let active = 0, peak = 0;
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const observed = [];
  const api = await fixture(t, async ({ id }, res) => {
    active++;
    peak = Math.max(peak, active);
    observed.push(id);
    await hold;
    active--;
    send(res, 200, { status: 'referee-practice', report: { id } });
  }, { maxInFlight: 4 });
  const repliesPromise = Promise.all(Array.from({ length: 8 }, (_, i) => api.post(i)));
  try {
    await waitFor(api.queue, q => q.active === 4 && q.pending === 4);
  } finally { release(); }
  const replies = await repliesPromise;
  assert.deepEqual(replies.map(r => r.status), Array(8).fill(200));
  assert.deepEqual(await Promise.all(replies.map(async r => (await r.json()).report.id)), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(peak, 4);
  assert.equal(new Set(observed).size, 8);
  assert.equal((await api.queue()).completed, 8);
  assert.deepEqual(await (await api.get('/api/practice/status')).json(), { practice: true });
  assert.deepEqual(await (await api.get('/api/practice/limits')).json(), { deterministicMatches: 16384 });
});

test('retries explicit upstream admission failures and honors Retry-After', async t => {
  const times = [];
  const api = await fixture(t, ({ id }, res) => {
    if (id === 'validation') return send(res, 422, { error: '脚本编译失败' });
    if (id === 'unknown-429') return send(res, 429, { error: '其他错误' });
    times.push(performance.now());
    if (times.length === 1) return send(res, 429, { error: '裁判正在计算其他练习' });
    if (times.length === 2) return send(res, 429, { error: '本分钟的练习额度已用完' }, { 'Retry-After': '1' });
    send(res, 200, { status: 'referee-practice', report: { id } });
  }, { busyPauseMs: 20, deadlineMs: 5000 });
  assert.equal((await api.post('job')).status, 200);
  assert.equal(times.length, 3);
  assert.ok(times[2] - times[1] >= 980);
  assert.equal((await api.post('validation')).status, 422);
  assert.equal((await api.post('unknown-429')).status, 429);
  assert.equal((await api.queue()).retried, 2);
});

test('reduces concurrency when an older judge accepts only one job at a time', async t => {
  let online = false;
  const completed = [];
  const api = await fixture(t, async ({ id }, res) => {
    if (online) return send(res, 429, { error: '裁判正在计算其他练习' });
    online = true;
    await delay(50);
    online = false;
    completed.push(id);
    send(res, 200, { status: 'referee-practice', report: { id } });
  }, { maxInFlight: 4, busyPauseMs: 15, deadlineMs: 5000 });
  const replies = await Promise.all(Array.from({ length: 6 }, (_, i) => api.post(i)));
  assert.deepEqual(replies.map(r => r.status), Array(6).fill(200));
  assert.deepEqual(completed.toSorted((a, b) => a - b), [0, 1, 2, 3, 4, 5]);
  const queue = await api.queue();
  assert.equal(queue.workingLimit, 1);
  assert.ok(queue.retried > 0);
});

test('reclaims the waiting slot on disconnect and enforces bounded capacity', async t => {
  let entered;
  const firstArrived = new Promise(resolve => { entered = resolve; });
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const observed = [];
  const api = await fixture(t, async ({ id }, res) => {
    observed.push(id);
    if (id === 'first') {
      entered();
      await hold;
    }
    send(res, 200, { status: 'referee-practice', report: { id } });
  }, { maxPending: 1 });
  const first = api.post('first');
  await firstArrived;
  const controller = new AbortController();
  const queued = api.post('cancelled', { signal: controller.signal });
  const queuedFailed = assert.rejects(queued, { name: 'AbortError' });
  await waitFor(api.queue, q => q.pending === 1);
  const overflow = await api.post('overflow');
  assert.equal(overflow.status, 503);
  assert.equal(overflow.headers.get('retry-after'), '2');
  controller.abort();
  await queuedFailed;
  assert.equal((await waitFor(api.queue, q => q.pending === 0)).cancelled, 1);
  release();
  assert.equal((await first).status, 200);
  assert.equal((await api.post('last')).status, 200);
  assert.deepEqual(observed, ['first', 'last']);
});

test('times out stalled in-flight work and admits the next request', async t => {
  const api = await fixture(t, ({ id }, res) => {
    if (id === 'stalled') return;
    send(res, 200, { status: 'referee-practice', report: { id } });
  }, { deadlineMs: 250 });
  assert.equal((await api.post('stalled')).status, 504);
  assert.equal((await api.post('next')).status, 200);
  assert.equal((await api.queue()).timedOut, 1);
});

test('rejects cross-site and non-JSON requests before contacting the judge', async t => {
  let calls = 0;
  const api = await fixture(t, (_request, res) => { calls++; send(res, 500, {}); });
  assert.equal((await api.post('bad origin', { headers: { 'Content-Type': 'application/json', Origin: 'http://fake.invalid' } })).status, 403);
  assert.equal((await api.post('bad JSON', { body: '{' })).status, 400);
  assert.equal((await api.post('unsupported', { headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await api.post('large', { body: JSON.stringify({ padding: 'a'.repeat(196608) }) })).status, 413);
  assert.equal(calls, 0);
});
