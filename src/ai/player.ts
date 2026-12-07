import { fightAllBattles, type BattleReport } from '../engine/battle';
import type { Rng } from '../engine/rng';
import type { GameState } from '../engine/state';
import { endPhase, research, type TurnEvent } from '../engine/turn';
import { income } from '../engine/state';
import { combatMoves, retreatPolicy } from './attack';
import { makeCtx } from './analysis';
import type { AiConfig } from './config';
import { nonCombatMoves } from './noncombat';
import { placement, purchase } from './purchase';

export interface AiStep {
  phase: GameState['phase'];
  events: TurnEvent[];
  battles: BattleReport[];
  notes: string[];
  ms: number;
}

/** Play the current phase for the power to move, then end the phase. */
export function aiPhase(state: GameState, cfg: AiConfig, rng: Rng): AiStep {
  const t0 = performance.now();
  const phase = state.phase;
  const ctx = makeCtx(state, cfg, rng);
  let battles: BattleReport[] = [];
  switch (phase) {
    case 'research': {
      // Research is a gamble; only a rich power on medium or high spends a little.
      const p = state.current;
      if (cfg.difficulty !== 'low' && state.treasury[p] >= income(state, p) * 1.3 && state.treasury[p] >= 35 && rng.next() < 0.3) {
        research(state, 1, rng);
      }
      break;
    }
    case 'purchase':
      purchase(ctx);
      break;
    case 'combatMove':
      combatMoves(ctx);
      break;
    case 'combat':
      battles = fightAllBattles(state, rng, (loc) => ({ shouldRetreat: retreatPolicy(ctx, loc) }));
      break;
    case 'nonCombatMove':
      nonCombatMoves(ctx);
      break;
    case 'place':
      placement(ctx);
      break;
    default:
      break;
  }
  const events = endPhase(state);
  return { phase, events, battles, notes: ctx.notes, ms: performance.now() - t0 };
}

/** Play the whole turn of the power to move. */
export function aiTurn(state: GameState, cfg: AiConfig, rng: Rng): AiStep[] {
  const who = state.current;
  const round = state.round;
  const steps: AiStep[] = [];
  for (let guard = 0; guard < 12 && !state.winner && state.current === who && state.round === round; guard++) {
    steps.push(aiPhase(state, cfg, rng));
  }
  return steps;
}
