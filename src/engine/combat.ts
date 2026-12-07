import { AA_MAX_TARGETS, UNITS, type UnitType } from './units';
import type { Rng } from './rng';

export interface BattleUnit {
  t: UnitType;
  /** Remaining hit points (2 for undamaged battleships and carriers). */
  hp: number;
  /** Game unit id, carried through so results can be applied to the board. */
  id?: number;
}

/** Technology effects relevant in battle. */
export interface TechMods {
  /** Fighters defend at 5. */
  jetFighters?: boolean;
  /** Submarines attack at 3. */
  superSubs?: boolean;
  /** Bombers roll two dice when attacking. */
  heavyBombers?: boolean;
  /** AA guns hit on 1-2. */
  radar?: boolean;
}

export interface RoundLog {
  round: number;
  attackerHits: number;
  defenderHits: number;
  attackerLost: UnitType[];
  defenderLost: UnitType[];
}

export type BattleKind = 'land' | 'sea';
export type Side = 'attacker' | 'defender';

export interface BattleSetup {
  kind: BattleKind;
  attackers: BattleUnit[];
  defenders: BattleUnit[];
  /** Ships bombarding in the first round of an amphibious assault. */
  bombard?: UnitType[];
  lowLuck?: boolean;
  /** Attacker tries to keep at least one land unit alive so it can capture. */
  keepLandUnit?: boolean;
  /** Called after each round; return true for the attacker to retreat. */
  shouldRetreat?: (s: RoundState) => boolean;
  /** Override casualty order (first = taken first). */
  casualtyOrder?: (side: Side, units: BattleUnit[]) => BattleUnit[];
  maxRounds?: number;
  attackerTech?: TechMods;
  defenderTech?: TechMods;
  /** Keep a round-by-round log (for the battle screen). */
  record?: boolean;
}

export interface RoundState {
  round: number;
  attackers: readonly BattleUnit[];
  defenders: readonly BattleUnit[];
}

export interface BattleResult {
  /** 'attacker' = defenders wiped out with attackers left; 'defender' = attackers wiped out or retreated; 'draw' = both gone or stalemate. */
  winner: Side | 'draw';
  retreated: boolean;
  attackers: BattleUnit[];
  defenders: BattleUnit[];
  rounds: number;
  /** Lost value, in production cost, including damage-free 2-hp units counting nothing. */
  attackerLoss: number;
  defenderLoss: number;
  /** True if a land battle ended with an attacking land unit in the territory. */
  captured: boolean;
  /** Round 0 holds anti-aircraft fire. Only filled when `record` is set. */
  log: RoundLog[];
}

export const unit = (t: UnitType): BattleUnit => ({ t, hp: UNITS[t].hp });

export function units(spec: Partial<Record<UnitType, number>>): BattleUnit[] {
  const out: BattleUnit[] = [];
  for (const [t, n] of Object.entries(spec) as [UnitType, number][]) {
    for (let i = 0; i < n; i++) out.push(unit(t));
  }
  return out;
}

const isAir = (t: UnitType) => UNITS[t].domain === 'air';
const isLand = (t: UnitType) => UNITS[t].domain === 'land';
const combatant = (u: BattleUnit) => !UNITS[u.t].noncombatant;

export const lossValue = (lost: BattleUnit[]) => lost.reduce((s, u) => s + UNITS[u.t].cost, 0);

/** Default casualty preference: soak hits on 2-hp units, then lose cheapest units first. */
export function defaultCasualtyOrder(side: Side, list: BattleUnit[], keepLand: boolean): BattleUnit[] {
  const sorted = [...list].sort((a, b) => {
    const soakA = a.hp > 1 ? 0 : 1;
    const soakB = b.hp > 1 ? 0 : 1;
    if (soakA !== soakB) return soakA - soakB;
    const sa = UNITS[a.t];
    const sb = UNITS[b.t];
    if (sa.cost !== sb.cost) return sa.cost - sb.cost;
    // Same cost: lose the unit that matters less on this side.
    const va = side === 'attacker' ? sa.attack : sa.defense;
    const vb = side === 'attacker' ? sb.attack : sb.defense;
    return va - vb;
  });
  if (keepLand && side === 'attacker') {
    // Move the most valuable land unit to the end so it is the last to go.
    let idx = -1;
    for (let i = sorted.length - 1; i >= 0; i--) {
      if (isLand(sorted[i].t)) {
        idx = i;
        break;
      }
    }
    if (idx >= 0) sorted.push(sorted.splice(idx, 1)[0]);
  }
  return sorted;
}

interface HitPools {
  /** Hits that can't target aircraft (submarines). */
  noAir: number;
  /** Hits that can't target submarines (aircraft without a friendly destroyer). */
  noSub: number;
  any: number;
}

