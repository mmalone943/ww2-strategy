import { getMap, isSea } from '../engine/map/graph';
import {
  airfield,
  cannotMove,
  carrierSpace,
  cargoOf,
  destinations,
  fitsTransport,
  loadTransport,
  moveUnits,
  unloadTransport,
} from '../engine/movement';
import { allied, hostile, TEAM } from '../engine/powers';
import { blockingShips, capitalOf, type Unit } from '../engine/state';
import { strandedAircraft } from '../engine/turn';
import { UNITS } from '../engine/units';
import {
  airDist,
  holdChance,
  invalidate,
  isAirType,
  isLandType,
  isWarship,
  keyTerritories,
  landDist,
  worthStanding,
  listValue,
  odds,
  seaDist,
  teamAt,
  territoryValue,
  unitsOf,
  type Ctx,
} from './analysis';
import { stageCounterOffensive } from './counter';
import { geo, goalPull, shippable, stagingLands, type Geo } from './position';

/** Non-combat movement: fleets, ferries, defence, advance, then aircraft. */
export function nonCombatMoves(ctx: Ctx) {
  const g = geo(ctx);
  // Transports plan first and take the warships they need as escorts; the rest of the fleet follows.
  ferry(ctx, g);
  guardTransports(ctx);
  moveFleets(ctx, g);
  defendKeys(ctx, g);
  stageCounterOffensive(ctx);
  advance(ctx, g);
  landAircraft(ctx, g);
  rescueAircraft(ctx);
}

// ---------------------------------------------------------------------------
// Fleets
// ---------------------------------------------------------------------------

/** Our coastal factory zones (where new ships appear and transports load). */
function homeZones(ctx: Ctx): string[] {
  const s = ctx.state;
  const out = new Set<string>();
  for (const t of getMap().territories) {
    if (!s.factory[t.id] || !allied(s.owner[t.id], ctx.me)) continue;
    if (s.owner[t.id] !== ctx.me && !keyTerritories(ctx, true).has(t.id)) continue;
    for (const z of t.seas) out.add(z);
  }
  return [...out];
}

/** Zones a fleet should be near: enemy fleets threatening us, transport routes, landing coasts. */
function fleetObjectives(ctx: Ctx, g: Geo): { zone: string; w: number }[] {
  const s = ctx.state;
  const map = getMap();
  const out: { zone: string; w: number }[] = [];
  const myFleet = unitsOf(s, ctx.me).filter((u) => isWarship(u.t));
  const home = homeZones(ctx);
  const nearHome = (z: string) => home.some((h) => seaDist(h, z) <= 2);
  for (const z of map.seas) {
    const enemies = Object.values(s.units).filter((u) => u.loc === z.id && hostile(u.owner, ctx.me) && UNITS[u.t].domain === 'sea');
    if (!enemies.length) continue;
    const near = myFleet.filter((u) => seaDist(u.loc, z.id) <= 4);
    if (!near.length) continue;
    const o = odds(ctx, 'sea', near, enemies, ctx.me, enemies[0].owner);
    if (o.win > 0.5) out.push({ zone: z.id, w: Math.min(40, listValue(enemies) * ctx.doc.fleetHunting * o.win * (nearHome(z.id) ? 1.6 : 0.6)) });
  }
  // Escort our transports and cover the coasts they ferry troops to.
  for (const u of unitsOf(s, ctx.me)) if (u.t === 'transport') out.push({ zone: u.loc, w: 7 });
  const drops = map.territories
    .filter((t) => t.seas.length && allied(s.owner[t.id], ctx.me))
    .map((t) => ({ t, v: dropValue(ctx, g, t.id) }))
    .filter((x) => x.v > 0)
    .sort((a, b) => b.v - a.v)
    .slice(0, 3);
  for (const d of drops) for (const z of d.t.seas) out.push({ zone: z, w: 6 + d.v * 0.5 });
  // Coasts to land on, but only within reach of where our transports load.
  const staging = [...home, ...drops.flatMap((d) => d.t.seas)];
  for (const t of map.territories) {
    if (!t.seas.length || !hostile(s.owner[t.id], ctx.me)) continue;
    const v = territoryValue(ctx, t.id);
    if (v < 4) continue;
    for (const z of t.seas) if (staging.some((h) => seaDist(h, z) <= 2)) out.push({ zone: z, w: Math.min(12, v * 0.5) });
  }
  // Clear the way to an enemy capital we can invade by sea.
  const lastCapital = ctx.enemies.filter((e) => hostile(s.owner[capitalOf(e)], ctx.me)).length === 1;
  const assault = assaultZones(ctx);
  for (const z of assault) out.push({ zone: z, w: ctx.endgame ? 90 : lastCapital ? 30 : 12 });
  // Endgame: gather every warship at one rally point near the last capital until strong enough to strike.
  const rally = ctx.endgame && !assault.length ? rallyZone(ctx) : undefined;
  if (rally) out.push({ zone: rally, w: 80 });
  // Break an enemy blockade of our own or an ally's capital: worth rallying fleets from far away.
  for (const p of [ctx.me, ...ctx.friends]) {
    const cap = capitalOf(p);
    if (s.owner[cap] !== p) continue;
    const coast = (map.locations[cap] as { seas?: string[] }).seas ?? [];
    for (const z of coast) {
      const blockers = Object.values(s.units).filter((u) => u.loc === z && hostile(u.owner, ctx.me) && isWarship(u.t));
      if (listValue(blockers) >= 20) out.push({ zone: z, w: Math.min(45, listValue(blockers) * 0.6) });
    }
  }
  // Keep home waters covered when enemy ships are about.
  for (const h of home) {
    const danger = Object.values(s.units).filter((u) => hostile(u.owner, ctx.me) && isWarship(u.t) && seaDist(u.loc, h) <= 2);
    if (danger.length) out.push({ zone: h, w: Math.min(25, listValue(danger) * 0.5) });
  }
  return out;
}

