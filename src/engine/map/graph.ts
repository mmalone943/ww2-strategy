import type { Owner } from '../powers';
import { CANALS, LANDS, SEAS, type CanalDef } from './data';

export interface Territory {
  id: string;
  name: string;
  kind: 'land';
  startOwner: Owner;
  income: number;
  lon: number;
  lat: number;
  capital: boolean;
  city?: string;
  startFactory: boolean;
  /** Neighbouring land territories. */
  land: string[];
  /** Sea zones touching this territory's coast. */
  seas: string[];
}

export interface SeaZone {
  id: string;
  name: string;
  kind: 'sea';
  lon: number;
  lat: number;
  /** Neighbouring sea zones (canal links included; usability is checked at move time). */
  seas: string[];
  coast: string[];
}

export type Location = Territory | SeaZone;

export interface GameMap {
  locations: Record<string, Location>;
  territories: Territory[];
  seas: SeaZone[];
  canals: CanalDef[];
  /** Canal that governs the passage between two sea zones, keyed "a|b". */
  canalBetween: Map<string, CanalDef>;
  /** Unified adjacency (land-land, land-sea, sea-sea), used for aircraft. */
  neighbors: Record<string, string[]>;
}

export class MapError extends Error {}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

function addEdge(list: Record<string, Set<string>>, a: string, b: string) {
  (list[a] ??= new Set()).add(b);
  (list[b] ??= new Set()).add(a);
}

export function buildMap(): GameMap {
  const locations: Record<string, Location> = {};
  const errors: string[] = [];
  for (const l of LANDS) {
    if (locations[l.id]) errors.push(`duplicate id ${l.id}`);
    locations[l.id] = {
      id: l.id,
      name: l.name,
      kind: 'land',
      startOwner: l.owner,
      income: l.income,
      lon: l.lon,
      lat: l.lat,
      capital: !!l.capital,
      city: l.city,
      startFactory: !!l.factory,
      land: [],
      seas: [],
    };
  }
  for (const s of SEAS) {
    if (locations[s.id]) errors.push(`duplicate id ${s.id}`);
    locations[s.id] = { id: s.id, name: s.name, kind: 'sea', lon: s.lon, lat: s.lat, seas: [], coast: [] };
  }

  const landLand: Record<string, Set<string>> = {};
  const seaSea: Record<string, Set<string>> = {};
  const landSea: Record<string, Set<string>> = {};
  const check = (from: string, to: string, kind: 'land' | 'sea') => {
    const loc = locations[to];
    if (!loc) errors.push(`${from}: unknown neighbour ${to}`);
    else if (loc.kind !== kind) errors.push(`${from}: ${to} is not ${kind}`);
    if (from === to) errors.push(`${from}: adjacent to itself`);
    return !!loc && loc.kind === kind && from !== to;
  };
  for (const l of LANDS) for (const n of l.land) if (check(l.id, n, 'land')) addEdge(landLand, l.id, n);
  for (const s of SEAS) {
    for (const n of s.sea) if (check(s.id, n, 'sea')) addEdge(seaSea, s.id, n);
    for (const c of s.coast) if (check(s.id, c, 'land')) addEdge(landSea, s.id, c);
  }
  const canalBetween = new Map<string, CanalDef>();
  for (const c of CANALS) {
    const [a, b] = c.seas;
    if (!check(c.name, a, 'sea') || !check(c.name, b, 'sea') || !check(c.name, c.controlledBy, 'land')) continue;
    addEdge(seaSea, a, b);
    canalBetween.set(pairKey(a, b), c);
  }

  const neighbors: Record<string, string[]> = {};
  for (const loc of Object.values(locations)) {
    if (loc.kind === 'land') {
      loc.land = [...(landLand[loc.id] ?? [])].sort();
      loc.seas = [...(landSea[loc.id] ?? [])].sort();
      neighbors[loc.id] = [...loc.land, ...loc.seas];
      const def = LANDS.find((d) => d.id === loc.id)!;
      if (def.island && loc.land.length) errors.push(`${loc.id}: island has land neighbours`);
      if (loc.land.length === 0 && loc.seas.length === 0) errors.push(`${loc.id}: unreachable`);
    } else {
      loc.seas = [...(seaSea[loc.id] ?? [])].sort();
      loc.coast = [...(landSea[loc.id] ?? [])].sort();
      neighbors[loc.id] = [...loc.seas, ...loc.coast];
    }
  }
  if (errors.length) throw new MapError(errors.join('\n'));

  const territories = Object.values(locations).filter((l): l is Territory => l.kind === 'land');
  const seas = Object.values(locations).filter((l): l is SeaZone => l.kind === 'sea');
  return { locations, territories, seas, canals: CANALS, canalBetween, neighbors };
}

export const canalKey = pairKey;

let cached: GameMap | null = null;
/** The map is immutable, so one shared instance is used everywhere. */
export function getMap(): GameMap {
  return (cached ??= buildMap());
}

export const isLand = (m: GameMap, id: string): boolean => m.locations[id]?.kind === 'land';
export const isSea = (m: GameMap, id: string): boolean => m.locations[id]?.kind === 'sea';
export const territory = (m: GameMap, id: string) => m.locations[id] as Territory;
export const seaZone = (m: GameMap, id: string) => m.locations[id] as SeaZone;
