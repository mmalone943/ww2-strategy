import { defaultCasualtyOrder, type BattleUnit, type TechMods } from '../engine/combat';
import { AA_MAX_TARGETS, UNITS, type UnitType } from '../engine/units';

/**
 * Fast battle odds for the AI.
 *
 * Instead of rolling dice thousands of times, this treats a battle as a
 * Markov chain over "how many units each side has lost so far". Both sides
 * lose units in a fixed casualty order (the engine's default order), so the
 * state is just a pair (attackersLost, defendersLost). Hit distributions for
 * every state are precomputed, and probability mass flows from the start
 * state to the end states in a single pass. A typical battle takes a few
 * microseconds; a 40-unit-a-side battle takes about a millisecond.
 *
 * Approximations (small effects, ignored for speed): submarine surprise
 * strikes, and the rules that stop submarines hitting aircraft and aircraft
 * hitting submarines. Anti-aircraft fire, shore bombardment, two-hit ships,
 * artillery support, low luck and combat technologies are modelled.
 */

export interface OddsInput {
  kind: 'land' | 'sea';
  attackers: readonly (UnitType | BattleUnit)[];
  defenders: readonly (UnitType | BattleUnit)[];
  bombard?: readonly UnitType[];
  lowLuck?: boolean;
  attackerTech?: TechMods;
  defenderTech?: TechMods;
}

export interface Odds {
  /** Attacker destroys every defender (and, on land, keeps a land unit: see capture). */
  win: number;
  /** Land battle won with a land unit left to take the territory. */
  capture: number;
  /** Defender survives (attacker wiped out, or stalemate). */
  lose: number;
  /** Both sides destroyed at once. */
  draw: number;
  /** Expected production cost lost by each side. */
  attackerLoss: number;
  defenderLoss: number;
  /** Probability each attacker survives, in casualty order (last = most protected). */
  attackerOrder: UnitType[];
  attackerSurvival: number[];
  /** False for the "free" first hit on a two-hit ship. */
  attackerRemoves: boolean[];
  defenderOrder: UnitType[];
  defenderSurvival: number[];
  defenderRemoves: boolean[];
}

interface Slot {
  t: UnitType;
  /** Cost lost when this slot is hit (0 for the first hit on a two-hit ship). */
  cost: number;
  /** Removing this slot removes a firing unit. */
  removesUnit: boolean;
}

const asUnit = (u: UnitType | BattleUnit): BattleUnit => (typeof u === 'string' ? { t: u, hp: UNITS[u].hp } : u);
const isAir = (t: UnitType) => UNITS[t].domain === 'air';
const armed = (t: UnitType) => !UNITS[t].noncombatant;

/** Casualty order expanded into hit slots: soak hits on two-hit ships come first. */
function slots(side: 'attacker' | 'defender', list: BattleUnit[], keepLand: boolean): Slot[] {
  const order = defaultCasualtyOrder(side, list, keepLand);
  // The engine always takes armed units before noncombatants.
  const armedFirst = [...order.filter((u) => armed(u.t)), ...order.filter((u) => !armed(u.t))];
  const out: Slot[] = [];
  const soak: Slot[] = [];
  for (const u of armedFirst) {
    if (u.hp > 1) soak.push({ t: u.t, cost: 0, removesUnit: false });
    out.push({ t: u.t, cost: UNITS[u.t].cost, removesUnit: true });
  }
  return [...soak, ...out];
}

/** Strength of each die rolled by the units still alive after `lost` slots are gone. */
function strengths(side: 'attacker' | 'defender', s: Slot[], lost: number, tech: TechMods): number[] {
  const alive = s.slice(lost).filter((x) => x.removesUnit);
  let artillery = side === 'attacker' ? alive.filter((x) => x.t === 'artillery').length : 0;
  const out: number[] = [];
  for (const u of alive) {
    if (!armed(u.t)) continue;
    let v = side === 'attacker' ? UNITS[u.t].attack : UNITS[u.t].defense;
    if (u.t === 'infantry' && artillery > 0) {
      v += 1;
      artillery--;
    }
    if (side === 'defender' && u.t === 'fighter' && tech.jetFighters) v = 5;
    if (side === 'attacker' && u.t === 'submarine' && tech.superSubs) v = 3;
    const dice = side === 'attacker' && u.t === 'bomber' && tech.heavyBombers ? 2 : 1;
    for (let d = 0; d < dice; d++) if (v > 0) out.push(Math.min(v, 6));
  }
  return out;
}