function moveFleets(ctx: Ctx, g: Geo) {
  const s = ctx.state;
  const objectives = fleetObjectives(ctx, g);
  const groups = new Map<string, Unit[]>();
  for (const u of unitsOf(s, ctx.me)) {
    if (!isWarship(u.t) || ctx.used.has(u.id) || cannotMove(s, u)) continue;
    const k = u.loc;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(u);
  }
  // Big fleets first; smaller ones then prefer joining them.
  const order = [...groups.values()].sort((a, b) => listValue(b) - listValue(a));
  for (const grp of order) {
    const live = grp.filter((u) => s.units[u.id] && !cannotMove(s, u));
    if (!live.length) continue;
    // A group moves as fast as its slowest ship (all ships move 2).
    const dests = new Map(destinations(s, live.map((u) => u.id)));
    dests.set(live[0].loc, []);
    let best = { z: live[0].loc, v: -Infinity };
    for (const z of dests.keys()) {
      const v = fleetSpotValue(ctx, z, live, objectives);
      if (v > best.v) best = { z, v };
    }
    if (best.z !== live[0].loc) moveUnits(s, live.map((u) => u.id), best.z);
    for (const u of live) ctx.used.add(u.id);
  }
  invalidate(ctx);
}

function fleetSpotValue(ctx: Ctx, z: string, grp: Unit[], objectives: { zone: string; w: number }[]): number {
  const s = ctx.state;
  const here = teamAt(s, z, ctx.me).filter((u) => !grp.includes(u));
  const stack = [...here, ...grp];
  const value = listValue(stack.filter((u) => UNITS[u.t].domain === 'sea'));
  let safety = 0;
  if (ctx.skill.navalPlanning) {
    const h = holdChance(ctx, z, stack);
    safety = -(1 - h.hold) * value * 1.2;
  }
  let pull = 0;
  for (const o of objectives) pull = Math.max(pull, o.w / (1 + seaDist(z, o.zone)));
  // Keep transports company.
  const transports = here.filter((u) => u.t === 'transport' && u.owner === ctx.me).length;
  const join = here.filter((u) => isWarship(u.t)).length * 2;
  return safety + pull + transports * 3 + join + (z === grp[0].loc ? 0.5 : 0);
}

// ---------------------------------------------------------------------------
// Transports
// ---------------------------------------------------------------------------

/** How useful landing troops in a friendly territory is (higher = better). */
function dropValue(ctx: Ctx, g: Geo, loc: string): number {
  const s = ctx.state;
  const l = getMap().locations[loc];
  if (l.kind !== 'land' || !allied(s.owner[loc], ctx.me)) return -Infinity;
  if (Object.values(s.units).some((u) => u.loc === loc && hostile(u.owner, ctx.me))) return -Infinity;
  // Islands without a factory are dead ends for troops (unless they are the target region).
  const terr = l as { land: string[]; capital: boolean };
  if (!terr.land.length && !s.factory[loc]) return -Infinity;
  const f = g.front.get(loc) ?? 9;
  // An island base with a factory (like Britain) is a staging point: no land route needed.
  const staging = !terr.land.length && s.factory[loc];
  let v = 10 - 3 * Math.min(f, 6) - (staging ? 1.5 : goalPull(ctx, g, loc) * 0.5);
  // Reinforcing an ally's threatened capital or a key territory.
  if (ctx.skill.alliance !== 'none' && keyTerritories(ctx, true).has(loc)) {
    const h = holdChance(ctx, loc, teamAt(s, loc, ctx.me));
    v += (1 - h.hold) * 8;
  }
  // Endgame: troops gather on the coasts the assault on the last capital sails from.
  if (stagingLands(ctx).has(loc)) v += 15;
  return v;
}

