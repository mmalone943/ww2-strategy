import { canalKey, getMap, isSea, type Territory } from './map/graph';
import { allied, hostile, type Power } from './powers';
import {
  blockingShips,
  captureTerritory,
  enemiesAt,
  isFriendlyLand,
  isHostileLocation,
  unitsAt,
  type GameState,
  type Unit,
} from './state';
import { CARRIER_CAPACITY, TRANSPORT_CAPACITY, UNITS } from './units';

export type MoveResult = { ok: true; path: string[] } | { ok: false; reason: string };
export type MovePhase = 'combatMove' | 'nonCombatMove';

const fail = (reason: string): MoveResult => ({ ok: false, reason });
const domainOf = (u: Unit) => UNITS[u.t].domain;

function currentMovePhase(state: GameState): MovePhase | null {
  return state.phase === 'combatMove' || state.phase === 'nonCombatMove' ? state.phase : null;
}

/** Why a unit can't move right now, or null if it can. */
export function cannotMove(state: GameState, u: Unit): string | null {
  const phase = currentMovePhase(state);
  if (!phase) return 'not a movement phase';
  if (u.owner !== state.current) return 'not your unit';
  if (u.t === 'factory') return 'factories cannot move';
  if (u.on !== undefined) return 'unit is aboard a transport (move the transport)';
  if (u.moveLeft <= 0) return 'no movement left';
  if (u.unloaded) return 'unit already landed this turn';
  if (phase === 'combatMove' && u.t === 'aa') return 'AA guns move only in non-combat';
  if (phase === 'nonCombatMove' && u.combatMoved && domainOf(u) !== 'air') return 'already moved in combat';
  if (phase === 'nonCombatMove' && enemiesAt(state, u.loc, u.owner).length > 0 && !state.battlesFought.includes(u.loc))
    return 'unit is in a battle';
  return null;
}

// ---------------------------------------------------------------------------
// Neighbour rules per domain
// ---------------------------------------------------------------------------

interface Ctx {
  state: GameState;
  power: Power;
  phase: MovePhase;
  allTanks: boolean;
}

/** Can a land group pass THROUGH this territory (not stop)? 'blitz' = only by capturing it. */
function landPass(ctx: Ctx, loc: string): boolean | 'blitz' {
  const { state, power } = ctx;
  const owner = state.owner[loc];
  if (owner === 'neutral') return false;
  if (enemiesAt(state, loc, power).length > 0) return false;
  if (allied(owner, power)) return true;
  // Empty enemy territory: tanks may blitz through during combat move.
  return ctx.phase === 'combatMove' && ctx.allTanks ? 'blitz' : false;
}

function landStop(ctx: Ctx, loc: string): boolean {
  const { state, power, phase } = ctx;
  const owner = state.owner[loc];
  if (owner === 'neutral') return phase === 'combatMove' && state.options.neutralsAttackable;
  if (phase === 'combatMove') return isHostileLocation(state, loc, power);
  return allied(owner, power) && enemiesAt(state, loc, power).length === 0;
}

function canalOpen(state: GameState, a: string, b: string, power: Power): boolean {
  const canal = getMap().canalBetween.get(canalKey(a, b));
  return !canal || allied(state.owner[canal.controlledBy], power);
}

function seaPass(ctx: Ctx, loc: string, isSub: boolean): boolean {
  const ships = blockingShips(ctx.state, loc, ctx.power);
  return isSub ? !ships.some((u) => u.t === 'destroyer') : ships.length === 0;
}

