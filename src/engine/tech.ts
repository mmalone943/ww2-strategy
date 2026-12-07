import type { TechMods } from './combat';
import type { UnitType } from './units';

export type TechId = 'jetFighters' | 'superSubs' | 'heavyBombers' | 'radar' | 'longRangeAircraft' | 'improvedShipyards';

export const TECHS: Record<TechId, { name: string; description: string }> = {
  jetFighters: { name: 'Jet Fighters', description: 'Fighters defend at 5.' },
  superSubs: { name: 'Super Submarines', description: 'Submarines attack at 3.' },
  heavyBombers: { name: 'Heavy Bombers', description: 'Bombers roll two dice when attacking and bombing.' },
  radar: { name: 'Radar', description: 'Anti-aircraft guns hit on 1 or 2.' },
  longRangeAircraft: { name: 'Long-Range Aircraft', description: 'Fighters and bombers get +2 movement.' },
  improvedShipyards: { name: 'Improved Shipyards', description: 'Naval units are cheaper to build.' },
};

export const TECH_IDS = Object.keys(TECHS) as TechId[];
export const RESEARCH_DIE_COST = 5;

export const SHIPYARD_COST: Partial<Record<UnitType, number>> = {
  transport: 6,
  submarine: 5,
  destroyer: 7,
  cruiser: 10,
  carrier: 12,
  battleship: 17,
};

export function combatMods(techs: readonly TechId[]): TechMods {
  return {
    jetFighters: techs.includes('jetFighters'),
    superSubs: techs.includes('superSubs'),
    heavyBombers: techs.includes('heavyBombers'),
    radar: techs.includes('radar'),
  };
}