interface Dist {
  lo: number;
  p: Float64Array;
}

/** Drop negligible tails so big battles stay fast. */
function trim(d: Float64Array): Dist {
  let lo = 0;
  let hi = d.length - 1;
  while (lo < hi && d[lo] < 1e-7) lo++;
  while (hi > lo && d[hi] < 1e-7) hi--;
  return { lo, p: d.slice(lo, hi + 1) };
}

/** Probability distribution of the number of hits. */
function hitDist(str: number[], lowLuck: boolean): Float64Array {
  if (lowLuck) {
    const total = str.reduce((a, b) => a + b, 0);
    const base = Math.floor(total / 6);
    const rem = total % 6;
    const d = new Float64Array(base + 2);
    d[base] = 1 - rem / 6;
    d[base + 1] = rem / 6;
    return d;
  }
  let d = new Float64Array([1]);
  for (const v of str) {
    const p = v / 6;
    const n = new Float64Array(d.length + 1);
    for (let k = 0; k < d.length; k++) {
      n[k] += d[k] * (1 - p);
      n[k + 1] += d[k] * p;
    }
    d = n;
  }
  return d;
}

function binomial(n: number, p: number): number[] {
  const out: number[] = [];
  for (let k = 0; k <= n; k++) {
    let c = 1;
    for (let i = 0; i < k; i++) c = (c * (n - i)) / (i + 1);
    out.push(c * p ** k * (1 - p) ** (n - k));
  }
  return out;
}

interface ChainResult {
  win: number;
  capture: number;
  lose: number;
  draw: number;
  attackerLoss: number;
  defenderLoss: number;
  aSurv: number[];
  dSurv: number[];
}

/**
 * Large battles: sample whole rounds, drawing each side's hits from a normal
 * approximation of its dice (exact for low luck). Cost does not grow with the
 * number of units, and with hundreds of dice the approximation is very close.
 */
function chainSampled(
  kind: 'land' | 'sea',
  A: Slot[],
  D: Slot[],
  bombard: number[],
  lowLuck: boolean,
  aTech: TechMods,
  dTech: TechMods,
  runs = 1500,
): ChainResult {
  const na = A.length;
  const nd = D.length;
  const moments = (side: 'attacker' | 'defender', S: Slot[], n: number) => {
    const mean = new Float64Array(n + 1);
    const vari = new Float64Array(n + 1);
    const total = new Float64Array(n + 1);
    for (let i = 0; i <= n; i++) {
      for (const v of strengths(side, S, i, side === 'attacker' ? aTech : dTech)) {
        const p = v / 6;
        mean[i] += p;
        vari[i] += p * (1 - p);
        total[i] += v;
      }
    }
    return { mean, vari, total };
  };
  const am = moments('attacker', A, na);
  const dm = moments('defender', D, nd);
  const aArmed: boolean[] = [];
  const dArmed: boolean[] = [];
  const aLand: boolean[] = [];
  for (let i = 0; i <= na; i++) {
    aArmed.push(A.slice(i).some((x) => x.removesUnit && armed(x.t)));
    aLand.push(A.slice(i).some((x) => x.removesUnit && UNITS[x.t].domain === 'land'));
  }
  for (let j = 0; j <= nd; j++) dArmed.push(D.slice(j).some((x) => x.removesUnit && armed(x.t)));
  const aCost = [0];
  for (const x of A) aCost.push(aCost[aCost.length - 1] + x.cost);
  const dCost = [0];
  for (const x of D) dCost.push(dCost[dCost.length - 1] + x.cost);
  const bMean = bombard.reduce((n, v) => n + v / 6, 0);
  const bVar = bombard.reduce((n, v) => n + (v / 6) * (1 - v / 6), 0);
  const bTotal = bombard.reduce((n, v) => n + v, 0);

  // Deterministic generator so the AI's choices are reproducible.
  let seed = 0x9e3779b9 ^ (na * 7919 + nd * 104729);
  const rnd = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let spare: number | null = null;
  const gauss = () => {
    if (spare !== null) {
      const g = spare;
      spare = null;
      return g;
    }
    const u = Math.max(rnd(), 1e-12);
    const v = rnd();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };
  const hits = (mean: number, vari: number, total: number) => {
    if (lowLuck) {
      const base = Math.floor(total / 6);
      return base + (rnd() < (total % 6) / 6 ? 1 : 0);
    }
    if (mean <= 0) return 0;
    return Math.max(0, Math.round(mean + Math.sqrt(vari) * gauss()));
  };
  const endA = new Float64Array(na + 1);
  const endD = new Float64Array(nd + 1);
  const res: ChainResult = { win: 0, capture: 0, lose: 0, draw: 0, attackerLoss: 0, defenderLoss: 0, aSurv: [], dSurv: [] };
  const w = 1 / runs;
  for (let r = 0; r < runs; r++) {
    let i = 0;
    let j = 0;
    for (let round = 0; round < 100; round++) {
      if (i >= na || j >= nd || (!aArmed[i] && !dArmed[j])) break;
      let ah = hits(am.mean[i], am.vari[i], am.total[i]);
      if (round === 0 && bombard.length) ah += hits(bMean, bVar, bTotal);
      const dh = hits(dm.mean[j], dm.vari[j], dm.total[j]);
      if (ah === 0 && dh === 0 && am.mean[i] === 0 && dm.mean[j] === 0) break;
      i = Math.min(na, i + dh);
      j = Math.min(nd, j + ah);
      if (i < na && j < nd) {
        if (!dArmed[j] && aArmed[i]) j = nd;
        else if (!aArmed[i] && dArmed[j]) i = na;
      }
    }
    endA[i] += w;
    endD[j] += w;
    if (i >= na && j >= nd) res.draw += w;
    else if (j >= nd) {
      res.win += w;
      if (kind === 'land' && aLand[i]) res.capture += w;
    } else res.lose += w;
  }
  for (let i = 0; i <= na; i++) res.attackerLoss += endA[i] * aCost[i];
  for (let j = 0; j <= nd; j++) res.defenderLoss += endD[j] * dCost[j];
  let acc = 0;
  for (let k = 0; k < na; k++) {
    acc += endA[k];
    res.aSurv.push(acc);
  }
  acc = 0;
  for (let k = 0; k < nd; k++) {
    acc += endD[k];
    res.dSurv.push(acc);
  }
  return res;
}

