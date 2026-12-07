import { describe, expect, it } from 'vitest';
import {
  destinations,
  loadTransport,
  moveUnits,
  pendingBattles,
  unloadTransport,
} from '../src/engine/movement';
import type { Power } from '../src/engine/powers';
import { addUnit, captureTerritory, createGame, income, unitsAt, type GameState, type Phase } from '../src/engine/state';
import type { UnitType } from '../src/engine/units';

/** A game with the standard map and ownership but no units. */
function scenario(current: Power, phase: Phase = 'combatMove'): GameState {
  const s = createGame({ seed: 1 });
  s.units = {};
  s.current = current;
  s.phase = phase;
  return s;
}
const put = (s: GameState, p: Power, loc: string, t: UnitType, n = 1) =>
  Array.from({ length: n }, () => addUnit(s, t, p, loc).id);

describe('starting setup', () => {
  it('creates every power with units and starting cash', () => {
    const s = createGame();
    for (const p of ['germany', 'ussr', 'japan', 'uk', 'usa'] as Power[]) {
      expect(Object.values(s.units).some((u) => u.owner === p)).toBe(true);
      expect(s.treasury[p]).toBe(income(s, p));
    }
  });
});

describe('land movement', () => {
  it('combat move may only end in enemy territory', () => {
    const s = scenario('germany');
    put(s, 'ussr', 'smolensk', 'infantry');
    const [inf] = put(s, 'germany', 'belorussia', 'infantry');
    const d = destinations(s, [inf]);
    expect(d.has('smolensk')).toBe(true);
    expect(d.has('poland')).toBe(false);
  });

  it('non-combat move stays in friendly territory', () => {
    const s = scenario('germany', 'nonCombatMove');
    const [inf] = put(s, 'germany', 'belorussia', 'infantry');
    const d = destinations(s, [inf]);
    expect(d.has('poland')).toBe(true);
    expect(d.has('smolensk')).toBe(false);
  });

  it('entering empty enemy land captures it', () => {
    const s = scenario('germany');
    const [inf] = put(s, 'germany', 'belorussia', 'infantry');
    expect(moveUnits(s, [inf], 'smolensk').ok).toBe(true);
    expect(s.owner.smolensk).toBe('germany');
    expect(pendingBattles(s)).toEqual([]);
  });

  it('tanks blitz through empty enemy territory, capturing it', () => {
    const s = scenario('germany');
    put(s, 'ussr', 'moscow', 'infantry', 3);
    const [tank] = put(s, 'germany', 'belorussia', 'tank');
    const r = moveUnits(s, [tank], 'moscow');
    expect(r.ok && r.path.length).toBe(2);
    const via = r.ok ? r.path[0] : '';
    expect(['smolensk', 'leningrad']).toContain(via);
    expect(s.owner[via]).toBe('germany');
    expect(pendingBattles(s)).toEqual(['moscow']);
  });

  it('tanks cannot blitz past defended territory, and infantry cannot blitz', () => {
    const s = scenario('germany');
    put(s, 'ussr', 'smolensk', 'infantry');
    put(s, 'ussr', 'leningrad', 'infantry');
    put(s, 'ussr', 'moscow', 'infantry');
    const [tank] = put(s, 'germany', 'belorussia', 'tank');
    expect(destinations(s, [tank]).has('moscow')).toBe(false);
    const t = scenario('germany');
    put(t, 'ussr', 'moscow', 'infantry');
    const [inf] = put(t, 'germany', 'belorussia', 'infantry');
    expect(destinations(t, [inf]).has('moscow')).toBe(false);
  });

  it('neutral territory is off limits unless the option is on', () => {
    const s = scenario('germany');
    const [inf] = put(s, 'germany', 'france', 'infantry');
    expect(destinations(s, [inf]).has('spain')).toBe(false);
    s.options.neutralsAttackable = true;
    expect(destinations(s, [inf]).has('spain')).toBe(true);
  });

  it('units that moved in combat cannot move again in non-combat', () => {
    const s = scenario('germany');
    const [inf] = put(s, 'germany', 'belorussia', 'infantry');
    moveUnits(s, [inf], 'smolensk');
    s.phase = 'nonCombatMove';
    expect(moveUnits(s, [inf], 'belorussia').ok).toBe(false);
  });
});

