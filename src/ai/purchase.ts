import { getMap, isSea, type Territory } from '../engine/map/graph';
import { hostile } from '../engine/powers';
import { blockingShips, capitalOf, income, type GameState } from '../engine/state';
import { placementSites, placeUnit, setPurchase, unitCost, type Purchase } from '../engine/turn';
import { UNITS, type UnitType } from '../engine/units';
import {
  airDist,
  isLandType,
  odds,
  holdChance,
  isAirType,
  isSeaType,
  isWarship,
  keyTerritories,
  landDist,
  seaDist,
  teamAt,
  unitsOf,
  type Ctx,
} from './analysis';
import { geo, shippable, type Geo } from './position';

const AMPHIBIOUS: Record<string, number> = { japan: 4, uk: 3, usa: 4, germany: 0, ussr: 0 };

interface Budget {
  cash: number;
  /** Remaining placement slots per factory. */
  slots: Map<string, number>;
  buy: Purchase;
  /** Where each bought land/air unit is meant to go (factory id). */
  intent: { t: UnitType; site: string }[];
  /** Money set aside for transports (and an escort) this turn. */
  liftReserve?: number;
  /** Factory slots kept from troops because the troops there could not sail; free for ships. */
  parked?: Map<string, number>;
}

function add(ctx: Ctx, b: Budget, t: UnitType, site?: string): boolean {
  const c = unitCost(ctx.state, ctx.me, t);
  if (c > b.cash) return false;
  if (t !== 'factory') {
    const where = site ?? pickSite(ctx, b, t);
    if (!where) return false;
    b.slots.set(where, (b.slots.get(where) ?? 0) - 1);
    b.intent.push({ t, site: where });
  }
  b.cash -= c;
  b.buy[t] = (b.buy[t] ?? 0) + 1;
  return true;
}

function pickSite(ctx: Ctx, b: Budget, t: UnitType): string | undefined {
  const s = ctx.state;
  let best: string | undefined;
  for (const [site, n] of b.slots) {
    if (n <= 0) continue;
    const terr = getMap().locations[site] as Territory;
    if (isSeaType(t) && !terr.seas.some((z) => !blockingShips(s, z, ctx.me).length)) continue;
    if (!best) best = site;
  }
  return best;
}

/** Choose and register this turn's purchase. */
export function purchase(ctx: Ctx) {
  const s = ctx.state;
  const g = geo(ctx);
  const sites = placementSites(s);
  const b: Budget = { cash: s.treasury[ctx.me], slots: new Map(sites), buy: {}, intent: [] };
  // Units carried over from earlier turns use up slots first.
  for (const [t, n] of Object.entries(s.purchased) as [UnitType, number][]) for (let i = 0; i < n; i++) {
    const site = pickSite(ctx, b, t);
    if (site) b.slots.set(site, b.slots.get(site)! - 1);
  }
  if (b.slots.size === 0) {
    setPurchase(s, {});
    return;
  }
  // The capital comes first; then money for sealift is set aside before other garrisons spend it.
  const first = (site: string) => site === capitalOf(ctx.me) || ctx.doc.holdKey.includes(site) || (ctx.me === 'uk' && site === 'india');
  // Sealift money comes off the top; the capital may only take it back when in real danger.
  let reserve = liftReserve(ctx, b);
  b.cash -= reserve;
  defenceBuys(ctx, b, first);
  const cap = capitalOf(ctx.me);
  if (reserve && s.owner[cap] === ctx.me && holdChance(ctx, cap, [...teamAt(s, cap, ctx.me), ...b.intent.filter((i) => i.site === cap).map((i) => ({ t: i.t, hp: UNITS[i.t].hp }))]).hold < 0.75) {
    b.cash += reserve;
    reserve = 0;
    defenceBuys(ctx, b, (site) => site === cap);
  }
  defenceBuys(ctx, b, (site) => !first(site));
  b.cash += reserve;
  b.liftReserve = reserve;
  factoryBuy(ctx, b, g);
  navalBuys(ctx, b, g);
  airBuys(ctx, b);
  landBuys(ctx, b, g);
  endgameLift(ctx, b, g);
  const err = setPurchase(s, b.buy);
  if (err) setPurchase(s, {});
  else intents.set(s, { key: `${ctx.me}:${s.round}`, intent: b.intent });
}

