import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const original = readFileSync(new URL('../neon-kof-referee/match-core.mjs', import.meta.url), 'utf8');
const fighterBytes = 56;
const pairBytes = 2 * fighterBytes;
const fpFields = ['x', 'y', 'vx', 'vy', 'airJuggleCount', 'airJumpsUsed'];
const inputPatchFields = ['vx', 'vy', 'airJuggleCount', 'airJumpsUsed', 'grounded', 'crouching', 'state'];
const GROUND = 1, CROUCH = 2, TITAN = 4, RIGHT = 8, LANDED = 16;
const COMBO = 32, STUN_DRAG = 64, IDLE_DRAG = 128, NO_PUSH = 256, NO_TURN = 512;
const states = {
  idle: IDLE_DRAG, crouch: IDLE_DRAG, ko: IDLE_DRAG | NO_PUSH | NO_TURN,
  victory: IDLE_DRAG,
  hitstun: COMBO | STUN_DRAG, knockdown: COMBO | STUN_DRAG | NO_TURN,
  block: STUN_DRAG, guardCrush: STUN_DRAG, throwTech: STUN_DRAG,
  roll: NO_PUSH | NO_TURN, grabbed: NO_PUSH, attack: NO_TURN,
  jump: 0, dash: 0, walk: 0, backdash: 0, wakeup: 0,
};
const stateNames = Object.keys(states);

// Execute the original function bodies in isolation. There is no hand-written
// JS mirror of their calculations and no import of their transitive dependencies.
function sourceLine(pattern) {
  const match = original.match(pattern);
  assert.ok(match, 'public source shape changed: ' + pattern);
  return match[0];
}
const constants = ['GROUND_Y', 'STAGE_LEFT_BOUND', 'STAGE_RIGHT_BOUND', 'GRAVITY', 'AIR_GRAVITY_COMBO_STEP'];
const declarations = constants.map(name => sourceLine(new RegExp('^const ' + name + ' = .*;$', 'm')));
const fnNames = ['pushboxWidth', 'pushboxHeight', 'integrateFighterPhysics', 'resolvePushboxes', 'updateFacing', 'canTurn'];
const bodies = fnNames.map(name => sourceLine(new RegExp(String.raw`^function ${name}\([^\r\n]*\) \{[\s\S]*?^\}`, 'm')));
const oracleSource = [...declarations, ...bodies].join('\n');
const sourceHash = createHash('sha256').update(oracleSource.replace(/\r\n/g, '\n')).digest('hex');
const { integrateFighterPhysics, resolvePushboxes, updateFacing } = new Function(
  oracleSource + '\nreturn {integrateFighterPhysics, resolvePushboxes, updateFacing};',
)();

function fighter(overrides = {}) {
  return { x: 600, y: 580, vx: 0, vy: 0, airJuggleCount: 0, airJumpsUsed: 0,
    grounded: true, crouching: false, facing: 1, state: 'idle', characterId: 'kaze', ...overrides };
}
function packFighter(buffer, offset, f, landed) {
  for (let i = 0; i < fpFields.length; ++i) buffer.writeDoubleLE(f[fpFields[i]], offset + 8 * i);
  assert.ok(Object.hasOwn(states, f.state), 'unmapped input state ' + f.state);
  const flags = (f.grounded ? GROUND : 0) | (f.crouching ? CROUCH : 0) |
    (f.characterId === 'titan' ? TITAN : 0) | (f.facing === 1 ? RIGHT : 0) |
    (landed ? LANDED : 0) | states[f.state];
  buffer.writeUInt32LE(flags, offset + 48);
}
function runOracle(phases, ticks, period, trace) {
  const n = phases[0].length;
  const b = Buffer.alloc(n * (trace ? ticks : 1) * pairBytes);
  for (let lane = 0; lane < n; ++lane) {
    const p1 = { ...phases[0][lane][0] }, p2 = { ...phases[0][lane][1] };
    let phase = 0, untilPatch = period;
    for (let tick = 0; tick < ticks; ++tick) {
      if (untilPatch === 0) {
        phase = (phase + 1) % phases.length;
        const [a, b] = phases[phase][lane];
        for (const key of inputPatchFields) {
          p1[key] = a[key];
          p2[key] = b[key];
        }
        untilPatch = period;
      }
      --untilPatch;
      const landed1 = integrateFighterPhysics(p1);
      const landed2 = integrateFighterPhysics(p2);
      resolvePushboxes(p1, p2);
      updateFacing(p1, p2);
      if (trace || tick + 1 === ticks) {
        const offset = (trace ? tick * n + lane : lane) * pairBytes;
        packFighter(b, offset, p1, landed1);
        packFighter(b, offset + fighterBytes, p2, landed2);
      }
    }
  }
  return b;
}
function inputBuffer(phases, ticks, period) {
  const n = phases[0].length;
  const b = Buffer.alloc(16 + phases.length * n * pairBytes);
  for (const [index, word] of [n, ticks, period, phases.length].entries()) b.writeUInt32LE(word, 4 * index);
  let offset = 16;
  for (const phase of phases) {
    assert.equal(phase.length, n, 'ragged phases');
    for (const [p1, p2] of phase) {
      packFighter(b, offset, p1, false);
      packFighter(b, offset + fighterBytes, p2, false);
      offset += pairBytes;
    }
  }
  return b;
}
function explainMismatch(actual, expected, n, labels, description) {
  assert.equal(actual.length, expected.length, description + ': GPU wrote the wrong number of states');
  if (actual.equals(expected)) return;
  const first = actual.findIndex((byte, i) => byte !== expected[i]);
  const pair = Math.floor(first / pairBytes), side = (first % pairBytes) >= fighterBytes ? 1 : 0;
  const offset = pair * pairBytes + side * fighterBytes;
  const fieldOffset = (first - offset) & ~7;
  const field = fpFields[fieldOffset / 8] ?? 'flags/padding';
  const read = fieldOffset / 8 < fpFields.length ? 'readDoubleLE' : 'readUInt32LE';
  assert.fail(JSON.stringify({ description, tick: Math.floor(pair / n), lane: pair % n,
    name: labels?.[pair % n], fighter: side + 1, field,
    expected: expected[read](offset + fieldOffset), actual: actual[read](offset + fieldOffset),
    expectedHex: expected.subarray(offset + fieldOffset, offset + fieldOffset + 8).toString('hex'),
    actualHex: actual.subarray(offset + fieldOffset, offset + fieldOffset + 8).toString('hex') }));
}

