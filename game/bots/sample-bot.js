/**
 * Sample AI bot script for NEON KOF: WING Arena CLI & Script Arena.
 * Run 10,000 matches:
 *   node arena-cli.mjs --p1 bots/sample-bot.js --p2 self --matches 8 --json
 *   node arena-cli.mjs --p1 bots/sample-bot.js --p2 L5 --matches 8 --json
 */
function decide(obs, mem) {
  const self = obs.self;
  const opp = obs.opponent;
  const dist = obs.distance;

  // Dodge incoming projectiles at mid range
  for (let i = 0; i < obs.projectiles.length; i++) {
    const p = obs.projectiles[i];
    if (p.owner !== self.side && Math.abs(p.x - self.x) < 135) {
      return { forward: true, dodge: true };
    }
  }

  // Hit-confirm cancel chain
  if (self.canCancel) {
    if (self.moveId === 'standLight' || self.moveId === 'crouchLight') return { heavy: true };
    if (self.moveId === 'standHeavy') {
      if (self.meter >= 200) return { maxSuper: true };
      if (self.meter >= 100) return { super: true };
      return { sp1: true };
    }
    if (self.moveId === 'sp1' && self.maxModeFrames > 0 && self.meter >= 100) {
      return { maxSuper: true };
    }
  }

  // Block incoming close attacks
  if (opp.state === 'attack' && dist < 170) {
    return { back: true, down: opp.crouching };
  }

  // Anti-air jump-ins
  if (!opp.grounded && dist < 135) {
    return { sp2: true };
  }

  // Activate MAX burst when meter >= 200
  if (self.meter >= 200 && self.maxModeFrames === 0 && dist < 170) {
    return { burst: true };
  }

  if (dist < 88) {
    if (opp.state === 'block' && obs.frame % 12 === 0) {
      return self.characterId === 'titan' ? { sp1: true } : { light: true, heavy: true };
    }
    return obs.frame % 4 === 0 ? { light: true } : {};
  }

  if (dist < 175) {
    return obs.frame % 10 === 0 ? { heavy: true } : { forward: true };
  }

  return { forward: true };
}
