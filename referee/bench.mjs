import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { officialSchedule } from './neon-kof-fairplay/fairplay/schedule.mjs';
import { evaluateOfficialGames, officialWorkerCount, prepareOfficialSeats } from './neon-kof-referee/formal-batch.mjs';

const sample = new URL('../game/bots/sample-bot.js', import.meta.url);
const roundMs = ms => Math.round(ms * 10) / 10;

async function main() {
  const start = performance.now();
  const { values } = parseArgs({ options: {
    sets: { type: 'string', default: '1' },
    workers: { type: 'string' },
    p1: { type: 'string' },
    p2: { type: 'string' },
  } });
  const sets = Number(values.sets);
  if (!/^\d+$/.test(values.sets) || !Number.isSafeInteger(sets) || sets < 1 || sets > 100) {
    throw Error('--sets 必须在 1 至 100 之间');
  }
  const workers = officialWorkerCount(values.workers);
  const entrants = [values.p1,values.p2].map(file => ({
    type:'script',source:new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(file ?? sample)),
  }));
  const prepared = await prepareOfficialSeats(entrants);
  const schedule = [];
  for (let set = 0; set < sets; set++) schedule.push(...officialSchedule(set.toString(16).padStart(32,'0')));
  const ready = performance.now();
  const results = await evaluateOfficialGames(schedule,entrants,{workers,prepared});
  const simulated = performance.now();
  const totals = { A:0, B:0, draw:0 };
  let simulatedFrames = 0;
  const rows = results.map(({result,frames}) => {
    totals[result]++;
    simulatedFrames += frames;
    return [result === 'A' ? 0 : result === 'B' ? 1 : 2,frames];
  });
  const digest = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  console.log(JSON.stringify({workers,scheduledMatches:schedule.length,simulatedMatches:results.length,simulatedFrames,
    workerAndSimulationMs:roundMs(simulated-ready),totalMs:roundMs(performance.now()-start),totals,digest}));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