function nextPositive(x, delta) {
  const b = Buffer.allocUnsafe(8);
  b.writeDoubleLE(x);
  b.writeBigUInt64LE(b.readBigUInt64LE() + BigInt(delta));
  return b.readDoubleLE();
}
function singleCases() {
  const pairs = [], labels = [];
  function add(label, a, b = { x: 1080, facing: -1 }) {
    labels.push(label);
    pairs.push([fighter(a), fighter(b)]);
  }
  for (const state of stateNames) {
    add(state + ' grounded drag', { state, vx: -0.19, vy: -0, airJumpsUsed: 2 });
    add(state + ' airborne gravity/turn lock', { state, grounded: false, y: 573.2, vy: -0.13, vx: 0.27, airJuggleCount: 3, airJumpsUsed: 2, facing: -1 });
    add(state + ' overlap/turn eligibility', { state, x: 650, facing: 1 }, { x: 645, facing: -1 });
  }
  for (const delta of [-1, 0, 1]) {
    for (const coef of [0.8, 0.72]) {
      const vx = nextPositive(0.15 / coef, delta);
      add('drag threshold ' + coef + ' delta ' + delta, { state: coef === 0.8 ? 'block' : 'idle', vx },
        { x: 1090, state: coef === 0.8 ? 'throwTech' : 'victory', vx: -vx, facing: -1 });
    }
    add('landing threshold ' + delta, { y: nextPositive(580, delta), grounded: false, airJumpsUsed: 2 });
    add('wall threshold ' + delta, { x: nextPositive(70, delta), state: 'walk', vx: -0 },
      { x: nextPositive(1210, delta), state: 'walk', vx: 0, facing: -1 });
    add('facing deadband ' + delta, { x: 640, facing: -1 }, { x: nextPositive(640.5, delta), state: 'grabbed', facing: 1 });
    for (const [left, right, spacing] of [['kaze', 'kaze', 44], ['titan', 'kaze', 50], ['titan', 'titan', 56]]) {
      add('strict horizontal touch ' + spacing + ' delta ' + delta, { x: 640, characterId: left },
        { x: nextPositive(640 + spacing, delta), characterId: right, facing: -1 });
    }
    add('standing vs air touch ' + delta, { x: 640 }, { x: 643, y: nextPositive(484, delta), grounded: false });
    add('crouching vs air touch ' + delta, { x: 640, crouching: true }, { x: 643, y: nextPositive(506, delta), grounded: false });
    add('air vs air touch ' + delta, { x: 640, y: 523, grounded: false }, { x: 643, y: nextPositive(467, delta), grounded: false });
  }
  add('takeoff leaves grounded before next gravity', { vx: 3, vy: -3 });
  add('grounded downward speed resets without landing', { vy: 3, airJumpsUsed: 2 });
  add('sign of zero and subnormal round', { state: 'walk', vx: -0, vy: -0, airJumpsUsed: -0 },
    { x: 1000, grounded: false, y: 550, vx: Number.MIN_VALUE, vy: -Number.MIN_VALUE });
  add('velocity at exact bounds survives', { x: 71, vx: -1, state: 'walk' }, { x: 1209, vx: 1, state: 'walk' });
  add('outward velocity beyond bounds clears', { x: 71, vx: -2, state: 'walk' }, { x: 1209, vx: 2, state: 'walk' });
  add('inward velocity for a clamped synthetic input survives', { x: 66, vx: 2, state: 'walk' }, { x: 1214, vx: -2, state: 'walk' });
  for (const x of [70, 640, 1210]) for (const facing of [-1, 1]) {
    add('equal position push, x=' + x + ', facing=' + facing, { x, facing, characterId: 'titan' }, { x, facing: -facing });
  }
  for (const [x1, x2] of [[70, 76], [76, 70], [1204, 1210], [1210, 1204]]) {
    add('second push at corner ' + x1 + '/' + x2, { x: x1 }, { x: x2, characterId: 'titan' });
  }
  return { pairs, labels };
}
function random(seed) {
  let s = seed;
  return () => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
}
function fixture(n, phaseCount, seed) {
  const rand = random(seed);
  const pick = xs => xs[Math.floor(rand() * xs.length)];
  function sample(x) {
    const grounded = rand() < 0.68;
    return fighter({
      x, grounded, y: grounded ? 580 : 460 + rand() * 120,
      vx: 22 * rand() - 11, vy: grounded ? 0 : 28 * rand() - 20,
      state: pick(stateNames), crouching: rand() < 0.28, facing: pick([-1, 1]),
      airJumpsUsed: rand() < 0.5 ? 0 : 1, airJuggleCount: Math.floor(rand() * 7),
      characterId: rand() < 0.25 ? 'titan' : 'kaze',
    });
  }
  return Array.from({ length: phaseCount }, () => Array.from({ length: n }, () => {
    const x1 = pick([70 + rand() * 15, 1195 + rand() * 15, 70 + rand() * 1140]);
    const x2 = rand() < 0.65 ? x1 + (rand() * 130 - 65) : 70 + rand() * 1140;
    return [sample(x1), sample(x2)];
  }));
}