/** Where this turn's purchases were meant to go, for placement later in the turn. */
const intents = new WeakMap<GameState, { key: string; intent: { t: UnitType; site: string }[] }>();

// ---------------------------------------------------------------------------

/** Transports wanted beyond those we have, for powers that fight across the sea. */
function liftWanted(ctx: Ctx): number {
  const s = ctx.state;
  if (!ctx.skill.navalPlanning || !AMPHIBIOUS[ctx.me]) return 0;
  const have = unitsOf(s, ctx.me).filter((u) => u.t === 'transport').length + (s.purchased.transport ?? 0);
  let want = Math.round(AMPHIBIOUS[ctx.me] + income(s, ctx.me) / 25);
  // Endgame: enough lift to land an army bigger than the last capital's garrison.
  if (ctx.endgame) {
    const garrison = Object.values(s.units).filter((u) => u.loc === ctx.endgame && hostile(u.owner, ctx.me) && UNITS[u.t].domain === 'land').length;
    want = Math.max(want, Math.min(16, Math.ceil((garrison * 1.3) / 2)));
  }
  return Math.max(0, want - have);
}

function liftReserve(ctx: Ctx, b: Budget): number {
  const want = Math.min(ctx.endgame ? 4 : 2, liftWanted(ctx));
  if (!want) return 0;
  return Math.min(Math.floor(b.cash * 0.45), want * unitCost(ctx.state, ctx.me, 'transport') + 8);
}

function defenceBuys(ctx: Ctx, b: Budget, which: (site: string) => boolean = () => true) {
  const s = ctx.state;
  const keys = keyTerritories(ctx, false);
  const order = [...b.slots.keys()].filter(which).sort((a, b2) => (keys.get(b2) ?? 0) - (keys.get(a) ?? 0));
  for (const site of order) {
    const goal = keys.get(site);
    if (goal === undefined) continue;
    const here = teamAt(s, site, ctx.me);
    // For the two-turn forecast, units next door can also come to help.
    const nearby = unitsOf(s, ctx.me).filter(
      (u) => u.loc !== site && ((isLandType(u.t) && u.t !== 'aa' && landDist(s, u.loc, site) === 1 && !keys.has(u.loc)) || (u.t === 'fighter' && airDist(u.loc, site) <= 3)),
    );
    const extra: { t: UnitType; hp: number }[] = [];
    // Small factories in exposed key places (India) cannot build their way out of trouble in one turn:
    // look two turns ahead there. Big factories respond when the threat actually appears.
    const stubbornKey = ctx.doc.holdKey.includes(site) || (ctx.me === 'uk' && site === 'india');
    const forecast = ctx.skill.counterAttacks && stubbornKey && (getMap().locations[site] as Territory).income <= 5;
    // Next turn's threat, and the build-up two turns out (at a lower bar).
    const holdNow = () => Math.min(
      holdChance(ctx, site, [...here, ...extra]).hold,
      forecast ? holdChance(ctx, site, [...here, ...nearby, ...extra], { horizon: 2 }).hold + 0.15 : 1,
    );
    let h = holdNow();
    if (h >= goal) continue;
    const isCapital = (getMap().locations[site] as Territory).capital;
    // Infantry is the cheapest defence; add until the goal is met or slots run out.
    const before = b.cash;
    while (h < goal && (b.slots.get(site) ?? 0) > 0) {
      const t: UnitType = b.cash >= 10 && extra.length >= 4 && s.tech[ctx.me].includes('jetFighters') ? 'fighter' : 'infantry';
      if (!add(ctx, b, t, site)) break;
      extra.push({ t, hp: 1 });
      h = holdNow();
    }
    // Hopeless and not the capital: don't pour money in.
    const stubborn = ctx.doc.holdKey.includes(site) || (ctx.me === 'uk' && site === 'india');
    if (!isCapital && h < (stubborn ? 0.1 : 0.2) && extra.length) {
      for (const e of extra) {
        b.buy[e.t]! -= 1;
        b.cash += unitCost(s, ctx.me, e.t);
        b.slots.set(site, (b.slots.get(site) ?? 0) + 1);
      }
      b.intent = b.intent.filter((i) => !(i.site === site));
      b.cash = Math.min(b.cash, before);
      continue;
    }
    if (extra.length) ctx.notes.push(`Buying ${extra.length} defenders for ${getMap().locations[site].name}`);
  }
}