describe('air movement', () => {
  it('fighters must keep enough range to land', () => {
    const s = scenario('germany');
    put(s, 'ussr', 'smolensk', 'infantry');
    put(s, 'ussr', 'volga', 'infantry');
    const [ftr] = put(s, 'germany', 'poland', 'fighter');
    const d = destinations(s, [ftr]);
    // Smolensk is 2 away with 2 back; Volga is 4 away with no fuel to return.
    expect(d.has('smolensk')).toBe(true);
    expect(d.has('volga')).toBe(false);
  });

  it('aircraft cannot land in territory captured this turn', () => {
    const s = scenario('germany');
    const [inf] = put(s, 'germany', 'belorussia', 'infantry');
    const [ftr] = put(s, 'germany', 'poland', 'fighter');
    moveUnits(s, [inf], 'smolensk');
    s.phase = 'nonCombatMove';
    const d = destinations(s, [ftr]);
    expect(d.has('smolensk')).toBe(false);
    expect(d.has('belorussia')).toBe(true);
  });

  it('fighters may land on a friendly carrier with space, bombers may not', () => {
    const s = scenario('usa', 'nonCombatMove');
    put(s, 'usa', 'sz_hawaii', 'carrier');
    const [ftr] = put(s, 'usa', 'hawaii', 'fighter');
    const [bmb] = put(s, 'usa', 'hawaii', 'bomber');
    expect(destinations(s, [ftr]).has('sz_hawaii')).toBe(true);
    expect(destinations(s, [bmb]).has('sz_hawaii')).toBe(false);
  });

  it('aircraft cannot fly over neutral territory', () => {
    const s = scenario('uk', 'nonCombatMove');
    const [ftr] = put(s, 'uk', 'gibraltar', 'fighter');
    // Gibraltar's only land neighbour is neutral Iberia; reaching France overland is not allowed.
    const d = destinations(s, [ftr]);
    expect(d.has('spain')).toBe(false);
  });
});

describe('naval movement', () => {
  it('enemy warships block passage but can be attacked', () => {
    const s = scenario('uk');
    put(s, 'germany', 'sz_channel', 'destroyer');
    const [ca] = put(s, 'uk', 'sz_western_approaches', 'cruiser');
    const d = destinations(s, [ca]);
    expect(d.has('sz_channel')).toBe(true);
    // North Sea is reachable only around Scotland, not through the Channel.
    expect(d.get('sz_north_sea')).toEqual(['sz_north_atlantic', 'sz_north_sea']);
  });

  it('submarines slip past warships unless a destroyer is present', () => {
    const s = scenario('germany');
    put(s, 'uk', 'sz_western_approaches', 'cruiser');
    const [sub] = put(s, 'germany', 'sz_biscay', 'submarine');
    expect(destinations(s, [sub]).get('sz_north_atlantic')?.length).toBe(2);
    put(s, 'uk', 'sz_mid_atlantic', 'destroyer');
    put(s, 'uk', 'sz_channel', 'destroyer');
    const d = destinations(s, [sub]);
    expect(d.get('sz_north_atlantic')).toEqual(['sz_western_approaches', 'sz_north_atlantic']);
  });

  it('the Suez Canal needs Egypt in friendly hands', () => {
    const s = scenario('uk', 'nonCombatMove');
    const [dd] = put(s, 'uk', 'sz_east_med', 'destroyer');
    expect(destinations(s, [dd]).has('sz_red_sea')).toBe(true);
    s.owner.egypt = 'germany';
    expect(destinations(s, [dd]).has('sz_red_sea')).toBe(false);
  });

  it('unescorted transports cannot sail into enemy warships', () => {
    const s = scenario('uk');
    put(s, 'germany', 'sz_channel', 'destroyer');
    const [tr] = put(s, 'uk', 'sz_western_approaches', 'transport');
    expect(destinations(s, [tr]).has('sz_channel')).toBe(false);
  });
});

