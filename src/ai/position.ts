import { getMap, isSea, type Territory } from '../engine/map/graph';
import { allied, hostile, type Power } from '../engine/powers';
import { capitalOf } from '../engine/state';
import { coastOf, landDist, seaDist, type Ctx } from './analysis';

/**
 * Positional measures shared by movement, purchase and placement.
 * "Strategic distance" says how many turns a unit standing somewhere needs
 * to reach the enemy, counting a sea crossing as one step from a coast.
 */
export interface Geo {
  /** Land distance to the nearest enemy-held territory. */
  landFront: Map<string, number>;
  /** Strategic distance (land or by sea) to the nearest enemy-held territory. */
  front: Map<string, number>;
  /** Sea zones next to enemy-held land. */
  enemyCoastZones: Set<string>;
  /** Places this power wants to drive towards, with weights. */
  goals: { loc: string; w: number }[];
}

export function geo(ctx: Ctx): Geo {
  const s = ctx.state;
  const map = getMap();
  const enemyLand = map.territories.filter((t) => s.owner[t.id] !== 'neutral' && hostile(s.owner[t.id], ctx.me)).map((t) => t.id);
  const enemyCoastZones = new Set<string>();
  for (const e of enemyLand) for (const z of coastOf(e)) enemyCoastZones.add(z);

  const landFront = new Map<string, number>();
  const front = new Map<string, number>();
  for (const t of map.territories) {
    let d = Infinity;
    for (const e of enemyLand) d = Math.min(d, landDist(s, t.id, e));
    landFront.set(t.id, d);
    let sd = Infinity;
    for (const z of t.seas) for (const ez of enemyCoastZones) sd = Math.min(sd, seaDist(z, ez));
    front.set(t.id, Math.min(d, sd + 1.5));
  }
  return { landFront, front, enemyCoastZones, goals: goals(ctx) };
}

/** Main objectives: enemy capitals and doctrine targets still in enemy hands. */
function goals(ctx: Ctx): { loc: string; w: number }[] {
  const s = ctx.state;
  const out: { loc: string; w: number }[] = [];
  for (const e of ctx.enemies) {
    const cap = capitalOf(e);
    if (hostile(s.owner[cap], ctx.me)) out.push({ loc: cap, w: 3 * (ctx.doc.targetBias[e] ?? 1) });
  }
  for (const [k, v] of Object.entries(ctx.doc.targetBias)) {
    if (getMap().locations[k]?.kind === 'land' && hostile(s.owner[k], ctx.me) && v >= 3) out.push({ loc: k, w: v / 3 });
  }
  return out;
}

/** Distance from a territory to the nearest goal, weighted (lower = closer to what matters). */
export function goalPull(ctx: Ctx, g: Geo, loc: string): number {
  if (!g.goals.length) return 0;
  let best = Infinity;
  for (const { loc: t, w } of g.goals) {
    const d = landDist(ctx.state, loc, t);
    if (d === Infinity) continue;
    best = Math.min(best, d / Math.max(0.5, w));
  }
  // No land route to any goal (an island, or cut off by neutrals): as bad as far away.
  return best === Infinity ? 12 : best;
}

/** Friendly territory a unit can land in (no enemies). */
export function friendlyLand(ctx: Ctx, loc: string, p: Power = ctx.me): boolean {
  const l = getMap().locations[loc];
  return l.kind === 'land' && allied(ctx.state.owner[loc], p);
}

export const isIsland = (loc: string) => {
  const l = getMap().locations[loc];
  return l.kind === 'land' && (l as Territory).land.length === 0;
};

export { isSea };
