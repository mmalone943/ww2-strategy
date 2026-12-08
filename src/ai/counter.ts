import { getMap, isSea } from '../engine/map/graph';
import { cannotMove, destinations, moveUnits } from '../engine/movement';
import { allied, hostile, type Power } from '../engine/powers';
import { type Unit } from '../engine/state';
import { UNITS, type UnitType } from '../engine/units';
import type { BattleUnit } from '../engine/combat';
import {
  airDist,
  holdChance,
  invalidate,
  isAirType,
  isLandType,
  keyTerritories,
  landDist,
  odds,
  teamAt,
  territoryValue,
  unitsOf,
  worthStanding,
  type Ctx,
} from './analysis';

/**
 * Counter-offensive staging (non-combat). A land power facing a big enemy push
 * concentrates its free troops next to where the enemy army will stand next turn
 * (a territory of ours it is about to take, or the stack sitting next to us), so
 * that next turn the whole army can strike it together instead of retreating
 * piecemeal. Staging spots must be safe enough to stand on.
 */
export function stageCounterOffensive(ctx: Ctx) {
  if (!ctx.skill.counterAttacks || !ctx.doc.counterOffensive) return;
  const s = ctx.state;
  const map = getMap();
  const keys = keyTerritories(ctx, false);
  for (let round = 0; round < 2; round++) {
    invalidate(ctx);
    const movers = unitsOf(s, ctx.me).filter((u) => isLandType(u.t) && u.t !== 'aa' && !ctx.used.has(u.id) && !cannotMove(s, u) && !isSea(map, u.loc));
    if (movers.length < 4) return;
    let best: { x: string; score: number; moves: Map<Unit, string>; note: string } | undefined;
    for (const c of candidates(ctx)) {
      const plan = planFor(ctx, c.x, c.enemy, c.power, movers, keys);
      if (!plan) continue;
      const score = plan.score + c.bonus;
      if (score > 0 && (!best || score > best.score)) best = { x: c.x, score, moves: plan.moves, note: plan.note };
    }
    if (!best) return;
    let moved = 0;
    for (const [u, spot] of best.moves) {
      if (u.loc !== spot && !moveUnits(s, [u.id], spot).ok) continue;
      ctx.used.add(u.id);
      moved++;
    }
    if (moved) ctx.notes.push(best.note);
  }
}

interface Candidate {
  x: string;
  /** The enemy force expected at x when we strike next turn. */
  enemy: BattleUnit[];
  power: Power;
  bonus: number;
}

/** Where the enemy army will be: our land it will probably take, and its stacks next to us. */
function candidates(ctx: Ctx): Candidate[] {
  const s = ctx.state;
  const map = getMap();
  const out: Candidate[] = [];
  for (const t of map.territories) {
    const o = s.owner[t.id];
    if (o === ctx.me) {
      // Ours, about to fall: the attackers' land survivors will stand here.
      const here = teamAt(s, t.id, ctx.me);
      const h = holdChance(ctx, t.id, here);
      if (h.hold > 0.4 || !h.enemy) continue;
      const land = h.threat.filter((u) => isLandType(u.t));
      if (land.length < 3) continue;
      const o2 = odds(ctx, 'land', h.threat, here, h.enemy, ctx.me);
      out.push({ x: t.id, enemy: survivors(land, o2.attackerLoss), power: h.enemy, bonus: territoryValue(ctx, t.id, false) * 0.5 });
    } else if (o !== 'neutral' && hostile(o, ctx.me)) {
      const enemy = Object.values(s.units).filter((u) => u.loc === t.id && hostile(u.owner, ctx.me) && isLandType(u.t) && u.t !== 'factory');
      if (enemy.length < 3) continue;
      if (!t.land.some((n) => s.owner[n] === ctx.me)) continue;
      out.push({ x: t.id, enemy: enemy.map((u) => ({ t: u.t, hp: UNITS[u.t].hp })), power: enemy[0].owner, bonus: territoryValue(ctx, t.id) * 0.5 });
    }
  }
  return out;
}