function factoryBuy(ctx: Ctx, b: Budget, g: Geo) {
  const s = ctx.state;
  if (!ctx.skill.factories || b.cash < 30 || income(s, ctx.me) < 20) return;
  const site = factorySite(ctx, g);
  if (site) {
    add(ctx, b, 'factory');
    ctx.notes.push(`Building a factory in ${getMap().locations[site].name}`);
  }
}

/** A territory where a new factory would put production much closer to the front. */
export function factorySite(ctx: Ctx, g: Geo): string | undefined {
  const s = ctx.state;
  const map = getMap();
  const myFactories = map.territories.filter((t) => s.factory[t.id] && s.owner[t.id] === ctx.me);
  const bestFront = Math.min(...myFactories.map((t) => g.front.get(t.id) ?? 9));
  let best: { id: string; v: number } | undefined;
  for (const t of map.territories) {
    if (s.owner[t.id] !== ctx.me || s.ownerAtTurnStart[t.id] !== ctx.me || s.factory[t.id] || t.income < 2) continue;
    const front = g.landFront.get(t.id) ?? 9;
    if (front > 2 || front < 1) continue;
    const near = Math.min(...myFactories.map((f) => landDist(s, t.id, f.id)));
    if (near < 3) continue;
    if (bestFront <= 1 && near < 4) continue;
    const h = holdChance(ctx, t.id, teamAt(s, t.id, ctx.me)).hold;
    if (h < 0.7) continue;
    const v = t.income * 2 + near - front * 2;
    if (!best || v > best.v) best = { id: t.id, v };
  }
  return best?.id;
}

/** Atlantic or Pacific side of the world, for powers with coasts on both. */
const pacific = (zone: string) => {
  const z = getMap().locations[zone];
  return z.lon > 60 || z.lon < -100;
};

