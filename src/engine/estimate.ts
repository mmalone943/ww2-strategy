import { resolveBattle, type BattleSetup } from './combat';
import { createRng, type Rng } from './rng';
import { UNITS, type UnitType } from './units';

export interface BattleEstimate {
  /** Probability the attacker clears the territory/zone. */
  attackerWin: number;
  /** Probability a land attack ends with the territory captured. */
  capture: number;
  defenderWin: number;
  draw: number;
  /** Expected production-cost losses. */
  attackerLoss: number;
  defenderLoss: number;
  /** Expected number of each unit type surviving, per side. */
  attackerSurvivors: Partial<Record<UnitType, number>>;
  defenderSurvivors: Partial<Record<UnitType, number>>;
  /** Attacker value gained: defenderLoss - attackerLoss (territory value not included). */
  netSwing: number;
  runs: number;
}

/**
 * Monte Carlo battle estimate. The AI calls this many times per turn, so it is
 * kept allocation-light; 300 runs of a mid-size battle takes about a millisecond.
 */
export function estimateBattle(setup: BattleSetup, runs = 300, rng: Rng = createRng(12345)): BattleEstimate {
  let aw = 0;
  let dw = 0;
  let dr = 0;
  let cap = 0;
  let al = 0;
  let dl = 0;
  const as: Partial<Record<UnitType, number>> = {};
  const ds: Partial<Record<UnitType, number>> = {};
  for (let i = 0; i < runs; i++) {
    const r = resolveBattle(setup, rng);
    if (r.winner === 'attacker') aw++;
    else if (r.winner === 'defender') dw++;
    else dr++;
    if (r.captured) cap++;
    al += r.attackerLoss;
    dl += r.defenderLoss;
    for (const u of r.attackers) as[u.t] = (as[u.t] ?? 0) + 1;
    for (const u of r.defenders) ds[u.t] = (ds[u.t] ?? 0) + 1;
  }
  for (const k of Object.keys(as) as UnitType[]) as[k]! /= runs;
  for (const k of Object.keys(ds) as UnitType[]) ds[k]! /= runs;
  return {
    attackerWin: aw / runs,
    capture: cap / runs,
    defenderWin: dw / runs,
    draw: dr / runs,
    attackerLoss: al / runs,
    defenderLoss: dl / runs,
    attackerSurvivors: as,
    defenderSurvivors: ds,
    netSwing: (dl - al) / runs,
    runs,
  };
}

/** Total production value of a force, a quick strength proxy. */
export const forceValue = (list: { t: UnitType }[]) => list.reduce((s, u) => s + UNITS[u.t].cost, 0);
