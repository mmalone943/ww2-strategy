// Unit definitions. Values are this game's own balance table.

export type UnitType =
  | 'infantry'
  | 'artillery'
  | 'tank'
  | 'aa'
  | 'factory'
  | 'fighter'
  | 'bomber'
  | 'transport'
  | 'submarine'
  | 'destroyer'
  | 'cruiser'
  | 'carrier'
  | 'battleship';

export type Domain = 'land' | 'air' | 'sea' | 'structure';

export interface UnitStats {
  attack: number;
  defense: number;
  move: number;
  cost: number;
  domain: Domain;
  /** Hits needed to destroy. */
  hp: number;
  /** Does not roll dice and cannot absorb hits while armed units remain. */
  noncombatant?: boolean;
}

export const UNITS: Record<UnitType, UnitStats> = {
  infantry: { attack: 1, defense: 2, move: 1, cost: 3, domain: 'land', hp: 1 },
  artillery: { attack: 2, defense: 2, move: 1, cost: 4, domain: 'land', hp: 1 },
  tank: { attack: 3, defense: 3, move: 2, cost: 6, domain: 'land', hp: 1 },
  aa: { attack: 0, defense: 0, move: 1, cost: 6, domain: 'land', hp: 1, noncombatant: true },
  factory: { attack: 0, defense: 0, move: 0, cost: 15, domain: 'structure', hp: 1, noncombatant: true },
  fighter: { attack: 3, defense: 4, move: 4, cost: 10, domain: 'air', hp: 1 },
  bomber: { attack: 4, defense: 1, move: 6, cost: 12, domain: 'air', hp: 1 },
  transport: { attack: 0, defense: 0, move: 2, cost: 7, domain: 'sea', hp: 1, noncombatant: true },
  submarine: { attack: 2, defense: 1, move: 2, cost: 6, domain: 'sea', hp: 1 },
  destroyer: { attack: 2, defense: 2, move: 2, cost: 8, domain: 'sea', hp: 1 },
  cruiser: { attack: 3, defense: 3, move: 2, cost: 12, domain: 'sea', hp: 1 },
  carrier: { attack: 1, defense: 2, move: 2, cost: 14, domain: 'sea', hp: 2 },
  battleship: { attack: 4, defense: 4, move: 2, cost: 20, domain: 'sea', hp: 2 },
};

export const UNIT_TYPES = Object.keys(UNITS) as UnitType[];

/** Units that may bombard a coastal territory during an amphibious assault. */
export const BOMBARDERS: ReadonlySet<UnitType> = new Set(['cruiser', 'battleship']);

export const TRANSPORT_CAPACITY = 2; // at most one non-infantry unit
export const CARRIER_CAPACITY = 2; // fighters
export const AA_MAX_TARGETS = 3;
