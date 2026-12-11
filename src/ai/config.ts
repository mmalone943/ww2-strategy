import { TEAM, type Power } from '../engine/powers';
import type { UnitType } from '../engine/units';

export type Difficulty = 'low' | 'medium' | 'high';

/**
 * How well the AI plays. Difficulty never changes income or dice: it only
 * changes how carefully the AI thinks.
 */
export interface Skill {
  /** Capture chance an attack should reach before it is launched. */
  attackGoal: number;
  /** Lowest capture chance the AI will accept for a valuable target. */
  attackFloor: number;
  /** Chance of holding the capital the AI aims for. */
  capitalGoal: number;
  /** Chance of holding other factories and key territories. */
  keyGoal: number;
  /** Weigh enemy counter-attacks against captured territory and exposed units. */
  counterAttacks: boolean;
  /** Plan amphibious assaults (low only ferries troops to friendly coasts). */
  amphibious: boolean;
  /** Reinforce allies' key territories and coordinate with them. */
  alliance: 'none' | 'capitals' | 'full';
  /** Look for decisive fleet battles and keep fleets concentrated. */
  navalPlanning: boolean;
  /** Random noise added to choices (0 = none). */
  noise: number;
  /** Attacks are considered only for this many best targets each pass. */
  breadth: number;
  /** Buy a factory on a far front when it pays off. */
  factories: boolean;
}

export const SKILL: Record<Difficulty, Skill> = {
  low: {
    attackGoal: 0.6,
    attackFloor: 0.5,
    capitalGoal: 0.6,
    keyGoal: 0.35,
    counterAttacks: false,
    amphibious: false,
    alliance: 'none',
    navalPlanning: false,
    noise: 0.35,
    breadth: 6,
    factories: false,
  },
  medium: {
    attackGoal: 0.7,
    attackFloor: 0.58,
    capitalGoal: 0.85,
    keyGoal: 0.6,
    counterAttacks: true,
    amphibious: true,
    alliance: 'capitals',
    navalPlanning: true,
    noise: 0.1,
    breadth: 14,
    factories: true,
  },
  high: {
    attackGoal: 0.72,
    attackFloor: 0.58,
    capitalGoal: 0.93,
    keyGoal: 0.7,
    counterAttacks: true,
    amphibious: true,
    alliance: 'full',
    navalPlanning: true,
    noise: 0,
    breadth: 40,
    factories: true,
  },
};

/**
 * A power's style of war. With historical style off every power uses the
 * neutral doctrine; with it on each follows its historical approach, while
 * the planner still avoids outright blunders.
 */
export interface Doctrine {
  /** Relative weights for land purchases. */
  landMix: Partial<Record<UnitType, number>>;
  /** Share of spending on aircraft once defence is covered (0-1). */
  airShare: number;
  /** Share of spending on the navy and transports (0-1). */
  navyShare: number;
  /** Extra value on targets: territory ids or owning powers. */
  targetBias: Record<string, number>;
  /** Added to the attack goal (negative = bolder). */
  boldness: number;
  /** Territories to hold like a factory, beyond the usual ones. */
  holdKey: string[];
  /** Weight on destroying enemy fleets (1 = plain value). */
  fleetHunting: number;
  /** For powers fighting on two oceans: share of effort for the Atlantic/Europe. */
  europeFirst?: number;
  /** Fly bombing raids on enemy factories when it pays. */
  bombing: number;
  /** Mass free troops next to the enemy's main army for a combined strike the next turn. */
  counterOffensive?: boolean;
  /**
   * How much an enemy counter-attack on a captured territory weighs when choosing attacks
   * (0 = ignore it). The Axis must strike before Allied production takes over; the Allies can wait.
   */
  counterWeight?: number;
  /** Short description shown in the setup screen. */
  summary: string;
}

