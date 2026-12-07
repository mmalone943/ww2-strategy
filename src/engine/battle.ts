import { resolveBattle, type BattleResult, type BattleSetup, type BattleUnit, type RoundState, type Side } from './combat';
import { getMap, isSea } from './map/graph';
import { cargoOf, airfield, carrierSpace } from './movement';
import { allied, hostile, isPower, type Power } from './powers';
import type { Rng } from './rng';
import { blockingShips, captureTerritory, enemiesAt, removeUnit, unitsAt, type GameState, type Unit } from './state';
import { combatMods } from './tech';
import { AA_MAX_TARGETS, BOMBARDERS, UNITS } from './units';

export interface BattleChoices {
  /** Attacker's retreat decision after each round. */
  shouldRetreat?: (s: RoundState) => boolean;
  casualtyOrder?: (side: Side, units: BattleUnit[]) => BattleUnit[];
  /** Keep a round-by-round log for display. */
  record?: boolean;
}

export interface BattleReport {
  loc: string;
  kind: 'land' | 'sea';
  attacker: Power;
  /** Normal battle result (absent if only a bombing raid took place). */
  result?: BattleResult;
  /** Income destroyed by a strategic bombing raid. */
  bombingDamage?: number;
  bombersLost?: number;
  captured: boolean;
}

const isLandUnit = (u: Unit) => UNITS[u.t].domain === 'land';

/** Mark bombers in an enemy factory territory as flying a strategic bombing raid. */
export function setStrategicBombing(state: GameState, ids: number[]): string | null {
  if (state.phase !== 'combatMove') return 'only during combat move';
  for (const id of ids) {
    const u = state.units[id];
    if (!u || u.t !== 'bomber' || u.owner !== state.current) return 'only your bombers can bomb';
    if (!state.factory[u.loc] || !hostile(state.owner[u.loc], u.owner)) return 'target must be an enemy factory';
  }
  for (const id of ids) state.units[id].sbr = true;
  return null;
}

/** Battles still to fight this turn, naval first so amphibious landings follow their sea battle. */
export function battlesToFight(state: GameState): string[] {
  const p = state.current;
  const map = getMap();
  const locs = new Set<string>();
  for (const u of Object.values(state.units)) {
    if (u.owner !== p || state.battlesFought.includes(u.loc)) continue;
    if (u.sbr) locs.add(u.loc);
    else if (enemiesAt(state, u.loc, p).length > 0 && u.on === undefined) locs.add(u.loc);
    else if (!isSea(map, u.loc) && hostile(state.owner[u.loc], p) && isLandUnit(u)) locs.add(u.loc);
  }
  return [...locs].sort((a, b) => Number(isSea(map, b)) - Number(isSea(map, a)));
}

/** Sea zones whose battles must be fought before this land battle. */
export function battleDependencies(state: GameState, loc: string): string[] {
  const deps = new Set<string>();
  for (const u of unitsAt(state, loc)) {
    if (u.owner === state.current && u.amphibFrom && !state.battlesFought.includes(u.amphibFrom)) {
      if (enemiesAt(state, u.amphibFrom, u.owner).length > 0) deps.add(u.amphibFrom);
    }
  }
  return [...deps];
}

const toBattle = (u: Unit): BattleUnit => ({ t: u.t, hp: u.hp, id: u.id });

/** The power owning most of the given units (used for defender technology). */
function mainOwner(list: Unit[]): Power | null {
  const count = new Map<Power, number>();
  for (const u of list) count.set(u.owner, (count.get(u.owner) ?? 0) + 1);
  let best: Power | null = null;
  for (const [p, n] of count) if (!best || n > count.get(best)!) best = p;
  return best;
}

function applySurvivors(state: GameState, participants: Unit[], survivors: BattleUnit[]) {
  const alive = new Map(survivors.map((b) => [b.id!, b.hp]));
  for (const u of participants) {
    const hp = alive.get(u.id);
    if (hp === undefined) {
      for (const c of u.t === 'transport' ? cargoOf(state, u.id) : []) removeUnit(state, c.id);
      removeUnit(state, u.id);
    } else {
      u.hp = hp;
      u.fought = true;
    }
  }
}

