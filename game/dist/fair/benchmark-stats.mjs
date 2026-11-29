export function mergeBenchmarkReports(chunks, wallElapsedMs) {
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
  let executedMatches = 0;
  let executedFrames = 0;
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
    executedMatches += c.executedMatches ?? c.matches;
    executedFrames += c.executedFrames ?? c.totalFramesSimulated;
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
    executedMatches,
    executedFrames,
    elapsedMs: wallElapsedMs
  };
}
