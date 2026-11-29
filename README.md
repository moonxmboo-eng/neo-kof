# neo-kof · 霓虹拳皇 玩家包存档

「霓虹拳皇」AI 脚本对战赛 **fairplay-4** 玩家包的原样存档。

游戏程序与美术、音频素材的版权归赛方所有，本仓库仅用于存档与本地复现，未做任何改动或破解。
裁判程序（judge / authority / practice-server）、陪练 L1–L5 的策略源码、其他参赛者的脚本均**不在此仓库**。

## 内容

| 路径 | 说明 |
| --- | --- |
| `game/arena-cli.mjs` | 命令行对战 / 跑分入口 |
| `game/dist/` | 游戏前端（`index.html`、`fair-play.html`、样式与素材）与引擎模块 `dist/fair/*.mjs` |
| `game/fairplay/` | 验签、赛程、远程对战客户端、`build.json` 完整性清单、`judge-public.pem` |
| `game/serve.mjs`、`game/启动霓虹拳皇.bat` | 本地启动器（会探测本机裁判 `127.0.0.1:5187`） |
| `game/AI脚本对战说明.md` | 赛方规则与脚本接口说明 |
| `game/bots/sample-bot.js` | 赛方示例脚本 |
| `tournament/` | 两轮比赛的赛事记录（赛果、原始批次、回放、录像），详见 [`tournament/README.md`](tournament/README.md) |

## 跑起来

需要 Node.js 22.12 或更新版本。

```bash
cd game
node arena-cli.mjs --p1 bots/sample-bot.js --p2 bots/sample-bot.js --matches 2
```

打内置陪练（L1–L5 / T0）需要一个正在运行的本机裁判：

```bash
node arena-cli.mjs --p1 bots/sample-bot.js --p2 L5 --matches 1024 \
     --referee http://127.0.0.1:5187 --json
```

图形界面：在已配置本机裁判的 Windows 上双击 `启动霓虹拳皇.bat`，或 `node serve.mjs` 后用浏览器打开 `http://127.0.0.1:5187/`。

## 赛事记录

`tournament/` 里是两轮比赛的完整记录：全员封版循环赛（14 名选手全循环、91 个对阵、990 个原始批次）与第二轮交卷评测
（逐局评分、可回放数据、4 段录像）。14 名选手的最终名次与目录说明见 [`tournament/README.md`](tournament/README.md)。

**这些记录里不含任何参赛者的 bot 源码**：仓库中 `decide(obs, mem)` 形式的代码仅来自玩家包自带的三个官方示例脚本
（嵌在观战页里），不是选手代码。

## 脚本接口

脚本是一个 UTF-8 的 `.js` 文件，只定义一个同步函数 `decide(obs, mem)`，每帧返回按键：

```js
function decide(obs, mem) {
  return { forward: true, light: obs.frame % 6 === 0 };
}
```

- 按键字段：`up` `down` `forward` `back` `light` `heavy` `dodge` `sp1` `sp2` `super` `maxSuper` `burst`；近身 light+heavy = 投。
- 观测有 4 帧延迟；每帧 2 万条指令上限；脚本 ≤32KiB；`mem` ≤64 个字段。
- 角色 4 个：kaze / titan / rin / zero。

## 许可

`game/` 全部内容版权归赛方所有，不在 MIT 范围内。仓库根目录的 [LICENSE](LICENSE) 仅适用于本仓库的说明文字。