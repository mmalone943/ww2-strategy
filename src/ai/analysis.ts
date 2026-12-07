import type { BattleUnit } from '../engine/combat';
import { getMap, isSea, type Territory } from '../engine/map/graph';
import { allied, hostile, TEAM, TURN_ORDER, type Power } from '../engine/powers';
import type { Rng } from '../engine/rng';
import { capitalOf, income, type GameState, type Unit } from '../engine/state';
import { combatMods } from '../engine/tech';
import { UNITS, type UnitType } from '../engine/units';
import { doctrineFor, SKILL, type AiConfig, type Doctrine, type Skill } from './config';
import { battleOdds, type Odds } from './odds';

// ---------------------------------------------------------------------------
// Static distances (computed once)
// ---------------------------------------------------------------------------

type DistTable = Record<string, Record<string, number>>;
let landDistNoNeutral: DistTable | undefined;
let landDistAll: DistTable | undefined;
let airDistTable: DistTable | undefined;
let seaDistTable: DistTable | undefined;

function bfsAll(nodes: string[], next: (n: string) => string[]): DistTable {
  const out: DistTable = {};
  for (const s of nodes) {
    const d: Record<string, number> = { [s]: 0 };
    let frontier = [s];
    for (let k = 1; frontier.length; k++) {
      const nf: string[] = [];
      for (const c of frontier)
        for (const n of next(c)) {
          if (d[n] !== undefined) continue;
          d[n] = k;
          nf.push(n);
        }
      frontier = nf;
    }
    out[s] = d;
  }
  return out;
}

/** Land distance ignoring who owns what; neutrals blocked unless they may be attacked. */
export function landDist(state: GameState, a: string, b: string): number {
  const map = getMap();
  if (state.options.neutralsAttackable) {
    landDistAll ??= bfsAll(map.territories.map((t) => t.id), (n) => (map.locations[n] as Territory).land);
    return landDistAll[a]?.[b] ?? Infinity;
  }
  landDistNoNeutral ??= bfsAll(
    map.territories.filter((t) => t.startOwner !== 'neutral').map((t) => t.id),
    (n) => (map.locations[n] as Territory).land.filter((x) => map.territories.find((t) => t.id === x)!.startOwner !== 'neutral'),
  );
  return landDistNoNeutral[a]?.[b] ?? Infinity;
}

/** Flying distance (aircraft may not cross neutral land). */
export function airDist(a: string, b: string): number {
  const map = getMap();
  airDistTable ??= bfsAll(Object.keys(map.locations), (n) =>
    map.neighbors[n].filter((x) => isSea(map, x) || (map.locations[x] as Territory).startOwner !== 'neutral'),
  );
  return airDistTable[a]?.[b] ?? Infinity;
}

/** Sailing distance, canals assumed open. */
export function seaDist(a: string, b: string): number {
  const map = getMap();
  seaDistTable ??= bfsAll(
    map.seas.map((s) => s.id),
    (n) => (map.locations[n] as { seas: string[] }).seas,
  );
  return seaDistTable[a]?.[b] ?? Infinity;
}

/** Sea zones touching a territory. */
export const coastOf = (loc: string): string[] => {
  const l = getMap().locations[loc];
  return l.kind === 'land' ? l.seas : [];
};

// ---------------------------------------------------------------------------
// Turn context
// ---------------------------------------------------------------------------

export interface Ctx {
  state: GameState;
  me: Power;
  cfg: AiConfig;
  skill: Skill;
  doc: Doctrine;
  rng: Rng;
  enemies: Power[];
  friends: Power[];
  /** Per-turn caches. */
  threatCache: Map<string, BattleUnit[]>;
  /** Units already given a job this phase. */
  used: Set<number>;
  notes: string[];
  /** The last enemy capital still standing, once all the others have fallen (the Allies' endgame). */
  endgame?: string;
  /**
   * How much more an enemy loss is worth than one of ours (1 = even). In the endgame the
   * Allies out-produce the last Axis power and can afford to trade units for its.
   */
  attrition: number;
}

