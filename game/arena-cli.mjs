#!/usr/bin/env node
/**
 * NEON KOF: WING — High-Throughput Multi-Core Headless Arena CLI
 *
 * Designed for massive AI Self-Play, evolutionary tuning, and automated benchmark loops
 * (10,000 - 100,000+ matches in seconds across all CPU cores, 100% deterministic).
 *
 * Examples:
 *   node arena-cli.mjs --p1 bots/sample-bot.js --p2 self --matches 10000 --json
 *   node arena-cli.mjs --p1 bots/sample-bot.js --p2 L5 --p1-char kaze --p2-char all --matches 10000
 *   node arena-cli.mjs --p1 preset:rushdown-bot --p2 preset:counter-bot --matches 20000 --workers 16
 */
import fs from 'node:fs';
import {runRemotePractice} from './fairplay/remote-cli.mjs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const __filename = fileURLToPath(import.meta.url);

function resolveCoreUrl() {
  return new URL('./dist/assets/index-DRXbGWva.js', import.meta.url).href;
}

const BUILTIN_LEVELS = new Set(['T0', 'L1', 'L2', 'L3', 'L4', 'L5']);

function createAgentFromSpec(core, spec, delayFrames, fallbackSeed) {
  if (spec.kind !== 'script') throw Error('官方陪练由裁判运行');
  const compiled = core.compileBotScript(spec.source, spec.name);
  if (compiled.compileError) {
    throw new Error(`Bot "${spec.name}" compile error: ${compiled.compileError}`);
  }
  return {
    name: compiled.name,
    delayFrames,
    decide: (obs) => {
      const result = compiled.execute(obs);
      if (result.error) throw new Error(compiled.name + " 判负 · " + result.error);
      return result;
    },
    reset: () => compiled.resetMemory(),
  };
}

if (!isMainThread) {
  const core = await import(workerData.coreUrl);
  const {
    matches,
    baseSeed,
    matchIndexOffset,
    p1Char,
    p2Char,
    roundsToWin,
    roundFrames,
    delayFrames,
    p1Spec,
    p2Spec,
  } = workerData;

  const p1Agent = createAgentFromSpec(core, p1Spec, delayFrames, baseSeed + 1);
  const p2Agent = createAgentFromSpec(core, p2Spec, delayFrames, baseSeed + 2);

  const report = core.runHeadlessBenchmark({
    matches,
    baseSeed,
    matchIndexOffset,
    p1Char,
    p2Char,
    roundsToWin,
    roundFrames,
    p1Agent,
    p2Agent,
  });
  parentPort.postMessage(report);
  process.exit(0);
}

function printHelp() {
  console.log(`NEON KOF: WING — Multi-Core Headless Arena CLI

Usage:
  node arena-cli.mjs [options]

Options:
  --p1 <spec>           Script path (.js), preset:<id>, or builtin L1..L5 / T0 (default: preset:rushdown-bot)
  --p2 <spec>           "self" (mirrors --p1), script path, preset:<id>, or L1..L5 / T0 (default: self)
  --p1-char <id|all>    kaze | titan | rin | zero | all (default: kaze)
  --p2-char <id|all>    kaze | titan | rin | zero | all (default: titan)
  --matches <N>         Total matches to simulate (default: 1000)
  --workers <W>         Worker thread count (default: CPU cores, capped by matches)
  --rounds <1|2|3>      Rounds to win: 1=BO1, 2=BO3, 3=BO5 (default: 1)
  --round-seconds <S>   Round timer in seconds (default: 99)
  --delay <F>           Script observation delay frames: fixed at 4 for submitted scripts (default: 4)
  --seed <S>            Base seed for local script-only practice
  --referee <origin>    Official coach practice host (HTTPS or loopback HTTP); the host chooses the seeds
  --json                Output pure machine-readable JSON for AI self-iteration pipelines
  --help                Show this help
`);
}

