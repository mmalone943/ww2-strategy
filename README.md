# Global Front 1942

An original browser-based grand-strategy game of the Second World War for up to
five players (Germany, Soviet Union, Japan, United Kingdom, United States). Any
nation can be played by a person or by the computer, at low, medium or high
difficulty, optionally in its nation's historical style.

## Play locally

```bash
npm install
npm run dev
```

Then open the address it prints (usually http://localhost:5173).

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Run the game with live reload |
| `npm run build` | Type-check and build a static site into `dist/` |
| `npm test` | Run the rules tests |
| `npm run build:map` | Regenerate the map artwork (`src/ui/mapgeo.json`) |

## Layout

- `src/engine/` — the rules: map, units, movement, combat, turn phases. No browser code.
- `src/ai/` — computer players: exact battle odds (`odds.ts`), map analysis and
  threats (`analysis.ts`, `position.ts`), purchases and placement (`purchase.ts`),
  attacks (`attack.ts`), other moves (`noncombat.ts`), difficulty and national
  doctrines (`config.ts`). Difficulty changes how well the computer plans, never
  its income or dice.
- `src/ui/` — the browser interface (SVG map, panels, dialogs).
- `scripts/build-map.ts` — builds the map shapes from Natural Earth coastlines
  (public domain, via the `world-atlas` package) and our territory list.
- `tests/` — rules tests, a full-game smoke test, and computer-player tests.
- `docs/DESIGN.md` — design document.