function checkGpu(description, phases, ticks, period, trace, repetitions = 1, labels) {
  const n = phases[0].length;
  const dir = mkdtempSync(join(here, 'run-'));
  const inputPath = join(dir, 'input.bin'), outputPath = join(dir, 'output.bin');
  try {
    writeFileSync(inputPath, inputBuffer(phases, ticks, period));
    const result = spawnSync(join(here, 'gpu-physics.exe'), [inputPath, outputPath, trace ? 'trace' : 'final', String(repetitions)],
      { cwd: here, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
    assert.equal(result.status, 0, 'CUDA runner must complete: ' + (result.error ?? result.stderr));
    const data = JSON.parse(result.stdout);
    assert.equal(data.backend, 'CUDA Driver PTX');
    assert.ok(data.device.length > 0 && data.kernel_ms.length === repetitions && data.kernel_ms.every(t => t > 0));
    assert.deepEqual([data.matches, data.ticks, data.period, data.phases, data.trace], [n, ticks, period, phases.length, trace]);
    const start = performance.now();
    const expected = runOracle(phases, ticks, period, trace);
    const oracleMs = performance.now() - start;
    explainMismatch(readFileSync(outputPath), expected, n, labels, description);
    console.log(JSON.stringify({ description, compared_pairs: n * (trace ? ticks : 1),
      js_oracle_ms: Number(oracleMs.toFixed(3)), ...data }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(JSON.stringify({ oracle_sha256: sourceHash, node: process.version }));
if (process.argv[2] === 'bench') {
  assert.ok(process.argv.length <= 7, 'usage: node verify.mjs bench [matches ticks repetitions period]');
  const defaults = [20000, 5940, 7, 47];
  const [n, ticks, reps, period] = defaults.map((value, i) => Number(process.argv[3 + i] ?? value));
  assert.ok(Number.isInteger(n) && n >= 1 && n <= 100000);
  assert.ok(Number.isInteger(ticks) && ticks >= 1 && ticks <= 10000);
  assert.ok(Number.isInteger(reps) && reps >= 1 && reps <= 31);
  assert.ok(Number.isInteger(period) && period >= 1 && period <= 10000);
  checkGpu('warm batch with periodic synthetic updates, final parity', fixture(n, 8, 0x834e29aa), ticks, period, false, reps);
} else {
  assert.equal(process.argv[2], undefined, 'usage: node verify.mjs [bench [matches ticks repetitions period]]');
  const { pairs, labels } = singleCases();
  checkGpu('directed one-tick boundary cases', [pairs], 1, 1, true, 1, labels);
  checkGpu('random one-tick inputs', [fixture(8193, 1, 0x23c4af0b)[0]], 1, 1, true);
  checkGpu('multi-state chained traces with patch wraparound', fixture(129, 8, 0x834e29aa), 2048, 47, true);
  checkGpu('5940-tick chained traces', fixture(17, 8, 0x130a7467), 5940, 47, true);
  checkGpu('5940-tick final output', fixture(17, 8, 0x130a7467), 5940, 47, false);
}