function parseArgs(argv) {
  const opts = {
    p1: 'preset:rushdown-bot',
    p2: 'self',
    p1Char: 'kaze',
    p2Char: 'titan',
    matches: 1000,
    workers: os.cpus().length,
    rounds: 1,
    roundSeconds: 99,
    delay: 4,
    seed: 1000,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--referee') { opts.referee = next(); if (!opts.referee) throw Error('--referee 需要裁判地址'); }
    else if (a === '--p1') opts.p1 = next();
    else if (a === '--p2') opts.p2 = next();
    else if (a === '--p1-char') opts.p1Char = next();
    else if (a === '--p2-char') opts.p2Char = next();
    else if (a === '--matches' || a === '-n') opts.matches = Math.max(1, Number(next()) || 1);
    else if (a === '--workers' || a === '-w') opts.workers = Math.max(1, Number(next()) || 1);
    else if (a === '--rounds') opts.rounds = Math.max(1, Math.min(3, Number(next()) || 1));
    else if (a === '--round-seconds') opts.roundSeconds = Math.max(10, Math.min(300, Number(next()) || 99));
    else if (a === '--delay') opts.delay = Math.max(0, Number(next()) || 0);
    else if (a === '--seed') opts.seed = Number(next()) || 1000;
  }
  if (opts.delay !== 4) throw new Error("脚本比赛固定 4 帧延迟");
  return opts;
}

