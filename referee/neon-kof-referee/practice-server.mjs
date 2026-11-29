import {spawn} from 'node:child_process';
import {verifyAuthority} from './authority.mjs';

const openBrowser = process.argv.includes('--open');
const args = process.argv.slice(2).filter(arg => arg !== '--open');
const port = Number(args[0] ?? 5178);
if (args.length > 2 || !Number.isInteger(port) || port < 0 || port > 65535) throw Error('用法：node practice-server.mjs [端口] [组织者的 HTTPS 来源]');
const publicOrigin = args[1] ? new URL(args[1]) : null;
if (publicOrigin && (publicOrigin.protocol !== 'https:' || publicOrigin.origin !== args[1])) throw Error('代理来源须为完整 HTTPS 来源');

const {payload} = verifyAuthority();
// verifyAuthority verifies every listed organizer file. Also require the new modules to be listed.
for (const name of ['parallel-practice/practice-service.mjs','parallel-practice/benchmark-pool.mjs']) {
  if (!Object.hasOwn(payload.authorityFiles,name)) throw Error('发行清单缺少必要组件');
}
const {createPracticeServer} = await import('./parallel-practice/practice-service.mjs');
const {unlockCoaches} = await import('./coach-store.mjs');
const {validateMatch,createLive,exact} = await import('./matches.mjs');
const {servePlayerFile} = await import('../neon-kof-fairplay/serve.mjs');

function envInteger(name, min, max) {
  const value = process.env[name];
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min || number > max) {
    throw Error(name + ' 必须是 ' + min + ' 至 ' + max + ' 的整数');
  }
  return number;
}
const size = envInteger('PRACTICE_WORKERS',1,16);
const queueLimit = envInteger('PRACTICE_QUEUE',0,256);
const {server,close} = createPracticeServer({payload, programs:unlockCoaches(), validateMatch,createLive,exact,
  servePlayerFile,workerURL:new URL('./practice-worker.mjs',import.meta.url),publicOrigin,size,queueLimit});

function shutdown() {
  void close().catch(() => { process.exitCode = 1; });
}
process.once('SIGINT',shutdown);
process.once('SIGTERM',shutdown);
server.on('error',error => {
  console.error(error.code==='EADDRINUSE'?'端口已占用，请关闭原有服务或指定其他端口。':error.message);
  process.exitCode=1;
  shutdown();
});
server.listen(port,'127.0.0.1',()=>{
  const url='http://127.0.0.1:'+server.address().port+'/';
  console.log('陪练服务 · '+url);
  if (openBrowser && process.platform==='win32') {
    const browser=spawn('explorer.exe',[url],{windowsHide:true,stdio:'ignore',detached:true});
    browser.on('error',()=>console.log('请在浏览器打开 '+url));
    browser.unref();
  }
});
