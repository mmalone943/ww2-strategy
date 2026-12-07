import { describe, expect, it } from 'vitest';
import { aiPhase, battleOdds, type AiConfig, type Difficulty } from '../src/ai';
import { createRng, newGame, TEAM, type Power } from '../src/engine';

function play(seed: number, rounds: number, diff: Difficulty, historical: boolean) {
  const s = newGame({ seed });
  const rng = createRng(seed);
  const cfg = (_p: Power): AiConfig => ({ difficulty: diff, historical });
  let maxTurnMs = 0;
  while (!s.winner && s.round <= rounds) {
    const p = s.current, r = s.round;
    let ms = 0;
    let guard = 0;
    while (s.current === p && s.round === r && !s.winner) {
      ms += aiPhase(s, cfg(p), rng).ms;
      if (++guard > 20) throw new Error(`AI stuck in ${s.phase} for ${p}`);
    }
    maxTurnMs = Math.max(maxTurnMs, ms);
  }
  return { s, maxTurnMs };
}

describe('AI players', () => {
  it('plays a full high-difficulty game legally and quickly', () => {
    const { s, maxTurnMs } = play(7, 4, 'high', true);
    expect(s.round > 4 || !!s.winner).toBe(true);
    expect(maxTurnMs).toBeLessThan(5000);
    for (const p of Object.keys(s.treasury) as Power[]) expect(s.treasury[p]).toBeGreaterThanOrEqual(0);
  }, 120_000);

  it('plays low difficulty without historical doctrine', () => {
    const { s } = play(11, 3, 'low', false);
    expect(s.round > 3 || !!s.winner).toBe(true);
    expect(TEAM[s.current]).toBeDefined();
  }, 120_000);

  it('computes sensible battle odds', () => {
    const strong = battleOdds({ kind: 'land', attackers: Array<'tank'>(6).fill('tank'), defenders: ['infantry', 'infantry'] });
    const weak = battleOdds({ kind: 'land', attackers: ['infantry'], defenders: Array<'infantry'>(4).fill('infantry') });
    expect(strong.win).toBeGreaterThan(0.95);
    expect(weak.win).toBeLessThan(0.05);
  });
});
