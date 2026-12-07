import { describe, expect, it } from 'vitest';
import {
  cannotMove,
  cargoOf,
  createRng,
  destinations,
  endPhase,
  fightAllBattles,
  getMap,
  isSea,
  loadTransport,
  moveUnits,
  newGame,
  placeUnit,
  placementSites,
  research,
  setPurchase,
  setStrategicBombing,
  strandedAircraft,
  TEAM,
  UNITS,
  unloadTransport,
  type GameState,
  type Rng,
  type UnitType,
} from '../src/engine';

/** A random (not smart) player, used only to exercise the rules. */
function randomTurn(s: GameState, rng: Rng) {
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rng.next() * xs.length)];
  const map = getMap();
  if (s.phase === 'research' && rng.next() < 0.5) research(s, 2, rng);
  while (s.phase === 'research') endPhase(s);

  // Purchase: mostly infantry, some variety.
  const buy: Partial<Record<UnitType, number>> = {};
  let cash = s.treasury[s.current];
  const menu: UnitType[] = ['infantry', 'infantry', 'artillery', 'tank', 'fighter', 'destroyer', 'transport', 'submarine'];
  for (let i = 0; i < 20; i++) {
    const t = pick(menu);
    if (UNITS[t].cost <= cash) {
      buy[t] = (buy[t] ?? 0) + 1;
      cash -= UNITS[t].cost;
    }
  }
  expect(setPurchase(s, buy)).toBeNull();
  endPhase(s);

  // Combat move: random attacks and occasional amphibious landings.
  for (const u of Object.values(s.units)) {
    if (!s.units[u.id] || cannotMove(s, u) || rng.next() > 0.35) continue;
    if (u.t === 'transport' && rng.next() < 0.5) {
      const sea = map.locations[u.loc];
      if (sea.kind === 'sea') {
        const ashore = Object.values(s.units).filter(
          (x) => x.owner === s.current && sea.coast.includes(x.loc) && x.t === 'infantry' && !cannotMove(s, x),
        );
        if (ashore.length) loadTransport(s, u.id, ashore.slice(0, 2).map((x) => x.id));
        if (cargoOf(s, u.id).length) {
          const target = sea.coast.find((c) => s.owner[c] !== 'neutral' && TEAM[s.owner[c] as 'germany'] !== TEAM[s.current]);
          if (target) unloadTransport(s, u.id, target);
        }
      }
      continue;
    }
    const d = [...destinations(s, [u.id]).keys()];
    const factoryTarget = u.t === 'bomber' ? d.find((x) => s.factory[x]) : undefined;
    if (d.length) expect(moveUnits(s, [u.id], factoryTarget ?? pick(d)).ok).toBe(true);
    if (u.t === 'bomber' && s.factory[u.loc] && rng.next() < 0.7) setStrategicBombing(s, [u.id]);
  }
  endPhase(s);

  // Combat: retreat when clearly losing.
  fightAllBattles(s, rng, () => ({
    shouldRetreat: (r) => r.round >= 2 && r.attackers.length * 2 < r.defenders.length,
  }));
  endPhase(s);

  // Non-combat: land every aircraft, shuffle some land units.
  for (const u of Object.values(s.units)) {
    if (!s.units[u.id] || cannotMove(s, u)) continue;
    const d = [...destinations(s, [u.id]).keys()];
    const isAir = UNITS[u.t].domain === 'air';
    if (!d.length) continue;
    if (isAir) {
      if (strandedAircraft(s).some((x) => x.id === u.id)) moveUnits(s, [u.id], d.find((x) => !isSea(map, x)) ?? d[0]);
    } else if (rng.next() < 0.2) {
      moveUnits(s, [u.id], pick(d));
    }
  }
  endPhase(s);

  // Place everything possible.
  for (const [t, n] of Object.entries({ ...s.purchased }) as [UnitType, number][]) {
    for (let i = 0; i < n; i++) {
      const sites = [...placementSites(s).keys()];
      if (!sites.length) break;
      const site = pick(sites);
      const zone = UNITS[t].domain === 'sea' ? map.locations[site].kind === 'land' && (map.locations[site] as { seas: string[] }).seas[0] : undefined;
      if (UNITS[t].domain === 'sea' && !zone) continue;
      placeUnit(s, t, site, zone || undefined);
    }
  }
  endPhase(s);
}

function checkInvariants(s: GameState) {
  const map = getMap();
  for (const u of Object.values(s.units)) {
    expect(map.locations[u.loc], `unit ${u.id} location`).toBeDefined();
    const domain = UNITS[u.t].domain;
    if (isSea(map, u.loc) && domain === 'land') {
      expect(u.on, `${u.t} adrift at ${u.loc}`).toBeDefined();
      expect(s.units[u.on!]?.loc).toBe(u.loc);
    }
    if (!isSea(map, u.loc)) expect(domain).not.toBe('sea');
    if (u.t === 'transport') expect(cargoOf(s, u.id).length).toBeLessThanOrEqual(2);
    expect(u.hp).toBeGreaterThan(0);
  }
  for (const p of ['germany', 'ussr', 'japan', 'uk', 'usa'] as const) expect(s.treasury[p]).toBeGreaterThanOrEqual(0);
  // No opposing land forces share a territory between turns.
  for (const t of map.territories) {
    const teams = new Set(Object.values(s.units).filter((u) => u.loc === t.id && UNITS[u.t].domain === 'land').map((u) => TEAM[u.owner]));
    expect(teams.size, `opposing armies in ${t.id}`).toBeLessThanOrEqual(1);
  }
}

describe('full game smoke test', () => {
  it('random players complete many rounds with consistent state', () => {
    const t0 = performance.now();
    let turns = 0;
    for (const seed of [1, 2, 3]) {
      const s = newGame({ seed, techResearch: seed === 2, nationalObjectives: seed === 3, lowLuck: seed === 1 });
      const rng = createRng(seed);
      for (let i = 0; i < 5 * 12 && !s.winner; i++) {
        const before = s.current;
        randomTurn(s, rng);
        expect(s.current === before && !s.winner).toBe(false);
        checkInvariants(s);
        turns++;
      }
      const count = (re: RegExp) => s.log.filter((l) => re.test(l)).length;
      console.log(`seed ${seed}: round ${s.round}, land battles ${count(/land battle/)}, naval ${count(/naval battle/)}, captures ${count(/captures/)}, bombing ${count(/bombs/)}, tech ${count(/develops/)}, units ${Object.keys(s.units).length}`);
    }
    console.log(`${turns} random turns in ${(performance.now() - t0).toFixed(0)} ms`);
    expect(turns).toBeGreaterThan(30);
  }, 60_000);
});
