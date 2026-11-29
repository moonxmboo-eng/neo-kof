import {randomInt} from 'node:crypto';
import {MatchSimulation, ObservationPipeline, buildObservation, compileBotScript, createBenchmarkScriptAgent, listCharacters, runHeadlessBenchmark} from './match-core.mjs';
import {BUTTONS} from '../neon-kof-fairplay/dist/fair/engine.mjs';
import {officialCoach} from './coach-store.mjs';

const levels = ['T0','L1','L2','L3','L4','L5'];
const characters = listCharacters().map(c => c.id);
const behaviors = ['stand','crouch','jump','guardAll','counterLight','counterDP','counterRoll'];
const sides = ['p1','p2'];

export function exact(obj, keys) {
  if (!obj || Array.isArray(obj) || typeof obj !== 'object' || Object.keys(obj).some(k => !keys.includes(k))) {
    throw Error('请求包含未公开的字段');
  }
}
function oneOf(value, choices) {
  if (!choices.includes(value)) throw Error('比赛选项无效');
  return value;
}
function integer(value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw Error('比赛数值超出范围');
  return value;
}
export function contestant(spec, human) {
  if (spec?.kind === 'script') {
    exact(spec, ['kind','source']);
    if (typeof spec.source !== 'string' || Buffer.byteLength(spec.source) > 32768) throw Error('参赛脚本限 32 KiB');
    return;
  }
  if (spec?.kind === 'coach') {
    exact(spec, ['kind','level','behavior']);
    oneOf(spec.level, levels);
    if (spec.behavior !== undefined) oneOf(spec.behavior, spec.level === 'T0' ? behaviors : ['stand']);
    return;
  }
  exact(spec, ['kind']);
  if (spec.kind !== 'human' || !human) throw Error('参赛方式无效');
}
function agent(spec, programs, benchmark = false) {
  if (spec.kind === 'coach') return officialCoach(programs, spec.level, spec.behavior);
  if (spec.kind === 'human') return null;
  if (benchmark) return createBenchmarkScriptAgent(spec.source, {
    compilePrefix: '脚本编译失败 · ', faultPrefix: '参赛脚本无效 · '
  });
  const compiled = compileBotScript(spec.source);
  if (compiled.compileError) throw Error('脚本编译失败 · ' + compiled.compileError);
  return {
    delayFrames:4, reset:() => compiled.resetMemory(),
    decide(obs) {
      const result = compiled.execute(obs);
      if (result.error) throw Error('参赛脚本无效 · ' + result.error);
      return result;
    }
  };
}
export function validateMatch(body, live) {
  const base = ['p1','p2','p1Char','p2Char','rounds','roundSeconds'];
  exact(body, live ? [...base,'training','continuation'] : [...base,'matches']);
  for (const side of sides) {
    contestant(body[side], live);
    oneOf(body[side+'Char'], live ? characters : [...characters,'all']);
  }
  if (!sides.some(side => body[side].kind === 'coach')) throw Error('双方均为玩家脚本或手操时请使用本地练习');
  integer(body.rounds, 1, 3);
  integer(body.roundSeconds, 10, 300);
  if (!live) return integer(body.matches, 1, 1024);
  if (body.continuation !== undefined && (typeof body.continuation !== 'string' || !/^[0-9a-f]{48}$/.test(body.continuation))) throw Error('续局凭据无效');
  if (body.training !== undefined) {
    exact(body.training, ['infiniteTime','autoRefillHp','autoFullMeter']);
    if (!sides.some(side => body[side].kind==='coach' && body[side].level==='T0') ||
        Object.values(body.training).some(v => typeof v !== 'boolean')) throw Error('训练选项仅适用于 T0');
  }
}
export function runPractice(body, programs) {
  validateMatch(body,false);
  const result = runHeadlessBenchmark({
    matches:body.matches, p1Char:body.p1Char, p2Char:body.p2Char, roundsToWin:body.rounds,
    roundFrames:body.roundSeconds*60, baseSeed:randomInt(0x100000000),
    p1Agent:agent(body.p1,programs,true), p2Agent:agent(body.p2,programs,true)
  });
  const allowed = [
    'matches','p1Wins','p2Wins','draws','p1WinRate','avgP1HpPct','avgP2HpPct','avgMaxComboP1','avgMaxComboP2',
    'totalJustGuardsP1','totalJustGuardsP2','totalBudgetExceedsP1','totalBudgetExceedsP2','p1Hits','p1HitsTaken',
    'p1BlocksTaken','p2BlocksTaken','p1ThrowsLanded','p1ThrowsTaken','p1ThrowTechs','p1GuardBreaksTaken','p1Bursts',
    'p1SuperFlashes','avgP1DamageDealt','avgP1DamageTaken','avgMatchFrames','totalFramesSimulated','elapsedMs'
  ];
  return Object.fromEntries(allowed.map(key => [key,result[key]]));
}

