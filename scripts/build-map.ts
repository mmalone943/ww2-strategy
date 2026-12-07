/**
 * Builds the map artwork (src/ui/mapgeo.json) from Natural Earth coastlines
 * (public domain, via the world-atlas package) and our own territory list.
 *
 * Method: rasterise land on a 0.25-degree grid, grow each territory from its
 * seed points across its own landmass (nearest-seed, connectivity aware),
 * do the same for sea zones across water, trace region outlines, smooth them,
 * and project them. Land regions are also extended out to sea so that, once
 * clipped by the real coastline in the browser, coasts are exact.
 *
 * Run: npm run build:map
 */
import { contours } from 'd3-contour';
import { readFileSync, writeFileSync } from 'node:fs';
import { feature } from 'topojson-client';
import type { MultiPolygon, Polygon, Position } from 'geojson';
import { LANDS, SEAS } from '../src/engine/map/data';

// ---------------------------------------------------------------------------
// Grid and projection
// ---------------------------------------------------------------------------
const RES = 4; // cells per degree
const SEAM = -165; // longitude of the left/right map edge (wraps)
const LAT_TOP = 80;
const LAT_BOTTOM = -58;
const W = 360 * RES;
const H = (LAT_TOP - LAT_BOTTOM) * RES;
const K = 10; // output units per degree of longitude

const toRad = Math.PI / 180;
const miller = (lat: number) => 1.25 * Math.log(Math.tan(Math.PI / 4 + 0.4 * lat * toRad)) / toRad;
const Y_TOP = miller(LAT_TOP);
const OUT_W = 360 * K;
const OUT_H_RAW = (Y_TOP - miller(LAT_BOTTOM)) * K;

/** Shifted longitude (0..360 from the seam). */
const shift = (lon: number) => (((lon - SEAM) % 360) + 360) % 360;
const rawX = (s: number) => s * K;
const rawY = (lat: number) => (Y_TOP - miller(Math.max(LAT_BOTTOM, Math.min(LAT_TOP, lat)))) * K;

/**
 * Smooth lens that enlarges Europe (as wargame maps do) so its many small
 * territories have room for units. Displacement fades to zero far away, so
 * the rest of the world and the wrap-around seam are unchanged.
 */
const LENS = { cx: rawX(shift(22)), cy: rawY(50), sigma: 430, k: 1.05 };
function lens(x: number, y: number): [number, number] {
  // Europe is far from the seam, so no wrap-around is needed here.
  const dx = x - LENS.cx;
  const dy = y - LENS.cy;
  const d2 = (dx * dx + dy * dy) / (LENS.sigma * LENS.sigma);
  const f = 1 + LENS.k * Math.exp(-d2);
  return [LENS.cx + dx * f, LENS.cy + dy * f];
}
// The lens pushes northern Europe upward; shift the map down to keep it all.
let Y_SHIFT = 0;
for (let x = 0; x <= 360 * K; x += 5) Y_SHIFT = Math.max(Y_SHIFT, -lens(x, 0)[1]);
Y_SHIFT = Math.ceil(Y_SHIFT + 4);
/** Shifted longitude and latitude to output map coordinates. */
const project = (s: number, lat: number): [number, number] => {
  const [x, y] = lens(rawX(s), rawY(lat));
  return [x, y + Y_SHIFT];
};
const colOf = (lon: number) => Math.floor(shift(lon) * RES) % W;
const rowOf = (lat: number) => Math.min(H - 1, Math.max(0, Math.floor((LAT_TOP - lat) * RES)));
const latOfRow = (r: number) => LAT_TOP - (r + 0.5) / RES;
const r1 = (n: number) => Math.round(n * 10) / 10;

// ---------------------------------------------------------------------------
// Land raster
// ---------------------------------------------------------------------------
const topo = JSON.parse(readFileSync(new URL('../node_modules/world-atlas/land-50m.json', import.meta.url), 'utf8'));
const landGeo = feature(topo, topo.objects.land) as unknown as { features: { geometry: Polygon | MultiPolygon }[] } | { geometry: Polygon | MultiPolygon };
const geoms = 'features' in landGeo ? landGeo.features.map((f) => f.geometry) : [landGeo.geometry];
const polygons: Position[][][] = [];
for (const g of geoms) {
  if (g.type === 'Polygon') polygons.push(g.coordinates);
  else polygons.push(...g.coordinates);
}