export function makeCtx(state: GameState, cfg: AiConfig, rng: Rng): Ctx {
  const me = state.current;
  let doc = doctrineFor(me, cfg.historical);
  // Endgame: the Allies need both Axis capitals. Once one has fallen, everything goes to the other.
  let endgame: string | undefined;
  const axisCaps = TURN_ORDER.filter((p) => hostile(p, me)).map((p) => capitalOf(p));
  const standing = axisCaps.filter((c) => hostile(state.owner[c], me));
  if (TEAM[me] === 'allies' && axisCaps.length > 1 && standing.length === 1 && SKILL[cfg.difficulty].navalPlanning) {
    endgame = standing[0];
    if (me === 'usa' || me === 'uk') {
      const pacificWar = endgame === capitalOf('japan');
      doc = { ...doc, europeFirst: pacificWar ? 0.1 : 0.9, navyShare: Math.max(doc.navyShare, 0.5) };
    }
  }
  let attrition = 1;
  if (endgame) {
    const ours = TURN_ORDER.filter((p) => allied(p, me)).reduce((n, p) => n + income(state, p), 0);
    const theirs = TURN_ORDER.filter((p) => hostile(p, me)).reduce((n, p) => n + income(state, p), 0);
    attrition = Math.max(1, Math.min(2.5, ours / Math.max(1, theirs) / 2));
  }
  return {
    state,
    me,
    cfg,
    skill: SKILL[cfg.difficulty],
    doc,
    endgame,
    attrition,
    rng,
    enemies: TURN_ORDER.filter((p) => hostile(p, me) && alive(state, p)),
    friends: TURN_ORDER.filter((p) => p !== me && allied(p, me)),
    threatCache: new Map(),
    used: new Set(),
    notes: [],
  };
}

const alive = (s: GameState, p: Power) => Object.values(s.owner).includes(p);

/** Forget cached threats after the board changes. */
export function invalidate(ctx: Ctx) {
  ctx.threatCache.clear();
}

export const unitsOf = (s: GameState, p: Power) => Object.values(s.units).filter((u) => u.owner === p);
export const isLandType = (t: UnitType) => UNITS[t].domain === 'land';
export const isAirType = (t: UnitType) => UNITS[t].domain === 'air';
export const isSeaType = (t: UnitType) => UNITS[t].domain === 'sea';
export const isWarship = (t: UnitType) => isSeaType(t) && t !== 'transport';
export const cost = (t: UnitType) => UNITS[t].cost;
export const listValue = (l: { t: UnitType }[]) => l.reduce((s, u) => s + UNITS[u.t].cost, 0);
const toBU = (u: Unit): BattleUnit => ({ t: u.t, hp: u.hp, id: u.id });

/** Units of our whole team at a location (they defend together). */
export function teamAt(s: GameState, loc: string, p: Power): Unit[] {
  return Object.values(s.units).filter((u) => u.loc === loc && allied(u.owner, p) && u.on === undefined && u.t !== 'factory');
}

