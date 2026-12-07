import { getMap, isSea, UNITS, type GameState, type Power, type UnitType } from '../engine';
import { iconDefs } from './icons';
import geoJson from './mapgeo.json';

interface RegionGeo {
  path: string;
  ax: number;
  ay: number;
  dot?: boolean;
}
interface MapGeo {
  width: number;
  height: number;
  coast: string;
  lands: Record<string, RegionGeo>;
  seas: Record<string, RegionGeo>;
}
const geo = geoJson as MapGeo;

const SVGNS = 'http://www.w3.org/2000/svg';
const UNIT_ORDER: UnitType[] = [
  'infantry', 'artillery', 'tank', 'aa', 'fighter', 'bomber',
  'battleship', 'carrier', 'cruiser', 'destroyer', 'submarine', 'transport',
];
const BADGE_W = 22;
const BADGE_H = 14;
const PER_ROW = 4;

export interface MapEvents {
  click(id: string, ev: MouseEvent): void;
  hover(id: string | null, ev: MouseEvent): void;
}

/** SVG world map with wrap-around panning and zoom. */
export class MapView {
  readonly svg: SVGSVGElement;
  private copies: SVGGElement[] = [];
  private cam = { x: 1500, y: 250, s: 0.6 };
  private size = { w: 1, h: 1 };
  private highlights = new Map<string, Set<string>>();
  private selected: string | null = null;

  constructor(private host: HTMLElement, private events: MapEvents) {
    this.svg = document.createElementNS(SVGNS, 'svg');
    this.svg.classList.add('map');
    this.svg.innerHTML = `<defs>${iconDefs()}<clipPath id="landclip"><path d="${geo.coast}"/></clipPath>
      <filter id="landshade" x="-5%" y="-5%" width="110%" height="110%"><feDropShadow dx="0" dy="1.5" stdDeviation="2" flood-color="#1d2a33" flood-opacity=".45"/></filter>
      <pattern id="waves" width="40" height="22" patternUnits="userSpaceOnUse"><path d="M0 11q10-6 20 0t20 0" fill="none" stroke="#ffffff" stroke-opacity=".07" stroke-width="1.4"/></pattern></defs>`;
    for (const offset of [0, geo.width]) {
      const g = document.createElementNS(SVGNS, 'g');
      g.setAttribute('transform', `translate(${offset},0)`);
      g.innerHTML = this.staticLayers();
      this.svg.appendChild(g);
      this.copies.push(g);
    }
    host.appendChild(this.svg);
    this.bindInput();
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
  }

  get geo() {
    return geo;
  }

  private staticLayers(): string {
    const map = getMap();
    let seas = '';
    for (const s of map.seas) seas += `<path class="region sea" data-id="${s.id}" d="${geo.seas[s.id].path}"/>`;
    let lands = '';
    let dots = '';
    for (const t of map.territories) {
      const g = geo.lands[t.id];
      if (g.dot) dots += `<path class="region land dot" data-id="${t.id}" d="${g.path}"/>`;
      else lands += `<path class="region land" data-id="${t.id}" d="${g.path}"/>`;
    }
    let labels = '';
    for (const t of map.territories) {
      const g = geo.lands[t.id];
      labels += `<g class="label" data-for="${t.id}" transform="translate(${g.ax},${g.ay})">`;
      labels += `<text class="name" y="-3">${esc(t.name)}${t.income ? ` <tspan class="inc">${t.income}</tspan>` : ''}</text>`;
      if (t.city) labels += `<use class="city ${t.capital ? 'capital' : ''}" href="#ico-star" x="-6" y="-26" width="12" height="12"/>`;
      labels += `</g>`;
    }
    for (const s of map.seas) {
      const g = geo.seas[s.id];
      labels += `<g class="label sealabel" data-for="${s.id}" transform="translate(${g.ax},${g.ay})"><text class="name">${esc(s.name)}</text></g>`;
    }
    return `<g class="seas">${seas}</g><rect class="wavefill" x="0" y="0" width="${geo.width}" height="${geo.height}" pointer-events="none"/>
      <g class="lands" clip-path="url(#landclip)" filter="url(#landshade)">${lands}</g>
      <path class="coast" d="${geo.coast}" pointer-events="none"/>
      <g class="dots">${dots}</g>
      <g class="factories"></g><g class="labels">${labels}</g><g class="units"></g>`;
  }

