import { describe, expect, it } from 'vitest';
import {
  addUnit,
  battleDependencies,
  battlesToFight,
  createRng,
  endPhase,
  fightBattle,
  income,
  loadTransport,
  moveUnits,
  newGame,
  placeUnit,
  placementSites,
  research,
  setPurchase,
  setStrategicBombing,
  strandedAircraft,
  unitsAt,
  unloadTransport,
  victoryCities,
  type GameState,
  type Phase,
  type Power,
  type UnitType,
} from '../src/engine';

function scenario(current: Power, phase: Phase = 'combatMove', opts = {}): GameState {
  const s = newGame({ seed: 1, ...opts });
  s.units = {};
  s.current = current;
  s.phase = phase;
  return s;
}
const put = (s: GameState, p: Power, loc: string, t: UnitType, n = 1) =>
  Array.from({ length: n }, () => addUnit(s, t, p, loc).id);
/** Hand a territory to another power, clearing the units there. */
const occupy = (s: GameState, loc: string, p: Power) => {
  s.owner[loc] = p;
  for (const u of unitsAt(s, loc)) delete s.units[u.id];
};
const toPhase = (s: GameState, phase: Phase) => {
  while (s.phase !== phase) endPhase(s);
};

describe('battles in the game', () => {
  it('a won land battle captures the territory', () => {
    const s = scenario('germany');
    put(s, 'ussr', 'smolensk', 'infantry');
    const tanks = put(s, 'germany', 'belorussia', 'tank', 6);
    moveUnits(s, tanks, 'smolensk');
    s.phase = 'combat';
    const r = fightBattle(s, 'smolensk', createRng(1));
    expect(r.captured).toBe(true);
    expect(s.owner.smolensk).toBe('germany');
    expect(battlesToFight(s)).toEqual([]);
  });

  it('aircraft alone can win but not capture', () => {
    const s = scenario('germany');
    put(s, 'ussr', 'smolensk', 'infantry');
    const bombers = put(s, 'germany', 'poland', 'bomber', 6);
    moveUnits(s, bombers, 'smolensk');
    s.phase = 'combat';
    const r = fightBattle(s, 'smolensk', createRng(2));
    expect(r.result?.winner).toBe('attacker');
    expect(s.owner.smolensk).toBe('ussr');
  });

  it('attackers can retreat to where they came from', () => {
    const s = scenario('germany');
    put(s, 'ussr', 'smolensk', 'infantry', 10);
    const tanks = put(s, 'germany', 'belorussia', 'tank', 3);
    moveUnits(s, tanks, 'smolensk');
    s.phase = 'combat';
    fightBattle(s, 'smolensk', createRng(3), { shouldRetreat: () => true });
    for (const id of tanks) if (s.units[id]) expect(s.units[id].loc).toBe('belorussia');
  });

  it('naval battles come first, and landings wait for them', () => {
    const s = scenario('uk');
    put(s, 'germany', 'sz_channel', 'destroyer');
    put(s, 'germany', 'france', 'infantry');
    const [bb] = put(s, 'uk', 'sz_channel', 'battleship');
    const [tr] = put(s, 'uk', 'sz_channel', 'transport');
    const inf = put(s, 'uk', 'sz_channel', 'infantry', 2);
    for (const id of inf) s.units[id].on = tr;
    expect(unloadTransport(s, tr, 'france').ok).toBe(true);
    s.phase = 'combat';
    expect(battlesToFight(s)).toEqual(['sz_channel', 'france']);
    expect(battleDependencies(s, 'france')).toEqual(['sz_channel']);
    expect(() => fightBattle(s, 'france', createRng(4))).toThrow(/naval battle/);
    fightBattle(s, 'sz_channel', createRng(4));
    expect(s.battlesFought).toContain('sz_channel');
    if (s.units[bb]) expect(s.units[bb].fought).toBe(true);
  });

  it('troops are lost if their transport is sunk before landing', () => {
    const s = scenario('uk');
    put(s, 'germany', 'sz_channel', 'battleship');
    const [tr] = put(s, 'uk', 'sz_channel', 'transport');
    const [inf] = put(s, 'uk', 'sz_channel', 'infantry');
    s.units[inf].on = tr;
    unloadTransport(s, tr, 'france');
    expect(s.owner.france).toBe('germany'); // not captured while the zone is contested
    s.phase = 'combat';
    fightBattle(s, 'sz_channel', createRng(5));
    expect(s.units[tr]).toBeUndefined();
    expect(s.units[inf]).toBeUndefined();
    expect(battlesToFight(s)).toEqual([]);
  });

  it('ships that did not fight bombard, one per landing unit', () => {
    const s = scenario('uk', 'combatMove', { lowLuck: true });
    put(s, 'germany', 'france', 'infantry', 3);
    const bbs = put(s, 'uk', 'sz_channel', 'battleship', 3);
    const [tr] = put(s, 'uk', 'sz_channel', 'transport');
    const inf = put(s, 'uk', 'united_kingdom', 'infantry', 2);
    loadTransport(s, tr, inf);
    unloadTransport(s, tr, 'france');
    s.phase = 'combat';
    fightBattle(s, 'france', createRng(6));
    expect(bbs.filter((id) => s.units[id].fought).length).toBe(2);
  });

  it('strategic bombing destroys income up to the territory value', () => {
    const s = scenario('usa');
    s.treasury.germany = 40;
    const bombers = put(s, 'usa', 'north_germany', 'bomber', 4);
    expect(setStrategicBombing(s, bombers)).toBeNull();
    s.phase = 'combat';
    const r = fightBattle(s, 'north_germany', createRng(7));
    expect(r.bombingDamage).toBeGreaterThan(0);
    expect(r.bombingDamage).toBeLessThanOrEqual(10);
    expect(s.treasury.germany).toBe(40 - r.bombingDamage!);
  });
});