function ferry(ctx: Ctx, g: Geo) {
  const s = ctx.state;
  escortCache.clear();
  const map = getMap();
  for (const tr of unitsOf(s, ctx.me)) {
    if (tr.t !== 'transport' || ctx.used.has(tr.id) || cannotMove(s, tr) || tr.combatMoved) continue;
    if (tr.unloaded) continue;
    let cargo = cargoOf(s, tr.id);
    let reach = new Map(destinations(s, [tr.id]));
    reach.set(tr.loc, []);
    // Empty: pick up troops here or in a zone within reach (then sail on with what is left).
    if (!cargo.length) {
      let plan: { z: string; load: Unit[]; v: number } | null = null;
      for (const z of reach.keys()) {
        if (blockingShips(s, z, ctx.me).length) continue;
        const load = pickCargo(ctx, g, z, []);
        if (!load.length) continue;
        const v = load.length * 10 - (z === tr.loc ? 0 : seaDist(tr.loc, z)) * 2 + transportSafety(ctx, z, tr) * 0.3;
        if (!plan || v > plan.v) plan = { z, load, v };
      }
      if (plan) {
        if (plan.z !== tr.loc) {
          moveEscorts(ctx, tr, plan.z);
          moveUnits(s, [tr.id], plan.z);
        }
        if (loadTransport(s, tr.id, plan.load.map((u) => u.id)).ok) {
          cargo = cargoOf(s, tr.id);
          for (const u of cargo) ctx.used.add(u.id);
        }
        reach = new Map(s.units[tr.id].moveLeft > 0 ? destinations(s, [tr.id]) : []);
        reach.set(tr.loc, []);
      }
    }
    if (cargo.length) {
      // Best friendly coast we can reach and unload on.
      const originV = Math.max(...cargoOrigins(cargo).map((o) => dropValue(ctx, g, o)), -5);
      let best: { z: string; land: string; v: number } | null = null;
      for (const z of reach.keys()) {
        if (blockingShips(s, z, ctx.me).length) continue;
        const coast = (map.locations[z] as { coast: string[] }).coast;
        const safe = transportSafety(ctx, z, tr);
        for (const c of coast) {
          // Not onto another coast the troops would only have to be shipped from again
          // (an island base such as Britain is fine: it is where invasions sail from).
          if (reshipCoast(ctx, g, c)) continue;
          const v = dropValue(ctx, g, c) + safe;
          if (v > originV + 1 && (!best || v > best.v)) best = { z, land: c, v };
        }
      }
      if (best) {
        if (best.z !== tr.loc) {
          moveEscorts(ctx, tr, best.z);
          moveUnits(s, [tr.id], best.z);
        }
        unloadTransport(s, tr.id, best.land);
        ctx.used.add(tr.id);
        continue;
      }
      // Otherwise sail loaded towards the best place to land them (next turn).
      const targets = bestDropZones(ctx, g);
      sailToward(ctx, tr, reach, (z) => -minSea(z, targets) * 4);
      continue;
    }
    // Empty: head for troops waiting on a coast.
    const pickups = pickupZones(ctx, g, tr);
    sailToward(ctx, tr, reach, (z) => {
      let v = -Infinity;
      for (const [pz, w] of pickups) v = Math.max(v, w - seaDist(z, pz) * 3);
      return v === -Infinity ? 0 : v;
    });
  }
  invalidate(ctx);
}

function bestDropZones(ctx: Ctx, g: Geo): Set<string> {
  const s = ctx.state;
  const drops = getMap()
    .territories.filter((t) => t.seas.length && allied(s.owner[t.id], ctx.me))
    .map((t) => ({ t, v: dropValue(ctx, g, t.id) }))
    .filter((x) => x.v > -Infinity)
    .sort((a, b) => b.v - a.v)
    .slice(0, 2);
  const out = new Set(drops.flatMap((d) => d.t.seas));
  const assault = assaultZones(ctx);
  for (const z of assault) out.add(z);
  // Endgame: loaded transports head for the staging coasts (failing that, the fleet's rally point).
  const staged = stagingLands(ctx);
  if (staged.size) {
    const zones = new Set<string>(assault);
    for (const l of staged) for (const z of (getMap().locations[l] as { seas: string[] }).seas) zones.add(z);
    return zones;
  }
  if (ctx.endgame && !assault.length) {
    const r = rallyZone(ctx);
    if (r) return new Set([r]);
  }
  return out;
}

/**
 * Endgame rally point: a sea zone two or three steps from the last enemy capital's coast,
 * as far as possible from the enemy fleet and as close as possible to our ships.
 */
export function rallyZone(ctx: Ctx): string | undefined {
  if (!ctx.endgame) return undefined;
  const s = ctx.state;
  const map = getMap();
  const coast = (map.locations[ctx.endgame] as { seas?: string[] }).seas ?? [];
  if (!coast.length) return undefined;
  const ours = Object.values(s.units).filter((u) => allied(u.owner, ctx.me) && isWarship(u.t) && u.t !== 'transport' && isSea(map, u.loc));
  const enemyFleet = Object.values(s.units).filter((u) => hostile(u.owner, ctx.me) && isWarship(u.t));
  let best: { z: string; v: number } | undefined;
  for (const z of map.seas) {
    const d = Math.min(...coast.map((c) => seaDist(z.id, c)));
    if (d < 2 || d > 3) continue;
    const danger = listValue(enemyFleet.filter((u) => seaDist(u.loc, z.id) <= 1));
    const gather = ours.reduce((n, u) => n + Math.min(8, seaDist(u.loc, z.id)) * UNITS[u.t].cost, 0) / Math.max(1, listValue(ours));
    const v = -danger * 0.5 - gather * 6 - d;
    if (!best || v > best.v) best = { z: z.id, v };
  }
  return best?.z;
}

