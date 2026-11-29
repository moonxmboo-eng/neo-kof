# 霓虹拳皇本机陪练入口

在游戏目录，用现有 CLI 指向本机调度端口。

```powershell
node arena-cli.mjs --p1 bots/sample-bot.js --p2 L5 --p1-char all --p2-char all --matches 16 --referee http://127.0.0.1:5188 --json
```

原有调用也可以通过环境变量 `NEON_REFEREE_URL` 接入。命令行的 `--referee` 优先。

```powershell
$env:NEON_REFEREE_URL='http://127.0.0.1:5188'
```

调度只监听回环地址，向本机 `5187` 提交每批练习和读取裁判状态。默认最多四个进行中的请求和 48 个接收时的等待位。收到裁判明确的繁忙响应后降低并发，稳定完成若干批后逐步恢复。额度用完时等候裁判允许重试。排队与请求合计最多 125 秒，调用端断开时回收任务。请求内容与回报仅在内存中流转。

访问 [当前队列状态](http://127.0.0.1:5188/api/practice/queue) 可以查看进行中与等待数、最近进程内的完成与重试计数。

进程退出后，在本目录可用以下命令重启。旧裁判若只开放一个并行席位，可将 `--concurrency` 设为 `1`。

```powershell
node relay.mjs --port 5188 --upstream-port 5187 --concurrency 4
```

`node --test relay.test.mjs` 覆盖四路并发、旧版单席位、额度退避、队列上限、断连、超时恢复与请求校验。
