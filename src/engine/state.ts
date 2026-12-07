import { getMap, isSea, type GameMap } from './map/graph';
import { allied, hostile, isPower, TEAM, TURN_ORDER, type Owner, type Power, type Team } from './powers';
import type { TechId } from './tech';
import { START_FORCES } from './setup';
import { UNITS, type UnitType } from './units';

export interface GameOptions {
  /** Low-luck dice: hits = total strength / 6, remainder rolled. */
  lowLuck: boolean;
  /** Allow technology research during the turn. */
  techResearch: boolean;
  /** Bonus income for achieving national objectives. */
  nationalObjectives: boolean;
  /**
   * 'cities': Axis win holding `axisCitiesToWin` victory cities at the end of a round.
   * 'capitals': Axis must hold Moscow, London and Washington.
   * Either way the Allies win by holding Berlin and Tokyo.
   */
  victoryMode: 'cities' | 'capitals';
  axisCitiesToWin: number;
  /** Allow attacking neutral territories. */
  neutralsAttackable: boolean;
  seed?: number;
}

export const DEFAULT_OPTIONS: GameOptions = {
  lowLuck: false,
  techResearch: false,
  nationalObjectives: false,
  victoryMode: 'cities',
  axisCitiesToWin: 17,
  neutralsAttackable: false,
};

export type Phase = 'research' | 'purchase' | 'combatMove' | 'combat' | 'nonCombatMove' | 'place' | 'collect';

export interface Unit {
  id: number;
  t: UnitType;
  owner: Power;
  loc: string;
  hp: number;
  /** Movement points left this turn. */
  moveLeft: number;
  /** Id of the transport carrying this unit. */
  on?: number;
  /** Moved during combat move (land/sea units can't move again in non-combat). */
  combatMoved?: boolean;
  /** Transport has unloaded this turn, or land unit came ashore this turn. */
  unloaded?: boolean;
  /** Sea zone an amphibious unit landed from. */
  amphibFrom?: string;
  /** Transport an amphibious unit landed from. */
  amphibTransport?: number;
  /** Where the unit was before entering its combat location (retreat target). */
  cameFrom?: string;
  /** Bomber flying a strategic bombing raid this turn. */
  sbr?: boolean;
  /** Took part in a battle this turn (ships that fought cannot bombard). */
  fought?: boolean;
}

export interface GameState {
  round: number;
  current: Power;
  phase: Phase;
  owner: Record<string, Owner>;
  /** Owner of each territory when the current power's turn began. */
  ownerAtTurnStart: Record<string, Owner>;
  factory: Record<string, boolean>;
  units: Record<number, Unit>;
  nextId: number;
  treasury: Record<Power, number>;
  /** Units bought and waiting for placement (unplaced units carry over). */
  purchased: Partial<Record<UnitType, number>>;
  /** Purchase being chosen during the purchase phase, paid for when it ends. */
  buying: Partial<Record<UnitType, number>>;
  options: GameOptions;
  tech: Record<Power, TechId[]>;
  /** Combat locations already resolved this turn. */
  battlesFought: string[];
  researchedThisTurn: boolean;
  /** Units placed at each factory this turn. */
  placedAt: Record<string, number>;
  winner?: Team;
  log: string[];
}

export function createGame(options: Partial<GameOptions> = {}): GameState {
  const map = getMap();
  const owner: Record<string, Owner> = {};
  const factory: Record<string, boolean> = {};
  for (const t of map.territories) {
    owner[t.id] = t.startOwner;
    if (t.startFactory) factory[t.id] = true;
  }
  const state: GameState = {
    round: 1,
    current: TURN_ORDER[0],
    phase: 'purchase',
    owner,
    ownerAtTurnStart: { ...owner },
    factory,
    units: {},
    nextId: 1,
    treasury: { germany: 0, ussr: 0, japan: 0, uk: 0, usa: 0 },
    purchased: {},
    buying: {},
    options: { ...DEFAULT_OPTIONS, ...options },
    tech: { germany: [], ussr: [], japan: [], uk: [], usa: [] },
    battlesFought: [],
    researchedThisTurn: false,
    placedAt: {},
    log: [],
  };
  for (const p of TURN_ORDER) {
    for (const [loc, force] of Object.entries(START_FORCES[p])) {
      if (!map.locations[loc]) throw new Error(`setup: unknown location ${loc}`);
      for (const [t, n] of Object.entries(force) as [UnitType, number][]) {
        for (let i = 0; i < n; i++) addUnit(state, t, p, loc);
      }
    }
    state.treasury[p] = income(state, p);
  }
  validateCarriers(state, map);
  return state;
}