  // -------------------------------------------------------------------------
  // State rendering
  // -------------------------------------------------------------------------

  update(state: GameState) {
    const map = getMap();
    for (const copy of this.copies) {
      for (const el of copy.querySelectorAll<SVGPathElement>('.land')) {
        const o = state.owner[el.dataset.id!];
        el.setAttribute('class', `region land own-${o}${el.classList.contains('dot') ? ' dot' : ''}`);
      }
    }
    // Group units by location -> owner -> type.
    const byLoc = new Map<string, Map<Power, Map<UnitType, { n: number; damaged: number; cargo: number }>>>();
    for (const u of Object.values(state.units)) {
      if (u.on !== undefined) continue; // cargo is shown in the side panel
      let owners = byLoc.get(u.loc);
      if (!owners) byLoc.set(u.loc, (owners = new Map()));
      let types = owners.get(u.owner);
      if (!types) owners.set(u.owner, (types = new Map()));
      const e = types.get(u.t) ?? { n: 0, damaged: 0, cargo: 0 };
      e.n++;
      if (u.hp < UNITS[u.t].hp) e.damaged++;
      types.set(u.t, e);
    }
    for (const u of Object.values(state.units)) {
      if (u.on === undefined) continue;
      const tr = state.units[u.on];
      const e = byLoc.get(u.loc)?.get(tr.owner)?.get('transport');
      if (e) e.cargo++;
    }
    let units = '';
    for (const [loc, owners] of byLoc) {
      const g = isSea(map, loc) ? geo.seas[loc] : geo.lands[loc];
      const badges: string[] = [];
      for (const [owner, types] of owners) {
        for (const t of UNIT_ORDER) {
          const e = types.get(t);
          if (!e) continue;
          badges.push(
            `<g class="badge own-${owner}"><rect width="${BADGE_W}" height="${BADGE_H}" rx="3"/>` +
              `<use href="#ico-${t}" x="2" y="1.5" width="${BADGE_W - 4}" height="${BADGE_H - 3}"/>` +
              (e.n > 1 ? `<text class="count" x="${BADGE_W - 1}" y="${BADGE_H + 1}">${e.n}</text>` : '') +
              (e.damaged ? `<circle class="dmg" cx="3.5" cy="3.5" r="2.2"/>` : '') +
              (e.cargo ? `<text class="cargo" x="1" y="${BADGE_H + 1}">+${e.cargo}</text>` : '') +
              `</g>`,
          );
        }
      }
      const rows = Math.ceil(badges.length / PER_ROW);
      const cols = Math.min(PER_ROW, badges.length);
      const x0 = g.ax - (cols * (BADGE_W + 2)) / 2;
      const y0 = g.ay + 1 - (rows > 2 ? ((rows - 2) * (BADGE_H + 3)) / 2 : 0);
      units += `<g class="stack" data-id="${loc}">`;
      badges.forEach((b, i) => {
        const x = x0 + (i % PER_ROW) * (BADGE_W + 2);
        const y = y0 + Math.floor(i / PER_ROW) * (BADGE_H + 3);
        units += `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)})">${b}</g>`;
      });
      units += `</g>`;
    }
    let factories = '';
    for (const t of map.territories) {
      if (!state.factory[t.id]) continue;
      const g = geo.lands[t.id];
      factories += `<use class="factory-mark" href="#ico-factory" x="${g.ax + (t.city ? 8 : -8)}" y="${g.ay - 25}" width="16" height="10"/>`;
    }
    for (const copy of this.copies) {
      copy.querySelector('.units')!.innerHTML = units;
      copy.querySelector('.factories')!.innerHTML = factories;
    }
    this.applyHighlights();
  }

