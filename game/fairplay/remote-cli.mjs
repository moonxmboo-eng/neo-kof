import {mergeBenchmarkReports} from '../dist/fair/benchmark-stats.mjs';

export async function runRemotePractice(options, first, second) {
  const base = new URL(options.referee ?? process.env.NEON_REFEREE_URL ?? 'http://127.0.0.1:5187');
  const local = ['localhost','127.0.0.1','[::1]'].includes(base.hostname);
  if (base.username || base.password || base.search || base.hash || base.pathname!=='/' ||
      !(base.protocol==='https:' || local && base.protocol==='http:')) throw Error('裁判地址须为 HTTPS 来源或本机 HTTP 来源');
  if (!Number.isSafeInteger(options.matches) || options.matches<1) throw Error('局数须为正整数');
  const convert = spec => spec.kind==='builtin' ? {kind:'coach',level:spec.level} : {kind:'script',source:spec.source};
  const request = {p1:convert(first),p2:convert(second),p1Char:options.p1Char,p2Char:options.p2Char,
    rounds:options.rounds,roundSeconds:options.roundSeconds};
  const start = performance.now(), reports=[];
  let batchSize=1024;
  if (options.matches > batchSize && [request.p1,request.p2].every(side=>side.kind==='script'||side.level==='L5')) {
    try {
      const caps=await fetch(new URL('/api/practice/limits',base),{redirect:'error',signal:AbortSignal.timeout(2000)});
      if (caps.ok) {
        const limit=(await caps.json()).deterministicMatches;
        if (Number.isSafeInteger(limit) && limit >= 1024 && limit <= 16384) batchSize=limit;
      }
    } catch {
      // Existing referees use the original 1024-match limit.
    }
  }
  for (let offset=0;offset<options.matches;offset+=batchSize) {
    let res;
    try {
      res=await fetch(new URL('/api/practice/benchmark',base),{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...request,matches:Math.min(batchSize,options.matches-offset)}),signal:AbortSignal.timeout(130_000)});
    } catch { throw Error('无法连接陪练裁判。请使用 --referee 指定组织者公布的地址。'); }
    if (!res.headers.get('content-type')?.includes('application/json')) throw Error('当前服务仅支持离线练习，请连接组织者的陪练裁判');
    const result=await res.json();
    if (!res.ok || result.status!=='referee-practice' || !result.report) throw Error(result.error || '裁判未返回练习成绩');
    reports.push(result.report);
  }
  const report=mergeBenchmarkReports(reports,performance.now()-start);
  const elapsed=Math.max(.001,report.elapsedMs/1000);
  const payload={status:'referee-practice',config:{p1:first.name,p2:second.name,p1Char:options.p1Char,p2Char:options.p2Char,
    roundsToWin:options.rounds,roundSeconds:options.roundSeconds,delayFrames:4,seed:'裁判分配'},
    throughput:{matchesPerSec:report.matches/elapsed,framesPerSec:report.totalFramesSimulated/elapsed,
      p1HitRate:report.p1Hits/Math.max(1,report.p1Hits+report.p2BlocksTaken)},report};
  if (options.json) console.log(JSON.stringify(payload));
  else console.log(first.name+' 对 '+second.name+' · '+report.matches+' 局裁判练习 · P1 '+report.p1Wins+' 胜 '+report.p2Wins+' 负 '+report.draws+' 平\n命中 '+report.p1Hits+' · 精准格挡 '+report.totalJustGuardsP1);
  if (!options.json && report.executedMatches < report.matches) {
    console.log('实际模拟 '+report.executedMatches+' 局，其余局复用相同角色组合的确定结果。');
  }
}