function chain(
  kind: 'land' | 'sea',
  A: Slot[],
  D: Slot[],
  bombard: number[],
  lowLuck: boolean,
  aTech: TechMods,
  dTech: TechMods,
): ChainResult {
  const na = A.length;
  const nd = D.length;
  const aDist: Dist[] = [];
  const dDist: Dist[] = [];
  const aArmed: boolean[] = [];
  const dArmed: boolean[] = [];
  const aLand: boolean[] = [];
  for (let i = 0; i <= na; i++) {
    const st = strengths('attacker', A, i, aTech);
    aDist.push(trim(hitDist(st, lowLuck)));
    aArmed.push(A.slice(i).some((x) => x.removesUnit && armed(x.t)));
    aLand.push(A.slice(i).some((x) => x.removesUnit && UNITS[x.t].domain === 'land'));
  }
  for (let j = 0; j <= nd; j++) {
    dDist.push(trim(hitDist(strengths('defender', D, j, dTech), lowLuck)));
    dArmed.push(D.slice(j).some((x) => x.removesUnit && armed(x.t)));
  }
  // Cumulative cost lost after k slots.
  const aCost = [0];
  for (const s of A) aCost.push(aCost[aCost.length - 1] + s.cost);
  const dCost = [0];
  for (const s of D) dCost.push(dCost[dCost.length - 1] + s.cost);

  const W = nd + 1;
  const P = new Float64Array((na + 1) * W);
  const res: ChainResult = { win: 0, capture: 0, lose: 0, draw: 0, attackerLoss: 0, defenderLoss: 0, aSurv: [], dSurv: [] };
  const endA = new Float64Array(na + 1); // mass ending with i attacker slots lost
  const endD = new Float64Array(nd + 1);

  const settle = (i: number, j: number, m: number) => {
    // A side left with only noncombatants is destroyed if the other side is armed.
    if (i < na && j < nd) {
      if (!dArmed[j] && aArmed[i]) j = nd;
      else if (!aArmed[i] && dArmed[j]) i = na;
    }
    P[i * W + j] += m;
  };

  // Round 1 is special: bombardment dice join the attacker's first volley.
  const first = (i0: number, j0: number, m: number) => {
    let ah = aDist[i0];
    if (bombard.length) {
      const b = hitDist(bombard, lowLuck);
      const c = new Float64Array(ah.p.length + b.length - 1);
      for (let x = 0; x < ah.p.length; x++) for (let y = 0; y < b.length; y++) c[x + y] += ah.p[x] * b[y];
      ah = { lo: ah.lo, p: c };
    }
    const dh = dDist[j0];
    for (let x = 0; x < ah.p.length; x++) {
      if (!ah.p[x]) continue;
      for (let y = 0; y < dh.p.length; y++) {
        if (!dh.p[y]) continue;
        settle(Math.min(i0 + y + dh.lo, na), Math.min(j0 + x + ah.lo, nd), m * ah.p[x] * dh.p[y]);
      }
    }
  };

  first(0, 0, 1);
  for (let i = 0; i <= na; i++) {
    for (let j = 0; j <= nd; j++) {
      const m = P[i * W + j];
      if (m < 1e-9) continue;
      const done = i === na || j === nd || (!aArmed[i] && !dArmed[j]);
      if (done) {
        endA[i] += m;
        endD[j] += m;
        if (i === na && j === nd) res.draw += m;
        else if (j === nd) {
          res.win += m;
          if (kind === 'land' && aLand[i]) res.capture += m;
        } else res.lose += m;
        continue;
      }
      const ah = aDist[i];
      const dh = dDist[j];
      const stay = ah.lo === 0 && dh.lo === 0 ? ah.p[0] * dh.p[0] : 0;
      if (stay >= 1 - 1e-12) {
        // Neither side can score: stalemate, defender holds.
        endA[i] += m;
        endD[j] += m;
        res.lose += m;
        continue;
      }
      const scale = m / (1 - stay);
      const ap = ah.p;
      const dp = dh.p;
      for (let x = 0; x < ap.length; x++) {
        const px = ap[x];
        if (px < 1e-12) continue;
        const jj = Math.min(j + x + ah.lo, nd);
        for (let y = 0; y < dp.length; y++) {
          const py = dp[y];
          if (py < 1e-12 || (x + ah.lo === 0 && y + dh.lo === 0)) continue;
          settle(Math.min(i + y + dh.lo, na), jj, scale * px * py);
        }
      }
    }
  }
  // Land: AA guns and other leftovers are lost with the territory (already counted: j === nd).
  for (let i = 0; i <= na; i++) res.attackerLoss += endA[i] * aCost[i];
  for (let j = 0; j <= nd; j++) res.defenderLoss += endD[j] * dCost[j];
  // Survival of each slot k = P(fewer than k+1 slots lost).
  let acc = 0;
  for (let k = 0; k < na; k++) {
    acc += endA[k];
    res.aSurv.push(acc);
  }
  acc = 0;
  for (let k = 0; k < nd; k++) {
    acc += endD[k];
    res.dSurv.push(acc);
  }
  return res;
}

