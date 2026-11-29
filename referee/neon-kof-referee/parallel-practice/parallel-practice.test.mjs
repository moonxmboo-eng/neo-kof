import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createBenchmarkPool } from './benchmark-pool.mjs';
import { createPracticeServer } from './practice-service.mjs';

const workerURL = new URL('data:text/javascript,' + encodeURIComponent(String.raw`
  import { parentPort, threadId, workerData } from 'node:worker_threads';
  const { gate } = workerData.programs;
  parentPort.on('message', ({id, request}) => {
    const n = request.matches;
    if (n <= 2 || n === 91) {
      Atomics.store(gate, n, 1);
      Atomics.notify(gate, n);
      Atomics.wait(gate, n, 1, 5000);
    }
    if (n === 90) process.exit(2);
    if (n === 92) return parentPort.postMessage({id, error:'测试脚本错误'});
    parentPort.postMessage({id, report:{matches:n, threadId}});
  });
`));
const gateFor = () => new Int32Array(new SharedArrayBuffer(128 * Int32Array.BYTES_PER_ELEMENT));
const release = (gate, n) => { Atomics.store(gate, n, 2); Atomics.notify(gate, n); };
async function begun(gate, n) {
  for (let i = 0; i < 200; i++) {
    if (Atomics.load(gate, n) === 1) return;
    await delay(10);
  }
  assert.fail('worker did not start request ' + n);
}

const request = matches => ({matches});

test('two slots run in parallel, preserve FIFO and reuse threads', {timeout:7000}, async t => {
  const gate = gateFor();
  const pool = createBenchmarkPool({workerURL, programs:{gate}, size:2, queueLimit:2});
  t.after(() => pool.close());
  const a = pool.submit(request(1));
  const b = pool.submit(request(2));
  await Promise.all([begun(gate, 1), begun(gate, 2)]);
  const order = [];
  const record = result => { order.push(result.matches); return result; };
  const c = pool.submit(request(3)).then(record);
  const d = pool.submit(request(4)).then(record);
  assert.throws(() => pool.submit(request(5)), {status:429});
  release(gate, 1);
  const [first, third, fourth] = await Promise.all([a,c,d]);
  assert.equal(first.threadId,third.threadId);
  assert.equal(first.threadId,fourth.threadId);
  assert.deepEqual(order,[3,4]);
  release(gate, 2);
  assert.notEqual((await a).threadId,(await b).threadId);
});

test('abort, timeout, crash and shutdown settle work and restore capacity', {timeout:7000}, async t => {
  const gate = gateFor();
  const pool = createBenchmarkPool({workerURL, programs:{gate}, size:1, queueLimit:2, timeoutMs:800});
  t.after(() => pool.close());
  const active = new AbortController(), queued = new AbortController();
  const a = assert.rejects(pool.submit(request(1), {signal:active.signal}), /练习连接已关闭/);
  await begun(gate, 1);
  const b = assert.rejects(pool.submit(request(2), {signal:queued.signal}), /练习连接已关闭/);
  queued.abort();
  active.abort();
  await Promise.all([a,b]);
  const recovery = await pool.submit(request(5));
  assert.equal(Atomics.load(gate, 2), 0);
  await assert.rejects(pool.submit(request(90)), /练习进程/);
  assert.notEqual((await pool.submit(request(6))).threadId, recovery.threadId);
  await assert.rejects(pool.submit(request(91)), /练习计算超过时限/);
  assert.equal((await pool.submit(request(7))).matches, 7);
  const running = assert.rejects(pool.submit(request(1)), /裁判正在计算其他练习/);
  const waiting = assert.rejects(pool.submit(request(8)), /裁判正在计算其他练习/);
  await pool.close();
  await Promise.all([running, waiting]);
  assert.throws(() => pool.submit(request(9)), {status:429});
});

test('HTTP preserves status, report and errors and separates public quota', {timeout:7000}, async t => {
  const gate = gateFor();
  const common = {payload:{edition:'test',files:{}},programs:{gate},workerURL, size:2,queueLimit:0,
    validateMatch(){}, createLive(){}, exact(){}, servePlayerFile(_req,res){res.writeHead(204).end();}};
  async function start(options) {
    const {server, close} = createPracticeServer({...common,...options});
    t.after(close);
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const url = 'http://127.0.0.1:' + server.address().port;
    const post = (matches, headers) => fetch(url+'/api/practice/benchmark', {method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(request(matches))});
    return {post,url};
  }
  const {post,url} = await start({publicBatchLimit:1});
  assert.deepEqual(await (await fetch(url+'/api/practice/status')).json(),{edition:'test',practice:true});
  const a = post(1), b = post(2);
  await Promise.all([begun(gate,1),begun(gate,2)]);
  assert.equal((await post(1)).status,429);
  const full = await post(3);
  assert.equal(full.status,429);
  assert.equal(full.headers.get('retry-after'),'1');
  assert.deepEqual(await full.json(),{error:'裁判正在计算其他练习'});
  release(gate,1);
  release(gate,2);
  for (const response of await Promise.all([a,b])) {
    assert.equal(response.status,200);
    assert.deepEqual(Object.keys(await response.json()),['status','report']);
  }
  const independent = await Promise.all([post(21),post(21)]);
  for (const response of independent) {
    assert.equal(response.status,200);
    assert.equal((await response.json()).report.matches,21);
  }
  const workerError = await post(92);
  assert.equal(workerError.status,422);
  assert.deepEqual(await workerError.json(),{error:'测试脚本错误'});
  const proxied = await start({publicOrigin:new URL('https://organizer.test'),publicBatchLimit:1});
  assert.equal((await proxied.post(4)).status,200);
  const limited = await proxied.post(5,{'X-Forwarded-For':'198.51.100.1'});
  assert.equal(limited.status,429);
  assert.deepEqual(await limited.json(),{error:'本分钟的练习额度已用完'});
});

test('closing an HTTP client cancels its running batch and unblocks the next request', {timeout:3500}, async t => {
  const gate = gateFor();
  const {server,close} = createPracticeServer({payload:{edition:'test',files:{}},programs:{gate},workerURL,
    size:1,queueLimit:1,timeoutMs:10000,validateMatch(){}});
  t.after(close);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/practice/benchmark';
  const post = (matches,signal) => fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(request(matches)),signal});
  const controller = new AbortController();
  const first = assert.rejects(post(91,controller.signal),{name:'AbortError'});
  await begun(gate,91);
  const next = post(21);
  controller.abort();
  await first;
  const response = await next;
  assert.equal(response.status,200);
  assert.equal((await response.json()).report.matches,21);
});
