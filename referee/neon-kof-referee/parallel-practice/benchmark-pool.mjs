import { Worker } from 'node:worker_threads';

const busy = () => Object.assign(Error('裁判正在计算其他练习'), {status:429, retryAfter:1});
const disconnected = () => Error('练习连接已关闭');
const idle = slot => slot.worker && !slot.retiring && !slot.job;

export function createBenchmarkPool({workerURL, programs, size, queueLimit, timeoutMs = 120_000}) {
  if (!Number.isInteger(size) || size < 1 || size > 16 ||
      !Number.isInteger(queueLimit) || queueLimit < 0 || queueLimit > 256 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw Error('无效的陪练调度配置');
  }
  const slots = Array.from({length:size}, () => ({failures:0}));
  const pending = new Set();
  const queue = [];
  let sequence = 0, closing = false, closed;

  function settle(job, error, report) {
    pending.delete(job);
    clearTimeout(job.timer);
    job.signal?.removeEventListener('abort', job.onAbort);
    if (job.slot) job.slot.job = undefined;
    if (error) job.reject(error);
    else job.resolve(report);
  }

  function retire(slot) {
    slot.retiring = true;
    // Never mark the slot idle until 'exit' confirms the old thread is gone.
    void slot.worker.terminate().catch(() => {});
  }

  function cancel(job, error) {
    if (!pending.has(job)) return;
    if (job.slot) retire(job.slot);
    else queue.splice(queue.indexOf(job), 1);
    settle(job, error);
    pump();
  }

  function pump() {
    if (closing || !queue.length) return;
    for (const slot of slots) {
      if (!idle(slot) || !queue.length) continue;
      const job = queue.shift();
      slot.job = job;
      job.slot = slot;
      try { slot.worker.postMessage({id:job.id, request:job.request}); }
      catch {
        retire(slot);
        settle(job, Error('练习进程未完成'));
      }
    }
  }

  function scheduleRestart(slot) {
    if (closing) return;
    const delay = slot.failures ? Math.min(2_000, 25 * 2 ** Math.min(7, slot.failures - 1)) : 0;
    slot.restart = setTimeout(() => { slot.restart = undefined; start(slot); }, delay);
  }

  function start(slot) {
    let worker;
    try {
      worker = new Worker(workerURL, {workerData:{programs},
        resourceLimits:{maxOldGenerationSizeMb:96, stackSizeMb:3}});
    } catch {
      slot.failures++;
      scheduleRestart(slot);
      return;
    }
    slot.worker = worker;
    slot.retiring = false;
    worker.on('message', message => {
      if (slot.retiring) return;
      const job = slot.job;
      if (!job || message?.id !== job.id ||
          (typeof message.error !== 'string' && !message.report)) {
        slot.failures++;
        retire(slot);
        if (job) settle(job, Error('练习进程未完成'));
        return;
      }
      slot.failures = 0;
      const error = typeof message.error === 'string' ? Object.assign(Error(message.error), {status:422}) : undefined;
      settle(job, error, message.report);
      pump();
    });
    worker.on('error', () => {
      slot.failures++;
      if (slot.job) settle(slot.job, Error('练习进程未完成'));
      // Node emits 'exit' after 'error'. Keep this slot unavailable until then.
      slot.retiring = true;
    });
    slot.exited = new Promise(resolve => worker.once('exit', () => {
      if (!slot.retiring) slot.failures++;
      if (slot.job) settle(slot.job, Error('练习进程已结束'));
      slot.worker = undefined;
      resolve();
      scheduleRestart(slot);
    }));
    pump();
  }

  function submit(request, {signal, onAdmit} = {}) {
    if (closing) throw busy();
    if (signal?.aborted) throw disconnected();
    if (!slots.some(idle) && queue.length >= queueLimit) throw busy();
    onAdmit?.();
    return new Promise((resolve, reject) => {
      const job = {id:++sequence, request, signal, resolve, reject};
      job.onAbort = () => cancel(job, disconnected());
      job.timer = setTimeout(() => cancel(job, Error('练习计算超过时限')), timeoutMs);
      signal?.addEventListener('abort', job.onAbort, {once:true});
      pending.add(job);
      queue.push(job);
      pump();
    });
  }

  function close() {
    if (closed) return closed;
    closing = true;
    for (const job of queue.splice(0)) settle(job, busy());
    const exits = [];
    for (const slot of slots) {
      clearTimeout(slot.restart);
      if (slot.job) settle(slot.job, busy());
      if (slot.worker) {
        if (!slot.retiring) retire(slot);
        exits.push(slot.exited);
      }
    }
    closed = Promise.all(exits).then(() => {});
    return closed;
  }

  for (const slot of slots) start(slot);
  return {submit, close};
}