function retreat(state: GameState, units: Unit[], loc: string) {
  const p = state.current;
  for (const u of units) {
    if (!state.units[u.id]) continue;
    const target = u.cameFrom && u.cameFrom !== loc ? u.cameFrom : undefined;
    const ok =
      target &&
      (isSea(getMap(), target) ? blockingShips(state, target, p).length === 0 : allied(state.owner[target], p));
    if (!ok) continue; // nowhere to go: unit stays (air will need to land in non-combat)
    u.loc = target!;
    if (u.t === 'transport') for (const c of cargoOf(state, u.id)) c.loc = target!;
  }
}

/** Defending fighters left without carrier space try to land nearby; otherwise they are lost. */
function rehomeFighters(state: GameState, zone: string) {
  const map = getMap();
  const byOwner = new Map<Power, Unit[]>();
  for (const u of unitsAt(state, zone)) if (u.t === 'fighter') byOwner.set(u.owner, [...(byOwner.get(u.owner) ?? []), u]);
  for (const [owner, fighters] of byOwner) {
    let excess = -carrierSpace(state, zone, owner);
    for (const f of fighters) {
      if (excess <= 0) break;
      const spot = map.neighbors[zone].find((n) => airfield(state, n, owner) || carrierSpace(state, n, owner) > 0);
      if (spot) f.loc = spot;
      else removeUnit(state, f.id);
      excess--;
    }
  }
}

function strategicBombing(state: GameState, loc: string, rng: Rng, report: BattleReport) {
  const bombers = unitsAt(state, loc).filter((u) => u.owner === state.current && u.sbr);
  if (bombers.length === 0) return;
  const defender = state.owner[loc];
  const aa = enemiesAt(state, loc, state.current).filter((u) => u.t === 'aa').length;
  const radar = isPower(defender) && state.tech[defender].includes('radar');
  let lost = 0;
  if (aa > 0) {
    const shots = Math.min(bombers.length, aa * AA_MAX_TARGETS);
    for (let i = 0; i < shots; i++) {
      if (rng.d6() <= (radar ? 2 : 1)) {
        removeUnit(state, bombers[i].id);
        lost++;
      }
    }
  }
  const heavy = state.tech[state.current].includes('heavyBombers');
  let damage = 0;
  for (const b of bombers) {
    if (!state.units[b.id]) continue;
    damage += rng.d6() + (heavy ? rng.d6() : 0);
    b.fought = true;
  }
  const cap = getMap().locations[loc].kind === 'land' ? (getMap().locations[loc] as { income: number }).income : 0;
  damage = Math.min(damage, cap);
  if (isPower(defender)) {
    damage = Math.min(damage, state.treasury[defender]);
    state.treasury[defender] -= damage;
  }
  report.bombingDamage = damage;
  report.bombersLost = lost;
  state.log.push(`${state.current} bombs ${loc}: ${damage} income destroyed, ${lost} bombers lost`);
}

export interface BattlePlan {
  kind: 'land' | 'sea';
  attackers: Unit[];
  defenders: Unit[];
  /** Ships that will bombard in the first round. */
  bombard: Unit[];
  /** Bombers flying a strategic bombing raid instead of joining the battle. */
  raiders: Unit[];
  canRetreat: boolean;
  /** Ready for resolveBattle or estimateBattle. */
  setup: BattleSetup;
}

/** Who will fight at `loc`, without rolling any dice. */
export function planBattle(state: GameState, loc: string): BattlePlan {
  const p = state.current;
  const sea = isSea(getMap(), loc);
  const here = unitsAt(state, loc);
  const attackers = here.filter((u) => u.owner === p && !u.sbr && u.on === undefined);
  const raiders = here.filter((u) => u.owner === p && u.sbr);
  const defenders = enemiesAt(state, loc, p).filter((u) => u.on === undefined);
  const defOwner = mainOwner(defenders);
  // Ships that have not fought may bombard, one per amphibious land unit.
  let bombard: Unit[] = [];
  const amphibious = attackers.filter((u) => u.amphibFrom);
  if (!sea && amphibious.length > 0 && defenders.length > 0) {
    const zones = new Set(amphibious.map((u) => u.amphibFrom!));
    bombard = Object.values(state.units)
      .filter((u) => u.owner === p && zones.has(u.loc) && BOMBARDERS.has(u.t) && !u.fought)
      .slice(0, amphibious.filter(isLandUnit).length);
  }
  return {
    kind: sea ? 'sea' : 'land',
    attackers,
    defenders,
    bombard,
    raiders,
    canRetreat: amphibious.length === 0,
    setup: {
      kind: sea ? 'sea' : 'land',
      attackers: attackers.map(toBattle),
      defenders: defenders.map(toBattle),
      bombard: bombard.map((u) => u.t),
      lowLuck: state.options.lowLuck,
      attackerTech: combatMods(state.tech[p]),
      defenderTech: defOwner ? combatMods(state.tech[defOwner]) : {},
    },
  };
}

