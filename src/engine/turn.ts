import { battlesToFight } from './battle';
import { getMap, isSea } from './map/graph';
import { airfield } from './movement';
import { objectiveBonus } from './objectives';
import { allied, TEAM, TURN_ORDER, type Power, type Team } from './powers';
import type { Rng } from './rng';
import {
  addUnit,
  createGame,
  blockingShips,
  capitalOf,
  income,
  removeUnit,
  unitsAt,
  type GameState,
  type Phase,
  type Unit,
} from './state';
import { RESEARCH_DIE_COST, SHIPYARD_COST, TECH_IDS, TECHS, type TechId } from './tech';
import { CARRIER_CAPACITY, UNITS, UNIT_TYPES, type UnitType } from './units';

export type Purchase = Partial<Record<UnitType, number>>;

export interface TurnEvent {
  kind: 'aircraftLost' | 'income' | 'objective' | 'research' | 'victory' | 'turnStart' | 'skipped';
  power: Power;
  text: string;
}

const PHASE_ORDER: Phase[] = ['research', 'purchase', 'combatMove', 'combat', 'nonCombatMove', 'place', 'collect'];

// ---------------------------------------------------------------------------
// Costs, research and purchasing
// ---------------------------------------------------------------------------

export function unitCost(state: GameState, p: Power, t: UnitType): number {
  if (state.tech[p].includes('improvedShipyards') && SHIPYARD_COST[t] !== undefined) return SHIPYARD_COST[t]!;
  return UNITS[t].cost;
}

export function purchaseCost(state: GameState, p: Power, buy: Purchase): number {
  let total = 0;
  for (const [t, n] of Object.entries(buy) as [UnitType, number][]) total += unitCost(state, p, t) * (n ?? 0);
  return total;
}

/** Set this turn's purchase (replaces any earlier choice). Returns an error message or null. */
export function setPurchase(state: GameState, buy: Purchase): string | null {
  if (state.phase !== 'purchase') return 'not the purchase phase';
  for (const [t, n] of Object.entries(buy) as [UnitType, number][]) {
    if (!UNIT_TYPES.includes(t)) return `unknown unit ${t}`;
    if (!Number.isInteger(n) || n < 0) return 'invalid quantity';
  }
  const cost = purchaseCost(state, state.current, buy);
  if (cost > state.treasury[state.current]) return `costs ${cost}, only ${state.treasury[state.current]} available`;
  state.buying = {};
  for (const [t, n] of Object.entries(buy) as [UnitType, number][]) if (n) state.buying[t] = n;
  return null;
}

/** Buy research dice; each 6 gives a random new technology (one per turn). */
export function research(state: GameState, dice: number, rng: Rng): { rolls: number[]; gained?: TechId; error?: string } {
  const p = state.current;
  if (!state.options.techResearch) return { rolls: [], error: 'technology is not enabled' };
  if (state.phase !== 'research') return { rolls: [], error: 'not the research phase' };
  if (state.researchedThisTurn) return { rolls: [], error: 'already researched this turn' };
  if (dice < 1 || dice * RESEARCH_DIE_COST > state.treasury[p]) return { rolls: [], error: 'not enough money' };
  state.treasury[p] -= dice * RESEARCH_DIE_COST;
  state.researchedThisTurn = true;
  const rolls = Array.from({ length: dice }, () => rng.d6());
  const available = TECH_IDS.filter((t) => !state.tech[p].includes(t));
  if (rolls.includes(6) && available.length) {
    const gained = available[Math.floor(rng.next() * available.length)];
    state.tech[p].push(gained);
    state.log.push(`${p} develops ${TECHS[gained].name}`);
    return { rolls, gained };
  }
  return { rolls };
}

// ---------------------------------------------------------------------------
// Placement
// ---------------------------------------------------------------------------

/** Factory territories the current power may place at, with remaining capacity. */
export function placementSites(state: GameState): Map<string, number> {
  const p = state.current;
  const out = new Map<string, number>();
  for (const t of getMap().territories) {
    if (!state.factory[t.id] || state.owner[t.id] !== p || state.ownerAtTurnStart[t.id] !== p) continue;
    const cap = Math.max(1, t.income) - (state.placedAt[t.id] ?? 0);
    if (cap > 0) out.set(t.id, cap);
  }
  return out;
}