/** Unwrap a ring into continuous shifted longitudes starting in [0, 360). */
function unwrap(ring: Position[]): [number, number][] {
  const out: [number, number][] = [];
  let prev = shift(ring[0][0]);
  out.push([prev, ring[0][1]]);
  for (let i = 1; i < ring.length; i++) {
    let s = shift(ring[i][0]);
    while (s - prev > 180) s -= 360;
    while (prev - s > 180) s += 360;
    out.push([s, ring[i][1]]);
    prev = s;
  }
  return out;
}

const land = new Uint8Array(W * H);
for (const poly of polygons) {
  const rings = poly.map(unwrap); // even-odd over all rings handles holes
  for (let r = 0; r < H; r++) {
    const lat = latOfRow(r);
    const xs: number[] = [];
    for (const ring of rings) {
      for (let i = 0; i < ring.length - 1; i++) {
        const [x0, y0] = ring[i];
        const [x1, y1] = ring[i + 1];
        if ((y0 <= lat && y1 > lat) || (y1 <= lat && y0 > lat)) xs.push(x0 + ((lat - y0) / (y1 - y0)) * (x1 - x0));
      }
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const c0 = Math.ceil(xs[i] * RES - 0.5);
      const c1 = Math.floor(xs[i + 1] * RES - 0.5);
      for (let c = c0; c <= c1; c++) land[r * W + (((c % W) + W) % W)] = 1;
    }
  }
}

// ---------------------------------------------------------------------------
// Region growing
// ---------------------------------------------------------------------------
/** Extra seed points that shape large or oddly shaped territories. Our own choices. */
const EXTRA_SEEDS: Record<string, [number, number][]> = {
  kazakhstan: [[60, 48], [75, 45]],
  west_siberia: [[70, 62], [85, 55], [75, 68]],
  central_siberia: [[95, 70], [100, 58], [105, 75]],
  yakutia: [[120, 68], [135, 62], [145, 68]],
  soviet_far_east: [[133, 50], [140, 56]],
  kamchatka: [[165, 63], [175, 66]],
  archangel: [[45, 65], [55, 66], [60, 70]],
  urals: [[60, 60]],
  volga: [[48, 57], [50, 52]],
  canada_west: [[-120, 60], [-105, 62], [-128, 55], [-100, 70]],
  canada_east: [[-80, 55], [-70, 50], [-90, 52], [-60, 52], [-80, 68]],
  central_usa: [[-98, 45], [-95, 33]],
  western_usa: [[-118, 45], [-115, 36]],
  eastern_usa: [[-80, 40], [-85, 33], [-82, 28]],
  alaska: [[-150, 64]],
  mexico: [[-105, 26], [-98, 20]],
  brazil: [[-55, -15], [-45, -5], [-52, -25]],
  andean_states: [[-75, -10], [-70, 5], [-68, -18]],
  argentina: [[-66, -30], [-70, -45], [-62, -38]],
  india: [[78, 25], [77, 14], [72, 28]],
  burma: [[96, 18]],
  indochina: [[100, 15], [106, 12], [105, 20]],
  central_africa: [[20, 0], [25, -12], [15, -10]],
  west_africa: [[-10, 14], [5, 12], [0, 20], [-12, 22]],
  french_north_africa: [[0, 30], [-6, 32], [8, 34], [0, 24]],
  libya: [[17, 28], [22, 25]],
  sudan: [[31, 14], [27, 18]],
  east_africa: [[38, 7], [37, -4], [45, 5], [34, -8]],
  south_africa: [[25, -25], [22, -31], [30, -18]],
  egypt: [[29, 26]],
  persia: [[54, 32], [58, 28]],
  saudi_arabia: [[45, 23], [50, 18]],
  west_australia: [[122, -25], [133, -20], [118, -30]],
  east_australia: [[145, -25], [145, -35], [140, -18]],
  north_china: [[112, 40], [108, 37]],
  west_china: [[104, 32], [96, 35], [90, 32]],
  sinkiang: [[85, 42], [80, 38]],
  mongolia: [[100, 46], [110, 44]],
  manchuria: [[125, 45], [122, 48], [130, 46]],
  norway: [[9, 61], [18, 68], [25, 70]],
  sweden: [[15, 60], [18, 65]],
  finland: [[26, 63], [27, 68]],
  japan: [[131, 32.5], [142.5, 43.5], [135, 34.5], [140, 38]],
  philippines: [[121, 16], [125, 8]],
  east_indies: [[102, 0], [110, -7], [120, -2], [127, -3], [97, 4]],
  new_guinea: [[140, -5], [146, -6]],
  borneo: [[114, 1]],
  france: [[2, 47]],
  greenland: [[-40, 75], [-45, 65]],
  turkey: [[33, 39], [40, 39]],
};

