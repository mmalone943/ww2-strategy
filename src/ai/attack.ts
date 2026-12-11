import { setStrategicBombing } from '../engine/battle';
import { getMap, isSea, type Territory } from '../engine/map/graph';
import { cannotMove, cargoOf, destinations, fitsTransport, loadTransport, moveUnits, unloadTransport } from '../engine/movement';
import { allied, hostile, isPower, TURN_ORDER, type Power } from '../engine/powers';
import { blockingShips, capitalOf, enemiesAt, income, type GameState, type Unit } from '../engine/state';
import { BOMBARDERS, UNITS, type UnitType } from '../engine/units';
import {
  airDist,
  coastOf,
  cost,
  holdChance,
  invalidate,
  landDist,
  threatFrom,
  isAirType,
  isLandType,
  isSeaType,
  keyTerritories,
  noise,
  odds,
  seaDist,
  teamAt,
  territoryValue,
  unitsOf,
  type Ctx,
} from './analysis';
import type { Odds } from './odds';
import { stagingLands } from './position';

/** A transport run: load (unless already loaded), sail, land troops. */
export interface Lift {
  tr: Unit;
  cargo: Unit[];
  /** Zone to load in (undefined = cargo already aboard). */
  loadZone?: string;
  unloadZone: string;
}

interface Plan {
  target: string;
  kind: 'land' | 'sea';
  units: Unit[];
  lifts: Lift[];
  bombard: UnitType[];
  odds: Odds;
  score: number;
}

// ---------------------------------------------------------------------------
// Reach
// ---------------------------------------------------------------------------