export function enemyAt(s: GameState, loc: string, p: Power): Unit[] {
  return Object.values(s.units).filter((u) => u.loc === loc && hostile(u.owner, p) && u.on === undefined);
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** What a territory is worth to `p` (for attacking it or keeping it). */
export function territoryValue(ctx: Ctx, loc: string, forCapture = true): number {
  const s = ctx.state;
  const t = getMap().locations[loc];
  if (t.kind !== 'land') return 0;
  let v = t.income * 1.6;
  const owner = s.owner[loc];
  if (t.capital) {
    v += 20;
    if (forCapture && hostile(owner, ctx.me) && owner !== 'neutral') v += s.treasury[owner as Power] * 0.8 + 10;
  }
  if (s.factory[loc]) v += 5;
  if (t.city) v += 3;
  if (forCapture && owner !== 'neutral' && hostile(owner, ctx.me)) {
    v *= ctx.doc.targetBias[owner as Power] ?? 1;
    // Taking back a team-mate's territory restores their income.
    if (allied(t.startOwner, ctx.me)) v += t.income * 0.5;
  }
  v += ctx.doc.targetBias[loc] ?? 0;
  return v;
}

/** Key territories this power guards closely, with the hold chance it aims for. */
export function keyTerritories(ctx: Ctx, includeAllies: boolean): Map<string, number> {
  const s = ctx.state;
  const out = new Map<string, number>();
  const powers = includeAllies ? [ctx.me, ...ctx.friends] : [ctx.me];
  for (const p of powers) {
    const cap = capitalOf(p);
    if (s.owner[cap] === p) out.set(cap, ctx.skill.capitalGoal * (p === ctx.me ? 1 : 0.9));
    if (p !== ctx.me && ctx.skill.alliance !== 'full') continue;
    for (const t of getMap().territories) {
      if (s.owner[t.id] !== p || out.has(t.id)) continue;
      if (s.factory[t.id] && t.income >= 2) out.set(t.id, ctx.skill.keyGoal * (p === ctx.me ? 1 : 0.85));
    }
  }
  // Full alliance: an ally's valuable front-line coast (a fresh beachhead) is ours to hold too.
  if (includeAllies && ctx.skill.alliance === 'full') {
    for (const t of getMap().territories) {
      const o = s.owner[t.id];
      if (o === ctx.me || !ctx.friends.includes(o as Power) || out.has(t.id) || !t.seas.length) continue;
      if (!t.city && t.income < 3) continue;
      if (!t.land.some((n) => s.owner[n] !== 'neutral' && hostile(s.owner[n], ctx.me))) continue;
      out.set(t.id, ctx.skill.keyGoal * 0.7);
    }
  }
  // Victory cities decide the game: hold our own when the city count matters.
  if (s.options.victoryMode === 'cities') {
    for (const t of getMap().territories) {
      if (t.city && s.owner[t.id] === ctx.me && !out.has(t.id)) out.set(t.id, ctx.skill.keyGoal * 0.85);
    }
  }
  for (const k of ctx.doc.holdKey) if (s.owner[k] === ctx.me && !out.has(k)) out.set(k, ctx.skill.keyGoal);
  // The UK must not give up India cheaply (a common weakness of game AIs).
  if (ctx.me === 'uk' && s.owner.india === 'uk') out.set('india', Math.max(out.get('india') ?? 0, ctx.skill.keyGoal + 0.08));
  return out;
}

// ---------------------------------------------------------------------------
// Battle odds helpers
// ---------------------------------------------------------------------------

export function odds(
  ctx: Ctx,
  kind: 'land' | 'sea',
  attackers: (Unit | BattleUnit)[],
  defenders: (Unit | BattleUnit)[],
  attackerPower: Power,
  defenderPower: Power,
  bombard: UnitType[] = [],
): Odds {
  const s = ctx.state;
  return battleOdds({
    kind,
    attackers: attackers.map((u) => ({ t: u.t, hp: u.hp })),
    defenders: defenders.filter((u) => u.t !== 'factory').map((u) => ({ t: u.t, hp: u.hp })),
    bombard,
    lowLuck: s.options.lowLuck,
    attackerTech: combatMods(s.tech[attackerPower]),
    defenderTech: combatMods(s.tech[defenderPower]),
  });
}

// ---------------------------------------------------------------------------
// Threats: what an enemy power could throw at a location on its next turn
// ---------------------------------------------------------------------------

export interface ThreatOptions {
  /** Ignore these enemy units (e.g. ones we expect to destroy). */
  exclude?: Set<number>;
  /** Look two enemy turns ahead (for slow build-ups such as against India). */
  horizon?: 1 | 2;
}

/**
 * Enemy units of `enemy` that could attack `loc` on their next turn, judged
 * from the current board. Generous on purpose: it ignores the enemy's other
 * commitments.
 */
export function threatFrom(ctx: Ctx, loc: string, enemy: Power, opt: ThreatOptions = {}): BattleUnit[] {
  const hz = opt.horizon ?? 1;
  const key = `${loc}|${enemy}|${hz}`;
  if (!opt.exclude) {
    const hit = ctx.threatCache.get(key);
    if (hit) return hit;
  }
  const s = ctx.state;
  const map = getMap();
  const sea = isSea(map, loc);
  const out: BattleUnit[] = [];
  const longRange = s.tech[enemy].includes('longRangeAircraft') ? 2 : 0;
  const fighterReach = 3 + longRange + (hz - 1) * 2;
  const bomberReach = 4 + longRange + (hz - 1) * 2;
  const ex = opt.exclude;
  const units = Object.values(s.units).filter((u) => u.owner === enemy && !(ex && ex.has(u.id)));
  for (const u of units) {
    if (u.on !== undefined) continue;
    const t = u.t;
    if (isAirType(t)) {
      const d = airDist(u.loc, loc);
      if (d <= (t === 'fighter' ? fighterReach : bomberReach)) out.push(toBU(u));
      continue;
    }
    if (sea) {
      if (isSeaType(t) && t !== 'transport' && isSea(map, u.loc) && seaDist(u.loc, loc) <= UNITS[t].move * hz) out.push(toBU(u));
      continue;
    }
    if (isLandType(t) && t !== 'aa' && !isSea(map, u.loc)) {
      const d = landDist(s, u.loc, loc);
      if (d === 1) out.push(toBU(u));
      else if (d === 2 && t === 'tank' && tankPath(ctx, u.loc, loc, enemy)) out.push(toBU(u));
      else if (hz === 2 && d <= UNITS[t].move * 2) out.push(toBU(u));
    }
  }
  if (!sea) out.push(...amphibThreat(ctx, loc, enemy, units, hz));
  if (!opt.exclude) ctx.threatCache.set(key, out);
  return out;
}

function tankPath(ctx: Ctx, from: string, to: string, enemy: Power): boolean {
  const s = ctx.state;
  const a = getMap().locations[from] as Territory;
  for (const m of a.land) {
    if (!(getMap().locations[m] as Territory).land.includes(to)) continue;
    const owner = s.owner[m];
    if (owner === 'neutral') continue;
    // While we are still moving, our own uncommitted troops are not a reliable roadblock.
    const blocks = (u: Unit) =>
      u.loc === m && u.t !== 'factory' && (s.phase !== 'nonCombatMove' || u.owner !== ctx.me || ctx.used.has(u.id) || u.moveLeft <= 0);
    if (allied(owner, enemy)) {
      if (!Object.values(s.units).some((u) => blocks(u) && hostile(u.owner, enemy))) return true;
    } else if (!Object.values(s.units).some(blocks)) return true;
  }
  return false;
}

function amphibThreat(ctx: Ctx, loc: string, enemy: Power, units: Unit[], hz = 1): BattleUnit[] {
  const s = ctx.state;
  const map = getMap();
  const coast = coastOf(loc);
  if (!coast.length) return [];
  const out: BattleUnit[] = [];
  const taken = new Set<number>();
  for (const tr of units) {
    if (tr.t !== 'transport') continue;
    if (!coast.some((z) => seaDist(tr.loc, z) <= 2 * hz)) continue;
    const aboard = units.filter((u) => u.on === tr.id);
    let cargo: Unit[] = aboard;
    if (!cargo.length) {
      // Troops it could pick up on the way: on coasts of its zone or one step on.
      const zones = map.seas.filter((z) => seaDist(tr.loc, z.id) <= hz).map((z) => z.id);
      const shore = units.filter(
        (u) =>
          isLandType(u.t) &&
          u.t !== 'aa' &&
          !taken.has(u.id) &&
          !isSea(map, u.loc) &&
          u.loc !== loc &&
          zones.some((z) => (map.locations[z] as { coast: string[] }).coast.includes(u.loc)),
      );
      shore.sort((a, b) => UNITS[b.t].attack - UNITS[a.t].attack);
      const pick: Unit[] = [];
      for (const u of shore) {
        if (pick.length >= 2) break;
        if (u.t !== 'infantry' && pick.some((x) => x.t !== 'infantry')) continue;
        pick.push(u);
      }
      cargo = pick;
    }
    for (const c of cargo) {
      taken.add(c.id);
      out.push(toBU(c));
    }
  }
  // Already-adjacent land units counted in threatFrom are not double-counted here (they are on land, not shore lists of loc).
  void s;
  return out;
}

/** Strongest single enemy attack on a location, and our chance of holding against it. */
export function holdChance(
  ctx: Ctx,
  loc: string,
  defenders: (Unit | BattleUnit)[],
  opt: ThreatOptions = {},
): { hold: number; enemy?: Power; threat: BattleUnit[] } {
  const sea = isSea(getMap(), loc);
  let worst = { hold: 1, enemy: undefined as Power | undefined, threat: [] as BattleUnit[] };
  for (const e of ctx.enemies) {
    const threat = threatFrom(ctx, loc, e, opt);
    if (!threat.length) continue;
    if (!sea && !threat.some((u) => isLandType(u.t))) continue; // air alone cannot take land
    const o = odds(ctx, sea ? 'sea' : 'land', threat, defenders, e, ctx.me);
    const hold = 1 - (sea ? o.win : o.capture);
    if (hold < worst.hold) worst = { hold, enemy: e, threat };
  }
  return worst;
}

/**
 * Is it worth standing and fighting at `loc` even if it may fall? Yes when the
 * enemy's strongest attack would cost them at least `ratio` of what it costs us.
 */
export function worthStanding(ctx: Ctx, loc: string, defenders: (Unit | BattleUnit)[], ratio = 0.6): boolean {
  if (!defenders.length) return false;
  const h = holdChance(ctx, loc, defenders);
  if (!h.enemy || !h.threat.length) return true;
  const o = odds(ctx, isSea(getMap(), loc) ? 'sea' : 'land', h.threat, defenders, h.enemy, ctx.me);
  return o.attackerLoss >= ratio * o.defenderLoss;
}

/** Simple attack/defence power of a list, for quick comparisons. */
export function punch(list: { t: UnitType }[], side: 'attack' | 'defense'): number {
  return list.reduce((s, u) => s + UNITS[u.t][side], 0);
}

/** Land distance from a territory to the nearest enemy-held territory. */
export function frontDistance(ctx: Ctx, loc: string): number {
  const s = ctx.state;
  let best = Infinity;
  for (const t of getMap().territories) {
    const o = s.owner[t.id];
    if (o === 'neutral' || !hostile(o, ctx.me)) continue;
    const d = landDist(s, loc, t.id);
    if (d < best) best = d;
  }
  return best;
}

export const teamOf = (p: Power) => TEAM[p];

export function noise(ctx: Ctx): number {
  return ctx.skill.noise ? 1 + (ctx.rng.next() * 2 - 1) * ctx.skill.noise : 1;
}