const cache = new Map<string, Odds>();
const CACHE_MAX = 20000;

function key(input: OddsInput, a: BattleUnit[], d: BattleUnit[]): string {
  const f = (l: BattleUnit[]) =>
    l
      .map((u) => u.t + (u.hp > 1 ? '2' : u.hp < UNITS[u.t].hp ? '1' : ''))
      .sort()
      .join(',');
  const t = (m?: TechMods) => (m ? Object.entries(m).filter(([, v]) => v).map(([k]) => k[0]).join('') : '');
  return `${input.kind}|${f(a)}|${f(d)}|${(input.bombard ?? []).join(',')}|${input.lowLuck ? 1 : 0}|${t(input.attackerTech)}|${t(input.defenderTech)}`;
}

/** Odds of a battle, cached. */
export function battleOdds(input: OddsInput): Odds {
  const a = input.attackers.map(asUnit);
  const d = input.defenders.map(asUnit);
  const k = key(input, a, d);
  const hit = cache.get(k);
  if (hit) return hit;
  const out = compute(input, a, d);
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(k, out);
  return out;
}

function compute(input: OddsInput, a: BattleUnit[], d: BattleUnit[]): Odds {
  const kind = input.kind;
  const lowLuck = !!input.lowLuck;
  const aTech = input.attackerTech ?? {};
  const dTech = input.defenderTech ?? {};
  const bombard = (input.bombard ?? []).map((t) => UNITS[t].attack);
  const D = slots('defender', d, false);

  if (a.length === 0 || d.length === 0) {
    const win = d.length === 0 && a.length > 0 ? 1 : 0;
    const A = slots('attacker', a, kind === 'land');
    return {
      win,
      capture: win && kind === 'land' && a.some((u) => UNITS[u.t].domain === 'land') ? 1 : 0,
      lose: 1 - win,
      draw: 0,
      attackerLoss: 0,
      defenderLoss: 0,
      attackerOrder: A.map((s) => s.t),
      attackerSurvival: A.map(() => 1),
      attackerRemoves: A.map((x) => x.removesUnit),
      defenderRemoves: D.map((x) => x.removesUnit),
      defenderOrder: D.map((s) => s.t),
      defenderSurvival: D.map(() => 1),
    };
  }

  // Anti-aircraft fire: a mixture over how many aircraft are shot down first.
  const aa = kind === 'land' ? d.filter((u) => u.t === 'aa').length : 0;
  const air = a.filter((u) => isAir(u.t)).sort((x, y) => UNITS[x.t].cost - UNITS[y.t].cost);
  const shots = aa > 0 ? Math.min(air.length, aa * AA_MAX_TARGETS) : 0;
  const pHit = dTech.radar ? 2 / 6 : 1 / 6;
  const mix = shots ? (lowLuck ? lowLuckDist(shots, dTech.radar ? 2 : 1) : binomial(shots, pHit)) : [1];

  const fullA = slots('attacker', a, kind === 'land');
  const out: Odds = {
    win: 0,
    capture: 0,
    lose: 0,
    draw: 0,
    attackerLoss: 0,
    defenderLoss: 0,
    attackerOrder: fullA.map((s) => s.t),
    attackerSurvival: fullA.map(() => 0),
    attackerRemoves: fullA.map((x) => x.removesUnit),
    defenderRemoves: D.map((x) => x.removesUnit),
    defenderOrder: D.map((s) => s.t),
    defenderSurvival: D.map(() => 0),
  };
  for (let shot = 0; shot < mix.length; shot++) {
    const w = mix[shot];
    if (w < 0.005) continue;
    const downed = new Set(air.slice(0, shot));
    const rest = a.filter((u) => !downed.has(u));
    const downedCost = [...downed].reduce((s, u) => s + UNITS[u.t].cost, 0);
    if (rest.length === 0) {
      out.lose += w;
      out.attackerLoss += w * downedCost;
      continue;
    }
    const A = slots('attacker', rest, kind === 'land');
    const big = A.length * D.length > 700 || A.length + D.length > 56;
    const r = (big ? chainSampled : chain)(kind, A, D, bombard, lowLuck, aTech, dTech);
    out.win += w * r.win;
    out.capture += w * r.capture;
    out.lose += w * r.lose;
    out.draw += w * r.draw;
    out.attackerLoss += w * (r.attackerLoss + downedCost);
    out.defenderLoss += w * r.defenderLoss;
    for (let k = 0; k < D.length; k++) out.defenderSurvival[k] += w * r.dSurv[k];
    // Map survival back to the full order by unit type (close enough for planning).
    const used = new Set<number>();
    A.forEach((s, k) => {
      const idx = fullA.findIndex((f, n) => !used.has(n) && f.t === s.t && f.removesUnit === s.removesUnit);
      if (idx >= 0) {
        used.add(idx);
        out.attackerSurvival[idx] += w * r.aSurv[k];
      }
    });
  }
  // Renormalise if tiny AA branches were skipped.
  const total = out.win + out.lose + out.draw;
  if (total > 0 && Math.abs(total - 1) > 1e-9) {
    const f = 1 / total;
    out.win *= f;
    out.capture *= f;
    out.lose *= f;
    out.draw *= f;
    out.attackerLoss *= f;
    out.defenderLoss *= f;
    out.attackerSurvival = out.attackerSurvival.map((x) => x * f);
    out.defenderSurvival = out.defenderSurvival.map((x) => x * f);
  }
  return out;
}

function lowLuckDist(shots: number, strength: number): number[] {
  const total = shots * strength;
  const base = Math.floor(total / 6);
  const rem = total % 6;
  const out = new Array(base + 2).fill(0);
  out[base] = 1 - rem / 6;
  out[base + 1] = rem / 6;
  return out;
}

/** Expected number of each unit type left on a side after the battle. */
export function expectedSurvivors(order: UnitType[], survival: number[], removes: boolean[]): Partial<Record<UnitType, number>> {
  const out: Partial<Record<UnitType, number>> = {};
  order.forEach((t, k) => {
    if (removes[k]) out[t] = (out[t] ?? 0) + survival[k];
  });
  return out;
}
