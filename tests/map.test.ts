import { describe, expect, it } from 'vitest';
import { buildMap } from '../src/engine/map/graph';
import { TURN_ORDER } from '../src/engine/powers';

const map = buildMap();

function connected(start: string, ok: (id: string) => boolean): Set<string> {
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const n of map.neighbors[cur]) {
      if (!seen.has(n) && ok(n)) {
        seen.add(n);
        queue.push(n);
      }
    }
  }
  return seen;
}

describe('world map', () => {
  it('has a 1942-scale size', () => {
    expect(map.territories.length).toBeGreaterThanOrEqual(90);
    expect(map.seas.length).toBeGreaterThanOrEqual(55);
  });

  it('every location is reachable from every other', () => {
    const all = Object.keys(map.locations);
    expect(connected(all[0], () => true).size).toBe(all.length);
  });

  it('all sea zones form one ocean network (via canals)', () => {
    const seas = map.seas.map((s) => s.id).filter((id) => id !== 'sz_black_sea');
    const reached = connected(seas[0], (id) => map.locations[id].kind === 'sea');
    for (const s of seas) expect(reached.has(s), s).toBe(true);
  });

  it('adjacency is symmetric', () => {
    for (const [id, ns] of Object.entries(map.neighbors)) {
      for (const n of ns) expect(map.neighbors[n], `${id} -> ${n}`).toContain(id);
    }
  });

  it('every power has exactly one capital, with a factory', () => {
    for (const p of TURN_ORDER) {
      const caps = map.territories.filter((t) => t.startOwner === p && t.capital);
      expect(caps.length, p).toBe(1);
      expect(caps[0].startFactory).toBe(true);
    }
  });

  it('islands and coastal factories touch the sea', () => {
    for (const t of map.territories) {
      if (t.land.length === 0 || t.startFactory) {
        if (t.id === 'moscow' || t.id === 'urals' || t.id === 'south_germany' || t.id === 'central_usa' || t.id === 'manchuria') continue;
        expect(t.seas.length, t.id).toBeGreaterThan(0);
      }
    }
  });

  it('has victory cities split between the sides', () => {
    const axis = map.territories.filter((t) => t.city && (t.startOwner === 'germany' || t.startOwner === 'japan'));
    const allies = map.territories.filter((t) => t.city && ['ussr', 'uk', 'usa'].includes(t.startOwner));
    expect(axis.length).toBeGreaterThanOrEqual(8);
    expect(allies.length).toBeGreaterThanOrEqual(10);
  });

  it('reports starting income per power', () => {
    const income: Record<string, number> = {};
    for (const t of map.territories) income[t.startOwner] = (income[t.startOwner] ?? 0) + t.income;
    console.log('starting income', income);
    expect(income.germany).toBeGreaterThan(30);
    expect(income.usa).toBeGreaterThan(30);
  });
});
