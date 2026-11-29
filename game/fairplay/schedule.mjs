import { createHash } from 'node:crypto';

const CHARACTERS = ['kaze', 'titan', 'rin', 'zero'];
const SEEDS_PER_PAIR = 32;
export const RESULT_KIND = 'neon-result/2';
export const OFFICIAL_RULES = Object.freeze({
  roundsToWin: 1,
  roundFrames: 5940,
  scriptDelay: 4,
  budget: 20000,
  seedsPerPair: SEEDS_PER_PAIR,
  matches: CHARACTERS.length ** 2 * SEEDS_PER_PAIR * 2
});

export function* officialSchedule(nonce) {
  if (typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce)) throw Error('场次 nonce 无效');
  const prefix = createHash('sha256').update('neon-kof/schedule/2\0').update(Buffer.from(nonce, 'hex'));
  const used = new Set();
  let counter = 0;
  for (let sample = 1; sample <= SEEDS_PER_PAIR; sample++) {
    for (const a of CHARACTERS) {
      for (const b of CHARACTERS) {
        let seed;
        do {
          seed = prefix.copy().update(String(counter++)).digest().readUInt32BE(0);
        } while (used.has(seed));
        used.add(seed);
        yield { sample, a, b, swapped: false, seed };
        yield { sample, a, b, swapped: true, seed };
      }
    }
  }
}

export function validateOfficialResult(payload) {
  for (const [key, value] of Object.entries(OFFICIAL_RULES)) {
    if (payload.rules?.[key] !== value) throw Error('正式赛制参数不符 · ' + key);
  }
  if (!Array.isArray(payload.games) || payload.games.length !== OFFICIAL_RULES.matches) {
    throw Error('正式成绩须包含 ' + OFFICIAL_RULES.matches + ' 局');
  }
  const totals = { A: 0, B: 0, draw: 0 };
  let index = 0;
  for (const expected of officialSchedule(payload.nonce)) {
    const game = payload.games[index++];
    if (!game || Object.keys(expected).some(key => game[key] !== expected[key])) {
      throw Error('角色、种子或换位顺序不符 · 第 ' + index + ' 局');
    }
    if (typeof game.result !== 'string' || !Object.hasOwn(totals, game.result) || !Number.isSafeInteger(game.frames) || game.frames < 1) {
      throw Error('逐局成绩无效 · 第 ' + index + ' 局');
    }
    totals[game.result]++;
  }
  if (totals.A !== payload.wins || totals.B !== payload.losses || totals.draw !== payload.draws) {
    throw Error('逐局记录与总比分不一致');
  }
}
