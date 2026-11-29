# 霓虹拳皇裁判并发与性能

[玩家发行包](../game/)使用原版赛程与验签。这里提供本机陪练调度、正式裁判更新文件和可独立运行的性能基准。需要 Node.js 22.12 或更新版本。

## 本机多 AI 并行陪练

从仓库根目录启动 [调度器](practice-relay/relay.mjs)。它在回环地址监听，向正在运行的本机裁判提交批次。

```bash
node referee/practice-relay/relay.mjs --port 5188 --upstream-port 5187
```

运行现有 CLI 时加上调度地址。也可设置环境变量 `NEON_REFEREE_URL`。

```bash
cd game
node arena-cli.mjs --p1 bots/sample-bot.js --p2 L5 --p1-char all --p2-char all --matches 16 --referee http://127.0.0.1:5188 --json
```

调度器默认提供 4 个执行位和 48 个等待位。收到裁判明确的繁忙或额度响应后按额度退避，调用端断开时释放队列名额。[队列状态](http://127.0.0.1:5188/api/practice/queue)显示当前执行和等待批次。现场用原版 CLI 并行提交的 6 批全部得到回报。[调度说明与测试](practice-relay/README.md)

## 完整对局基准

```bash
node referee/bench.mjs --workers 24 --sets 20
```

每组沿用正式 1,024 局赛程和 99 秒回合。默认使用公开示例双方对战，可通过 `--p1` 和 `--p2` 指定自己的脚本。每局独立计算，输出包含实际局数、帧数、胜负和逐局摘要。命令行计时包含工作线程启动。线程上限取可用逻辑核心数和 24 的较小值。

在 i7-14650HX 上，20,480 局共执行 59,303,680 帧。原版裁判内核以 8 线程执行用了 41.27 秒。优化版以 24 线程执行用了 16.60 秒，含准备共 17.08 秒。两次逐局胜负和帧数一致，SHA-256 均为 `377530eadc865f91543c74290034179a4f515dec4e1f5e0043189a1598849af2`。本页命令在发布版本上复测同一批次，全程为 19.58 秒，逐局摘要一致。以 500 毫秒为目标，完整负载仍需约 33 倍提速（以 16.60 秒计算）。

同机并发另用原版 CLI 测了预发裁判，六路共 96 局耗时 426 毫秒。正式赛用两种脚本做了 1,024 局逐条对拍，测试发行清单、结果签名和教练换位随机流均通过校验。

RTX 5060 Laptop 的 CUDA 原型覆盖两人物理积分、推挤与朝向。50,000 条、每条 5,940 帧的合成轨迹，暖机后含传输和同步的中位耗时为 167.7 毫秒。完整对局使用 CPU 路径。[GPU 源码、方法和数据](gpu-fp64/README.md)

## 正式发行接入

裁判端更新位于 [neon-kof-referee](neon-kof-referee/)，脚本运行时更新位于 [neon-kof-fairplay](neon-kof-fairplay/)。组织者可在发行工作区按这两个同名目录合并对应文件。正式入口检查发行清单和签名，部署前由组织者按正常流程重新生成、签发完整性清单并核验。陪练服务合并到实际发行版本时，沿用该版本的批次上限、公开配额和客户端路由，特别是 `/api/practice/limits`。仓库中的陪练接入以支持每批 1,024 局的服务器版本为基础。

[正式入口](neon-kof-referee/judge.mjs)使用多线程计算并按原赛程顺序汇总。组织者可用 `NEON_KOF_JUDGE_WORKERS` 限制每次启动的线程数。陪练入口使用常驻线程池。回环默认 4 个工作线程和 24 个等待位，可通过 `PRACTICE_WORKERS` 和 `PRACTICE_QUEUE` 配置。公开代理模式保留来源限额。

以下命令运行调度和线程池回归。

```bash
node --test referee/practice-relay/relay.test.mjs referee/neon-kof-referee/parallel-practice/parallel-practice.test.mjs
```
