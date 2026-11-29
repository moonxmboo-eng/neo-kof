import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const BENCHMARK = '/api/practice/benchmark';
const READ_ROUTES = new Set(['/api/practice/status', '/api/practice/limits']);
const QUEUE_ROUTE = '/api/practice/queue';
const MAX_BODY_BYTES = 192 * 1024;
const MAX_REPLY_BYTES = 1 * 1024 * 1024;
const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, bytes, retryAfter) {
  if (res.destroyed || res.writableEnded) return;
  const headers = retryAfter ? { ...JSON_HEADERS, 'Retry-After': retryAfter } : JSON_HEADERS;
  res.writeHead(status, headers);
  res.end(bytes);
}

function reject(res, status, message, retryAfter) {
  send(res, status, JSON.stringify({ error: message }), retryAfter);
}

async function readBody(req, res) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, '仅接受 JSON 请求');
  }
  if (Number(req.headers['content-length']) > MAX_BODY_BYTES) {
    throw new RequestError(413, '请求体超限');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new RequestError(413, '请求体超限');
    chunks.push(chunk);
  }
  if (res.destroyed) return null;
  const bytes = Buffer.concat(chunks);
  try {
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw Error();
  } catch {
    throw new RequestError(400, '请求必须是 UTF-8 JSON 对象');
  }
  return bytes;
}

function backoffFor(response, busyPause) {
  if (response.status !== 429) return null;
  const text = response.data.error;
  const quota = typeof text === 'string' && text.includes('练习额度');
  const busy = typeof text === 'string' && (text.includes('正在计算其他练习') || text.includes('裁判繁忙'));
  if (!quota && !busy) return null;
  const retryAfter = response.retryAfter;
  let headerMs = NaN;
  if (retryAfter) {
    headerMs = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
  }
  const pause = Number.isFinite(headerMs) && headerMs >= 0 ? Math.max(busyPause, headerMs) : quota ? 60_000 : busyPause;
  return { pause, busy };
}

