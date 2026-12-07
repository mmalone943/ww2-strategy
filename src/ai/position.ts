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
  /** Powers that ship armies overseas also count sea routes towards goals. */
  bySea: boolean;
  /** Cache: territory -> turns to reach each goal's coast by sea (coastal territories only). */
  seaCache: Map<string, number[]>;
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
  const bySea = ctx.skill.amphibious && (ctx.me === 'uk' || ctx.me === 'usa' || ctx.me === 'japan');
  return { landFront, front, enemyCoastZones, goals: goals(ctx), bySea, seaCache: new Map() };
}

/** Main objectives: enemy capitals and doctrine targets still in enemy hands. */
function goals(ctx: Ctx): { loc: string; w: number }[] {
  const s = ctx.state;
  const out: { loc: string; w: number }[] = [];
  const cap = capitalOf(ctx.me);
  // Europe-first: weight the war against Germany over the war against Japan.
  const ef = ctx.doc.europeFirst;
  const theatre = (owner: string) => (ef === undefined ? 1 : owner === 'germany' ? ef / 0.5 : owner === 'japan' ? (1 - ef) / 0.5 : 1);
  for (const e of ctx.enemies) {
    const cap = capitalOf(e);
    if (hostile(s.owner[cap], ctx.me)) out.push({ loc: cap, w: 3 * (ctx.doc.targetBias[e] ?? 1) * theatre(e) });
  }
  for (const [k, v] of Object.entries(ctx.doc.targetBias)) {
    const o = s.owner[k];
    if (getMap().locations[k]?.kind === 'land' && hostile(o, ctx.me) && v >= 3) out.push({ loc: k, w: (v / 3) * theatre(o) });
  }
  // Endgame against an island capital: march on the staging coasts troops will sail from.
  const bySea = ctx.skill.amphibious && (ctx.me === 'uk' || ctx.me === 'usa' || ctx.me === 'japan');
  if (ctx.endgame && bySea && landDist(s, cap, ctx.endgame) === Infinity) for (const st of stagingLands(ctx)) out.push({ loc: st, w: 3 });
  // A power that cannot reach any goal over land (say the last enemy capital is an island)
  // and does not ship armies would otherwise stand still: aim at enemy land it can reach.
  const home = allied(s.owner[cap], ctx.me) ? cap : undefined;
  if (!bySea && home && !out.some((g) => landDist(s, home, g.loc) < Infinity)) {
    for (const t of getMap().territories) {
      const o = s.owner[t.id];
      if (o === 'neutral' || !hostile(o, ctx.me) || landDist(s, home, t.id) === Infinity) continue;
      if (t.city) out.push({ loc: t.id, w: 2 });
      else if (t.income >= 2) out.push({ loc: t.id, w: 0.7 });
    }
  }
  return out;
}

const stagingCache = new WeakMap<object, { key: string; set: Set<string> }>();

/**
 * Endgame: friendly coastal land from which a transport can load troops and reach the last
 * enemy capital's coast in the same turn (one sea zone away, or two if there is nothing closer).
 */
export function stagingLands(ctx: Ctx): Set<string> {
  const s = ctx.state;
  if (!ctx.endgame) return new Set();
  const key = ctx.me + ':' + Object.entries(s.owner).filter(([, o]) => allied(o, ctx.me)).length;
  const hit = stagingCache.get(s);
  if (hit && hit.key === key) return hit.set;
  const coast = (getMap().locations[ctx.endgame] as Territory).seas ?? [];
  const pick = (r: number) =>
    new Set(
      getMap()
        .territories.filter((t) => t.id !== ctx.endgame && allied(s.owner[t.id], ctx.me) && t.seas.some((z) => coast.some((c) => seaDist(z, c) <= r)))
        .map((t) => t.id),
    );
  let set = coast.length ? pick(1) : new Set<string>();
  if (coast.length && !set.size) set = pick(2);
  stagingCache.set(s, { key, set });
  return set;
}

/** Distance from a territory to the nearest goal, weighted (lower = closer to what matters). */
export function goalPull(ctx: Ctx, g: Geo, loc: string): number {
  if (!g.goals.length) return 0;
  let best = Infinity;
  const sea = g.bySea ? seaRoute(g, loc) : undefined;
  g.goals.forEach(({ loc: t, w }, i) => {
    let d = landDist(ctx.state, loc, t);
    if (sea) d = Math.min(d, sea[i]);
    if (d === Infinity) return;
    best = Math.min(best, d / Math.max(0.5, w));
  });
  // No land route to any goal (an island, or cut off by neutrals): as bad as far away.
  return best === Infinity ? 12 : best;
}

/** Weighted distance to the nearest goal over land only and by sea only. */
export function goalRoutes(ctx: Ctx, g: Geo, loc: string): { land: number; sea: number } {
  let land = Infinity;
  let sea = Infinity;
  const sr = g.bySea ? seaRoute(g, loc) : undefined;
  g.goals.forEach(({ loc: t, w }, i) => {
    const k = Math.max(0.5, w);
    land = Math.min(land, landDist(ctx.state, loc, t) / k);
    if (sr) sea = Math.min(sea, sr[i] / k);
  });
  return { land, sea };
}

/** Land units here are better used shipped overseas than marched (far from the land front, or the sea route is clearly shorter). */
export function shippable(ctx: Ctx, g: Geo, loc: string): boolean {
  const lf = g.landFront.get(loc) ?? 9;
  if (lf >= 3) return true;
  if (lf <= 1 || !g.bySea) return false;
  const r = goalRoutes(ctx, g, loc);
  return r.sea + 1 < r.land;
}

/**
 * Turns to reach each goal by ship from `loc`: walk to a coast (0 or 1 step), sail
 * (about two zones a turn), land next to or on the goal, plus a turn for the landing.
 */
function seaRoute(g: Geo, loc: string): number[] {
  const hit = g.seaCache.get(loc);
  if (hit) return hit;
  const map = getMap();
  const own = (map.locations[loc] as Territory).seas ?? [];
  const starts: { z: string; extra: number }[] = own.map((z) => ({ z, extra: 0 }));
  if (!own.length) for (const n of (map.locations[loc] as Territory).land ?? []) for (const z of (map.locations[n] as Territory).seas ?? []) starts.push({ z, extra: 1 });
  const out = g.goals.map(({ loc: goal }) => {
    const gt = map.locations[goal] as Territory;
    const targets: { z: string; extra: number }[] = (gt.seas ?? []).map((z) => ({ z, extra: 0 }));
    for (const n of gt.land ?? []) for (const z of (map.locations[n] as Territory).seas ?? []) targets.push({ z, extra: 1 });
    let best = Infinity;
    for (const a of starts) for (const b of targets) {
      const sd = seaDist(a.z, b.z);
      if (sd === Infinity) continue;
      best = Math.min(best, a.extra + b.extra + 2 + Math.ceil(sd / 2));
    }
    return best;
  });
  g.seaCache.set(loc, out);
  return out;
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