/** Territories always drawn as a marker instead of from coastline data. */
const FORCE_DOT = new Set(['gibraltar', 'malta']);
const DOT_RADIUS = 9;

type Seeds = Map<number, number[]>; // region index -> pixel indices

function nearestPixel(lon: number, lat: number, want: (i: number) => boolean, maxDeg: number): number {
  const c0 = colOf(lon);
  const r0 = rowOf(lat);
  const maxR = Math.ceil(maxDeg * RES);
  for (let rad = 0; rad <= maxR; rad++) {
    let best = -1;
    let bestD = Infinity;
    for (let dr = -rad; dr <= rad; dr++) {
      for (let dc = -rad; dc <= rad; dc++) {
        if (Math.max(Math.abs(dr), Math.abs(dc)) !== rad) continue;
        const r = r0 + dr;
        if (r < 0 || r >= H) continue;
        const i = r * W + (((c0 + dc) % W) + W) % W;
        const d = dr * dr + dc * dc;
        if (want(i) && d < bestD) {
          bestD = d;
          best = i;
        }
      }
    }
    if (best >= 0) return best;
  }
  return -1;
}

/** Binary min-heap keyed by float priority. */
class Heap {
  private k: number[] = [];
  private v: number[] = [];
  get size() {
    return this.k.length;
  }
  push(key: number, val: number) {
    const k = this.k;
    const v = this.v;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= k[i]) break;
      [k[p], k[i]] = [k[i], k[p]];
      [v[p], v[i]] = [v[i], v[p]];
      i = p;
    }
  }
  pop(): [number, number] {
    const k = this.k;
    const v = this.v;
    const top: [number, number] = [k[0], v[0]];
    const lk = k.pop()!;
    const lv = v.pop()!;
    if (k.length) {
      k[0] = lk;
      v[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < k.length && k[l] < k[m]) m = l;
        if (r < k.length && k[r] < k[m]) m = r;
        if (m === i) break;
        [k[m], k[i]] = [k[i], k[m]];
        [v[m], v[i]] = [v[i], v[m]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Grow regions from seed pixels over pixels where `passable` holds, assigning
 * each pixel to the seed nearest by straight-line distance along a connected path.
 * Already-assigned pixels in `owner` act as extra sources when `fromExisting`.
 */
function grow(owner: Int16Array, passable: (i: number) => boolean, sources: Array<[number, number]>) {
  const dist = new Float64Array(W * H).fill(Infinity);
  const originR = new Float64Array(W * H);
  const originC = new Float64Array(W * H);
  const heap = new Heap();
  for (const [px, region] of sources) {
    dist[px] = 0;
    owner[px] = region;
    originR[px] = Math.floor(px / W);
    originC[px] = px % W;
    heap.push(0, px);
  }
  const DR = [-1, -1, -1, 0, 0, 1, 1, 1];
  const DC = [-1, 0, 1, -1, 1, -1, 0, 1];
  while (heap.size) {
    const [d, px] = heap.pop();
    if (d > dist[px]) continue;
    const r = Math.floor(px / W);
    const c = px % W;
    for (let k = 0; k < 8; k++) {
      const nr = r + DR[k];
      if (nr < 0 || nr >= H) continue;
      const nc = (c + DC[k] + W) % W;
      const n = nr * W + nc;
      if (!passable(n)) continue;
      let dc = Math.abs(nc - originC[px]);
      if (dc > W / 2) dc = W - dc;
      const dr = nr - originR[px];
      const coslat = Math.cos(latOfRow(nr) * toRad);
      const nd = Math.sqrt(dr * dr + dc * coslat * dc * coslat);
      if (nd < dist[n]) {
        dist[n] = nd;
        owner[n] = owner[px];
        originR[n] = originR[px];
        originC[n] = originC[px];
        heap.push(nd, n);
      }
    }
  }
}

const landIds = LANDS.map((l) => l.id);
const seaIds = SEAS.map((s) => s.id);
const dots = new Map<string, [number, number]>();

// Land: grow over land, then claim leftover land, then extend out to sea.
const landOwner = new Int16Array(W * H).fill(-1);
const landSources: Array<[number, number]> = [];
LANDS.forEach((l, idx) => {
  if (FORCE_DOT.has(l.id)) {
    dots.set(l.id, [l.lon, l.lat]);
    return;
  }
  const pts: [number, number][] = [[l.lon, l.lat], ...(EXTRA_SEEDS[l.id] ?? [])];
  let found = false;
  for (const [lon, lat] of pts) {
    const px = nearestPixel(lon, lat, (i) => land[i] === 1, l.island ? 0.75 : 2);
    if (px >= 0) {
      landSources.push([px, idx]);
      found = true;
    }
  }
  if (!found) dots.set(l.id, [l.lon, l.lat]);
});
grow(landOwner, (i) => land[i] === 1, landSources);
const assignedLand: Array<[number, number]> = [];
for (let i = 0; i < W * H; i++) if (landOwner[i] >= 0) assignedLand.push([i, landOwner[i]]);
// Unseeded islands join the nearest territory; then extend everything over the sea.
grow(landOwner, () => true, assignedLand);

// Sea: grow over water, then extend under land.
const seaOwner = new Int16Array(W * H).fill(-1);
const seaSources: Array<[number, number]> = [];
SEAS.forEach((s, idx) => {
  const px = nearestPixel(s.lon, s.lat, (i) => land[i] === 0, 5);
  if (px < 0) throw new Error(`no water near ${s.id}`);
  seaSources.push([px, idx]);
});
grow(seaOwner, (i) => land[i] === 0, seaSources);
const assignedSea: Array<[number, number]> = [];
for (let i = 0; i < W * H; i++) if (seaOwner[i] >= 0) assignedSea.push([i, seaOwner[i]]);
grow(seaOwner, () => true, assignedSea);

// ---------------------------------------------------------------------------
// Outlines
// ---------------------------------------------------------------------------
/** Douglas-Peucker for a closed ring: split at the point farthest from the start, simplify both halves. */
function simplify(ring: [number, number][], tol: number): [number, number][] {
  if (ring.length < 5) return ring;
  const [sx, sy] = ring[0];
  let far = 1;
  let farD = -1;
  for (let i = 1; i < ring.length - 1; i++) {
    const d = (ring[i][0] - sx) ** 2 + (ring[i][1] - sy) ** 2;
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  const a = simplifyOpen(ring.slice(0, far + 1), tol);
  const b = simplifyOpen(ring.slice(far), tol);
  return [...a, ...b.slice(1)];
}

function simplifyOpen(pts: [number, number][], tol: number): [number, number][] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = pts[a];
    const [bx, by] = pts[b];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let maxD = 0;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / len;
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > tol && idx > 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

function chaikin(ring: [number, number][], iterations: number): [number, number][] {
  let pts = ring;
  for (let it = 0; it < iterations; it++) {
    const out: [number, number][] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[i + 1];
      out.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1], [0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]);
    }
    out.push(out[0]);
    pts = out;
  }
  return pts;
}

/** Grid point (col, row in cell units, as returned by d3-contour) to output coordinates. */
const gridToOut = (c: number, r: number): [number, number] => {
  const [x, y] = project(c / RES, LAT_TOP - r / RES);
  return [r1(x), r1(y)];
};

function ringsToPath(rings: [number, number][][]): string {
  return rings
    .filter((r) => r.length >= 4)
    .map((r) => 'M' + r.map(([x, y]) => `${x},${y}`).join('L') + 'Z')
    .join('');
}

function regionPath(owner: Int16Array, region: number, smooth: number): string {
  let minR = H;
  let maxR = -1;
  let minC = W;
  let maxC = -1;
  for (let i = 0; i < W * H; i++) {
    if (owner[i] !== region) continue;
    const r = Math.floor(i / W);
    const c = i % W;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
  }
  if (maxR < 0) return '';
  const pad = 1;
  const r0 = Math.max(0, minR - pad);
  const c0 = Math.max(0, minC - pad);
  const w = Math.min(W, maxC + pad + 1) - c0;
  const h = Math.min(H, maxR + pad + 1) - r0;
  const values = new Float64Array(w * h);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) values[r * w + c] = owner[(r + r0) * W + (c + c0)] === region ? 1 : 0;
  const mp = contours().size([w, h]).smooth(true).thresholds([0.5])(Array.from(values))[0];
  const rings: [number, number][][] = [];
  for (const poly of mp.coordinates) {
    for (const ring of poly) {
      const pts = ring.map(([x, y]) => [x + c0, y + r0] as [number, number]);
      const s = chaikin(simplify(pts, 0.7), smooth);
      rings.push(s.map(([c, r]) => gridToOut(c, r)));
    }
  }
  return ringsToPath(rings);
}

