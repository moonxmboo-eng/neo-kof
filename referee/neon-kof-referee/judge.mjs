import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash,createPrivateKey,randomBytes,sign} from 'node:crypto';
import {dpapi} from './windows-key.mjs';
import {verifyAuthority} from './authority.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const pack=path.resolve(here,'../neon-kof-fairplay');
const hash=data=>createHash('sha256').update(data).digest('hex');

function readBot(spec){
  if(/^L[1-5]$/.test(spec)){
    const entry={type:'coach',level:spec};
    return {identity:entry,entry};
  }
  const stat=fs.statSync(spec);
  if(!stat.isFile()||stat.size>32768)throw Error('提交文件须为 32 KiB 以内的普通文件');
  const bytes=fs.readFileSync(spec);
  if(bytes.length>32768)throw Error('提交文件超限');
  const source=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  return {identity:{type:'script',sha256:hash(bytes)},entry:{type:'script',source}};
}
async function main(){
  const [event,first,second,output,...extra]=process.argv.slice(2);
  if(!event||!first||!second||!output||extra.length||!/^[\p{L}\p{N}._-]{1,64}$/u.test(event))throw Error('用法：node judge.mjs 赛事编号 A.js B.js或L1至L5 新成绩.json');
  const {payload:manifest,release}=verifyAuthority();
  if(!Object.hasOwn(manifest.authorityFiles,'formal-batch.mjs'))throw Error('发行清单缺少必要组件');
  const {evaluateOfficialGames,officialWorkerCount,prepareOfficialSeats}=await import('./formal-batch.mjs');
  const {officialSchedule,OFFICIAL_RULES,RESULT_KIND,validateOfficialResult}=await import(pathToFileURL(path.join(pack,'fairplay/schedule.mjs')));
  const left=readBot(first),right=readBot(second);
  if(left.identity.type!=='script'&&right.identity.type!=='script')throw Error('正式脚本赛至少提交一份脚本');
  const entrants=[left.entry,right.entry];
  const workers=officialWorkerCount();
  let programs;
  if(entrants.some(entrant=>entrant.type==='coach')){
    const {unlockCoaches}=await import('./coach-store.mjs');
    programs=unlockCoaches();
  }
  const prepared=await prepareOfficialSeats(entrants,programs);
  const ledger=path.join(here,'fixtures');
  fs.mkdirSync(ledger,{recursive:true});
  const record=path.join(ledger,hash(event)+'.json');
  const fixture={event,release,A:left.identity,B:right.identity};
  let nonce;
  try{
    const previous=JSON.parse(fs.readFileSync(record,'utf8'));
    if(JSON.stringify(previous.fixture)!==JSON.stringify(fixture))throw Error('场次编号已经绑定其他参赛脚本、席位或版本');
    nonce=previous.nonce;
  }catch(e){
    if(e.code!=='ENOENT')throw e;
    nonce=randomBytes(16).toString('hex');
    const temp=path.join(ledger,nonce+'.fixture');
    fs.writeFileSync(temp,JSON.stringify({fixture,nonce}),{flag:'wx'});
    try{fs.linkSync(temp,record);}catch(err){if(err.code==='EEXIST')throw Error('另一裁判已登记这个场次，请用同一提交重试');throw err;}
  }
  const games=await evaluateOfficialGames(Array.from(officialSchedule(nonce)),entrants,{workers,programs,prepared});
  const totals={A:0,B:0,draw:0};
  for(const game of games)totals[game.result]++;
  const {A:wins,B:losses,draw:draws}=totals;
  const payload={kind:RESULT_KIND,event,nonce,issued:new Date().toISOString(),release,
    rules:OFFICIAL_RULES,A:left.identity,B:right.identity,wins,losses,draws,games};
  validateOfficialResult(payload);
  const der=dpapi(fs.readFileSync(path.join(here,'private/signing-key.dpapi')),'Unprotect');
  try{
    const key=createPrivateKey({key:der,type:'pkcs8',format:'der'});
    const signature=sign(null,Buffer.from(JSON.stringify(payload)),key).toString('base64');
    fs.writeFileSync(output,JSON.stringify({payload,signature},null,2)+'\n',{flag:'wx'});
  }finally{der.fill(0);}
  console.log('已签发 '+event+' · '+games.length+' 局 · A '+wins+' 胜 '+losses+' 负 '+draws+' 平');
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