function reachMap(ctx: Ctx): Map<number, Set<string>> {
  const s = ctx.state;
  const groups = new Map<string, Set<string>>();
  const out = new Map<number, Set<string>>();
  for (const u of unitsOf(s, ctx.me)) {
    if (ctx.used.has(u.id) || cannotMove(s, u) || u.t === 'transport' || u.t === 'aa') continue;
    const k = `${u.loc}|${u.t}|${u.moveLeft}`;
    let set = groups.get(k);
    if (!set) {
      set = new Set(destinations(s, [u.id]).keys());
      groups.set(k, set);
    }
    out.set(u.id, set);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Reserves: defenders that must stay home
// ---------------------------------------------------------------------------

/** Units that should not leave key territories, given the current threats. */
export function reserves(ctx: Ctx): Set<number> {
  const s = ctx.state;
  const out = new Set<number>();
  for (const [loc, goal] of keyTerritories(ctx, false)) {
    const mine = teamAt(s, loc, ctx.me);
    const all = holdChance(ctx, loc, mine);
    if (!all.threat.length) continue;
    // Far short of the goal even with everyone: sitting still only delays the loss. Outside
    // the capital, those troops do more good striking first (non-combat moves reinforce later).
    if (all.hold < goal * 0.6 && loc !== capitalOf(ctx.me)) continue;
    // Keep the best defenders per cost until the goal is met (or everyone, if it cannot be).
    const sorted = [...mine].sort((a, b) => defenseRank(b) - defenseRank(a));
    const keep: Unit[] = [];
    for (const u of sorted) {
      keep.push(u);
      if (holdChance(ctx, loc, keep).hold >= goal) break;
    }
    for (const u of keep) if (u.owner === ctx.me) out.add(u.id);
  }
  return out;
}

/** Defence per cost, with fodder value: infantry first, then fighters, AA always stays. */
function defenseRank(u: Unit): number {
  if (u.t === 'aa') return 10;
  return (UNITS[u.t].defense + 0.5) / UNITS[u.t].cost;
}

// ---------------------------------------------------------------------------
// Planning helpers
// ---------------------------------------------------------------------------

/** Order in which units are dropped from an attack that is stronger than it needs to be. */
function trimRank(u: Unit): number {
  switch (u.t) {
    case 'bomber':
      return 0;
    case 'battleship':
      return 1;
    case 'carrier':
      return 2;
    case 'fighter':
      return 3;
    case 'cruiser':
      return 4;
    case 'tank':
      return 5;
    case 'destroyer':
      return 6;
    case 'artillery':
      return 7;
    case 'submarine':
      return 8;
    default:
      return 9;
  }
}

const defenderPower = (s: GameState, loc: string, defenders: Unit[]): Power => {
  const o = s.owner[loc];
  if (o && isPower(o)) return o;
  return defenders[0]?.owner ?? 'germany';
};

/**
 * What the enemy's best counter-attack on our survivors would cost us, net of
 * what it costs them. Zero if the enemy would not gain by attacking.
 */
function counterCost(ctx: Ctx, loc: string, kind: 'land' | 'sea', survivors: Unit[], killed: Set<number>, value: number): { net: number; hold: number } {
  if (!survivors.length) return { net: 0, hold: 0 };
  let worst = { net: 0, hold: 1 };
  for (const e of ctx.enemies) {
    let exclude = killed;
    // A capital's garrison cannot sally out while our troops stand next to the capital.
    const cap = capitalOf(e);
    if (kind === 'land' && ctx.state.owner[cap] === e && landDist(ctx.state, loc, cap) <= 1) {
      exclude = new Set(killed);
      for (const u of Object.values(ctx.state.units)) if (u.loc === cap && u.owner === e && isLandType(u.t)) exclude.add(u.id);
    }
    const threat = threatFrom(ctx, loc, e, { exclude });
    if (!threat.length) continue;
    if (kind === 'land' && !threat.some((u) => isLandType(u.t))) continue;
    const o = odds(ctx, kind, threat, survivors, e, ctx.me);
    const success = kind === 'land' ? o.capture : o.win;
    // The enemy attacks only if it pays for them.
    const theirGain = success * value + o.defenderLoss - o.attackerLoss;
    if (theirGain <= 0) continue;
    const net = o.defenderLoss - o.attackerLoss + success * value;
    if (net > worst.net) worst = { net, hold: 1 - success };
  }
  return worst;
}

/** Allies who move after us and before any enemy does (e.g. the US right after the UK). */
export function followers(ctx: Ctx, before?: Power): Power[] {
  const out: Power[] = [];
  const i = TURN_ORDER.indexOf(ctx.me);
  for (let k = 1; k < TURN_ORDER.length; k++) {
    const p = TURN_ORDER[(i + k) % TURN_ORDER.length];
    // A beaten enemy (no territory left) takes no turn and does not break the chain. With
    // `before` given (the defender of an island capital), only that enemy's turn breaks it.
    if (!ctx.friends.includes(p)) {
      if (!ctx.enemies.includes(p) || (before && p !== before)) continue;
      break;
    }
    out.push(p);
  }
  return out;
}

/**
 * Troops and fighters our following allies can bring into `target` before the enemy moves:
 * land units next door, cargo their transports nearby can land, fighters in range.
 */
export function allyFollowUp(ctx: Ctx, target: string): Unit[] {
  if (ctx.skill.alliance !== 'full') return [];
  const s = ctx.state;
  const coast = new Set(coastOf(target));
  const out: Unit[] = [];
  const defender = target === ctx.endgame ? (s.owner[target] as Power) : undefined;
  for (const f of followers(ctx, defender)) {
    const mine = unitsOf(s, f);
    for (const u of mine) {
      if (isLandType(u.t) && u.t !== 'aa' && !isSea(getMap(), u.loc) && landDist(s, u.loc, target) === 1) out.push(u);
      else if (u.t === 'fighter' && airDist(u.loc, target) <= 4) out.push(u);
      else if (u.t === 'bomber' && airDist(u.loc, target) <= 3) out.push(u);
    }
    if (!coast.size) continue;
    // Sealift: each transport within two zones of the target's coast lands its cargo or two waiting troops.
    const taken = new Set(out.map((u) => u.id));
    for (const tr of mine.filter((u) => u.t === 'transport')) {
      if (![...coast].some((z) => seaDist(tr.loc, z) <= 2)) continue;
      const cargo = cargoOf(s, tr.id);
      const load = cargo.length
        ? cargo
        : mine
            .filter((u) => isLandType(u.t) && u.t !== 'aa' && !taken.has(u.id) && !u.on && coastOf(u.loc).includes(tr.loc))
            .slice(0, 2);
      for (const u of load) if (!taken.has(u.id)) (taken.add(u.id), out.push(u));
    }
  }
  return out;
}

function expectedSurvivors(o: Odds, keep: (t: UnitType) => boolean): Unit[] {
  const out: Unit[] = [];
  o.attackerOrder.forEach((t, k) => {
    if (o.attackerRemoves[k] && o.attackerSurvival[k] > 0.5 && keep(t)) out.push({ t, hp: UNITS[t].hp } as Unit);
  });
  return out;
}

/** Value of a successful attack, after counter-attack risk. */
function scorePlan(ctx: Ctx, target: string, kind: 'land' | 'sea', o: Odds, attackers: Unit[], defenders: Unit[]): number {
  const s = ctx.state;
  const killed = new Set(defenders.map((d) => d.id));
  if (kind === 'land') {
    const value = territoryValue(ctx, target) * noise(ctx);
    let counter = { net: 0, hold: 0.7 };
    const weight = ctx.doc.counterWeight ?? 0.15;
    if (ctx.skill.counterAttacks && weight > 0) {
      const surv = [
        ...expectedSurvivors(o, isLandType),
        ...teamAt(s, target, ctx.me).filter((u) => !killed.has(u.id)),
        ...allyFollowUp(ctx, target),
      ];
      counter = counterCost(ctx, target, 'land', surv, killed, territoryValue(ctx, target, false));
    }
    // A territory we are likely to lose again is worth one turn of income, not its full value.
    const keepFactor = 0.5 + 0.5 * counter.hold;
    if ((globalThis as { AIDEBUG?: number }).AIDEBUG === 2)
      console.log(`    ${target} value ${value.toFixed(1)} counter net ${counter.net.toFixed(1)} hold ${counter.hold.toFixed(2)} cap ${o.capture.toFixed(2)} dL ${o.defenderLoss.toFixed(1)} aL ${o.attackerLoss.toFixed(1)} n=${attackers.length}`);
    return o.capture * (value * keepFactor - counter.net * weight) + o.defenderLoss * 1.1 * ctx.attrition - o.attackerLoss;
  }
  const fleetValue = o.defenderLoss * ctx.doc.fleetHunting * ctx.attrition;
  let risk = 0;
  if (ctx.skill.counterAttacks) {
    const surv = expectedSurvivors(o, isSeaType);
    risk = counterCost(ctx, target, 'sea', surv, killed, 0).net * 0.7 * o.win;
  }
  // Transports sunk deny future invasions.
  const transports = defenders.filter((d) => d.t === 'transport').length;
  return fleetValue + transports * 4 - o.attackerLoss - risk;
}

/** What a unit could do elsewhere this turn if it does not join an attack. */
function opportunity(u: Unit): number {
  return UNITS[u.t].cost * (isAirType(u.t) ? 0.08 : isSeaType(u.t) ? 0.06 : 0.05);
}

function buildPlan(
  ctx: Ctx,
  target: string,
  kind: 'land' | 'sea',
  candidates: Unit[],
  lifts: Lift[],
  bombardShips: UnitType[],
): Plan | null {
  const s = ctx.state;
  const defenders = enemiesAt(s, target, ctx.me).filter((u) => u.on === undefined && u.t !== 'factory');
  const dp = defenderPower(s, target, defenders);
  let units = [...candidates];
  let ls = [...lifts];
  const goal = Math.min(0.97, ctx.skill.attackGoal + ctx.doc.boldness);
  const force = () => [...units, ...ls.flatMap((l) => l.cargo)];
  const bomb = () => (ls.length ? bombardShips.slice(0, ls.reduce((n, l) => n + l.cargo.length, 0)) : []);
  const run = () => odds(ctx, kind, force(), defenders, ctx.me, dp, bomb());
  const success = (o: Odds) => (kind === 'land' ? o.capture : o.win);
  const hasLand = () => kind === 'sea' || force().some((u) => isLandType(u.t));
  const value = (o: Odds) =>
    scorePlan(ctx, target, kind, o, force(), defenders) -
    units.reduce((n, u) => n + opportunity(u), 0) -
    ls.reduce((n, l) => n + 1 + l.cargo.reduce((m, c) => m + opportunity(c), 0), 0);

  if (!hasLand()) return null;
  let o = run();
  const full = success(o);
  if (full < ctx.skill.attackFloor) return null;
  // Keep the success chance at the goal (or as high as it gets) while improving value.
  const need = Math.min(goal, full);
  let best = value(o);
  const tryRemove = (undo: () => void) => {
    if (!hasLand() || !force().length) return undo();
    const t = run();
    if (success(t) < need) return undo();
    const v = value(t);
    if (v >= best) {
      best = v;
      o = t;
    } else undo();
  };
  for (let i = ls.length - 1; i >= 0; i--) {
    const keep = ls;
    ls = ls.filter((_, k) => k !== i);
    tryRemove(() => (ls = keep));
  }
  for (let pass = 0; pass < 2; pass++) {
    const before = units.length;
    for (const u of [...units].sort((a, b) => trimRank(a) - trimRank(b))) {
      const keep = units;
      units = units.filter((x) => x !== u);
      tryRemove(() => (units = keep));
    }
    if (units.length === before) break;
  }
  return { target, kind, units, lifts: ls, bombard: bomb(), odds: o, score: best };
}

// ---------------------------------------------------------------------------
// Amphibious lifts
// ---------------------------------------------------------------------------

function liftsFor(ctx: Ctx, target: string, reserved: Set<number>): Lift[] {
  const s = ctx.state;
  const map = getMap();
  const zones = coastOf(target);
  if (!zones.length) return [];
  const out: Lift[] = [];
  const claimed = new Set<number>();
  for (const tr of unitsOf(s, ctx.me)) {
    if (tr.t !== 'transport' || ctx.used.has(tr.id) || tr.unloaded || tr.moveLeft <= 0) continue;
    if (tr.on !== undefined) continue;
    const reach = new Map(destinations(s, [tr.id]));
    if (!blockingShips(s, tr.loc, ctx.me).length) reach.set(tr.loc, []);
    const unload = zones.filter((z) => reach.has(z) && !blockingShips(s, z, ctx.me).length);
    if (!unload.length) continue;
    const aboard = cargoOf(s, tr.id);
    if (aboard.length) {
      out.push({ tr, cargo: aboard, unloadZone: unload[0] });
      continue;
    }
    // Pick up troops on the way.
    let best: Lift | undefined;
    let bestPunch = 0;
    for (const [z1, path] of reach) {
      const left = tr.moveLeft - path.length;
      const z2 = unload.find((z) => z === z1 || (seaDist(z1, z) <= left && reach.has(z)));
      if (!z2) continue;
      const coast = (map.locations[z1] as { coast: string[] }).coast;
      const shore = unitsOf(s, ctx.me).filter(
        (u) =>
          isLandType(u.t) &&
          u.t !== 'aa' &&
          coast.includes(u.loc) &&
          u.loc !== target &&
          !ctx.used.has(u.id) &&
          !reserved.has(u.id) &&
          !claimed.has(u.id) &&
          !cannotMove(s, u),
      );
      shore.sort((a, b) => UNITS[b.t].attack - UNITS[a.t].attack);
      const cargo: Unit[] = [];
      for (const u of shore) {
        if (cargo.length >= 2) break;
        if (fitsTransport(cargo, [u])) cargo.push(u);
      }
      const p = cargo.reduce((n, u) => n + UNITS[u.t].attack, 0);
      if (cargo.length && p > bestPunch) {
        bestPunch = p;
        best = { tr, cargo, loadZone: z1, unloadZone: z2 };
      }
    }
    if (best) {
      for (const c of best.cargo) claimed.add(c.id);
      out.push(best);
    }
  }
  return out;
}

export function executeLift(ctx: Ctx, l: Lift, target: string): boolean {
  const s = ctx.state;
  const tr = l.tr;
  if (l.loadZone && l.loadZone !== tr.loc && !moveUnits(s, [tr.id], l.loadZone).ok) return false;
  if (l.loadZone && !loadTransport(s, tr.id, l.cargo.map((u) => u.id)).ok) return false;
  if (l.unloadZone !== tr.loc && !moveUnits(s, [tr.id], l.unloadZone).ok) return false;
  const r = unloadTransport(s, tr.id, target);
  ctx.used.add(tr.id);
  for (const c of l.cargo) ctx.used.add(c.id);
  return r.ok;
}

// ---------------------------------------------------------------------------
// Combat move
// ---------------------------------------------------------------------------

/** Plan and carry out this turn's attacks. */
export function combatMoves(ctx: Ctx) {
  const reserved = reserves(ctx);
  navalStrikes(ctx, reserved);
  landAttacks(ctx, reserved);
  coverLandings(ctx);
  bombingRaids(ctx);
}

/**
 * Transports that landed troops this turn must stay in their sea zone: send warships
 * that have not moved to guard them, so the counter-attack does not sink the fleet of lift.
 */
function coverLandings(ctx: Ctx) {
  if (!ctx.skill.navalPlanning) return;
  const s = ctx.state;
  const zones = new Map<string, Unit[]>();
  for (const u of unitsOf(s, ctx.me)) {
    if (u.t === 'transport' && u.unloaded && isSea(getMap(), u.loc)) (zones.get(u.loc) ?? zones.set(u.loc, []).get(u.loc)!).push(u);
  }
  const order = [...zones].sort((a, b) => b[1].length - a[1].length);
  for (const [z, trs] of order) {
    if (enemiesAt(s, z, ctx.me).length) continue;
    invalidate(ctx);
    let h = holdChance(ctx, z, teamAt(s, z, ctx.me)).hold;
    if (h >= 0.75) continue;
    const ships = unitsOf(s, ctx.me)
      .filter((u) => ['battleship', 'cruiser', 'destroyer', 'carrier'].includes(u.t) && u.loc !== z && !ctx.used.has(u.id) && !cannotMove(s, u) && !u.fought)
      .filter((u) => destinations(s, [u.id]).has(z))
      .sort((a, b) => UNITS[b.t].defense * UNITS[b.t].hp - UNITS[a.t].defense * UNITS[a.t].hp);
    for (const u of ships) {
      if (h >= 0.75) break;
      // Leave our own home waters only if they are not in danger without this ship.
      if (moveUnits(s, [u.id], z).ok) {
        ctx.used.add(u.id);
        invalidate(ctx);
        h = holdChance(ctx, z, teamAt(s, z, ctx.me)).hold;
      }
    }
    if (h < 0.75) ctx.notes.push(`Landing fleet at ${getMap().locations[z].name} is exposed (${Math.round(h * 100)}% safe)`);
    void trs;
  }
}

function landAttacks(ctx: Ctx, reserved: Set<number>) {
  const s = ctx.state;
  const map = getMap();
  const targeted = new Set<string>();
  for (let pass = 0; pass < 40; pass++) {
    invalidate(ctx);
    const reach = reachMap(ctx);
    // Candidate targets: enemy land we can reach.
    const targets = new Map<string, Unit[]>();
    for (const [id, set] of reach) {
      const u = s.units[id];
      if (!(isLandType(u.t) || isAirType(u.t))) continue;
      for (const d of set) {
        if (isSea(map, d)) continue;
        // Garrison troops (not the capital's) may only strike enemy land right next to them.
        if (reserved.has(id) && d !== ctx.endgame && !(isLandType(u.t) && u.loc !== capitalOf(ctx.me) && landDist(s, u.loc, d) === 1)) continue;
        if (!hostile(s.owner[d], ctx.me) && !(s.owner[d] === 'neutral' && s.options.neutralsAttackable)) continue;
        if (s.owner[d] === 'neutral') continue; // neutrals: never worth it for the AI
        if (s.battlesFought.includes(d) || targeted.has(d)) continue;
        (targets.get(d) ?? targets.set(d, []).get(d)!).push(u);
      }
    }
    if (ctx.skill.amphibious) {
      // Coasts only our transports could reach this turn (others would crowd out real targets).
      const fleet = unitsOf(s, ctx.me).filter((u) => u.t === 'transport' && !ctx.used.has(u.id) && u.moveLeft > 0);
      for (const t of map.territories) {
        if (!hostile(s.owner[t.id], ctx.me) || targets.has(t.id) || targeted.has(t.id) || !t.seas.length) continue;
        if (!fleet.some((tr) => t.seas.some((z) => seaDist(tr.loc, z) <= tr.moveLeft))) continue;
        targets.set(t.id, []);
      }
    }
    // Rank targets cheaply, evaluate the most promising in full.
    const ranked = [...targets.keys()]
      .map((t) => ({ t, v: territoryValue(ctx, t) }))
      .sort((a, b) => b.v - a.v)
      .slice(0, ctx.skill.breadth);
    let best: Plan | null = null;
    for (const { t } of ranked) {
      // Taking the last enemy capital ends the war: garrisons may join that assault.
      const lifts = ctx.skill.amphibious ? liftsFor(ctx, t, t === ctx.endgame ? new Set() : reserved) : [];
      const units = (targets.get(t) ?? []).filter((u) => !ctx.used.has(u.id));
      if (!units.length && !lifts.length) continue;
      const bombard = bombardersAt(ctx, lifts);
      let plan = buildPlan(ctx, t, 'land', units, lifts, bombard);
      // Using garrison troops is only worth it for a sure win (it removes the threat they guard against).
      if (plan && t !== ctx.endgame && plan.units.some((u) => reserved.has(u.id)) && (plan.odds.capture < 0.8 || !garrisonsStillHold(ctx, plan.units, reserved, t))) {
        const free = units.filter((u) => !reserved.has(u.id));
        plan = free.length || lifts.length ? buildPlan(ctx, t, 'land', free, lifts, bombard) : null;
      }
      if ((globalThis as { AIDEBUG?: boolean }).AIDEBUG)
        console.log(`  [${ctx.me}] ${t}: ${plan ? `score ${plan.score.toFixed(1)} cap ${plan.odds.capture.toFixed(2)} aL ${plan.odds.attackerLoss.toFixed(1)} dL ${plan.odds.defenderLoss.toFixed(1)} n=${plan.units.length}+${plan.lifts.length}` : 'no plan'} (cands ${units.length}, lifts ${lifts.length})`);
      if (!plan && t === ctx.endgame) plan = jointAssault(ctx, t, units, lifts, bombard) ?? airStrike(ctx, t, units);
      if (plan && plan.score > 0.5 && (!best || plan.score > best.score)) best = plan;
    }
    if (!best) break;
    targeted.add(best.target);
    execute(ctx, best);
  }
}

/** After garrison troops leave for an attack, each key territory they came from still holds well enough. */
function garrisonsStillHold(ctx: Ctx, leaving: Unit[], reserved: Set<number>, target: string): boolean {
  const s = ctx.state;
  const keys = keyTerritories(ctx, false);
  const froms = new Set(leaving.filter((u) => reserved.has(u.id)).map((u) => u.loc));
  // The enemies we are about to destroy no longer threaten anyone.
  const exclude = new Set(enemiesAt(s, target, ctx.me).map((u) => u.id));
  for (const loc of froms) {
    const left = teamAt(s, loc, ctx.me).filter((u) => !leaving.includes(u));
    const goal = keys.get(loc) ?? 0;
    if (loc === capitalOf(ctx.me)) {
      // The capital spares troops only if it stays as safe as it is now (or safe enough).
      const now = holdChance(ctx, loc, teamAt(s, loc, ctx.me)).hold;
      if (holdChance(ctx, loc, left, { exclude }).hold < Math.min(goal, now) - 0.02) return false;
    } else if (holdChance(ctx, loc, left).hold < goal * 0.6) return false;
  }
  return true;
}

/**
 * Endgame joint assault: we strike the last enemy capital with everything, even at poor odds of
 * our own, when the ally who moves right after us can then finish the job before the enemy moves.
 */
function jointAssault(ctx: Ctx, target: string, units: Unit[], lifts: Lift[], bombard: UnitType[]): Plan | null {
  if (!followers(ctx, ctx.state.owner[target] as Power).length || ctx.skill.alliance !== 'full') return null;
  const s = ctx.state;
  const defenders = enemiesAt(s, target, ctx.me).filter((u) => u.on === undefined && u.t !== 'factory');
  if (!defenders.length) return null;
  const dp = defenderPower(s, target, defenders);
  const force = [...units, ...lifts.flatMap((l) => l.cargo)];
  if (!force.length) return null;
  const bomb = lifts.length ? bombard.slice(0, lifts.reduce((n, l) => n + l.cargo.length, 0)) : [];
  const ours = odds(ctx, 'land', force, defenders, ctx.me, dp, bomb);
  const follow = allyFollowUp(ctx, target);
  const together = odds(ctx, 'land', [...force, ...follow], defenders, ctx.me, dp, bomb);
  if ((globalThis as { AIDEBUG?: boolean }).AIDEBUG)
    console.log(`  [${ctx.me}] joint on ${target}: def ${defenders.length} ours ${force.length} follow ${follow.length} cap ${together.capture.toFixed(2)} ourKill ${ours.defenderLoss.toFixed(1)}`);
  // Worth it only if together we very likely take it, and our blow is a real part of that.
  if (together.capture < 0.7 || ours.defenderLoss < defenders.length * 0.15) {
    if (!ctx.notes.some((n) => n.startsWith('Massing')))
      ctx.notes.push(`Massing forces for the assault on ${getMap().locations[target].name}: ${force.length + follow.length} ready against ${defenders.length} defenders`);
    return null;
  }
  ctx.notes.push(`Opening the joint assault on ${getMap().locations[target].name} for our allies to finish`);
  return { target, kind: 'land', units, lifts, bombard: bomb, odds: ours, score: territoryValue(ctx, target) * together.capture };
}

/**
 * Endgame siege: when no landing can take the last enemy capital this turn, aircraft destroy
 * its garrison, provided allied troops stand ready to land before the defender can rebuild.
 */
function airStrike(ctx: Ctx, target: string, units: Unit[]): Plan | null {
  const s = ctx.state;
  const air = units.filter((u) => isAirType(u.t));
  if (air.length < 4) return null;
  const defenders = enemiesAt(s, target, ctx.me).filter((u) => u.on === undefined && u.t !== 'factory');
  if (!defenders.length) return null;
  const owner = s.owner[target] as Power;
  const o = odds(ctx, 'land', air, defenders, ctx.me, defenderPower(s, target, defenders));
  if (o.win < 0.6 || o.defenderLoss * ctx.attrition < o.attackerLoss) return null;
  // What the defender can put back in one turn (troops bought, plus a few ferried home),
  // against allied troops poised to land: staged on nearby coasts or already at sea close by.
  const rebuild = Math.ceil(income(s, owner) / 3) + 3;
  const coast = new Set(coastOf(target));
  const staged = stagingLands(ctx);
  let poised = 0;
  for (const u of Object.values(s.units)) {
    // Only powers that ship troops can land them (transports carry their owner's troops).
    if (!allied(u.owner, ctx.me) || (u.owner !== 'uk' && u.owner !== 'usa') || !isLandType(u.t) || u.t === 'aa') continue;
    if (staged.has(u.loc)) poised++;
    else if (u.on !== undefined && [...coast].some((z) => seaDist(u.loc, z) <= 2)) poised++;
  }
  if ((globalThis as { AIDEBUG?: boolean }).AIDEBUG)
    console.log(`  [${ctx.me}] air strike on ${target}: air ${air.length} def ${defenders.length} win ${o.win.toFixed(2)} poised ${poised} rebuild ${rebuild}`);
  if (poised < rebuild * 2.5) return null;
  ctx.notes.push(`Air strike to wipe out the garrison of ${getMap().locations[target].name} before the landings`);
  return { target, kind: 'land', units: air, lifts: [], bombard: [], odds: o, score: o.defenderLoss * ctx.attrition - o.attackerLoss + 5 };
}

function bombardersAt(ctx: Ctx, lifts: Lift[]): UnitType[] {
  const zones = new Set(lifts.map((l) => l.unloadZone));
  return unitsOf(ctx.state, ctx.me)
    .filter((u) => zones.has(u.loc) && BOMBARDERS.has(u.t) && !u.fought && !ctx.used.has(u.id))
    .map((u) => u.t);
}

function execute(ctx: Ctx, plan: Plan) {
  const s = ctx.state;
  const byLoc = new Map<string, Unit[]>();
  for (const u of plan.units) (byLoc.get(u.loc + '|' + UNITS[u.t].domain) ?? byLoc.set(u.loc + '|' + UNITS[u.t].domain, []).get(u.loc + '|' + UNITS[u.t].domain)!).push(u);
  // Land units first so blitzing tanks open the way; aircraft last.
  const groups = [...byLoc.values()].sort((a, b) => Number(isAirType(a[0].t)) - Number(isAirType(b[0].t)));
  for (const g of groups) {
    const ids = g.map((u) => u.id);
    let r = moveUnits(s, ids, plan.target);
    if (!r.ok) {
      // Mixed groups can have different reach (e.g. tanks vs infantry): move one by one.
      for (const u of g) r = moveUnits(s, [u.id], plan.target);
    }
    for (const u of g) ctx.used.add(u.id);
  }
  for (const l of plan.lifts) executeLift(ctx, l, plan.target);
  ctx.notes.push(
    `${plan.kind === 'sea' ? 'Naval strike' : 'Attack'} on ${getMap().locations[plan.target].name}: ${(100 * (plan.kind === 'land' ? plan.odds.capture : plan.odds.win)).toFixed(0)}%`,
  );
}

function navalStrikes(ctx: Ctx, reserved: Set<number>) {
  const s = ctx.state;
  const map = getMap();
  const targeted = new Set<string>();
  for (let pass = 0; pass < 12; pass++) {
    invalidate(ctx);
    const reach = new Map<number, Set<string>>();
    for (const u of unitsOf(s, ctx.me)) {
      if (ctx.used.has(u.id) || reserved.has(u.id) || cannotMove(s, u)) continue;
      if (!(isAirType(u.t) || (isSeaType(u.t) && u.t !== 'transport'))) continue;
      reach.set(u.id, new Set(destinations(s, [u.id]).keys()));
    }
    const targets = new Map<string, Unit[]>();
    for (const [id, set] of reach) {
      for (const d of set) {
        if (!isSea(map, d) || !enemiesAt(s, d, ctx.me).length || targeted.has(d)) continue;
        (targets.get(d) ?? targets.set(d, []).get(d)!).push(s.units[id]);
      }
    }
    // Ships already sharing a zone with enemies (e.g. after an enemy moved in) fight there too.
    let best: Plan | null = null;
    for (const [t, units] of targets) {
      const enemies = enemiesAt(s, t, ctx.me);
      const subsOnly = enemies.every((e) => e.t === 'submarine');
      const hasDestroyer = units.some((u) => u.t === 'destroyer');
      // Aircraft cannot hit submarines without a destroyer; submarines cannot hit aircraft.
      let pool = units.filter((u) => !(subsOnly && !hasDestroyer && isAirType(u.t)));
      if (enemies.every((e) => isAirType(e.t))) pool = pool.filter((u) => u.t !== 'submarine');
      if (!pool.length) continue;
      const plan = buildPlan(ctx, t, 'sea', pool, [], []);
      if (plan && plan.score > 1 && (!best || plan.score > best.score)) best = plan;
    }
    if (!best) break;
    targeted.add(best.target);
    execute(ctx, best);
  }
}

function bombingRaids(ctx: Ctx) {
  const s = ctx.state;
  if (ctx.doc.bombing <= 0) return;
  for (const b of unitsOf(s, ctx.me)) {
    if (b.t !== 'bomber' || ctx.used.has(b.id) || cannotMove(s, b)) continue;
    let best: { loc: string; v: number } | null = null;
    for (const d of destinations(s, [b.id]).keys()) {
      if (!s.factory[d] || !hostile(s.owner[d], ctx.me)) continue;
      if (enemiesAt(s, d, ctx.me).some((u) => u.t !== 'aa' && u.t !== 'factory') && false) continue;
      const t = getMap().locations[d] as Territory;
      const owner = s.owner[d] as Power;
      const aa = enemiesAt(s, d, ctx.me).filter((u) => u.t === 'aa').length;
      const loss = aa ? (s.tech[owner].includes('radar') ? 2 / 6 : 1 / 6) : 0;
      const dmg = Math.min(t.income, 3.5 * (s.tech[ctx.me].includes('heavyBombers') ? 2 : 1), s.treasury[owner]);
      const v = dmg * (1 - loss) * ctx.doc.bombing - loss * UNITS.bomber.cost;
      if (v > 0.5 && (!best || v > best.v)) best = { loc: d, v };
    }
    if (!best) continue;
    if (moveUnits(s, [b.id], best.loc).ok) {
      setStrategicBombing(s, [b.id]);
      ctx.used.add(b.id);
      ctx.notes.push(`Bombing raid on ${getMap().locations[best.loc].name}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Combat phase: retreat decisions
// ---------------------------------------------------------------------------

export function retreatPolicy(ctx: Ctx, loc: string) {
  const s = ctx.state;
  const kind: 'land' | 'sea' = isSea(getMap(), loc) ? 'sea' : 'land';
  const value = kind === 'land' ? territoryValue(ctx, loc) : 0;
  const dp = defenderPower(s, loc, enemiesAt(s, loc, ctx.me));
  return (r: { round: number; attackers: readonly { t: UnitType; hp: number }[]; defenders: readonly { t: UnitType; hp: number }[] }) => {
    const o = odds(ctx, kind, [...r.attackers], [...r.defenders], ctx.me, dp);
    const success = kind === 'land' ? o.capture : o.win;
    const ev = success * value + o.defenderLoss * ctx.attrition - o.attackerLoss;
    // A joint assault on the last enemy capital fights to the end: every defender we kill helps the ally after us.
    if (loc === ctx.endgame && followers(ctx, ctx.state.owner[loc] as Power).length && ctx.skill.alliance === 'full') return false;
    return success < 0.35 && ev < 0;
  };
}

void allied;
void cost;