/**
 * Sea zones next to an enemy capital we can strike from by sea, where our navy (with allies')
 * is stronger than the enemy fleet guarding it. Loaded transports wait there for the assault.
 */
function assaultZones(ctx: Ctx): string[] {
  if (!ctx.skill.amphibious || !ctx.skill.navalPlanning) return [];
  const s = ctx.state;
  const out: string[] = [];
  const capsLeft = ctx.enemies.filter((e) => hostile(s.owner[capitalOf(e)], ctx.me)).length;
  for (const e of ctx.enemies) {
    const cap = capitalOf(e);
    if (!hostile(s.owner[cap], ctx.me)) continue;
    const coast = (getMap().locations[cap] as { seas?: string[] }).seas ?? [];
    if (!coast.length) continue;
    const guard = Object.values(s.units).filter((u) => hostile(u.owner, ctx.me) && isWarship(u.t) && coast.some((z) => seaDist(u.loc, z) <= 3));
    // Only ships close enough to matter; the last enemy capital may draw ships from further away.
    const range = capsLeft === 1 ? 10 : 5;
    const ours = Object.values(s.units).filter(
      (u) => allied(u.owner, ctx.me) && isWarship(u.t) && u.t !== 'transport' && coast.some((z) => seaDist(u.loc, z) <= range),
    );
    if (listValue(ours) < listValue(guard) * 1.6 + 10) continue;
    out.push(...coast);
  }
  return out;
}

function minSea(z: string, set: Set<string>) {
  let d = 9;
  for (const x of set) d = Math.min(d, seaDist(z, x));
  return d;
}

function reshipCoast(ctx: Ctx, g: Geo, loc: string): boolean {
  const t = getMap().locations[loc] as { land: string[] };
  if (!t.land.length && ctx.state.factory[loc]) return false;
  if (stagingLands(ctx).has(loc)) return false;
  return (g.landFront.get(loc) ?? 9) >= 3;
}

function cargoOrigins(cargo: Unit[]): string[] {
  return cargo.map((c) => c.cameFrom ?? c.loc).filter((l) => getMap().locations[l]?.kind === 'land');
}

const ESCORTS = new Set(['battleship', 'cruiser', 'destroyer']);

/** Our surface warships (not yet moved) that could reach `z` this turn to guard a transport there. */
function escortsFor(ctx: Ctx, tr: Unit, z: string): Unit[] {
  if (!ctx.skill.navalPlanning) return [];
  const s = ctx.state;
  let list = escortCache.get('all');
  if (!list || list.ver !== s) {
    list = {
      ver: s,
      units: unitsOf(s, ctx.me)
        .filter((u) => ESCORTS.has(u.t) && !cannotMove(s, u) && !u.combatMoved && !ctx.used.has(u.id))
        .map((u) => ({ u, reach: new Set([u.loc, ...destinations(s, [u.id]).keys()]) })),
    };
    escortCache.set('all', list);
  }
  return list.units.filter((e) => !ctx.used.has(e.u.id) && e.u.loc !== z && e.reach.has(z) && s.units[e.u.id]).map((e) => e.u);
}
const escortCache = new Map<string, { ver: object; units: { u: Unit; reach: Set<string> }[] }>();

/** Move the escorts along with the transport (only when they make the stop safer). */
function moveEscorts(ctx: Ctx, tr: Unit, z: string) {
  const esc = escortsFor(ctx, tr, z).sort((a, b) => UNITS[b.t].defense * UNITS[b.t].hp - UNITS[a.t].defense * UNITS[a.t].hp);
  if (!esc.length) return;
  let v = transportSafety(ctx, z, tr, []);
  if (v > -2) return;
  // Send the fewest ships that make the stop safe (strongest first).
  const chosen: Unit[] = [];
  for (const u of esc) {
    chosen.push(u);
    const nv = transportSafety(ctx, z, tr, chosen);
    if (nv <= v + 0.3 && chosen.length > 1) {
      chosen.pop();
      continue;
    }
    v = nv;
    if (v > -2) break;
  }
  for (const u of chosen) if (moveUnits(ctx.state, [u.id], z).ok) ctx.used.add(u.id);
}

/**
 * After the transports have moved: make every zone holding our transports safe. Keep the
 * warships already there that are needed, bring in others that have not moved, and failing
 * that, move transports that still can to the safest zone in reach.
 */
