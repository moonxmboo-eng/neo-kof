import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(__dirname, 'dist');
const LOCAL_REFEREE = 'http://127.0.0.1:5187/';
const INSTALLED = 'C:\\Program Files\\NeonKOFJudge\\practice.enabled';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

export function servePlayerFile(req, res, publicFiles) {
  if (!publicFiles && req.method==='GET' && req.url==='/api/practice/status') {
    res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
    res.end(JSON.stringify({edition:'fairplay-4',practice:false}));
    return;
  }
  if (!['GET','HEAD'].includes(req.method)) { res.writeHead(405).end(); return; }
  let name;
  try { name=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname); }
  catch { res.writeHead(400).end(); return; }
  const relative=name==='/'?'index.html':name.slice(1);
  if (relative === 'fair/coach-program.mjs' || (publicFiles && !publicFiles.has('dist/'+relative))) { res.writeHead(404).end(); return; }
  let filePath;
  try {
    filePath=fs.realpathSync(path.resolve(DIST,relative));
    const inside=path.relative(fs.realpathSync(DIST),filePath);
    if (!inside || inside==='..' || inside.startsWith('..'+path.sep) || path.isAbsolute(inside) || !fs.statSync(filePath).isFile()) throw Error();
  } catch { res.writeHead(404).end(); return; }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options':'nosniff' });
  if(req.method==='HEAD')res.end();else fs.createReadStream(filePath).on('error',()=>res.destroy()).pipe(res);
}

async function refereeReady() {
  try {
    const response = await fetch(new URL('api/practice/status', LOCAL_REFEREE), {
      redirect: 'error', signal: AbortSignal.timeout(900)
    });
    if (!response.ok) return false;
    const status = await response.json();
    return status.edition === 'fairplay-4' && status.practice === true;
  } catch {
    return false;
  }
}

async function startInstalledReferee() {
  if (await refereeReady()) return LOCAL_REFEREE;
  if (process.platform !== 'win32' || !fs.existsSync(INSTALLED) ||
      fs.readFileSync(INSTALLED, 'ascii').trim() !== 'LocalService') return null;
  try {
    await promisify(execFile)(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'schtasks.exe'),
      ['/Run', '/TN', '\\NeonKOFPractice'], {windowsHide:true, timeout:4500});
  } catch {
    if (!(await refereeReady())) {
      console.warn('无法启动本机陪练裁判。请检查 Windows 任务 NeonKOFPractice。');
      return null;
    }
    return LOCAL_REFEREE;
  }
  const deadline = performance.now() + 12000;
  while (performance.now() < deadline) {
    if (await refereeReady()) return LOCAL_REFEREE;
    await sleep(300);
  }
  console.warn('本机陪练裁判启动超时。请检查 Windows 任务 NeonKOFPractice。');
  return null;
}

function showGame(url, open) {
  console.log(url);
  if (open && process.platform === 'win32') {
    const browser = spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe'), [url],
      {windowsHide:true, detached:true, stdio:'ignore'});
    browser.on('error', () => console.warn('请把上面的地址复制到浏览器。'));
    browser.unref();
  }
}

async function main(args) {
  const open = args.includes('--open');
  const offline = args.includes('--offline');
  const positionals = args.filter(arg => arg !== '--open' && arg !== '--offline');
  const port = Number(positionals[0] ?? 5178);
  if (positionals.length > 1 || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw Error('用法：node serve.mjs [端口] [--open] [--offline]');
  }
  if (open && !offline) {
    const url = await startInstalledReferee();
    if (url) {
      showGame(url, true);
      return;
    }
    console.log('已启动离线客户端，可玩本地双人和脚本互打。');
  }
  const server = http.createServer((req, res) => servePlayerFile(req, res));
  server.on('error', error => {
    if (error.code === 'EADDRINUSE' && open && port === 5178) server.listen(0, '127.0.0.1');
    else {
      console.error(error.message);
      process.exitCode = 1;
    }
  });
  server.on('listening', () => {
    showGame('http://127.0.0.1:' + server.address().port + '/', open);
    console.log('游戏期间请保持此窗口打开。按 Ctrl+C 停止。');
  });
  server.listen(port, '127.0.0.1');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