function navalBuys(ctx: Ctx, b: Budget, g: Geo) {
  const s = ctx.state;
  const share = ctx.doc.navyShare;
  if (share <= 0) return;
  const coastal = [...b.slots.entries()].filter(
    ([site, n]) => n > 0 && (getMap().locations[site] as Territory).seas.some((z) => !blockingShips(s, z, ctx.me).length),
  );
  if (!coastal.length) return;
  let budget = Math.max(Math.floor(b.cash * share), b.liftReserve ?? 0);
  const mine = unitsOf(s, ctx.me);
  const warships = Object.values(s.units).filter((u) => isWarship(u.t) && (u.owner === ctx.me || ctx.friends.includes(u.owner)));

  // Each shipyard: how badly is it outgunned at sea nearby?
  const yards = coastal.map(([site]) => {
    const zone = (getMap().locations[site] as Territory).seas.find((z) => !blockingShips(s, z, ctx.me).length)!;
    const enemy = Object.values(s.units).filter(
      (u) => ctx.enemies.includes(u.owner) && (isWarship(u.t) || (u.t === 'fighter' && getMap().locations[u.loc].kind === 'sea')) && seaDist(u.loc, zone) <= 4,
    );
    const ours: { t: UnitType; hp: number }[] = warships.filter((u) => seaDist(u.loc, zone) <= 3);
    const o = enemy.length ? odds(ctx, 'sea', enemy, ours, enemy[0].owner, ctx.me) : undefined;
    const hold = o ? 1 - o.win : 1;
    let weight = 1;
    if (ctx.doc.europeFirst !== undefined) weight = pacific(zone) ? 1 - ctx.doc.europeFirst : ctx.doc.europeFirst;
    const distToWar = minTo(zone, g.enemyCoastZones);
    return { site, zone, enemy, ours, hold, weight, distToWar };
  });

  // Contest the sea where we are outgunned (highest stake first).
  if (ctx.skill.navalPlanning) {
    yards.sort((x, y) => (1 - y.hold) * y.weight * y.enemy.length - (1 - x.hold) * x.weight * x.enemy.length);
    const y = yards[0];
    if (y.hold < 0.65 && y.enemy.length) {
      const fighters = mine.filter((u) => u.t === 'fighter').length;
      const carriers = mine.filter((u) => u.t === 'carrier').length;
      const added: { t: UnitType; hp: number }[] = [];
      let hold = y.hold;
      // Big gap and real money: a little more than the share.
      if (hold < 0.4) budget = Math.floor(b.cash * Math.min(0.7, share + 0.2));
      // Keep the sealift money for transports unless the yard is too dangerous to launch them.
      const liftYardSafe = yards.some((yy) => yy.hold >= 0.3);
      const held = liftYardSafe && b.liftReserve ? Math.min(budget, b.liftReserve) : 0;
      budget -= held;
      while (budget >= 8 && hold < 0.65) {
        let t: UnitType = 'destroyer';
        if (ctx.me === 'germany') t = 'submarine';
        else if (budget >= 14 && fighters > (carriers + (added.filter((a) => a.t === 'carrier').length)) * 2 && !added.some((a) => a.t === 'carrier')) t = 'carrier';
        else if (budget >= 20 && b.cash >= 40 && added.length >= 2 && !added.some((a) => a.t === 'battleship')) t = 'battleship';
        if (!add(ctx, b, t, y.site)) break;
        budget -= unitCost(s, ctx.me, t);
        added.push({ t, hp: UNITS[t].hp });
        y.ours.push({ t, hp: UNITS[t].hp });
        const o = odds(ctx, 'sea', y.enemy, y.ours, y.enemy[0].owner, ctx.me);
        hold = 1 - o.win;
      }
      y.hold = hold;
      budget += held;
      if (added.length) ctx.notes.push(`Building ${added.length} warships to contest the sea`);
    }
  }
  // Endgame: out-build the fleet guarding the last enemy capital, from the yard nearest to it.
  if (ctx.endgame && ctx.skill.navalPlanning && AMPHIBIOUS[ctx.me]) {
    const coast = (getMap().locations[ctx.endgame] as Territory).seas ?? [];
    if (coast.length) {
      const near = (u: { loc: string }, r: number) => coast.some((z) => seaDist(u.loc, z) <= r);
      const guard = Object.values(s.units).filter((u) => ctx.enemies.includes(u.owner) && isWarship(u.t) && near(u, 3));
      const ours = warships.filter((u) => u.t !== 'transport' && near(u, 10));
      const yardNear = [...yards].sort((x, y) => minTo(x.zone, new Set(coast)) - minTo(y.zone, new Set(coast)))[0];
      const ourValue = () => ours.reduce((n, u) => n + UNITS[u.t].cost, 0);
      const need = guard.reduce((n, u) => n + UNITS[u.t].cost, 0) * 1.6 + 10;
      let spend = Math.floor(b.cash * 0.6);
      let built = 0;
      while (ourValue() < need && spend >= 8) {
        const t: UnitType = spend >= 20 && built % 3 === 2 ? 'battleship' : spend >= 14 && built % 3 === 1 ? 'carrier' : 'destroyer';
        if (!add(ctx, b, t, yardNear.site)) break;
        spend -= unitCost(s, ctx.me, t);
        budget = Math.max(0, budget - unitCost(s, ctx.me, t));
        ours.push({ t, hp: UNITS[t].hp, loc: yardNear.zone } as never);
        built++;
      }
      if (built) ctx.notes.push(`Building ${built} warships for the assault on ${getMap().locations[ctx.endgame].name}`);
    }
  }
  // Transports for powers that fight across water, from the yard nearest the war.
  yards.sort((x, y) => x.distToWar - y.distToWar || y.weight - x.weight);
  const yard = ctx.doc.europeFirst !== undefined ? yards.sort((x, y) => y.weight - x.weight)[0] : yards[0];
  const transports = mine.filter((u) => u.t === 'transport').length;
  let want = transports + liftWanted(ctx);
  // Troops piling up where only ships can take them to the war: build lift for them.
  const stranded = mine.filter((u) => isLandType(u.t) && u.t !== 'aa' && shippable(ctx, g, u.loc));
  let yardFor = yard;
  if (stranded.length > transports * 3 + 4) {
    want = Math.max(want, Math.min(transports + 3, Math.ceil(stranded.length / 4)));
    const count = (z: string) => stranded.filter((u) => (getMap().locations[u.loc] as Territory).seas?.includes(z)).length;
    const busiest = [...yards].sort((x, y) => count(y.zone) - count(x.zone))[0];
    if (busiest && count(busiest.zone) >= 6) yardFor = busiest;
    if (yardFor.hold < 0.5) budget = Math.max(budget, Math.floor(b.cash * 0.5));
  }
  // Endgame: build lift at the safe yard nearest the last enemy capital.
  if (ctx.endgame) {
    const coast = new Set((getMap().locations[ctx.endgame] as Territory).seas ?? []);
    const safe = yards.filter((y) => y.hold >= 0.5 && (b.slots.get(y.site) ?? 0) > 0);
    if (safe.length && coast.size) yardFor = safe.sort((x, y) => minTo(x.zone, coast) - minTo(y.zone, coast))[0];
  }
  let bought = 0;
  const cap = ctx.endgame ? 4 : stranded.length > 20 ? 3 : 2;
  // With an escort bought alongside, a contested yard can still launch transports.
  while (transports + bought < want && budget >= 7 && bought < cap && yardFor.hold >= 0.3) {
    if (!add(ctx, b, 'transport', yardFor.site)) break;
    budget -= 7;
    bought++;
  }
  if (bought && budget >= 8 && (yardFor.ours.length < 2 || yardFor.hold < 0.6)) add(ctx, b, 'destroyer', yardFor.site);
}