/**
 * Place one purchased unit. Land and air units go in the factory territory;
 * ships go in an adjacent sea zone free of enemy warships. A new factory goes
 * in any territory you have held since the start of the turn that has income.
 */
export function placeUnit(state: GameState, t: UnitType, territoryId: string, seaZone?: string): string | null {
  const p = state.current;
  if (state.phase !== 'place') return 'not the placement phase';
  if (!state.purchased[t]) return `no ${t} waiting to be placed`;
  const map = getMap();
  const terr = map.locations[territoryId];
  if (!terr || terr.kind !== 'land') return 'choose a territory';

  if (t === 'factory') {
    if (state.owner[territoryId] !== p || state.ownerAtTurnStart[territoryId] !== p) return 'must be held since the start of the turn';
    if (terr.income < 1) return 'territory has no income';
    if (state.factory[territoryId]) return 'already has a factory';
    state.factory[territoryId] = true;
  } else {
    const cap = placementSites(state).get(territoryId);
    if (!cap) return 'no factory capacity there';
    let loc = territoryId;
    if (UNITS[t].domain === 'sea') {
      if (!seaZone || !terr.seas.includes(seaZone)) return 'ships go in a sea zone next to the factory';
      if (blockingShips(state, seaZone, p).length) return 'enemy warships in that zone';
      loc = seaZone;
    }
    const u = addUnit(state, t, p, loc);
    u.moveLeft = 0;
    state.placedAt[territoryId] = (state.placedAt[territoryId] ?? 0) + 1;
  }
  state.purchased[t]! -= 1;
  if (state.purchased[t] === 0) delete state.purchased[t];
  return null;
}

// ---------------------------------------------------------------------------
// End-of-movement checks
// ---------------------------------------------------------------------------

/** Aircraft that would be lost if non-combat movement ended now. */
export function strandedAircraft(state: GameState): Unit[] {
  const p = state.current;
  const map = getMap();
  const lost: Unit[] = [];
  const seaGroups = new Map<string, Unit[]>();
  for (const u of Object.values(state.units)) {
    if (u.owner !== p || UNITS[u.t].domain !== 'air') continue;
    if (!isSea(map, u.loc)) {
      if (!airfield(state, u.loc, p)) lost.push(u);
    } else if (u.t !== 'fighter') {
      lost.push(u);
    } else {
      seaGroups.set(u.loc, [...(seaGroups.get(u.loc) ?? []), u]);
    }
  }
  for (const [zone, fighters] of seaGroups) {
    const here = unitsAt(state, zone).filter((u) => allied(u.owner, p));
    const capacity = here.filter((u) => u.t === 'carrier').length * CARRIER_CAPACITY;
    const others = here.filter((u) => u.t === 'fighter' && u.owner !== p).length;
    const excess = fighters.length + others - capacity;
    if (excess > 0) lost.push(...fighters.slice(0, Math.min(excess, fighters.length)));
  }
  return lost;
}

// ---------------------------------------------------------------------------
// Victory
// ---------------------------------------------------------------------------

export function victoryCities(state: GameState): Record<Team, string[]> {
  const out: Record<Team, string[]> = { axis: [], allies: [] };
  for (const t of getMap().territories) {
    const o = state.owner[t.id];
    if (t.city && o !== 'neutral') out[TEAM[o]].push(t.id);
  }
  return out;
}