/** Fight the battle at `loc` for the current power. Mutates state. */
export function fightBattle(state: GameState, loc: string, rng: Rng, choices: BattleChoices = {}): BattleReport {
  const p = state.current;
  if (state.phase !== 'combat') throw new Error('not the combat phase');
  if (!battlesToFight(state).includes(loc)) throw new Error(`no battle at ${loc}`);
  const deps = battleDependencies(state, loc);
  if (deps.length) throw new Error(`fight the naval battle in ${deps[0]} first`);

  const map = getMap();
  const sea = isSea(map, loc);
  const report: BattleReport = { loc, kind: sea ? 'sea' : 'land', attacker: p, captured: false };

  if (!sea) strategicBombing(state, loc, rng, report);

  const plan = planBattle(state, loc);
  const { attackers, defenders, bombard } = plan;

  if (attackers.length > 0) {
    const result = resolveBattle(
      {
        ...plan.setup,
        shouldRetreat: plan.canRetreat ? choices.shouldRetreat : undefined,
        casualtyOrder: choices.casualtyOrder,
        record: choices.record,
      },
      rng,
    );
    for (const b of bombard) b.fought = true;
    applySurvivors(state, attackers, result.attackers);
    applySurvivors(state, defenders, result.defenders);
    report.result = result;

    if (result.retreated) retreat(state, attackers, loc);
    if (!sea && result.captured) {
      captureTerritory(state, loc, p);
      report.captured = true;
    }
    if (sea) {
      rehomeFighters(state, loc);
      settleLandings(state, loc, result.winner === 'attacker');
    }
    state.log.push(
      `${p} ${sea ? 'naval' : 'land'} battle at ${map.locations[loc].name}: ${result.winner}${result.retreated ? ' (attacker retreated)' : ''}`,
    );
  }

  // Undefended enemy land with our land units in it (e.g. after a naval battle cleared the way).
  if (!sea && !report.captured && hostile(state.owner[loc], p)) {
    const ours = unitsAt(state, loc).filter((u) => u.owner === p && isLandUnit(u));
    if (ours.length && enemiesAt(state, loc, p).length === 0) {
      captureTerritory(state, loc, p);
      report.captured = true;
    }
  }
  state.battlesFought.push(loc);
  return report;
}

/**
 * After a naval battle in a zone troops landed from: troops whose transport
 * was sunk are lost; if the battle was not won, the rest go back aboard.
 */
function settleLandings(state: GameState, zone: string, won: boolean) {
  for (const u of Object.values(state.units)) {
    if (u.owner !== state.current || u.amphibFrom !== zone || isSea(getMap(), u.loc)) continue;
    const tr = u.amphibTransport !== undefined ? state.units[u.amphibTransport] : undefined;
    if (tr && won) continue;
    if (tr) {
      u.loc = tr.loc;
      u.on = tr.id;
      u.amphibFrom = undefined;
    } else {
      removeUnit(state, u.id);
    }
  }
}

/** Fight every remaining battle using the same choices. */
export function fightAllBattles(state: GameState, rng: Rng, choices: (loc: string) => BattleChoices = () => ({})) {
  const reports: BattleReport[] = [];
  for (let guard = 0; guard < 500; guard++) {
    const pending = battlesToFight(state);
    const next = pending.find((l) => battleDependencies(state, l).length === 0);
    if (!next) break;
    reports.push(fightBattle(state, next, rng, choices(next)));
  }
  return reports;
}