/**
 * Endgame: money left after everything else buys transports for troops waiting on coasts,
 * at the safest yard nearest the last enemy capital, up to one per two waiting troops.
 */
function endgameLift(ctx: Ctx, b: Budget, g: Geo) {
  const s = ctx.state;
  if (!ctx.endgame || !ctx.skill.navalPlanning || !AMPHIBIOUS[ctx.me]) return;
  const coast = new Set((getMap().locations[ctx.endgame] as Territory).seas ?? []);
  if (!coast.size) return;
  const mine = unitsOf(s, ctx.me);
  const waiting = mine.filter((u) => isLandType(u.t) && u.t !== 'aa' && !isSea(getMap(), u.loc) && shippable(ctx, g, u.loc)).length;
  let lift = mine.filter((u) => u.t === 'transport').length + (b.buy.transport ?? 0) + (s.purchased.transport ?? 0);
  const enemyShips = Object.values(s.units).filter((u) => ctx.enemies.includes(u.owner) && isWarship(u.t) && u.t !== 'transport');
  const yards = [...b.slots.keys()]
    .map((site) => ({ site, zone: (getMap().locations[site] as Territory).seas.find((z) => !blockingShips(s, z, ctx.me).length) }))
    .filter((y): y is { site: string; zone: string } => !!y.zone && !enemyShips.some((u) => seaDist(u.loc, y.zone!) <= 1))
    .sort((x, y) => minTo(x.zone, coast) - minTo(y.zone, coast));
  // Slots held back from troops (no point adding to an army that cannot sail) are free for ships.
  for (const [site, n] of b.parked ?? []) b.slots.set(site, Math.max(b.slots.get(site) ?? 0, n));
  let bought = 0;
  for (const y of yards) {
    while (lift * 2 < waiting && (b.slots.get(y.site) ?? 0) > 0 && add(ctx, b, 'transport', y.site)) (lift++, bought++);
  }
  if (bought) ctx.notes.push(`Building ${bought} more transports for the troops waiting to sail on ${getMap().locations[ctx.endgame].name}`);
}

