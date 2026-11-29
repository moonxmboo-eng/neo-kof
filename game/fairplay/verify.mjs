import fs from 'node:fs';
import {createHash,createPublicKey,verify} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {RESULT_KIND, validateOfficialResult} from './schedule.mjs';
const PIN='d97f3cc860c7af97053e5f372739d582ad8aef8ef24205e6127fcc0010e02301';
function main(){
  const args=process.argv.slice(2);
  const onlyCurrent=args[0]==='--current';
  const [file,event,expectedNonce,...extra]=onlyCurrent?args.slice(1):args;
  if(!file||!event||extra.length)throw Error('用法：node fairplay/verify.mjs 成绩.json 赛事编号 [预期场次nonce]');
  const key=createPublicKey(fs.readFileSync(fileURLToPath(new URL('./judge-public.pem',import.meta.url))));
  if(createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex')!==PIN)throw Error('裁判公钥指纹不符');
  const {payload,signature}=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!verify(null,Buffer.from(JSON.stringify(payload)),key,Buffer.from(signature,'base64')))throw Error('成绩签名无效');
  if(payload.event!==event || expectedNonce && payload.nonce!==expectedNonce)throw Error('赛事编号或场次不符');
  const manifest=JSON.parse(fs.readFileSync(new URL('./build.json',import.meta.url),'utf8'));
  if(!verify(null,Buffer.from(JSON.stringify(manifest.payload)),key,Buffer.from(manifest.signature,'base64'))||manifest.payload.kind!=='neon-release/1')throw Error('发行清单签名无效');
  const currentRelease=createHash('sha256').update(JSON.stringify(manifest.payload)).digest('hex');
  if(onlyCurrent && payload.release!==currentRelease) throw Error('积分赛要求当前发行版本');
  let format;
  const historical = manifest.payload.historical1024 ?? {};
  const archived1024 = Object.hasOwn(historical,payload.release) ? historical[payload.release] : null;
  if((payload.release===currentRelease || archived1024) && payload.kind===RESULT_KIND){
    validateOfficialResult(payload);
    format=archived1024?'历史 1024 局赛制（'+archived1024+'）':payload.games.length+' 局正式赛制';
  } else if(typeof manifest.payload.legacy32Release==='string' && payload.release===manifest.payload.legacy32Release && payload.kind==='neon-result/1' && payload.games?.length===32){
    format='历史 32 局赛制';
  } else {
    throw Error('成绩对应的赛制或发行版本不符');
  }
  console.log('验签通过 · '+format+' · '+event+' · 场次 '+payload.nonce+' · A '+payload.wins+' 胜 '+payload.losses+' 负 '+payload.draws+' 平');
}
try{main();}catch(e){console.error(e.message);process.exitCode=1;}