const NEUTRAL: Doctrine = {
  landMix: { infantry: 5, artillery: 2, tank: 2 },
  airShare: 0.12,
  navyShare: 0.25,
  targetBias: {},
  boldness: 0,
  holdKey: [],
  fleetHunting: 1.2,
  bombing: 0.5,
  summary: 'Plays to win: no national style.',
};

export const HISTORICAL: Record<Power, Doctrine> = {
  germany: {
    landMix: { infantry: 4, artillery: 2, tank: 4 },
    airShare: 0.18,
    navyShare: 0.08,
    targetBias: { ussr: 1.35, moscow: 12, stalingrad: 6, caucasus: 4, leningrad: 4, egypt: 3 },
    boldness: -0.06,
    holdKey: ['france', 'italy'],
    fleetHunting: 1,
    bombing: 0.4,
    summary: 'Armoured blitz with air support, main effort against the Soviet Union.',
  },
  ussr: {
    landMix: { infantry: 8, artillery: 2, tank: 1 },
    airShare: 0.05,
    navyShare: 0,
    targetBias: { germany: 1.1, ukraine: 3, belorussia: 2, poland: 2, north_germany: 10 },
    boldness: 0.07,
    holdKey: ['leningrad', 'stalingrad'],
    fleetHunting: 0.5,
    bombing: 0,
    counterOffensive: true,
    summary: 'Masses of infantry, trades space for time, then counter-attacks.',
  },
  japan: {
    landMix: { infantry: 5, artillery: 2, tank: 2 },
    airShare: 0.15,
    navyShare: 0.4,
    targetBias: { usa: 1.15, india: 8, west_china: 4, hawaii: 6, philippines: 2, east_australia: 4 },
    boldness: -0.05,
    holdKey: ['manchuria', 'east_indies', 'philippines', 'malaya'],
    fleetHunting: 2.2,
    bombing: 0.3,
    summary: 'Strikes the US Pacific fleet early, seizes islands and coasts, then drives on India and China.',
  },
  uk: {
    landMix: { infantry: 5, artillery: 2, tank: 2 },
    airShare: 0.15,
    navyShare: 0.35,
    targetBias: { germany: 1.15, libya: 3, french_north_africa: 3, france: 5, norway: 2 },
    boldness: 0.03,
    holdKey: ['india', 'egypt', 'east_australia', 'persia'],
    fleetHunting: 1.4,
    bombing: 1,
    summary: 'Guards the fleet and the Empire, holds India and Egypt, bombs Germany, prepares a landing in Europe.',
  },
  usa: {
    landMix: { infantry: 4, artillery: 2, tank: 3 },
    airShare: 0.16,
    navyShare: 0.4,
    targetBias: { germany: 1.15, france: 5, french_north_africa: 3, norway: 2, philippines: 2 },
    boldness: 0,
    holdKey: ['hawaii', 'west_china'],
    fleetHunting: 1.3,
    europeFirst: 0.65,
    bombing: 0.8,
    summary: 'Builds up industry, Europe first, large amphibious landings; holds the line in the Pacific.',
  },
};

export function doctrineFor(p: Power, historical: boolean): Doctrine {
  const counterWeight = TEAM[p] === 'axis' ? 0 : 0.15;
  if (historical) return { ...HISTORICAL[p], counterWeight };
  // Without national style the US still has to split its effort; it decides by threat.
  return { ...NEUTRAL, holdKey: NEUTRAL_KEYS[p], counterOffensive: p === 'ussr', counterWeight, navyShare: p === 'ussr' ? 0 : p === 'germany' ? 0.08 : NEUTRAL.navyShare };
}

/** Territories any sensible player of each power protects. */
const NEUTRAL_KEYS: Record<Power, string[]> = {
  germany: ['france', 'italy'],
  ussr: [],
  japan: ['manchuria'],
  uk: ['india', 'egypt'],
  usa: [],
};

export interface AiConfig {
  difficulty: Difficulty;
  historical: boolean;
}