function validateCarriers(state: GameState, map: GameMap) {
  for (const s of map.seas) {
    const here = unitsAt(state, s.id);
    for (const p of TURN_ORDER) {
      const fighters = here.filter((u) => u.owner === p && u.t === 'fighter').length;
      const capacity = here.filter((u) => u.owner === p && u.t === 'carrier').length * 2;
      if (fighters > capacity) throw new Error(`setup: ${p} fighters in ${s.id} exceed carrier space`);
    }
  }
}

export function addUnit(state: GameState, t: UnitType, owner: Power, loc: string): Unit {
  const u: Unit = { id: state.nextId++, t, owner, loc, hp: UNITS[t].hp, moveLeft: UNITS[t].move };
  state.units[u.id] = u;
  return u;
}

export function removeUnit(state: GameState, id: number) {
  delete state.units[id];
}

export const cloneState = (s: GameState): GameState => structuredClone(s);

export function unitsAt(state: GameState, loc: string): Unit[] {
  const out: Unit[] = [];
  for (const k in state.units) {
    const u = state.units[k];
    if (u.loc === loc) out.push(u);
  }
  return out;
}

export const income = (state: GameState, p: Power) =>
  getMap().territories.reduce((s, t) => (state.owner[t.id] === p ? s + t.income : s), 0);

/** Enemy units of `p` at a location. */
export const enemiesAt = (state: GameState, loc: string, p: Power) =>
  unitsAt(state, loc).filter((u) => hostile(u.owner, p));

/** Enemy ships that stop movement and force a naval battle (not subs or transports). */
export const blockingShips = (state: GameState, loc: string, p: Power) =>
  enemiesAt(state, loc, p).filter((u) => UNITS[u.t].domain === 'sea' && u.t !== 'submarine' && u.t !== 'transport');

/** True if the location is enemy-owned land, or holds enemy units. */
export function isHostileLocation(state: GameState, loc: string, p: Power): boolean {
  if (enemiesAt(state, loc, p).length > 0) return true;
  return !isSea(getMap(), loc) && hostile(state.owner[loc], p);
}

export const isFriendlyLand = (state: GameState, loc: string, p: Power) =>
  !isSea(getMap(), loc) && allied(state.owner[loc], p);

/** Capital of a power (from the map; capitals never move). */
export const capitalOf = (p: Power) => getMap().territories.find((t) => t.capital && t.startOwner === p)!.id;

/**
 * Transfer a territory. Liberated allied land returns to its original owner
 * if that owner holds its capital; a liberated capital always returns. Capturing a capital takes its treasury.
 */
export function captureTerritory(state: GameState, loc: string, by: Power) {
  const map = getMap();
  const t = map.locations[loc];
  if (t.kind !== 'land') return;
  const prev = state.owner[loc];
  let next: Owner = by;
  const original = t.startOwner;
  // A liberated capital always goes back to its owner, who then gets its other land back the same way.
  const ownCapital = t.capital && loc === capitalOf(original as Power);
  if (isPower(original) && original !== by && TEAM[original] === TEAM[by] && (ownCapital || allied(state.owner[capitalOf(original)], original))) {
    next = original;
  }
  if (prev === next) return;
  state.owner[loc] = next;
  if (t.capital && isPower(prev) && hostile(prev, by) && loc === capitalOf(prev)) {
    state.treasury[by] += state.treasury[prev];
    state.treasury[prev] = 0;
  }
  // AA guns and factories change hands; enemy AA is destroyed.
  for (const u of unitsAt(state, loc)) {
    if (u.t === 'aa' && hostile(u.owner, by)) removeUnit(state, u.id);
  }
  state.log.push(`${by} captures ${t.name}${next !== by ? ` (liberated for ${next})` : ''}`);
}