describe('transports and amphibious assaults', () => {
  it('loads, sails and lands an invasion force', () => {
    const s = scenario('uk');
    put(s, 'germany', 'france', 'infantry');
    const [tr] = put(s, 'uk', 'sz_western_approaches', 'transport');
    const [inf] = put(s, 'uk', 'united_kingdom', 'infantry');
    const [tank] = put(s, 'uk', 'united_kingdom', 'tank');
    expect(loadTransport(s, tr, [inf, tank]).ok).toBe(true);
    expect(moveUnits(s, [tr], 'sz_channel').ok).toBe(true);
    expect(s.units[inf].loc).toBe('sz_channel');
    expect(unloadTransport(s, tr, 'france').ok).toBe(true);
    expect(s.units[tank].loc).toBe('france');
    expect(s.units[tank].amphibFrom).toBe('sz_channel');
    expect(pendingBattles(s)).toContain('france');
    // Transport is done for the turn.
    expect(moveUnits(s, [tr], 'sz_western_approaches').ok).toBe(false);
  });

  it('enforces capacity: two units, at most one non-infantry', () => {
    const s = scenario('uk', 'nonCombatMove');
    const [tr] = put(s, 'uk', 'sz_channel', 'transport');
    const tanks = put(s, 'uk', 'united_kingdom', 'tank', 2);
    expect(loadTransport(s, tr, tanks).ok).toBe(false);
    const infs = put(s, 'uk', 'united_kingdom', 'infantry', 3);
    expect(loadTransport(s, tr, infs).ok).toBe(false);
    expect(loadTransport(s, tr, infs.slice(0, 2)).ok).toBe(true);
  });

  it('amphibious landing on undefended coast captures it', () => {
    const s = scenario('usa');
    const [tr] = put(s, 'usa', 'sz_canaries', 'transport');
    const [inf] = put(s, 'usa', 'sz_canaries', 'infantry');
    s.units[inf].on = tr;
    expect(unloadTransport(s, tr, 'french_north_africa').ok).toBe(true);
    expect(s.owner.french_north_africa).toBe('usa');
  });
});

describe('captures', () => {
  it('liberated allied territory returns to its original owner', () => {
    const s = scenario('germany');
    captureTerritory(s, 'smolensk', 'germany');
    expect(s.owner.smolensk).toBe('germany');
    captureTerritory(s, 'smolensk', 'uk');
    expect(s.owner.smolensk).toBe('ussr');
  });

  it('a liberated capital returns to its owner, with no treasury changing hands', () => {
    const s = scenario('germany');
    captureTerritory(s, 'moscow', 'germany');
    s.treasury.germany = 40;
    s.treasury.uk = 10;
    captureTerritory(s, 'moscow', 'uk');
    expect(s.owner.moscow).toBe('ussr');
    expect(s.treasury.uk).toBe(10);
    expect(s.treasury.germany).toBe(40);
    // With Moscow back, other liberated Soviet land returns too.
    captureTerritory(s, 'smolensk', 'germany');
    captureTerritory(s, 'smolensk', 'uk');
    expect(s.owner.smolensk).toBe('ussr');
  });

  it('taking a capital seizes its treasury', () => {
    const s = scenario('germany');
    s.treasury.ussr = 30;
    s.treasury.germany = 5;
    captureTerritory(s, 'moscow', 'germany');
    expect(s.treasury.germany).toBe(35);
    expect(s.treasury.ussr).toBe(0);
  });

  it('enemy AA guns are destroyed on capture', () => {
    const s = scenario('germany');
    put(s, 'ussr', 'caucasus', 'aa');
    captureTerritory(s, 'caucasus', 'germany');
    expect(unitsAt(s, 'caucasus').length).toBe(0);
  });
});
