import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { OFFICIAL_RULES } from '../neon-kof-fairplay/fairplay/schedule.mjs';
import { createBenchmarkScriptAgent, runHeadlessBenchmark } from './match-core.mjs';

const workerLimit = Math.min(24, availableParallelism());

export function officialWorkerCount(value = process.env.NEON_KOF_JUDGE_WORKERS) {
  if (value === undefined) return workerLimit;
  const count = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(count) || count < 1 || count > workerLimit) {
    throw Error('NEON_KOF_JUDGE_WORKERS 必须在 1 至 ' + workerLimit + ' 之间');
  }
  return count;
}

export async function prepareOfficialSeats(entrants, programs) {
  let makeCoach;
  if (entrants.some(entrant => entrant.type === 'coach')) {
    const { officialCoach } = await import('./coach-store.mjs');
    makeCoach = level => officialCoach(programs, level);
  }
  const [a, b] = entrants.map(entrant => entrant.type === 'coach'
    ? makeCoach(entrant.level)
    : createBenchmarkScriptAgent(entrant.source, {
      compilePrefix: '拒绝提交 · ', faultPrefix: '判负，整次提交无有效成绩 · '
    }));
  // Adjust only coach seeds. Public scripts reset memory and ignore the supplied seed.
  const swap = (agent, entrant, offset) => entrant.type === 'coach'
    ? { ...agent, reset: seed => agent.reset(seed + offset) }
    : agent;
  return [
    { p1Agent: a, p2Agent: b },
    { p1Agent: swap(b, entrants[1], 1), p2Agent: swap(a, entrants[0], -1) }
  ];
}

function evaluateChunk(rows, seats) {
  const results = [];
  for (const { index, game } of rows) {
    try {
      const report = runHeadlessBenchmark({
        matches: 1, baseSeed: game.seed,
        p1Char: game.swapped ? game.b : game.a,
        p2Char: game.swapped ? game.a : game.b,
        roundsToWin: OFFICIAL_RULES.roundsToWin, roundFrames: OFFICIAL_RULES.roundFrames,
        ...seats[Number(game.swapped)],
      });
      const win = game.swapped ? report.p2Wins : report.p1Wins;
      const loss = game.swapped ? report.p1Wins : report.p2Wins;
      results.push({ index, row: { ...game, result: win ? 'A' : loss ? 'B' : 'draw', frames: report.totalFramesSimulated } });
    } catch (error) {
      return { results, failure: { index, message: error.message } };
    }
  }
  return { results };
}

function receiveResult(worker) {
  return new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => reject(Error('正式赛工作线程提前退出 · ' + code)));
  });
}

function mergeChunks(chunks, expectedLength) {
  const failure = chunks.reduce((first, chunk) => {
    const here = chunk.failure;
    return here && (!first || here.index < first.index) ? here : first;
  }, null);
  if (failure) throw Error(failure.message);
  const games = Array(expectedLength).fill(null);
  for (const chunk of chunks) {
    for (const { index, row } of chunk.results) {
      if (games[index] !== null) throw Error('正式赛工作线程返回的局号无效');
      games[index] = row;
    }
  }
  if (games.includes(null)) throw Error('正式赛工作线程缺少成绩');
  return games;
}

export async function evaluateOfficialGames(games, entrants, { workers = 1, prepared, programs } = {}) {
  if (!Number.isSafeInteger(workers) || workers < 1 || workers > workerLimit) {
    throw Error('正式赛工作线程数无效');
  }
  const rows = games.map((game, index) => ({ game, index }));
  if (workers === 1 || games.length <= 1) {
    return mergeChunks([evaluateChunk(rows, prepared ?? await prepareOfficialSeats(entrants, programs))], games.length);
  }
  const width = Math.min(workers, games.length);
  const chunks = Array.from({ length: width }, () => []);
  // Whole blocks have one sample of every character pair and both seat orders.
  const stride = games.length >= width * 32 ? 32 : 1;
  for (const row of rows) chunks[Math.floor(row.index / stride) % width].push(row);
  const active = [];
  try {
    const outcomes = await Promise.all(chunks.map(async chunk => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { kind: 'neon-kof-formal-batch', chunk, entrants, programs },
      });
      active.push(worker);
      return receiveResult(worker);
    }));
    return mergeChunks(outcomes, games.length);
  } finally {
    await Promise.all(active.map(worker => worker.terminate()));
  }
}

if (!isMainThread && workerData?.kind === 'neon-kof-formal-batch') {
  const { chunk, entrants, programs } = workerData;
  parentPort.postMessage(evaluateChunk(chunk, await prepareOfficialSeats(entrants, programs)));
}