export function createPracticeRelay({
  upstreamPort = 5187,
  maxPending = 48,
  maxInFlight = 4,
  deadlineMs = 125_000,
  busyPauseMs = 400,
} = {}) {
  const upstream = 'http://127.0.0.1:' + upstreamPort;
  const pending = [];
  const active = new Set();
  let sequence = 0;
  let workingLimit = maxInFlight;
  let successfulSinceBackoff = 0;
  let deferredUntil = 0;
  let dispatchTimer;
  const counters = { completed: 0, retried: 0, cancelled: 0, timedOut: 0, rejected: 0 };

  async function requestUpstream(route, signal, body) {
    const reply = await fetch(upstream + route, {
      redirect: 'error',
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body,
      signal,
    });
    const chunks = [];
    let size = 0;
    for await (const chunk of reply.body ?? []) {
      size += chunk.byteLength;
      if (size > MAX_REPLY_BYTES) throw new RequestError(502, '陪练裁判响应超限');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    try {
      const data = JSON.parse(bytes.toString('utf8'));
      if (data === null || typeof data !== 'object' || Array.isArray(data)) throw Error();
      return { status: reply.status, bytes, data, retryAfter: reply.headers.get('retry-after') };
    } catch {
      throw new RequestError(502, '陪练裁判未返回 JSON 对象');
    }
  }

  function finish(job) {
    clearTimeout(job.timer);
    job.res.off('close', job.onClose);
  }

  function abortJob(job, timeout) {
    if (job.controller.signal.aborted) return;
    const index = pending.indexOf(job);
    if (index >= 0) pending.splice(index, 1);
    if (timeout) {
      counters.timedOut++;
      reject(job.res, 504, '本机陪练队列或裁判计算超时');
    } else counters.cancelled++;
    job.controller.abort();
    finish(job);
    dispatch();
  }

  async function attempt(job) {
    const { body, res, controller: { signal }, expires } = job;
    try {
      const response = await requestUpstream(BENCHMARK, signal, body);
      if (signal.aborted) return false;
      const backoff = backoffFor(response, job.busyPause);
      if (!backoff) {
        if (response.status >= 200 && response.status < 300) {
          counters.completed++;
          if (workingLimit < maxInFlight && ++successfulSinceBackoff >= 8) {
            workingLimit++;
            successfulSinceBackoff = 0;
          }
        }
        send(res, response.status, response.bytes, response.retryAfter);
        return false;
      }
      if (backoff.busy) {
        workingLimit = Math.max(1, Math.floor(workingLimit / 2));
        successfulSinceBackoff = 0;
      }
      // These responses come from admission control before the judge accepts a run.
      deferredUntil = Math.max(deferredUntil, performance.now() + backoff.pause);
      if (deferredUntil >= expires) {
        send(res, response.status, response.bytes, String(Math.ceil(backoff.pause / 1000)));
        return false;
      }
      counters.retried++;
      job.busyPause = Math.min(2000, job.busyPause * 2);
      return true;
    } catch (error) {
      if (!signal.aborted) reject(res, 502, error instanceof RequestError ? error.message : '无法连接本机陪练裁判');
      return false;
    }
  }

  function dispatch() {
    clearTimeout(dispatchTimer);
    if (pending.length === 0 || active.size >= workingLimit) return;
    const wait = deferredUntil - performance.now();
    if (wait > 0) {
      dispatchTimer = setTimeout(dispatch, Math.min(Math.ceil(wait), deadlineMs));
      return;
    }
    while (pending.length > 0 && active.size < workingLimit) {
      const job = pending.shift();
      active.add(job);
      void attempt(job).then(retry => {
        active.delete(job);
        if (retry && !job.controller.signal.aborted) {
          const newer = pending.findIndex(entry => entry.sequence > job.sequence);
          if (newer < 0) pending.push(job);
          else pending.splice(newer, 0, job);
        } else finish(job);
        dispatch();
      });
    }
  }

  const server = createServer(async (req, res) => {
    try {
      const port = server.address().port;
      const hosts = ['127.0.0.1:' + port, 'localhost:' + port];
      if (!hosts.includes(req.headers.host) ||
          req.headers.origin && !hosts.some(host => req.headers.origin === 'http://' + host)) {
        throw new RequestError(403, '来源无效');
      }
      if (req.method === 'GET' && req.url === QUEUE_ROUTE) {
        return send(res, 200, JSON.stringify({
          active: active.size, pending: pending.length, maxPending, maxInFlight, workingLimit, ...counters,
        }));
      }
      if (req.method === 'GET' && READ_ROUTES.has(req.url)) {
        try {
          const response = await requestUpstream(req.url, AbortSignal.timeout(1600));
          return send(res, response.status, response.bytes, response.retryAfter);
        } catch {
          throw new RequestError(502, '无法读取本机陪练裁判状态');
        }
      }
      if (req.url !== BENCHMARK) throw new RequestError(404, '接口不存在');
      if (req.method !== 'POST') throw new RequestError(405, '接口仅接受 POST');
      const body = await readBody(req, res);
      if (!body) return;
      if (pending.length >= maxPending) {
        counters.rejected++;
        return reject(res, 503, '本机陪练队列已满', '2');
      }
      const job = {
        body, res, controller: new AbortController(), expires: performance.now() + deadlineMs,
        sequence: sequence++, busyPause: busyPauseMs,
      };
      job.onClose = () => abortJob(job, false);
      job.timer = setTimeout(() => abortJob(job, true), deadlineMs);
      res.once('close', job.onClose);
      pending.push(job);
      dispatch();
    } catch (error) {
      if (!req.complete && !res.destroyed && !res.headersSent) {
        res.setHeader('Connection', 'close');
        req.resume();
      }
      reject(res, error instanceof RequestError ? error.status : 400, error instanceof RequestError ? error.message : '请求读取失败');
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 5_000;
  server.maxConnections = 128;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: {
    port: { type: 'string', default: '5188' },
    'upstream-port': { type: 'string', default: '5187' },
    'max-pending': { type: 'string', default: '48' },
    concurrency: { type: 'string', default: '4' },
  } });
  function number(name, min, max) {
    const value = Number(values[name]);
    if (!Number.isSafeInteger(value) || value < min || value > max) throw Error('参数范围无效 · ' + name);
    return value;
  }
  const port = number('port', 1, 65535);
  const upstreamPort = number('upstream-port', 1, 65535);
  if (port === upstreamPort) throw Error('本机入口端口与裁判端口相同');
  const server = createPracticeRelay({
    upstreamPort, maxPending: number('max-pending', 1, 96), maxInFlight: number('concurrency', 1, 8),
  });
  server.listen(port, '127.0.0.1', () => console.log('本机陪练调度 · http://127.0.0.1:' + port));
}