describe('turn sequence', () => {
  it('runs a full turn: buy, place, collect, hand over', () => {
    const s = newGame({ seed: 2 });
    expect(s.current).toBe('germany');
    expect(s.phase).toBe('purchase');
    const start = s.treasury.germany;
    expect(setPurchase(s, { infantry: 2, tank: 1 })).toBeNull();
    toPhase(s, 'place');
    expect(s.treasury.germany).toBe(start - 12);
    expect(placeUnit(s, 'infantry', 'north_germany')).toBeNull();
    expect(placeUnit(s, 'infantry', 'north_germany')).toBeNull();
    expect(placeUnit(s, 'tank', 'italy')).toBeNull();
    endPhase(s);
    expect(s.current).toBe('ussr');
    expect(s.treasury.germany).toBe(start - 12 + income(s, 'germany'));
  });

  it('rejects purchases over budget', () => {
    const s = newGame();
    expect(setPurchase(s, { battleship: 10 })).toMatch(/only/);
  });

  it('limits placement to territory income and puts ships at sea', () => {
    const s = newGame();
    setPurchase(s, { infantry: 5, destroyer: 1 });
    toPhase(s, 'place');
    expect(placementSites(s).get('italy')).toBe(4);
    for (let i = 0; i < 3; i++) expect(placeUnit(s, 'infantry', 'italy')).toBeNull();
    expect(placeUnit(s, 'destroyer', 'italy')).toMatch(/sea zone/);
    expect(placeUnit(s, 'destroyer', 'italy', 'sz_central_med')).toBeNull();
    expect(placeUnit(s, 'infantry', 'italy')).toMatch(/capacity/);
    expect(unitsAt(s, 'sz_central_med').some((u) => u.t === 'destroyer' && u.owner === 'germany')).toBe(true);
  });

  it('unplaced units carry over to the next turn', () => {
    const s = newGame();
    setPurchase(s, { infantry: 1 });
    toPhase(s, 'place');
    endPhase(s);
    expect(s.purchased.infantry).toBe(1);
  });

  it('aircraft without a place to land are lost', () => {
    const s = scenario('germany', 'nonCombatMove');
    const [ftr] = put(s, 'germany', 'sz_north_sea', 'fighter');
    expect(strandedAircraft(s).map((u) => u.id)).toEqual([ftr]);
    endPhase(s);
    expect(s.units[ftr]).toBeUndefined();
  });

  it('no income while the capital is occupied', () => {
    const s = newGame();
    occupy(s, 'north_germany', 'ussr');
    const before = s.treasury.germany;
    toPhase(s, 'place');
    endPhase(s);
    expect(s.treasury.germany).toBe(before);
  });

  it('national objectives add income when enabled', () => {
    const plain = newGame({ seed: 3 });
    const bonus = newGame({ seed: 3, nationalObjectives: true });
    for (const s of [plain, bonus]) {
      toPhase(s, 'place');
      endPhase(s);
    }
    // Germany starts holding France, the Low Countries and Norway (+5).
    expect(bonus.treasury.germany - plain.treasury.germany).toBeGreaterThanOrEqual(5);
  });

  it('the Axis win by holding enough victory cities at the end of a round', () => {
    const s = newGame({ axisCitiesToWin: 13 });
    for (const c of ['moscow', 'leningrad', 'stalingrad', 'egypt']) occupy(s, c, 'germany');
    expect(victoryCities(s).axis.length).toBe(13);
    for (let i = 0; i < 5 * 6 && !s.winner; i++) endPhase(s);
    expect(s.winner).toBe('axis');
    expect(s.current).toBe('usa');
  });

  it('the Allies win by taking Berlin and Tokyo', () => {
    const s = newGame();
    occupy(s, 'north_germany', 'ussr');
    occupy(s, 'japan', 'usa');
    for (let i = 0; i < 5 * 6 && !s.winner; i++) endPhase(s);
    expect(s.winner).toBe('allies');
  });

  it('research can yield a technology', () => {
    const s = newGame({ techResearch: true });
    expect(s.phase).toBe('research');
    s.treasury.germany = 100;
    const r = research(s, 12, createRng(11));
    expect(r.rolls.length).toBe(12);
    expect(s.treasury.germany).toBe(40);
    if (r.rolls.includes(6)) expect(s.tech.germany.length).toBe(1);
    expect(research(s, 1, createRng(1)).error).toMatch(/already/);
  });
});