function guardTransports(ctx: Ctx) {
  if (!ctx.skill.navalPlanning) return;
  const s = ctx.state;
  const GOAL = 0.8;
  const zones = new Set(unitsOf(s, ctx.me).filter((u) => u.t === 'transport' && isSea(getMap(), u.loc)).map((u) => u.loc));
  const byStrength = (a: Unit, b: Unit) => UNITS[b.t].defense * UNITS[b.t].hp - UNITS[a.t].defense * UNITS[a.t].hp;
  for (const z of zones) {
    let h = holdChance(ctx, z, teamAt(s, z, ctx.me)).hold;
    if (!holdChance(ctx, z, teamAt(s, z, ctx.me)).threat.length) continue;
    // Keep (strongest first) the warships already here that the transports need.
    const present = unitsOf(s, ctx.me).filter((u) => u.loc === z && isWarship(u.t) && u.t !== 'transport' && !ctx.used.has(u.id)).sort(byStrength);
    const others = teamAt(s, z, ctx.me).filter((u) => !present.includes(u));
    const kept: Unit[] = [];
    for (const u of present) {
      if (holdChance(ctx, z, [...others, ...kept]).hold >= GOAL) break;
      kept.push(u);
      ctx.used.add(u.id);
    }
    h = holdChance(ctx, z, teamAt(s, z, ctx.me)).hold;
    if (h >= GOAL) continue;
    // Bring in warships that have not moved, if together they make the zone safe enough.
    const helpers = unitsOf(s, ctx.me)
      .filter((u) => isWarship(u.t) && u.t !== 'transport' && u.loc !== z && !ctx.used.has(u.id) && !cannotMove(s, u) && destinations(s, [u.id]).has(z))
      .sort(byStrength);
    const chosen: Unit[] = [];
    for (const u of helpers) {
      if (holdChance(ctx, z, [...teamAt(s, z, ctx.me), ...chosen]).hold >= GOAL) break;
      chosen.push(u);
    }
    const withHelp = holdChance(ctx, z, [...teamAt(s, z, ctx.me), ...chosen]).hold;
    if (chosen.length && withHelp >= Math.max(0.6, h + 0.2)) {
      for (const u of chosen) if (moveUnits(s, [u.id], z).ok) ctx.used.add(u.id);
      continue;
    }
    // Still exposed: transports that can still move go to the safest zone in reach.
    for (const tr of unitsOf(s, ctx.me).filter((u) => u.t === 'transport' && u.loc === z && !cannotMove(s, u) && !u.unloaded && !u.combatMoved && u.moveLeft > 0)) {
      let best = { z, h: holdChance(ctx, z, teamAt(s, z, ctx.me)).hold };
      for (const d of destinations(s, [tr.id]).keys()) {
        if (blockingShips(s, d, ctx.me).length) continue;
        const hd = holdChance(ctx, d, [...teamAt(s, d, ctx.me), tr]).hold;
        if (hd > best.h + 0.2) best = { z: d, h: hd };
      }
      if (best.z !== z) moveUnits(s, [tr.id], best.z);
      ctx.used.add(tr.id);
    }
  }
  invalidate(ctx);
}

/** Penalty for leaving a transport where enemy ships or aircraft can sink it. */
function transportSafety(ctx: Ctx, z: string, tr: Unit, escorts: Unit[] = escortsFor(ctx, tr, z)): number {
  if (!ctx.skill.navalPlanning) return 0;
  const stack = [...teamAt(ctx.state, z, ctx.me).filter((u) => u.id !== tr.id && !escorts.includes(u)), ...escorts, tr];
  const h = holdChance(ctx, z, stack);
  // Losing a transport costs the ship and the next landings it would have made.
  return -(1 - h.hold) * 18;
}

function sailToward(ctx: Ctx, tr: Unit, reach: Map<string, string[]>, score: (z: string) => number) {
  const s = ctx.state;
  let best = { z: tr.loc, v: score(tr.loc) + transportSafety(ctx, tr.loc, tr) };
  for (const z of reach.keys()) {
    if (z === tr.loc) continue;
    const v = score(z) + transportSafety(ctx, z, tr);
    if (v > best.v + 0.01) best = { z, v };
  }
  if (best.z !== tr.loc) {
    moveEscorts(ctx, tr, best.z);
    moveUnits(s, [tr.id], best.z);
  }
  ctx.used.add(tr.id);
}

/** Land units on the coasts of a zone that are better used elsewhere by sea. */
function pickCargo(ctx: Ctx, g: Geo, zone: string, already: Unit[]): Unit[] {
  const s = ctx.state;
  const coast = (getMap().locations[zone] as { coast: string[] }).coast;
  const keys = keyTerritories(ctx, false);
  const staged = stagingLands(ctx);
  const out: Unit[] = [];
  const candidates = unitsOf(s, ctx.me)
    .filter(
      (u) =>
        isLandType(u.t) &&
        u.t !== 'aa' &&
        coast.includes(u.loc) &&
        !ctx.used.has(u.id) &&
        !cannotMove(s, u) &&
        // Endgame: troops already staged wait ashore for the assault.
        !staged.has(u.loc) &&
        // Only ship out troops from places far from the land front (or much closer to the goal by sea).
        shippable(ctx, g, u.loc),
    )
    .sort((a, b) => UNITS[b.t].attack - UNITS[a.t].attack);
  for (const u of candidates) {
    if (out.length + already.length >= 2) break;
    if (keys.has(u.loc)) {
      // Never strip a key territory below its goal.
      const left = teamAt(s, u.loc, ctx.me).filter((x) => x.id !== u.id && !out.includes(x));
      if (holdChance(ctx, u.loc, left).hold < keys.get(u.loc)!) continue;
    }
    if (fitsTransport([...already, ...out], [u])) out.push(u);
  }
  return out;
}