function minTo(z: string, set: Set<string>): number {
  let d = 9;
  for (const x of set) d = Math.min(d, seaDist(z, x));
  return d;
}

function airBuys(ctx: Ctx, b: Budget) {
  let budget = Math.floor(b.cash * ctx.doc.airShare);
  while (budget >= 10) {
    const t: UnitType = ctx.doc.bombing >= 0.8 && budget >= 12 && (b.buy.bomber ?? 0) < 1 ? 'bomber' : 'fighter';
    if (!add(ctx, b, t, frontSite(ctx, b))) break;
    budget -= unitCost(ctx.state, ctx.me, t);
  }
}

/** Factory with free slots nearest the land front. */
function frontSite(ctx: Ctx, b: Budget): string | undefined {
  const g = geo(ctx);
  let best: { site: string; d: number } | undefined;
  for (const [site, n] of b.slots) {
    if (n <= 0) continue;
    const d = g.front.get(site) ?? 9;
    if (!best || d < best.d) best = { site, d };
  }
  return best?.site;
}

function landBuys(ctx: Ctx, b: Budget, g: Geo) {
  const s = ctx.state;
  const mix = ctx.doc.landMix;
  const types = (Object.keys(mix) as UnitType[]).filter((t) => (mix[t] ?? 0) > 0);
  const totalW = types.reduce((n, t) => n + (mix[t] ?? 0), 0);
  // Far from the front, mobility matters more.
  // Troops that can only reach the war by sea: past what our ships can lift, more is waste.
  const mine = unitsOf(s, ctx.me);
  const lift = (mine.filter((u) => u.t === 'transport').length + (b.buy.transport ?? 0)) * 2;
  const stranded = mine.filter((u) => isLandType(u.t) && u.t !== 'aa' && shippable(ctx, g, u.loc)).length;
  // Only for powers that ship their armies: the others march to the front, however far back they start.
  // The Western Allies start with armies at home and few ships, so they stop as soon as one full
  // load is waiting; Japan's troops cross short waters and make several trips.
  const waitingMax = ctx.me === 'japan' ? lift * 3 + 6 : lift + 4;
  if (ctx.skill.navalPlanning && g.bySea && stranded > waitingMax) {
    b.parked = new Map();
    for (const [site, n] of b.slots) if ((g.landFront.get(site) ?? 9) >= 3) (b.parked.set(site, n), b.slots.set(site, 0));
    // Endgame: aircraft need no ships. Spend what troops cannot use on bombers and fighters
    // at the parked factories nearest the last enemy capital.
    // Western Allies whose troops pile up at home with no way across: aircraft can still reach the war.
    const airInstead = !ctx.endgame && AMPHIBIOUS[ctx.me] && ctx.me !== 'japan';
    if (airInstead) {
      for (const site of [...b.parked.keys()].sort((x, y) => (b.parked!.get(y) ?? 0) - (b.parked!.get(x) ?? 0))) {
        while ((b.parked.get(site) ?? 0) > 0 && b.cash >= 10) {
          const t: UnitType = (b.buy.bomber ?? 0) * 2 < (b.buy.fighter ?? 0) && b.cash >= 12 ? 'bomber' : 'fighter';
          b.slots.set(site, 1);
          if (!add(ctx, b, t, site)) break;
          b.parked.set(site, b.parked.get(site)! - 1);
        }
        b.slots.set(site, 0);
      }
      if ((b.buy.fighter ?? 0) + (b.buy.bomber ?? 0)) ctx.notes.push('Buying aircraft: troops at home cannot be shipped');
    }
    if (ctx.endgame && (globalThis as { AIR_SURPLUS?: boolean }).AIR_SURPLUS !== false && !AMPHIBIOUS[ctx.me]) {
      const near = [...b.parked.keys()].sort((x, y) => airDist(x, ctx.endgame!) - airDist(y, ctx.endgame!));
      for (const site of near) {
        while ((b.parked.get(site) ?? 0) > 0 && b.cash >= 10) {
          const t: UnitType = (b.buy.bomber ?? 0) <= (b.buy.fighter ?? 0) * 2 && b.cash >= 12 ? 'bomber' : 'fighter';
          b.slots.set(site, 1);
          if (!add(ctx, b, t, site)) break;
          b.parked.set(site, b.parked.get(site)! - 1);
        }
        b.slots.set(site, 0);
      }
    }
  }
  const sites = [...b.slots.entries()].filter(([, n]) => n > 0).map(([site]) => site);
  if (!sites.length) return;
  // Far more money than factory slots for cheap troops: buy aircraft rather than hoard.
  for (let guard = 0; guard < 30; guard++) {
    const free = [...b.slots.values()].reduce((n, x) => n + Math.max(0, x), 0);
    if (!ctx.endgame || (globalThis as { AIR_SURPLUS?: boolean }).AIR_SURPLUS === false || free <= 0 || b.cash / free < 9 || s.treasury[ctx.me] < income(s, ctx.me) * 1.5) break;
    const t: UnitType = (b.buy.bomber ?? 0) <= (b.buy.fighter ?? 0) && b.cash >= 12 ? 'bomber' : 'fighter';
    if (!add(ctx, b, t, frontSite(ctx, b))) break;
  }
  const avgFront = sites.reduce((n, site) => n + Math.min(g.front.get(site) ?? 4, 4), 0) / sites.length;
  const counts: Partial<Record<UnitType, number>> = {};
  for (let guard = 0; guard < 100; guard++) {
    const free = [...b.slots.values()].reduce((n, x) => n + Math.max(0, x), 0);
    if (free <= 0 || b.cash < 3) break;
    // Spend evenly: if money per remaining slot is high, prefer pricier units.
    const perSlot = b.cash / free;
    let pick: UnitType | undefined;
    let bestGap = -Infinity;
    for (const t of types) {
      const want = (mix[t] ?? 0) / totalW;
      let w = want * (t === 'tank' ? 1 + Math.max(0, avgFront - 1.5) * 0.3 : 1);
      const have = (counts[t] ?? 0) / Math.max(1, Object.values(counts).reduce((n, x) => n + (x ?? 0), 0));
      let gap = w - have;
      if (perSlot >= 5.5 && t === 'infantry') gap -= 0.3;
      if (perSlot < 4 && t === 'tank') gap -= 0.5;
      if (unitCost(s, ctx.me, t) > b.cash) continue;
      if (gap > bestGap) {
        bestGap = gap;
        pick = t;
      }
    }
    if (!pick) pick = 'infantry';
    if (!add(ctx, b, pick, frontSite(ctx, b))) {
      if (pick !== 'infantry' && add(ctx, b, 'infantry', frontSite(ctx, b))) {
        counts.infantry = (counts.infantry ?? 0) + 1;
        continue;
      }
      break;
    }
    counts[pick] = (counts[pick] ?? 0) + 1;
  }
}