function seaStop(ctx: Ctx, loc: string, group: Unit[]): boolean {
  if (ctx.phase === 'nonCombatMove') return blockingShips(ctx.state, loc, ctx.power).length === 0;
  // Combat move: transports can't sail into enemy warships without escorts.
  const hasWarship = group.some((u) => UNITS[u.t].domain === 'sea' && !UNITS[u.t].noncombatant);
  if (!hasWarship && blockingShips(ctx.state, loc, ctx.power).length > 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Path search
// ---------------------------------------------------------------------------

interface SearchResult {
  /** Destination -> path (excluding the start). */
  paths: Map<string, string[]>;
}

/**
 * Breadth-first search with per-domain rules. Paths that capture by blitzing
 * are only used when no safe path of equal length exists.
 */
function search(state: GameState, group: Unit[], phase: MovePhase): SearchResult {
  const map = getMap();
  const start = group[0].loc;
  const range = Math.min(...group.map((u) => u.moveLeft));
  const domain = domainOf(group[0]);
  const power = group[0].owner;
  const ctx: Ctx = { state, power, phase, allTanks: group.every((u) => u.t === 'tank') };
  const isSub = group.every((u) => u.t === 'submarine');
  const paths = new Map<string, string[]>();
  const pathBlitz = new Map<string, number>();

  interface Node {
    loc: string;
    path: string[];
    blitz: number;
  }
  let frontier: Node[] = [{ loc: start, path: [], blitz: 0 }];
  const best = new Map<string, number>([[start, 0]]); // loc -> fewest blitzes at shortest depth
  for (let step = 1; step <= range && frontier.length; step++) {
    const next: Node[] = [];
    for (const node of frontier) {
      // Can't continue moving from a location where the group must stop.
      if (node.loc !== start && !canContinueFrom(ctx, node.loc, domain, isSub)) continue;
      for (const n of map.neighbors[node.loc]) {
        if (!stepAllowed(ctx, node.loc, n, domain)) continue;
        const blitz = node.blitz + (domain === 'land' && landPass(ctx, n) === 'blitz' ? 1 : 0);
        const prev = best.get(n);
        if (prev !== undefined && prev <= blitz) continue;
        best.set(n, blitz);
        const path = [...node.path, n];
        next.push({ loc: n, path, blitz });
        if (canStop(ctx, n, domain, group)) {
          const existing = paths.get(n);
          if (!existing || (existing.length === path.length && (pathBlitz.get(n) ?? 0) > blitz)) {
            paths.set(n, path);
            pathBlitz.set(n, blitz);
          }
        }
      }
    }
    frontier = next;
  }
  return { paths };
}

function stepAllowed(ctx: Ctx, from: string, to: string, domain: string): boolean {
  const map = getMap();
  const toSea = isSea(map, to);
  if (domain === 'land') return !toSea;
  if (domain === 'sea') return toSea && isSea(map, from) && canalOpen(ctx.state, from, to, ctx.power);
  // Air: may not overfly neutral territory.
  if (domain === 'air') return toSea || ctx.state.owner[to] !== 'neutral';
  return false;
}

function canContinueFrom(ctx: Ctx, loc: string, domain: string, isSub: boolean): boolean {
  if (domain === 'air') return true;
  if (domain === 'land') return landPass(ctx, loc) !== false;
  return seaPass(ctx, loc, isSub);
}

function canStop(ctx: Ctx, loc: string, domain: string, group: Unit[]): boolean {
  if (domain === 'land') return landStop(ctx, loc);
  if (domain === 'sea') return seaStop(ctx, loc, group);
  // Air
  if (ctx.phase === 'combatMove') return isHostileLocation(ctx.state, loc, ctx.power);
  return airLandingOk(ctx.state, loc, group);
}

// ---------------------------------------------------------------------------
// Aircraft landing
// ---------------------------------------------------------------------------

/** Territory an aircraft may land in: friendly since the start of the turn. */
export function airfield(state: GameState, loc: string, p: Power): boolean {
  if (isSea(getMap(), loc)) return false;
  return allied(state.owner[loc], p) && allied(state.ownerAtTurnStart[loc], p) && enemiesAt(state, loc, p).length === 0;
}

export function carrierSpace(state: GameState, loc: string, p: Power): number {
  if (!isSea(getMap(), loc)) return 0;
  const here = unitsAt(state, loc).filter((u) => allied(u.owner, p));
  const capacity = here.filter((u) => u.t === 'carrier').length * CARRIER_CAPACITY;
  const used = here.filter((u) => u.t === 'fighter').length;
  return capacity - used;
}

function airLandingOk(state: GameState, loc: string, group: Unit[]): boolean {
  const p = group[0].owner;
  if (airfield(state, loc, p)) return true;
  if (group.some((u) => u.t !== 'fighter')) return false;
  const alreadyThere = group.filter((u) => u.loc === loc).length;
  return carrierSpace(state, loc, p) + alreadyThere >= group.length;
}

/** Distance from `from` to the nearest place the aircraft could land, over passable air space. */
export function distanceToLanding(state: GameState, from: string, u: Unit, max: number, exclude?: string): number {
  const map = getMap();
  const ctx: Ctx = { state, power: u.owner, phase: 'nonCombatMove', allTanks: false };
  const ok = (loc: string) =>
    loc !== exclude &&
    (airfield(state, loc, u.owner) || (u.t === 'fighter' && (carrierSpace(state, loc, u.owner) > 0 || plannedCarrier(state, loc, u.owner))));
  if (ok(from)) return 0;
  const seen = new Set([from]);
  let frontier = [from];
  for (let d = 1; d <= max; d++) {
    const next: string[] = [];
    for (const cur of frontier) {
      for (const n of map.neighbors[cur]) {
        if (seen.has(n) || !stepAllowed(ctx, cur, n, 'air')) continue;
        if (ok(n)) return d;
        seen.add(n);
        next.push(n);
      }
    }
    frontier = next;
  }
  return Infinity;
}

/** A friendly carrier that could still move here this turn counts as a landing spot. */
function plannedCarrier(state: GameState, loc: string, p: Power): boolean {
  return Object.values(state.units).some(
    (c) => c.t === 'carrier' && c.owner === p && c.moveLeft > 0 && !c.combatMoved && seaDistance(state, c.loc, loc, c.moveLeft, p) <= c.moveLeft,
  );
}

function seaDistance(state: GameState, from: string, to: string, max: number, p: Power): number {
  if (from === to) return 0;
  const map = getMap();
  const seen = new Set([from]);
  let frontier = [from];
  for (let d = 1; d <= max; d++) {
    const next: string[] = [];
    for (const cur of frontier) {
      const loc = map.locations[cur];
      if (loc.kind !== 'sea') continue;
      for (const n of loc.seas) {
        if (seen.has(n) || !canalOpen(state, cur, n, p)) continue;
        if (n === to) return d;
        if (blockingShips(state, n, p).length) continue;
        seen.add(n);
        next.push(n);
      }
    }
    frontier = next;
  }
  return Infinity;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function groupCheck(state: GameState, ids: number[]): Unit[] | string {
  if (ids.length === 0) return 'no units selected';
  const group = ids.map((id) => state.units[id]);
  if (group.some((u) => !u)) return 'unknown unit';
  const loc = group[0].loc;
  const domain = domainOf(group[0]);
  for (const u of group) {
    const why = cannotMove(state, u);
    if (why) return `${u.t}: ${why}`;
    if (u.loc !== loc) return 'units must start together';
    if (domainOf(u) !== domain) return 'land, sea and air units move separately';
  }
  return group;
}

/** All destinations a group could move to now, with the path that would be used. */
export function destinations(state: GameState, ids: number[]): Map<string, string[]> {
  const group = groupCheck(state, ids);
  const phase = currentMovePhase(state);
  if (typeof group === 'string' || !phase) return new Map();
  const { paths } = search(state, group, phase);
  if (domainOf(group[0]) === 'air' && phase === 'combatMove') {
    // Keep only targets the aircraft can still return from.
    for (const [dest, path] of [...paths]) {
      const ok = group.every((u) => path.length + distanceToLanding(state, dest, u, u.moveLeft - path.length, dest) <= u.moveLeft);
      if (!ok) paths.delete(dest);
    }
  }
  return paths;
}

/** Move a group of units to `dest`, applying blitz captures. Mutates state. */
export function moveUnits(state: GameState, ids: number[], dest: string): MoveResult {
  const group = groupCheck(state, ids);
  if (typeof group === 'string') return fail(group);
  const phase = currentMovePhase(state)!;
  const path = destinations(state, ids).get(dest);
  if (!path) return fail(`cannot reach ${dest}`);

  const map = getMap();
  const power = group[0].owner;
  const domain = domainOf(group[0]);
  // Blitz: capture empty enemy territories passed through.
  if (domain === 'land') {
    for (const loc of path.slice(0, -1)) {
      if (hostile(state.owner[loc], power)) captureTerritory(state, loc, power);
    }
  }
  const cameFrom = path.length >= 2 ? path[path.length - 2] : group[0].loc;
  for (const u of group) {
    u.loc = dest;
    u.moveLeft -= path.length;
    if (phase === 'combatMove') {
      u.combatMoved = true;
      u.cameFrom = cameFrom;
    }
    // Cargo sails with its transport.
    if (u.t === 'transport') for (const c of cargoOf(state, u.id)) c.loc = dest;
    // Land units must stop after entering enemy territory.
    if (domain === 'land' && phase === 'combatMove') u.moveLeft = 0;
  }
  // Entering empty enemy land captures it straight away (air alone cannot capture).
  if (domain === 'land' && !isSea(map, dest) && enemiesAt(state, dest, power).length === 0 && !allied(state.owner[dest], power)) {
    captureTerritory(state, dest, power);
  }
  return { ok: true, path };
}

export const cargoOf = (state: GameState, transportId: number) =>
  Object.values(state.units).filter((u) => u.on === transportId);

/** Check that `units` would fit on a transport that already carries `cargo`. */
export function fitsTransport(cargo: Unit[], adding: Unit[]): boolean {
  const all = [...cargo, ...adding];
  if (all.length > TRANSPORT_CAPACITY) return false;
  if (all.some((u) => UNITS[u.t].domain !== 'land' || u.t === 'factory')) return false;
  return all.filter((u) => u.t !== 'infantry').length <= 1;
}

/** Load land units from an adjacent coastal territory onto a transport. */
export function loadTransport(state: GameState, transportId: number, ids: number[]): MoveResult {
  const phase = currentMovePhase(state);
  if (!phase) return fail('not a movement phase');
  const tr = state.units[transportId];
  if (!tr || tr.t !== 'transport' || tr.owner !== state.current) return fail('not your transport');
  if (tr.unloaded) return fail('transport already unloaded this turn');
  if (phase === 'nonCombatMove' && tr.combatMoved) return fail('transport moved in combat');
  if (blockingShips(state, tr.loc, tr.owner).length) return fail('enemy warships in the zone');
  const units = ids.map((id) => state.units[id]);
  const sea = getMap().locations[tr.loc];
  if (sea.kind !== 'sea') return fail('transport is not at sea');
  for (const u of units) {
    if (!u || u.owner !== tr.owner) return fail('can only load your own units');
    const why = cannotMove(state, u);
    if (why) return fail(`${u.t}: ${why}`);
    if (!sea.coast.includes(u.loc)) return fail(`${u.t} is not on this coast`);
  }
  if (!fitsTransport(cargoOf(state, tr.id), units)) return fail('transport capacity exceeded');
  for (const u of units) {
    u.loc = tr.loc;
    u.on = tr.id;
    u.moveLeft = 0;
    if (phase === 'combatMove') u.combatMoved = true;
  }
  return { ok: true, path: [tr.loc] };
}

/**
 * Unload all cargo into an adjacent territory. In combat move this is an
 * amphibious assault on enemy land; in non-combat it must be friendly land.
 */
export function unloadTransport(state: GameState, transportId: number, dest: string): MoveResult {
  const phase = currentMovePhase(state);
  if (!phase) return fail('not a movement phase');
  const tr = state.units[transportId];
  if (!tr || tr.t !== 'transport' || tr.owner !== state.current) return fail('not your transport');
  if (phase === 'nonCombatMove' && tr.combatMoved && !tr.unloaded && cargoOf(state, tr.id).some((c) => c.combatMoved))
    return fail('cargo loaded for an assault must land in combat');
  const sea = getMap().locations[tr.loc];
  if (sea.kind !== 'sea' || !sea.coast.includes(dest)) return fail('territory is not on this coast');
  const cargo = cargoOf(state, tr.id);
  if (cargo.length === 0) return fail('transport is empty');
  const power = tr.owner;
  if (phase === 'combatMove') {
    if (!isHostileLocation(state, dest, power)) return fail('amphibious assaults must target enemy territory');
    if (state.owner[dest] === 'neutral' && !state.options.neutralsAttackable) return fail('cannot attack neutrals');
  } else {
    if (!isFriendlyLand(state, dest, power) || enemiesAt(state, dest, power).length) return fail('must unload into friendly territory');
    if (blockingShips(state, tr.loc, power).length) return fail('enemy warships in the zone');
  }
  for (const u of cargo) {
    u.loc = dest;
    u.on = undefined;
    u.moveLeft = 0;
    u.unloaded = true;
    if (phase === 'combatMove') {
      u.combatMoved = true;
      u.amphibFrom = tr.loc;
      u.amphibTransport = tr.id;
    }
  }
  tr.unloaded = true;
  tr.moveLeft = 0;
  if (phase === 'combatMove') tr.combatMoved = true;
  // Empty enemy territory with no naval battle to fight first is taken at once.
  if (phase === 'combatMove' && enemiesAt(state, dest, power).length === 0 && blockingShips(state, tr.loc, power).length === 0) {
    captureTerritory(state, dest, power);
  }
  return { ok: true, path: [dest] };
}

/** Locations where the current power has started a fight. */
export function pendingBattles(state: GameState): string[] {
  const p = state.current;
  const out = new Set<string>();
  for (const u of Object.values(state.units)) {
    if (u.owner !== p || out.has(u.loc) || state.battlesFought.includes(u.loc)) continue;
    if (enemiesAt(state, u.loc, p).length > 0) out.add(u.loc);
    else if (!isSea(getMap(), u.loc) && hostile(state.owner[u.loc], p) && UNITS[u.t].domain === 'land') out.add(u.loc);
  }
  return [...out];
}

export const territoryOf = (state: GameState, id: string) => getMap().locations[id] as Territory;