function humanInput(input) {
  exact(input, BUTTONS);
  if (Object.values(input).some(v => typeof v !== 'boolean') || input.left && input.right ||
      input.up && input.down || input.forward && input.back || (input.left || input.right) && (input.forward || input.back)) {
    throw Error('输入按键无效');
  }
  return input;
}
const eventTypes = new Set(['hit','block','justGuard','guardCrush','armorAbsorb','throwTech','guardBurst','roundEnd','matchEnd']);
const eventFields = ['type','actor','target','winner','damage','frame','x','y','tier','comboCount'];
function visibleEvents(events) {
  return events.filter(e => eventTypes.has(e.type)).map(e => Object.fromEntries(eventFields.filter(k => Object.hasOwn(e,k)).map(k => [k,e[k]])));
}
const box = () => ({pushbox:null,hurtbox:null,hitbox:null});
export function createLive(body, programs, carried) {
  validateMatch(body,true);
  const seed = randomInt(0x100000000);
  const sim = new MatchSimulation({p1Char:body.p1Char, p2Char:body.p2Char, roundsToWin:body.rounds,
    roundFrames:body.roundSeconds*60, training:body.training, seed});
  if (carried) sim.debugSetFighterState('p1',carried);
  const bot = {}, pipe = {};
  for (const side of sides) {
    bot[side] = agent(body[side],programs);
    pipe[side] = new ObservationPipeline(bot[side]?.delayFrames ?? 0);
    bot[side]?.reset(seed + (side==='p1'?1:2));
  }
  function view() {
    const world = sim.getHeadlessView();
    const left = buildObservation(world,'p1'), right = buildObservation(world,'p2');
    const publicSide = {p1:right.opponent,p2:left.opponent};
    const boxes = {p1:box(), p2:box()};
    const debug = sim.getDebugSnapshot().boxes;
    for (const side of sides) {
      boxes[side].pushbox = debug[side].pushbox;
      if (body.training && body[side].kind!=='coach') boxes[side]=debug[side];
    }
    const snapshot = {frame:world.frame, roundFrame:world.roundFrame, roundTimerFrames:world.roundTimerFrames,
      score:{...sim.score}, roundOver:sim.roundOver, roundOverTimer:sim.roundOverTimer, matchOver:sim.isMatchOver(),
      matchResult:sim.getMatchResult(),
      ...publicSide, projectiles:left.projectiles.map(p=>({...p,color:'#7acfff'})), boxes};
    const observations = {};
    for (const side of sides) {
      if (body[side].kind !== 'coach') observations[side] = pipe[side].peekLatest() ?? (side==='p1'?left:right);
    }
    return {snapshot, observations, history:body.p1.kind==='human' && body.training ? sim.getInputHistory('p1') : []};
  }
  return {body, view, sim,
    step(command) {
      exact(command,['frame','inputs']);
      if (command.frame !== sim.getFrame() || sim.isMatchOver()) throw Error('帧序号或场次状态无效');
      if (!Array.isArray(command.inputs)) throw Error('需要逐帧输入列表');
      integer(command.inputs.length,1,8);
      const humans = sides.filter(side => body[side].kind === 'human');
      for (const sample of command.inputs) {
        exact(sample,humans);
        for (const side of humans) humanInput(sample[side]);
      }
      const events = [];
      for (let tick=0; tick<command.inputs.length && !sim.isMatchOver(); tick++) {
        const state = sim.getHeadlessView();
        const inputs = {};
        for (const side of sides) {
          const obs=pipe[side].sampleAndReadRaw(state,side);
          inputs[side]=bot[side] ? bot[side].decide(obs).action : command.inputs[tick][side];
        }
        events.push(...visibleEvents(sim.stepHeadless(inputs.p1,inputs.p2)));
      }
      return {...view(), events};
    }
  };
}