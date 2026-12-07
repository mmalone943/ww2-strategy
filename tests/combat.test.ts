import { describe, expect, it } from 'vitest';
import { resolveBattle, units, defaultCasualtyOrder, unit } from '../src/engine/combat';
import { estimateBattle } from '../src/engine/estimate';
import { createRng } from '../src/engine/rng';

describe('dice', () => {
  it('is reproducible from a seed and fair', () => {
    const a = createRng(7);
    const b = createRng(7);
    const counts = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < 60000; i++) {
      const x = a.d6();
      expect(x).toBe(b.d6());
      counts[x - 1]++;
    }
    for (const c of counts) expect(Math.abs(c - 10000)).toBeLessThan(400);
  });
});

describe('casualty order', () => {
  it('soaks with battleships first, then loses the cheapest unit', () => {
    const order = defaultCasualtyOrder('defender', units({ fighter: 1, battleship: 1, destroyer: 1 }), false);
    expect(order.map((u) => u.t)).toEqual(['battleship', 'destroyer', 'fighter']);
  });
  it('attacker keeps a land unit to capture with', () => {
    const order = defaultCasualtyOrder('attacker', units({ infantry: 1, fighter: 2 }), true);
    expect(order[order.length - 1].t).toBe('infantry');
  });
});

describe('battles', () => {
  it('overwhelming attack wins and captures', () => {
    const r = resolveBattle(
      { kind: 'land', attackers: units({ tank: 10 }), defenders: units({ infantry: 1 }) },
      createRng(1),
    );
    expect(r.winner).toBe('attacker');
    expect(r.captured).toBe(true);
    expect(r.defenderLoss).toBe(3);
  });

  it('air-only attackers win but cannot capture', () => {
    const r = resolveBattle(
      { kind: 'land', attackers: units({ bomber: 6 }), defenders: units({ infantry: 1 }) },
      createRng(2),
    );
    expect(r.winner).toBe('attacker');
    expect(r.captured).toBe(false);
  });

  it('battleship needs two hits', () => {
    const lowLuck = { lowLuck: true };
    // 2 fighters attacking: 6 power => exactly 1 hit under low luck.
    const r = resolveBattle(
      { kind: 'sea', attackers: units({ fighter: 2 }), defenders: units({ battleship: 1 }), maxRounds: 1, ...lowLuck },
      createRng(3),
    );
    expect(r.defenders.length).toBe(1);
    expect(r.defenders[0].hp).toBe(1);
  });

  it('subs and aircraft alone cannot hit each other (stalemate)', () => {
    const r = resolveBattle(
      { kind: 'sea', attackers: units({ fighter: 2 }), defenders: units({ submarine: 1 }) },
      createRng(4),
    );
    expect(r.winner).toBe('draw');
    expect(r.rounds).toBe(0);
  });

  it('a destroyer lets aircraft hit submarines', () => {
    const est = estimateBattle(
      { kind: 'sea', attackers: units({ fighter: 4, destroyer: 1 }), defenders: units({ submarine: 1 }) },
      500,
    );
    expect(est.attackerWin).toBeGreaterThan(0.9);
  });

  it('unescorted transports are destroyed', () => {
    const r = resolveBattle(
      { kind: 'sea', attackers: units({ destroyer: 1 }), defenders: units({ transport: 3 }) },
      createRng(5),
    );
    expect(r.winner).toBe('attacker');
    expect(r.defenderLoss).toBe(21);
    expect(r.attackerLoss).toBe(0);
  });

  it('AA guns can only shoot aircraft and are lost with the territory', () => {
    const r = resolveBattle(
      { kind: 'land', attackers: units({ tank: 5 }), defenders: units({ aa: 1 }) },
      createRng(6),
    );
    expect(r.winner).toBe('attacker');
    expect(r.attackerLoss).toBe(0);
    expect(r.defenderLoss).toBe(6);
  });

  it('artillery boosts infantry on attack', () => {
    const plain = estimateBattle({ kind: 'land', attackers: units({ infantry: 3 }), defenders: units({ infantry: 2 }) }, 3000);
    const supported = estimateBattle(
      { kind: 'land', attackers: units({ infantry: 2, artillery: 1 }), defenders: units({ infantry: 2 }) },
      3000,
    );
    expect(supported.attackerWin).toBeGreaterThan(plain.attackerWin);
  });

  it('attacker can retreat', () => {
    const r = resolveBattle(
      {
        kind: 'land',
        attackers: units({ tank: 8 }),
        defenders: units({ infantry: 10 }),
        shouldRetreat: () => true,
      },
      createRng(8),
    );
    expect(r.retreated).toBe(true);
    expect(r.winner).toBe('defender');
    expect(r.rounds).toBe(1);
  });

  it('bombardment adds first-round attack', () => {
    const base = { kind: 'land' as const, attackers: units({ infantry: 2 }), defenders: units({ infantry: 2 }) };
    const without = estimateBattle(base, 3000);
    const withBb = estimateBattle({ ...base, bombard: ['battleship', 'cruiser'] }, 3000);
    expect(withBb.attackerWin).toBeGreaterThan(without.attackerWin + 0.1);
  });

  it('low luck gives the expected hits', () => {
    // 6 infantry defending = 12 power = exactly 2 hits per round.
    const r = resolveBattle(
      { kind: 'land', attackers: units({ infantry: 5 }), defenders: units({ infantry: 6 }), maxRounds: 1, lowLuck: true, shouldRetreat: () => true },
      createRng(9),
    );
    expect(r.attackers.length).toBe(3);
  });

  it('does not mutate the setup', () => {
    const attackers = [unit('battleship')];
    resolveBattle({ kind: 'sea', attackers, defenders: units({ destroyer: 3 }) }, createRng(10));
    expect(attackers[0].hp).toBe(2);
  });
});

describe('estimator', () => {
  it('matches known odds: 1 tank vs 1 infantry', () => {
    // Exact: attacker wins p(1-q)/(p+q-pq) = 0.5, mutual kill pq/(p+q-pq) = 0.25 (p=1/2, q=1/3).
    const e = estimateBattle({ kind: 'land', attackers: units({ tank: 1 }), defenders: units({ infantry: 1 }) }, 20000);
    expect(e.attackerWin).toBeCloseTo(0.5, 1);
    expect(e.draw).toBeCloseTo(0.25, 1);
  });

  it('is fast enough for the AI', () => {
    const setup = {
      kind: 'land' as const,
      attackers: units({ infantry: 8, artillery: 4, tank: 6, fighter: 3, bomber: 1 }),
      defenders: units({ infantry: 12, tank: 3, fighter: 2, aa: 1 }),
    };
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) estimateBattle(setup, 300);
    const msPerEstimate = (performance.now() - t0) / 20;
    expect(msPerEstimate).toBeLessThan(25);
    console.log(`estimate (22 vs 18 units, 300 runs): ${msPerEstimate.toFixed(2)} ms`);
  });
});