/** Point deepest inside the region (restricted to `inside`), for labels and unit stacks. */
function anchor(owner: Int16Array, region: number, inside: (i: number) => boolean): [number, number] | null {
  const dist = new Int32Array(W * H).fill(-1);
  let queue: number[] = [];
  for (let i = 0; i < W * H; i++) {
    if (owner[i] !== region || !inside(i)) continue;
    const r = Math.floor(i / W);
    const c = i % W;
    let edge = false;
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const nr = r + dr;
      if (nr < 0 || nr >= H) {
        edge = true;
        continue;
      }
      const n = nr * W + ((c + dc + W) % W);
      if (owner[n] !== region || !inside(n)) edge = true;
    }
    if (edge) {
      dist[i] = 0;
      queue.push(i);
    }
  }
  if (!queue.length) return null;
  let best = queue[0];
  let d = 0;
  while (queue.length) {
    const next: number[] = [];
    for (const i of queue) {
      const r = Math.floor(i / W);
      const c = i % W;
      for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const nr = r + dr;
        if (nr < 0 || nr >= H) continue;
        const n = nr * W + ((c + dc + W) % W);
        if (dist[n] !== -1 || owner[n] !== region || !inside(n)) continue;
        dist[n] = d + 1;
        next.push(n);
        best = n;
      }
    }
    queue = next;
    d++;
  }
  const r = Math.floor(best / W);
  const c = best % W;
  const [x, y] = project((c + 0.5) / RES, latOfRow(r));
  return [r1(x), r1(y)];
}