  /** Mark a set of regions with a CSS class (replacing any earlier set under that class). */
  highlight(cls: string, ids: Iterable<string>) {
    this.highlights.set(cls, new Set(ids));
    this.applyHighlights();
  }

  select(id: string | null) {
    this.selected = id;
    this.applyHighlights();
  }

  private applyHighlights() {
    for (const copy of this.copies) {
      for (const el of copy.querySelectorAll<SVGElement>('.region')) {
        const id = el.dataset.id!;
        for (const [cls, set] of this.highlights) el.classList.toggle(cls, set.has(id));
        el.classList.toggle('selected', id === this.selected);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Camera
  // -------------------------------------------------------------------------

  private resize() {
    const r = this.host.getBoundingClientRect();
    this.size = { w: Math.max(1, r.width), h: Math.max(1, r.height) };
    this.applyCamera();
  }

  private minScale() {
    return Math.max(this.size.w / geo.width, this.size.h / geo.height);
  }

  private applyCamera() {
    const c = this.cam;
    c.s = Math.min(4, Math.max(this.minScale(), c.s));
    const vw = this.size.w / c.s;
    const vh = this.size.h / c.s;
    c.y = Math.max(0, Math.min(geo.height - vh, c.y));
    c.x = ((c.x % geo.width) + geo.width) % geo.width;
    this.svg.setAttribute('viewBox', `${c.x} ${c.y} ${vw} ${vh}`);
    this.svg.classList.toggle('far', c.s < 0.55);
    this.svg.classList.toggle('near', c.s > 1.1);
  }

  /** Centre the view on a location. */
  focus(id: string, scale?: number) {
    const g = geo.lands[id] ?? geo.seas[id];
    if (!g) return;
    if (scale) this.cam.s = scale;
    this.cam.x = g.ax - this.size.w / this.cam.s / 2;
    this.cam.y = g.ay - this.size.h / this.cam.s / 2;
    this.applyCamera();
  }

  zoomBy(f: number, px = this.size.w / 2, py = this.size.h / 2) {
    const c = this.cam;
    const mx = c.x + px / c.s;
    const my = c.y + py / c.s;
    c.s *= f;
    c.s = Math.min(4, Math.max(this.minScale(), c.s));
    c.x = mx - px / c.s;
    c.y = my - py / c.s;
    this.applyCamera();
  }

  private bindInput() {
    let drag: { x: number; y: number; cx: number; cy: number; moved: boolean } | null = null;
    const svg = this.svg;
    svg.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY, cx: this.cam.x, cy: this.cam.y, moved: false };
    });
    window.addEventListener('pointermove', (e) => {
      if (drag && e.buttons) {
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 5) drag.moved = true;
        if (drag.moved) {
          svg.classList.add('dragging');
          this.cam.x = drag.cx - dx / this.cam.s;
          this.cam.y = drag.cy - dy / this.cam.s;
          this.applyCamera();
        }
      }
    });
    window.addEventListener('pointerup', () => {
      svg.classList.remove('dragging');
      setTimeout(() => (drag = null), 0);
    });
    svg.addEventListener('click', (e) => {
      if (drag?.moved) return;
      const id = regionAt(e.target);
      if (id) this.events.click(id, e);
    });
    svg.addEventListener('mousemove', (e) => {
      if (drag?.moved) return;
      this.events.hover(regionAt(e.target), e);
    });
    svg.addEventListener('mouseleave', (e) => this.events.hover(null, e));
    svg.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const r = svg.getBoundingClientRect();
        this.zoomBy(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
      },
      { passive: false },
    );
  }
}

function regionAt(target: EventTarget | null): string | null {
  const el = (target as Element | null)?.closest?.('[data-id]') as HTMLElement | null;
  return el?.dataset.id ?? null;
}

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