function rollPool(strengths: number[], rng: Rng, lowLuck: boolean): number {
  if (strengths.length === 0) return 0;
  if (lowLuck) {
    const total = strengths.reduce((a, b) => a + b, 0);
    const rem = total % 6;
    return Math.floor(total / 6) + (rem > 0 && rng.d6() <= rem ? 1 : 0);
  }
  let hits = 0;
  for (const s of strengths) if (s > 0 && rng.d6() <= s) hits++;
  return hits;
}

/** Strength of each firing unit, grouped by targeting restriction. */
function firePower(side: Side, firing: BattleUnit[], enemy: BattleUnit[], subsOnly: boolean | null, tech: TechMods = {}) {
  const hasDestroyer = firing.some((u) => u.t === 'destroyer');
  const enemyHasSub = enemy.some((u) => u.t === 'submarine');
  const noAir: number[] = [];
  const noSub: number[] = [];
  const any: number[] = [];
  let artillery = side === 'attacker' ? firing.filter((u) => u.t === 'artillery').length : 0;
  for (const u of firing) {
    if (!combatant(u)) continue;
    const isSub = u.t === 'submarine';
    if (subsOnly === true && !isSub) continue;
    if (subsOnly === false && isSub) continue;
    let v = side === 'attacker' ? UNITS[u.t].attack : UNITS[u.t].defense;
    if (u.t === 'infantry' && artillery > 0) {
      v += 1;
      artillery--;
    }
    if (side === 'defender' && u.t === 'fighter' && tech.jetFighters) v = 5;
    if (side === 'attacker' && isSub && tech.superSubs) v = 3;
    const dice = side === 'attacker' && u.t === 'bomber' && tech.heavyBombers ? 2 : 1;
    for (let d = 0; d < dice; d++) {
      if (isSub) noAir.push(v);
      else if (isAir(u.t) && enemyHasSub && !hasDestroyer) noSub.push(v);
      else any.push(v);
    }
  }
  return { noAir, noSub, any };
}

function canTarget(u: BattleUnit, pool: keyof HitPools): boolean {
  if (pool === 'noAir') return !isAir(u.t);
  if (pool === 'noSub') return u.t !== 'submarine';
  return true;
}

/**
 * Apply hits to a side. Returns the destroyed units.
 * Noncombatants (transports, AA) only take hits once no eligible armed unit is left.
 */
function applyHits(
  side: Side,
  list: BattleUnit[],
  hits: HitPools,
  order: (side: Side, l: BattleUnit[]) => BattleUnit[],
): BattleUnit[] {
  const dead: BattleUnit[] = [];
  for (const pool of ['noAir', 'noSub', 'any'] as const) {
    for (let h = 0; h < hits[pool]; h++) {
      const alive = list.filter((u) => u.hp > 0);
      const ordered = order(side, alive);
      const target =
        ordered.find((u) => combatant(u) && canTarget(u, pool)) ??
        ordered.find((u) => !combatant(u) && canTarget(u, pool));
      if (!target) break;
      target.hp--;
      if (target.hp === 0) dead.push(target);
    }
  }
  return dead;
}

function anyHitsPossible(firing: BattleUnit[], enemy: BattleUnit[]): boolean {
  const hasDestroyer = firing.some((u) => u.t === 'destroyer');
  for (const f of firing) {
    if (!combatant(f)) continue;
    for (const e of enemy) {
      if (f.t === 'submarine' && isAir(e.t)) continue;
      if (isAir(f.t) && e.t === 'submarine' && !hasDestroyer) continue;
      return true;
    }
  }
  return false;
}

