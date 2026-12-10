import {
  battleDependencies,
  battlesToFight,
  cannotMove,
  cargoOf,
  cloneState,
  createGame,
  createRng,
  destinations,
  endPhase,
  enemiesAt,
  estimateBattle,
  fightBattle,
  fitsTransport,
  getMap,
  hostile,
  income,
  isSea,
  loadTransport,
  moveUnits,
  newGame,
  objectiveBonus,
  OBJECTIVES,
  placementSites,
  placeUnit,
  planBattle,
  POWER_NAME,
  purchaseCost,
  research,
  RESEARCH_DIE_COST,
  setPurchase,
  setStrategicBombing,
  strandedAircraft,
  TECHS,
  TEAM,
  TURN_ORDER,
  unitCost,
  UNITS,
  unitsAt,
  unloadTransport,
  victoryCities,
  type BattleReport,
  type GameOptions,
  type GameState,
  type Power,
  type Rng,
  type Unit,
  type UnitType,
} from '../engine';
import { aiPhase, doctrineFor } from '../ai';
import { iconSvg, UNIT_LABEL } from './icons';
import { esc, MapView } from './mapview';

export type Difficulty = 'low' | 'medium' | 'high';
export interface PlayerSetup {
  controller: 'human' | 'ai';
  difficulty: Difficulty;
}
export interface Session {
  players: Record<Power, PlayerSetup>;
  historical: boolean;
}

type Mode = { kind: 'none' } | { kind: 'unload'; transport: number } | { kind: 'load'; transport: number } | { kind: 'place'; t: UnitType };

const SAVE_KEY = 'globalfront1942.save';
const BUYABLE: UnitType[] = [
  'infantry', 'artillery', 'tank', 'aa', 'fighter', 'bomber',
  'transport', 'submarine', 'destroyer', 'cruiser', 'carrier', 'battleship', 'factory',
];
const PHASE_TITLE: Record<GameState['phase'], string> = {
  research: 'Research',
  purchase: 'Purchase Units',
  combatMove: 'Combat Move',
  combat: 'Conduct Combat',
  nonCombatMove: 'Non-Combat Move',
  place: 'Place Units',
  collect: 'Collect Income',
};
const PHASE_HELP: Record<GameState['phase'], string> = {
  research: 'Buy research dice. Each die costs 5; any 6 brings a new technology.',
  purchase: 'Choose units to build. They are paid for when you continue, and placed at your factories at the end of the turn.',
  combatMove:
    'Select a territory or sea zone with your units, choose which to move, then click a highlighted destination to attack it. Transports can load and land troops.',
  combat: 'Fight each battle. Naval battles come before the landings that depend on them.',
  nonCombatMove: 'Move units that did not attack, and land all aircraft in friendly territory or on carriers.',
  place: 'Pick a unit, then click a highlighted factory (or sea zone next to one for ships).',
  collect: '',
};

export class App {
  state!: GameState;
  session!: Session;
  private rng: Rng = createRng();
  private map: MapView;
  private undo: GameState[] = [];
  /** Battle odds already worked out for the current position (hover and side panel). */
  private oddsCache = new Map<string, { text: string; cls: string; win: number } | null>();
  /** What the computer players did since a human last played, shown when control returns. */
  private digest: { owners: Record<string, string>; powers: { p: Power; bought: string; battles: number; won: number }[] } | null = null;
  private sel: string | null = null;
  private picks = new Map<UnitType, number>();
  private mode: Mode = { kind: 'none' };
  private top = el('header', 'topbar');
  private side = el('aside', 'side');
  private tooltip = el('div', 'tooltip');
  private modal = el('div', 'modal');
  private toastEl = el('div', 'toast');
  private aiTimer: number | undefined;
  private aiPaused = false;
  private aiDelay = 500;

