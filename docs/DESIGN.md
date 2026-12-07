# WWII Grand Strategy — Design Document (draft v0.1)

An original browser-based WWII strategy game for 2–5 players with a strong AI.
It uses familiar tabletop-wargame mechanics, but its map, setup, name and art are
our own.

## 1. Platform
- Runs in the browser (TypeScript), no server needed for single-machine play.
- Full-screen mode (Fullscreen API) plus scalable, zoomable map.
- Save/load games (browser storage + downloadable save file).

## 2. Game setup screen
- Five powers: Germany, Japan (Axis); USSR, UK, USA (Allies).
- Each power set independently to **Human** or **AI**.
- Per AI power: **Difficulty** (Low / Medium / High).
- Global toggle: **Historical style** On / Off (see §5.3).
- Optional rules (checkboxes, see §4).
- Victory condition selector.

## 3. Core mechanics
- Turn order Germany → USSR → Japan → UK → USA.
- Phases: research (optional) → purchase → combat move → combat → non-combat move → place units → collect income.
- Territories have income values; capturing a capital takes its treasury.
- Units: infantry, artillery, tank, AA gun, factory, fighter, bomber, transport,
  submarine, destroyer, cruiser, carrier, battleship. Our own stat table
  (attack / defense / move / cost), tuned for balance.
- d6 combat, attacker chooses retreat, defender/attacker choose casualties
  (auto-pick option for humans), amphibious assaults, shore bombardment,
  anti-air fire, strategic bombing, submarine special rules, carrier fighter landing.
- Victory cities; win at a selectable threshold.

## 4. Optional rules (selectable)
- Low Luck dice (hits = total power ÷ 6, remainder rolled).
- Technology research.
- National objectives (bonus income for strategic goals).
- Victory-city threshold (e.g. standard / total / capitals-only).
- Neutral territories passable or not.
- Auto-resolve battles for human players.

## 5. AI

### 5.1 Architecture (built for speed)
- Headless rules engine; game state is compact and fast to copy.
- Battle estimator: fast Monte-Carlo sim (hundreds of runs in ms) with cached results.
- Turn pipeline:
  1. **Strategic assessment**: threat map (what each enemy can hit next turn),
     income at risk, front lines, theater priorities.
  2. **Purchase**: buy to plug threats + support planned offensives.
  3. **Combat moves**: generate candidate attacks, score by expected value
     (income gained, units destroyed, position), minus counter-attack risk.
  4. **Non-combat**: reinforce threatened territories, stack defensively, stage for next turn.
  5. **Placement**: put new units where threat/opportunity is highest.
- Target time: High < 3 s per AI turn; Low/Medium near-instant.

### 5.2 Difficulty
Difficulty changes how well the AI plays, never income or dice.
- **Low**: one-turn look-ahead, occasional suboptimal choices, ignores some threats.
- **Medium**: full threat analysis, light randomness.
- **High**: deeper look-ahead (opponent responses), multi-territory coordinated
  attacks, reserve management, alliance-level planning.

### 5.3 Historical style toggle
- **Off**: each AI plays purely to win.
- **On**: doctrine weights push each power toward its historical way of war,
  while still avoiding outright blunders:
  - Germany — concentrated armor+air blitz, early pressure, major eastern offensive.
  - Japan — early decisive naval/air strike on the US Pacific fleet, rapid seizure
    of island and coastal income, pressure on China/India.
  - UK — protect navy and convoys, hold the Empire (India strongly defended),
    strategic bombing, build toward an invasion of Europe.
  - USSR — mass infantry, trade space for time, then counter-offensive.
  - USA — industrial build-up, Europe-first, large amphibious operations.

### 5.4 Problems seen in the current AI → explicit fixes
| Problem reported | Fix |
|---|---|
| UK under-defends India | Capital/factory defense check every turn: forecast max enemy attack on each owned factory; buy and place until the hold chance passes a set threshold. |
| Japan doesn't use early naval edge vs US | Naval superiority evaluator: when local fleet advantage is high, prioritize striking enemy fleets before they consolidate. |
| AI allies play weakly | Shared alliance plan: Allied AIs share threat map and goals (e.g. UK/US joint landings, reinforcing USSR, timed attacks on the same target). |
| Generally easy to beat | Expected-value scoring with counter-attack risk; self-play tuning over thousands of AI-vs-AI games. |

## 6. Map and art
- Original world map at the same scale as typical 1942-era boards:
  ~ similar territory count, sea zones, five powers plus neutrals.
- Visual style: classic tabletop-wargame look — muted relief world map, national
  colors, piece-style unit icons, stacked unit counts. All artwork original.

## 7. Milestones
1. Rules engine + automated tests.
2. Map data + browser UI (playable hot-seat, all-human).
3. Baseline AI (all powers, all difficulties functional).
4. Strong AI: look-ahead, alliance planning, historical doctrines.
5. Self-play tuning + playtest feedback rounds.