function loadAgentSpec(core, rawSpec, p1SpecIfSelf) {
  if (rawSpec === 'self') {
    if (!p1SpecIfSelf) throw new Error('--p1 cannot be "self"');
    return { ...p1SpecIfSelf };
  }
  if (BUILTIN_LEVELS.has(rawSpec)) {
    return { kind: 'builtin', level: rawSpec, name: rawSpec };
  }
  if (rawSpec.startsWith('preset:')) {
    const id = rawSpec.slice('preset:'.length);
    const found = core.PRESET_SCRIPTS.find((p) => p.id === id);
    if (!found) {
      const avail = core.PRESET_SCRIPTS.map((p) => p.id).join(', ');
      throw new Error(`Unknown preset "${id}". Available: ${avail}`);
    }
    return { kind: 'script', name: found.id, source: found.source };
  }
  const abs = path.resolve(process.cwd(), rawSpec);
  if (!fs.existsSync(abs)) {
    throw new Error(`Bot script file not found: ${abs}`);
  }
  if (!fs.statSync(abs).isFile() || fs.statSync(abs).size > 32768) throw new Error("脚本须为 32 KiB 以内的普通文件");
  return {
    kind: 'script',
    name: path.basename(abs),
    source: fs.readFileSync(abs, 'utf-8'),
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const coreUrl = resolveCoreUrl();
  const core = await import(coreUrl);
  const p1Spec = loadAgentSpec(core, opts.p1, null);
  const p2Spec = loadAgentSpec(core, opts.p2, p1Spec);

  if (p1Spec.kind === 'builtin' || p2Spec.kind === 'builtin') {
    return runRemotePractice(opts, p1Spec, p2Spec);
  }
  // Compile-check up front before spawning workers
  createAgentFromSpec(core, p1Spec, opts.delay, opts.seed);
  createAgentFromSpec(core, p2Spec, opts.delay, opts.seed + 1);

  const workerCount = Math.min(opts.workers, opts.matches);
  const roundFrames = opts.roundSeconds * 60;
  const wallStart = performance.now();

  let report;
  if (workerCount === 1) {
    const p1Agent = createAgentFromSpec(core, p1Spec, opts.delay, opts.seed + 1);
    const p2Agent = createAgentFromSpec(core, p2Spec, opts.delay, opts.seed + 2);
    report = core.runHeadlessBenchmark({
      matches: opts.matches,
      baseSeed: opts.seed,
      p1Char: opts.p1Char,
      p2Char: opts.p2Char,
      roundsToWin: opts.rounds,
      roundFrames,
      p1Agent,
      p2Agent,
    });
  } else {
    const baseChunk = Math.floor(opts.matches / workerCount);
    const rem = opts.matches % workerCount;
    let offset = 0;

    const jobs = [];
    for (let w = 0; w < workerCount; w++) {
      const count = baseChunk + (w < rem ? 1 : 0);
      const matchIndexOffset = offset;
      const chunkSeed = opts.seed + offset * 31;
      offset += count;

      jobs.push(
        new Promise((resolve, reject) => {
          const worker = new Worker(__filename, {
            workerData: {
              coreUrl,
              matches: count,
              baseSeed: chunkSeed,
              matchIndexOffset,
              p1Char: opts.p1Char,
              p2Char: opts.p2Char,
              roundsToWin: opts.rounds,
              roundFrames,
              delayFrames: opts.delay,
              p1Spec,
              p2Spec,
            },
          });
          worker.on('message', resolve);
          worker.on('error', reject);
          worker.on('exit', (code) => {
            if (code !== 0) reject(new Error(`Worker exited with code ${code}`));
          });
        })
      );
    }

    const chunks = await Promise.all(jobs);
    report = core.mergeBenchmarkReports(chunks, performance.now() - wallStart);
  }

  const sec = Math.max(0.001, report.elapsedMs / 1000);
  const throughput = {
    workers: workerCount,
    matchesPerSec: Number((report.matches / sec).toFixed(1)),
    framesPerSec: Math.round(report.totalFramesSimulated / sec),
    p1HitRate:
      report.p1Hits + report.p2BlocksTaken > 0
        ? Number((report.p1Hits / (report.p1Hits + report.p2BlocksTaken)).toFixed(4))
        : 0,
  };

  const payload = {
    status: "local-practice",
    config: {
      p1: p1Spec.name,
      p2: p2Spec.name,
      p1Char: opts.p1Char,
      p2Char: opts.p2Char,
      roundsToWin: opts.rounds,
      roundSeconds: opts.roundSeconds,
      delayFrames: opts.delay,
      seed: opts.seed,
    },
    throughput,
    report,
  };

  if (opts.json) {
    console.log(JSON.stringify(payload));
  } else {
    console.log(`\n=== NEON KOF ARENA BENCHMARK (${report.matches} matches | ${workerCount} workers) ===`);
    console.log(`Matchup     : ${p1Spec.name} (${opts.p1Char}) vs ${p2Spec.name} (${opts.p2Char}) | BO${opts.rounds * 2 - 1} | ${opts.roundSeconds}s | delay=${opts.delay}f`);
    console.log(`Throughput  : ${(report.elapsedMs / 1000).toFixed(2)}s | ${throughput.matchesPerSec} matches/s | ${throughput.framesPerSec.toLocaleString()} frames/s`);
    console.log(`Record      : P1 ${report.p1Wins}W / ${report.p2Wins}L / ${report.draws}D (WinRate ${(report.p1WinRate * 100).toFixed(2)}%)`);
    console.log(`HP & Combos : P1 AvgHP ${(report.avgP1HpPct * 100).toFixed(1)}% | P2 AvgHP ${(report.avgP2HpPct * 100).toFixed(1)}% | MaxCombo P1 ${report.avgMaxComboP1.toFixed(2)} / P2 ${report.avgMaxComboP2.toFixed(2)}`);
    console.log(`Diagnostics : Hits ${report.p1Hits} (HitRate ${(throughput.p1HitRate * 100).toFixed(1)}%) | Taken ${report.p1HitsTaken} | JustGuard ${report.totalJustGuardsP1} | Throws ${report.p1ThrowsLanded}/${report.p1ThrowsTaken} (Tech ${report.p1ThrowTechs}) | GuardBreakTaken ${report.p1GuardBreaksTaken} | BudgetExceed ${report.totalBudgetExceedsP1}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