  constructor(root: HTMLElement) {
    const main = el('main', 'main');
    const mapHost = el('div', 'mapwrap');
    main.append(mapHost, this.side);
    root.append(this.top, main, this.tooltip, this.modal, this.toastEl);
    this.modal.hidden = true;
    this.map = new MapView(mapHost, {
      click: (id) => this.onMapClick(id),
      hover: (id, ev) => this.onHover(id, ev),
    });
    // Icon symbols for HTML panels.
    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    defs.setAttribute('width', '0');
    defs.setAttribute('height', '0');
    defs.style.position = 'absolute';
    defs.innerHTML = `<defs>${this.map.svg.querySelector('defs')!.innerHTML}</defs>`;
    root.append(defs);

    this.top.addEventListener('click', (e) => this.onAction(e));
    this.side.addEventListener('click', (e) => this.onAction(e));
    this.modal.addEventListener('click', (e) => this.onAction(e));
    this.side.addEventListener('change', (e) => this.onChange(e));
    this.modal.addEventListener('change', (e) => this.onChange(e));
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.clearSelection();
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && this.state && !this.isAi()) this.doUndo();
    });

    // Show the opening map behind the setup screen.
    this.map.update(createGame());
    this.map.focus('north_germany', 0.75);
    this.showSetup(!!readSave());
  }

  // -------------------------------------------------------------------------
  // Game lifecycle
  // -------------------------------------------------------------------------

  startGame(session: Session, options: Partial<GameOptions>) {
    this.stopAi();
    this.aiPaused = false;
    this.session = session;
    this.state = newGame(options);
    this.undo = [];
    this.clearSelection(false);
    this.closeModal();
    this.refresh();
    this.map.focus('north_germany', 0.9);
    this.toast(`Round 1 — ${POWER_NAME[this.state.current]} begins`);
  }

  loadGame(json: string) {
    const data = JSON.parse(json) as { session: Session; state: GameState };
    if (!data.state?.units || !data.session?.players) throw new Error('not a saved game');
    this.stopAi();
    this.aiPaused = false;
    this.session = data.session;
    this.state = data.state;
    this.undo = [];
    this.clearSelection(false);
    this.closeModal();
    this.refresh();
    this.toast(`Loaded: round ${this.state.round}, ${POWER_NAME[this.state.current]}`);
  }

  private save() {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({ session: this.session, state: this.state }));
    } catch {
      /* storage full or unavailable: ignore */
    }
  }

  private refresh() {
    this.oddsCache.clear();
    this.map.update(this.state);
    this.updateHighlights();
    this.renderTop();
    this.renderSide();
    this.save();
    if (this.state.winner) this.showGameOver();
    else this.scheduleAi();
  }

  // -------------------------------------------------------------------------
  // Computer players
  // -------------------------------------------------------------------------

  private isAi(p: Power = this.state.current): boolean {
    return this.session?.players[p]?.controller === 'ai';
  }

  private scheduleAi() {
    if (this.aiTimer !== undefined || this.aiPaused || !this.state || this.state.winner || !this.isAi()) return;
    this.aiTimer = window.setTimeout(() => {
      this.aiTimer = undefined;
      this.aiStep();
    }, this.aiDelay);
  }

  private stopAi() {
    if (this.aiTimer !== undefined) window.clearTimeout(this.aiTimer);
    this.aiTimer = undefined;
  }

  /** Let the computer play one phase, then show the result before the next. */
  private aiStep() {
    const s = this.state;
    if (s.winner || !this.isAi() || this.aiPaused) return;
    // Wait while a dialog (menu, battle report) is open.
    if (!this.modal.hidden) return this.scheduleAi();
    const p = s.current;
    const phase = s.phase;
    const who = this.session.players[p];
    if (!this.digest) this.digest = { owners: { ...s.owner }, powers: [] };
    let entry = this.digest.powers.find((x) => x.p === p && x === this.digest!.powers[this.digest!.powers.length - 1]);
    if (!entry) this.digest.powers.push((entry = { p, bought: '', battles: 0, won: 0 }));
    const pending = { ...s.purchased };
    try {
      const step = aiPhase(s, { difficulty: who.difficulty, historical: this.session.historical }, this.rng);
      if (phase === 'purchase') {
        // The purchase joins the pool of units to place when the phase ends.
        const list = (Object.entries(s.purchased) as [UnitType, number][])
          .map(([t, n]) => [t, n - (pending[t] ?? 0)] as const)
          .filter(([, n]) => n > 0)
          .map(([t, n]) => `${n} ${UNIT_LABEL[t]}`);
        entry.bought = list.length ? list.join(', ') : 'nothing';
      }
      if (phase === 'combat') {
        entry.battles += step.battles.filter((b) => b.result).length;
        entry.won += step.battles.filter((b) => b.result && (b.captured || b.result.winner === 'attacker')).length;
      }
      for (const n of step.notes) s.log.push(`${POWER_NAME[p]}: ${n}`);
      for (const e of step.events) if (e.kind === 'aircraftLost' || e.kind === 'victory') this.toast(e.text);
      if (phase === 'combat' && step.battles.length) {
        const won = step.battles.filter((b) => b.captured).map((b) => getMap().locations[b.loc].name);
        this.toast(`${POWER_NAME[p]} fought ${step.battles.length} battle${step.battles.length > 1 ? 's' : ''}${won.length ? ` — took ${won.join(', ')}` : ''}`);
      }
    } catch (err) {
      console.error(err);
      who.controller = 'human';
      this.toast(`The computer player for ${POWER_NAME[p]} hit an error; you have control. (${(err as Error).message})`);
    }
    this.undo = [];
    this.clearSelection(false);
    if (s.current !== p && !this.isAi()) {
      this.toast(`${POWER_NAME[s.current]}'s turn`);
      if (!s.winner) this.showDigest();
    }
    this.refresh();
  }

  /** Summary of the computer players' turns since a human last played. */
  private showDigest() {
    const d = this.digest;
    this.digest = null;
    if (!d || !d.powers.length) return;
    const s = this.state;
    const map = getMap();
    const humans = new Set(TURN_ORDER.filter((p) => !this.isAi(p)));
    const changed = map.territories.filter((t) => d.owners[t.id] !== s.owner[t.id]);
    let html = `<div class="dialog digest"><h2>While you waited</h2>`;
    for (const e of d.powers) {
      const took = changed.filter((t) => s.owner[t.id] === e.p);
      html += `<section><h3><span class="chip own-${e.p}">${POWER_NAME[e.p]}</span></h3><ul>`;
      if (e.bought) html += `<li>Bought ${esc(e.bought)}</li>`;
      if (e.battles) html += `<li>Fought ${e.battles} battle${e.battles > 1 ? 's' : ''}, won ${e.won}</li>`;
      if (took.length) {
        const names = took.map((t) => {
          const from = d.owners[t.id];
          const yours = humans.has(from as Power);
          const liberated = from !== 'neutral' && TEAM[from as Power] === TEAM[e.p];
          return `<span class="${yours ? 'lost' : ''}">${esc(t.name)}${liberated ? ' (liberated)' : yours ? ` (from ${POWER_NAME[from as Power]})` : ''}</span>`;
        });
        html += `<li>Took ${names.join(', ')}</li>`;
      }
      if (!e.bought && !e.battles && !took.length) html += `<li class="dim">No changes</li>`;
      html += `</ul></section>`;
    }
    const lost = changed.filter((t) => humans.has(d.owners[t.id] as Power) && !humans.has(s.owner[t.id] as Power));
    if (lost.length) html += `<p class="warn">You lost ${lost.length} territor${lost.length > 1 ? 'ies' : 'y'}: ${lost.map((t) => esc(t.name)).join(', ')}.</p>`;
    html += `<div class="row end"><button class="primary" data-a="close">Continue</button></div></div>`;
    this.openModal(html);
  }

  private aiPanel(): string {
    const s = this.state;
    const p = s.current;
    const who = this.session.players[p];
    const doc = doctrineFor(p, this.session.historical);
    const speed = (ms: number, label: string) =>
      `<button data-a="aispeed" data-ms="${ms}" class="${this.aiDelay === ms ? 'primary' : ''}">${label}</button>`;
    return `<section class="phasebox"><h2>${POWER_NAME[p]} — computer</h2>
      <p class="help">${PHASE_TITLE[s.phase]} · ${who.difficulty} difficulty${this.session.historical ? ' · historical style' : ''}</p>
      ${this.session.historical ? `<p class="dim">${esc(doc.summary)}</p>` : ''}
      <div class="row">${speed(1200, 'Slow')}${speed(500, 'Normal')}${speed(80, 'Fast')}
        <button data-a="aipause">${this.aiPaused ? '▶ Resume' : '❚❚ Pause'}</button></div>
      <p class="dim">You can take over a nation from the menu.</p></section>`;
  }

  private checkpoint() {
    this.undo.push(cloneState(this.state));
    if (this.undo.length > 60) this.undo.shift();
  }

  private doUndo() {
    const prev = this.undo.pop();
    if (!prev) return;
    this.state = prev;
    this.mode = { kind: 'none' };
    this.refresh();
  }

  private clearSelection(render = true) {
    this.sel = null;
    this.picks.clear();
    this.mode = { kind: 'none' };
    this.map.select(null);
    if (render && this.state) {
      this.updateHighlights();
      this.renderSide();
    }
  }

  // -------------------------------------------------------------------------
  // Top bar
  // -------------------------------------------------------------------------

  private renderTop() {
    const s = this.state;
    const p = s.current;
    const inc = income(s, p);
    const bonus = objectiveBonus(s, p).total;
    const end = this.endButton();
    const vc = victoryCities(s);
    this.top.innerHTML = `
      <div class="brand">Global Front <span>1942</span></div>
      <div class="turninfo">
        <span class="round">Round ${s.round}</span>
        <span class="power own-${p}">${POWER_NAME[p]}</span>
        <span class="phase">${PHASE_TITLE[s.phase]}</span>
      </div>
      <div class="money" title="Production units: treasury / income per turn">
        <b>${s.treasury[p]}</b> PU <span class="dim">+${inc}${bonus ? ` +${bonus}` : ''}/turn</span>
      </div>
      <div class="vc" title="Victory cities held">★ Axis ${vc.axis.length} · Allies ${vc.allies.length}</div>
      <div class="spacer"></div>
      <button data-a="undo" ${this.undo.length && !this.isAi() ? '' : 'disabled'} title="Undo (Ctrl+Z)">↶ Undo</button>
      ${this.isAi() && !s.winner ? `<button class="primary" disabled>Computer playing…</button>` : `<button class="primary" data-a="end" ${end.disabled ? 'disabled' : ''}>${end.label}</button>`}
      <button data-a="fullscreen" title="Full screen">⛶</button>
      <button data-a="menu" title="Menu">☰</button>`;
  }

  private endButton(): { label: string; disabled: boolean } {
    const s = this.state;
    switch (s.phase) {
      case 'research':
        return { label: 'Continue to purchase ▸', disabled: false };
      case 'purchase':
        return { label: `Buy (${purchaseCost(s, s.current, s.buying)} PU) ▸`, disabled: false };
      case 'combatMove':
        return { label: 'Go to battles ▸', disabled: false };
      case 'combat': {
        const left = battlesToFight(s).length;
        return { label: left ? `${left} battle${left > 1 ? 's' : ''} to fight` : 'Continue ▸', disabled: left > 0 };
      }
      case 'nonCombatMove':
        return { label: 'Finish moving ▸', disabled: false };
      case 'place':
        return { label: 'End turn ▸', disabled: false };
      default:
        return { label: '…', disabled: true };
    }
  }

  private doEndPhase(confirmed = false) {
    const s = this.state;
    if (!confirmed && s.phase === 'nonCombatMove') {
      const lost = strandedAircraft(s);
      if (lost.length) return this.ask(`${lost.length} aircraft have nowhere to land and will be lost.`, 'Lose them and continue');
    }
    if (!confirmed && s.phase === 'place' && Object.values(s.purchased).some((n) => n)) {
      return this.ask('Some purchased units are not placed. They will wait until next turn.', 'End turn');
    }
    const before = s.current;
    try {
      const events = endPhase(s);
      for (const e of events) if (e.kind === 'aircraftLost' || e.kind === 'victory') this.toast(e.text);
    } catch (err) {
      this.toast((err as Error).message);
      return;
    }
    this.undo = [];
    this.clearSelection(false);
    if (s.current !== before) this.toast(`${POWER_NAME[s.current]}'s turn`);
    this.refresh();
  }

  // -------------------------------------------------------------------------
  // Side panel
  // -------------------------------------------------------------------------

  private renderSide() {
    const s = this.state;
    if (this.isAi() && !s.winner) {
      this.side.innerHTML = this.aiPanel() + (this.sel ? this.infoPanel(this.sel) : '') + this.logPanel();
      return;
    }
    let html = `<section class="phasebox"><h2>${PHASE_TITLE[s.phase]}</h2><p class="help">${PHASE_HELP[s.phase]}</p>`;
    switch (s.phase) {
      case 'research':
        html += this.researchPanel();
        break;
      case 'purchase':
        html += this.purchasePanel();
        break;
      case 'combatMove':
      case 'nonCombatMove':
        html += this.movePanel();
        break;
      case 'combat':
        html += this.combatPanel();
        break;
      case 'place':
        html += this.placePanel();
        break;
    }
    html += `</section>`;
    if (this.sel) html += this.infoPanel(this.sel);
    html += this.logPanel();
    this.side.innerHTML = html;
  }

  private researchPanel(): string {
    const s = this.state;
    const owned = s.tech[s.current].map((t) => TECHS[t].name);
    return `<div class="row">
        <label>Dice <input type="number" id="rdice" min="1" max="${Math.floor(s.treasury[s.current] / RESEARCH_DIE_COST)}" value="1"></label>
        <button data-a="research" ${s.researchedThisTurn ? 'disabled' : ''}>Roll (${RESEARCH_DIE_COST} PU each)</button>
      </div>
      <p class="dim">Technologies: ${owned.length ? owned.join(', ') : 'none yet'}</p>`;
  }

  private purchasePanel(): string {
    const s = this.state;
    const p = s.current;
    const spent = purchaseCost(s, p, s.buying);
    let rows = '';
    for (const t of BUYABLE) {
      const u = UNITS[t];
      const n = s.buying[t] ?? 0;
      const cost = unitCost(s, p, t);
      rows += `<tr class="${n ? 'picked' : ''}">
        <td class="own-${p}">${iconSvg(t)}</td><td>${UNIT_LABEL[t]}</td>
        <td class="stat">${t === 'factory' ? '—' : `${u.attack}/${u.defense}/${u.move}`}</td><td class="stat">${cost}</td>
        <td class="qty"><button data-a="buy-" data-t="${t}" ${n ? '' : 'disabled'}>−</button><b>${n}</b>
        <button data-a="buy+" data-t="${t}" ${spent + cost > s.treasury[p] ? 'disabled' : ''}>+</button></td></tr>`;
    }
    const pool = Object.entries(s.purchased).filter(([, n]) => n);
    return `<table class="buy"><thead><tr><th></th><th>Unit</th><th title="Attack / Defense / Move">A/D/M</th><th>Cost</th><th></th></tr></thead><tbody>${rows}</tbody></table>
      <div class="row total"><span>Spending <b>${spent}</b> of ${s.treasury[p]} PU</span><span>Left: <b>${s.treasury[p] - spent}</b></span>
      <button data-a="buyclear" ${spent ? '' : 'disabled'}>Clear</button></div>
      ${pool.length ? `<p class="dim">Also waiting from last turn: ${pool.map(([t, n]) => `${n} ${UNIT_LABEL[t as UnitType]}`).join(', ')}</p>` : ''}`;
  }

  /** Units at the selected location that the current power can move now, grouped by type. */
  private movable(loc: string): Map<UnitType, Unit[]> {
    const out = new Map<UnitType, Unit[]>();
    for (const u of unitsAt(this.state, loc)) {
      if (u.owner !== this.state.current || cannotMove(this.state, u)) continue;
      out.set(u.t, [...(out.get(u.t) ?? []), u]);
    }
    for (const list of out.values()) list.sort((a, b) => b.moveLeft - a.moveLeft || b.hp - a.hp);
    return out;
  }

  private movePanel(): string {
    const planned = this.state.phase === 'combatMove' ? this.plannedAttacks() : '';
    return this.movePanelBody() + planned;
  }

  /** Win chance and expected losses if the battle at `loc` were fought in state `s` now. */
  private battleOdds(s: GameState, loc: string): { text: string; cls: string; win: number } | null {
    const plan = planBattle(s, loc);
    if (!plan.attackers.length && !plan.raiders.length) return null;
    if (!plan.defenders.length) return { text: plan.raiders.length && !plan.attackers.length ? 'bombing raid' : 'unopposed', cls: 'good', win: 1 };
    if (!plan.attackers.length) return { text: 'bombing raid', cls: 'fair', win: -1 };
    const est = estimateBattle(plan.setup, 400);
    const win = plan.kind === 'land' ? est.capture || est.attackerWin : est.attackerWin;
    const cls = win >= 0.75 ? 'good' : win >= 0.45 ? 'fair' : 'poor';
    const what = plan.kind === 'land' && est.capture ? 'take it' : 'win';
    return { text: `${Math.round(win * 100)}% ${what} · lose ~${Math.round(est.attackerLoss)}, destroy ~${Math.round(est.defenderLoss)} PU`, cls, win };
  }

  /** Odds at each enemy target the picked units can reach, counting units already sent there. */
  private attackPreview(dests: Map<string, Map<string, string[]>>): string {
    const s = this.state;
    const map = getMap();
    const targets = [...dests.keys()].filter(
      (d) => enemiesAt(s, d, s.current).some((u) => u.on === undefined) || (!isSea(map, d) && hostile(s.owner[d], s.current)),
    );
    if (!targets.length) return '';
    const rows: string[] = [];
    for (const d of targets.slice(0, 12)) {
      const o = this.oddsIfMoved(dests, d);
      if (o) rows.push(`<li><span>${esc(map.locations[d].name)}</span><span class="odds-${o.cls}">${o.text}</span></li>`);
    }
    if (!rows.length) return '';
    return `<section class="preview"><h3>If they attack</h3><ul class="oddslist">${rows.join('')}</ul>
      <p class="dim">Estimates include units you have already sent there.</p></section>`;
  }

  /** Is `d` an enemy target (enemy units, or enemy land) for the power to move? */
  private isTarget(d: string): boolean {
    const s = this.state;
    return enemiesAt(s, d, s.current).some((u) => u.on === undefined) || (!isSea(getMap(), d) && hostile(s.owner[d], s.current));
  }

  /** Odds at `d` if the picked units moved there now (cached until the position changes). */
  private oddsIfMoved(dests: Map<string, Map<string, string[]>>, d: string) {
    const key = `move|${this.sel}|${[...this.picks].join(',')}|${d}`;
    if (this.oddsCache.has(key)) return this.oddsCache.get(key)!;
    const trial = cloneState(this.state);
    let ok = true;
    for (const k of dests.get(d)?.keys() ?? []) if (!moveUnits(trial, k.split(',').map(Number), d).ok) ok = false;
    const o = ok && dests.has(d) ? this.battleOdds(trial, d) : null;
    this.oddsCache.set(key, o);
    return o;
  }

  /** Odds of a battle already set up at `loc` (cached until the position changes). */
  private oddsHere(loc: string) {
    const key = `here|${loc}`;
    if (!this.oddsCache.has(key)) this.oddsCache.set(key, this.battleOdds(this.state, loc));
    return this.oddsCache.get(key)!;
  }

  /** Odds to show when hovering `id`, if any. */
  private hoverOdds(id: string): { label: string; o: { text: string; cls: string; win: number } } | null {
    const s = this.state;
    if (!s || s.winner || this.isAi() || !this.modal.hidden) return null;
    if (s.phase === 'combatMove' && this.mode.kind === 'none') {
      const picked = this.pickedUnits();
      if (picked.length && id !== this.sel && this.isTarget(id)) {
        const dests = this.destinationsFor(picked);
        if (dests.has(id)) {
          const o = this.oddsIfMoved(dests, id);
          if (o) return { label: `If these ${picked.length} unit${picked.length > 1 ? 's' : ''} attack`, o };
        }
      }
    }
    if ((s.phase === 'combatMove' || s.phase === 'combat') && battlesToFight(s).includes(id)) {
      const o = this.oddsHere(id);
      if (o) return { label: s.phase === 'combat' ? 'Battle to fight' : 'Planned attack', o };
    }
    return null;
  }

  /** Attacks already set up this turn, with their odds. */
  private plannedAttacks(): string {
    const s = this.state;
    const rows: string[] = [];
    for (const loc of battlesToFight(s)) {
      const o = this.oddsHere(loc);
      if (o) rows.push(`<li><button data-a="selloc" data-loc="${loc}">${esc(getMap().locations[loc].name)}</button><span class="odds-${o.cls}">${o.text}</span></li>`);
    }
    if (!rows.length) return '';
    return `<section class="preview"><h3>Planned attacks</h3><ul class="oddslist">${rows.join('')}</ul></section>`;
  }

  private movePanelBody(): string {
    const s = this.state;
    if (!this.sel) return `<p class="hint">Click a territory or sea zone with your units.</p>`;
    let html = '';
    if (this.mode.kind === 'unload') {
      return `<p class="hint">Click a highlighted coastal territory to land the troops.</p><button data-a="cancelmode">Cancel</button>`;
    }
    if (this.mode.kind === 'load') return this.loadPanel(this.mode.transport);
    const mov = this.movable(this.sel);
    if (mov.size === 0) {
      html += `<p class="hint">None of your units here can move.</p>`;
    } else {
      html += `<table class="picks"><tbody>`;
      for (const [t, list] of mov) {
        const n = this.picks.get(t) ?? 0;
        html += `<tr><td class="own-${s.current}">${iconSvg(t)}</td><td>${UNIT_LABEL[t]}<span class="dim"> · moves ${list[0].moveLeft}</span></td>
          <td class="qty"><button data-a="pick-" data-t="${t}" ${n ? '' : 'disabled'}>−</button><b>${n}/${list.length}</b>
          <button data-a="pick+" data-t="${t}" ${n < list.length ? '' : 'disabled'}>+</button></td></tr>`;
      }
      html += `</tbody></table><div class="row"><button data-a="pickall">Select all</button><button data-a="picknone">None</button></div>`;
      const picked = this.pickedUnits();
      if (picked.length) {
        const dests = this.destinationsFor(picked);
        html += `<p class="hint">${dests.size ? `Click a highlighted ${s.phase === 'combatMove' ? 'target' : 'destination'} (${dests.size} possible).` : 'These units have nowhere they can go together. Try a smaller selection.'}</p>`;
        if (s.phase === 'combatMove') html += this.attackPreview(dests);
      }
    }
    // Transports in a sea zone.
    if (isSea(getMap(), this.sel)) {
      const trs = unitsAt(s, this.sel).filter((u) => u.t === 'transport' && u.owner === s.current);
      if (trs.length) {
        html += `<h3>Transports</h3>`;
        for (const tr of trs) {
          const cargo = cargoOf(s, tr.id);
          html += `<div class="row transport">${iconSvg('transport')}<span>${cargo.length ? cargo.map((c) => UNIT_LABEL[c.t]).join(', ') : 'empty'}</span>
            <button data-a="load" data-id="${tr.id}" ${tr.unloaded ? 'disabled' : ''}>Load</button>
            <button data-a="unload" data-id="${tr.id}" ${cargo.length && !tr.unloaded ? '' : 'disabled'}>Land</button></div>`;
        }
      }
    }
    // Bombing raids.
    if (s.phase === 'combatMove' && s.factory[this.sel] && TEAM[s.current] !== TEAM[s.owner[this.sel] as Power]) {
      const bombers = unitsAt(s, this.sel).filter((u) => u.owner === s.current && u.t === 'bomber');
      if (bombers.length) {
        const raiding = bombers.every((b) => b.sbr);
        html += `<label class="row"><input type="checkbox" data-a="sbr" ${raiding ? 'checked' : ''}> Bombers raid the factory instead of joining the battle</label>`;
      }
    }
    return html;
  }

  private loadPanel(trId: number): string {
    const s = this.state;
    const tr = s.units[trId];
    const zone = getMap().locations[tr.loc];
    if (zone.kind !== 'sea') return '';
    const cargo = cargoOf(s, trId);
    let html = `<p class="hint">Aboard: ${cargo.length ? cargo.map((c) => UNIT_LABEL[c.t]).join(', ') : 'nothing'} (holds 2; at most one non-infantry).</p>`;
    let any = false;
    for (const coast of zone.coast) {
      const mov = this.movable(coast);
      const options = [...mov.entries()].filter(([t]) => UNITS[t].domain === 'land');
      if (!options.length) continue;
      any = true;
      html += `<h3>From ${esc(getMap().locations[coast].name)}</h3><div class="row wrap">`;
      for (const [t, list] of options) {
        const ok = fitsTransport(cargo, [list[0]]);
        html += `<button data-a="loadunit" data-id="${list[0].id}" ${ok ? '' : 'disabled'}>${iconSvg(t)} ${UNIT_LABEL[t]} (${list.length})</button>`;
      }
      html += `</div>`;
    }
    if (!any) html += `<p class="dim">No units on the neighbouring coasts can board.</p>`;
    return html + `<button data-a="cancelmode">Done loading</button>`;
  }

  private combatPanel(): string {
    const s = this.state;
    const list = battlesToFight(s);
    if (!list.length) return `<p class="hint">All battles are resolved.</p>`;
    let html = `<ul class="battles">`;
    for (const loc of list) {
      const deps = battleDependencies(s, loc);
      const plan = planBattle(s, loc);
      const est = plan.attackers.length && plan.defenders.length ? estimateBattle(plan.setup, 200) : null;
      const label = est ? `${Math.round((plan.kind === 'land' ? est.capture || est.attackerWin : est.attackerWin) * 100)}% win` : plan.raiders.length ? 'bombing raid' : 'unopposed';
      html += `<li><button data-a="battle" data-loc="${loc}" ${deps.length ? 'disabled' : ''}>
        <b>${esc(getMap().locations[loc].name)}</b><span class="dim">${deps.length ? 'after naval battle' : label}</span></button></li>`;
    }
    html += `</ul><button data-a="autoall">Auto-resolve all</button>`;
    return html;
  }

  private placePanel(): string {
    const s = this.state;
    const pool = Object.entries(s.purchased).filter(([, n]) => n) as [UnitType, number][];
    if (!pool.length) return `<p class="hint">Nothing left to place. End your turn when ready.</p>`;
    let html = `<div class="row wrap">`;
    for (const [t, n] of pool) {
      const active = this.mode.kind === 'place' && this.mode.t === t;
      html += `<button class="${active ? 'active' : ''}" data-a="placepick" data-t="${t}"><span class="own-${s.current}">${iconSvg(t)}</span> ${UNIT_LABEL[t]} ×${n}</button>`;
    }
    html += `</div>`;
    const sites = [...placementSites(s)].map(([id, cap]) => `${esc(getMap().locations[id].name)} (${cap})`);
    html += `<p class="dim">Factory capacity left: ${sites.join(', ') || 'none'}</p>`;
    return html;
  }

  private infoPanel(loc: string): string {
    const s = this.state;
    const m = getMap().locations[loc];
    let html = `<section class="info"><h3>${esc(m.name)}</h3>`;
    if (m.kind === 'land') {
      const o = s.owner[loc];
      html += `<p><span class="chip own-${o}">${o === 'neutral' ? 'Neutral' : POWER_NAME[o]}</span> · income ${m.income}
        ${m.capital ? ' · <b>capital</b>' : ''}${m.city ? ` · ★ ${esc(m.city)}` : ''}${s.factory[loc] ? ' · factory' : ''}</p>`;
    }
    const units = unitsAt(s, loc);
    const byOwner = new Map<Power, Map<UnitType, number>>();
    for (const u of units) {
      const mm = byOwner.get(u.owner) ?? new Map();
      mm.set(u.t, (mm.get(u.t) ?? 0) + 1);
      byOwner.set(u.owner, mm);
    }
    for (const [o, mm] of byOwner) {
      html += `<div class="unitline"><span class="chip own-${o}">${POWER_NAME[o]}</span>`;
      for (const [t, n] of mm) html += `<span class="u own-${o}" title="${UNIT_LABEL[t]}">${iconSvg(t)}${n}</span>`;
      html += `</div>`;
    }
    if (!units.length) html += `<p class="dim">No units.</p>`;
    return html + `</section>`;
  }

  private logPanel(): string {
    const lines = this.state.log.slice(-30).reverse();
    const named = (l: string) => l.replace(/^(germany|ussr|japan|uk|usa)\b/, (m) => POWER_NAME[m as Power]).replace(/ (east|west|north|south|central)_(\w+)/g, (_m, a: string, b: string) => ` ${a[0].toUpperCase()}${a.slice(1)} ${b[0].toUpperCase()}${b.slice(1)}`);
    return `<section class="log"><h3>Log</h3>${lines.map((l) => `<div>${esc(named(l))}</div>`).join('')}</section>`;
  }

  // -------------------------------------------------------------------------
  // Map interaction
  // -------------------------------------------------------------------------

  private pickedUnits(): Unit[] {
    if (!this.sel) return [];
    const mov = this.movable(this.sel);
    const out: Unit[] = [];
    for (const [t, n] of this.picks) out.push(...(mov.get(t) ?? []).slice(0, n));
    return out;
  }

  /** Destinations reachable by every picked group (land, sea and air move separately). */
  private destinationsFor(units: Unit[]): Map<string, Map<string, string[]>> {
    const groups = new Map<string, number[]>();
    for (const u of units) {
      const d = UNITS[u.t].domain;
      groups.set(d, [...(groups.get(d) ?? []), u.id]);
    }
    let common: Map<string, Map<string, string[]>> | null = null;
    for (const [, ids] of groups) {
      const d = destinations(this.state, ids);
      const next = new Map<string, Map<string, string[]>>();
      for (const [dest, path] of d) {
        if (common && !common.has(dest)) continue;
        next.set(dest, new Map([...(common?.get(dest) ?? []), [ids.join(','), path]]));
      }
      common = next;
    }
    return common ?? new Map();
  }

  private updateHighlights() {
    const s = this.state;
    let dest: Iterable<string> = [];
    let src: string[] = [];
    if (s.phase === 'combatMove' || s.phase === 'nonCombatMove') {
      if (this.mode.kind === 'unload') dest = this.unloadTargets(this.mode.transport);
      else if (this.sel) dest = this.destinationsFor(this.pickedUnits()).keys();
      if (!this.sel) {
        src = [...new Set(Object.values(s.units).filter((u) => u.owner === s.current && !cannotMove(s, u)).map((u) => u.loc))];
      }
    } else if (s.phase === 'combat') {
      src = battlesToFight(s);
    } else if (s.phase === 'place' && this.mode.kind === 'place') {
      dest = this.placeTargets(this.mode.t);
    }
    this.map.highlight('dest', dest);
    this.map.highlight('src', src);
    this.map.select(this.sel);
  }

  private unloadTargets(trId: number): string[] {
    const tr = this.state.units[trId];
    const zone = getMap().locations[tr.loc];
    if (zone.kind !== 'sea') return [];
    return zone.coast.filter((c) => unloadTransport(cloneState(this.state), trId, c).ok);
  }

  private placeTargets(t: UnitType): string[] {
    const s = this.state;
    if (t === 'factory') {
      return getMap()
        .territories.filter((x) => s.owner[x.id] === s.current && s.ownerAtTurnStart[x.id] === s.current && x.income > 0 && !s.factory[x.id])
        .map((x) => x.id);
    }
    const sites = [...placementSites(s).keys()];
    if (UNITS[t].domain !== 'sea') return sites;
    const zones = new Set<string>();
    for (const f of sites) for (const z of (getMap().locations[f] as { seas: string[] }).seas) zones.add(z);
    return [...zones];
  }

  private onMapClick(id: string) {
    const s = this.state;
    if (s.winner) return;
    if (this.isAi()) {
      this.sel = this.sel === id ? null : id;
      this.map.select(this.sel);
      this.renderSide();
      return;
    }
    // Act on highlighted destinations first.
    if ((s.phase === 'combatMove' || s.phase === 'nonCombatMove') && this.sel) {
      if (this.mode.kind === 'unload') {
        const trId = this.mode.transport;
        if (this.unloadTargets(trId).includes(id)) {
          this.checkpoint();
          const r = unloadTransport(s, trId, id);
          if (!r.ok) this.toast(r.reason);
          this.mode = { kind: 'none' };
          this.refresh();
        }
        return;
      }
      const picked = this.pickedUnits();
      if (picked.length && id !== this.sel) {
        const dests = this.destinationsFor(picked);
        const plan = dests.get(id);
        if (plan) {
          this.checkpoint();
          for (const key of plan.keys()) {
            const r = moveUnits(s, key.split(',').map(Number), id);
            if (!r.ok) this.toast(r.reason);
          }
          this.sel = id;
          this.picks.clear();
          this.refresh();
          return;
        }
      }
    }
    if (s.phase === 'combat' && battlesToFight(s).includes(id)) {
      this.openBattle(id);
      return;
    }
    if (s.phase === 'place' && this.mode.kind === 'place') {
      const t = this.mode.t;
      if (this.placeTargets(t).includes(id)) {
        this.checkpoint();
        let err: string | null;
        if (UNITS[t].domain === 'sea') {
          const factory = [...placementSites(s).keys()].find((f) => (getMap().locations[f] as { seas: string[] }).seas.includes(id))!;
          err = placeUnit(s, t, factory, id);
        } else err = placeUnit(s, t, id);
        if (err) this.toast(err);
        if (!s.purchased[t]) this.mode = { kind: 'none' };
        this.refresh();
        return;
      }
    }
    // Otherwise select.
    this.sel = id === this.sel ? null : id;
    this.picks.clear();
    this.mode = { kind: 'none' };
    this.updateHighlights();
    this.renderSide();
  }

  private onHover(id: string | null, ev: MouseEvent) {
    const tt = this.tooltip;
    if (!id) {
      tt.style.display = 'none';
      return;
    }
    const m = getMap().locations[id];
    const s = this.state;
    let text = `<b>${esc(m.name)}</b>`;
    if (m.kind === 'land') {
      const o = s.owner[id];
      text += `<br>${o === 'neutral' ? 'Neutral' : POWER_NAME[o]} · ${m.income} PU${m.city ? ` · ★ ${esc(m.city)}` : ''}`;
    }
    const n = unitsAt(s, id).length;
    if (n) text += `<br>${n} unit${n > 1 ? 's' : ''}`;
    const odds = this.hoverOdds(id);
    if (odds) {
      const pct = Math.round(Math.max(0, odds.o.win) * 100);
      text += `<div class="ttodds"><div class="dim">${odds.label}</div>`;
      if (odds.o.win >= 0) text += `<div class="ttbar"><span class="odds-bg-${odds.o.cls}" style="width:${pct}%"></span></div>`;
      text += `<div class="odds-${odds.o.cls}">${esc(odds.o.text)}</div></div>`;
    }
    tt.innerHTML = text;
    tt.style.display = 'block';
    // Keep it on screen: flip to the other side of the pointer near the right or bottom edge.
    const w = tt.offsetWidth;
    const h = tt.offsetHeight;
    const x = ev.clientX + 14 + w > window.innerWidth - 4 ? ev.clientX - 14 - w : ev.clientX + 14;
    const y = ev.clientY + 14 + h > window.innerHeight - 4 ? ev.clientY - 14 - h : ev.clientY + 14;
    tt.style.left = `${Math.max(4, x)}px`;
    tt.style.top = `${Math.max(4, y)}px`;
  }

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  private onAction(e: Event) {
    const btn = (e.target as HTMLElement).closest('[data-a]') as HTMLElement | null;
    if (!btn || btn.tagName === 'INPUT') return;
    const a = btn.dataset.a!;
    const s = this.state;
    const t = btn.dataset.t as UnitType;
    const always = ['fullscreen', 'menu', 'close', 'copysave', 'pastesave', 'loadpaste', 'newgame', 'start', 'continue', 'savefile', 'loadfile', 'aispeed', 'aipause', 'takeover', 'handover'];
    if (s && this.isAi() && !always.includes(a)) return;
    switch (a) {
      case 'aispeed':
        this.aiDelay = Number(btn.dataset.ms) || 500;
        break;
      case 'aipause':
        this.aiPaused = !this.aiPaused;
        break;
      case 'takeover':
      case 'handover': {
        const p = btn.dataset.p as Power;
        this.session.players[p].controller = a === 'takeover' ? 'human' : 'ai';
        this.closeModal();
        this.toast(`${POWER_NAME[p]} is now played by ${a === 'takeover' ? 'you' : 'the computer'}`);
        break;
      }
      case 'undo':
        return this.doUndo();
      case 'end':
        return this.doEndPhase();
      case 'fullscreen':
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else
          document.documentElement.requestFullscreen?.().catch(() => this.toast('Full screen is not available here — try your browser’s own full-screen key (F11).'));
        return;
      case 'confirm-end':
        this.closeModal();
        return this.doEndPhase(true);
      case 'copysave':
        navigator.clipboard
          .writeText(JSON.stringify({ session: this.session, state: this.state }))
          .then(() => this.toast('Saved game copied to the clipboard'))
          .catch(() => this.toast('Copy was blocked by the browser'));
        return;
      case 'pastesave':
        return this.openModal(`<div class="dialog"><h2>Paste a saved game</h2>
          <textarea id="pastebox" rows="8" placeholder="Paste the saved game text here"></textarea>
          <div class="row end"><button data-a="close">Cancel</button><button class="primary" data-a="loadpaste">Load</button></div></div>`);
      case 'loadpaste':
        try {
          this.loadGame((this.modal.querySelector('#pastebox') as HTMLTextAreaElement).value);
        } catch (err) {
          this.toast(`Could not load: ${(err as Error).message}`);
        }
        return;
      case 'menu':
        return this.showMenu();
      case 'buy+':
      case 'buy-': {
        const next = { ...s.buying, [t]: Math.max(0, (s.buying[t] ?? 0) + (a === 'buy+' ? 1 : -1)) };
        const err = setPurchase(s, next);
        if (err) this.toast(err);
        break;
      }
      case 'buyclear':
        setPurchase(s, {});
        break;
      case 'research': {
        const n = Number((document.getElementById('rdice') as HTMLInputElement).value) || 1;
        const r = research(s, n, this.rng);
        if (r.error) this.toast(r.error);
        else this.toast(`Rolled ${r.rolls.join(' ')}${r.gained ? ` — breakthrough: ${TECHS[r.gained].name}!` : ' — no breakthrough'}`);
        break;
      }
      case 'pick+':
      case 'pick-':
        this.picks.set(t, Math.max(0, (this.picks.get(t) ?? 0) + (a === 'pick+' ? 1 : -1)));
        break;
      case 'pickall':
        if (this.sel) for (const [tt, list] of this.movable(this.sel)) this.picks.set(tt, list.length);
        break;
      case 'picknone':
        this.picks.clear();
        break;
      case 'load':
        this.mode = { kind: 'load', transport: Number(btn.dataset.id) };
        break;
      case 'loadunit': {
        if (this.mode.kind !== 'load') return;
        this.checkpoint();
        const r = loadTransport(s, this.mode.transport, [Number(btn.dataset.id)]);
        if (!r.ok) this.toast(r.reason);
        break;
      }
      case 'unload':
        this.mode = { kind: 'unload', transport: Number(btn.dataset.id) };
        break;
      case 'cancelmode':
        this.mode = { kind: 'none' };
        break;
      case 'battle':
        return this.openBattle(btn.dataset.loc!);
      case 'selloc':
        this.sel = btn.dataset.loc!;
        this.picks.clear();
        this.mode = { kind: 'none' };
        break;
      case 'autoall':
        return this.autoResolveAll();
      case 'fight':
        return this.fight(btn.dataset.loc!);
      case 'placepick':
        this.mode = this.mode.kind === 'place' && this.mode.t === t ? { kind: 'none' } : { kind: 'place', t };
        break;
      case 'close':
        this.closeModal();
        break;
      case 'newgame':
        return this.showSetup(false);
      case 'start':
        return this.startFromSetup();
      case 'continue': {
        const saved = readSave();
        if (saved) this.loadGame(saved);
        return;
      }
      case 'savefile':
        return this.saveToFile();
      case 'loadfile':
        return this.loadFromFile();
      default:
        return;
    }
    this.refresh();
  }

  private onChange(e: Event) {
    const input = e.target as HTMLInputElement;
    if (input.dataset.a === 'sbr' && this.sel) {
      const s = this.state;
      const bombers = unitsAt(s, this.sel).filter((u) => u.owner === s.current && u.t === 'bomber');
      this.checkpoint();
      if (input.checked) {
        const err = setStrategicBombing(s, bombers.map((b) => b.id));
        if (err) this.toast(err);
      } else for (const b of bombers) b.sbr = undefined;
      this.refresh();
    }
    if (input.dataset.a === 'ctl') {
      const d = this.modal.querySelector<HTMLSelectElement>(`#d-${input.dataset.p}`);
      if (d) d.disabled = (input as unknown as HTMLSelectElement).value !== 'ai';
    }
    if (input.id === 'o-hist') {
      for (const r of this.modal.querySelectorAll<HTMLElement>('tr.doctrine')) r.hidden = !input.checked;
    }
    if (input.name === 'vmode') {
      const n = this.modal.querySelector<HTMLInputElement>('#o-cities');
      if (n) n.disabled = input.value !== 'cities';
    }
  }

  // -------------------------------------------------------------------------
  // Battles
  // -------------------------------------------------------------------------

  private forceHtml(units: { t: UnitType; owner: Power }[]): string {
    const counts = new Map<string, number>();
    for (const u of units) counts.set(`${u.owner}|${u.t}`, (counts.get(`${u.owner}|${u.t}`) ?? 0) + 1);
    return [...counts]
      .map(([k, n]) => {
        const [o, t] = k.split('|') as [Power, UnitType];
        return `<span class="u own-${o}" title="${UNIT_LABEL[t]}">${iconSvg(t)}${n}</span>`;
      })
      .join('');
  }

  private openBattle(loc: string) {
    const s = this.state;
    const deps = battleDependencies(s, loc);
    if (deps.length) {
      this.toast(`Fight the naval battle in ${getMap().locations[deps[0]].name} first`);
      return;
    }
    const plan = planBattle(s, loc);
    const est = plan.attackers.length && plan.defenders.length ? estimateBattle(plan.setup, 1000) : null;
    const name = getMap().locations[loc].name;
    let html = `<div class="dialog battle"><h2>Battle for ${esc(name)}</h2>
      <div class="sides"><div><h3>Attacker</h3>${this.forceHtml(plan.attackers)}
      ${plan.bombard.length ? `<p class="dim">Bombarding: ${plan.bombard.map((u) => UNIT_LABEL[u.t]).join(', ')}</p>` : ''}
      ${plan.raiders.length ? `<p class="dim">Bombing raid: ${plan.raiders.length} bomber(s)</p>` : ''}</div>
      <div><h3>Defender</h3>${this.forceHtml(plan.defenders) || '<span class="dim">none</span>'}</div></div>`;
    if (est) {
      html += `<div class="odds"><div class="bar"><span class="win" style="width:${est.attackerWin * 100}%"></span><span class="draw" style="width:${est.draw * 100}%"></span></div>
        <p>Attacker wins <b>${pct(est.attackerWin)}</b>${plan.kind === 'land' ? ` (captures ${pct(est.capture)})` : ''} · defender holds ${pct(est.defenderWin)}${est.draw > 0.005 ? ` · mutual destruction ${pct(est.draw)}` : ''}</p>
        <p class="dim">Expected losses: attacker ${est.attackerLoss.toFixed(0)} PU, defender ${est.defenderLoss.toFixed(0)} PU</p></div>`;
    }
    html += `<label class="row">Retreat:
        <select id="retreat" ${plan.canRetreat ? '' : 'disabled'}>
          <option value="never">Fight to the end</option>
          <option value="odds">If win chance drops below 40%</option>
          <option value="round1">After the first round</option>
        </select>${plan.canRetreat ? '' : '<span class="dim">(not possible after a landing)</span>'}</label>
      <div class="row end"><button data-a="close">Cancel</button><button class="primary" data-a="fight" data-loc="${loc}">Fight!</button></div></div>`;
    this.openModal(html);
  }

  private retreatPolicy(loc: string, policy: string) {
    if (policy === 'round1') return () => true;
    if (policy === 'odds') {
      const base = planBattle(this.state, loc).setup;
      return (r: { attackers: readonly { t: UnitType; hp: number }[]; defenders: readonly { t: UnitType; hp: number }[] }) =>
        estimateBattle({ ...base, attackers: [...r.attackers], defenders: [...r.defenders], bombard: [] }, 200).attackerWin < 0.4;
    }
    return undefined;
  }

  private fight(loc: string) {
    const policy = (this.modal.querySelector('#retreat') as HTMLSelectElement | null)?.value ?? 'never';
    const name = getMap().locations[loc].name;
    let report: BattleReport;
    try {
      report = fightBattle(this.state, loc, this.rng, { record: true, shouldRetreat: this.retreatPolicy(loc, policy) });
    } catch (err) {
      this.toast((err as Error).message);
      return;
    }
    this.undo = []; // dice have been rolled
    this.openModal(`<div class="dialog battle"><h2>Battle for ${esc(name)}</h2>${this.reportHtml(report)}
      <div class="row end"><button class="primary" data-a="close">Close</button></div></div>`);
    this.refresh();
  }

  private reportHtml(r: BattleReport): string {
    let html = '';
    if (r.bombingDamage !== undefined) html += `<p>Bombing raid destroyed <b>${r.bombingDamage} PU</b>${r.bombersLost ? `; ${r.bombersLost} bomber(s) shot down` : ''}.</p>`;
    const res = r.result;
    if (res) {
      html += `<ol class="rounds">`;
      for (const l of res.log) {
        const lost = (xs: UnitType[]) => (xs.length ? xs.map((t) => UNIT_LABEL[t]).join(', ') : 'nothing');
        html += `<li>${l.round === 0 ? 'Anti-aircraft fire' : `Round ${l.round}`}: attacker lost ${lost(l.attackerLost)}; defender lost ${lost(l.defenderLost)}</li>`;
      }
      html += `</ol>`;
      const outcome = res.retreated
        ? 'The attacker retreated.'
        : res.winner === 'attacker'
          ? r.captured
            ? 'Victory — territory captured!'
            : 'Victory — the enemy was destroyed.'
          : res.winner === 'defender'
            ? 'The attack failed.'
            : 'Both sides were destroyed or neither could hit the other.';
      html += `<p class="outcome">${outcome}</p><p class="dim">Losses: attacker ${res.attackerLoss} PU, defender ${res.defenderLoss} PU</p>`;
    } else if (r.captured) html += `<p class="outcome">Territory captured.</p>`;
    return html;
  }

  private autoResolveAll() {
    const s = this.state;
    const lines: string[] = [];
    for (let guard = 0; guard < 200; guard++) {
      const next = battlesToFight(s).find((l) => battleDependencies(s, l).length === 0);
      if (!next) break;
      const r = fightBattle(s, next, this.rng, {});
      const name = getMap().locations[next].name;
      lines.push(
        `<li><b>${esc(name)}</b>: ${r.result ? (r.result.winner === 'attacker' ? (r.captured ? 'captured' : 'won') : r.result.retreated ? 'retreated' : r.result.winner === 'defender' ? 'failed' : 'no result') : r.captured ? 'captured' : ''}${r.bombingDamage !== undefined ? ` (bombing: ${r.bombingDamage} PU)` : ''}</li>`,
      );
    }
    this.undo = [];
    this.openModal(`<div class="dialog"><h2>Battle results</h2><ul>${lines.join('')}</ul><div class="row end"><button class="primary" data-a="close">Close</button></div></div>`);
    this.refresh();
  }

  // -------------------------------------------------------------------------
  // Modals: setup, menu, game over
  // -------------------------------------------------------------------------

  private openModal(html: string) {
    this.modal.innerHTML = `<div class="backdrop"></div>${html}`;
    this.modal.hidden = false;
  }

  private closeModal() {
    this.modal.hidden = true;
    this.modal.innerHTML = '';
    if (this.state) this.scheduleAi();
  }

  showSetup(canContinue: boolean) {
    let rows = '';
    for (const p of TURN_ORDER) {
      rows += `<tr><td><span class="chip own-${p}">${POWER_NAME[p]}</span></td>
        <td><select id="c-${p}" data-a="ctl" data-p="${p}"><option value="human" ${p === 'germany' ? 'selected' : ''}>Human</option><option value="ai" ${p !== 'germany' ? 'selected' : ''}>Computer</option></select></td>
        <td><select id="d-${p}" ${p === 'germany' ? 'disabled' : ''}><option value="low">Low</option><option value="medium" selected>Medium</option><option value="high">High</option></select></td></tr>
        <tr class="doctrine"><td></td><td colspan="2" class="dim">${esc(doctrineFor(p, true).summary)}</td></tr>`;
    }
    this.openModal(`<div class="dialog setup">
      <h1>Global Front <span>1942</span></h1>
      <p class="dim">A grand-strategy game of the Second World War for up to five players.</p>
      <h3>Players</h3>
      <table class="players"><thead><tr><th>Nation</th><th>Played by</th><th>AI difficulty</th></tr></thead><tbody>${rows}</tbody></table>
      <label class="row"><input type="checkbox" id="o-hist" checked> Computer players follow their nation's historical way of war <span class="dim">(as described under each nation)</span></label>
      <h3>Optional rules</h3>
      <label class="row"><input type="checkbox" id="o-ll"> Low-luck dice (fewer extreme results)</label>
      <label class="row"><input type="checkbox" id="o-tech"> Technology research</label>
      <label class="row"><input type="checkbox" id="o-no"> National objectives (bonus income)</label>
      <label class="row"><input type="checkbox" id="o-neu"> Neutral nations can be attacked</label>
      <div class="row"><span>Axis victory:</span>
        <label><input type="radio" name="vmode" value="cities" checked> hold <input type="number" id="o-cities" value="16" min="10" max="22"> of 22 victory cities</label>
        <label><input type="radio" name="vmode" value="capitals"> take Moscow, London and Washington</label></div>
      <p class="dim">The Allies win by capturing Berlin and Tokyo.</p>
      <div class="row end">
        ${canContinue ? '<button data-a="continue">Continue saved game</button>' : ''}
        <button data-a="loadfile">Load from file…</button>
        <button data-a="pastesave">Paste save…</button>
        ${this.state ? '<button data-a="close">Cancel</button>' : ''}
        <button class="primary" data-a="start">Start new game</button></div></div>`);
  }

  private startFromSetup() {
    const q = <T extends HTMLElement>(sel: string) => this.modal.querySelector(sel) as T;
    const players = {} as Record<Power, PlayerSetup>;
    for (const p of TURN_ORDER) {
      players[p] = {
        controller: q<HTMLSelectElement>(`#c-${p}`).value as 'human' | 'ai',
        difficulty: q<HTMLSelectElement>(`#d-${p}`).value as Difficulty,
      };
    }
    const vmode = (this.modal.querySelector('input[name="vmode"]:checked') as HTMLInputElement).value as 'cities' | 'capitals';
    this.startGame(
      { players, historical: q<HTMLInputElement>('#o-hist').checked },
      {
        lowLuck: q<HTMLInputElement>('#o-ll').checked,
        techResearch: q<HTMLInputElement>('#o-tech').checked,
        nationalObjectives: q<HTMLInputElement>('#o-no').checked,
        neutralsAttackable: q<HTMLInputElement>('#o-neu').checked,
        victoryMode: vmode,
        axisCitiesToWin: Math.min(22, Math.max(10, Number(q<HTMLInputElement>('#o-cities').value) || 16)),
      },
    );
  }

  private showMenu() {
    const s = this.state;
    const objectives = s.options.nationalObjectives
      ? `<h3>National objectives — ${POWER_NAME[s.current]}</h3><ul>${OBJECTIVES.filter((o) => o.power === s.current)
          .map((o) => `<li class="${o.met(s) ? 'met' : ''}">${o.met(s) ? '✔' : '○'} <b>${esc(o.name)}</b> (+${o.bonus}): ${esc(o.description)}</li>`)
          .join('')}</ul>`
      : '';
    this.openModal(`<div class="dialog"><h2>Menu</h2>
      <div class="row wrap"><button data-a="savefile">Download save file</button><button data-a="copysave">Copy save</button>
        <button data-a="loadfile">Load from file…</button><button data-a="pastesave">Paste save…</button><button data-a="newgame">New game…</button></div>
      <p class="dim">Your game is also saved automatically in this browser after every action.</p>
      ${objectives}
      <h3>Nations</h3><ul>${TURN_ORDER.map((p) => {
        const who = this.session.players[p];
        const ctl = who.controller === 'ai'
          ? `computer (${who.difficulty}) <button data-a="takeover" data-p="${p}">Take over</button>`
          : `you <button data-a="handover" data-p="${p}">Hand to computer</button>`;
        return `<li><span class="chip own-${p}">${POWER_NAME[p]}</span> ${s.treasury[p]} PU, income ${income(s, p)}${s.tech[p].length ? `, tech: ${s.tech[p].map((t) => TECHS[t].name).join(', ')}` : ''} — ${ctl}</li>`;
      }).join('')}</ul>
      <p class="dim">Tips: drag to pan, scroll to zoom, Esc clears a selection, Ctrl+Z undoes a move.</p>
      <div class="row end"><button class="primary" data-a="close">Close</button></div></div>`);
  }

  private saveToFile() {
    const blob = new Blob([JSON.stringify({ session: this.session, state: this.state })], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `global-front-round${this.state.round}-${this.state.current}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  private loadFromFile() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      try {
        this.loadGame(await f.text());
      } catch (err) {
        this.toast(`Could not load: ${(err as Error).message}`);
      }
    };
    input.click();
  }

  private showGameOver() {
    const w = this.state.winner!;
    this.openModal(`<div class="dialog"><h1>${w === 'axis' ? 'Axis' : 'Allied'} Victory</h1>
      <p>The war ended in round ${this.state.round}.</p>
      <div class="row end"><button data-a="close">View map</button><button class="primary" data-a="newgame">New game…</button></div></div>`);
  }

  /** In-page confirmation (browser pop-ups can be blocked). */
  private ask(message: string, yes: string) {
    this.openModal(`<div class="dialog"><h2>Are you sure?</h2><p>${esc(message)}</p>
      <div class="row end"><button data-a="close">Go back</button><button class="primary" data-a="confirm-end">${esc(yes)}</button></div></div>`);
  }

  private toast(msg: string) {
    const t = el('div', 'toastmsg');
    t.textContent = msg;
    this.toastEl.append(t);
    while (this.toastEl.children.length > 3) this.toastEl.firstChild!.remove();
    setTimeout(() => t.remove(), 3500);
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  return e;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Browser storage can be unavailable (private mode, sandboxed frames). */
function readSave(): string | null {
  try {
    return localStorage.getItem(SAVE_KEY);
  } catch {
    return null;
  }
}