// Coastline path (holes dropped so lakes read as land).
const coastRings: [number, number][][] = [];
for (const poly of polygons) {
  const ring = unwrap(poly[0]);
  const area = Math.abs(ring.reduce((s, [x, y], i) => (i ? s + (ring[i - 1][0] * y - x * ring[i - 1][1]) : s), 0) / 2);
  if (area < 0.02) continue;
  const pts = simplify(ring.map(([s, lat]) => project(s, lat)), 0.6);
  coastRings.push(pts.map(([x, y]) => [r1(x), r1(y)]));
}

interface RegionOut {
  path: string;
  ax: number;
  ay: number;
  dot?: boolean;
}
const out: { width: number; height: number; seam: number; coast: string; lands: Record<string, RegionOut>; seas: Record<string, RegionOut> } = {
  width: r1(OUT_W),
  height: r1(OUT_H_RAW + Y_SHIFT),
  seam: SEAM,
  coast: ringsToPath(coastRings),
  lands: {},
  seas: {},
};

const t0 = Date.now();
landIds.forEach((id, idx) => {
  const l = LANDS[idx];
  if (dots.has(id)) {
    const [lon, lat] = dots.get(id)!;
    const [px, py] = project(shift(lon), lat);
    const x = r1(px);
    const y = r1(py);
    const rr = DOT_RADIUS;
    out.lands[id] = { path: `M${x - rr},${y}a${rr},${rr} 0 1,0 ${2 * rr},0a${rr},${rr} 0 1,0 ${-2 * rr},0Z`, ax: x, ay: y, dot: true };
    return;
  }
  const path = regionPath(landOwner, idx, 2);
  const a = anchor(landOwner, idx, (i) => land[i] === 1) ?? project(shift(l.lon), l.lat).map(r1) as [number, number];
  out.lands[id] = { path, ax: a[0], ay: a[1] };
});
seaIds.forEach((id, idx) => {
  const s = SEAS[idx];
  const path = regionPath(seaOwner, idx, 2);
  const a = anchor(seaOwner, idx, (i) => land[i] === 0) ?? project(shift(s.lon), s.lat).map(r1) as [number, number];
  out.seas[id] = { path, ax: a[0], ay: a[1] };
});

const file = new URL('../src/ui/mapgeo.json', import.meta.url);
writeFileSync(file, JSON.stringify(out));
console.log(
  `map ${out.width}x${Math.round(out.height)}, ${landIds.length} lands (${dots.size} markers: ${[...dots.keys()].join(', ')}), ${seaIds.length} seas, ` +
    `${(JSON.stringify(out).length / 1024).toFixed(0)} KB, outlines in ${Date.now() - t0} ms`,
);
