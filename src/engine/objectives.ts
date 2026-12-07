import { allied, type Power } from './powers';
import { enemiesAt, type GameState } from './state';
import { UNITS } from './units';

/** Optional rule: bonus income for national war aims. Our own design. */
export interface Objective {
  id: string;
  power: Power;
  name: string;
  description: string;
  bonus: number;
  met: (s: GameState) => boolean;
}

const holds = (s: GameState, p: Power, ...locs: string[]) => locs.every((l) => allied(s.owner[l], p));
const holdsAny = (s: GameState, p: Power, ...locs: string[]) => locs.some((l) => allied(s.owner[l], p));
const countHeld = (s: GameState, p: Power, locs: string[]) => locs.filter((l) => allied(s.owner[l], p)).length;
/** No enemy warships or submarines in any of the zones. */
const seasClear = (s: GameState, p: Power, ...zones: string[]) =>
  zones.every((z) => enemiesAt(s, z, p).every((u) => UNITS[u.t].domain !== 'sea' || u.t === 'transport'));

export const OBJECTIVES: Objective[] = [
  {
    id: 'ger_atlantic_wall',
    power: 'germany',
    name: 'Atlantic Wall',
    description: 'Axis hold France, the Low Countries and Norway.',
    bonus: 5,
    met: (s) => holds(s, 'germany', 'france', 'low_countries', 'norway'),
  },
  {
    id: 'ger_lebensraum',
    power: 'germany',
    name: 'Drive East',
    description: 'Axis hold at least 3 of Leningrad, Smolensk, Voronezh, Don Basin, Stalingrad, Caucasus, Moscow.',
    bonus: 5,
    met: (s) => countHeld(s, 'germany', ['leningrad', 'smolensk', 'voronezh', 'rostov', 'stalingrad', 'caucasus', 'moscow']) >= 3,
  },
  {
    id: 'ger_oil',
    power: 'germany',
    name: 'Oil Fields',
    description: 'Axis hold the Caucasus, Persia or Iraq.',
    bonus: 5,
    met: (s) => holdsAny(s, 'germany', 'caucasus', 'persia', 'iraq'),
  },
  {
    id: 'ussr_counteroffensive',
    power: 'ussr',
    name: 'Counter-Offensive',
    description: 'Allies hold Belorussia, Ukraine or Poland.',
    bonus: 5,
    met: (s) => holdsAny(s, 'ussr', 'belorussia', 'ukraine', 'poland'),
  },
  {
    id: 'ussr_lend_lease',
    power: 'ussr',
    name: 'Lend-Lease Routes',
    description: 'Allies hold Archangel and Persia, and the Barents Sea is free of Axis ships.',
    bonus: 5,
    met: (s) => holds(s, 'ussr', 'archangel', 'persia') && seasClear(s, 'ussr', 'sz_barents'),
  },
  {
    id: 'jpn_resources',
    power: 'japan',
    name: 'Southern Resources',
    description: 'Axis hold the East Indies, Borneo and Malaya.',
    bonus: 5,
    met: (s) => holds(s, 'japan', 'east_indies', 'borneo', 'malaya'),
  },
  {
    id: 'jpn_perimeter',
    power: 'japan',
    name: 'Defensive Perimeter',
    description: 'Axis hold the Philippines, Caroline, Marshall and Mariana Islands.',
    bonus: 5,
    met: (s) => holds(s, 'japan', 'philippines', 'caroline_islands', 'marshall_islands', 'marianas'),
  },
  {
    id: 'jpn_expansion',
    power: 'japan',
    name: 'Greater Expansion',
    description: 'Axis hold India, Eastern Australia or the Hawaiian Islands.',
    bonus: 5,
    met: (s) => holdsAny(s, 'japan', 'india', 'east_australia', 'hawaii'),
  },
  {
    id: 'uk_empire',
    power: 'uk',
    name: 'Hold the Empire',
    description: 'Allies hold Egypt, India and Eastern Australia.',
    bonus: 5,
    met: (s) => holds(s, 'uk', 'egypt', 'india', 'east_australia'),
  },
  {
    id: 'uk_atlantic',
    power: 'uk',
    name: 'Atlantic Lifeline',
    description: 'No Axis warships or submarines in the North Atlantic or Western Approaches.',
    bonus: 5,
    met: (s) => seasClear(s, 'uk', 'sz_north_atlantic', 'sz_western_approaches'),
  },
  {
    id: 'uk_liberation',
    power: 'uk',
    name: 'Second Front',
    description: 'Allies hold France or Italy.',
    bonus: 5,
    met: (s) => holdsAny(s, 'uk', 'france', 'italy'),
  },
  {
    id: 'usa_torch',
    power: 'usa',
    name: 'North Africa',
    description: 'Allies hold French North Africa or France.',
    bonus: 5,
    met: (s) => holdsAny(s, 'usa', 'french_north_africa', 'france'),
  },
  {
    id: 'usa_philippines',
    power: 'usa',
    name: 'Return to the Philippines',
    description: 'Allies hold the Philippines.',
    bonus: 5,
    met: (s) => holds(s, 'usa', 'philippines'),
  },
  {
    id: 'usa_island_hopping',
    power: 'usa',
    name: 'Island Hopping',
    description: 'Allies hold at least 3 of the Marshall, Caroline, Mariana and Ryukyu Islands and Formosa.',
    bonus: 5,
    met: (s) => countHeld(s, 'usa', ['marshall_islands', 'caroline_islands', 'marianas', 'okinawa', 'formosa']) >= 3,
  },
];

export function objectiveBonus(state: GameState, p: Power): { total: number; met: Objective[] } {
  if (!state.options.nationalObjectives) return { total: 0, met: [] };
  const met = OBJECTIVES.filter((o) => o.power === p && o.met(state));
  return { total: met.reduce((s, o) => s + o.bonus, 0), met };
}
