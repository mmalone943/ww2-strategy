import type { UnitType } from '../engine';

/**
 * Original unit silhouettes, side view, drawn on a 32x20 grid.
 * Rendered as <symbol>s and reused everywhere.
 */
export const UNIT_ICON: Record<UnitType, string> = {
  infantry:
    // Soldier with helmet and rifle
    'M14 2.5c2.6 0 4.4 1.4 4.6 3.4H9.4c.2-2 2-3.4 4.6-3.4zM11 6.8h6v2.6c0 1.3-1.3 2.2-3 2.2s-3-.9-3-2.2zM9.5 12h9l1.2 4.5h-2.6l-.4 3H15v-3h-2v3h-1.7l-.4-3H8.3zM20 3.2l1.1-.4 1.6 9.8-1.1.3z',
  artillery:
    // Field gun: barrel, shield, wheel and trail
    'M8 9.5l17-5 .6 1.9-17 5zM9 8h5v5H9zM12 18.5a4.2 4.2 0 1 1 0-8.4 4.2 4.2 0 0 1 0 8.4zm0-2.4a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6zM3 17.5l6-4 1 1.3-6 4z',
  tank:
    // Hull, turret, gun and tracks
    'M3 12.5h26l-2.5 5.5H5.5zM9 8h11l1.5 4.5H8zM20 9h10v1.6H20zM6.5 15.3a1.3 1.3 0 1 0 0 .1zm4.5 0a1.3 1.3 0 1 0 0 .1zm4.5 0a1.3 1.3 0 1 0 0 .1zm4.5 0a1.3 1.3 0 1 0 0 .1zm4.5 0a1.3 1.3 0 1 0 0 .1z',
  aa:
    // Anti-aircraft gun: twin barrels pointing up on a platform
    'M6 15h20v3H6zM10 11h12v4H10zM14 11l5-9 1.6.9-5 9zM17 11.5l5-8.5 1.5.9-5 8.5z',
  factory:
    // Saw-tooth roof and chimneys
    'M3 19V9l6 4V9l6 4V9l6 4V3h3v4h2V3h3v16z',
  fighter:
    // Single-engine fighter, top view
    'M16 1.5c1 0 1.6 1.2 1.6 3V8l12 3.5v2l-12-1.5v4l3.5 2.2v1.3L16 18.6l-5.1.9v-1.3l3.5-2.2v-4l-12 1.5v-2l12-3.5V4.5c0-1.8.6-3 1.6-3z',
  bomber:
    // Four-engine bomber, top view
    'M16 1c1.2 0 1.8 1.2 1.8 3v4.5L31 11v2l-13.2-1v4.5l4.2 2v1.4L16 18.8l-6 1.1v-1.4l4.2-2V12L1 13v-2l13.2-2.5V4c0-1.8.6-3 1.8-3zM5.5 9.5h2v3h-2zm4.5-.8h2v3h-2zm10 0h2v3h-2zm4.5.8h2v3h-2z',
  transport:
    // Cargo ship
    'M2 13h28l-3.5 5.5h-21zM6 9h7v4H6zM15 7h6v6h-6zM22 5h3v8h-3z',
  submarine:
    // Hull with conning tower
    'M2 13c3-3 25-3 28 0-3 3-25 3-28 0zM13 7.5h6l1 3.5h-8zM15.5 4h1v3.5h-1z',
  destroyer:
    // Slim hull, single stack and gun
    'M1 13h30l-4 4.5H5zM12 9.5h7V13h-7zM14 6.5h3v3h-3zM21 11h6v2h-6zM5 11.2h6v1.8H5z',
  cruiser:
    // Two turrets and superstructure
    'M1 12.5h30l-3.5 5.5H4.5zM11 8h9v4.5h-9zM13.5 5h3.5v3h-3.5zM4 10.5h5v2H4zM22 10.5h5v2h-5zM2 10.8h3v1H2zM26 10.8h4v1h-4z',
  carrier:
    // Flat deck with island
    'M1 11.5h30l-2 2.5-2.5 4.5H6.5L4 14zM20 6h4v5.5h-4zM21.5 3.5h1v2.5h-1z',
  battleship:
    // Heavy hull, three turrets, tall tower
    'M1 12h30l-3.5 6.5h-23zM12 7h8v5h-8zM14 3h4v4h-4zM3 9.5h6V12H3zM23 9.5h6V12h-6zM9.5 10h2.5v2H9.5zM0 10h3.5v.9H0zM28.5 10H32v.9h-3.5z',
};

export const UNIT_LABEL: Record<UnitType, string> = {
  infantry: 'Infantry',
  artillery: 'Artillery',
  tank: 'Tank',
  aa: 'AA Gun',
  factory: 'Factory',
  fighter: 'Fighter',
  bomber: 'Bomber',
  transport: 'Transport',
  submarine: 'Submarine',
  destroyer: 'Destroyer',
  cruiser: 'Cruiser',
  carrier: 'Carrier',
  battleship: 'Battleship',
};

/** SVG <symbol> definitions for all unit icons, plus map markers. */
export function iconDefs(): string {
  let out = '';
  for (const [t, d] of Object.entries(UNIT_ICON)) {
    out += `<symbol id="ico-${t}" viewBox="0 0 32 20"><path d="${d}"/></symbol>`;
  }
  // Five-pointed star for victory cities.
  out +=
    '<symbol id="ico-star" viewBox="0 0 20 20"><path d="M10 1l2.6 6 6.4.6-4.9 4.3 1.5 6.3L10 15l-5.6 3.2 1.5-6.3L1 7.6l6.4-.6z"/></symbol>';
  return out;
}

/** Standalone inline SVG of a unit icon for HTML panels. */
export function iconSvg(t: UnitType, cls = 'ico'): string {
  return `<svg class="${cls}" viewBox="0 0 32 20" aria-hidden="true"><use href="#ico-${t}"/></svg>`;
}