export function checkVictory(state: GameState): Team | undefined {
  const own = (loc: string, team: Team) => {
    const o = state.owner[loc];
    return o !== 'neutral' && TEAM[o] === team;
  };
  if (own('north_germany', 'allies') && own('japan', 'allies')) return 'allies';
  if (state.options.victoryMode === 'capitals') {
    if (['moscow', 'united_kingdom', 'eastern_usa'].every((l) => own(l, 'axis'))) return 'axis';
  } else if (victoryCities(state).axis.length >= state.options.axisCitiesToWin) {
    return 'axis';
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Phase flow
// ---------------------------------------------------------------------------

function hasPresence(state: GameState, p: Power): boolean {
  return Object.values(state.units).some((u) => u.owner === p) || Object.values(state.owner).includes(p);
}

/** Begin `state.current`'s turn: reset movement and per-turn bookkeeping. */
export function startTurn(state: GameState): TurnEvent[] {
  const p = state.current;
  const longRange = state.tech[p].includes('longRangeAircraft');
  state.ownerAtTurnStart = { ...state.owner };
  state.battlesFought = [];
  state.researchedThisTurn = false;
  state.placedAt = {};
  for (const u of Object.values(state.units)) {
    u.fought = undefined;
    if (u.owner !== p) continue;
    u.moveLeft = UNITS[u.t].move + (longRange && UNITS[u.t].domain === 'air' ? 2 : 0);
    u.combatMoved = undefined;
    u.unloaded = undefined;
    u.amphibFrom = undefined;
    u.amphibTransport = undefined;
    u.cameFrom = undefined;
    u.sbr = undefined;
  }
  state.phase = state.options.techResearch ? 'research' : 'purchase';
  return [{ kind: 'turnStart', power: p, text: `Round ${state.round}: ${p}'s turn` }];
}

/**
 * Finish the current phase and move to the next. At the end of a power's
 * turn, collects income, checks victory after the last power, and starts the
 * next power's turn. Returns notable events.
 */
export function endPhase(state: GameState): TurnEvent[] {
  if (state.winner) throw new Error('game is over');
  const p = state.current;
  const events: TurnEvent[] = [];
  switch (state.phase) {
    case 'purchase': {
      state.treasury[p] -= purchaseCost(state, p, state.buying);
      for (const [t, n] of Object.entries(state.buying) as [UnitType, number][]) {
        state.purchased[t] = (state.purchased[t] ?? 0) + n;
      }
      state.buying = {};
      break;
    }
    case 'combat': {
      const left = battlesToFight(state);
      if (left.length) throw new Error(`battles still to fight: ${left.join(', ')}`);
      break;
    }
    case 'nonCombatMove': {
      for (const u of strandedAircraft(state)) {
        removeUnit(state, u.id);
        events.push({ kind: 'aircraftLost', power: p, text: `${u.t} lost: no place to land (${getMap().locations[u.loc].name})` });
      }
      // Troops still aboard transports stay aboard.
      break;
    }
    case 'place': {
      events.push(...collectIncome(state));
      state.phase = 'collect';
      events.push(...advance(state));
      return events;
    }
    default:
      break;
  }
  state.phase = PHASE_ORDER[PHASE_ORDER.indexOf(state.phase) + 1];
  return events;
}

function collectIncome(state: GameState): TurnEvent[] {
  const p = state.current;
  if (!allied(state.owner[capitalOf(p)], p)) {
    return [{ kind: 'income', power: p, text: `${p} collects nothing: capital is occupied` }];
  }
  const base = income(state, p);
  const bonus = objectiveBonus(state, p);
  state.treasury[p] += base + bonus.total;
  const events: TurnEvent[] = [{ kind: 'income', power: p, text: `${p} collects ${base}${bonus.total ? ` + ${bonus.total} objectives` : ''}` }];
  for (const o of bonus.met) events.push({ kind: 'objective', power: p, text: `${o.name} (+${o.bonus})` });
  return events;
}

function advance(state: GameState): TurnEvent[] {
  const events: TurnEvent[] = [];
  for (let i = 0; i < TURN_ORDER.length; i++) {
    const idx = TURN_ORDER.indexOf(state.current);
    if (idx === TURN_ORDER.length - 1) {
      const winner = checkVictory(state);
      if (winner) {
        state.winner = winner;
        events.push({ kind: 'victory', power: state.current, text: `${winner === 'axis' ? 'Axis' : 'Allies'} win!` });
        return events;
      }
      state.round++;
    }
    state.current = TURN_ORDER[(idx + 1) % TURN_ORDER.length];
    if (hasPresence(state, state.current)) break;
    events.push({ kind: 'skipped', power: state.current, text: `${state.current} has been eliminated` });
  }
  events.push(...startTurn(state));
  return events;
}

/** Create a game ready for the first power's first phase. */
export function newGame(options: Partial<GameState['options']> = {}): GameState {
  const state = createGame(options);
  startTurn(state);
  return state;
}
