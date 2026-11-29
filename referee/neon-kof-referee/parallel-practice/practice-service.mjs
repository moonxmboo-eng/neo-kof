import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {createBenchmarkPool} from './benchmark-pool.mjs';

const maxBytes = 192 * 1024;
const lifetime = 30 * 60_000;

function refuse(status, message, retryAfter) { throw Object.assign(Error(message), {status,retryAfter}); }
function reply(res, status, data, retryAfter) {
  if (res.destroyed || res.writableEnded) return;
  const headers = {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
  if (retryAfter !== undefined) headers['Retry-After'] = String(retryAfter);
  res.writeHead(status,headers);
  res.end(JSON.stringify(data));
}
async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') refuse(415,'仅接受 JSON 请求');
  if (Number(req.headers['content-length']) > maxBytes) refuse(413,'请求体超限');
  const chunks = [];
  let total = 0;
  for await (const part of req.iterator({destroyOnReturn:false})) {
    total += part.length;
    if (total > maxBytes) refuse(413,'请求体超限');
    chunks.push(part);
  }
  try { return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))); }
  catch { refuse(400,'请求必须是 UTF-8 JSON'); }
}

export function createPracticeServer({payload, programs, validateMatch, createLive, exact, servePlayerFile,
    workerURL, publicOrigin = null, size = publicOrigin ? 2 : 4, queueLimit = publicOrigin ? 8 : 24,
    timeoutMs = 120_000, publicBatchLimit = 24}) {
  const publicFiles = new Set(Object.keys(payload.files));
  const sessions = new Map();
  const quotas = new Map();
  const pool = createBenchmarkPool({workerURL,programs,size,queueLimit,timeoutMs});
  let closing;

  function sweep(now) {
    for (const [id,state] of sessions) if (now-state.last>300_000 || now-state.created>lifetime) sessions.delete(id);
    for (const [peer,quota] of quotas) if (now>=quota.until) quotas.delete(peer);
  }
  function consume(peer, bucket, limit) {
    const now = Date.now();
    sweep(now);
    const quota = quotas.get(peer) ?? {starts:0,batches:0,until:now+60_000};
    if (quota[bucket] >= limit) refuse(429,'本分钟的练习额度已用完',Math.max(1,Math.ceil((quota.until-now)/1000)));
    quota[bucket]++;
    quotas.set(peer,quota);
  }
  async function benchmark(body, res, peer) {
    validateMatch(body,false);
    const abort = new AbortController();
    const disconnect = () => abort.abort();
    res.once('close',disconnect);
    if (res.destroyed) disconnect();
    try {
      const report = await pool.submit(body,{signal:abort.signal,
        onAdmit:publicOrigin ? () => consume(peer,'batches',publicBatchLimit) : undefined});
      reply(res,200,{status:'referee-practice',report});
    } finally {
      res.off('close',disconnect);
    }
  }
  function openSession(body,peer) {
    validateMatch(body,true);
    consume(peer,'starts',30);
    if (sessions.size >= 32) refuse(429,'实时陪练席位已满');
    let carried;
    if (body.continuation) {
      const prior=sessions.get(body.continuation);
      if (!prior || prior.peer!==peer || prior.live.sim.getMatchResult()?.winner!=='p1' || prior.live.body.training ||
          body.training || prior.live.body.p1Char!==body.p1Char || JSON.stringify(prior.live.body.p1)!==JSON.stringify(body.p1)) refuse(409,'续局凭据无效');
      const fighter=prior.live.sim.getHeadlessView().p1;
      const hp=Math.min(fighter.maxHp,Math.max(1,fighter.hp)+Math.round(fighter.maxHp*.25));
      carried={hp,displayHp:hp,meter:fighter.meter};
    }
    const live=createLive(body,programs,carried);
    const id=randomBytes(24).toString('hex'), now=Date.now();
    sessions.set(id,{live,peer,created:now,last:now,credit:24});
    if (body.continuation) sessions.delete(body.continuation);
    return {id,...live.view()};
  }

  const server = http.createServer(async (req,res)=>{
    try {
      // A socket may still issue a request after the listener starts closing.
      if (closing) refuse(429,'裁判正在计算其他练习',1);
      const localPort=req.socket.localPort;
      const allowedHosts=['127.0.0.1:'+localPort,'localhost:'+localPort];
      if (publicOrigin) allowedHosts.push(publicOrigin.host);
      if (!allowedHosts.includes(req.headers.host)) refuse(403,'来源无效');
      const target=new URL(req.url,'http://localhost');
      if (!target.pathname.startsWith('/api/')) return servePlayerFile(req,res,publicFiles);
      if (req.headers.origin && !['http://127.0.0.1:'+localPort,'http://localhost:'+localPort,publicOrigin?.origin].includes(req.headers.origin)) refuse(403,'跨站请求被拒绝');
      if (target.search) refuse(400,'接口不接受查询参数');
      if (req.method==='GET' && target.pathname==='/api/practice/status') return reply(res,200,{edition:payload.edition,practice:true});
      if (req.method!=='POST') refuse(405,'接口仅接受 POST');
      const body=await readBody(req), peer=req.socket.remoteAddress;
      if (closing) refuse(429,'裁判正在计算其他练习',1);
      const now=Date.now();
      sweep(now);
      if (target.pathname==='/api/practice/benchmark') return await benchmark(body,res,peer);
      if (target.pathname==='/api/practice/live') return reply(res,201,openSession(body,peer));
      const route=/^\/api\/practice\/live\/([a-f0-9]{48})\/(step|end)$/.exec(target.pathname);
      if (!route) refuse(404,'接口不存在');
      const match=sessions.get(route[1]);
      if (!match || match.peer!==peer) refuse(404,'练习场次已结束');
      if (route[2]==='end') {
        exact(body,[]); sessions.delete(route[1]); return reply(res,200,{closed:true});
      }
      match.credit=Math.min(48,match.credit+(now-match.last)*.12);
      match.last=now;
      if (Array.isArray(body?.inputs) && body.inputs.length>match.credit) refuse(429,'实时练习帧率超限');
      let result;
      try { result=match.live.step(body); } catch (error) { sessions.delete(route[1]); throw error; }
      match.credit-=body.inputs.length;
      reply(res,200,result);
    } catch (error) {
      reply(res,error.status ?? 400,{error:error.message},error.retryAfter);
    }
  });
  server.requestTimeout=20_000;
  server.headersTimeout=10_000;

  function close() {
    if (closing) return closing;
    const drained = new Promise((resolve, reject) => server.close(error => {
      if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
      else resolve();
    }));
    const force = setTimeout(() => server.closeAllConnections(),2_000);
    closing = Promise.all([drained,pool.close()]).then(() => {}).finally(() => clearTimeout(force));
    return closing;
  }
  return {server,close};
}