function pickupZones(ctx: Ctx, g: Geo, self?: Unit): Map<string, number> {
  const s = ctx.state;
  const out = new Map<string, number>();
  const staged = stagingLands(ctx);
  for (const u of unitsOf(s, ctx.me)) {
    if (!isLandType(u.t) || u.t === 'aa' || isSea(getMap(), u.loc) || staged.has(u.loc)) continue;
    if (!shippable(ctx, g, u.loc)) continue;
    const t = getMap().locations[u.loc];
    if (t.kind !== 'land') continue;
    for (const z of t.seas) out.set(z, (out.get(z) ?? 0) + 2);
  }
  // Factories produce more troops next turn.
  for (const t of getMap().territories) {
    if (s.factory[t.id] && s.owner[t.id] === ctx.me && shippable(ctx, g, t.id))
      for (const z of t.seas) out.set(z, (out.get(z) ?? 0) + 3);
  }
  // Endgame: empty transports also wait beside staged troops, enough to lift them all at once.
  if (staged.size) {
    for (const loc of staged) {
      const troops = unitsOf(s, ctx.me).filter((u) => u.loc === loc && isLandType(u.t) && u.t !== 'aa').length;
      if (!troops) continue;
      for (const z of (getMap().locations[loc] as { seas: string[] }).seas) {
        const lift = unitsOf(s, ctx.me).filter((u) => u.t === 'transport' && u.loc === z && u.id !== self?.id).length * 2;
        out.set(z, (out.get(z) ?? 0) + Math.max(0, troops - lift) * 2);
      }
    }
  }
  // Endgame: troops near the last enemy capital matter; those on the far side of the world hardly.
  if (ctx.endgame) {
    const coast = (getMap().locations[ctx.endgame] as { seas?: string[] }).seas ?? [];
    for (const [z, w] of out) {
      const d = Math.min(...coast.map((c) => seaDist(z, c)));
      out.set(z, d <= 6 ? w * 3 : w * 0.2);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Land: defend key territories, then advance
// ---------------------------------------------------------------------------

function landMovers(ctx: Ctx): Unit[] {
  const s = ctx.state;
  return unitsOf(s, ctx.me).filter(
    (u) => isLandType(u.t) && !ctx.used.has(u.id) && !cannotMove(s, u) && !isSea(getMap(), u.loc),
  );
}

function defendKeys(ctx: Ctx, g: Geo) {
  const s = ctx.state;
  const keys = keyTerritories(ctx, ctx.skill.alliance !== 'none');
  const order = [...keys.entries()].sort((a, b) => territoryValue(ctx, b[0], false) - territoryValue(ctx, a[0], false));
  for (const [loc, goal] of order) {
    let h = holdChance(ctx, loc, teamAt(s, loc, ctx.me));
    if (h.hold >= goal) {
      // Keep just enough here; the rest may go where they are needed.
      pinMinimal(ctx, loc, goal);
      continue;
    }
    // Bring in the closest units that are not themselves needed at a key territory.
    const movers = landMovers(ctx)
      .filter((u) => u.loc !== loc && !(keys.has(u.loc) && keyNeeds(ctx, u, keys)))
      .filter((u) => destinations(s, [u.id]).has(loc))
      .sort((a, b) => (UNITS[b.t].defense + 1) / UNITS[b.t].cost - (UNITS[a.t].defense + 1) / UNITS[a.t].cost);
    // Aircraft that could land here help too (they are placed later).
    const air = unitsOf(s, ctx.me).filter((u) => isAirType(u.t) && !cannotMove(s, u) && u.t === 'fighter' && destinations(s, [u.id]).has(loc));
    const here = teamAt(s, loc, ctx.me);
    const possible = holdChance(ctx, loc, [...here, ...movers, ...air]).hold;
    const isCapital = loc === capitalOf(ctx.me) || (getMap().locations[loc] as { capital?: boolean }).capital;
    // Give up only when it is truly hopeless; never the capital, and the doctrine's key lands only in extremis.
    const isCity = !!(getMap().locations[loc] as { city?: boolean }).city;
    const stubborn = isCity || ctx.doc.holdKey.includes(loc) || (ctx.me === 'uk' && loc === 'india');
    if (!isCapital && possible < (stubborn ? 0.08 : 0.2) && !worthStanding(ctx, loc, [...here, ...movers, ...air], stubborn ? 0.45 : 0.6)) {
      // A key city we cannot hold is still not handed over empty: the troops already there stay
      // if they make the enemy pay for it (and keep it from walking in with a token force).
      if (stubborn && s.factory[loc] && worthStanding(ctx, loc, here, 0.3)) pinMinimal(ctx, loc, 1);
      continue;
    }
    for (const u of movers) {
      if (h.hold >= goal) break;
      if (moveUnits(s, [u.id], loc).ok) {
        ctx.used.add(u.id);
        h = holdChance(ctx, loc, teamAt(s, loc, ctx.me));
      }
    }
    pinMinimal(ctx, loc, goal);
  }
  void g;
}

/** Mark the fewest of our land units at `loc` needed to reach the hold goal (all of them if it cannot be reached). */
function pinMinimal(ctx: Ctx, loc: string, goal: number) {
  const s = ctx.state;
  const all = teamAt(s, loc, ctx.me);
  const others = all.filter((u) => u.owner !== ctx.me || !isLandType(u.t) || ctx.used.has(u.id) || cannotMove(s, u));
  const mine = all
    .filter((u) => !others.includes(u))
    .sort((a, b) => (UNITS[b.t].defense + 1) / UNITS[b.t].cost - (UNITS[a.t].defense + 1) / UNITS[a.t].cost);
  const keep = [...others];
  // Grow in chunks for big stacks, then fine-tune.
  let i = 0;
  while (i < mine.length && holdChance(ctx, loc, keep).hold < goal) {
    const step = Math.max(1, Math.floor((mine.length - i) / 8));
    for (let k = 0; k < step && i < mine.length; k++, i++) {
      keep.push(mine[i]);
      ctx.used.add(mine[i].id);
    }
  }
  // AA guns stay.
  for (const u of mine) if (u.t === 'aa') ctx.used.add(u.id);
}

function keyNeeds(ctx: Ctx, u: Unit, keys: Map<string, number>): boolean {
  const left = teamAt(ctx.state, u.loc, ctx.me).filter((x) => x.id !== u.id);
  return holdChance(ctx, u.loc, left).hold < (keys.get(u.loc) ?? 0);
}

/**
 * Decide which front-line territories to hold and send enough defenders to
 * each. Territories that cannot be held are given up rather than fed.
 */
function holdFront(ctx: Ctx, g: Geo) {
  const s = ctx.state;
  const map = getMap();
  const myCap = capitalOf(ctx.me);
  const keys = keyTerritories(ctx, false);
  const goal = Math.max(0.55, ctx.skill.keyGoal - 0.1);
  const front = map.territories
    .filter((t) => s.owner[t.id] === ctx.me && (g.landFront.get(t.id) ?? 9) <= 1 && !keys.has(t.id))
    .map((t) => {
      let worth = territoryValue(ctx, t.id, false);
      if (landDist(s, t.id, myCap) <= 1) worth += 8;
      for (const k of keys.keys()) if (landDist(s, t.id, k) === 1) worth += 3;
      return { id: t.id, worth };
    })
    .sort((a, b) => b.worth - a.worth);
  for (const { id, worth } of front) {
    const stack = teamAt(s, id, ctx.me);
    let h = holdChance(ctx, id, stack).hold;
    if (h >= goal) {
      pinMinimal(ctx, id, goal);
      continue;
    }
    const movers = landMovers(ctx)
      .filter((u) => u.loc !== id && !keys.has(u.loc))
      .filter((u) => destinations(s, [u.id]).has(id))
      .sort((a, b) => (UNITS[b.t].defense + 1) / UNITS[b.t].cost - (UNITS[a.t].defense + 1) / UNITS[a.t].cost);
    // Would it hold with every unit that can reach it?
    const all = [...stack, ...movers];
    const best = holdChance(ctx, id, all).hold;
    const worthIt = best >= goal || (best >= 0.4 && worth >= 8) || (worth >= 4 && worthStanding(ctx, id, all, 0.8));
    if (!worthIt) continue; // give it up: units here are free to fall back
    const chosen: Unit[] = [];
    for (const u of movers) {
      if (h >= goal) break;
      chosen.push(u);
      h = holdChance(ctx, id, [...stack, ...chosen]).hold;
    }
    for (const u of chosen) if (moveUnits(s, [u.id], id).ok) ctx.used.add(u.id);
    pinMinimal(ctx, id, goal);
  }
}

function advance(ctx: Ctx, g: Geo) {
  const s = ctx.state;
  holdFront(ctx, g);
  // Remaining units: groups move together towards the front, to places they can hold.
  const groups = new Map<string, Unit[]>();
  for (const u of landMovers(ctx)) {
    if (u.t === 'aa') continue;
    const k = `${u.loc}|${u.t}|${u.moveLeft}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(u);
  }
  const order = [...groups.values()].sort((a, b) => (g.front.get(a[0].loc) ?? 9) - (g.front.get(b[0].loc) ?? 9));
  for (const grp of order) {
    const from = grp[0].loc;
    const dests = new Map(destinations(s, [grp[0].id]));
    dests.set(from, []);
    let best = { loc: from, v: -Infinity };
    for (const d of dests.keys()) {
      const v = spotValue(ctx, g, d, grp);
      if (v > best.v) best = { loc: d, v };
    }
    if (best.loc !== from) moveUnits(s, grp.map((u) => u.id), best.loc);
    for (const u of grp) ctx.used.add(u.id);
  }
}

/** Where a group of land units is most useful at the end of the turn. */
function spotValue(ctx: Ctx, g: Geo, loc: string, grp: Unit[]): number {
  const s = ctx.state;
  const front = g.front.get(loc) ?? 9;
  let v = (-Math.min(front, 8) * 2 - goalPull(ctx, g, loc) * 0.8) * grp.length;
  if ((g.landFront.get(loc) ?? 9) <= 1) {
    const stack = [...teamAt(s, loc, ctx.me).filter((x) => !grp.includes(x)), ...grp];
    const h = holdChance(ctx, loc, stack).hold;
    // Standing where we will be destroyed for little is bad.
    v -= (1 - h) * listValue(grp) * (ctx.skill.counterAttacks ? 0.9 : 0.3);
  }
  // Troops waiting for ships wait where ships call: by our factories or our transports.
  if (g.bySea && TEAM[ctx.me] === 'allies' && shippable(ctx, g, loc)) {
    const t = getMap().locations[loc] as { seas?: string[] };
    const ships = (t.seas ?? []).some((z) => unitsOf(s, ctx.me).some((u) => u.t === 'transport' && u.loc === z));
    if ((s.factory[loc] && s.owner[loc] === ctx.me) || ships) v += 3 * grp.length;
  }
  if (grp[0].loc === loc) v += 0.3; // inertia
  return v;
}

// ---------------------------------------------------------------------------
// Aircraft
// ---------------------------------------------------------------------------

function landAircraft(ctx: Ctx, g: Geo) {
  const s = ctx.state;
  const keys = keyTerritories(ctx, ctx.skill.alliance !== 'none');
  const air = unitsOf(s, ctx.me)
    .filter((u) => isAirType(u.t) && !cannotMove(s, u))
    .sort((a, b) => a.moveLeft - b.moveLeft);
  for (const u of air) {
    const dests = new Map(destinations(s, [u.id]));
    const canStay = airfield(s, u.loc, u.owner) || (u.t === 'fighter' && carrierSpace(s, u.loc, u.owner) >= 0 && isSea(getMap(), u.loc) && carrierSpace(s, u.loc, u.owner) + 1 > 0 && hasCarrier(ctx, u.loc));
    if (canStay) dests.set(u.loc, []);
    if (!dests.size) continue;
    let best = { loc: '', v: -Infinity };
    for (const d of dests.keys()) {
      const v = airSpot(ctx, g, d, u, keys);
      if (v > best.v) best = { loc: d, v };
    }
    if (best.loc && best.loc !== u.loc) moveUnits(s, [u.id], best.loc);
  }
}

function hasCarrier(ctx: Ctx, z: string): boolean {
  return Object.values(ctx.state.units).some((c) => c.loc === z && c.t === 'carrier' && allied(c.owner, ctx.me));
}

function airSpot(ctx: Ctx, g: Geo, loc: string, u: Unit, keys: Map<string, number>): number {
  const s = ctx.state;
  const sea = isSea(getMap(), loc);
  const stack = teamAt(s, loc, ctx.me).filter((x) => x.id !== u.id);
  const withMe = [...stack, u];
  const h = holdChance(ctx, loc, withMe).hold;
  let v = -(1 - h) * UNITS[u.t].cost * 2;
  // Defending a key territory that needs it.
  if (keys.has(loc)) {
    const before = holdChance(ctx, loc, stack).hold;
    v += Math.max(0, h - before) * territoryValue(ctx, loc, false) * 2;
  }
  if (sea) {
    // Fighters on carriers protect the fleet; only worth it next to our warships.
    v += teamAt(s, loc, ctx.me).some((x) => isWarship(x.t)) ? 3 : -2;
  } else {
    // Close to the action, but not where the aircraft would be wasted.
    const f = g.landFront.get(loc) ?? 9;
    const sf = g.front.get(loc) ?? 9;
    v -= Math.min(f, sf) * 1.2;
    v -= goalPull(ctx, g, loc) * 0.3;
    // Endgame: base within striking range of the last enemy capital (there and back).
    if (ctx.endgame) v -= Math.max(0, airDist(loc, ctx.endgame) - (u.t === 'bomber' ? 3 : 2)) * 3;
  }
  if (u.loc === loc) v += 1;
  return v;
}

/** Fighters with nowhere to land: bring a carrier to them if one is free. */
function rescueAircraft(ctx: Ctx) {
  const s = ctx.state;
  for (const f of strandedAircraft(s)) {
    if (f.t !== 'fighter' || !s.units[f.id]) continue;
    const reach = destinations(s, [f.id]);
    for (const c of unitsOf(s, ctx.me)) {
      if (c.t !== 'carrier' || cannotMove(s, c)) continue;
      const cd = destinations(s, [c.id]);
      const meet = [...cd.keys()].find((z) => reach.has(z) || z === f.loc);
      if (meet && carrierSpace(s, c.loc, ctx.me) >= 0 && moveUnits(s, [c.id], meet).ok) {
        if (f.loc !== meet) moveUnits(s, [f.id], meet);
        break;
      }
    }
  }
  void odds;
}
