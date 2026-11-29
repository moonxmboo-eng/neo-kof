import {compileBotScript, compileBenchmarkBotScript} from "../neon-kof-fairplay/dist/fair/runtime.mjs";
const FPS = 60;
const STAGE_WIDTH = 1280;
const GROUND_Y = 580;
const STAGE_LEFT_BOUND = 70;
const STAGE_RIGHT_BOUND = 1210;
const P1_SPAWN_X = 420;
const P2_SPAWN_X = 860;
const ROUND_SECONDS = 99;
const ROUND_FRAMES = ROUND_SECONDS * FPS;
const GRAVITY = 1.05;
const AIR_GRAVITY_COMBO_STEP = 0.12;
const INPUT_BUFFER_FRAMES = 8;
const DIRECTION_HISTORY_FRAMES = 16;
const THROW_RANGE = 95;
const THROW_TECH_LAST_OFFSET = 6;
const GRABBED_VISIBLE_FRAME = 3;
const MOVE_ID_VISIBLE_FRAME = 4;
const JUST_GUARD_WINDOW = 4;
const JUST_GUARD_HITSTOP_REDUCTION = 2;
const MAX_GUARD_GAUGE = 100;
const GUARD_RECOVERY_PER_FRAME = 15 / FPS;
const GUARD_CRUSH_STUN_FRAMES = 40;
const MAX_METER = 300;
const SUPER_COST = 100;
const MAX_SUPER_COST = 200;
const MAX_SUPER_IN_MAX_MODE_COST = 100;
const BURST_COST = 100;
const MAX_MODE_DURATION_FRAMES = 480;
const MAX_MODE_DAMAGE_MULT = 1.15;
const MAX_MODE_METER_GAIN_MULT = 0.5;
const MAX_MODE_SPEED_MULT = 1.12;
const METER_GAIN = {
  specialStartup: 6,
  lightHit: { attacker: 10, defender: 6 },
  lightBlock: { attacker: 5, defender: 4 },
  heavyHit: { attacker: 16, defender: 10 },
  heavyBlock: { attacker: 8, defender: 6 },
  specialHit: { attacker: 18, defender: 12 },
  specialBlock: { attacker: 10, defender: 8 },
  throwHit: { attacker: 14, defender: 10 },
  justGuard: { defender: 25 },
  superHit: { attacker: 0, defender: 14 }
};
const ROLL_DURATION = 20;
const ROLL_INVINCIBLE_FRAMES = 14;
const ROLL_SPEED = 9.5;
const BACKDASH_DURATION = 14;
const BACKDASH_INVINCIBLE_FRAMES = 6;
const BACKDASH_SPEED = 10.5;
const QUICK_RECOVERY_INVINCIBLE_FRAMES = 10;
const SUPER_FLASH_FRAMES = 27;
const MAX_SCRIPT_OPS = 2e4;
const SCRIPT_PERF_WARN_MS = 6;
const EMPTY_RAW_INPUT = {
  left: false,
  right: false,
  up: false,
  down: false,
  light: false,
  heavy: false,
  dodge: false,
  sp1: false,
  sp2: false,
  super: false,
  maxSuper: false,
  burst: false
};
function toBool(v) {
  return v === true;
}
function normalizeActionInput(input, facing, output = {}) {
  if (!input || typeof input !== "object") {
    return Object.assign(output, EMPTY_RAW_INPUT);
  }
  let left = toBool(input.left);
  let right = toBool(input.right);
  const forward = toBool(input.forward);
  const back = toBool(input.back);
  if (forward) {
    if (facing === 1) right = true;
    else left = true;
  }
  if (back) {
    if (facing === 1) left = true;
    else right = true;
  }
  if (left && right) {
    left = false;
    right = false;
  }
  output.left = left;
  output.right = right;
  output.up = toBool(input.up);
  output.down = toBool(input.down);
  output.light = toBool(input.light);
  output.heavy = toBool(input.heavy);
  output.dodge = toBool(input.dodge);
  output.sp1 = toBool(input.sp1);
  output.sp2 = toBool(input.sp2);
  output.super = toBool(input.super);
  output.maxSuper = toBool(input.maxSuper);
  output.burst = toBool(input.burst);
  return output;
}
function rawToNumpadDir(raw, facing) {
  const forward = facing === 1 ? raw.right : raw.left;
  const back = facing === 1 ? raw.left : raw.right;
  const x = forward ? 1 : back ? -1 : 0;
  const y = raw.up ? 1 : raw.down ? -1 : 0;
  return 5 + x + y * 3;
}
function matchMotion(history, pattern) {
  let pIdx = pattern.length - 1;
  for (let i = history.length - 1; i >= 0 && pIdx >= 0; i--) {
    if (history[i] === pattern[pIdx]) {
      pIdx--;
    }
  }
  return pIdx < 0;
}
const BUTTON_KEYS = [
  "light",
  "heavy",
  "dodge",
  "sp1",
  "sp2",
  "super",
  "maxSuper",
  "burst"
];
class InputProcessor {
  prevRaw = { ...EMPTY_RAW_INPUT };
  dirHistory = [];
  buffer = [];
  history = [];
  currentRaw = { ...EMPTY_RAW_INPUT };
  risingEdges = /* @__PURE__ */ new Set();
  constructor(trackHistory = true) {
    this.trackHistory = trackHistory;
    // Preserve the previous frame's input while writing this frame's private record.
    this.benchmarkInputs = trackHistory ? null : [{ ...EMPTY_RAW_INPUT }, { ...EMPTY_RAW_INPUT }];
  }
  normalizeInput(input, facing) {
    const records = this.benchmarkInputs;
    const output = records ? records[Number(this.prevRaw === records[0])] : undefined;
    return normalizeActionInput(input, facing, output);
  }
  reset() {
    this.prevRaw = { ...EMPTY_RAW_INPUT };
    this.currentRaw = { ...EMPTY_RAW_INPUT };
    this.dirHistory = [];
    this.buffer = [];
    this.history = [];
    this.risingEdges.clear();
  }
  getCurrentRaw() {
    return this.currentRaw;
  }
  getHistory() {
    return this.history;
  }
  hasRisingEdge(btn) {
    return this.risingEdges.has(btn);
  }
  pushFrame(raw, facing, freezeBufferDecay) {
    this.currentRaw = raw;
    if (!freezeBufferDecay) {
      for (let i = this.buffer.length - 1; i >= 0; i--) {
        this.buffer[i].ttl -= 1;
        if (this.buffer[i].ttl <= 0) {
          this.buffer.splice(i, 1);
        }
      }
    }
    const dir = rawToNumpadDir(raw, facing);
    this.dirHistory.push(dir);
    if (this.dirHistory.length > DIRECTION_HISTORY_FRAMES) {
      this.dirHistory.shift();
    }
    this.risingEdges.clear();
    let pressedNow;
    for (let i = 0; i < BUTTON_KEYS.length; i++) {
      const key = BUTTON_KEYS[i];
      if (raw[key] && !this.prevRaw[key]) {
        this.risingEdges.add(key);
        (pressedNow ??= []).push(key);
      }
    }
    if (this.trackHistory) {
      const lastEntry = this.history[this.history.length - 1];
      if (lastEntry && !pressedNow && lastEntry.buttons.length === 0 && lastEntry.dir === dir) {
        lastEntry.framesHeld = Math.min(99, lastEntry.framesHeld + 1);
      } else if (pressedNow || !lastEntry || lastEntry.dir !== dir) {
        this.history.push({ dir, buttons: pressedNow ?? [], framesHeld: 1 });
        if (this.history.length > 14) this.history.shift();
      }
    }
    if (pressedNow) {
      const dirForward = facing === 1 ? raw.right : raw.left;
      const dirBack = facing === 1 ? raw.left : raw.right;
      const dirDown = raw.down;
      const had236236 = matchMotion(this.dirHistory, [2, 3, 6, 2, 3, 6]);
      const had236 = matchMotion(this.dirHistory, [2, 3, 6]);
      const had214 = matchMotion(this.dirHistory, [2, 1, 4]);
      const pairedThrow = this.risingEdges.has("light") && (raw.heavy || this.hasRecent("heavy", 2)) || this.risingEdges.has("heavy") && (raw.light || this.hasRecent("light", 2));
      const pairedBurst = this.risingEdges.has("sp1") && (raw.sp2 || this.hasRecent("sp2", 2)) || this.risingEdges.has("sp2") && (raw.sp1 || this.hasRecent("sp1", 2));
      for (const btn of pressedNow) {
        this.buffer.push({
          button: btn,
          ttl: INPUT_BUFFER_FRAMES,
          dirDown,
          dirForward,
          dirBack,
          had236,
          had214,
          had236236,
          pairedThrow,
          pairedBurst
        });
      }
    }
    // Benchmark inputs are private and alternate between two records.
    this.prevRaw = this.trackHistory ? { ...raw } : raw;
  }
  hasRecent(btn, windowFrames) {
    const minTtl = INPUT_BUFFER_FRAMES - windowFrames;
    return this.buffer.some((e) => e.button === btn && e.ttl >= minTtl);
  }
  /**
   * Checks whether the defender has a valid throw-tech (J+K) input, including
   * pre-buffered J+K pressed shortly before being grabbed.
   */
  consumeThrowTech() {
    const idx = this.buffer.findIndex((e) => e.pairedThrow);
    if (idx >= 0) {
      this.buffer = this.buffer.filter(
        (e) => e.button !== "light" && e.button !== "heavy"
      );
      return true;
    }
    return false;
  }
  consumeByPredicate(pred) {
    for (let i = this.buffer.length - 1; i >= 0; i--) {
      if (pred(this.buffer[i])) {
        const [ev] = this.buffer.splice(i, 1);
        return ev;
      }
    }
    return null;
  }
  canUseCancelTier(ctx, nextTier) {
    if (ctx.inNeutral) return true;
    if (ctx.canQuickRecover && nextTier === "dodge") return true;
    if (ctx.inBlockstun && nextTier === "burst") return true;
    if (!ctx.canCancel || !ctx.currentMoveTier) return false;
    const cur = ctx.currentMoveTier;
    if (nextTier === "burst") {
      return cur === "light" || cur === "heavy" || cur === "command" || cur === "special";
    }
    if (nextTier === "heavy" || nextTier === "command") {
      return cur === "light";
    }
    if (nextTier === "special") {
      if (cur === "special" && ctx.hasFollowUp) return true;
      return cur === "light" || cur === "heavy" || cur === "command";
    }
    if (nextTier === "super" || nextTier === "maxSuper") {
      if (cur === "light" || cur === "heavy" || cur === "command") return true;
      if (cur === "special" && ctx.inMaxMode) return true;
      return false;
    }
    return false;
  }
  resolveIntent(ctx) {
    if (this.buffer.length === 0) return null;
    const burstCandidate = this.buffer.find((e) => e.button === "burst" || e.pairedBurst);
    if (burstCandidate) {
      if (ctx.meter >= BURST_COST && this.canUseCancelTier(ctx, "burst")) {
        this.buffer = this.buffer.filter(
          (e) => e.button !== "burst" && !(burstCandidate.pairedBurst && (e.button === "sp1" || e.button === "sp2"))
        );
        return {
          kind: "burst",
          tier: "burst",
          dirForward: burstCandidate.dirForward,
          dirBack: burstCandidate.dirBack,
          dirDown: burstCandidate.dirDown
        };
      }
      if (burstCandidate.button === "burst") {
        this.consumeByPredicate((e) => e.button === "burst");
        return null;
      }
    }
    const maxSuperCandidate = this.buffer.find(
      (e) => e.button === "maxSuper" || e.button === "super" && e.dirDown
    );
    if (maxSuperCandidate) {
      const req = ctx.inMaxMode ? MAX_SUPER_IN_MAX_MODE_COST : MAX_SUPER_COST;
      if (ctx.meter >= req && this.canUseCancelTier(ctx, "maxSuper")) {
        const ev = this.consumeByPredicate(
          (e) => e.button === "maxSuper" || e.button === "super" && e.dirDown
        );
        return {
          kind: "maxSuper",
          tier: "maxSuper",
          dirForward: ev.dirForward,
          dirBack: ev.dirBack,
          dirDown: ev.dirDown
        };
      }
      if (ctx.meter >= SUPER_COST && this.canUseCancelTier(ctx, "super")) {
        const ev = this.consumeByPredicate(
          (e) => e.button === "maxSuper" || e.button === "super" && e.dirDown
        );
        return {
          kind: "super",
          tier: "super",
          dirForward: ev.dirForward,
          dirBack: ev.dirBack,
          dirDown: ev.dirDown
        };
      }
      if (ctx.inNeutral || ctx.canCancel) {
        this.consumeByPredicate(
          (e) => e.button === "maxSuper" || e.button === "super" && e.dirDown
        );
        return null;
      }
    }
    const superBtn = this.buffer.find((e) => e.button === "super");
    if (superBtn) {
      if (ctx.meter >= SUPER_COST && this.canUseCancelTier(ctx, "super")) {
        const ev = this.consumeByPredicate((e) => e.button === "super");
        return {
          kind: "super",
          tier: "super",
          dirForward: ev.dirForward,
          dirBack: ev.dirBack,
          dirDown: ev.dirDown
        };
      }
      if (ctx.inNeutral || ctx.canCancel) {
        this.consumeByPredicate((e) => e.button === "super");
        return null;
      }
    }
    const motionSuper = this.buffer.find(
      (e) => (e.button === "light" || e.button === "heavy") && e.had236236
    );
    if (motionSuper) {
      if (ctx.meter >= SUPER_COST && this.canUseCancelTier(ctx, "super")) {
        const ev = this.consumeByPredicate(
          (e) => (e.button === "light" || e.button === "heavy") && e.had236236
        );
        return {
          kind: "super",
          tier: "super",
          dirForward: ev.dirForward,
          dirBack: ev.dirBack,
          dirDown: ev.dirDown
        };
      }
      if (this.canUseCancelTier(ctx, "special")) {
        const ev = this.consumeByPredicate(
          (e) => (e.button === "light" || e.button === "heavy") && e.had236236
        );
        return {
          kind: "sp1",
          tier: "special",
          dirForward: ev.dirForward,
          dirBack: ev.dirBack,
          dirDown: ev.dirDown
        };
      }
    }
    const sp2Candidate = this.buffer.find(
      (e) => e.button === "sp2" || (e.button === "light" || e.button === "heavy") && e.had214
    );
    if (sp2Candidate && this.canUseCancelTier(ctx, "special")) {
      const ev = this.consumeByPredicate((e) => e === sp2Candidate);
      return {
        kind: "sp2",
        tier: "special",
        dirForward: ev.dirForward,
        dirBack: ev.dirBack,
        dirDown: ev.dirDown
      };
    }
    const sp1Candidate = this.buffer.find(
      (e) => e.button === "sp1" || (e.button === "light" || e.button === "heavy") && e.had236
    );
    if (sp1Candidate && this.canUseCancelTier(ctx, "special")) {
      const ev = this.consumeByPredicate((e) => e === sp1Candidate);
      const isAlt = ev.button === "sp1" && ev.dirDown;
      return {
        kind: isAlt ? "sp1Alt" : "sp1",
        tier: "special",
        dirForward: ev.dirForward,
        dirBack: ev.dirBack,
        dirDown: ev.dirDown
      };
    }
    const throwCandidate = this.buffer.find((e) => e.pairedThrow);
    if (throwCandidate && ctx.grounded && ctx.inNeutral && ctx.distance <= THROW_RANGE) {
      this.buffer = this.buffer.filter(
        (e) => e.button !== "light" && e.button !== "heavy"
      );
      return {
        kind: "throw",
        tier: "command",
        dirForward: throwCandidate.dirForward,
        dirBack: throwCandidate.dirBack,
        dirDown: throwCandidate.dirDown
      };
    }
    const dodgeCandidate = this.buffer.find((e) => e.button === "dodge");
    if (dodgeCandidate && this.canUseCancelTier(ctx, "dodge")) {
      const ev = this.consumeByPredicate((e) => e.button === "dodge");
      return {
        kind: "dodge",
        tier: "dodge",
        dirForward: ev.dirForward,
        dirBack: ev.dirBack,
        dirDown: ev.dirDown
      };
    }
    const cmdCandidate = this.buffer.find(
      (e) => e.button === "heavy" && e.dirForward && !e.dirDown && ctx.grounded
    );
    if (cmdCandidate && this.canUseCancelTier(ctx, "command")) {
      const ev = this.consumeByPredicate((e) => e === cmdCandidate);
      return {
        kind: "commandAttack",
        tier: "command",
        dirForward: ev.dirForward,
        dirBack: ev.dirBack,
        dirDown: ev.dirDown
      };
    }
    const heavyCandidate = this.buffer.find((e) => e.button === "heavy");
    if (heavyCandidate && this.canUseCancelTier(ctx, "heavy")) {
      const ev = this.consumeByPredicate((e) => e === heavyCandidate);
      return {
        kind: "heavy",
        tier: "heavy",
        dirForward: ev.dirForward,
        dirBack: ev.dirBack,
        dirDown: ev.dirDown
      };
    }
    const lightCandidate = this.buffer.find((e) => e.button === "light");
    if (lightCandidate && this.canUseCancelTier(ctx, "light")) {
      const ev = this.consumeByPredicate((e) => e === lightCandidate);
      return {
        kind: "light",
        tier: "light",
        dirForward: ev.dirForward,
        dirBack: ev.dirBack,
        dirDown: ev.dirDown
      };
    }
    return null;
  }
}
function rectsOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}
function circleIntersectsRect(cx, cy, r, rect) {
  const closestX = Math.max(rect.x, Math.min(cx, rect.x + rect.w));
  const closestY = Math.max(rect.y, Math.min(cy, rect.y + rect.h));
  const dx = cx - closestX;
  const dy = cy - closestY;
  return dx * dx + dy * dy <= r * r;
}
function pushboxWidth(f) {
  return f.characterId === "titan" ? 56 : 44;
}
function pushboxHeight(f) {
  return f.grounded ? f.crouching ? 74 : 96 : 56;
}
function getPushbox(f) {
  const w = pushboxWidth(f);
  const h = pushboxHeight(f);
  return {
    x: f.x - w / 2,
    y: f.y - h,
    w,
    h
  };
}
function getHurtbox(f) {
  if (f.state === "ko" || f.state === "knockdown" || f.state === "wakeup" || f.state === "grabbed" || f.invincibleFrames > 0) {
    return null;
  }
  const w = f.characterId === "titan" ? 74 : 58;
  const h = f.crouching ? 88 : f.grounded ? 132 : 112;
  return {
    x: f.x - w / 2,
    y: f.y - h,
    w,
    h
  };
}
function getActiveHitbox(f, move) {
  if (f.state !== "attack" || !move) return null;
  const activeStart = move.startup;
  const activeEnd = move.startup + move.active - 1;
  if (f.moveFrame < activeStart || f.moveFrame > activeEnd) {
    return null;
  }
  const hb = move.hitbox;
  const centerX = f.x + f.facing * hb.offsetX;
  const centerY = f.y - hb.offsetY;
  return {
    x: centerX - hb.w / 2,
    y: centerY - hb.h / 2,
    w: hb.w,
    h: hb.h
  };
}
function integrateFighterPhysics(f) {
  let justLanded = false;
  f.x += f.vx;
  f.y += f.vy;
  if (!f.grounded) {
    const extraGravity = f.state === "hitstun" || f.state === "knockdown" ? f.airJuggleCount * AIR_GRAVITY_COMBO_STEP : 0;
    f.vy += GRAVITY + extraGravity;
  }
  if (f.y >= GROUND_Y) {
    f.y = GROUND_Y;
    if (!f.grounded) {
      justLanded = true;
      f.grounded = true;
      f.vy = 0;
      f.airJumpsUsed = 0;
    } else {
      f.vy = 0;
    }
  } else {
    f.grounded = false;
  }
  if (f.grounded) {
    if (f.state === "hitstun" || f.state === "block" || f.state === "guardCrush" || f.state === "knockdown" || f.state === "throwTech") {
      f.vx *= 0.8;
      if (Math.abs(f.vx) < 0.15) f.vx = 0;
    } else if (f.state === "idle" || f.state === "crouch" || f.state === "ko" || f.state === "victory") {
      f.vx *= 0.72;
      if (Math.abs(f.vx) < 0.15) f.vx = 0;
    }
  }
  if (f.x < STAGE_LEFT_BOUND) {
    f.x = STAGE_LEFT_BOUND;
    if (f.vx < 0) f.vx = 0;
  } else if (f.x > STAGE_RIGHT_BOUND) {
    f.x = STAGE_RIGHT_BOUND;
    if (f.vx > 0) f.vx = 0;
  }
  return justLanded;
}
function resolvePushboxes(p1, p2) {
  if (p1.state === "roll" || p2.state === "roll" || p1.state === "grabbed" || p2.state === "grabbed" || p1.state === "ko" || p2.state === "ko") {
    return;
  }
  const width1 = pushboxWidth(p1);
  const width2 = pushboxWidth(p2);
  const left1 = p1.x - width1 / 2;
  const left2 = p2.x - width2 / 2;
  if (!(left1 < left2 + width2 && left1 + width1 > left2)) return;
  const height1 = pushboxHeight(p1);
  const height2 = pushboxHeight(p2);
  const top1 = p1.y - height1;
  const top2 = p2.y - height2;
  if (!(top1 < top2 + height2 && top1 + height1 > top2)) return;
  const overlapLeft = left1 + width1 - left2;
  const overlapRight = left2 + width2 - left1;
  const minOverlap = Math.min(overlapLeft, overlapRight);
  const push = minOverlap / 2 + 0.5;
  if (p1.x < p2.x || p1.x === p2.x && p1.facing === 1) {
    p1.x -= push;
    p2.x += push;
  } else {
    p1.x += push;
    p2.x -= push;
  }
  p1.x = Math.max(STAGE_LEFT_BOUND, Math.min(STAGE_RIGHT_BOUND, p1.x));
  p2.x = Math.max(STAGE_LEFT_BOUND, Math.min(STAGE_RIGHT_BOUND, p2.x));
  // Pushback only changes x. The vertical overlap still holds.
  const left1After = p1.x - width1 / 2;
  const left2After = p2.x - width2 / 2;
  if (left1After < left2After + width2 && left1After + width1 > left2After) {
    const minW = (width1 + width2) / 2;
    if (p1.x <= STAGE_LEFT_BOUND + 1) {
      p2.x = Math.min(STAGE_RIGHT_BOUND, p1.x + minW);
    } else if (p1.x >= STAGE_RIGHT_BOUND - 1) {
      p2.x = Math.max(STAGE_LEFT_BOUND, p1.x - minW);
    } else if (p2.x <= STAGE_LEFT_BOUND + 1) {
      p1.x = Math.min(STAGE_RIGHT_BOUND, p2.x + minW);
    } else if (p2.x >= STAGE_RIGHT_BOUND - 1) {
      p1.x = Math.max(STAGE_LEFT_BOUND, p2.x - minW);
    }
  }
}
function updateFacing(p1, p2) {
  if (Math.abs(p1.x - p2.x) <= 0.5) return;
  const p1ShouldFace = p2.x > p1.x ? 1 : -1;
  const p2ShouldFace = p1.x > p2.x ? 1 : -1;
  if (canTurn(p1)) p1.facing = p1ShouldFace;
  if (canTurn(p2)) p2.facing = p2ShouldFace;
}
function canTurn(f) {
  return f.grounded && f.state !== "attack" && f.state !== "roll" && f.state !== "knockdown" && f.state !== "ko";
}
const KAZE = {
  id: "kaze",
  name: "炎煌 · 烈",
  title: "KAZE // CRIMSON FLAME",
  archetype: "火焰快攻 · 连招教科书",
  maxHp: 3e3,
  walkForwardSpeed: 5.2,
  walkBackwardSpeed: 4.1,
  dashSpeed: 9.6,
  jumpVelocity: -18.8,
  airJumps: 0,
  weapon: "flames",
  palette: {
    primary: "#ff3b30",
    secondary: "#ff9500",
    accent: "#fff3b0",
    glow: "#ff5722",
    body: "#161422",
    outline: "#ff5252"
  },
  moves: {
    standLight: {
      id: "standLight",
      name: "疾炎直拳",
      tier: "light",
      startup: 5,
      active: 4,
      recovery: 8,
      damage: 45,
      chipDamage: 0,
      guardDamage: 6,
      hitstun: 14,
      blockstun: 10,
      hitstop: 4,
      knockbackX: 4.5,
      knockbackY: 0,
      hitHeight: "high",
      hitbox: { offsetX: 52, offsetY: 96, w: 66, h: 30 },
      poseKey: "punchLight",
      trailColor: "#ff7043"
    },
    crouchLight: {
      id: "crouchLight",
      name: "低炎扫击",
      tier: "light",
      startup: 5,
      active: 4,
      recovery: 9,
      damage: 40,
      chipDamage: 0,
      guardDamage: 6,
      hitstun: 13,
      blockstun: 10,
      hitstop: 4,
      knockbackX: 4.2,
      knockbackY: 0,
      hitHeight: "low",
      hitbox: { offsetX: 54, offsetY: 26, w: 72, h: 28 },
      poseKey: "crouchKick",
      trailColor: "#ff7043"
    },
    jumpLight: {
      id: "jumpLight",
      name: "空炎飞膝",
      tier: "light",
      startup: 5,
      active: 8,
      recovery: 10,
      damage: 50,
      chipDamage: 0,
      guardDamage: 8,
      hitstun: 15,
      blockstun: 11,
      hitstop: 4,
      knockbackX: 4.5,
      knockbackY: 0,
      hitHeight: "overhead",
      hitbox: { offsetX: 40, offsetY: 42, w: 62, h: 46 },
      airOnly: true,
      poseKey: "jumpKick",
      trailColor: "#ff7043"
    },
    standHeavy: {
      id: "standHeavy",
      name: "烈焰重勾拳",
      tier: "heavy",
      startup: 8,
      active: 5,
      recovery: 15,
      damage: 85,
      chipDamage: 0,
      guardDamage: 14,
      hitstun: 20,
      blockstun: 14,
      hitstop: 7,
      knockbackX: 7.2,
      knockbackY: 0,
      hitHeight: "mid",
      hitbox: { offsetX: 58, offsetY: 92, w: 78, h: 40 },
      moveVelX: 2.2,
      poseKey: "punchHeavy",
      trailColor: "#ff3b30"
    },
    crouchHeavy: {
      id: "crouchHeavy",
      name: "焰尾回旋扫",
      tier: "heavy",
      startup: 8,
      active: 5,
      recovery: 17,
      damage: 80,
      chipDamage: 0,
      guardDamage: 13,
      hitstun: 22,
      blockstun: 13,
      hitstop: 7,
      knockbackX: 5.5,
      knockbackY: -6.5,
      hitHeight: "low",
      knockdown: true,
      hitbox: { offsetX: 60, offsetY: 24, w: 86, h: 32 },
      poseKey: "sweep",
      trailColor: "#ff3b30"
    },
    jumpHeavy: {
      id: "jumpHeavy",
      name: "陨炎重劈",
      tier: "heavy",
      startup: 7,
      active: 8,
      recovery: 12,
      damage: 85,
      chipDamage: 0,
      guardDamage: 14,
      hitstun: 19,
      blockstun: 14,
      hitstop: 7,
      knockbackX: 5.5,
      knockbackY: 0,
      hitHeight: "overhead",
      hitbox: { offsetX: 20, offsetY: 36, w: 88, h: 56 },
      airOnly: true,
      poseKey: "jumpHeavy",
      trailColor: "#ff3b30"
    },
    commandAttack: {
      id: "commandAttack",
      name: "轰斧阳炎（中段）",
      tier: "command",
      startup: 13,
      active: 5,
      recovery: 14,
      damage: 90,
      chipDamage: 0,
      guardDamage: 16,
      hitstun: 21,
      blockstun: 14,
      hitstop: 7,
      knockbackX: 6.8,
      knockbackY: 0,
      hitHeight: "overhead",
      hitbox: { offsetX: 64, offsetY: 88, w: 78, h: 52 },
      moveVelX: 3.6,
      poseKey: "axeKick",
      trailColor: "#ff9500"
    },
    throw: {
      id: "throw",
      name: "焰握过肩摔",
      tier: "command",
      startup: 5,
      active: 3,
      recovery: 18,
      damage: 110,
      chipDamage: 0,
      guardDamage: 0,
      hitstun: 30,
      blockstun: 0,
      hitstop: 6,
      knockbackX: 9.5,
      knockbackY: -7.5,
      hitHeight: "throw",
      knockdown: true,
      hitbox: { offsetX: 46, offsetY: 80, w: 68, h: 72 },
      poseKey: "throw"
    },
    sp1: {
      id: "sp1",
      name: "荒炎咬·壹式",
      tier: "special",
      startup: 9,
      active: 5,
      recovery: 16,
      damage: 78,
      chipDamage: 8,
      guardDamage: 14,
      hitstun: 22,
      blockstun: 14,
      hitstop: 9,
      knockbackX: 6.2,
      knockbackY: 0,
      hitHeight: "mid",
      hitbox: { offsetX: 62, offsetY: 88, w: 84, h: 46 },
      moveVelX: 5.5,
      followUpId: "sp1_2",
      poseKey: "rekka1",
      trailColor: "#ff5722"
    },
    sp1_2: {
      id: "sp1_2",
      name: "荒炎咬·贰式",
      tier: "special",
      startup: 7,
      active: 5,
      recovery: 17,
      damage: 72,
      chipDamage: 8,
      guardDamage: 13,
      hitstun: 22,
      blockstun: 14,
      hitstop: 9,
      knockbackX: 6,
      knockbackY: 0,
      hitHeight: "mid",
      hitbox: { offsetX: 64, offsetY: 84, w: 86, h: 48 },
      moveVelX: 5.2,
      followUpId: "sp1_3",
      poseKey: "rekka2",
      trailColor: "#ff9500"
    },
    sp1_3: {
      id: "sp1_3",
      name: "荒炎咬·终式",
      tier: "special",
      startup: 8,
      active: 6,
      recovery: 20,
      damage: 95,
      chipDamage: 10,
      guardDamage: 18,
      hitstun: 28,
      blockstun: 15,
      hitstop: 10,
      knockbackX: 11.5,
      knockbackY: -9.5,
      hitHeight: "mid",
      launch: true,
      wallBounce: true,
      knockdown: true,
      hitbox: { offsetX: 68, offsetY: 94, w: 94, h: 58 },
      moveVelX: 6,
      poseKey: "rekka3",
      trailColor: "#ffd60a"
    },
    sp1Alt: {
      id: "sp1Alt",
      name: "地行炎波",
      tier: "special",
      startup: 12,
      active: 4,
      recovery: 22,
      damage: 75,
      chipDamage: 10,
      guardDamage: 14,
      hitstun: 18,
      blockstun: 14,
      hitstop: 6,
      knockbackX: 6,
      knockbackY: 0,
      hitHeight: "high",
      hitbox: { offsetX: 48, offsetY: 38, w: 50, h: 36 },
      projectile: {
        spawnFrame: 12,
        offsetX: 58,
        offsetY: 36,
        speedX: 10.5,
        radius: 26,
        ttl: 90,
        color: "#ff5722"
      },
      poseKey: "fireball",
      trailColor: "#ff5722"
    },
    sp2: {
      id: "sp2",
      name: "百式 · 鬼烧升龙",
      tier: "special",
      startup: 6,
      active: 10,
      recovery: 26,
      damage: 115,
      chipDamage: 12,
      guardDamage: 18,
      hitstun: 28,
      blockstun: 14,
      hitstop: 9,
      knockbackX: 6.5,
      knockbackY: -13.5,
      hitHeight: "mid",
      invincibleFrames: 6,
      launch: true,
      knockdown: true,
      moveVelX: 3.8,
      moveVelY: -14.5,
      hitbox: { offsetX: 44, offsetY: 110, w: 72, h: 108 },
      poseKey: "uppercut",
      trailColor: "#ff9500"
    },
    super: {
      id: "super",
      name: "里百八式 · 烈焰巨浪",
      tier: "super",
      startup: 8,
      active: 14,
      recovery: 24,
      damage: 180,
      chipDamage: 24,
      guardDamage: 28,
      hitstun: 36,
      blockstun: 18,
      hitstop: 12,
      knockbackX: 12.5,
      knockbackY: -11,
      hitHeight: "mid",
      invincibleFrames: 8,
      launch: true,
      wallBounce: true,
      knockdown: true,
      moveVelX: 7.2,
      hitbox: { offsetX: 88, offsetY: 96, w: 148, h: 98 },
      poseKey: "superFlame",
      trailColor: "#ff3b30"
    },
    maxSuper: {
      id: "maxSuper",
      name: "MAX · 苍炎大蛇薙",
      tier: "maxSuper",
      startup: 7,
      active: 18,
      recovery: 26,
      damage: 280,
      chipDamage: 36,
      guardDamage: 38,
      hitstun: 44,
      blockstun: 22,
      hitstop: 14,
      knockbackX: 15,
      knockbackY: -13.5,
      hitHeight: "mid",
      invincibleFrames: 12,
      launch: true,
      wallBounce: true,
      knockdown: true,
      moveVelX: 8.5,
      hitbox: { offsetX: 112, offsetY: 106, w: 205, h: 124 },
      poseKey: "maxSuperFlame",
      trailColor: "#ffd60a"
    }
  }
};
const TITAN = {
  id: "titan",
  name: "雷霸 · 铁",
  title: "TITAN // VOLT JUGGERNAUT",
  archetype: "雷霆重装 · 霸体与指令投",
  maxHp: 3450,
  walkForwardSpeed: 4.1,
  walkBackwardSpeed: 3.3,
  dashSpeed: 7.8,
  jumpVelocity: -17.2,
  airJumps: 0,
  weapon: "gauntlets",
  palette: {
    primary: "#a855f7",
    secondary: "#facc15",
    accent: "#fef08a",
    glow: "#c084fc",
    body: "#181424",
    outline: "#facc15"
  },
  moves: {
    standLight: {
      id: "standLight",
      name: "铁腕短打",
      tier: "light",
      startup: 6,
      active: 4,
      recovery: 9,
      damage: 52,
      chipDamage: 0,
      guardDamage: 8,
      hitstun: 15,
      blockstun: 11,
      hitstop: 4,
      knockbackX: 5,
      knockbackY: 0,
      hitHeight: "high",
      hitbox: { offsetX: 56, offsetY: 98, w: 72, h: 36 },
      poseKey: "punchLight",
      trailColor: "#facc15"
    },
    crouchLight: {
      id: "crouchLight",
      name: "重靴低踹",
      tier: "light",
      startup: 6,
      active: 4,
      recovery: 10,
      damage: 48,
      chipDamage: 0,
      guardDamage: 8,
      hitstun: 14,
      blockstun: 10,
      hitstop: 4,
      knockbackX: 4.6,
      knockbackY: 0,
      hitHeight: "low",
      hitbox: { offsetX: 58, offsetY: 26, w: 76, h: 30 },
      poseKey: "crouchKick",
      trailColor: "#facc15"
    },
    jumpLight: {
      id: "jumpLight",
      name: "雷肘空压",
      tier: "light",
      startup: 6,
      active: 8,
      recovery: 11,
      damage: 58,
      chipDamage: 0,
      guardDamage: 10,
      hitstun: 16,
      blockstun: 12,
      hitstop: 5,
      knockbackX: 5,
      knockbackY: 0,
      hitHeight: "overhead",
      hitbox: { offsetX: 44, offsetY: 44, w: 68, h: 52 },
      airOnly: true,
      poseKey: "jumpKick",
      trailColor: "#facc15"
    },
    standHeavy: {
      id: "standHeavy",
      name: "霸体雷霆重锤",
      tier: "heavy",
      startup: 11,
      active: 6,
      recovery: 18,
      damage: 110,
      chipDamage: 0,
      guardDamage: 20,
      hitstun: 24,
      blockstun: 16,
      hitstop: 8,
      knockbackX: 9.5,
      knockbackY: 0,
      hitHeight: "mid",
      superArmorHits: 1,
      wallBounce: true,
      hitbox: { offsetX: 66, offsetY: 94, w: 92, h: 52 },
      moveVelX: 3.5,
      poseKey: "punchHeavy",
      trailColor: "#a855f7"
    },
    crouchHeavy: {
      id: "crouchHeavy",
      name: "铁山低扫",
      tier: "heavy",
      startup: 10,
      active: 6,
      recovery: 19,
      damage: 98,
      chipDamage: 0,
      guardDamage: 18,
      hitstun: 24,
      blockstun: 15,
      hitstop: 8,
      knockbackX: 6.5,
      knockbackY: -7,
      hitHeight: "low",
      knockdown: true,
      hitbox: { offsetX: 66, offsetY: 26, w: 94, h: 36 },
      poseKey: "sweep",
      trailColor: "#a855f7"
    },
    jumpHeavy: {
      id: "jumpHeavy",
      name: "泰山坠击",
      tier: "heavy",
      startup: 8,
      active: 9,
      recovery: 13,
      damage: 102,
      chipDamage: 0,
      guardDamage: 18,
      hitstun: 22,
      blockstun: 16,
      hitstop: 8,
      knockbackX: 6.2,
      knockbackY: 0,
      hitHeight: "overhead",
      hitbox: { offsetX: 24, offsetY: 38, w: 94, h: 64 },
      airOnly: true,
      poseKey: "jumpHeavy",
      trailColor: "#a855f7"
    },
    commandAttack: {
      id: "commandAttack",
      name: "雷铠铁山靠",
      tier: "command",
      startup: 12,
      active: 6,
      recovery: 16,
      damage: 105,
      chipDamage: 0,
      guardDamage: 20,
      hitstun: 23,
      blockstun: 16,
      hitstop: 8,
      knockbackX: 10.2,
      knockbackY: -3.5,
      hitHeight: "mid",
      superArmorHits: 1,
      wallBounce: true,
      moveVelX: 6.2,
      hitbox: { offsetX: 62, offsetY: 88, w: 88, h: 66 },
      poseKey: "shoulderCharge",
      trailColor: "#facc15"
    },
    throw: {
      id: "throw",
      name: "重臂背摔",
      tier: "command",
      startup: 5,
      active: 3,
      recovery: 19,
      damage: 125,
      chipDamage: 0,
      guardDamage: 0,
      hitstun: 32,
      blockstun: 0,
      hitstop: 6,
      knockbackX: 10,
      knockbackY: -8,
      hitHeight: "throw",
      knockdown: true,
      hitbox: { offsetX: 50, offsetY: 84, w: 72, h: 76 },
      poseKey: "throw"
    },
    sp1: {
      id: "sp1",
      name: "高压雷霆指令投",
      tier: "special",
      startup: 7,
      active: 4,
      recovery: 24,
      damage: 145,
      chipDamage: 0,
      guardDamage: 0,
      hitstun: 38,
      blockstun: 0,
      hitstop: 10,
      knockbackX: 11.5,
      knockbackY: -10.5,
      hitHeight: "throw",
      unbreakableThrow: true,
      knockdown: true,
      hitbox: { offsetX: 58, offsetY: 86, w: 94, h: 80 },
      poseKey: "commandThrow",
      trailColor: "#facc15"
    },
    sp1Alt: {
      id: "sp1Alt",
      name: "磁暴突进肘",
      tier: "special",
      startup: 11,
      active: 8,
      recovery: 19,
      damage: 115,
      chipDamage: 12,
      guardDamage: 20,
      hitstun: 25,
      blockstun: 16,
      hitstop: 9,
      knockbackX: 11,
      knockbackY: -4,
      hitHeight: "mid",
      superArmorHits: 1,
      wallBounce: true,
      moveVelX: 8.6,
      hitbox: { offsetX: 66, offsetY: 88, w: 96, h: 64 },
      poseKey: "shoulderCharge",
      trailColor: "#c084fc"
    },
    sp2: {
      id: "sp2",
      name: "裂地雷霆震荡",
      tier: "special",
      startup: 13,
      active: 7,
      recovery: 22,
      damage: 118,
      chipDamage: 14,
      guardDamage: 22,
      hitstun: 28,
      blockstun: 16,
      hitstop: 9,
      knockbackX: 5.5,
      knockbackY: -13,
      hitHeight: "low",
      launch: true,
      hitbox: { offsetX: 78, offsetY: 36, w: 138, h: 54 },
      poseKey: "groundSlam",
      trailColor: "#facc15"
    },
    super: {
      id: "super",
      name: "雷神重锤轰击",
      tier: "super",
      startup: 9,
      active: 14,
      recovery: 25,
      damage: 195,
      chipDamage: 26,
      guardDamage: 32,
      hitstun: 38,
      blockstun: 20,
      hitstop: 12,
      knockbackX: 13.5,
      knockbackY: -12,
      hitHeight: "mid",
      invincibleFrames: 8,
      superArmorHits: 2,
      launch: true,
      wallBounce: true,
      knockdown: true,
      moveVelX: 8,
      hitbox: { offsetX: 90, offsetY: 96, w: 156, h: 108 },
      poseKey: "superVolt",
      trailColor: "#c084fc"
    },
    maxSuper: {
      id: "maxSuper",
      name: "MAX · 天雷灭世爆摔",
      tier: "maxSuper",
      startup: 7,
      active: 12,
      recovery: 28,
      damage: 305,
      chipDamage: 0,
      guardDamage: 0,
      hitstun: 48,
      blockstun: 0,
      hitstop: 14,
      knockbackX: 15,
      knockbackY: -15,
      hitHeight: "throw",
      unbreakableThrow: true,
      invincibleFrames: 12,
      knockdown: true,
      moveVelX: 6.5,
      hitbox: { offsetX: 82, offsetY: 92, w: 144, h: 106 },
      poseKey: "maxSuperVolt",
      trailColor: "#facc15"
    }
  }
};
const RIN = {
  id: "rin",
  name: "幽刃 · 凛",
  title: "RIN // NEON KENSEI",
  archetype: "居合剑客 · 中距压制与当身反击",
  maxHp: 2940,
  walkForwardSpeed: 5.5,
  walkBackwardSpeed: 4.5,
  dashSpeed: 10.4,
  jumpVelocity: -18.8,
  airJumps: 0,
  weapon: "katana",
  palette: {
    primary: "#1ff1f6",
    secondary: "#233865",
    accent: "#c8ffff",
    glow: "#23ffff",
    body: "#161f3c",
    outline: "#1ff1f6"
  },
  moves: {
    standLight: {
      id: "standLight",
      name: "青闪平斩",
      tier: "light",
      startup: 5,
      active: 4,
      recovery: 8,
      damage: 44,
      chipDamage: 0,
      guardDamage: 7,
      hitstun: 14,
      blockstun: 10,
      hitstop: 4,
      knockbackX: 4.8,
      knockbackY: 0,
      hitHeight: "high",
      hitbox: { offsetX: 66, offsetY: 94, w: 88, h: 30 },
      poseKey: "katanaSlashLight",
      trailColor: "#1ff1f6"
    },
    crouchLight: {
      id: "crouchLight",
      name: "低鞘拂刃",
      tier: "light",
      startup: 5,
      active: 4,
      recovery: 9,
      damage: 40,
      chipDamage: 0,
      guardDamage: 6,
      hitstun: 13,
      blockstun: 10,
      hitstop: 4,
      knockbackX: 4.4,
      knockbackY: 0,
      hitHeight: "low",
      hitbox: { offsetX: 66, offsetY: 26, w: 92, h: 28 },
      poseKey: "crouchKick",
      trailColor: "#1ff1f6"
    },
    jumpLight: {
      id: "jumpLight",
      name: "空青斜斩",
      tier: "light",
      startup: 5,
      active: 8,
      recovery: 10,
      damage: 48,
      chipDamage: 0,
      guardDamage: 8,
      hitstun: 15,
      blockstun: 11,
      hitstop: 4,
      knockbackX: 4.6,
      knockbackY: 0,
      hitHeight: "overhead",
      hitbox: { offsetX: 46, offsetY: 42, w: 84, h: 48 },
      airOnly: true,
      poseKey: "jumpKick",
      trailColor: "#1ff1f6"
    },
    standHeavy: {
      id: "standHeavy",
      name: "拔刀长斩",
      tier: "heavy",
      startup: 8,
      active: 5,
      recovery: 15,
      damage: 88,
      chipDamage: 0,
      guardDamage: 15,
      hitstun: 21,
      blockstun: 14,
      hitstop: 7,
      knockbackX: 7.8,
      knockbackY: 0,
      hitHeight: "mid",
      hitbox: { offsetX: 82, offsetY: 92, w: 122, h: 42 },
      moveVelX: 2.6,
      poseKey: "katanaSlashHeavy",
      trailColor: "#23ffff"
    },
    crouchHeavy: {
      id: "crouchHeavy",
      name: "霜月扫刃",
      tier: "heavy",
      startup: 8,
      active: 5,
      recovery: 17,
      damage: 82,
      chipDamage: 0,
      guardDamage: 14,
      hitstun: 22,
      blockstun: 13,
      hitstop: 7,
      knockbackX: 5.8,
      knockbackY: -6.5,
      hitHeight: "low",
      knockdown: true,
      hitbox: { offsetX: 78, offsetY: 26, w: 118, h: 32 },
      poseKey: "sweep",
      trailColor: "#1ff1f6"
    },
    jumpHeavy: {
      id: "jumpHeavy",
      name: "弧月坠斩",
      tier: "heavy",
      startup: 7,
      active: 8,
      recovery: 12,
      damage: 86,
      chipDamage: 0,
      guardDamage: 14,
      hitstun: 20,
      blockstun: 14,
      hitstop: 7,
      knockbackX: 5.5,
      knockbackY: 0,
      hitHeight: "overhead",
      hitbox: { offsetX: 30, offsetY: 38, w: 102, h: 60 },
      airOnly: true,
      poseKey: "jumpHeavy",
      trailColor: "#23ffff"
    },
    commandAttack: {
      id: "commandAttack",
      name: "燕返纵劈（中段）",
      tier: "command",
      startup: 12,
      active: 5,
      recovery: 14,
      damage: 92,
      chipDamage: 0,
      guardDamage: 16,
      hitstun: 21,
      blockstun: 14,
      hitstop: 7,
      knockbackX: 7,
      knockbackY: 0,
      hitHeight: "overhead",
      hitbox: { offsetX: 76, offsetY: 94, w: 108, h: 66 },
      moveVelX: 3.8,
      poseKey: "axeKick",
      trailColor: "#c8ffff"
    },
    throw: {
      id: "throw",
      name: "鞘击断影摔",
      tier: "command",
      startup: 5,
      active: 3,
      recovery: 18,
      damage: 108,
      chipDamage: 0,
      guardDamage: 0,
      hitstun: 30,
      blockstun: 0,
      hitstop: 6,
      knockbackX: 9.2,
      knockbackY: -7.5,
      hitHeight: "throw",
      knockdown: true,
      hitbox: { offsetX: 46, offsetY: 80, w: 68, h: 72 },
      poseKey: "throw"
    },
    sp1: {
      id: "sp1",
      name: "疾风居合 · 穿影",
      tier: "special",
      startup: 8,
      active: 7,
      recovery: 16,
      damage: 98,
      chipDamage: 12,
      guardDamage: 16,
      hitstun: 25,
      blockstun: 14,
      hitstop: 9,
      knockbackX: 9.2,
      knockbackY: -4.5,
      hitHeight: "mid",
      wallBounce: true,
      moveVelX: 11.5,
      hitbox: { offsetX: 84, offsetY: 88, w: 132, h: 46 },
      poseKey: "iaidoDash",
      trailColor: "#1ff1f6"
    },
    sp1Alt: {
      id: "sp1Alt",
      name: "青月剑气波",
      tier: "special",
      startup: 11,
      active: 4,
      recovery: 21,
      damage: 76,
      chipDamage: 10,
      guardDamage: 14,
      hitstun: 19,
      blockstun: 14,
      hitstop: 6,
      knockbackX: 6.2,
      knockbackY: 0,
      hitHeight: "high",
      hitbox: { offsetX: 54, offsetY: 80, w: 54, h: 52 },
      projectile: {
        spawnFrame: 11,
        offsetX: 68,
        offsetY: 82,
        speedX: 12.2,
        radius: 28,
        ttl: 85,
        color: "#1ff1f6"
      },
      poseKey: "katanaSlashHeavy",
      trailColor: "#23ffff"
    },
    sp2: {
      id: "sp2",
      name: "明镜止水 · 当身架势",
      tier: "special",
      startup: 2,
      active: 18,
      recovery: 14,
      damage: 0,
      chipDamage: 0,
      guardDamage: 0,
      hitstun: 0,
      blockstun: 0,
      hitstop: 0,
      knockbackX: 0,
      knockbackY: 0,
      hitHeight: "mid",
      counterStance: true,
      hitbox: { offsetX: 0, offsetY: -999, w: 1, h: 1 },
      poseKey: "counterStance",
      trailColor: "#c8ffff"
    },
    counterRiposte: {
      id: "counterRiposte",
      name: "明镜 · 瞬闪绝斩",
      tier: "special",
      startup: 3,
      active: 6,
      recovery: 14,
      damage: 140,
      chipDamage: 0,
      guardDamage: 20,
      hitstun: 32,
      blockstun: 14,
      hitstop: 11,
      knockbackX: 11,
      knockbackY: -9.5,
      hitHeight: "mid",
      invincibleFrames: 10,
      launch: true,
      wallBounce: true,
      knockdown: true,
      hitbox: { offsetX: 74, offsetY: 92, w: 150, h: 86 },
      poseKey: "iaidoDash",
      trailColor: "#23ffff"
    },
    super: {
      id: "super",
      name: "奥义 · 流光一闪",
      tier: "super",
      startup: 7,
      active: 14,
      recovery: 22,
      damage: 185,
      chipDamage: 24,
      guardDamage: 28,
      hitstun: 36,
      blockstun: 18,
      hitstop: 12,
      knockbackX: 13,
      knockbackY: -10.5,
      hitHeight: "mid",
      invincibleFrames: 9,
      launch: true,
      wallBounce: true,
      knockdown: true,
      moveVelX: 12,
      hitbox: { offsetX: 104, offsetY: 94, w: 185, h: 92 },
      poseKey: "iaidoDash",
      trailColor: "#1ff1f6"
    },
    maxSuper: {
      id: "maxSuper",
      name: "MAX · 瞬狱千闪绝刃",
      tier: "maxSuper",
      startup: 6,
      active: 18,
      recovery: 24,
      damage: 285,
      chipDamage: 36,
      guardDamage: 38,
      hitstun: 46,
      blockstun: 22,
      hitstop: 14,
      knockbackX: 15,
      knockbackY: -13,
      hitHeight: "mid",
      invincibleFrames: 14,
      launch: true,
      wallBounce: true,
      knockdown: true,
      moveVelX: 13.5,
      hitbox: { offsetX: 120, offsetY: 100, w: 230, h: 122 },
      poseKey: "maxSuperFlame",
      trailColor: "#c8ffff"
    }
  }
};
const ZERO = {
  id: "zero",
  name: "影魅 · 零",
  title: "ZERO // SHADOW ASSASSIN",
  archetype: "暗影刺客 · 二段跳与绕背瞬移",
  maxHp: 2700,
  walkForwardSpeed: 6.1,
  walkBackwardSpeed: 5,
  dashSpeed: 11.4,
  jumpVelocity: -19.4,
  airJumps: 1,
  weapon: "daggers",
  palette: {
    primary: "#f43ff1",
    secondary: "#9e3487",
    accent: "#ffd3ff",
    glow: "#e769e6",
    body: "#171425",
    outline: "#f43ff1"
  },
  moves: {
    standLight: {
      id: "standLight",
      name: "影刃速刺",
      tier: "light",
      startup: 4,
      active: 4,
      recovery: 7,
      damage: 40,
      chipDamage: 0,
      guardDamage: 6,
      hitstun: 14,
      blockstun: 10,
      hitstop: 4,
      knockbackX: 4,
      knockbackY: 0,
      hitHeight: "high",
      hitbox: { offsetX: 52, offsetY: 94, w: 68, h: 32 },
      poseKey: "punchLight",
      trailColor: "#f43ff1"
    },
    crouchLight: {
      id: "crouchLight",
      name: "暗影低划",
      tier: "light",
      startup: 4,
      active: 4,
      recovery: 8,
      damage: 38,
      chipDamage: 0,
      guardDamage: 6,
      hitstun: 13,
      blockstun: 10,
      hitstop: 4,
      knockbackX: 3.8,
      knockbackY: 0,
      hitHeight: "low",
      hitbox: { offsetX: 56, offsetY: 26, w: 74, h: 28 },
      poseKey: "crouchKick",
      trailColor: "#f43ff1"
    },
    jumpLight: {
      id: "jumpLight",
      name: "飞影连蹴",
      tier: "light",
      startup: 4,
      active: 9,
      recovery: 9,
      damage: 44,
      chipDamage: 0,
      guardDamage: 7,
      hitstun: 15,
      blockstun: 11,
      hitstop: 4,
      knockbackX: 4.2,
      knockbackY: 0,
      hitHeight: "overhead",
      hitbox: { offsetX: 34, offsetY: 42, w: 70, h: 50 },
      airOnly: true,
      poseKey: "jumpKick",
      trailColor: "#f43ff1"
    },
    standHeavy: {
      id: "standHeavy",
      name: "双匕十字撕裂",
      tier: "heavy",
      startup: 7,
      active: 5,
      recovery: 14,
      damage: 78,
      chipDamage: 0,
      guardDamage: 13,
      hitstun: 20,
      blockstun: 13,
      hitstop: 7,
      knockbackX: 6.4,
      knockbackY: 0,
      hitHeight: "mid",
      hitbox: { offsetX: 60, offsetY: 90, w: 86, h: 48 },
      moveVelX: 3.4,
      poseKey: "punchHeavy",
      trailColor: "#f43ff1"
    },
    crouchHeavy: {
      id: "crouchHeavy",
      name: "影镰滑铲",
      tier: "heavy",
      startup: 7,
      active: 6,
      recovery: 16,
      damage: 75,
      chipDamage: 0,
      guardDamage: 12,
      hitstun: 22,
      blockstun: 13,
      hitstop: 7,
      knockbackX: 5.5,
      knockbackY: -6.8,
      hitHeight: "low",
      knockdown: true,
      moveVelX: 5.8,
      hitbox: { offsetX: 64, offsetY: 24, w: 92, h: 32 },
      poseKey: "sweep",
      trailColor: "#e769e6"
    },
    jumpHeavy: {
      id: "jumpHeavy",
      name: "暗月俯冲斩",
      tier: "heavy",
      startup: 6,
      active: 9,
      recovery: 11,
      damage: 78,
      chipDamage: 0,
      guardDamage: 13,
      hitstun: 19,
      blockstun: 14,
      hitstop: 7,
      knockbackX: 5.2,
      knockbackY: 0,
      hitHeight: "overhead",
      hitbox: { offsetX: 20, offsetY: 36, w: 92, h: 58 },
      airOnly: true,
      poseKey: "jumpHeavy",
      trailColor: "#f43ff1"
    },
    commandAttack: {
      id: "commandAttack",
      name: "弧影倒挂（中段）",
      tier: "command",
      startup: 11,
      active: 5,
      recovery: 13,
      damage: 82,
      chipDamage: 0,
      guardDamage: 15,
      hitstun: 21,
      blockstun: 14,
      hitstop: 7,
      knockbackX: 6.2,
      knockbackY: -3,
      hitHeight: "overhead",
      moveVelX: 4.5,
      hitbox: { offsetX: 58, offsetY: 88, w: 82, h: 58 },
      poseKey: "axeKick",
      trailColor: "#ffd3ff"
    },
    throw: {
      id: "throw",
      name: "影绞背刺摔",
      tier: "command",
      startup: 5,
      active: 3,
      recovery: 18,
      damage: 105,
      chipDamage: 0,
      guardDamage: 0,
      hitstun: 30,
      blockstun: 0,
      hitstop: 6,
      knockbackX: 9,
      knockbackY: -7.5,
      hitHeight: "throw",
      knockdown: true,
      hitbox: { offsetX: 46, offsetY: 80, w: 68, h: 72 },
      poseKey: "throw"
    },
    sp1: {
      id: "sp1",
      name: "荧光影镖",
      tier: "special",
      startup: 9,
      active: 4,
      recovery: 18,
      damage: 66,
      chipDamage: 9,
      guardDamage: 12,
      hitstun: 18,
      blockstun: 13,
      hitstop: 6,
      knockbackX: 5.5,
      knockbackY: 0,
      hitHeight: "high",
      hitbox: { offsetX: 48, offsetY: 86, w: 46, h: 34 },
      projectile: {
        spawnFrame: 9,
        offsetX: 56,
        offsetY: 88,
        speedX: 13.5,
        radius: 20,
        ttl: 80,
        color: "#f43ff1"
      },
      poseKey: "fireball",
      trailColor: "#f43ff1"
    },
    sp1Alt: {
      id: "sp1Alt",
      name: "影袭滑斩",
      tier: "special",
      startup: 8,
      active: 6,
      recovery: 16,
      damage: 84,
      chipDamage: 10,
      guardDamage: 14,
      hitstun: 23,
      blockstun: 14,
      hitstop: 8,
      knockbackX: 7.5,
      knockbackY: -8.5,
      hitHeight: "low",
      launch: true,
      moveVelX: 9.6,
      hitbox: { offsetX: 64, offsetY: 42, w: 94, h: 48 },
      poseKey: "sweep",
      trailColor: "#e769e6"
    },
    sp2: {
      id: "sp2",
      name: "影步 · 绕背瞬移斩",
      tier: "special",
      startup: 10,
      active: 5,
      recovery: 15,
      damage: 86,
      chipDamage: 10,
      guardDamage: 15,
      hitstun: 24,
      blockstun: 14,
      hitstop: 8,
      knockbackX: 7.2,
      knockbackY: -4,
      hitHeight: "mid",
      invincibleFrames: 7,
      teleportBehind: true,
      teleportFrame: 6,
      hitbox: { offsetX: 56, offsetY: 88, w: 92, h: 58 },
      poseKey: "rekka3",
      trailColor: "#f43ff1"
    },
    super: {
      id: "super",
      name: "秘技 · 暗影乱舞",
      tier: "super",
      startup: 6,
      active: 14,
      recovery: 22,
      damage: 175,
      chipDamage: 22,
      guardDamage: 26,
      hitstun: 36,
      blockstun: 18,
      hitstop: 12,
      knockbackX: 11.5,
      knockbackY: -10.5,
      hitHeight: "mid",
      invincibleFrames: 9,
      launch: true,
      wallBounce: true,
      knockdown: true,
      moveVelX: 10.5,
      hitbox: { offsetX: 88, offsetY: 92, w: 156, h: 98 },
      poseKey: "superFlame",
      trailColor: "#f43ff1"
    },
    maxSuper: {
      id: "maxSuper",
      name: "MAX · 影界终焉乱闪",
      tier: "maxSuper",
      startup: 6,
      active: 18,
      recovery: 24,
      damage: 275,
      chipDamage: 34,
      guardDamage: 36,
      hitstun: 46,
      blockstun: 22,
      hitstop: 14,
      knockbackX: 14.5,
      knockbackY: -13.5,
      hitHeight: "mid",
      invincibleFrames: 14,
      launch: true,
      wallBounce: true,
      knockdown: true,
      teleportBehind: true,
      teleportFrame: 4,
      moveVelX: 11,
      hitbox: { offsetX: 105, offsetY: 98, w: 205, h: 120 },
      poseKey: "maxSuperFlame",
      trailColor: "#ffd3ff"
    }
  }
};
const CHARACTER_REGISTRY = {
  kaze: KAZE,
  titan: TITAN,
  rin: RIN,
  zero: ZERO
};
function getCharacter(id) {
  const char = CHARACTER_REGISTRY[id];
  if (!char) {
    throw new Error(`Unknown character id: ${id}`);
  }
  return char;
}
function listCharacters() {
  return Object.values(CHARACTER_REGISTRY);
}
function addMeter(fighter, amount, isAttacker) {
  if (amount <= 0) return;
  const mult = isAttacker && fighter.maxModeFrames > 0 ? MAX_MODE_METER_GAIN_MULT : 1;
  fighter.meter = Math.min(MAX_METER, Math.floor(fighter.meter + amount * mult));
}
function getHitMeterAmounts(tier, blocked) {
  if (tier === "super" || tier === "maxSuper") {
    return blocked ? { attacker: 0, defender: 10 } : METER_GAIN.superHit;
  }
  if (tier === "special") {
    return blocked ? METER_GAIN.specialBlock : METER_GAIN.specialHit;
  }
  if (tier === "heavy" || tier === "command") {
    return blocked ? METER_GAIN.heavyBlock : METER_GAIN.heavyHit;
  }
  return blocked ? METER_GAIN.lightBlock : METER_GAIN.lightHit;
}
function canGuard(defender) {
  return defender.grounded && (defender.state === "idle" || defender.state === "walk" || defender.state === "crouch" || defender.state === "block");
}
function awayFromAttacker(defender, raw, attackerX) {
  return attackerX >= defender.x ? raw.left : raw.right;
}
function isHoldingGuardAgainst(defender, defenderRaw, attackerX) {
  if (!canGuard(defender)) {
    return { holdingBack: false, crouching: false };
  }
  return { holdingBack: awayFromAttacker(defender, defenderRaw, attackerX), crouching: defenderRaw.down };
}
function canBlockHeight(height, crouching) {
  switch (height) {
    case "high":
    case "mid":
      return true;
    case "low":
      return crouching;
    case "overhead":
      return !crouching;
    case "throw":
      return false;
  }
}
function resolveMeleeContact(params) {
  const { frame, attacker, defender, defenderRaw, move, attackerRemainingActive, events } = params;
  const pushDir = attacker.x <= defender.x ? 1 : -1;
  if (move.hitHeight === "throw") {
    if (!defender.grounded || defender.invincibleFrames > 0) return;
    attacker.moveHasHit = true;
    attacker.hitConnectedThisMove = true;
    if (move.unbreakableThrow) {
      applyDirectThrowDamage(frame, attacker, defender, move, pushDir, events);
    } else {
      defender.state = "grabbed";
      defender.stateFrame = 0;
      defender.grabbedBy = attacker.side;
      defender.throwHitFrame = frame;
      defender.grabbedFrame = 0;
      defender.grabMoveId = move.id;
      defender.vx = 0;
      defender.vy = 0;
      defender.moveId = null;
      attacker.vx = 0;
      events.push({
        type: "throwConnect",
        frame,
        actor: attacker.side,
        target: defender.side,
        x: (attacker.x + defender.x) / 2,
        y: defender.y - 80,
        moveId: move.id,
        tier: move.tier,
        label: "GRAB!"
      });
    }
    return;
  }
  if (defender.state === "attack" && defender.moveId) {
    const defChar = getCharacter(defender.characterId);
    const defMove = defChar.moves[defender.moveId];
    if (defMove?.counterStance && defender.moveFrame >= defMove.startup && defender.moveFrame <= defMove.startup + defMove.active - 1 && defChar.moves.counterRiposte) {
      attacker.hitConnectedThisMove = true;
      attacker.moveId = null;
      attacker.state = "hitstun";
      attacker.stunFrames = 14;
      attacker.hitstopFrames = 8;
      defender.facing = attacker.x >= defender.x ? 1 : -1;
      defender.moveId = "counterRiposte";
      defender.moveFrame = 0;
      defender.moveHasHit = false;
      defender.moveWasBlocked = false;
      defender.hitConnectedThisMove = false;
      defender.invincibleFrames = 12;
      defender.hitstopFrames = 6;
      addMeter(defender, 20, false);
      events.push({
        type: "counterParry",
        frame,
        actor: defender.side,
        target: attacker.side,
        x: (attacker.x + defender.x) / 2,
        y: defender.y - 88,
        moveId: "counterRiposte",
        tier: "special",
        label: "COUNTER PARRY!"
      });
      return;
    }
  }
  const guardCheck = isHoldingGuardAgainst(defender, defenderRaw, attacker.x);
  const blocked = guardCheck.holdingBack && canBlockHeight(move.hitHeight, guardCheck.crouching);
  if (blocked) {
    attacker.moveWasBlocked = true;
    attacker.hitConnectedThisMove = true;
    defender.crouching = guardCheck.crouching;
    defender.blockingLow = guardCheck.crouching;
    defender.facing = pushDir === 1 ? -1 : 1;
    const isJustGuard = defender.guardHoldFrames >= 1 && defender.guardHoldFrames <= JUST_GUARD_WINDOW;
    if (isJustGuard) {
      const effectiveBlockstun = Math.max(2, Math.floor(move.blockstun * 0.5) - 2);
      const attackerHitstop = move.hitstop;
      const defenderHitstop = Math.max(0, move.hitstop - JUST_GUARD_HITSTOP_REDUCTION);
      const attackerRecoverAt = attackerHitstop + attackerRemainingActive + move.recovery;
      const defenderRecoverAt = defenderHitstop + effectiveBlockstun;
      const frameAdvantage = attackerRecoverAt - defenderRecoverAt;
      defender.state = "block";
      defender.stateFrame = 0;
      defender.stunFrames = effectiveBlockstun;
      defender.hitstopFrames = defenderHitstop;
      attacker.hitstopFrames = attackerHitstop;
      defender.vx = pushDir * move.knockbackX * 0.5;
      defender.lastFrameAdvantage = frameAdvantage;
      attacker.lastFrameAdvantage = -frameAdvantage;
      addMeter(defender, METER_GAIN.justGuard.defender, false);
      events.push({
        type: "justGuard",
        frame,
        actor: defender.side,
        target: attacker.side,
        x: (attacker.x + defender.x) / 2,
        y: defender.y - 84,
        moveId: move.id,
        tier: move.tier,
        frameAdvantage,
        label: "JUST GUARD!"
      });
      return;
    }
    const chip = move.chipDamage;
    if (chip > 0 && defender.hp > 1) {
      defender.hp = Math.max(1, defender.hp - chip);
    }
    defender.guard = Math.max(0, defender.guard - move.guardDamage);
    defender.guardRecoveryCooldown = 120;
    const meterGain = getHitMeterAmounts(move.tier, true);
    addMeter(attacker, meterGain.attacker, true);
    addMeter(defender, meterGain.defender, false);
    if (defender.guard <= 0) {
      defender.state = "guardCrush";
      defender.stateFrame = 0;
      defender.stunFrames = GUARD_CRUSH_STUN_FRAMES;
      defender.guard = defender.maxGuard * 0.5;
      defender.hitstopFrames = move.hitstop + 4;
      attacker.hitstopFrames = move.hitstop + 2;
      defender.vx = pushDir * (move.knockbackX + 3);
      const advantage = attacker.hitstopFrames + attackerRemainingActive + move.recovery - (defender.hitstopFrames + GUARD_CRUSH_STUN_FRAMES);
      defender.lastFrameAdvantage = advantage;
      attacker.lastFrameAdvantage = -advantage;
      events.push({
        type: "guardCrush",
        frame,
        actor: attacker.side,
        target: defender.side,
        x: defender.x,
        y: defender.y - 90,
        moveId: move.id,
        tier: move.tier,
        frameAdvantage: -advantage,
        label: "GUARD BREAK!"
      });
      return;
    }
    defender.state = "block";
    defender.stateFrame = 0;
    defender.stunFrames = move.blockstun;
    defender.hitstopFrames = move.hitstop;
    attacker.hitstopFrames = move.hitstop;
    defender.vx = pushDir * move.knockbackX * 0.85;
    if (defender.x <= STAGE_LEFT_BOUND + 24 && pushDir === -1 || defender.x >= STAGE_RIGHT_BOUND - 24 && pushDir === 1) {
      attacker.vx = -pushDir * move.knockbackX * 0.7;
    }
    const defenderAdvantage = attacker.hitstopFrames + attackerRemainingActive + move.recovery - (defender.hitstopFrames + move.blockstun);
    defender.lastFrameAdvantage = defenderAdvantage;
    attacker.lastFrameAdvantage = -defenderAdvantage;
    events.push({
      type: "block",
      frame,
      actor: defender.side,
      target: attacker.side,
      x: (attacker.x + defender.x) / 2,
      y: defender.y - 84,
      moveId: move.id,
      tier: move.tier,
      frameAdvantage: defenderAdvantage
    });
    return;
  }
  if (defender.superArmorHits > 0) {
    defender.superArmorHits -= 1;
    attacker.moveHasHit = true;
    attacker.hitConnectedThisMove = true;
    const reducedDamage = Math.max(1, Math.round(move.damage * 0.5));
    defender.hp = Math.max(0, defender.hp - reducedDamage);
    attacker.hitstopFrames = Math.min(4, move.hitstop);
    defender.hitstopFrames = Math.min(4, move.hitstop);
    const meterGain = getHitMeterAmounts(move.tier, false);
    addMeter(attacker, meterGain.attacker, true);
    addMeter(defender, meterGain.defender, false);
    events.push({
      type: "armorAbsorb",
      frame,
      actor: attacker.side,
      target: defender.side,
      x: defender.x,
      y: defender.y - 88,
      moveId: move.id,
      tier: move.tier,
      damage: reducedDamage,
      label: "ARMOR!"
    });
    return;
  }
  attacker.moveHasHit = true;
  attacker.hitConnectedThisMove = true;
  applyStrikeHit(frame, attacker, defender, move, attackerRemainingActive, pushDir, events);
}
function applyDirectThrowDamage(frame, attacker, defender, move, pushDir, events) {
  const maxMult = attacker.maxModeFrames > 0 ? MAX_MODE_DAMAGE_MULT : 1;
  const dmg = Math.round(move.damage * maxMult);
  defender.hp = Math.max(0, defender.hp - dmg);
  defender.comboCount = 1;
  defender.comboDamage = dmg;
  defender.state = defender.hp <= 0 ? "ko" : "knockdown";
  defender.stateFrame = 0;
  defender.stunFrames = move.hitstun;
  defender.grounded = false;
  defender.vx = pushDir * move.knockbackX;
  defender.vy = move.knockbackY;
  defender.grabbedBy = null;
  defender.grabMoveId = null;
  defender.grabbedFrame = 0;
  defender.hitstopFrames = move.hitstop;
  attacker.hitstopFrames = move.hitstop;
  addMeter(attacker, METER_GAIN.throwHit.attacker, true);
  addMeter(defender, METER_GAIN.throwHit.defender, false);
  events.push({
    type: "throwConnect",
    frame,
    actor: attacker.side,
    target: defender.side,
    x: defender.x,
    y: defender.y - 80,
    moveId: move.id,
    tier: move.tier,
    damage: dmg,
    comboCount: 1,
    label: move.unbreakableThrow ? "COMMAND THROW!" : "THROW!"
  });
}
function applyStrikeHit(frame, attacker, defender, move, attackerRemainingActive, pushDir, events) {
  const wasInCombo = defender.state === "hitstun" || defender.state === "guardCrush" || defender.state === "knockdown" && !defender.grounded;
  defender.comboCount = wasInCombo ? defender.comboCount + 1 : 1;
  const comboScale = Math.max(0.25, 1 - 0.1 * (defender.comboCount - 1));
  const maxMult = attacker.maxModeFrames > 0 ? MAX_MODE_DAMAGE_MULT : 1;
  const isCounter = defender.state === "attack";
  const counterMult = isCounter ? 1.15 : 1;
  const damage = Math.max(1, Math.round(move.damage * comboScale * maxMult * counterMult));
  defender.hp = Math.max(0, defender.hp - damage);
  defender.comboDamage = wasInCombo ? defender.comboDamage + damage : damage;
  let decay = 0;
  if (defender.comboCount >= 5) {
    const midHits = Math.min(defender.comboCount, 9) - 4;
    const highHits = Math.max(0, defender.comboCount - 9);
    decay = midHits * 1 + highHits * 2;
  }
  const effectiveHitstun = Math.max(6, move.hitstun - decay);
  const pushMult = defender.comboCount >= 6 ? 1 + (defender.comboCount - 5) * 0.18 : 1;
  defender.moveId = null;
  defender.moveFrame = 0;
  defender.crouching = false;
  defender.facing = pushDir === 1 ? -1 : 1;
  defender.hitstopFrames = move.hitstop;
  attacker.hitstopFrames = move.hitstop;
  const meterGain = getHitMeterAmounts(move.tier, false);
  addMeter(attacker, meterGain.attacker, true);
  addMeter(defender, meterGain.defender, false);
  const nearCorner = defender.x <= STAGE_LEFT_BOUND + 65 && pushDir === -1 || defender.x >= STAGE_RIGHT_BOUND - 65 && pushDir === 1;
  if (defender.hp <= 0) {
    defender.state = "ko";
    defender.stateFrame = 0;
    defender.grounded = false;
    defender.vx = pushDir * Math.max(8, move.knockbackX);
    defender.vy = Math.min(-9, move.knockbackY);
  } else if (move.wallBounce && nearCorner && defender.wallBounceCount < 1) {
    defender.wallBounceCount = 1;
    defender.state = "hitstun";
    defender.stateFrame = 0;
    defender.stunFrames = Math.max(24, effectiveHitstun);
    defender.grounded = false;
    defender.airJuggleCount += 1;
    defender.vx = -pushDir * 5.8;
    defender.vy = -11.5;
    events.push({
      type: "wallBounce",
      frame,
      actor: attacker.side,
      target: defender.side,
      x: defender.x,
      y: defender.y - 84,
      moveId: move.id,
      tier: move.tier,
      label: "WALL BOUNCE!"
    });
  } else if (move.launch || !defender.grounded) {
    defender.state = move.knockdown ? "knockdown" : "hitstun";
    defender.stateFrame = 0;
    defender.stunFrames = effectiveHitstun;
    defender.grounded = false;
    defender.airJuggleCount += 1;
    defender.vx = pushDir * move.knockbackX * 0.85;
    defender.vy = move.knockbackY !== 0 ? move.knockbackY : -7.5;
  } else if (move.knockdown) {
    defender.state = "knockdown";
    defender.stateFrame = 0;
    defender.stunFrames = effectiveHitstun;
    defender.grounded = false;
    defender.vx = pushDir * move.knockbackX;
    defender.vy = move.knockbackY !== 0 ? move.knockbackY : -6.5;
  } else {
    defender.state = "hitstun";
    defender.stateFrame = 0;
    defender.stunFrames = effectiveHitstun;
    defender.vx = pushDir * move.knockbackX * pushMult;
    if (nearCorner) {
      attacker.vx = -pushDir * move.knockbackX * pushMult * 0.9;
    }
  }
  const attackerAdvantage = defender.hitstopFrames + effectiveHitstun - (attacker.hitstopFrames + attackerRemainingActive + move.recovery);
  attacker.lastFrameAdvantage = attackerAdvantage;
  defender.lastFrameAdvantage = -attackerAdvantage;
  events.push({
    type: "hit",
    frame,
    actor: attacker.side,
    target: defender.side,
    x: (attacker.x + defender.x) / 2,
    y: defender.y - 86,
    moveId: move.id,
    tier: move.tier,
    damage,
    comboCount: defender.comboCount,
    frameAdvantage: attackerAdvantage,
    label: isCounter ? "COUNTER!" : void 0
  });
}
function resolveProjectileContact(frame, proj, attacker, defender, defenderRaw, events) {
  const pushDir = proj.vx >= 0 ? 1 : -1;
  const guardCheck = isHoldingGuardAgainst(defender, defenderRaw, proj.x);
  const blocked = guardCheck.holdingBack && canBlockHeight(proj.hitHeight, guardCheck.crouching);
  if (blocked) {
    defender.crouching = guardCheck.crouching;
    defender.blockingLow = guardCheck.crouching;
    const isJustGuard = defender.guardHoldFrames >= 1 && defender.guardHoldFrames <= JUST_GUARD_WINDOW;
    if (isJustGuard) {
      const effectiveBlockstun = Math.max(2, Math.floor(proj.blockstun * 0.5) - 2);
      defender.state = "block";
      defender.stateFrame = 0;
      defender.stunFrames = effectiveBlockstun;
      defender.hitstopFrames = Math.max(0, proj.hitstop - JUST_GUARD_HITSTOP_REDUCTION);
      defender.vx = pushDir * proj.knockbackX * 0.4;
      addMeter(defender, METER_GAIN.justGuard.defender, false);
      events.push({
        type: "justGuard",
        frame,
        actor: defender.side,
        target: attacker.side,
        x: proj.x,
        y: proj.y,
        moveId: proj.moveId,
        tier: proj.tier,
        label: "JUST GUARD!"
      });
      return;
    }
    if (proj.chipDamage > 0 && defender.hp > 1) {
      defender.hp = Math.max(1, defender.hp - proj.chipDamage);
    }
    defender.guard = Math.max(0, defender.guard - proj.guardDamage);
    defender.guardRecoveryCooldown = 120;
    addMeter(attacker, METER_GAIN.specialBlock.attacker, true);
    addMeter(defender, METER_GAIN.specialBlock.defender, false);
    if (defender.guard <= 0) {
      defender.state = "guardCrush";
      defender.stateFrame = 0;
      defender.stunFrames = GUARD_CRUSH_STUN_FRAMES;
      defender.guard = defender.maxGuard * 0.5;
      defender.hitstopFrames = proj.hitstop + 4;
      events.push({
        type: "guardCrush",
        frame,
        actor: attacker.side,
        target: defender.side,
        x: proj.x,
        y: proj.y,
        moveId: proj.moveId,
        tier: proj.tier,
        label: "GUARD BREAK!"
      });
      return;
    }
    defender.state = "block";
    defender.stateFrame = 0;
    defender.stunFrames = proj.blockstun;
    defender.hitstopFrames = proj.hitstop;
    defender.vx = pushDir * proj.knockbackX * 0.75;
    events.push({
      type: "block",
      frame,
      actor: defender.side,
      target: attacker.side,
      x: proj.x,
      y: proj.y,
      moveId: proj.moveId,
      tier: proj.tier
    });
    return;
  }
  if (defender.superArmorHits > 0) {
    defender.superArmorHits -= 1;
    const reduced = Math.max(1, Math.round(proj.damage * 0.5));
    defender.hp = Math.max(0, defender.hp - reduced);
    defender.hitstopFrames = 3;
    events.push({
      type: "armorAbsorb",
      frame,
      actor: attacker.side,
      target: defender.side,
      x: proj.x,
      y: proj.y,
      moveId: proj.moveId,
      tier: proj.tier,
      damage: reduced,
      label: "ARMOR!"
    });
    return;
  }
  const wasInCombo = defender.state === "hitstun" || defender.state === "guardCrush";
  defender.comboCount = wasInCombo ? defender.comboCount + 1 : 1;
  const comboScale = Math.max(0.25, 1 - 0.1 * (defender.comboCount - 1));
  const maxMult = attacker.maxModeFrames > 0 ? MAX_MODE_DAMAGE_MULT : 1;
  const dmg = Math.max(1, Math.round(proj.damage * comboScale * maxMult));
  defender.hp = Math.max(0, defender.hp - dmg);
  defender.comboDamage = wasInCombo ? defender.comboDamage + dmg : dmg;
  defender.moveId = null;
  defender.moveFrame = 0;
  defender.hitstopFrames = proj.hitstop;
  addMeter(attacker, METER_GAIN.specialHit.attacker, true);
  addMeter(defender, METER_GAIN.specialHit.defender, false);
  if (defender.hp <= 0) {
    defender.state = "ko";
    defender.stateFrame = 0;
    defender.grounded = false;
    defender.vx = pushDir * 8;
    defender.vy = -9;
  } else {
    defender.state = "hitstun";
    defender.stateFrame = 0;
    defender.stunFrames = proj.hitstun;
    defender.vx = pushDir * proj.knockbackX;
  }
  events.push({
    type: "hit",
    frame,
    actor: attacker.side,
    target: defender.side,
    x: proj.x,
    y: proj.y,
    moveId: proj.moveId,
    tier: proj.tier,
    damage: dmg,
    comboCount: defender.comboCount
  });
}
function createPrng(seed) {
  let state = seed >>> 0;
  return () => {
    state = state + 1831565813 >>> 0;
    let t = Math.imul(state ^ state >>> 15, 1 | state);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const ROUND_OVER_DELAY_FRAMES = 60;
const BENCHMARK_MODE = Symbol("benchmarkMode");
class MatchSimulation {
  config;
  chars;
  inputs;
  prng;
  frame = 0;
  roundFrame = 0;
  roundTimerFrames;
  superFlashFrames = 0;
  superFlashActor = null;
  superFlashMoveName = null;
  score = {
    p1: 0,
    p2: 0,
    roundNumber: 1,
    isExtraRound: false
  };
  roundOver = false;
  roundOverTimer = 0;
  matchOver = false;
  matchResult = null;
  fighters;
  prevUpHeld = { p1: false, p2: false };
  projectiles = [];
  nextProjectileId = 1;
  constructor(config, mode = undefined) {
    const trackHistory = mode !== BENCHMARK_MODE;
    this.inputs = { p1: new InputProcessor(trackHistory), p2: new InputProcessor(trackHistory) };
    this.config = {
      p1Char: config.p1Char,
      p2Char: config.p2Char,
      stageId: config.stageId ?? "neon-alley",
      seed: config.seed ?? 1,
      roundsToWin: config.roundsToWin ?? 2,
      roundFrames: config.roundFrames ?? ROUND_FRAMES,
      swapSpawn: config.swapSpawn ?? false,
      training: {
        infiniteTime: config.training?.infiniteTime ?? false,
        autoRefillHp: config.training?.autoRefillHp ?? false,
        autoFullMeter: config.training?.autoFullMeter ?? false
      }
    };
    this.chars = {
      p1: getCharacter(this.config.p1Char),
      p2: getCharacter(this.config.p2Char)
    };
    this.prng = createPrng(this.config.seed);
    this.roundTimerFrames = this.config.roundFrames;
    this.fighters = {
      p1: this.createFighter("p1", 0),
      p2: this.createFighter("p2", 0)
    };
  }
  createFighter(side, carryMeter) {
    const char = this.chars[side];
    const isLeftSpawn = side === "p1" ? !this.config.swapSpawn : this.config.swapSpawn;
    const spawnX = isLeftSpawn ? P1_SPAWN_X : P2_SPAWN_X;
    const facing = isLeftSpawn ? 1 : -1;
    const initialMeter = this.config.training.autoFullMeter ? MAX_METER : carryMeter;
    return {
      side,
      characterId: char.id,
      x: spawnX,
      y: GROUND_Y,
      vx: 0,
      vy: 0,
      facing,
      grounded: true,
      hp: char.maxHp,
      maxHp: char.maxHp,
      displayHp: char.maxHp,
      guard: MAX_GUARD_GAUGE,
      maxGuard: MAX_GUARD_GAUGE,
      guardRecoveryCooldown: 0,
      meter: initialMeter,
      maxMeter: MAX_METER,
      maxModeFrames: 0,
      state: "idle",
      stateFrame: 0,
      moveId: null,
      moveFrame: 0,
      moveHasHit: false,
      moveWasBlocked: false,
      hitConnectedThisMove: false,
      stunFrames: 0,
      hitstopFrames: 0,
      invincibleFrames: 0,
      superArmorHits: 0,
      guardHoldFrames: 0,
      crouching: false,
      blockingLow: false,
      comboCount: 0,
      comboDamage: 0,
      wallBounceCount: 0,
      airJuggleCount: 0,
      airJumpsUsed: 0,
      grabbedBy: null,
      throwHitFrame: -1,
      grabbedFrame: 0,
      grabMoveId: null,
      lastFrameAdvantage: null,
      lastForwardTapFrame: -100,
      lastBackTapFrame: -100,
      rollDir: facing
    };
  }
  getFrame() {
    return this.frame;
  }
  getPrngSample() {
    return this.prng();
  }
  isMatchOver() {
    return this.matchOver;
  }
  getMatchResult() {
    return this.matchResult ? { ...this.matchResult, score: { ...this.matchResult.score } } : null;
  }
  getInputHistory(side) {
    return this.inputs[side].getHistory();
  }
  setTrainingOptions(opts) {
    Object.assign(this.config.training, opts);
  }
  resetRound(preserveMeter = true) {
    const m1 = preserveMeter ? this.fighters.p1.meter : 0;
    const m2 = preserveMeter ? this.fighters.p2.meter : 0;
    this.fighters.p1 = this.createFighter("p1", m1);
    this.fighters.p2 = this.createFighter("p2", m2);
    this.inputs.p1.reset();
    this.inputs.p2.reset();
    this.prevUpHeld = { p1: false, p2: false };
    this.projectiles = [];
    this.roundFrame = 0;
    this.roundTimerFrames = this.config.roundFrames;
    this.roundOver = false;
    this.roundOverTimer = 0;
    this.superFlashFrames = 0;
    this.superFlashActor = null;
    this.superFlashMoveName = null;
  }
  /** Test/training helper to position fighters directly */
  debugSetPositions(p1X, p2X) {
    this.fighters.p1.x = Math.max(STAGE_LEFT_BOUND, Math.min(STAGE_RIGHT_BOUND, p1X));
    this.fighters.p2.x = Math.max(STAGE_LEFT_BOUND, Math.min(STAGE_RIGHT_BOUND, p2X));
    updateFacing(this.fighters.p1, this.fighters.p2);
  }
  /** Test/training helper to patch fighter fields deterministically */
  debugSetFighterState(side, patch) {
    Object.assign(this.fighters[side], patch);
  }
  getDebugSnapshot() {
    const p1 = this.fighters.p1;
    const p2 = this.fighters.p2;
    const m1 = p1.moveId ? this.chars.p1.moves[p1.moveId] ?? null : null;
    const m2 = p2.moveId ? this.chars.p2.moves[p2.moveId] ?? null : null;
    return {
      frame: this.frame,
      roundFrame: this.roundFrame,
      roundTimerFrames: this.roundTimerFrames,
      superFlashFrames: this.superFlashFrames,
      superFlashActor: this.superFlashActor,
      superFlashMoveName: this.superFlashMoveName,
      score: { ...this.score },
      roundOver: this.roundOver,
      roundOverTimer: this.roundOverTimer,
      matchOver: this.matchOver,
      matchResult: this.getMatchResult(),
      p1: { ...p1 },
      p2: { ...p2 },
      projectiles: this.projectiles.map((p) => ({ ...p })),
      boxes: {
        p1: {
          pushbox: getPushbox(p1),
          hurtbox: getHurtbox(p1),
          hitbox: getActiveHitbox(p1, m1)
        },
        p2: {
          pushbox: getPushbox(p2),
          hurtbox: getHurtbox(p2),
          hitbox: getActiveHitbox(p2, m2)
        }
      }
    };
  }
  /** Zero-copy readonly view for headless high-throughput AI simulation */
  getHeadlessView() {
    return {
      frame: this.frame,
      roundFrame: this.roundFrame,
      roundTimerFrames: this.roundTimerFrames,
      p1: this.fighters.p1,
      p2: this.fighters.p2,
      projectiles: this.projectiles
    };
  }
  /**
   * High-throughput headless 60Hz tick — executes the exact same 6-stage deterministic
   * pipeline as step() without allocating Canvas debug snapshots or box rectangles.
   */
  stepHeadless(p1Input, p2Input) {
    return this.stepCore(p1Input, p2Input);
  }
  /**
   * Fixed 6-stage deterministic 60Hz tick (Spec 5.1.1).
   */
  step(p1Input, p2Input) {
    const events = this.stepCore(p1Input, p2Input);
    return {
      frame: this.frame,
      events,
      snapshot: this.getDebugSnapshot()
    };
  }
  stepCore(p1Input, p2Input, events = []) {
    if (this.matchOver) {
      return events;
    }
    this.frame += 1;
    if (this.roundOver) {
      this.roundOverTimer -= 1;
      this.updateDisplayHp(this.fighters.p1);
      this.updateDisplayHp(this.fighters.p2);
      if (this.roundOverTimer <= 0 && !this.matchOver) {
        this.score.roundNumber += 1;
        this.resetRound(true);
      }
      return events;
    }
    const p1 = this.fighters.p1;
    const p2 = this.fighters.p2;
    const raw1 = this.inputs.p1.normalizeInput(p1Input, p1.facing);
    const raw2 = this.inputs.p2.normalizeInput(p2Input, p2.facing);
    const freeze1 = this.superFlashFrames > 0 || p1.hitstopFrames > 0;
    const freeze2 = this.superFlashFrames > 0 || p2.hitstopFrames > 0;
    this.inputs.p1.pushFrame(raw1, p1.facing, freeze1);
    this.inputs.p2.pushFrame(raw2, p2.facing, freeze2);
    if (this.superFlashFrames > 0) {
      this.superFlashFrames -= 1;
      if (this.superFlashFrames === 0) {
        this.superFlashActor = null;
        this.superFlashMoveName = null;
      }
      return events;
    }
    this.roundFrame += 1;
    this.updateGuardHoldCounter(p1, raw1, p2.x);
    this.updateGuardHoldCounter(p2, raw2, p1.x);
    this.resolveThrowTechStage("p1", "p2", events);
    this.resolveThrowTechStage("p2", "p1", events);
    this.advanceFighter("p1", raw1, p2, events);
    this.advanceFighter("p2", raw2, p1, events);
    resolvePushboxes(p1, p2);
    updateFacing(p1, p2);
    if (p1.guardHoldFrames === 0 && canGuard(p1) && awayFromAttacker(p1, raw1, p2.x)) {
      p1.guardHoldFrames = 1;
    }
    if (p2.guardHoldFrames === 0 && canGuard(p2) && awayFromAttacker(p2, raw2, p1.x)) {
      p2.guardHoldFrames = 1;
    }
    this.advanceProjectiles();
    this.resolveCombatStage(raw1, raw2, events);
    if (this.config.training.autoFullMeter) {
      p1.meter = MAX_METER;
      p2.meter = MAX_METER;
    }
    if (this.config.training.autoRefillHp) {
      for (const f of [p1, p2]) {
        if (f.comboCount === 0 && (f.state === "idle" || f.state === "walk" || f.state === "crouch")) {
          f.hp = f.maxHp;
        }
      }
    }
    this.updateDisplayHp(p1);
    this.updateDisplayHp(p2);
    this.resolveRoundStage(events);
    return events;
  }
  updateDisplayHp(f) {
    if (f.displayHp > f.hp) {
      f.displayHp = Math.max(f.hp, f.displayHp - Math.max(2, (f.displayHp - f.hp) * 0.14));
    } else {
      f.displayHp = f.hp;
    }
  }
  updateGuardHoldCounter(f, raw, opponentX) {
    if (canGuard(f) && awayFromAttacker(f, raw, opponentX)) {
      f.guardHoldFrames = Math.min(999, f.guardHoldFrames + 1);
    } else {
      f.guardHoldFrames = 0;
    }
  }
  resolveThrowTechStage(defenderSide, attackerSide, events) {
    const defender = this.fighters[defenderSide];
    const attacker = this.fighters[attackerSide];
    if (defender.state !== "grabbed" || defender.grabbedBy !== attackerSide) return;
    const elapsed = this.frame - defender.throwHitFrame;
    defender.grabbedFrame = elapsed;
    if (elapsed <= THROW_TECH_LAST_OFFSET) {
      if (this.inputs[defenderSide].consumeThrowTech()) {
        const pushDir2 = attacker.x <= defender.x ? 1 : -1;
        defender.state = "throwTech";
        defender.stateFrame = 0;
        defender.stunFrames = 14;
        defender.vx = pushDir2 * 8.5;
        defender.grabbedBy = null;
        defender.grabMoveId = null;
        defender.grabbedFrame = 0;
        attacker.state = "throwTech";
        attacker.stateFrame = 0;
        attacker.stunFrames = 14;
        attacker.moveId = null;
        attacker.moveFrame = 0;
        attacker.vx = -pushDir2 * 8.5;
        events.push({
          type: "throwTech",
          frame: this.frame,
          actor: defenderSide,
          target: attackerSide,
          x: (attacker.x + defender.x) / 2,
          y: defender.y - 84,
          label: "TECH!"
        });
      }
      return;
    }
    const moveId = defender.grabMoveId ?? "throw";
    const move = this.chars[attackerSide].moves[moveId];
    const pushDir = attacker.x <= defender.x ? 1 : -1;
    applyDirectThrowDamage(this.frame, attacker, defender, move, pushDir, events);
  }
  advanceFighter(side, raw, opponent, events) {
    const f = this.fighters[side];
    const char = this.chars[side];
    const proc = this.inputs[side];
    if (f.hitstopFrames > 0) {
      f.hitstopFrames -= 1;
      return;
    }
    if (f.invincibleFrames > 0) f.invincibleFrames -= 1;
    if (f.maxModeFrames > 0) f.maxModeFrames -= 1;
    if (f.guardRecoveryCooldown > 0) {
      f.guardRecoveryCooldown -= 1;
    } else if (f.guard < f.maxGuard && f.state !== "block" && f.state !== "guardCrush") {
      f.guard = Math.min(f.maxGuard, f.guard + GUARD_RECOVERY_PER_FRAME);
    }
    f.stateFrame += 1;
    if (f.state === "grabbed" || f.state === "ko" || f.state === "victory") {
      if (f.state === "ko") integrateFighterPhysics(f);
      return;
    }
    if (f.state === "hitstun" || f.state === "block" || f.state === "guardCrush" || f.state === "throwTech") {
      if (f.state === "block") {
        const intent2 = proc.resolveIntent({
          facing: f.facing,
          grounded: f.grounded,
          meter: f.meter,
          inMaxMode: f.maxModeFrames > 0,
          distance: Math.abs(f.x - opponent.x),
          canCancel: false,
          inNeutral: false,
          inBlockstun: true,
          canQuickRecover: false,
          currentMoveTier: null,
          hasFollowUp: false
        });
        if (intent2?.kind === "burst") {
          this.executeGuardBurst(f, opponent, events);
          return;
        }
      }
      const justLanded2 = integrateFighterPhysics(f);
      if (f.stunFrames > 0) f.stunFrames -= 1;
      if (f.grounded && (f.stunFrames <= 0 || justLanded2 && f.state === "hitstun" && f.stunFrames <= 4)) {
        this.returnToNeutral(f);
      }
      return;
    }
    if (f.state === "knockdown") {
      const justLanded2 = integrateFighterPhysics(f);
      if (justLanded2) {
        const qr = proc.resolveIntent({
          facing: f.facing,
          grounded: true,
          meter: f.meter,
          inMaxMode: f.maxModeFrames > 0,
          distance: Math.abs(f.x - opponent.x),
          canCancel: false,
          inNeutral: false,
          inBlockstun: false,
          canQuickRecover: true,
          currentMoveTier: null,
          hasFollowUp: false
        });
        if (qr?.kind === "dodge") {
          f.state = "wakeup";
          f.stateFrame = 0;
          f.stunFrames = 10;
          f.invincibleFrames = QUICK_RECOVERY_INVINCIBLE_FRAMES;
          f.vx = -f.facing * 6.5;
          f.comboCount = 0;
          f.comboDamage = 0;
          f.wallBounceCount = 0;
          f.airJuggleCount = 0;
          return;
        }
        f.stunFrames = 24;
      } else if (f.grounded) {
        if (f.stunFrames > 0) f.stunFrames -= 1;
        if (f.stunFrames <= 0) {
          f.state = "wakeup";
          f.stateFrame = 0;
          f.stunFrames = 8;
          f.invincibleFrames = 8;
          f.comboCount = 0;
          f.comboDamage = 0;
          f.wallBounceCount = 0;
          f.airJuggleCount = 0;
        }
      }
      return;
    }
    if (f.state === "wakeup") {
      integrateFighterPhysics(f);
      if (f.stunFrames > 0) f.stunFrames -= 1;
      if (f.stunFrames <= 0) {
        this.returnToNeutral(f);
      }
      return;
    }
    if (f.state === "roll") {
      f.vx = f.rollDir * ROLL_SPEED;
      integrateFighterPhysics(f);
      if (f.stateFrame >= ROLL_DURATION) {
        this.returnToNeutral(f);
      }
      return;
    }
    if (f.state === "backdash") {
      f.vx = -f.facing * BACKDASH_SPEED;
      integrateFighterPhysics(f);
      if (f.stateFrame >= BACKDASH_DURATION) {
        this.returnToNeutral(f);
      }
      return;
    }
    if (f.state === "attack" && f.moveId) {
      const move = char.moves[f.moveId];
      if (move.hitHeight === "throw" && !move.unbreakableThrow && opponent.state === "grabbed" && opponent.grabbedBy === side) {
        return;
      }
      const canCancel = f.moveHasHit || f.moveWasBlocked;
      if (canCancel) {
        const cancelIntent = proc.resolveIntent({
          facing: f.facing,
          grounded: f.grounded,
          meter: f.meter,
          inMaxMode: f.maxModeFrames > 0,
          distance: Math.abs(f.x - opponent.x),
          canCancel: true,
          inNeutral: false,
          inBlockstun: false,
          canQuickRecover: false,
          currentMoveTier: move.tier,
          hasFollowUp: Boolean(move.followUpId)
        });
        if (cancelIntent) {
          this.executeCommand(f, char, opponent, cancelIntent, raw, events, true);
          return;
        }
      }
      f.moveFrame += 1;
      if (move.teleportBehind && f.moveFrame === (move.teleportFrame ?? 6)) {
        const behindDir = opponent.x >= f.x ? 1 : -1;
        const targetX = opponent.x + behindDir * 78;
        const clampedX = Math.max(STAGE_LEFT_BOUND + 12, Math.min(STAGE_RIGHT_BOUND - 12, targetX));
        const originX = f.x;
        f.x = clampedX;
        f.facing = opponent.x >= f.x ? 1 : -1;
        events.push({
          type: "shadowStep",
          frame: this.frame,
          actor: side,
          x: originX,
          y: f.y - 80,
          moveId: move.id,
          tier: move.tier,
          label: "SHADOW STEP!"
        });
      }
      if (move.projectile && f.moveFrame === move.projectile.spawnFrame) {
        this.spawnProjectile(f, move);
        events.push({
          type: "projectileSpawn",
          frame: this.frame,
          actor: side,
          x: f.x + f.facing * move.projectile.offsetX,
          y: f.y - move.projectile.offsetY,
          moveId: move.id,
          tier: move.tier
        });
      }
      if (f.moveFrame <= move.startup + move.active) {
        if (move.moveVelX !== void 0) {
          f.vx = f.facing * move.moveVelX;
        } else if (f.grounded) {
          f.vx *= 0.78;
        }
        if (move.moveVelY !== void 0 && f.moveFrame === move.startup) {
          f.vy = move.moveVelY;
          f.grounded = false;
        }
      } else if (f.grounded) {
        f.vx *= 0.72;
      }
      if (f.moveFrame > move.startup + move.active) {
        f.superArmorHits = 0;
      }
      const justLanded2 = integrateFighterPhysics(f);
      const totalFrames = move.startup + move.active + move.recovery;
      if (move.airOnly && justLanded2 || f.moveFrame >= totalFrames) {
        this.returnToNeutral(f);
      }
      return;
    }
    const intent = proc.resolveIntent({
      facing: f.facing,
      grounded: f.grounded,
      meter: f.meter,
      inMaxMode: f.maxModeFrames > 0,
      distance: Math.abs(f.x - opponent.x),
      canCancel: false,
      inNeutral: true,
      inBlockstun: false,
      canQuickRecover: false,
      currentMoveTier: null,
      hasFollowUp: false
    });
    if (intent) {
      this.executeCommand(f, char, opponent, intent, raw, events, false);
      return;
    }
    const speedMult = f.maxModeFrames > 0 ? MAX_MODE_SPEED_MULT : 1;
    const forward = f.facing === 1 ? raw.right : raw.left;
    const back = f.facing === 1 ? raw.left : raw.right;
    const upRisingEdge = raw.up && !this.prevUpHeld[side];
    this.prevUpHeld[side] = raw.up;
    if (f.grounded) {
      if (raw.up) {
        f.grounded = false;
        f.crouching = false;
        f.state = "jump";
        f.stateFrame = 0;
        f.vy = char.jumpVelocity;
        f.vx = forward ? f.facing * char.walkForwardSpeed * 1.15 * speedMult : back ? -f.facing * char.walkBackwardSpeed * 1.1 * speedMult : 0;
      } else if (raw.down) {
        f.crouching = true;
        f.state = "crouch";
        f.vx = 0;
      } else if (forward) {
        f.crouching = false;
        const justTappedForward = f.state !== "walk" && f.state !== "dash" && this.frame - f.lastForwardTapFrame <= 12;
        if (justTappedForward || f.state === "dash") {
          f.state = "dash";
          f.vx = f.facing * char.dashSpeed * speedMult;
        } else {
          f.state = "walk";
          f.vx = f.facing * char.walkForwardSpeed * speedMult;
          f.lastForwardTapFrame = this.frame;
        }
      } else if (back) {
        f.crouching = false;
        const justTappedBack = f.state !== "walk" && this.frame - f.lastBackTapFrame <= 12;
        if (justTappedBack) {
          f.state = "backdash";
          f.stateFrame = 0;
          f.invincibleFrames = BACKDASH_INVINCIBLE_FRAMES;
          f.vx = -f.facing * BACKDASH_SPEED;
        } else {
          f.state = "walk";
          f.vx = -f.facing * char.walkBackwardSpeed * speedMult;
          f.lastBackTapFrame = this.frame;
        }
      } else {
        f.crouching = false;
        f.state = "idle";
        f.vx = 0;
      }
    } else if (upRisingEdge && f.airJumpsUsed < char.airJumps) {
      f.airJumpsUsed += 1;
      f.vy = char.jumpVelocity * 0.9;
      f.vx = forward ? f.facing * char.walkForwardSpeed * 1.2 * speedMult : back ? -f.facing * char.walkBackwardSpeed * 1.1 * speedMult : f.vx * 0.7;
    }
    const justLanded = integrateFighterPhysics(f);
    if (justLanded) {
      f.state = "idle";
      f.stateFrame = 0;
      f.vx = 0;
    }
  }
  returnToNeutral(f) {
    f.state = f.grounded ? "idle" : "jump";
    f.stateFrame = 0;
    f.moveId = null;
    f.moveFrame = 0;
    f.moveHasHit = false;
    f.moveWasBlocked = false;
    f.hitConnectedThisMove = false;
    f.stunFrames = 0;
    f.superArmorHits = 0;
    f.crouching = false;
    f.blockingLow = false;
    f.comboCount = 0;
    f.comboDamage = 0;
    f.wallBounceCount = 0;
    f.airJuggleCount = 0;
  }
  executeGuardBurst(defender, attacker, events) {
    defender.meter = Math.max(0, defender.meter - BURST_COST);
    defender.state = "idle";
    defender.stateFrame = 0;
    defender.stunFrames = 0;
    defender.invincibleFrames = 10;
    defender.comboCount = 0;
    defender.wallBounceCount = 0;
    const pushDir = defender.x <= attacker.x ? 1 : -1;
    attacker.vx = pushDir * 14;
    attacker.moveId = null;
    attacker.state = "hitstun";
    attacker.stunFrames = 12;
    events.push({
      type: "guardBurst",
      frame: this.frame,
      actor: defender.side,
      target: attacker.side,
      x: defender.x,
      y: defender.y - 80,
      label: "GUARD BURST!"
    });
  }
  executeCommand(f, char, opponent, cmd, raw, events, isCancel) {
    if (cmd.kind === "burst") {
      f.meter = Math.max(0, f.meter - BURST_COST);
      f.maxModeFrames = MAX_MODE_DURATION_FRAMES;
      f.invincibleFrames = 8;
      f.moveId = null;
      f.moveFrame = 0;
      f.moveHasHit = false;
      f.moveWasBlocked = false;
      if (isCancel) {
        f.state = "dash";
        f.stateFrame = 0;
        f.vx = f.facing * char.dashSpeed * 1.15;
      } else {
        f.state = "idle";
        f.stateFrame = 0;
        if (Math.abs(f.x - opponent.x) <= 170) {
          const pushDir = f.x <= opponent.x ? 1 : -1;
          opponent.vx = pushDir * 12;
        }
      }
      events.push({
        type: "burst",
        frame: this.frame,
        actor: f.side,
        x: f.x,
        y: f.y - 84,
        label: "MAX BURST!"
      });
      return;
    }
    if (cmd.kind === "dodge") {
      if (!f.grounded) return;
      const back = f.facing === 1 ? raw.left : raw.right;
      f.state = "roll";
      f.stateFrame = 0;
      f.crouching = false;
      f.rollDir = back ? f.facing === 1 ? -1 : 1 : f.facing;
      f.invincibleFrames = ROLL_INVINCIBLE_FRAMES;
      f.vx = f.rollDir * ROLL_SPEED;
      return;
    }
    let moveId = null;
    if (cmd.kind === "maxSuper") {
      moveId = "maxSuper";
      const cost = f.maxModeFrames > 0 ? MAX_SUPER_IN_MAX_MODE_COST : MAX_SUPER_COST;
      f.meter = Math.max(0, f.meter - cost);
      this.superFlashFrames = SUPER_FLASH_FRAMES;
      this.superFlashActor = f.side;
      this.superFlashMoveName = char.moves.maxSuper.name;
      events.push({
        type: "superFlash",
        frame: this.frame,
        actor: f.side,
        x: f.x,
        y: f.y - 90,
        moveId: "maxSuper",
        tier: "maxSuper",
        label: char.moves.maxSuper.name
      });
    } else if (cmd.kind === "super") {
      moveId = "super";
      f.meter = Math.max(0, f.meter - SUPER_COST);
    } else if (cmd.kind === "sp2") {
      moveId = "sp2";
    } else if (cmd.kind === "sp1Alt") {
      moveId = "sp1Alt";
    } else if (cmd.kind === "sp1") {
      const curMove = f.moveId ? char.moves[f.moveId] : null;
      if (isCancel && curMove?.followUpId && char.moves[curMove.followUpId]) {
        moveId = curMove.followUpId;
      } else {
        moveId = "sp1";
      }
    } else if (cmd.kind === "throw") {
      moveId = "throw";
    } else if (cmd.kind === "commandAttack") {
      moveId = "commandAttack";
    } else if (cmd.kind === "heavy") {
      moveId = !f.grounded ? "jumpHeavy" : raw.down ? "crouchHeavy" : "standHeavy";
    } else if (cmd.kind === "light") {
      moveId = !f.grounded ? "jumpLight" : raw.down ? "crouchLight" : "standLight";
    }
    if (!moveId || !char.moves[moveId]) return;
    const move = char.moves[moveId];
    if (move.tier === "special") {
      addMeter(f, METER_GAIN.specialStartup, true);
    }
    if (move.tier === "special" || move.tier === "super" || move.tier === "maxSuper") {
      events.push({
        type: "skillStartup",
        frame: this.frame,
        actor: f.side,
        x: f.x,
        y: f.y - 84,
        moveId: move.id,
        tier: move.tier,
        label: move.name
      });
    }
    f.state = "attack";
    f.stateFrame = 0;
    f.moveId = moveId;
    f.moveFrame = 0;
    f.moveHasHit = false;
    f.moveWasBlocked = false;
    f.hitConnectedThisMove = false;
    f.crouching = f.grounded && (moveId === "crouchLight" || moveId === "crouchHeavy");
    f.invincibleFrames = Math.max(f.invincibleFrames, move.invincibleFrames ?? 0);
    f.superArmorHits = move.superArmorHits ?? 0;
    if (f.grounded && move.moveVelX === void 0) {
      f.vx = 0;
    }
  }
  spawnProjectile(owner, move) {
    const spec = move.projectile;
    this.projectiles.push({
      id: this.nextProjectileId++,
      owner: owner.side,
      x: owner.x + owner.facing * spec.offsetX,
      y: owner.y - spec.offsetY,
      vx: owner.facing * spec.speedX,
      vy: spec.speedY ?? 0,
      radius: spec.radius,
      damage: move.damage,
      chipDamage: move.chipDamage,
      guardDamage: move.guardDamage,
      hitstun: move.hitstun,
      blockstun: move.blockstun,
      hitstop: move.hitstop,
      knockbackX: move.knockbackX,
      knockbackY: move.knockbackY,
      hitHeight: move.hitHeight,
      ttl: spec.ttl,
      color: spec.color,
      moveId: move.id,
      tier: move.tier
    });
  }
  advanceProjectiles() {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.ttl -= 1;
      if (p.ttl <= 0 || p.x < -60 || p.x > STAGE_RIGHT_BOUND + 120) {
        this.projectiles.splice(i, 1);
      }
    }
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      for (let j = i - 1; j >= 0; j--) {
        const a = this.projectiles[i];
        const b = this.projectiles[j];
        if (!a || !b || a.owner === b.owner) continue;
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const sumR = a.radius + b.radius;
        if (dx * dx + dy * dy <= sumR * sumR) {
          this.projectiles.splice(i, 1);
          this.projectiles.splice(j, 1);
          i--;
          break;
        }
      }
    }
  }
  resolveCombatStage(raw1, raw2, events) {
    const p1 = this.fighters.p1;
    const p2 = this.fighters.p2;
    const m1 = p1.moveId ? this.chars.p1.moves[p1.moveId] ?? null : null;
    const m2 = p2.moveId ? this.chars.p2.moves[p2.moveId] ?? null : null;
    const hb1 = !p1.hitConnectedThisMove && p1.hitstopFrames === 0 ? getActiveHitbox(p1, m1) : null;
    const hb2 = !p2.hitConnectedThisMove && p2.hitstopFrames === 0 ? getActiveHitbox(p2, m2) : null;
    const hurt1 = hb2 ? getHurtbox(p1) : null;
    const hurt2 = hb1 ? getHurtbox(p2) : null;
    const p1HitsP2 = Boolean(hb1 && hurt2 && m1 && rectsOverlap(hb1, hurt2));
    const p2HitsP1 = Boolean(hb2 && hurt1 && m2 && rectsOverlap(hb2, hurt1));
    if (p1HitsP2 && m1) {
      const remActive = Math.max(0, m1.startup + m1.active - 1 - p1.moveFrame);
      resolveMeleeContact({
        frame: this.frame,
        attacker: p1,
        defender: p2,
        defenderRaw: raw2,
        move: m1,
        attackerRemainingActive: remActive,
        events
      });
    }
    if (p2HitsP1 && m2) {
      const remActive = Math.max(0, m2.startup + m2.active - 1 - p2.moveFrame);
      resolveMeleeContact({
        frame: this.frame,
        attacker: p2,
        defender: p1,
        defenderRaw: raw1,
        move: m2,
        attackerRemainingActive: remActive,
        events
      });
    }
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const proj = this.projectiles[i];
      const targetSide = proj.owner === "p1" ? "p2" : "p1";
      const target = this.fighters[targetSide];
      const targetHurt = getHurtbox(target);
      if (!targetHurt) continue;
      if (circleIntersectsRect(proj.x, proj.y, proj.radius, targetHurt)) {
        resolveProjectileContact(
          this.frame,
          proj,
          this.fighters[proj.owner],
          target,
          targetSide === "p1" ? raw1 : raw2,
          events
        );
        this.projectiles.splice(i, 1);
      }
    }
  }
  resolveRoundStage(events) {
    const p1 = this.fighters.p1;
    const p2 = this.fighters.p2;
    if (!this.config.training.infiniteTime && this.roundTimerFrames > 0) {
      this.roundTimerFrames -= 1;
    }
    const p1Dead = p1.hp <= 0;
    const p2Dead = p2.hp <= 0;
    if (p1Dead && p2Dead) {
      events.push({ type: "ko", frame: this.frame, actor: "p1", label: "DOUBLE K.O.!" });
      this.finishRound("draw", "doubleKo", events);
      return;
    }
    if (p1Dead) {
      p2.state = "victory";
      events.push({ type: "ko", frame: this.frame, actor: "p2", target: "p1", label: "K.O.!" });
      this.finishRound("p2", "ko", events);
      return;
    }
    if (p2Dead) {
      p1.state = "victory";
      events.push({ type: "ko", frame: this.frame, actor: "p1", target: "p2", label: "K.O.!" });
      this.finishRound("p1", "ko", events);
      return;
    }
    if (!this.config.training.infiniteTime && this.roundTimerFrames <= 0) {
      const p1Pct = p1.hp / p1.maxHp;
      const p2Pct = p2.hp / p2.maxHp;
      let winner = "draw";
      if (p1Pct > p2Pct) winner = "p1";
      else if (p2Pct > p1Pct) winner = "p2";
      this.finishRound(winner, "timeOver", events);
    }
  }
  finishRound(winner, reason, events) {
    this.roundOver = true;
    this.roundOverTimer = ROUND_OVER_DELAY_FRAMES;
    events.push({
      type: "roundEnd",
      frame: this.frame,
      actor: winner === "draw" ? "p1" : winner,
      winner,
      reason,
      label: reason === "timeOver" ? "TIME OVER" : winner === "draw" ? "DRAW" : `${winner.toUpperCase()} WINS`
    });
    const target = this.config.roundsToWin;
    if (winner === "p1") {
      this.score.p1 += 1;
    } else if (winner === "p2") {
      this.score.p2 += 1;
    } else {
      const p1AtMP = this.score.p1 >= target - 1;
      const p2AtMP = this.score.p2 >= target - 1;
      if (!p1AtMP && !p2AtMP) {
        this.score.p1 += 1;
        this.score.p2 += 1;
      } else if (p1AtMP && !p2AtMP) {
        this.score.p2 += 1;
      } else if (!p1AtMP && p2AtMP) {
        this.score.p1 += 1;
      } else {
        if (!this.score.isExtraRound) {
          this.score.isExtraRound = true;
        } else {
          this.matchOver = true;
          this.matchResult = {
            winner: "draw",
            score: { ...this.score },
            totalFrames: this.frame,
            reason: "extraRoundDraw"
          };
          events.push({
            type: "matchEnd",
            frame: this.frame,
            actor: "p1",
            winner: "draw",
            label: "MATCH DRAW"
          });
          return;
        }
      }
    }
    if (this.score.p1 >= target || this.score.p2 >= target) {
      const matchWinner = this.score.p1 >= target ? "p1" : "p2";
      this.matchOver = true;
      this.matchResult = {
        winner: matchWinner,
        score: { ...this.score },
        totalFrames: this.frame,
        reason: "rounds"
      };
      events.push({
        type: "matchEnd",
        frame: this.frame,
        actor: matchWinner,
        winner: matchWinner,
        label: `${matchWinner.toUpperCase()} CHAMPION`
      });
    }
  }
}
function getMoveRemainingFrames(f) {
  if (f.state !== "attack" || !f.moveId) {
    return f.stunFrames;
  }
  const char = getCharacter(f.characterId);
  const move = char.moves[f.moveId];
  if (!move) return 0;
  const total = move.startup + move.active + move.recovery;
  return Math.max(0, total - f.moveFrame);
}
function createObservationSlot() {
  return { frame: 0, roundFrame: 0, roundTimerFrames: 0, stageWidth: STAGE_WIDTH, distance: 0, self: {}, opponent: {}, projectiles: null };
}
function buildObservation(snapshot, side, reuse = undefined) {
  const selfRaw = side === "p1" ? snapshot.p1 : snapshot.p2;
  const oppRaw = side === "p1" ? snapshot.p2 : snapshot.p1;
  const selfVisibleState = selfRaw.state === "grabbed" && selfRaw.grabbedFrame < GRABBED_VISIBLE_FRAME ? "idle" : selfRaw.state;
  const oppVisibleMoveId = oppRaw.state === "attack" && oppRaw.moveFrame < MOVE_ID_VISIBLE_FRAME ? null : oppRaw.moveId;
  const oppVisibleState = oppRaw.state === "grabbed" && oppRaw.grabbedFrame < GRABBED_VISIBLE_FRAME ? "idle" : oppRaw.state;
  const observation = reuse ?? createObservationSlot();
  const { self, opponent } = observation;
  self.side = selfRaw.side;
  self.characterId = selfRaw.characterId;
  self.x = selfRaw.x;
  self.y = selfRaw.y;
  self.vx = selfRaw.vx;
  self.vy = selfRaw.vy;
  self.facing = selfRaw.facing;
  self.grounded = selfRaw.grounded;
  self.crouching = selfRaw.crouching;
  self.hp = selfRaw.hp;
  self.maxHp = selfRaw.maxHp;
  self.guard = selfRaw.guard;
  self.maxGuard = selfRaw.maxGuard;
  self.meter = selfRaw.meter;
  self.maxMeter = selfRaw.maxMeter;
  self.maxModeFrames = selfRaw.maxModeFrames;
  self.state = selfVisibleState;
  self.moveId = selfRaw.moveId;
  self.moveFrame = selfRaw.moveFrame;
  self.remainingFrames = getMoveRemainingFrames(selfRaw);
  self.canCancel = selfRaw.state === "attack" && (selfRaw.moveHasHit || selfRaw.moveWasBlocked);
  self.invulnerable = selfRaw.invincibleFrames > 0;
  self.superArmorHits = selfRaw.superArmorHits;
  self.comboCount = selfRaw.comboCount;
  opponent.side = oppRaw.side;
  opponent.characterId = oppRaw.characterId;
  opponent.x = oppRaw.x;
  opponent.y = oppRaw.y;
  opponent.vx = oppRaw.vx;
  opponent.vy = oppRaw.vy;
  opponent.facing = oppRaw.facing;
  opponent.grounded = oppRaw.grounded;
  opponent.crouching = oppRaw.crouching;
  opponent.hp = oppRaw.hp;
  opponent.maxHp = oppRaw.maxHp;
  opponent.guard = oppRaw.guard;
  opponent.maxGuard = oppRaw.maxGuard;
  opponent.meter = oppRaw.meter;
  opponent.maxMeter = oppRaw.maxMeter;
  opponent.inMaxMode = oppRaw.maxModeFrames > 0;
  opponent.state = oppVisibleState;
  opponent.moveId = oppVisibleMoveId;
  opponent.moveFrame = oppRaw.state === "attack" && oppVisibleMoveId === null ? 0 : oppRaw.moveFrame;
  opponent.comboCount = oppRaw.comboCount;
  observation.frame = snapshot.frame;
  observation.roundFrame = snapshot.roundFrame;
  observation.roundTimerFrames = snapshot.roundTimerFrames;
  observation.distance = Math.abs(selfRaw.x - oppRaw.x);
  if (reuse) {
    const projectiles = observation.projectiles ??= [];
    const source = snapshot.projectiles;
    for (let i = 0; i < source.length; i++) {
      const p = source[i];
      const q = projectiles[i] ??= {};
      q.id = p.id;
      q.owner = p.owner;
      q.x = p.x;
      q.y = p.y;
      q.vx = p.vx;
      q.vy = p.vy;
      q.radius = p.radius;
    }
    projectiles.length = source.length;
  } else {
    observation.projectiles = snapshot.projectiles.map((p) => ({
      id: p.id,
      owner: p.owner,
      x: p.x,
      y: p.y,
      vx: p.vx,
      vy: p.vy,
      radius: p.radius
    }));
  }
  return observation;
}
class ObservationPipeline {
  delayFrames;
  queue = [];
  constructor(delayFrames = 0) {
    this.delayFrames = Math.max(0, Math.floor(delayFrames));
  }
  getDelayFrames() {
    return this.delayFrames;
  }
  setDelayFrames(delayFrames) {
    this.delayFrames = Math.max(0, Math.floor(delayFrames));
    this.queue = [];
  }
  reset() {
    this.queue = [];
  }
  sampleAndRead(snapshot, side) {
    return this.sampleAndReadRaw(snapshot, side);
  }
  sampleAndReadRaw(source, side) {
    const current = buildObservation(source, side);
    if (this.delayFrames === 0) {
      this.queue = [current];
      return current;
    }
    this.queue.push(current);
    if (this.queue.length > this.delayFrames + 1) {
      this.queue.shift();
    }
    return this.queue[0];
  }
  peekLatest() {
    return this.queue.length > 0 ? this.queue[0] : null;
  }
}
// Benchmark slots retain detached observations. In the initial delay window,
// callbacks still receive the exact first object on every tick.
class BenchmarkObservationPipeline {
  queue = [];
  cursor = 0;
  constructor(delayFrames = 0) {
    this.capacity = Math.max(0, Math.floor(delayFrames)) + 1;
  }
  sample(source, side) {
    const current = buildObservation(source, side);
    if (this.capacity === 1) return current;
    const queue = this.queue;
    if (!(queue.length >= this.capacity)) {
      queue.push(current);
      return queue[0];
    }
    queue[this.cursor] = current;
    if (++this.cursor === this.capacity) this.cursor = 0;
    return queue[this.cursor];
  }
}
const compiledBenchmarkAgents = new WeakSet();
function createBenchmarkScriptAgent(source, { compilePrefix = "", faultPrefix = "" } = {}) {
  const bot = compileBenchmarkBotScript(source);
  if (bot.compileError) throw Error(compilePrefix + bot.compileError);
  const agent = Object.freeze({
    delayFrames: 4,
    reset: () => bot.resetMemory(),
    decide(observation) {
      const result = bot.execute(observation);
      if (result.error) throw Error(faultPrefix + result.error);
      return result;
    }
  });
  compiledBenchmarkAgents.add(agent);
  return agent;
}
class CompiledObservationPipeline {
  queue = [];
  cursor = 0;
  sample(view, side) {
    const slot = this.cursor;
    const queue = this.queue;
    buildObservation(view, side, queue[slot] ??= createObservationSlot());
    if (++this.cursor === 5) this.cursor = 0;
    return queue[this.cursor] ?? queue[0];
  }
}
function createBenchmarkObservationPipeline(agent) {
  // The DSL can retain only scalar memory and cannot write observation fields.
  // A host agent may keep or mutate its snapshot and receives detached objects.
  return compiledBenchmarkAgents.has(agent) ? new CompiledObservationPipeline() : new BenchmarkObservationPipeline(agent.delayFrames);
}
const ALL_CHARS = ["kaze", "titan", "rin", "zero"];
function runHeadlessBenchmark(options) {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  let p1Wins = 0;
  let p2Wins = 0;
  let draws = 0;
  let sumP1HpPct = 0;
  let sumP2HpPct = 0;
  let sumMaxComboP1 = 0;
  let sumMaxComboP2 = 0;
  let totalJustGuardsP1 = 0;
  let totalJustGuardsP2 = 0;
  let totalBudgetExceedsP1 = 0;
  let totalBudgetExceedsP2 = 0;
  let p1Hits = 0;
  let p1HitsTaken = 0;
  let p1BlocksTaken = 0;
  let p2BlocksTaken = 0;
  let p1ThrowsLanded = 0;
  let p1ThrowsTaken = 0;
  let p1ThrowTechs = 0;
  let p1GuardBreaksTaken = 0;
  let p1Bursts = 0;
  let p1SuperFlashes = 0;
  let sumP1DmgDealt = 0;
  let sumP1DmgTaken = 0;
  let totalFramesSimulated = 0;
  const roundFrames = options.roundFrames ?? 5940;
  const safetyCap = roundFrames * ((options.roundsToWin ?? 2) * 2 + 2);
  const matchIndexOffset = options.matchIndexOffset ?? 0;
  for (let m = 0; m < options.matches; m++) {
    const globalIdx = matchIndexOffset + m;
    const matchSeed = options.baseSeed + m * 31;
    const p1Char = options.p1Char === "all" ? ALL_CHARS[globalIdx % ALL_CHARS.length] : options.p1Char;
    const p2Char = options.p2Char === "all" ? ALL_CHARS[Math.floor(globalIdx / (options.p1Char === "all" ? ALL_CHARS.length : 1)) % ALL_CHARS.length] : options.p2Char;
    const cfg = {
      p1Char,
      p2Char,
      seed: matchSeed,
      roundsToWin: options.roundsToWin ?? 2,
      roundFrames
    };
    const sim = new MatchSimulation(cfg, BENCHMARK_MODE);
    const pipe1 = createBenchmarkObservationPipeline(options.p1Agent);
    const pipe2 = createBenchmarkObservationPipeline(options.p2Agent);
    options.p1Agent.reset(matchSeed + 1);
    options.p2Agent.reset(matchSeed + 2);
    let maxComboP1 = 0;
    let maxComboP2 = 0;
    let steps = 0;
    const events = [];
    while (!sim.isMatchOver() && steps < safetyCap) {
      const view = sim.getHeadlessView();
      const o1 = pipe1.sample(view, "p1");
      const o2 = pipe2.sample(view, "p2");
      const r1 = options.p1Agent.decide(o1);
      const r2 = options.p2Agent.decide(o2);
      if (r1.budgetExceeded) totalBudgetExceedsP1++;
      if (r2.budgetExceeded) totalBudgetExceedsP2++;
      events.length = 0;
      sim.stepCore(r1.action, r2.action, events);
      steps++;
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        switch (ev.type) {
          case "hit":
            if (ev.actor === "p1") {
              p1Hits++;
              sumP1DmgDealt += ev.damage ?? 0;
              if (ev.comboCount && ev.comboCount > maxComboP1) maxComboP1 = ev.comboCount;
            } else {
              p1HitsTaken++;
              sumP1DmgTaken += ev.damage ?? 0;
              if (ev.comboCount && ev.comboCount > maxComboP2) maxComboP2 = ev.comboCount;
            }
            break;
          case "block":
            if (ev.actor === "p1") p1BlocksTaken++;
            else p2BlocksTaken++;
            break;
          case "justGuard":
            if (ev.actor === "p1") totalJustGuardsP1++;
            else totalJustGuardsP2++;
            break;
          case "throwConnect":
            if (ev.damage && ev.damage > 0) {
              if (ev.actor === "p1") {
                p1ThrowsLanded++;
                sumP1DmgDealt += ev.damage;
              } else {
                p1ThrowsTaken++;
                sumP1DmgTaken += ev.damage;
              }
            }
            break;
          case "throwTech":
            if (ev.actor === "p1") p1ThrowTechs++;
            break;
          case "guardCrush":
            if (ev.target === "p1") p1GuardBreaksTaken++;
            break;
          case "burst":
          case "guardBurst":
            if (ev.actor === "p1") p1Bursts++;
            break;
          case "superFlash":
            if (ev.actor === "p1") p1SuperFlashes++;
            break;
        }
      }
    }
    const result = sim.getMatchResult();
    if (result?.winner === "p1") p1Wins++;
    else if (result?.winner === "p2") p2Wins++;
    else draws++;
    const endView = sim.getHeadlessView();
    sumP1HpPct += endView.p1.hp / endView.p1.maxHp;
    sumP2HpPct += endView.p2.hp / endView.p2.maxHp;
    sumMaxComboP1 += maxComboP1;
    sumMaxComboP2 += maxComboP2;
    totalFramesSimulated += sim.getFrame();
  }
  const elapsedMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
  const n = Math.max(1, options.matches);
  return {
    matches: options.matches,
    p1Wins,
    p2Wins,
    draws,
    p1WinRate: p1Wins / n,
    avgP1HpPct: sumP1HpPct / n,
    avgP2HpPct: sumP2HpPct / n,
    avgMaxComboP1: sumMaxComboP1 / n,
    avgMaxComboP2: sumMaxComboP2 / n,
    totalJustGuardsP1,
    totalJustGuardsP2,
    totalBudgetExceedsP1,
    totalBudgetExceedsP2,
    p1Hits,
    p1HitsTaken,
    p1BlocksTaken,
    p2BlocksTaken,
    p1ThrowsLanded,
    p1ThrowsTaken,
    p1ThrowTechs,
    p1GuardBreaksTaken,
    p1Bursts,
    p1SuperFlashes,
    avgP1DamageDealt: sumP1DmgDealt / n,
    avgP1DamageTaken: sumP1DmgTaken / n,
    avgMatchFrames: totalFramesSimulated / n,
    totalFramesSimulated,
    elapsedMs
  };
}
function mergeBenchmarkReports(chunks, wallElapsedMs) {
  let matches = 0;
  let p1Wins = 0;
  let p2Wins = 0;
  let draws = 0;
  let wP1Hp = 0;
  let wP2Hp = 0;
  let wCombo1 = 0;
  let wCombo2 = 0;
  let wDmgDealt = 0;
  let wDmgTaken = 0;
  let totalJustGuardsP1 = 0;
  let totalJustGuardsP2 = 0;
  let totalBudgetExceedsP1 = 0;
  let totalBudgetExceedsP2 = 0;
  let p1Hits = 0;
  let p1HitsTaken = 0;
  let p1BlocksTaken = 0;
  let p2BlocksTaken = 0;
  let p1ThrowsLanded = 0;
  let p1ThrowsTaken = 0;
  let p1ThrowTechs = 0;
  let p1GuardBreaksTaken = 0;
  let p1Bursts = 0;
  let p1SuperFlashes = 0;
  let totalFramesSimulated = 0;
  for (const c of chunks) {
    matches += c.matches;
    p1Wins += c.p1Wins;
    p2Wins += c.p2Wins;
    draws += c.draws;
    wP1Hp += c.avgP1HpPct * c.matches;
    wP2Hp += c.avgP2HpPct * c.matches;
    wCombo1 += c.avgMaxComboP1 * c.matches;
    wCombo2 += c.avgMaxComboP2 * c.matches;
    wDmgDealt += c.avgP1DamageDealt * c.matches;
    wDmgTaken += c.avgP1DamageTaken * c.matches;
    totalJustGuardsP1 += c.totalJustGuardsP1;
    totalJustGuardsP2 += c.totalJustGuardsP2;
    totalBudgetExceedsP1 += c.totalBudgetExceedsP1;
    totalBudgetExceedsP2 += c.totalBudgetExceedsP2;
    p1Hits += c.p1Hits;
    p1HitsTaken += c.p1HitsTaken;
    p1BlocksTaken += c.p1BlocksTaken;
    p2BlocksTaken += c.p2BlocksTaken;
    p1ThrowsLanded += c.p1ThrowsLanded;
    p1ThrowsTaken += c.p1ThrowsTaken;
    p1ThrowTechs += c.p1ThrowTechs;
    p1GuardBreaksTaken += c.p1GuardBreaksTaken;
    p1Bursts += c.p1Bursts;
    p1SuperFlashes += c.p1SuperFlashes;
    totalFramesSimulated += c.totalFramesSimulated;
  }
  const n = Math.max(1, matches);
  return {
    matches,
    p1Wins,
    p2Wins,
    draws,
    p1WinRate: p1Wins / n,
    avgP1HpPct: wP1Hp / n,
    avgP2HpPct: wP2Hp / n,
    avgMaxComboP1: wCombo1 / n,
    avgMaxComboP2: wCombo2 / n,
    totalJustGuardsP1,
    totalJustGuardsP2,
    totalBudgetExceedsP1,
    totalBudgetExceedsP2,
    p1Hits,
    p1HitsTaken,
    p1BlocksTaken,
    p2BlocksTaken,
    p1ThrowsLanded,
    p1ThrowsTaken,
    p1ThrowTechs,
    p1GuardBreaksTaken,
    p1Bursts,
    p1SuperFlashes,
    avgP1DamageDealt: wDmgDealt / n,
    avgP1DamageTaken: wDmgTaken / n,
    avgMatchFrames: totalFramesSimulated / n,
    totalFramesSimulated,
    elapsedMs: wallElapsedMs
  };
}
const PRESET_SCRIPTS = [
  {
    id: "rushdown-bot",
    name: "激进压制连段（Rushdown）",
    description: "主动前压，轻→重→必杀取消，满气爆气接超杀",
    source: `function decide(obs, mem) {
  const dist = obs.distance;
  const self = obs.self;
  const opp = obs.opponent;

  // Dodge incoming projectiles
  for (let i = 0; i < obs.projectiles.length; i++) {
    const p = obs.projectiles[i];
    if (p.owner !== self.side && Math.abs(p.x - self.x) < 130) {
      return { forward: true, dodge: true };
    }
  }

  // Cancel combos smoothly
  if (self.canCancel) {
    if (self.moveId === 'standLight') return { heavy: true };
    if (self.moveId === 'standHeavy') return { sp1: true };
    if (self.moveId === 'sp1' && self.maxModeFrames > 0 && self.meter >= 100) {
      return { maxSuper: true };
    }
    if (self.moveId === 'sp1') return { sp1: true };
  }

  // Activate MAX Burst in close range when meter >= 200
  if (self.meter >= 200 && self.maxModeFrames === 0 && dist < 170) {
    return { burst: true };
  }

  // Anti-air if opponent jumps in close
  if (!opp.grounded && dist < 130) {
    return { sp2: true };
  }

  // Close-range pressure & throw mixup
  if (dist < 85) {
    if (opp.state === 'block' && obs.frame % 16 === 0) {
      return { light: true, heavy: true };
    }
    return { light: obs.frame % 5 === 0 };
  }

  if (dist < 160) {
    return { forward: true, heavy: obs.frame % 12 === 0 };
  }

  return { forward: true };
}`
  },
  {
    id: "counter-bot",
    name: "稳健防反（Counter）",
    description: "中距离稳健防御并抓收招反击，有气果断超杀确反",
    source: `function decide(obs, mem) {
  const dist = obs.distance;
  const self = obs.self;
  const opp = obs.opponent;

  // Block incoming attacks
  if (opp.state === 'attack' && dist < 190) {
    return { back: true, down: opp.crouching };
  }

  // Defend against projectiles
  for (let i = 0; i < obs.projectiles.length; i++) {
    const p = obs.projectiles[i];
    if (p.owner !== self.side && Math.abs(p.x - self.x) < 160) {
      return { back: true };
    }
  }

  // Punish with Super or Heavy when opponent is close and recovering
  if (dist < 130) {
    if (self.canCancel && self.moveId === 'standHeavy' && self.meter >= 100) {
      return { super: true };
    }
    if (self.canCancel && self.moveId === 'standLight') {
      return { heavy: true };
    }
    return { light: obs.frame % 8 === 0 };
  }

  if (dist > 260) {
    return { forward: true };
  }
  return obs.frame % 24 === 0 ? { down: true, sp1: true } : {};
}`
  },
  {
    id: "zoner-bot",
    name: "距离拉扯波升流（Zoner）",
    description: "拉开身位放地波牵制，近身升龙或指令投反制",
    source: `function decide(obs, mem) {
  const dist = obs.distance;
  const self = obs.self;
  const opp = obs.opponent;

  if (!opp.grounded && dist < 150) {
    return { sp2: true };
  }

  if (dist < 90) {
    if (self.characterId === 'titan') return { sp1: true };
    return { sp2: obs.frame % 10 === 0, back: true };
  }

  if (dist < 220) {
    if (opp.state === 'attack') return { back: true };
    return { back: true, heavy: obs.frame % 20 === 0 };
  }

  // Long range fireball pressure
  if (obs.frame % 28 === 0) {
    return { down: true, sp1: true };
  }
  return dist > 420 ? { forward: true } : {};
}`
  }
];
const DIFFICULTY_LIST = [
  { id: "T0", band: "dummy", name: "T0 · 训练木桩", reactionDelayFrames: 0, description: "可配置站/蹲/跳/全防/受击反击" },
  { id: "L1", band: "weak", name: "L1 [弱] 新手陪练", reactionDelayFrames: 24, description: "慢反应 24f，低防不连招，供入门与基础脚本练手" },
  { id: "L2", band: "medium", name: "L2 [中] 街头好手", reactionDelayFrames: 13, description: "13f 反应，具备基础立回、防空与 3 Hit 连招" },
  { id: "L3", band: "medium", name: "L3 [中+] 街机老手", reactionDelayFrames: 8, description: "8f 反应，会确认连段、翻滚躲波、防反与残血爆气" },
  { id: "L4", band: "strong", name: "L4 [强] 格斗大师", reactionDelayFrames: 4, description: "4f 反应，抓挥空确反、高低投择、高伤取消与资源管理" },
  { id: "L5", band: "strong", name: "L5 [极强] 霓虹修罗", reactionDelayFrames: 2, description: "2 帧反应，择时格挡、挥空反击、压起身与命中确认超杀" }
];

export {
  DIFFICULTY_LIST,
  MatchSimulation,
  ObservationPipeline,
  buildObservation,
  createPrng,
  PRESET_SCRIPTS,
  compileBotScript,
  listCharacters,
  mergeBenchmarkReports,
  createBenchmarkScriptAgent,
  runHeadlessBenchmark
};