export function resolveBattle(setup: BattleSetup, rng: Rng): BattleResult {
  const lowLuck = !!setup.lowLuck;
  const keepLand = setup.keepLandUnit ?? setup.kind === 'land';
  const order =
    setup.casualtyOrder ?? ((side: Side, l: BattleUnit[]) => defaultCasualtyOrder(side, l, keepLand));
  let att = setup.attackers.map((u) => ({ ...u }));
  let def = setup.defenders.map((u) => ({ ...u }));
  const attLost: BattleUnit[] = [];
  const defLost: BattleUnit[] = [];
  const log: RoundLog[] = [];
  const prune = () => {
    att = att.filter((u) => u.hp > 0);
    def = def.filter((u) => u.hp > 0);
  };

  // Anti-aircraft fire before the first land round.
  if (setup.kind === 'land') {
    const aaGuns = def.filter((u) => u.t === 'aa').length;
    const air = att.filter((u) => isAir(u.t));
    if (aaGuns > 0 && air.length > 0) {
      const shots = Math.min(air.length, aaGuns * AA_MAX_TARGETS);
      const hits = rollPool(new Array(shots).fill(setup.defenderTech?.radar ? 2 : 1), rng, lowLuck);
      const targets = [...air].sort((a, b) => UNITS[a.t].cost - UNITS[b.t].cost).slice(0, hits);
      for (const u of targets) {
        u.hp = 0;
        attLost.push(u);
      }
      if (setup.record) log.push({ round: 0, attackerHits: 0, defenderHits: hits, attackerLost: targets.map((u) => u.t), defenderLost: [] });
      prune();
    }
  }

  const maxRounds = setup.maxRounds ?? 100;
  let round = 0;
  let retreated = false;
  while (round < maxRounds) {
    const attArmed = att.some(combatant);
    const defArmed = def.some(combatant);
    if (att.length === 0 || def.length === 0) break;
    if (!attArmed && !defArmed) break;
    if (!anyHitsPossible(att, def) && !anyHitsPossible(def, att)) break;
    round++;
    const attLostBefore = attLost.length;
    const defLostBefore = defLost.length;

    // Submarine surprise strike: fires first unless the enemy has a destroyer.
    for (const side of ['attacker', 'defender'] as const) {
      const mine = side === 'attacker' ? att : def;
      const theirs = side === 'attacker' ? def : att;
      if (!mine.some((u) => u.t === 'submarine') || theirs.some((u) => u.t === 'destroyer')) continue;
      const fp = firePower(side, mine, theirs, true, side === 'attacker' ? setup.attackerTech : setup.defenderTech);
      const hits = { noAir: rollPool(fp.noAir, rng, lowLuck), noSub: 0, any: 0 };
      const dead = applyHits(side === 'attacker' ? 'defender' : 'attacker', theirs, hits, order);
      (side === 'attacker' ? defLost : attLost).push(...dead);
    }
    prune();

    // Main simultaneous fire. Subs that already struck do not fire again.
    const attSubsFired = att.some((u) => u.t === 'submarine') && !def.some((u) => u.t === 'destroyer');
    const defSubsFired = def.some((u) => u.t === 'submarine') && !att.some((u) => u.t === 'destroyer');
    const afp = firePower('attacker', att, def, attSubsFired ? false : null, setup.attackerTech);
    const dfp = firePower('defender', def, att, defSubsFired ? false : null, setup.defenderTech);
    if (round === 1 && setup.bombard?.length) {
      afp.any.push(...setup.bombard.map((t) => UNITS[t].attack));
    }
    const attHits = {
      noAir: rollPool(afp.noAir, rng, lowLuck),
      noSub: rollPool(afp.noSub, rng, lowLuck),
      any: rollPool(afp.any, rng, lowLuck),
    };
    const defHits = {
      noAir: rollPool(dfp.noAir, rng, lowLuck),
      noSub: rollPool(dfp.noSub, rng, lowLuck),
      any: rollPool(dfp.any, rng, lowLuck),
    };
    defLost.push(...applyHits('defender', def, attHits, order));
    attLost.push(...applyHits('attacker', att, defHits, order));
    prune();

    // A side left with only noncombatants (transports, AA) is destroyed.
    if (att.length && def.length) {
      if (!def.some(combatant) && att.some(combatant)) {
        defLost.push(...def);
        def = [];
      } else if (!att.some(combatant) && def.some(combatant)) {
        attLost.push(...att);
        att = [];
      }
    }

    if (setup.record) {
      const al = attLost.slice(attLostBefore).map((u) => u.t);
      const dl = defLost.slice(defLostBefore).map((u) => u.t);
      log.push({ round, attackerHits: dl.length, defenderHits: al.length, attackerLost: al, defenderLost: dl });
    }

    if (att.length && def.length && setup.shouldRetreat?.({ round, attackers: att, defenders: def })) {
      retreated = true;
      break;
    }
  }

  let winner: BattleResult['winner'];
  if (retreated) winner = 'defender';
  else if (att.length > 0 && def.length === 0) winner = 'attacker';
  else if (def.length > 0 && att.length === 0) winner = 'defender';
  else if (att.length === 0 && def.length === 0) winner = 'draw';
  else winner = 'draw'; // stalemate (e.g. subs vs aircraft)

  // In a land battle, AA guns are lost with the territory.
  if (setup.kind === 'land' && winner === 'attacker') {
    defLost.push(...def);
    def = [];
  }

  return {
    winner,
    retreated,
    attackers: att,
    defenders: def,
    rounds: round,
    attackerLoss: lossValue(attLost),
    defenderLoss: lossValue(defLost),
    captured: setup.kind === 'land' && winner === 'attacker' && att.some((u) => isLand(u.t)),
    log,
  };
}