// ---------------------------------------------------------------------------
// Placement
// ---------------------------------------------------------------------------

export function placement(ctx: Ctx) {
  const s = ctx.state;
  const g = geo(ctx);
  const map = getMap();
  if (s.purchased.factory) {
    const site = factorySite(ctx, g) ?? map.territories.find((t) => s.owner[t.id] === ctx.me && s.ownerAtTurnStart[t.id] === ctx.me && !s.factory[t.id] && t.income >= 1)?.id;
    while (s.purchased.factory && site && !placeUnit(s, 'factory', site));
  }
  // Land and air units go where they were bought for (a garrison, the front), as far as slots allow.
  const meant = intents.get(s);
  if (meant?.key === `${ctx.me}:${s.round}`) {
    for (const i of meant.intent) {
      if (isSeaType(i.t) || i.t === 'factory' || !s.purchased[i.t]) continue;
      if (s.owner[i.site] !== ctx.me || !placementSites(s).get(i.site)) continue;
      placeUnit(s, i.t, i.site);
    }
  }
  // Ships: next to the yard nearest the enemy coast, joining our fleet.
  for (const t of Object.keys(s.purchased) as UnitType[]) {
    if (!isSeaType(t)) continue;
    while (s.purchased[t]) {
      const choice = shipSpot(ctx, g);
      if (!choice || placeUnit(s, t, choice.site, choice.zone)) break;
    }
  }
  // Defence first at threatened factories, then nearest the front.
  const keys = keyTerritories(ctx, false);
  const order: UnitType[] = ['infantry', 'aa', 'artillery', 'tank', 'fighter', 'bomber'];
  for (const site of [...placementSites(s).keys()].filter((x) => keys.has(x))) {
    let h = holdChance(ctx, site, teamAt(s, site, ctx.me)).hold;
    for (const t of order) {
      while (s.purchased[t] && h < keys.get(site)! && placementSites(s).get(site)) {
        if (placeUnit(s, t, site)) break;
        h = holdChance(ctx, site, teamAt(s, site, ctx.me)).hold;
      }
    }
  }
  for (const t of [...order, ...(Object.keys(s.purchased) as UnitType[])]) {
    while (s.purchased[t]) {
      const sites = [...placementSites(s).keys()];
      if (!sites.length) return;
      sites.sort((a, c) => (g.front.get(a) ?? 9) - (g.front.get(c) ?? 9));
      // Aircraft prefer a safe factory near the front.
      const site = isAirType(t) ? sites.find((x) => holdChance(ctx, x, teamAt(s, x, ctx.me)).hold > 0.8) ?? sites[0] : sites[0];
      if (isSeaType(t)) break;
      if (placeUnit(s, t, site)) break;
    }
  }
}

function shipSpot(ctx: Ctx, g: Geo): { site: string; zone: string } | undefined {
  const s = ctx.state;
  let best: { site: string; zone: string; v: number } | undefined;
  for (const site of placementSites(s).keys()) {
    for (const z of (getMap().locations[site] as Territory).seas) {
      if (blockingShips(s, z, ctx.me).length) continue;
      const own = Object.values(s.units).filter((u) => u.loc === z && u.owner === ctx.me && isWarship(u.t)).length;
      let weight = 1;
      if (ctx.doc.europeFirst !== undefined) weight = pacific(z) ? 1 - ctx.doc.europeFirst : ctx.doc.europeFirst;
      // Where the sea is contested, new ships are needed most (but must not be sunk at once).
      const near = Object.values(s.units).filter((u) => ctx.enemies.includes(u.owner) && isWarship(u.t) && seaDist(u.loc, z) <= 4).length;
      const hold = holdChance(ctx, z, teamAt(s, z, ctx.me)).hold;
      const v = own * 1.5 + weight * 6 + Math.min(near, 6) - minTo(z, g.enemyCoastZones) * 0.8 + hold * 4;
      if (!best || v > best.v) best = { site, zone: z, v };
    }
  }
  return best;
}

void hostile;
void UNITS;