/** The cheapest units fall first: what is left of `units` after losing `loss` worth of them. */
function survivors(units: BattleUnit[], loss: number): BattleUnit[] {
  const sorted = [...units].sort((a, b) => UNITS[a.t].cost - UNITS[b.t].cost);
  let left = loss;
  const out: BattleUnit[] = [];
  for (const u of sorted) {
    if (left >= UNITS[u.t].cost * 0.7) left -= UNITS[u.t].cost;
    else out.push(u);
  }
  return out;
}

const strikeRange = (t: UnitType) => UNITS[t].move;

function planFor(ctx: Ctx, x: string, enemy: BattleUnit[], power: Power, movers: Unit[], keys: Map<string, number>) {
  const s = ctx.state;
  if (!enemy.length) return null;
  // Staging spots: our (or allied) land within one move of x, not x itself.
  const spotOk = (loc: string) => loc !== x && !isSea(getMap(), loc) && allied(s.owner[loc], ctx.me) && s.owner[loc] !== 'neutral';
  const moves = new Map<Unit, string>();
  const reach = new Map<Unit, string[]>();
  for (const u of movers) {
    const r = strikeRange(u.t);
    // Troops guarding a key territory (a factory, a city, a doctrine key) may join only by staying put.
    const pinned = keys.has(u.loc) || !!(getMap().locations[u.loc] as { city?: string }).city;
    const opts = (pinned ? [u.loc] : [u.loc, ...destinations(s, [u.id]).keys()]).filter((d) => spotOk(d) && landDist(s, d, x) <= r);
    if (opts.length) reach.set(u, opts);
  }
  if (reach.size < 3) return null;
  // Concentrate: each unit goes to the spot that most of the others can also reach (fewer, bigger stacks).
  const pop = new Map<string, number>();
  for (const opts of reach.values()) for (const d of opts) pop.set(d, (pop.get(d) ?? 0) + 1);
  for (const [u, opts] of reach) {
    const spot = opts.includes(u.loc) && (pop.get(u.loc) ?? 0) >= Math.max(...opts.map((d) => pop.get(d) ?? 0)) * 0.6
      ? u.loc
      : opts.sort((a, b) => (pop.get(b) ?? 0) - (pop.get(a) ?? 0))[0];
    moves.set(u, spot);
  }
  // Every staging stack must be safe enough to stand on (or make the enemy pay for it).
  for (let pass = 0; pass < 3; pass++) {
    const bySpot = new Map<string, Unit[]>();
    for (const [u, spot] of moves) (bySpot.get(spot) ?? bySpot.set(spot, []).get(spot)!).push(u);
    let dropped = false;
    for (const [spot, us] of bySpot) {
      const stack = [...teamAt(s, spot, ctx.me).filter((u) => !moves.has(u) || moves.get(u) === spot), ...us.filter((u) => u.loc !== spot)];
      const h = holdChance(ctx, spot, stack).hold;
      if (h >= 0.5 || worthStanding(ctx, spot, stack, 0.9)) continue;
      for (const u of us) moves.delete(u);
      dropped = true;
    }
    if (!dropped) break;
  }
  if (moves.size < 3) return null;
  // Next turn's strike: the staged army, garrisons already next door, and aircraft in range.
  const force: BattleUnit[] = [...moves.keys()].map((u) => ({ t: u.t, hp: UNITS[u.t].hp }));
  for (const u of unitsOf(s, ctx.me)) {
    if (moves.has(u) || isSea(getMap(), u.loc)) continue;
    if (isAirType(u.t) && airDist(u.loc, x) <= (u.t === 'bomber' ? 3 : 2)) force.push({ t: u.t, hp: UNITS[u.t].hp });
    else if (isLandType(u.t) && u.t !== 'aa' && ctx.used.has(u.id) && !keys.has(u.loc) && landDist(s, u.loc, x) <= strikeRange(u.t)) force.push({ t: u.t, hp: UNITS[u.t].hp });
  }
  const o = odds(ctx, 'land', force, enemy, ctx.me, power);
  if (o.capture < 0.6 || o.defenderLoss < o.attackerLoss * 0.9) return null;
  const score = o.capture * territoryValue(ctx, x) + o.defenderLoss * ctx.attrition - o.attackerLoss;
  const name = getMap().locations[x].name;
  return { moves, score, note: `Massing ${moves.size} units for a counter-attack on ${name} (${Math.round(o.capture * 100)}% next turn)` };
}
