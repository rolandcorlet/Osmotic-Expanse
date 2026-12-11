// The Ledger: the one shared record of the session. Every screen reads it and
// only this file writes it. An action goes in, a new Ledger comes out, or a
// RuleError explains in plain words why the action is not allowed.

import { rollDice, checkOwnDice, d6 } from './dice.js';
import * as R from './rules.js';
import * as MAP from './map.js';
import { parseSeed } from './seeds.js';
import { successChance } from './odds.js';
import { buildHand } from '../data/chargen/build.js';
import { ATLAS, OSMOTIC } from '../data/chargen/model.generated.js';
import { BURSTS, EV as BURST_EV, DOMAIN as BURST_DOMAIN, BONDED_EXTRA, burstByName } from './bursts.js';

export class RuleError extends Error {}

const MAX_ROLLS = 400;
const MAX_LOG = 400;

const clone = (o) => (typeof structuredClone === 'function' ? structuredClone(o) : JSON.parse(JSON.stringify(o)));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const key = (kind, id) => `${kind}:${id}`;

// ---------------------------------------------------------------- new session
export function newGameId() {
  return `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function newSession(scenario) {
  const s = {
    v: 1,
    seq: 0,
    scenarioId: scenario.id,
    title: scenario.title,
    // One game, from New game to New game. Its history is kept under saves/games/<gameId>.
    gameId: newGameId(),
    scene: { siteId: scenario.sites[0].id },
    players: {},
    organisms: {},
    creatures: {},
    clocks: {},
    beat: 0,
    fight: null,
    // Which site hazard last went off, and when. CORE 8.1: a Cycle is six seconds of combat, so
    // inside a Pulse War a hazard is budgeted per Cycle; outside one there are no Cycles and the
    // unit is the scene, whose number is sceneNo (bumped by scene.set, where the place or the
    // purpose changes). Bench 12-13 Nov: this budget was only prose for the Director, so the same
    // gas pocket went off twice in one scene.
    hazards: {},
    sceneNo: 1,
    requests: [],
    rolls: [],
    log: [],
    story: [],
    // The setting words the table has already had explained (or seen in the story, where a tap explains them).
    words: [],
    // Session zero: agreed before play. The pause word stops the scene at once.
    zero: { pauseWord: 'SLACK WATER', tone: '', lines: [], open: true },
    cohesion: 0, // the table's shared trust; an Oath kept pays one (CORE 11.4)
    // The table's memory: people, factions, places and threads met in play, so the Director
    // keeps them consistent and can bring them back. Host and Director only.
    cast: {},
    // How far the Director may go beyond the page: 'page' (nothing it was not given),
    // 'callbacks' (people and threads from earlier may return; the default), and
    // 'adlib' (it may also invent people, places and one small encounter a site, written down as canon).
    improv: 'callbacks',
    // Sharing out the harvest (Roly, 12 Nov 2026): every Specimen is offered in turn, by a picking
    // order that rotates and is kept for the whole game. Take it or pass, you go to the back.
    loot: { order: [], queue: [], offer: null, auto: {} }, // auto: a player's standing choice per grade
    nextId: 1,
    map: MAP.newMap(), // where everyone stands (the map, below)
  };
  for (const h of scenario.hands) s.organisms[h.id] = makeOrganism(h);
  for (const c of scenario.clocks) s.clocks[c.id] = { id: c.id, name: c.name, segments: c.segments, filled: c.start || 0, says: c.says, ...(c.track ? { track: true } : {}) };
  // Director's Codex 5.2: "Three clocks per campaign, always": COLONY, ORDER and CORE. ORDER opens
  // when a Vector opens it; COLONY and CORE stand from the first scene and travel with the Cohort.
  for (const c of CAMPAIGN_CLOCKS) if (!s.clocks[c.id]) s.clocks[c.id] = { ...c, filled: 0, campaign: true };
  return s;
}

// A new game. With keepPlayers the table stays seated: the same people and the same session-zero
// terms, and, in the same Vector, the same organisms under the names they gave them, on fresh
// sheets. A different Vector has different organisms, so everyone chooses again.
export function restart(old, scenario, { keepPlayers = false, carry = true } = {}) {
  const s = newSession(scenario);
  // The host's story seeds are a library, not one game's state: they stay, and the ad-lib setting with them.
  if (old && old.seeds) { s.seeds = clone(old.seeds); s.improv = old.improv || s.improv; }
  if (old && old.face) s.face = old.face; // the Director keeps its face
  if (keepPlayers && old) {
    const same = old.scenarioId === scenario.id;
    s.zero = { ...s.zero, ...clone(old.zero || {}) };
    for (const [pid, p] of Object.entries(old.players || {})) {
      // v3 17 Nov: a campaign. Moving on to another Vector, the Cohort brings its organisms: the same
      // seat, the same body, healed and rested, with the new Vector's story hook for that seat.
      const carried = !same && carry && p.organismId && (old.organisms || {})[p.organismId] && s.organisms[p.organismId]
        ? carryOrganism(old.organisms[p.organismId], s.organisms[p.organismId], pid) : null;
      if (carried) { s.organisms[p.organismId] = carried; s.players[pid] = { name: p.name, organismId: p.organismId, agreed: !!p.agreed }; continue; }
      const oid = same && p.organismId && s.organisms[p.organismId] ? p.organismId : null;
      s.players[pid] = { name: p.name, organismId: oid, agreed: !!p.agreed };
      if (oid) {
        const was = (old.organisms || {})[oid] || {};
        s.organisms[oid].playerId = pid;
        if (was.custom && was.choices) {
          try { const o = makeOrganism(buildHand(was.choices, { level: s.organisms[oid].level, seat: oid })); o.custom = true; o.choices = was.choices; o.playerId = pid; s.organisms[oid] = o; } catch (e) { /* the build no longer passes: they fall back to the ready-made Hand */ }
        }
        if (was.named) { s.organisms[oid].name = was.name; s.organisms[oid].named = true; }
      }
    }
  }
  if (keepPlayers && old && old.scenarioId === scenario.id && old.loot) {
    s.loot.order = (old.loot.order || []).filter((id) => s.organisms[id] && s.organisms[id].playerId);
    s.loot.auto = clone(old.loot.auto || {});
  }
  // The campaign's own Clocks (ORDER, COLONY, CORE: Director's Codex 5.2) travel with the Cohort.
  if (keepPlayers && old && old.scenarioId !== scenario.id && old.clocks) {
    for (const c of Object.values(old.clocks)) if (c.campaign) s.clocks[c.id] = { ...clone(c), aiAdvanced: false, aiAdvances: 0 };
  }
  const seated = Object.keys(s.players).length;
  say(s, { now: 0 }, `A new game of ${scenario.title} begins${seated ? `, with ${seated} at the table` : ''}.`, 'scene');
  return s;
}

function makeOrganism(h) {
  return {
    id: h.id,
    hand: h.hand,
    name: h.name || h.hand,
    named: false,
    phenotype: h.phenotype,
    level: h.level || 1,
    base: { ...h.base },
    pathways: { ...h.pathways },
    hull: h.hull,
    mi: h.mi,
    miMax: h.mi,
    atp: h.atp,
    atpMax: h.atp,
    stress: 0,
    ppMax: h.pp,
    mt: h.mt,
    flow: h.flow,
    soak: h.soak || 0,
    countdown: 0,
    countdownMax: h.countdown,
    oath: h.oath ?? null,
    oathMax: h.oath ?? null,
    substrate: h.substrate || 0,
    codon: h.codon || 0,
    weapons: (h.weapons || []).map((w) => ({ ...w })),
    kit: (h.kit || []).slice(),
    adaptations: (h.adaptations || []).slice(),
    bursts: (h.bursts || []).slice(),
    notes: h.notes || '',
    tie: h.tie || '',
    firstMove: h.firstMove || '',
    conditions: [],
    band: null,
    dormant: false,
    playerId: null,
  };
}

export function makeCreature(block, { cid, name, band = 'near', siteId = null, group = null } = {}) {
  const swarm = block.segments != null;
  return {
    cid,
    blockId: block.id,
    name: name || block.name,
    cls: block.cls || '',
    tier: block.tier || 1,
    mt: block.mt,
    mi: swarm ? null : block.mi,
    miMax: swarm ? null : block.mi,
    segments: swarm ? block.segments : null,
    segMax: swarm ? block.segments : null,
    soak: block.soak || 0,
    bracedSoak: block.bracedSoak || 0,
    bracedMt: block.bracedMt || 0,
    canReact: !/caged|wounded/i.test(block.cls || ''), // Bestiary: Reactive Osmosis is open to Standards, Elites, Catastrophes and swarm clusters
    bd: block.bd || 0,
    type: block.type || '',
    pool: block.pool,
    ppMax: block.pp,
    flow: block.flow ?? null,
    freqMod: block.freqMod || 0,
    band,
    siteId,
    group: group || block.order || block.id,
    conditions: [],
    down: false,
    hidden: false,
  };
}

// --------------------------------------------------------------------- apply
// ctx: { role: 'host' | 'player' | 'table', pid, rng, now, scenario, bestiary }
export function apply(state, action, ctx) {
  if (!action || typeof action.type !== 'string') throw new RuleError('That action is not understood.');
  const h = HANDLERS[action.type];
  if (!h) throw new RuleError(`Unknown action "${action.type}".`);
  if (h.host && ctx.role !== 'host') throw new RuleError('Only the host can do that.');
  if (ctx.role === 'table' && !h.table) throw new RuleError('The table screen only watches.');
  const s = clone(state);
  s.seq += 1;
  if (!s.story) s.story = []; // sessions saved before the story existed
  const bandsBefore = Object.fromEntries(Object.values(s.creatures).map((c) => [c.cid, c.band]));
  h.run(s, action, ctx);
  try { fightParty(s, ctx); } catch (e) { if (!(e instanceof RuleError)) throw e; }
  try { mapSync(s, ctx, bandsBefore); } catch (e) { /* a broken map is redrawn next time */ }
  clockFills(s, ctx);
  payStages(s, ctx);
  fightRunsOut(s, ctx);
  if (s.rolls.length > MAX_ROLLS) s.rolls = s.rolls.slice(-MAX_ROLLS);
  if (s.log.length > MAX_LOG) s.log = s.log.slice(-MAX_LOG);
  if (s.story.length > MAX_LOG) s.story = s.story.slice(-MAX_LOG);
  return s;
}

// ------------------------------------------------------------------- helpers
// v3: a Pulse War with nobody left to fight ends by itself (bench 16 Nov, thinking off: both swarms
// were wreckage and the fight ran another twenty-five turns because nobody called it over, which
// also blocked every harvest and the way on). It waits for any throw still in the air.
function fightRunsOut(s, ctx) {
  if (!s.fight) return;
  const foes = Object.values(s.fight.actors).filter((a) => a.kind === 'cre').map((a) => s.creatures[a.id]).filter(Boolean);
  // Only wreckage counts: a creature that stood down can be struck back into the fight.
  const up = foes.filter((c) => !c.down);
  if (up.length) { s.fight.hadFoe = true; return; }
  if (!s.fight.hadFoe || (s.requests || []).length) return;
  const cycles = s.fight.cycle;
  s.fight = null;
  s.requests = [];
  say(s, ctx, `Nothing is left fighting: the Pulse War is over after ${cycles} Cycle${cycles > 1 ? 's' : ''}.`, 'turn');
}

// v3: what a Vector prints for a Clock filling, paid once when it happens (bench 16 Nov: HUNGER
// reached 4 of 4 and nothing followed). THE FIRST CARVE 3.3, segment 4, the Render Cascade: "every
// un-shipped cut drops one grade". A C cut has no grade below it, so it stays C.
// The ORDER Clock is the campaign's, not one Vector's (Director's Codex 5.2): five segments that move
// when the Cohort harms, harvests or imitates an Order of the Bestiary. It does not exist until a
// Vector opens it (First Carve 3.3: the Render Cascade opens it at 2), and it travels to the next Vector.
export const ORDER_SEGMENTS = 5;
export const CAMPAIGN_CLOCKS = [
  { id: 'COLONY', name: 'COLONY', segments: 6, says: 'How much the Cohort has disturbed the settlements: violence in a market, unlicensed synthesis, a corpse left unharvested, a broken Oath. When it fills, the colony acts.' },
  { id: 'CORE', name: 'CORE', segments: 4, says: 'How much the Nucleoid has noticed: touching Nucleoid material, a Relic\'s Rule Break, Apotheotic Choices, Deep Naming. When it fills, the Nucleoid notices.' },
];
const CAMPAIGN_FILLS = {
  COLONY: 'the colony acts: wardens arrive, tolls rise, a contract is voided, or a mob forms',
  CORE: 'the Nucleoid notices: Curators, sequence storms, or a region\'s rules soften',
};
export function openOrderClock(s, ctx, at = 0) {
  const have = s.clocks.ORDER;
  const to = Math.min(ORDER_SEGMENTS, Math.max(have ? have.filled : 0, Math.trunc(Number(at)) || 0));
  s.clocks.ORDER = { id: 'ORDER', name: 'ORDER', segments: ORDER_SEGMENTS, filled: to, campaign: true,
    says: 'How much one Order of creatures has noticed the Cohort. It moves when the Cohort harms, harvests or imitates that Order. When it fills, that Order responds.' };
  if (!have) say(s, ctx, `A new Clock opens: ORDER, at ${to} of ${ORDER_SEGMENTS}. The Order the Cohort has been harming, harvesting or imitating has noticed. This Clock stays with the Cohort from one Vector to the next.`, 'clock');
}

// v3: what a Vector's Clocks are doing to the world right now (bench 17 Nov: SHIFT reached 3 and Drifts
// still cost 1 PP; IMMUNE reached 3 and nobody was Marked). The Vector prints it as rules:
//   stateAt   { CLOCK: { N: {...} } }  in force while the Clock is at N or more (rewinding lifts it)
//   stateBelow{ CLOCK: { N: {...} } }  in force while the Clock is at N or less (a track like GOODWILL)
//   onStage   { CLOCK: { N: {...} } }  paid once, the first time the Clock reaches N
// Effects the Engine understands: driftExtra, silence, siteHazard {site: {amount, dtype, why}},
// churnBands, churnEveryCycle, toleranceAT, goodwillCap, note (said in the briefing), and for onStage:
// mark (that many random seated organisms gain Marked), track {CLOCK: delta}.
export function worldNow(s, scenario) {
  const rules = (scenario || {}).rules || {};
  const w = { driftExtra: 0, silence: false, siteHazard: {}, churnBands: 0, churnEveryCycle: false, toleranceAT: null, goodwillCap: null, notes: [] };
  const fold = (e, why) => {
    if (!e) return;
    if (e.driftExtra) w.driftExtra += e.driftExtra;
    if (e.silence) w.silence = true;
    if (e.siteHazard) Object.assign(w.siteHazard, e.siteHazard);
    if (e.churnBands) w.churnBands = Math.max(w.churnBands, e.churnBands);
    if (e.churnEveryCycle) w.churnEveryCycle = true;
    if (e.toleranceAT) w.toleranceAT = Math.max(w.toleranceAT || 0, e.toleranceAT);
    if (e.goodwillCap != null) w.goodwillCap = w.goodwillCap == null ? e.goodwillCap : Math.min(w.goodwillCap, e.goodwillCap);
    if (e.note) w.notes.push(`${why}: ${e.note}`);
  };
  for (const [id, steps] of Object.entries(rules.stateAt || {})) {
    const c = (s.clocks || {})[id];
    if (c) for (const [n, e] of Object.entries(steps)) if (c.filled >= Number(n)) fold(e, `${c.name} ${n}+`);
  }
  for (const [id, steps] of Object.entries(rules.stateBelow || {})) {
    const c = (s.clocks || {})[id];
    if (c) for (const [n, e] of Object.entries(steps)) if (c.filled <= Number(n)) fold(e, `${c.name} at ${n} or less`);
  }
  return w;
}

function stageName(scenario, id, n) {
  const def = ((scenario || {}).clocks || []).find((c) => c.id === id);
  return def && def.stages ? def.stages[n] : '';
}

// Every body at the Cohort's site pays a standing hazard (an enzyme wash, a flood).
function payStanding(s, ctx, w, why) {
  const h = w.siteHazard[s.scene.siteId];
  if (!h) return;
  const bodies = Object.values(s.organisms).filter((o) => o.playerId && !o.dormant);
  if (!bodies.length) return;
  say(s, ctx, `${h.why}: ${h.amount} ${h.dtype} to everyone here${why ? ` (${why})` : ''}.`, 'hazard');
  for (const o of bodies) if (!nervesHold(s, ctx, o)) applyDamage(s, ctx, { kind: 'org', id: o.id }, h.amount, h.dtype, false);
}

// A peristaltic Clock (The Long Swallow's CHURN): when it fills, everyone inside is thrown and hurt,
// and it starts again. A jammed pump stops it (the Clock is stopped).
function churnFill(s, ctx, w) {
  const rule = ((ctx.scenario || {}).rules || {}).churn;
  if (!rule) return;
  const c = (s.clocks || {})[rule.clock];
  if (!c || c.filled < c.segments) return;
  c.filled = 0;
  const inside = (rule.sites || []).includes(s.scene.siteId);
  const bands = Math.max(rule.bands || 1, w.churnBands || 0);
  if (!inside) { say(s, ctx, `${c.name} fills deeper in the body; the Cohort is outside it. ${c.name} starts again at 0.`, 'clock'); return; }
  const bodies = Object.values(s.organisms).filter((o) => o.playerId && !o.dormant);
  const held = bodies.filter((o) => hasCond(o, 'Braced'));
  const thrown = bodies.filter((o) => !hasCond(o, 'Braced'));
  say(s, ctx, `${c.name} fills: everything in the compartment is pushed ${bands} band${bands > 1 ? 's' : ''} deeper and takes ${rule.amount} ${rule.dtype}${held.length ? ` (${held.map((o) => o.name).join(', ')} braced and held)` : ''}. ${c.name} starts again at 0.`, 'hazard');
  for (const o of thrown) if (!nervesHold(s, ctx, o)) applyDamage(s, ctx, { kind: 'org', id: o.id }, rule.amount, rule.dtype, false);
  shiftAllBands(s, ctx, [...thrown, ...Object.values(s.creatures).filter((x) => x.siteId === s.scene.siteId && !x.down)], bands, c.name);
}

function payStages(s, ctx) {
  const scenario = ctx.scenario || {};
  const rules = scenario.rules || {};
  s.stageSeen = s.stageSeen || {};
  for (const c of Object.values(s.clocks || {})) {
    const seen = s.stageSeen[c.id];
    if (seen == null && !c.track) { s.stageSeen[c.id] = c.filled; continue; }
    if (c.track) continue; // a track (GOODWILL) is announced below, after any cap
    if (c.filled <= seen) { s.stageSeen[c.id] = c.filled; continue; }
    for (let n = seen + 1; n <= c.filled; n++) {
      s.stagesPaid = s.stagesPaid || {};
      const key = `${c.id}:${n}`;
      const name = stageName(scenario, c.id, n);
      const ev = ((rules.onStage || {})[c.id] || {})[n];
      if (s.stagesPaid[key]) continue;
      s.stagesPaid[key] = s.seq;
      const fillStep = rules.churn && rules.churn.clock === c.id && n >= c.segments; // the fill says itself
      // A jump of several segments at once (PAPER set to 4 on its date) says only where it landed: the
      // stages it passed over did not happen in the fiction. Their printed effects are still paid.
      if (name && !fillStep && n === c.filled) say(s, ctx, `${c.name} ${n}: ${name}.`, 'clock');
      if (!ev) continue;
      if (ev.mark) {
        const pool = Object.values(s.organisms).filter((o) => o.playerId && !hasCond(o, 'Marked'));
        for (let i = 0; i < ev.mark && pool.length; i++) {
          const pick = pool.splice(Math.floor((ctx.rng ? ctx.rng() : Math.random()) * pool.length), 1)[0];
          pick.conditions.push({ name: 'Marked' });
          say(s, ctx, `${pick.name} is Marked: the body knows them now (+2 Reagents against them; they cannot be Masked).`, 'danger');
        }
      }
      for (const [tid, d] of Object.entries(ev.track || {})) {
        const t = s.clocks[tid];
        if (t) t.filled = clamp(t.filled + d, 0, t.segments);
      }
    }
    s.stageSeen[c.id] = c.filled;
  }
  const w = worldNow(s, scenario);
  if (w.goodwillCap != null && s.clocks.GOODWILL && s.clocks.GOODWILL.filled > w.goodwillCap) {
    s.clocks.GOODWILL.filled = w.goodwillCap;
  }
  // tracks announce after caps settle
  for (const c of Object.values(s.clocks || {})) if (c.track && s.stageSeen[c.id] !== c.filled) {
    const first = s.stageSeen[c.id] == null;
    s.stageSeen[c.id] = c.filled;
    if (first) continue;
    const name = stageName(scenario, c.id, c.filled);
    if (name) say(s, ctx, `${c.name} is now ${name}.`, 'clock');
  }
  churnFill(s, ctx, w);
}

function clockFills(s, ctx) {
  const ord = (s.clocks || {}).ORDER;
  if (ord && ord.filled >= ord.segments && !(s.fills || {}).ORDER) {
    s.fills = s.fills || {};
    s.fills.ORDER = { seq: s.seq, name: 'the Order responds' };
    say(s, ctx, 'ORDER is full: that Order responds, by swarming, by hunting the Cohort\'s register, by mimicking the Cohort, or (rarely) by making an offer.', 'clock');
  }
  for (const [id, what] of Object.entries(CAMPAIGN_FILLS)) {
    const c = (s.clocks || {})[id];
    if (!c || !c.campaign || c.filled < c.segments || (s.fills || {})[id]) continue;
    s.fills = s.fills || {};
    s.fills[id] = { seq: s.seq, name: what };
    say(s, ctx, `${id} is full: ${what}. This Clock belongs to the campaign: rewinding it is play (time, Cohesion or Specimens).`, 'clock');
  }
  const rules = ((ctx.scenario || {}).rules || {}).onFull || {};
  for (const [id, ev] of Object.entries(rules)) {
    const c = (s.clocks || {})[id];
    if (!c || c.filled < c.segments) continue;
    s.fills = s.fills || {};
    if (s.fills[id]) continue;
    s.fills[id] = { seq: s.seq, name: ev.name };
    let moved = 0;
    if (ev.dropUnstampedGrade) {
      for (const o of Object.values(s.organisms)) {
        const sp = o.specimens;
        if (!sp) continue;
        for (const [hi, lo] of [['G', 'C'], ['P', 'G'], ['T', 'P']]) {
          const n = sp[hi] || 0;
          if (n) { sp[lo] = (sp[lo] || 0) + n; sp[hi] = 0; moved += n; }
        }
      }
    }
    // THE FIRST CARVE 3.1, segment 6, the whale goes over: "every un-shipped cut is worth nothing".
    // Stamped and shipped cuts are safe, as with the Render Cascade.
    let lost = 0;
    if (ev.wipeUnstamped) {
      for (const o of Object.values(s.organisms)) {
        const sp = o.specimens;
        if (!sp) continue;
        for (const k of GRADES) { lost += sp[k] || 0; sp[k] = 0; }
      }
    }
    // "HUNGER jumps to 3": a Clock raised to at least a printed segment.
    for (const [rid, to] of Object.entries(ev.raise || {})) {
      const rc = s.clocks[rid];
      if (rc && rc.filled < to) { rc.filled = clamp(to, 0, rc.segments); say(s, ctx, `${rc.name} jumps to ${rc.filled} of ${rc.segments}.`, 'clock'); }
    }
    if (ev.opens && ev.opens.ORDER != null) openOrderClock(s, ctx, ev.opens.ORDER);
    say(s, ctx, `${c.name} is full: ${ev.name}.${ev.dropUnstampedGrade ? ` Every unstamped cut drops one grade (${moved} Specimen${moved === 1 ? '' : 's'} changed).` : ''}${ev.wipeUnstamped ? ` Every cut not stamped is worth nothing now (${lost} Specimen${lost === 1 ? '' : 's'} lost).` : ''}`, 'clock');
  }
}

// ---- Growth in play (ATLAS 4.1-4.3). Codon is a running total; a Level is reached when the total
// crosses its threshold (DESIGN-BIBLE ECONOMY: 20L + 20 per Level), and the Growth itself happens at
// the next Reconstitution.
export function levelForCodon(codon) {
  let L = 1;
  while (L < 20 && OSMOTIC.codonAt(L + 1) <= (Number(codon) || 0)) L += 1;
  return L;
}
export const GROW_KEYS = ['VSC', 'DFF', 'RTC', 'OSM', 'AFF'];
// What one Growth needs: one Synthesis Choice, two at a Stage transition (Levels 6, 11, 16).
export function growthNeeds(level) {
  const now = OSMOTIC.stageOf(level), next = OSMOTIC.stageOf(level + 1);
  return { level: level + 1, choices: next.stage > now.stage ? 2 : 1, stage: next.stage > now.stage ? next.roman : null, tier: OSMOTIC.burstTierMax(level + 1) };
}
function growOne(s, ctx, o, choices) {
  const need = growthNeeds(o.level);
  const list = [].concat(choices || []).slice(0, 4);
  if (list.length !== need.choices) throw new RuleError(`Level ${need.level} takes ${need.choices === 2 ? 'two Synthesis Choices (a Stage transition gives a free one)' : 'one Synthesis Choice'}.`);
  if (list.filter((c) => c && c.kind === 'grown').length > 1) throw new RuleError('One Baseline grade per Growth (ATLAS 4.1).');
  const said = [];
  o.bursts = o.bursts || []; o.adaptations = o.adaptations || [];
  const draft = { base: { ...o.base }, pathways: { ...o.pathways }, bursts: [...o.bursts], adaptations: [...o.adaptations], substrate: o.substrate, d: { miMax: 0, countdownMax: 0, ppMax: 0, mt: 0, flow: 0, atpMax: 0, oathMax: 0 }, kit: [] };
  for (const c of list) {
    const kind = String((c || {}).kind || ''), key = String((c || {}).key || '');
    if (kind === 'grown') {
      if (!GROW_KEYS.includes(key)) throw new RuleError('Choose a Baseline.');
      if (draft.base[key] >= 6) throw new RuleError(`${key} is already 6, the most.`);
      draft.base[key] += 1;
      if (key === 'VSC') { draft.d.miMax += 4; draft.d.countdownMax += 1; }
      if (key === 'DFF') { draft.d.ppMax += 1; draft.d.mt += 1; draft.d.flow += 1; }
      if (key === 'RTC') draft.d.atpMax += 2;
      if (key === 'AFF' && o.oathMax != null) draft.d.oathMax += 1;
      said.push(`${key} ${draft.base[key]}`);
    } else if (kind === 'rank') {
      if (!R.PATHWAYS.includes(key) && draft.pathways[key] == null) throw new RuleError('Choose a Pathway.');
      if ((draft.pathways[key] || 0) >= 4) throw new RuleError(`${key} is already rank 4, Sovereign.`);
      draft.pathways[key] = (draft.pathways[key] || 0) + 1;
      said.push(`${key} rank ${draft.pathways[key]}`);
    } else if (kind === 'burst') {
      const b = ATLAS.bursts.find((x) => x.n === key);
      if (!b) throw new RuleError('Choose a Burst.');
      if (b.t > need.tier) throw new RuleError(`${b.n} is Tier ${b.t}; Level ${need.level} reaches Tier ${need.tier}.`);
      if (draft.bursts.includes(b.n)) throw new RuleError(`${o.name} already knows ${b.n}.`);
      draft.bursts.push(b.n);
      draft.kit.push(`Burst: ${b.n} (${b.d[0]}${b.d.slice(1).toLowerCase()}, Tier ${b.t}, cost ${b.c}, ${b.b})`);
      said.push(`the Burst ${b.n}`);
    } else if (kind === 'adapt') {
      const a = ATLAS.adaptations.find((x) => x.n === key);
      if (!a) throw new RuleError('Choose an Adaptation.');
      if (draft.adaptations.includes(a.n)) throw new RuleError(`${o.name} already has ${a.n}.`);
      if (/\+\s*\d/.test(a.s)) throw new RuleError(`${a.n} also costs a Specimen (${a.s}); the host settles that one by hand.`);
      const cost = parseInt(a.s, 10) || 0;
      if (cost > draft.substrate) throw new RuleError(`${a.n} costs ${cost} S and ${o.name} has ${draft.substrate} S.`);
      draft.substrate -= cost;
      draft.adaptations.push(a.n);
      if (a.n === 'Denser Wall') { draft.d.miMax += 6; draft.d.flow -= 1; }
      if (a.n === 'Oathkeeper' && o.oathMax != null) draft.d.oathMax += 1;
      if (a.n === 'Chemical Literacy') draft.pathways['Sequence Reading'] = Math.min(4, (draft.pathways['Sequence Reading'] || 0) + 1);
      draft.kit.push(`Adaptation: ${a.n} (${a.e})`);
      said.push(`${a.n} (${cost} S)`);
    } else throw new RuleError('A Synthesis Choice is a Baseline grade, a Pathway rank, a Burst or an Adaptation.');
  }
  // Every Growth: +2 max MI (the Level term). A Stage transition: +6 more (ATLAS 4.3).
  draft.d.miMax += 2 + (need.stage ? 6 : 0);
  o.level = need.level;
  o.base = draft.base; o.pathways = draft.pathways; o.bursts = draft.bursts; o.adaptations = draft.adaptations;
  o.substrate = draft.substrate;
  o.miMax += draft.d.miMax; o.mi = Math.min(o.miMax, o.mi + draft.d.miMax);
  o.countdownMax += draft.d.countdownMax;
  o.ppMax += draft.d.ppMax; o.mt += draft.d.mt; o.flow += draft.d.flow;
  o.atpMax += draft.d.atpMax; o.atp = Math.min(o.atpMax, o.atp + draft.d.atpMax);
  if (o.oathMax != null) { o.oathMax += draft.d.oathMax; o.oath = Math.min(o.oathMax, (o.oath || 0) + draft.d.oathMax); }
  o.kit = [...(o.kit || []), ...draft.kit];
  o.growth = [...(o.growth || []), { level: need.level, choices: list }];
  say(s, ctx, `${o.name} Grows to Level ${need.level}${need.stage ? `, Stage ${need.stage}: a body event (+6 max MI, a new Graft Slot, the Phenotype's Stage feature). Say what changed and who notices` : ''}: ${said.join(' and ')}. Max MI is ${o.miMax}.`, 'award');
}

// A working day passes (The Ninth Shift's Beat). The Vector's own rules say what a Beat pays:
// rules.beatClocks move one segment each, and rules.beatSets fills a Clock outright on a named Beat
// (PAPER: "the decision is issued at the end of Beat 4"). The Director calls it; the Engine counts,
// and closes one itself on a printed route cost or when a day has plainly gone by (rules.beatAfterTurns).
function endBeat(s, ctx, why) {
  const rules = (ctx.scenario || {}).rules || {};
  const clocks = [].concat(rules.beatClocks || []).filter((id) => s.clocks[id]);
  if (!clocks.length && !rules.beatSets && !rules.beatIdle) throw new RuleError('This Vector keeps no count of working days.');
  s.beat = (s.beat || 0) + 1;
  s.beatSeq = s.seq;
  say(s, ctx, `A working day ends: Beat ${s.beat}.${why ? ` ${String(why).slice(0, 120)}` : ''}`, 'clock');
  // THE FIRST CARVE 3.1: "a Beat passes with no cut signed and no haul shipped" advances CARCASS.
  // rules.beatIdle names the Clocks a day pays only when nothing was stamped or shipped in it.
  for (const id of [].concat(rules.beatIdle || [])) {
    const c = s.clocks[id];
    if (!c || c.stopped) continue;
    if (s.beatWork) { say(s, ctx, `A cut was signed or a haul shipped this Beat, so ${c.name} holds.`, 'clock'); continue; }
    const before = c.filled;
    c.filled = clamp(c.filled + 1, 0, c.segments);
    if (c.filled !== before) say(s, ctx, `No cut was signed and no haul shipped this Beat: ${c.name} is at ${c.filled} of ${c.segments}.`, 'clock');
  }
  s.beatWork = false;
  for (const id of clocks) {
    const c = s.clocks[id];
    if (c.stopped) continue;
    const before = c.filled;
    c.filled = clamp(c.filled + 1, 0, c.segments);
    if (c.filled !== before) say(s, ctx, `${c.name} is at ${c.filled} of ${c.segments}.`, 'clock');
  }
  for (const [id, to] of Object.entries((rules.beatSets || {})[s.beat] || {})) {
    const c = s.clocks[id];
    if (c && c.filled < to) { c.filled = clamp(to, 0, c.segments); say(s, ctx, `${c.name} is at ${c.filled} of ${c.segments}.`, 'clock'); }
  }
}
// Director narrations since the last Beat, at any site.
export function turnsSinceBeat(s) {
  const since = s.beatSeq || 0;
  return (s.story || []).filter((e) => e.kind === 'narration' && e.seq > since).length;
}

// An organism moving to the next Vector: everything it has become, rested; the new seat's hook.
// Below the new Vector's printed Level it is owed the Codon and the Growths to catch up, which the
// player chooses on their own screen as usual.
export function carryOrganism(was, seat, pid) {
  const o = clone(was);
  o.hand = seat.hand;
  o.tie = seat.tie; o.firstMove = seat.firstMove;
  o.playerId = pid;
  o.mi = o.miMax; o.atp = o.atpMax; o.stress = 0; o.countdown = 0; o.dormant = false; o.band = null;
  o.conditions = (o.conditions || []).filter((c) => c.name === 'Oath-scar');
  o.carried = (o.carried || 0) + 1;
  if (o.level < seat.level) {
    o.codon = Math.max(o.codon || 0, OSMOTIC.codonAt(seat.level));
    o.growTo = seat.level;
  }
  return o;
}

// The picking order: every seated organism, in the order kept; newcomers join at the back.
function lootOrder(s) {
  s.loot = s.loot || { order: [], queue: [], offer: null };
  const seated = Object.keys(s.organisms).filter((id) => s.organisms[id].playerId);
  s.loot.order = s.loot.order.filter((id) => seated.includes(id));
  for (const id of seated) if (!s.loot.order.includes(id)) s.loot.order.push(id);
  return s.loot.order;
}
function queueLoot(s, ctx, got, from) {
  lootOrder(s);
  for (const k of GRADES) for (let i = 0; i < (got[k] || 0); i++) s.loot.queue.push({ id: newId(s, 'i'), grade: k, from, siteId: s.scene.siteId });
  if (!s.loot.offer) offerNext(s, ctx);
}
// The front of the order is offered the first item waiting.
function offerNext(s, ctx) {
  const order = lootOrder(s);
  const item = s.loot.queue[0];
  if (!item || !order.length) { s.loot.offer = null; return; }
  s.loot.offer = { itemId: item.id, orgId: order[0], passes: 0 };
  settleAuto(s, ctx);
}
// A player's standing choice ("take every C that comes to me") answers for them when their turn
// comes. Items still go round in order; nobody takes out of turn.
function settleAuto(s, ctx) {
  for (let guard = 0; guard < 400 && s.loot.offer; guard++) {
    const off = s.loot.offer;
    const item = s.loot.queue.find((x) => x.id === off.itemId);
    const rule = ((s.loot.auto || {})[off.orgId] || {})[item.grade];
    if (rule !== 'take' && rule !== 'pass') return;
    decide(s, ctx, rule === 'take', true);
  }
}
// Whoever was offered goes to the back of the order, whether they took it or passed.
function rotate(s, orgId) {
  const o = s.loot.order;
  const i = o.indexOf(orgId);
  if (i >= 0) { o.splice(i, 1); o.push(orgId); }
}
const CAST_KINDS = ['person', 'faction', 'place', 'thread'];
const MAX_CAST = 400;
const MAX_FACTS = 16;
function isCohort(s, name) {
  const n = castKey(name);
  return Object.values(s.organisms || {}).some((o) => [o.name, o.hand].some((v) => v && castKey(v) === n)
    || String(o.name || '').split(/ of (?:the )?/i).some((part) => part.trim().length > 2 && castKey(part) === n));
}
function lootDecide(s, a, ctx, take) {
  const L = s.loot || {};
  const off = L.offer;
  if (!off) throw new RuleError('Nothing is being shared out.');
  if (ctx.ai) throw new RuleError('The players choose what they take. Wait for them.');
  if (ctx.role !== 'host') {
    const p = s.players[ctx.pid];
    if (!p || p.organismId !== off.orgId || s.organisms[off.orgId].playerId !== ctx.pid) throw new RuleError(`It is ${s.organisms[off.orgId].name}'s choice.`);
  }
  if (a.itemId && a.itemId !== off.itemId) throw new RuleError('That item has already been decided.');
  // "Take it, and every one of this grade after": the standing choice is set, then this item is taken.
  if (a.always) {
    const item = L.queue.find((x) => x.id === off.itemId);
    setAuto(s, off.orgId, item.grade, take ? 'take' : 'pass');
  }
  decide(s, ctx, take, false);
}
function setAuto(s, orgId, grade, rule) {
  s.loot.auto = s.loot.auto || {};
  s.loot.auto[orgId] = { ...(s.loot.auto[orgId] || {}) };
  if (rule) s.loot.auto[orgId][grade] = rule; else delete s.loot.auto[orgId][grade];
}
function decide(s, ctx, take, auto) {
  const L = s.loot;
  const off = L.offer;
  const item = L.queue.find((x) => x.id === off.itemId);
  const o = s.organisms[off.orgId];
  rotate(s, off.orgId);
  if (take) {
    o.specimens = o.specimens || { C: 0, G: 0, P: 0, T: 0 };
    o.specimens[item.grade] += 1;
    L.queue = L.queue.filter((x) => x.id !== item.id);
    say(s, ctx, `${o.name} takes a ${item.grade} Specimen from ${item.from}${auto ? ' (a standing choice)' : ''}.`, 'award');
    if (!auto) offerNext(s, ctx); else nextQuiet(s);
    return;
  }
  const passes = off.passes + 1;
  if (passes >= L.order.length) {
    L.queue = L.queue.filter((x) => x.id !== item.id);
    say(s, ctx, `Nobody takes the ${item.grade} Specimen from ${item.from}: it is left in the water.`, 'table');
    if (!auto) offerNext(s, ctx); else nextQuiet(s);
    return;
  }
  say(s, ctx, `${o.name} passes on a ${item.grade} Specimen from ${item.from}${auto ? ' (a standing choice)' : ''}.`, 'table');
  L.offer = { itemId: item.id, orgId: L.order[0], passes };
  if (!auto) settleAuto(s, ctx);
}
// Inside settleAuto's loop: set the next offer without recursing back into it.
function nextQuiet(s) {
  const item = s.loot.queue[0];
  s.loot.offer = item && s.loot.order.length ? { itemId: item.id, orgId: s.loot.order[0], passes: 0 } : null;
}
function castKey(name) { return 'k-' + String(name).toLowerCase().replace(/^(the|a|an) /, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48); }
// A name the Vector prints is from the page; otherwise the Director made it up, or the host or
// the chronicle wrote down something that came up in play.
function castOrigin(name, ctx, asked) {
  const n = String(name).toLowerCase().replace(/^(the|a|an) /, '');
  const text = JSON.stringify((ctx.scenario || {}).sites || []).toLowerCase();
  if (n.length >= 3 && text.includes(n)) return 'page';
  if (['page', 'table', 'improvised'].includes(asked)) return asked;
  return ctx.ai ? 'improvised' : 'table';
}
function say(s, ctx, text, kind = 'info') {
  s.log.push({ seq: s.seq, t: ctx.now || 0, text, kind });
}

// v3: what a body did, told to the whole table in the Story (the log is for the host). An organism its
// player is away from is marked as played by the Director.
function announce(s, ctx, o, text) {
  if (!s.story) s.story = [];
  s.story.push({ id: newId(s, 'a'), seq: s.seq, t: ctx.now || 0, site: s.scene.siteId, kind: 'action', who: o.name, orgId: o.id, away: !!(o.covered || !o.playerId), ...standInTag(s, o), text });
}

// ---- stand-ins (Roly, 18 Nov): a new player can take over an organism whose player cannot come.
// The organism stays its owner's: `ownerId` is the owner, `playerId` the stand-in playing it now,
// and `borrow` holds who, since when, what it was like then, and the Director's "Previously".
const playerNameOf = (s, pid) => ((s.players || {})[pid] || {}).name || 'someone';
function standInTag(s, o) {
  if (!o || !o.borrow || !o.playerId) return {};
  return { standIn: o.borrow.byName, standInFor: o.borrow.ownerName };
}
// What a stand-in may not do with a borrowed body: changes its owner should make. The host may.
function needOwn(s, ctx, o, what) {
  if (ctx.role === 'host' || !o || !o.borrow || o.playerId !== ctx.pid) return;
  throw new RuleError(`${o.name} is ${o.borrow.ownerName}'s, borrowed for tonight: ${what} is their call. Ask the host if it cannot wait.`);
}
function bodySnapshot(o) {
  return {
    level: o.level, mi: o.mi, miMax: o.miMax, stress: o.stress, codon: o.codon, substrate: o.substrate, dormant: !!o.dormant,
    kit: (o.kit || []).slice(), specimens: { ...(o.specimens || {}) }, conditions: (o.conditions || []).map((c) => c.name),
    oaths: (o.oaths || []).map((x) => ({ id: x.id, promise: x.promise, open: x.open })),
  };
}
// What changed while the stand-in had it, in words the owner can read.
function bodyChanges(was, o) {
  const now = bodySnapshot(o);
  const out = [];
  const num = (k, label) => { if (was[k] !== now[k] && was[k] != null && now[k] != null) out.push(`${label} ${was[k]} → ${now[k]}`); };
  num('level', 'Level'); num('codon', 'Codon'); num('substrate', 'Substrate'); num('mi', 'MI'); num('stress', 'Stress');
  if (!was.dormant && now.dormant) out.push('went Dormant');
  const gained = now.kit.filter((k) => !was.kit.includes(k));
  const lost = was.kit.filter((k) => !now.kit.includes(k));
  if (gained.length) out.push(`gained ${gained.join(', ')}`);
  if (lost.length) out.push(`no longer has ${lost.join(', ')}`);
  for (const g of ['C', 'G', 'P', 'T']) { const a = was.specimens[g] || 0; const b = now.specimens[g] || 0; if (a !== b) out.push(`${g} Specimens ${a} → ${b}`); }
  const newC = now.conditions.filter((c) => !was.conditions.includes(c));
  const goneC = was.conditions.filter((c) => !now.conditions.includes(c));
  if (newC.length) out.push(`now ${newC.join(', ')}`);
  if (goneC.length) out.push(`no longer ${goneC.join(', ')}`);
  for (const x of now.oaths) {
    const before = was.oaths.find((y) => y.id === x.id);
    if (!before) out.push(`swore an Oath: "${x.promise}"`);
    else if (before.open && !x.open) out.push(`settled the Oath "${x.promise}"`);
  }
  return out;
}
// The stand-in leaves the body: it goes to the Director until the host hands it on or gives it back.
function standInLeaves(s, ctx, o, why) {
  const by = o.borrow.byName;
  const p = s.players[o.playerId];
  if (p && p.organismId === o.id) { p.organismId = null; delete p.standIn; }
  o.playerId = null;
  o.borrow.left = true;
  say(s, ctx, `${by} has stepped away from ${o.name}${why ? ` (${why})` : ''}. The Director plays ${o.name} until the host hands it on or gives it back to ${o.borrow.ownerName}.`, 'turn');
}

function newId(s, prefix) {
  const id = `${prefix}${s.nextId}`;
  s.nextId += 1;
  return id;
}

function org(s, id) {
  const o = s.organisms[id];
  if (!o) throw new RuleError('That organism is not in this session.');
  return o;
}

function cre(s, cid) {
  const c = s.creatures[cid];
  if (!c) throw new RuleError('That creature is not in this scene.');
  return c;
}

// v3: an organism is directed when its player is away (the host covers it) or has left it. The
// Director plays a directed organism's turns and rolls for it, in the open; no player acts for it.
export const directed = (o) => !!o && (!!o.covered || !o.playerId);
function mayControl(s, ctx, orgId) {
  if (ctx.role === 'host') return true;
  const o = s.organisms[orgId];
  return !!o && o.playerId === ctx.pid && !o.covered;
}

function needControl(s, ctx, orgId) {
  if (!mayControl(s, ctx, orgId)) throw new RuleError('That is not your organism.');
}

function hasCond(body, name) {
  return body.conditions.some((c) => c.name === name);
}

function condSum(body, field) {
  return body.conditions.reduce((a, c) => a + ((R.CONDITIONS[c.name] || {})[field] || 0), 0);
}

// Put a printed condition on a set of bodies, or lift it off them, and tell the table once.
// Both the `condition` action's area form and a hazard firing use this, so a condition that
// belongs to a whole chamber costs one call and produces one line, never one per body.
function applyConditionTo(s, ctx, bodies, name, on) {
  if (!bodies.length || !R.CONDITIONS[name]) return 0;
  let touched = 0;
  for (const body of bodies) {
    if (!on) {
      const before = body.conditions.length;
      body.conditions = body.conditions.filter((c) => c.name !== name);
      if (body.conditions.length !== before) touched++;
      continue;
    }
    if (hasCond(body, name)) continue;
    const c = { name };
    if (R.CONDITIONS[name].timed && s.fight) c.until = s.fight.cycle + 1;
    body.conditions.push(c);
    touched++;
  }
  const who = bodies.map((x) => x.name).join(', ');
  const verb = bodies.length === 1 ? 'is' : 'are';
  say(s, ctx, on ? `${who} ${verb} ${name}: ${R.CONDITIONS[name].effect}` : `${who} ${verb} no longer ${name}.`, 'info');
  return touched;
}

export function orgMT(o) {
  return o.mt + condSum(o, 'mt');
}

export function creMT(c) {
  return c.mt + condSum(c, 'mt') + (hasCond(c, 'Braced') ? (c.bracedMt || 0) : 0);
}

function creSoak(c) {
  return c.soak + (hasCond(c, 'Braced') ? c.bracedSoak : 0);
}

function ppFor(s, a) {
  if (a.kind === 'org') {
    const o = s.organisms[a.id];
    return Math.max(0, o.ppMax + condSum(o, 'pp'));
  }
  const c = s.creatures[a.id];
  return Math.max(0, c.ppMax + condSum(c, 'pp'));
}

function actorOf(s, kind, id) {
  return s.fight ? s.fight.actors[key(kind, id)] : null;
}

function nameOf(s, kind, id) {
  return kind === 'org' ? s.organisms[id].name : s.creatures[id].name;
}

function spendPP(s, a, cost, what) {
  if (!a) return;
  if (a.status !== 'acting' && a.status !== 'holding') {
    throw new RuleError(`It is not ${nameOf(s, a.kind, a.id)}'s turn. Wait for your turn, or re-enter if you are holding.`);
  }
  if (a.pp < cost) throw new RuleError(`${what} costs ${cost} PP and ${nameOf(s, a.kind, a.id)} has ${a.pp}.`);
  a.pp -= cost;
}

function addStress(s, ctx, o, n, why) {
  if (n <= 0) return;
  const r = R.markStress(o.stress, n);
  o.stress = r.stress;
  if (r.collapses) {
    o.countdown = clamp(o.countdown + r.countdownMarks, 0, o.countdownMax);
    say(s, ctx, `${o.name} reaches Stress 8: Autophagic Collapse. ${r.countdownMarks} Lysis Countdown boxes marked; Stress drops to 5.`, 'danger');
    checkLysis(s, ctx, o);
  }
  if (why) say(s, ctx, `${o.name} marks ${n} Stress (${why}). Stress is ${o.stress}: ${R.stressNote(o.stress)}.`, 'stress');
}

// The lineage is the first word of the Phenotype line ("Flagellan Current Rider").
export const FLAGELLAN_STRESS_CHANCE = 0.75;
const isFlagellan = (o) => /^flagellan\b/i.test(String((o && (o.lineage || o.phenotype)) || ''));

function checkLysis(s, ctx, o) {
  if (o.countdown < o.countdownMax || o.lysed) return;
  // v3 (bench 16 Nov): the Countdown filled, the table was told Vash had dissolved, and the Engine
  // still had him at 20 MI taking turns. Total Lysis is now a state: the body is gone and stays gone.
  o.lysed = true;
  o.dormant = true;
  o.mi = 0;
  s.requests = (s.requests || []).filter((q) => !(q.actor.kind === 'org' && q.actor.id === o.id));
  say(s, ctx, `${o.name}'s Lysis Countdown is full: Total Lysis (CORE 5.6). ${o.name} is dead and takes no further part.`, 'danger');
}

// THE FIRST CARVE 3.1-3.3 print what the *place* pays on its own: "Advance +1 when: ... the Cohort
// opens a new panel", "-1 when the Cohort harvests what it kills (each body harvested: -1, never
// below 0)", "Advance +1 when: the Cohort is loud in the channels (a Pulse War...)". Those are not
// the Director's discretionary advance, so 3.4's cap (one segment per Clock per session, held by
// `aiAdvanced`) stays exactly as printed and untouched. `scenario.rules.clockTriggers` names which
// Clock each event moves, so another Vector hangs its own clocks on the same events. Rewinds clamp
// at 0 because the page says never below 0.
// A Vector prices an event one way everywhere and another way in one room. 3.3 rewinds HUNGER for
// "each body harvested: -1" - the Cohort cleaning the water - but 8.4 prints the Brood the other way
// round: "if the brood is registered, a Name. If harvested instead: 400 to 900 S, HUNGER +2, TOLL +1.
// Both are legitimate play: charge for both." Butchering the not-whale's young is not cleaning up, so
// a room's own row **replaces** the Vector's row for that event rather than adding to it; to price
// both, write both. A row may name one Clock, a list of them, or an object of signed amounts, and
// `oncePerScene` on that object makes the room price the act rather than every body in it - three
// shoal cut in one scene is one feeding, not six segments.
// The Clock that says how much the cuttable thing is still worth (CARCASS in The First Carve). A Vector
// with nothing to cut names none, and the harvest-grade rules read a Clock that is not there as zero.
const valueClockId = (ctx) => (((ctx || {}).scenario || {}).rules || {}).valueClock || 'CARCASS';
const clockTrigger = (s, ctx, name) => {
  const sc = (ctx || {}).scenario || {};
  const here = (sc.sites || []).find((x) => x.id === (((s || {}).scene || {}).siteId)) || {};
  const atSite = (here.clockTriggers || {})[name];
  return atSite !== undefined ? atSite : (((sc.rules || {}).clockTriggers || {})[name] || '');
};
// Which Clocks a row names, whatever shape it is written in. `payPanelOnce` and the Pulse War's
// `loud` price a fixed +1 the page prints, so they read the ids only; `payTrigger` below is the one
// that reads a room's own signed amounts.
const clockIds = (row) => (row && typeof row === 'object' && !Array.isArray(row)
  ? Object.keys(row).filter((k) => k !== 'oncePerScene')
  : [].concat(row || []));
// The promise has to be words the table said: quotes, asterisks and case off, and the promise must
// sit inside something a seated player has said recently (the Cohort promises together). Framing it
// as "X's own words: ..." is not their words, so a promise that merely *contains* a player's
// sentence does not pass.
const oathNorm = (t) => String(t || '').toLowerCase().replace(/[*"_\u201c\u201d]/g, '').replace(/\s+/g, ' ').trim();
function spokenAtTable(s, promise) {
  const p = oathNorm(promise);
  if (!p) return false;
  return (s.story || []).filter((e) => e.kind === 'say').slice(-40).some((e) => {
    const t = oathNorm(e.text);
    return !!t && (t === p || (p.length >= 12 && t.includes(p)));
  });
}

function payClock(s, ctx, id, delta, why) {
  const c = s.clocks[id];
  if (!c || !delta) return null;
  const before = c.filled;
  c.filled = clamp(c.filled + delta, 0, c.segments);
  if (c.filled === before) return null;
  say(s, ctx, `${c.name} moves to ${c.filled} of ${c.segments}: ${why}.`, 'clock');
  return `${c.name} is now ${c.filled} of ${c.segments} (${why})`;
}

// One printed row can price more than one Clock. THE FIRST CARVE §3.2 and §3.3 both list the Cohort
// being loud in the channels, so `loud` moves TOLL *and* HUNGER; every other row in this Vector names
// one. Reading the map as one id each is the 13 Nov afternoon gate's defect: the Director told the
// table "HUNGER moves a segment for a fight this loud" — which the page prints — while the Engine had
// moved only TOLL. So a trigger names an id or a list of them, and this pays whichever it finds.
// 3.1: "the Cohort opens a new panel (oxygen gets in; the job has a cost)". `harvest` with no creature
// and `panel.open` are both that event, and both runs of the 13 Nov evening gate paid for the SAME
// panel twice — the Director spending its one discretionary advance on a panel, and the cut paying its
// own row on top — so CARCASS climbed twice as fast as anything in the fiction did. How many panels one
// scene may pay for is the Vector's number, not the Engine's: `rules.panelOpensPerScene` says it, and
// 0 or absent means every panel opened pays its own segment.
function payPanelOnce(s, ctx, why) {
  const scene = s.sceneNo || 1;
  const perScene = Number((((ctx || {}).scenario || {}).rules || {}).panelOpensPerScene) || 0;
  const ids = clockIds(clockTrigger(s, ctx, 'panelOpens')).filter((id) => s.clocks[id]);
  const notes = [];
  for (const id of ids) {
    const c = s.clocks[id];
    if (c.panelScene !== scene) { c.panelScene = scene; c.panelCount = 0; }
    if (perScene > 0 && c.panelCount >= perScene) continue;
    c.panelCount += 1;
    const n = payClock(s, ctx, id, 1, why);
    if (n) notes.push(n);
  }
  return notes;
}

function payTrigger(s, ctx, name, delta, why) {
  const row = clockTrigger(s, ctx, name);
  const pricedAct = !!row && typeof row === 'object' && !Array.isArray(row);
  const notes = [];
  const pay = (id, amount) => {
    if (!id || !s.clocks[id] || !amount) return;
    // The room priced one act, not every body in it: the first payment in this scene sets the mark,
    // the same way `loud` pays a scene once (see the Pulse War branch).
    if (pricedAct && row.oncePerScene) {
      const scene = s.sceneNo || 1;
      if (s.clocks[id][`${name}Scene`] === scene) return;
      s.clocks[id][`${name}Scene`] = scene;
    }
    const n = payClock(s, ctx, id, amount, why);
    if (n) notes.push(n);
  };
  if (pricedAct) {
    for (const [id, amount] of Object.entries(row)) {
      if (id === 'oncePerScene') continue;
      pay(id, Number(amount) || 0);
    }
  } else {
    for (const id of Array.isArray(row) ? row : [row]) pay(id, delta);
  }
  return notes;
}

// When a site's hazard may go off again, so the Engine, the briefing and the tools all read the
// same budget. CORE 8.1: a Cycle is six seconds of combat, so inside a Pulse War a hazard is
// budgeted per Cycle; outside one there are no Cycles and the unit is the scene (sceneNo, which
// scene.set bumps when the place, the purpose or the people change). `cycle` is null when no
// Pulse War is running.
export function hazardBudget(s, siteId) {
  const cycle = s.fight ? s.fight.cycle : null;
  const scene = s.sceneNo || 1;
  const seen = (s.hazards || {})[siteId];
  if (!seen || seen.cycle !== cycle || seen.scene !== scene) return { open: true, cycle, scene };
  return { open: false, cycle, scene, until: cycle == null ? 'the next scene' : `Cycle ${cycle + 1}` };
}

// A hazard's printed band shift. The Toll-Vent pocket prices "6 Kinetic, Jostled, 1 band shift to all
// in the chamber" and the Gut Stone's Render Charge "20 Kinetic, 2-band shift": both are detonations,
// and being thrown clear is what the fiction shows, so the Engine moves everyone one step OUTWARD.
// Bands run contact → near → mid → far → loose (CORE §Bands) and loose is the floor: a hazard does not
// throw anybody out of the scene. Where the page pulls things inward it says so ("3 band shift toward
// the breach", "Breacher: the region's pressure differential then does the rest"), and those stay a
// hand call because the direction is printed for the event doing it, not for a blast. Bodies with no
// band recorded — organisms move freely and are usually untracked between Drifts — are left alone
// rather than given a position the Engine never had.
function shiftAllBands(s, ctx, bodies, steps, name) {
  const ids = R.BANDS.map((b) => b.id);
  const moved = [];
  for (const b of bodies) {
    const i = ids.indexOf(b.band || '');
    if (i < 0) continue;
    const j = Math.min(ids.length - 1, Math.max(0, i + steps));
    if (i === j) continue;
    b.band = ids[j];
    moved.push(`${b.name} at ${R.BANDS[j].name}`);
  }
  if (moved.length) say(s, ctx, `${name} throws everyone outward: ${moved.join(', ')}.`, 'hazard');
  return moved;
}

// Soak applies once, minimum 1 (§4.8). Shared by the host's plain damage ruling and by a hazard
// going off, so both pay the same arithmetic.
function applyDamage(s, ctx, t, amount, dtype, ignoreSoak) {
  if (t.kind === 'org') {
    const o = org(s, t.id);
    const dmg = ignoreSoak ? amount : Math.max(1, amount - o.soak);
    const before = o.mi;
    hurtOrganism(s, ctx, o, dmg);
    say(s, ctx, `${o.name} takes ${dmg} ${dtype || ''} damage${ignoreSoak ? ' (soak ignored)' : o.soak ? ` (${amount} - soak ${o.soak})` : ''}: MI ${before} to ${o.mi}.`, 'hit');
  } else {
    const c = cre(s, t.id);
    if (c.segments != null) {
      c.segments = Math.max(0, c.segments - amount);
      c.down = c.segments === 0;
      say(s, ctx, `${c.name} loses ${amount} Segments${c.down ? ' and is broken' : `: ${c.segments} left`}.`, 'hit');
    } else {
      hurtCreature(s, ctx, c, { overflow: 0, dmg: ignoreSoak ? amount : Math.max(1, amount - creSoak(c)) });
    }
  }
}

function hurtOrganism(s, ctx, o, dmg) {
  const r = R.applyDamage(o.mi, dmg);
  o.mi = r.mi;
  const a = actorOf(s, 'org', o.id);
  if (a) a.tookDamage = true;
  if (r.breach) {
    o.countdown = clamp(o.countdown + 1, 0, o.countdownMax);
    say(s, ctx, `Breach: the hit exceeds ${o.name}'s remaining MI by 8 or more. Straight to Dormancy, and a Countdown box is marked (${o.countdown} of ${o.countdownMax}).`, 'danger');
  }
  if (r.dormant && !o.dormant) {
    o.dormant = true;
    if (!hasCond(o, 'Leaking')) o.conditions.push({ name: 'Leaking', auto: true });
    if (!r.breach) say(s, ctx, `${o.name} is at 0 MI: Dormant and Leaking. An ally at Contact can stabilise with Synthesise (RTC + Synthesis, Threshold ${R.stabiliseAT(o.level)}).`, 'danger');
    checkLysis(s, ctx, o);
  }
  return r;
}

function hurtCreature(s, ctx, c, { overflow, dmg }) {
  if (c.segments != null) {
    const gone = Math.min(c.segments, R.segmentsRemoved(overflow));
    c.segments -= gone;
    if (c.segments <= 0) {
      c.down = true;
      say(s, ctx, `${c.name} loses ${gone} Segments and is broken.`, 'hit');
    } else {
      say(s, ctx, `${c.name} loses ${gone} Segments: ${c.segments} of ${c.segMax} left.`, 'hit');
    }
    return { segments: gone };
  }
  c.mi = Math.max(0, c.mi - dmg);
  if (c.mi === 0) {
    c.down = true;
    say(s, ctx, `${c.name} takes ${dmg} damage and goes down.`, 'hit');
  } else {
    say(s, ctx, `${c.name} takes ${dmg} damage.`, 'hit');
  }
  return { damage: dmg };
}

const SIGNATURE = {
  kinetic: 'push 1 Drift per 4 Overflow, break a graft slot, or inflict Jostled',
  lytic: 'inflict Brittle, -1 soak until repaired, or dissolve one Vial',
  osmotic: 'inflict Turgid or Flaccid, knock into the next band, or force a Fluid Navigation save',
  thermal: 'ignite the fluid for 1 Cycle, inflict Catabolic, or cauterise',
  thermic: 'ignite the fluid for 1 Cycle, inflict Catabolic, or cauterise',
  voltaic: 'inflict Locked or Overclocked, interrupt a Sustained Reaction, or Mark',
  genetic: 'inflict Hijacked, steal a Vial or held Specimen, or force a Sequence save',
};

function poolForCheck(o, { baseline, pathway, mods, scene }) {
  if (!R.BASELINES.includes(baseline)) throw new RuleError('Choose a Baseline: VSC, DFF, RTC, OSM or AFF.');
  const rank = pathway ? (o.pathways[pathway] || 0) : 0;
  // Ground the whole scene is standing in, priced once rather than per body: 8.2's opaque lane is
  // "every contest in the room is -2 dice for everyone", so it is a property of the place, not a
  // condition on each organism.
  const sceneMods = scene && scene.cloud ? [{ label: String(scene.cloud.why || 'Clouded lane').slice(0, 40), dice: Math.trunc(Number(scene.cloud.dice) || 0) }] : [];
  // v3 ruling (Roly, 17 Nov 2026): Pressure Nerves is +2 dice on Pressure Tolerance rolls.
  const own = pathway === 'Pressure Tolerance' && hasAdaptation(o, 'Pressure Nerves') ? [{ label: 'Pressure Nerves', dice: 2 }] : [];
  const p = R.buildPool({ baseline: o.base[baseline] + condBase(o, baseline), pathway: rank, mods: [...(mods || []), ...sceneMods, ...own], stress: o.stress });
  p.baselineName = baseline;
  p.pathwayName = pathway || null;
  return p;
}

// Adaptations are kept by name, or by name and what it does ("Denser Wall (+6 MI, -1 Flow)").
function hasAdaptation(o, name) { return (o.adaptations || []).some((a) => String(a).startsWith(name)); }
// Pressure Nerves (ATLAS 4.2): ignore the first hazard or environmental damage each scene.
function nervesHold(s, ctx, o) {
  if (!hasAdaptation(o, 'Pressure Nerves')) return false;
  const scene = s.sceneNo || 1;
  if (o.nervesScene === scene) return false;
  o.nervesScene = scene;
  say(s, ctx, `${o.name}'s Pressure Nerves hold: the first hazard this scene does not touch them.`, 'hazard');
  return true;
}

// Conditions that change a Baseline Grade for pools (§4.7).
function condBase(o, baseline) {
  let d = 0;
  if (baseline === 'DFF' && hasCond(o, 'Turgid')) d -= 2;
  if (baseline === 'DFF' && hasCond(o, 'Lodged')) d -= 1;
  if (baseline === 'VSC' && hasCond(o, 'Flaccid')) d -= 2;
  if (baseline === 'RTC' && hasCond(o, 'Denatured')) d -= 2;
  return d;
}

function cleanMods(mods) {
  if (!Array.isArray(mods)) return [];
  return mods
    .map((m) => ({ label: String(m.label || 'Modifier').slice(0, 40), dice: Math.trunc(Number(m.dice) || 0) }))
    .filter((m) => m.dice !== 0)
    .slice(0, 8);
}

// Add or remove dice on a waiting roll, keeping the +5 / -5 cap and Stress honest.
function addDice(s, req, label, dice) {
  const prior = req.pool.parts.filter((p) => !p.label.startsWith('Stress '));
  const stress = req.actor.kind === 'org' ? s.organisms[req.actor.id].stress : 0;
  const fixedPart = prior.find((p) => p.label === 'Printed pool');
  const basePart = prior.find((p) => p.label === 'Baseline');
  const pathPart = prior.find((p) => p.label === 'Pathway');
  const mods = prior.filter((p) => p !== fixedPart && p !== basePart && p !== pathPart).concat([/^Overdrive/.test(label) ? { label, dice, uncapped: true } : { label, dice }]);
  const next = R.buildPool({ baseline: basePart ? basePart.dice : 0, pathway: pathPart ? pathPart.dice : 0, fixed: fixedPart ? fixedPart.dice : null, mods, stress });
  next.baselineName = req.pool.baselineName;
  next.pathwayName = req.pool.pathwayName;
  req.pool = next;
  req.chance = req.at != null ? successChance(Math.min(30, next.dice), req.at) : null;
}

// CORE 1.3: the circumstances a player may claim for their own roll.
export const SITUATIONS = {
  ally1: { label: 'An ally helps', dice: 1 },
  ally2: { label: 'Two allies help', dice: 2 },
  position: { label: 'Good position', dice: 1 },
  tonic1: { label: 'Wrong tonic', dice: -1 },
  tonic2: { label: 'Wrong tonic, badly', dice: -2 },
  cover2: { label: 'Target in partial cover', dice: -2 },
  cover4: { label: 'Target in heavy cover', dice: -4 },
  squeezed: { label: 'Squeezed or pinned', dice: -2 },
};
function situationMods(list) {
  const seen = new Set();
  const out = [];
  for (const id of Array.isArray(list) ? list : []) {
    const group = String(id).replace(/\d$/, '');
    if (!SITUATIONS[id] || seen.has(group)) continue;
    seen.add(group);
    out.push({ ...SITUATIONS[id] });
  }
  return out;
}

function pushRequest(s, req) {
  req.id = newId(s, 'q');
  req.status = 'pending';
  req.madeSeq = s.seq;
  req.chance = req.at != null ? successChance(Math.min(30, req.pool.dice), req.at) : null;
  s.requests.push(req);
  return req;
}

function recordRoll(s, ctx, entry) {
  entry.id = newId(s, 'r');
  entry.seq = s.seq;
  entry.t = ctx.now || 0;
  s.rolls.push(entry);
  return entry;
}

// Roll dice for a request, or accept the dice a player rolled themselves.
function diceFor(ctx, n, own) {
  if (own != null) return { dice: checkOwnDice(own, n), source: 'own' };
  return { dice: rollDice(n, ctx.rng), source: 'app' };
}

// ------------------------------------------------------- resolving a request
function resolve(s, ctx, req, ownDice) {
  const { dice, source } = diceFor(ctx, req.pool.dice, ownDice);
  const read = R.readRoll(dice, req.at);
  const notes = [];
  const entry = {
    who: req.actor.name,
    whoKind: req.actor.kind,
    whoId: req.actor.id,
    label: req.label,
    kind: req.kind,
    n: req.pool.dice,
    parts: req.pool.parts,
    dice: read.dice,
    inhibitors: read.inhibitors,
    total: read.total,
    at: req.at,
    success: read.success,
    overflow: read.overflow,
    shortBy: read.shortBy,
    runaway: read.runaway,
    source,
    by: ctx.role === 'host' ? 'host' : (s.players[ctx.pid] || {}).name || 'player',
    practice: !!req.practice,
    notes,
  };

  let stressBefore = 0;
  if (req.actor.kind === 'org') {
    const o = s.organisms[req.actor.id];
    stressBefore = o.stress;
    if (read.inhibitors && !req.practice) {
      // v3 house rule (Roly, 16 Nov 2026): Flagellans ride strain the way they ride a current. Each
      // Inhibitor a Flagellan rolls marks Stress three times in four; the Engine throws for each one.
      let marks = read.inhibitors;
      if (isFlagellan(o)) { marks = 0; for (let i = 0; i < read.inhibitors; i++) if ((ctx.rng || Math.random)() < FLAGELLAN_STRESS_CHANCE) marks += 1; }
      const shed = read.inhibitors - marks;
      if (marks) addStress(s, ctx, o, marks, `${read.inhibitors} Inhibitor${read.inhibitors > 1 ? 's' : ''}${shed ? `, ${shed} ridden out (Flagellan: Rides It Out)` : ''}`);
      else if (shed) say(s, ctx, `${o.name} rides out ${shed} Inhibitor${shed > 1 ? 's' : ''} with no Stress (Flagellan: Rides It Out).`, 'stress');
      entry.stressMarked = marks;
      entry.stressNow = o.stress;
    }
    if (!read.success && stressBefore >= 7 && !req.practice) {
      const c = d6(ctx.rng);
      notes.push(`Stress 7 and a failed roll: Cascade d6 = ${c}, ${R.CASCADE[c].name}. ${R.CASCADE[c].effect}`);
    }
  }
  if (read.runaway) notes.push('Runaway Catalysis: no Inhibitors and two or more 6s. You gain the Rider, and any Effect Value counts twice.');

  if (req.kind === 'check') {
    if (read.success && read.overflow > 0) notes.push(`Overflow ${read.overflow} buys something: say what.`);
  } else if (req.kind === 'attack') {
    resolveAttack(s, ctx, req, read, entry, notes);
  } else if (req.kind === 'incoming') {
    resolveIncoming(s, ctx, req, read, entry, notes);
  } else if (req.kind === 'burst') {
    resolveBurst(s, ctx, req, read, entry, notes);
  } else if (req.kind === 'harvest') {
    const o = s.organisms[req.actor.id];
    if (o) entry.harvest = applyHarvest(s, ctx, o, req.harvest, { success: read.success, overflow: read.overflow || 0 }, notes);
  } else if (req.kind === 'stabilise') {
    const t = s.organisms[req.target.id];
    if (read.success && t) {
      t.mi = clamp(read.overflow + 4, 0, t.miMax);
      t.dormant = false;
      t.conditions = t.conditions.filter((c) => !(c.name === 'Leaking' && c.auto));
      t.countdown = clamp(t.countdown - 1, 0, t.countdownMax);
      notes.push(`${t.name} is stabilised at ${t.mi} MI and one Countdown box is closed.`);
    }
  }

  req.status = 'done';
  s.requests = s.requests.filter((q) => q.id !== req.id);
  recordRoll(s, ctx, entry);
  const verdict = req.at == null ? `total ${read.total}` : read.success ? `success, Overflow ${read.overflow}` : `short by ${read.shortBy}`;
  say(s, ctx, `${req.actor.name} rolls ${req.label}: ${read.dice.join(', ')} = ${read.total}${req.at != null ? ` against ${req.at}` : ''}: ${verdict}.`, 'roll');
  // The table hears how an organism's roll went, whoever threw the dice.
  if (req.actor.kind === 'org' && s.organisms[req.actor.id]) announce(s, ctx, s.organisms[req.actor.id], `${req.label}: ${verdict}.`);
  return entry;
}

// ------------------------------------------------------------------ harvest
// CORE 2.4: a Synthesise action (or ten minutes outside a fight), 1 Bulk, an OSM or RTC check
// at tier x 4 + 8. Success: the printed Specimens. Failure ruins the sample: Substrate instead.
const GRADES = ['C', 'G', 'P', 'T'];
export function parseHarvest(text) {
  const out = { C: 0, G: 0, P: 0, T: 0 };
  const head = String(text || '').split('·')[0];
  for (const m of head.matchAll(/\b([CGPT])(\d+)\b/g)) out[m[1]] += Number(m[2]);
  return out;
}
export const bulkCap = (o) => (o.base.VSC || 0) * 5;
const gradeText = (g) => GRADES.filter((k) => g[k]).map((k) => `${g[k]} ${k}`).join(', ') || 'nothing';

function applyHarvest(s, ctx, o, h, { success, overflow }, notes) {
  o.specimens = o.specimens || { C: 0, G: 0, P: 0, T: 0 };
  o.bulk = (o.bulk || 0) + 1;
  let got = null;
  let sub = 0;
  if (h.cid) {
    const c = s.creatures[h.cid];
    if (c) { c.harvested = true; c.harvestPending = false; }
    // 3.3: "Rewind -1 when: the Cohort harvests what it kills (each body harvested: -1, never
    // below 0)". The body is out of the water whether the sample came away clean or ruined.
    notes.push(...payTrigger(s, ctx, 'bodyCut', -1, `the body of ${c ? c.name : h.what} is cut and out of the water`));
    if (success) got = { ...h.yield };
    else sub = 5 * (h.yield.C || 0);
  } else {
    const carcass = (s.clocks[valueClockId(ctx)] || {}).filled || 0;
    if (success) got = carcass <= 1 && overflow >= 4 ? { C: 3, G: 1, P: 0, T: 0 } : { C: 4, G: 0, P: 0, T: 0 };
    else sub = 10;
    s.scene.cuts = (s.scene.cuts || 0) + 1;
    // 3.1: "Advance +1 when: ... the Cohort opens a new panel (oxygen gets in; the job has a cost)."
    notes.push(...payPanelOnce(s, ctx, `${h.what} is open to the oxygen`));
  }
  if (got) queueLoot(s, ctx, got, h.what);
  if (sub) o.substrate += sub;
  // Codon the site prints per harvested creature (THE FIRST CARVE §8.1: 1.5 a swarm) is paid here,
  // on a clean harvest, to each organism in the Cohort.
  if (got && h.cid) {
    const c = s.creatures[h.cid];
    const site = ((ctx.scenario || {}).sites || []).find((x) => x.id === (c ? c.siteId : s.scene.siteId)) || {};
    const pay = c && (site.harvestPays || {})[c.blockId];
    if (pay && pay.codon) {
      const ids = Object.keys(s.organisms).filter((id) => s.organisms[id].playerId);
      for (const id of ids) s.organisms[id].codon = Math.round((s.organisms[id].codon + Number(pay.codon)) * 10) / 10;
      say(s, ctx, `${pay.codon} Codon each for harvesting ${c.name}.`, 'award');
      notes.push(`${pay.codon} Codon each for the Cohort, as printed for a harvested ${c.name.replace(/ [A-Z]$/, '')}.`);
    }
  }
  const over = o.bulk > bulkCap(o);
  const line = success ? `${o.name} harvests ${h.what}: ${gradeText(got)} Specimens, unstamped, to be shared out in the picking order.` : `${o.name} ruins the cut of ${h.what}: ${sub} S of Substrate instead.`;
  notes.push(`${line} Bulk carried ${o.bulk} of ${bulkCap(o)}${over ? ' (over: -2 DFF and Stress when moving fast)' : ''}.`);
  say(s, ctx, line, 'award');
  return { got, substrate: sub };
}

function resolveAttack(s, ctx, req, read, entry, notes) {
  if (!read.success) return;
  const w = req.weapon || {};
  if (req.target.kind === 'cre') {
    const c = s.creatures[req.target.id];
    if (!c) return;
    const soak = creSoak(c);
    const dmg = R.damage({ overflow: read.overflow, bd: w.bd || 0, soak, runaway: read.runaway, flank: !!req.flank, type: w.type });
    entry.damage = dmg;
    entry.working = `Overflow ${read.overflow}${req.flank ? ' + 1 Flank Breach' : ''} + BD ${w.bd || 0} - soak ${soak} = ${dmg}`;
    const out = hurtCreature(s, ctx, c, { overflow: read.overflow + (req.flank ? 1 : 0), dmg });
    if (out.segments != null) {
      entry.segments = out.segments;
      entry.working = `Swarm: Overflow ${read.overflow} / 3, rounded up, + 1 = ${out.segments} Segments`;
    }
    // Recorded for the Director: whether the thing struck is still up.
    entry.targetName = c.name;
    entry.targetDown = !!c.down;
    if ((w.props || []).includes('Lodged') && !c.down && !hasCond(c, 'Lodged')) {
      c.conditions.push({ name: 'Lodged' });
      notes.push(`Lodged: the ${w.name} stays in. ${c.name} is at -1 DFF until it is removed.`);
    }
  }
  const sig = SIGNATURE[String(w.type || '').toLowerCase()];
  if (sig) notes.push(`${w.type} signature, choose one: ${sig}.`);
}

// ------------------------------------------------------------------ Bursts
// CORE §6.1 to §6.4: name the Burst, pay its printed ATP and PP (+2 ATP and +1 Stress outside your
// Bonded Domain), then roll RTC + the domain's Pathway against the target's Membrane Threshold or
// the printed number. Effect Value by Tier (4, 6, 8, 10), doubled by Runaway Catalysis, halved
// when Denatured. The Rider comes only with Runaway Catalysis.
export function bondedDomain(o) {
  const name = String(o.phenotype || '');
  const ph = (ATLAS.phenotypes || []).find((p) => p.n === name) || (ATLAS.phenotypes || []).find((p) => name.endsWith(` ${p.n}`));
  return ph && ph.dom ? String(ph.dom).toUpperCase() : null;
}
export function burstTierMax(level) {
  return OSMOTIC && OSMOTIC.burstTierMax ? OSMOTIC.burstTierMax(level) : level >= 16 ? 4 : level >= 11 ? 3 : level >= 6 ? 2 : 1;
}
export function burstCost(o, b) {
  const off = bondedDomain(o) && bondedDomain(o) !== b.d;
  const atp = R.atpCost(b.atp + (off ? BONDED_EXTRA.atp : 0), { stress: o.stress, conditions: o.conditions.map((c) => c.name) });
  return { atp, pp: b.pp, off, stress: off ? BONDED_EXTRA.stress : 0 };
}
function burstPathway(o, b) {
  const paths = (BURST_DOMAIN[b.d] || {}).paths || ['Catalysis'];
  let best = { name: paths[0], rank: 0 };
  for (const n of [...paths, 'Catalysis']) if ((o.pathways[n] || 0) > best.rank) best = { name: n, rank: o.pathways[n] };
  return best;
}

function beginBurst(s, ctx, o, act, a) {
  const b = burstByName(a.burst);
  if (!b) throw new RuleError(`There is no Burst called "${a.burst}". The Bursts: ${BURSTS.map((x) => x.n).join(', ')}.`);
  const known = o.bursts || [];
  if (known.length && !known.includes(b.n)) throw new RuleError(`${o.name} does not know ${b.n}. ${o.name} knows ${known.join(', ')}.`);
  if (!known.length && ctx.role !== 'host') throw new RuleError(`${o.name} knows no Bursts.`);
  if (b.t > burstTierMax(o.level)) throw new RuleError(`${b.n} is a Tier ${b.t} Burst; ${o.name} reaches Tier ${burstTierMax(o.level)} at Level ${o.level}.`);
  if (hasCond(o, 'Locked')) throw new RuleError(`${o.name} is Locked and cannot begin a Burst.`);
  const cost = burstCost(o, b);
  if (o.atp < cost.atp) throw new RuleError(`${b.n} costs ${cost.atp} ATP${cost.off ? ' (outside your Bonded Domain: +2)' : ''} and ${o.name} has ${o.atp}.`);
  if (b.apply.self && b.apply.self.substrate && (o.substrate || 0) < b.apply.self.substrate) throw new RuleError(`${b.n} costs ${b.apply.self.substrate} Substrate and ${o.name} has ${o.substrate || 0}.`);
  // Who it is aimed at.
  let target = null;
  let at = typeof b.vs === 'number' ? b.vs : null;
  if (b.on === 'creature' || (b.on === 'zone' && b.vs === 'MT')) {
    const c = cre(s, a.targetId);
    if (c.down) throw new RuleError(`${c.name} is already down.`);
    target = { kind: 'cre', id: c.cid, name: c.name };
    if (b.vs === 'MT') at = creMT(c);
  } else if (b.on === 'ally') {
    const t = a.allyId ? org(s, a.allyId) : o;
    if (b.apply.revive ? !t.dormant : t.dormant) throw new RuleError(b.apply.revive ? `${t.name} is not Dormant.` : `${t.name} is Dormant: only Resynthesis Call or a stabilise reaches them.`);
    target = { kind: 'org', id: t.id, name: t.name };
  }
  spendPP(s, act, cost.pp, b.n);
  o.atp -= cost.atp;
  act.spentAtp = true;
  if (cost.stress) addStress(s, ctx, o, cost.stress, `${b.n} is outside ${o.name}'s Bonded Domain`);
  if (b.apply.self && b.apply.self.substrate) o.substrate -= b.apply.self.substrate;
  const path = burstPathway(o, b);
  let baseName = 'RTC';
  if (b.alt && (o.base[b.alt] || 0) > (o.base.RTC || 0)) baseName = b.alt;
  const mods = [];
  if (target && target.kind === 'cre' && hasCond(s.creatures[target.id], 'Marked')) mods.push({ label: 'Target is Marked', dice: 2 });
  for (const m of situationMods(a.situation)) mods.push(m);
  if (ctx.role === 'host') for (const m of cleanMods(a.mods)) mods.push(m);
  const pool = R.buildPool({ baseline: o.base[baseName] + condBase(o, baseName), pathway: path.rank, mods, stress: o.stress });
  pool.baselineName = baseName;
  pool.pathwayName = path.name;
  pushRequest(s, {
    kind: 'burst', actor: { kind: 'org', id: o.id, name: o.name }, target,
    label: `Burst: ${b.n}${target ? ` at ${target.name}` : ''}`, pool, at, atLabel: b.vs === 'MT' ? 'Membrane Threshold' : 'Threshold',
    burst: b.n, ppCost: cost.pp,
  });
  say(s, ctx, `${o.name} begins ${b.n}: ${cost.atp} ATP and ${cost.pp} PP${cost.off ? ' (outside the Bonded Domain: +2 ATP, +1 Stress)' : ''}, ${act.pp} PP left. ${pool.dice} dice against ${at}.`, 'act');
  announce(s, ctx, o, `begins ${b.n}${target ? ` at ${target.name}` : ''}`);
}

function resolveBurst(s, ctx, req, read, entry, notes) {
  const b = burstByName(req.burst);
  const o = s.organisms[req.actor.id];
  if (!b || !o) return;
  entry.burst = b.n;
  const ap = b.apply || {};
  // What the caster pays whatever the roll (Supernova Vent, Cascade Protocol).
  if (ap.self && ap.self.stress) addStress(s, ctx, o, ap.self.stress, b.n);
  if (ap.self && ap.self.mi) { o.mi = Math.max(0, o.mi - ap.self.mi); notes.push(`${o.name} pays ${ap.self.mi} MI to ${b.n}: MI ${o.mi}.`); if (o.mi === 0) hurtOrganism(s, ctx, o, 0); }
  if (!read.success) { notes.push(`${b.n} fizzles: the ATP and PP are spent.`); return; }
  let ev = BURST_EV[b.t] || 4;
  if (hasCond(o, 'Denatured')) { ev = Math.floor(ev / 2); notes.push('Denatured: the Effect Value is halved.'); }
  const evNow = read.runaway ? ev * 2 : ev;
  const ov = read.overflow || 0;
  const t = req.target;
  const c = t && t.kind === 'cre' ? s.creatures[t.id] : null;
  const ally = t && t.kind === 'org' ? s.organisms[t.id] : null;
  const type = (BURST_DOMAIN[b.d] || {}).type || '';
  if (ap.dmg && c) {
    const soak = creSoak(c);
    let take = soak;
    if (ap.ignore === 'all' || ap.plusSoak) take = 0;
    else if (ap.ignore) take = Math.max(0, soak - ap.ignore);
    if (ap.ownSoak) take = o.soak || 0;
    const amount = Math.max(1, evNow + ov + (ap.plusSoak ? soak : 0) - take);
    entry.damage = amount;
    entry.working = `Effect Value ${evNow}${read.runaway ? ' (Runaway: doubled)' : ''} + Overflow ${ov}${ap.plusSoak ? ` + soak ${soak}` : ''}${take ? ` - ${ap.ownSoak ? 'your own soak' : 'soak'} ${take}` : ''} = ${amount} ${type}`;
    const out = hurtCreature(s, ctx, c, { overflow: ov, dmg: amount });
    if (out.segments != null) entry.working = `Swarm: Overflow ${ov} / 3, rounded up, + 1 = ${out.segments} Segments`;
    entry.targetName = c.name;
    entry.targetDown = !!c.down;
    if (ap.erase && c.down && !/catastrophe/i.test(c.cls || '')) { c.harvested = true; c.erased = true; notes.push(`${c.name} is erased: nothing is left to harvest or re-synthesise.`); }
  }
  if (ap.soakDown && c) { c.soak = Math.max(0, (c.soak || 0) - ap.soakDown); notes.push(`${c.name} is at -${ap.soakDown} soak until repaired (soak now ${c.soak}).`); }
  if (ap.soakZero && c) { c.soakLost = { was: c.soak, until: s.fight ? s.fight.cycle + 3 : null }; c.soak = 0; notes.push(`${c.name}'s graft loses all its soak for 3 Cycles.`); }
  const conds = [...(ap.cond || []), ...(read.runaway && ap.rider && ap.rider.cond ? ap.rider.cond : [])];
  for (const name of conds) { const body = c || ally; if (body) applyConditionTo(s, ctx, [body], name, true); }
  if (ap.temp && ally) { ally.mi += ap.temp; notes.push(`${ally.name} gains ${ap.temp} temporary MI: ${ally.mi}.`); }
  if (ap.heal && ally) {
    const before = ally.mi;
    ally.mi = Math.min(ally.miMax, ally.mi + evNow + ov);
    if (ap.closeBox && ally.countdown > 0) ally.countdown -= 1;
    entry.working = `Effect Value ${evNow} + Overflow ${ov} = ${evNow + ov} MI`;
    notes.push(`${ally.name} heals: MI ${before} to ${ally.mi}${ap.closeBox ? `, Countdown ${ally.countdown} of ${ally.countdownMax}` : ''}.`);
    say(s, ctx, `${ally.name} heals from ${b.n}: MI ${before} to ${ally.mi}.`, 'heal');
  }
  if (ap.regen && ally) { ally.regen = { amount: 4 + Math.floor(ov / 3), left: 3 }; notes.push(`${ally.name} will heal ${ally.regen.amount} MI at the start of each of the next 3 Cycles.`); }
  if (ap.mend && ally) {
    const cnd = ally.conditions.find((x) => !x.auto) || ally.conditions[0];
    if (cnd) { applyConditionTo(s, ctx, [ally], cnd.name, false); notes.push(`${b.n} ends ${cnd.name} on ${ally.name}.`); } else notes.push(`${ally.name} has no condition to end.`);
  }
  if (ap.revive && ally) {
    ally.mi = Math.max(1, Math.floor(ally.miMax / 2));
    ally.dormant = false;
    ally.stress = 0;
    ally.countdown = Math.max(0, ally.countdown - 1);
    ally.conditions = ally.conditions.filter((x) => !(x.name === 'Leaking' && x.auto));
    notes.push(`${ally.name} returns: MI ${ally.mi}, Stress 0, Countdown ${ally.countdown} of ${ally.countdownMax}.`);
    say(s, ctx, `${ally.name} is called back by ${b.n}: MI ${ally.mi}.`, 'heal');
  }
  if (ap.rally) {
    const gain = ov + 6;
    for (const x of Object.values(s.organisms)) {
      if (x.id === o.id || x.dormant || !actorOf(s, 'org', x.id)) continue;
      x.atp = Math.min(x.atpMax, x.atp + gain);
      x.stress = 0;
      notes.push(`${x.name} recovers ${gain} ATP (now ${x.atp}) and clears Stress.`);
    }
  }
  if (b.note) notes.push(b.note);
  if (read.runaway && b.r) notes.push(`Rider (Runaway Catalysis): ${b.r}`);
  else if (b.on === 'zone' || (!ap.dmg && !ap.cond && !ap.heal && !ap.temp && !ap.revive && !ap.mend && !ap.rally && !ap.regen && !ap.soakZero)) notes.push(`${b.n}: ${b.e}`);
}

function resolveIncoming(s, ctx, req, read, entry, notes) {
  const o = s.organisms[req.target.id];
  if (!o) return;
  if (req.reaction === 'deflect') notes.push('Deflect: Membrane Threshold +4 against this attack.');
  if (!read.success) return;
  const dmg = R.damage({ overflow: read.overflow, bd: req.bd || 0, soak: o.soak, runaway: read.runaway, braced: req.reaction === 'brace', type: req.dtype });
  entry.damage = dmg;
  entry.working = `Overflow ${read.overflow} + BD ${req.bd || 0} - soak ${o.soak} = ${Math.max(1, read.overflow + (req.bd || 0) - o.soak)}${req.reaction === 'brace' ? `, Braced: halved to ${dmg}` : ''}`;
  const before = o.mi;
  hurtOrganism(s, ctx, o, dmg);
  say(s, ctx, `${o.name} takes ${dmg} ${req.dtype || ''} damage: MI ${before} to ${o.mi}.`, 'hit');
  const sig = SIGNATURE[String(req.dtype || '').toLowerCase()];
  if (sig) notes.push(`${req.dtype} signature, the attacker chooses one: ${sig}.`);
}

// ------------------------------------------------------------ the Pulse War
// What happens to a body when its turn comes round, before it may act.
// Returns false when it cannot act this Cycle (Dormant, or a creature that is down).
function turnStartEffects(s, ctx, a) {
  if (a.kind === 'org') {
    const o = s.organisms[a.id];
    if (o.dormant) {
      // §5.4: a Dormant organism Leaks at the start of each of its turns.
      o.countdown = clamp(o.countdown + 1, 0, o.countdownMax);
      say(s, ctx, `${o.name} is Dormant and Leaking: a Countdown box is marked (${o.countdown} of ${o.countdownMax}).`, 'danger');
      checkLysis(s, ctx, o);
      return false;
    }
    if (hasCond(o, 'Leaking') && o.mi > 0) {
      o.mi = Math.max(0, o.mi - 1);
      say(s, ctx, `${o.name} is Leaking: 1 MI lost, now ${o.mi}.`, 'hit');
    }
    if (o.regen && o.regen.left > 0) {
      // Knock-on Mitosis (CORE §6.4): heals at the start of each of the next 3 Cycles.
      const before = o.mi;
      o.mi = Math.min(o.miMax, o.mi + o.regen.amount);
      o.regen.left -= 1;
      say(s, ctx, `${o.name} knits (Knock-on Mitosis): MI ${before} to ${o.mi}${o.regen.left ? `, ${o.regen.left} more Cycle${o.regen.left > 1 ? 's' : ''}` : ''}.`, 'heal');
      if (!o.regen.left) delete o.regen;
    }
    return true;
  }
  // A creature that is down, or has stood down, takes no turn.
  return !s.creatures[a.id].down && !s.creatures[a.id].stoodDown;
}

function beginTurn(s, ctx, a) {
  const f = s.fight;
  if (!turnStartEffects(s, ctx, a)) {
    a.status = 'done';
    a.pp = 0;
    return false;
  }
  a.status = 'acting';
  a.pp = ppFor(s, a);
  f.turn = a.key;
  say(s, ctx, `Cycle ${f.cycle}: ${nameOf(s, a.kind, a.id)} acts with ${a.pp} PP.`, 'turn');
  return true;
}

function advanceTurn(s, ctx) {
  const f = s.fight;
  if (!f) return;
  for (let guard = 0; guard < 500; guard++) {
    const nextKey = f.order.find((k) => f.actors[k].status === 'waiting');
    if (nextKey) {
      if (beginTurn(s, ctx, f.actors[nextKey])) return;
      continue;
    }
    f.turn = null;
    const holding = f.order.filter((k) => f.actors[k].status === 'holding');
    if (holding.length) return; // holders may still re-enter and act
    endCycle(s, ctx);
  }
}

function endCycle(s, ctx) {
  const f = s.fight;
  for (const k of f.order) {
    const a = f.actors[k];
    if (a.kind === 'org') {
      const o = s.organisms[a.id];
      if (hasCond(o, 'Overclocked')) addStress(s, ctx, o, 2, 'Overclocked at the end of the Cycle');
      // §5.8: -1 Stress at the end of a Cycle with no ATP spent and no damage taken.
      if (!o.dormant && !a.spentAtp && !a.tookDamage && o.stress > 0) {
        o.stress -= 1;
        say(s, ctx, `${o.name} spent no ATP and took no damage this Cycle: Stress eases to ${o.stress}.`, 'stress');
      }
    }
    const body = a.kind === 'org' ? s.organisms[a.id] : s.creatures[a.id];
    body.conditions = body.conditions.filter((c) => !(c.until != null && c.until <= f.cycle));
    if (body.soakLost && body.soakLost.until != null && body.soakLost.until <= f.cycle) {
      body.soak = body.soakLost.was;
      delete body.soakLost;
      say(s, ctx, `${body.name}'s graft has its soak back (${body.soak}): Digest Armour has worn off.`, 'info');
    }
    a.pp = 0;
    a.status = 'waiting';
    a.reserve = false;
    a.reacted = false;
    a.drifted = false;
    a.spentAtp = false;
    a.tookDamage = false;
    a.strikes = 0;
  }
  say(s, ctx, `End of Cycle ${f.cycle}. Unspent Pulse Points and unused Reserves are lost.`, 'turn');
  {
    const w = worldNow(s, ctx.scenario);
    payStanding(s, ctx, w, `Cycle ${f.cycle}`);
    const rule = ((ctx.scenario || {}).rules || {}).churn;
    const c = rule && s.clocks[rule.clock];
    if (c && w.churnEveryCycle && !c.stopped && (rule.sites || []).includes(s.scene.siteId)) {
      c.filled = clamp(c.filled + 1, 0, c.segments);
      say(s, ctx, `${c.name} is at ${c.filled} of ${c.segments}: it moves every Cycle now.`, 'clock');
    }
  }
  f.cycle += 1;
  f.turn = null;
}

function finishActor(s, ctx, a, hold) {
  if (hold && a.pp > 0) {
    a.status = 'holding';
    say(s, ctx, `${nameOf(s, a.kind, a.id)} holds ${a.pp} PP (Split Frequency) and may re-enter after any later organism acts.`, 'turn');
  } else {
    a.status = 'done';
    a.pp = 0; // ending a turn without holding gives up what is left (a held Reserve stays)
  }
  if (s.fight.turn === a.key) s.fight.turn = null;
}

function rollFrequency(s, ctx, label, who, mod, kind, id, own) {
  const given = Number(own);
  const die = Number.isInteger(given) && given >= 1 && given <= 6 ? given : d6(ctx.rng);
  const freq = die + mod;
  recordRoll(s, ctx, {
    who, whoKind: kind, whoId: id, label, kind: 'frequency', n: 1, parts: [{ label: 'd6', dice: 1 }],
    dice: [die], inhibitors: 0, total: freq, at: null, source: die === given ? 'own' : 'app', by: 'engine', notes: [`Frequency = d6 (${die}) + ${mod} = ${freq}`],
  });
  return { die, freq };
}

// Who takes turns in a Pulse War (Roly, 29 Nov: a body whose player had left kept getting turns): an
// organism played by someone seated at the table, one the host has the Director cover while its player is
// away, or one a stand-in stepped away from (the Director plays it until the host hands it on). A body
// whose player has left the table sits the fight out; one whose player sits down mid-fight joins it.
const seatedOrg = (s, o) => !!(o && ((o.playerId && s.players[o.playerId]) || o.covered || (o.borrow && o.borrow.left)));
function fightParty(s, ctx) {
  const f = s.fight;
  if (!f) return;
  for (const k of [...f.order]) {
    const a = f.actors[k];
    if (!a || a.kind !== 'org' || a.forced || seatedOrg(s, s.organisms[a.id])) continue;
    const o = s.organisms[a.id];
    delete f.actors[k];
    f.order = f.order.filter((x) => x !== k);
    s.requests = s.requests.filter((q) => !(q.actor.kind === 'org' && q.actor.id === a.id));
    if (o) say(s, ctx, `${o.name} has nobody at the table to play it, so it sits out the Pulse War.`, 'turn');
    if (f.turn === k) { f.turn = null; advanceTurn(s, ctx); }
    if (!s.fight) return;
  }
  for (const o of Object.values(s.organisms)) {
    if (o.dormant || !(o.playerId && s.players[o.playerId]) || f.actors[key('org', o.id)]) continue;
    const mod = o.base.DFF + condBase(o, 'DFF') + (o.pathways['Pulse Discipline'] || 0);
    const r = rollFrequency(s, ctx, 'Frequency', o.name, mod, 'org', o.id);
    addToFight(s, ctx, 'org', o.id, r.freq, r.die);
    say(s, ctx, `${o.name} joins the Pulse War (Frequency ${r.freq}); its turn comes after those already waiting this Cycle.`, 'turn');
    if (!f.turn) advanceTurn(s, ctx);
  }
}

function addToFight(s, ctx, kind, id, freq, die) {
  const f = s.fight;
  const k = key(kind, id);
  if (f.actors[k]) return;
  const body = kind === 'org' ? s.organisms[id] : s.creatures[id];
  f.actors[k] = {
    key: k, kind, id, freq, die, pp: 0, ppMax: body.ppMax, status: 'waiting',
    reserve: false, reacted: false, drifted: false, spentAtp: false, tookDamage: false, strikes: 0,
  };
  f.order.push(k);
}

function sortOrder(s) {
  const f = s.fight;
  const entries = f.order.map((k) => {
    const a = f.actors[k];
    const body = a.kind === 'org' ? s.organisms[a.id] : s.creatures[a.id];
    return { k, freq: a.freq, pp: body.ppMax, osm: a.kind === 'org' ? body.base.OSM : 0, player: a.kind === 'org' };
  });
  f.order = R.frequencyOrder(entries).map((e) => e.k);
}

function spawn(s, ctx, list, bestiary) {
  const made = [];
  for (const item of list || []) {
    const block = item.custom ? customBlock(item.custom) : bestiary[item.blockId];
    if (!block) throw new RuleError(`No block called "${item.blockId}" in the Bestiary.`);
    const count = clamp(Math.trunc(Number(item.count) || 1), 1, 12);
    const have = Object.values(s.creatures).filter((c) => c.blockId === block.id && c.siteId === s.scene.siteId).length;
    for (let i = 0; i < count; i++) {
      const cid = newId(s, 'c');
      const label = count + have > 1 ? `${item.name || block.name} ${String.fromCharCode(65 + ((have + i) % 26))}` : (item.name || block.name);
      const c = makeCreature(block, { cid, name: label, band: item.band || 'near', siteId: s.scene.siteId });
      if (item.hidden) c.hidden = true;
      s.creatures[cid] = c;
      made.push(c);
    }
  }
  return made;
}

function customBlock(c) {
  const n = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const name = String(c.name || 'Creature').slice(0, 40);
  return {
    id: `custom-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    name, cls: 'Custom', tier: n(c.tier, 1), mt: n(c.mt, 12), mi: n(c.mi, 10),
    segments: c.segments ? n(c.segments, 6) : null, soak: n(c.soak, 0), bd: n(c.bd, 1),
    type: String(c.type || 'Kinetic'), pool: n(c.pool, 3), pp: n(c.pp, 2), flow: n(c.flow, 4),
  };
}

// ------------------------------------------------------------------ handlers
const HANDLERS = {
  // ---- players
  // Session zero. The host sets the tone and the pause word; anyone may add a line
  // that stays off the page; every player agrees before they take an organism.
  'zero.set': {
    host: true,
    run(s, a, ctx) {
      const z = s.zero;
      if (typeof a.pauseWord === 'string' && a.pauseWord.trim()) z.pauseWord = a.pauseWord.trim().slice(0, 24);
      if (typeof a.tone === 'string') z.tone = a.tone.trim().slice(0, 300);
      if (a.open != null) z.open = !!a.open;
      if (a.custom != null) z.custom = !!a.custom; // players may build their own organism (on unless the host turns it off)
      say(s, ctx, `Session zero: the pause word is ${z.pauseWord}.`, 'table');
    },
  },
  'zero.line': {
    run(s, a, ctx) {
      const z = s.zero;
      const text = String(a.text || '').trim().slice(0, 120);
      if (a.remove) {
        z.lines = z.lines.filter((l) => l !== a.remove);
        say(s, ctx, 'A line was taken off the list.', 'table');
        return;
      }
      if (!text) throw new RuleError('Say what to leave out, in a few words.');
      if (z.lines.length >= 20) throw new RuleError('The list is full. Take one off first.');
      if (z.lines.some((l) => l.toLowerCase() === text.toLowerCase())) return;
      z.lines.push(text);
      // Who asked for it is nobody's business: the line is shared, the name is not.
      say(s, ctx, `Off the page for this table: ${text}.`, 'table');
    },
  },
  'zero.agree': {
    run(s, a, ctx) {
      const p = s.players[ctx.pid];
      if (!p) throw new RuleError('Join the table first.');
      if (p.agreed) return;
      p.agreed = true;
      say(s, ctx, `${p.name} has read session zero and is ready.`, 'table');
    },
  },
  // The AI Director's face on every screen (Roly, 30 Nov 2026): the host picks one of the heads, or the pictures.
  'face.set': {
    host: true,
    run(s, a) {
      const faces = { man: 'Smiling man', bust: 'Man in a hat', guardian: 'Helmeted gorilla', pirate: 'Pirate', turtle: 'Turtle soldier', turtlebust: 'Turtle warrior', gorilla: 'Gorilla in work pants', pictures: 'Gorilla (pictures)' };
      if (!faces[a.face]) throw new RuleError('That face is not one of the Director\'s.');
      if ((s.face || 'man') !== a.face) s.face = a.face;
    },
  },
  // How long the AI Director's replies are (brain/length.js reads it): anyone at the table may choose.
  'reply.length': {
    table: true, // the table screen may choose too
    run(s, a, ctx) {
      const names = { short: 'Short', standard: 'Standard', long: 'Long' };
      if (!names[a.length]) throw new RuleError('Replies are short, standard or long.');
      if ((s.replyLength || 'standard') === a.length) return;
      s.replyLength = a.length;
      const p = ctx.pid && s.players[ctx.pid];
      say(s, ctx, `${ctx.role === 'host' ? 'The host' : p ? p.name : 'The table'} asked for ${names[a.length].toLowerCase()} replies from the Director.`, 'table');
    },
  },
  join: {
    run(s, a, ctx) {
      const name = String(a.name || '').trim().slice(0, 24);
      if (!name) throw new RuleError('Tell the table your name.');
      if (!ctx.pid) throw new RuleError('This device has no player id.');
      const had = s.players[ctx.pid];
      s.players[ctx.pid] = { name, organismId: had ? had.organismId : null, agreed: had ? !!had.agreed : false };
      if (!had) say(s, ctx, `${name} joins the table.`, 'table');
    },
  },
  claim: {
    run(s, a, ctx) {
      const pid = ctx.role === 'host' && a.pid ? a.pid : ctx.pid;
      const p = s.players[pid];
      if (!p) throw new RuleError('Join the table first.');
      if (!p.agreed && ctx.role !== 'host') throw new RuleError('Read session zero and agree before you take an organism.');
      const o = org(s, a.organismId);
      if (o.playerId && o.playerId !== pid) throw new RuleError(`${o.name} is already being played.`);
      if (o.borrow && o.borrow.ownerId && o.borrow.ownerId !== pid && ctx.role !== 'host') throw new RuleError(`${o.name} is ${o.borrow.ownerName}'s. Ask the host to hand it to you as a stand-in.`);
      const had = p.organismId && p.organismId !== o.id ? s.organisms[p.organismId] : null;
      if (had && had.borrow && had.playerId === pid) standInLeaves(s, ctx, had, 'to play their own organism');
      else if (had && had.playerId === pid) had.playerId = null;
      o.playerId = pid;
      p.organismId = o.id;
      const nm = String(a.name || '').trim().slice(0, 40);
      if (nm) {
        o.name = nm;
        o.named = true;
      }
      lootOrder(s);
      say(s, ctx, `${p.name} plays ${o.name} (${o.hand}).`, 'table');
    },
  },
  // v3: a player builds their own organism into one of the four seats (data/chargen/build.js). The phone
  // sends choices only; every number is computed here, and the seat keeps its story hook unless rewritten.
  'org.grow': {
    run(s, a, ctx) {
      needControl(s, ctx, a.organismId);
      const o = org(s, a.organismId);
      if (s.fight) throw new RuleError('Nobody Grows in a Pulse War. Growth happens at a Reconstitution.');
      if (!(o.growTo > o.level)) {
        const next = OSMOTIC.codonAt(o.level + 1);
        throw new RuleError(o.codon >= next ? `${o.name} has the Codon for Level ${o.level + 1}; Growth happens at the next Reconstitution (a rest).` : `${o.name} Grows to Level ${o.level + 1} at ${next} Codon, and has ${o.codon}.`);
      }
      needOwn(s, ctx, o, 'Growing a Level');
      growOne(s, ctx, o, a.choices);
      if (o.growTo <= o.level) delete o.growTo;
    },
  },
  'org.build': {
    run(s, a, ctx) {
      const pid = ctx.role === 'host' && a.pid ? a.pid : ctx.pid;
      const p = s.players[pid];
      if (!p) throw new RuleError('Join the table first.');
      if (!p.agreed && ctx.role !== 'host') throw new RuleError('Read session zero and agree before you take an organism.');
      if (s.zero.custom === false && ctx.role !== 'host') throw new RuleError('The host has turned off building your own at this table. Choose one of the ready-made organisms.');
      const seat = String(a.seat || '');
      const cur = s.organisms[seat];
      if (!cur) throw new RuleError('Choose a seat.');
      needOwn(s, ctx, cur, 'Rebuilding it');
      if (cur.playerId && cur.playerId !== pid) throw new RuleError(`That seat is already being played by ${(s.players[cur.playerId] || {}).name || 'someone'}.`);
      const printed = (((ctx.scenario || {}).hands) || []).find((h) => h.id === seat) || {};
      const choices = { ...(a.choices || {}) };
      if (!String(choices.tie || '').trim()) choices.tie = printed.tie || '';
      if (!String(choices.firstMove || '').trim()) choices.firstMove = printed.firstMove || '';
      let hand;
      try { hand = buildHand(choices, { level: printed.level || cur.level || 1, seat }); } catch (e) { throw new RuleError(e.message); }
      if (p.organismId && p.organismId !== seat && s.organisms[p.organismId]) s.organisms[p.organismId].playerId = null;
      const o = makeOrganism(hand);
      o.custom = true; o.choices = hand.choices;
      if (hand.name) { o.name = hand.name; o.named = true; }
      o.playerId = pid; p.organismId = seat; s.organisms[seat] = o;
      lootOrder(s);
      say(s, ctx, `${p.name} builds their own organism: ${o.name}, a ${o.phenotype}, in the seat of ${printed.hand || seat}.`, 'table');
    },
  },
  // The host takes someone off the table (a phone that joined by mistake, or a player who has gone home).
  // Their organism, if they had one, stays: the Director plays it until the host hands it on.
  'player.remove': {
    host: true,
    run(s, a, ctx) {
      const p = s.players[a.pid];
      if (!p) throw new RuleError('That player is not at the table.');
      const o = p.organismId ? s.organisms[p.organismId] : null;
      if (o && o.borrow && o.playerId === a.pid) standInLeaves(s, ctx, o, 'they left the table');
      else if (o && o.borrow && o.borrow.ownerId === a.pid) { o.borrow.ownerName = o.borrow.ownerName || p.name; o.borrow.ownerLeft = true; }
      else if (o && o.playerId === a.pid) o.playerId = null;
      for (const x of Object.values(s.organisms)) if (x.playerId === a.pid) x.playerId = null;
      delete s.players[a.pid];
      s.loot.order = (s.loot.order || []).filter((id) => s.organisms[id] && s.organisms[id].playerId);
      say(s, ctx, o ? `${p.name} has left the table. ${o.name} stays, and sits out any Pulse War until the host hands it on.` : `${p.name} has left the table.`, 'table');
    },
  },
  release: {
    run(s, a, ctx) {
      const pid = ctx.role === 'host' && a.pid ? a.pid : ctx.pid;
      const p = s.players[pid];
      const o = p && p.organismId ? s.organisms[p.organismId] : null;
      if (o && o.borrow && o.playerId === pid) { standInLeaves(s, ctx, o, ''); return; }
      if (o && o.borrow && o.borrow.ownerId === pid) { p.organismId = null; o.borrow.ownerName = o.borrow.ownerName || p.name; o.borrow.ownerLeft = true; return; }
      if (o && o.playerId === pid) o.playerId = null;
      if (p) p.organismId = null;
    },
  },
  rename: {
    run(s, a, ctx) {
      needControl(s, ctx, a.organismId);
      const o = org(s, a.organismId);
      needOwn(s, ctx, o, 'Its name');
      const nm = String(a.name || '').trim().slice(0, 40);
      if (!nm) throw new RuleError('A name cannot be empty.');
      o.name = nm;
      o.named = true;
    },
  },
  weapon: {
    // Choose which printed kit option an organism carries (for example the Eyes: Dagger or Pistol).
    run(s, a, ctx) {
      needControl(s, ctx, a.organismId);
      const o = org(s, a.organismId);
      const w = o.weapons.find((x) => x.id === a.weaponId);
      if (!w) throw new RuleError('That Apparatus is not in this kit.');
      needOwn(s, ctx, o, 'Which Apparatus it carries');
      o.weapons.forEach((x) => { if (x.choice && x.choice === w.choice) x.carried = x.id === w.id; });
    },
  },

  // ---- the story: what players say they do, and what the Director narrates
  say: {
    run(s, a, ctx) {
      const text = String(a.text || '').trim().slice(0, 600);
      if (!text) throw new RuleError('Say something first.');
      let o = null;
      if (ctx.role === 'host') {
        o = a.organismId ? org(s, a.organismId) : null;
      } else {
        const p = s.players[ctx.pid];
        if (!p) throw new RuleError('Join the table first.');
        o = p.organismId ? s.organisms[p.organismId] : null;
        if (!o) {
          // Before play (Roly, 20 Nov 2026): a player who has joined but not yet taken an organism may
          // talk to the Director (questions about the game, the world, which organism to pick). Their
          // line is marked so the Director answers it as a guide and does not start the adventure.
          s.story.push({ id: newId(s, 's'), seq: s.seq, t: ctx.now || 0, site: s.scene.siteId, kind: 'say', who: p.name || 'A player', orgId: null, pid: ctx.pid, pre: true, text });
          return;
        }
        if (o.playerId !== ctx.pid) throw new RuleError(o.borrow ? `${o.borrow.byName} is standing in as ${o.name} tonight. Ask the host to give it back to you.` : `${o.name} is not yours to speak for.`);
      }
      s.story.push({ id: newId(s, 's'), seq: s.seq, t: ctx.now || 0, site: s.scene.siteId, kind: 'say', who: o ? o.name : 'The host', orgId: o ? o.id : null, ...standInTag(s, o), text });
    },
  },
  narrate: {
    host: true,
    run(s, a, ctx) {
      const text = String(a.text || '').trim().slice(0, 2400);
      if (!text) throw new RuleError('There is nothing to narrate.');
      // An answer to a player who is still choosing (before play) is part of that talk, not the story.
      const lastSay = [...s.story].reverse().find((e) => e.kind === 'say');
      const pre = !!(lastSay && lastSay.pre && !((s.players[lastSay.pid] || {}).organismId));
      s.story.push({ id: newId(s, 's'), seq: s.seq, t: ctx.now || 0, site: s.scene.siteId, kind: 'narration', who: 'The Director', by: a.by === 'ai' ? 'ai' : 'host', text, ...(pre ? { pre: true } : {}) });
      // The setting words this reply used: the table has met them now (brain/words.js keeps the list).
      if (Array.isArray(a.words) && a.words.length) {
        const have = new Set((s.words || []).map((w) => w.toLowerCase()));
        s.words = [...(s.words || []), ...a.words.map((w) => String(w).slice(0, 40)).filter((w) => w && !have.has(w.toLowerCase()))].slice(0, 300);
      }
      // A day has plainly gone by and nobody closed it: the Engine does (bench 17 Nov, Ninth Shift 5:
      // one Beat in thirty-five turns, so SHIFT never bit).
      const every = Number(((ctx.scenario || {}).rules || {}).beatAfterTurns);
      if (every > 0 && !s.fight && turnsSinceBeat(s) >= every) endBeat(s, ctx, 'The day runs out while the Cohort works.');
    },
  },

  // ---- rolls
  roll: {
    run(s, a, ctx) {
      const req = s.requests.find((q) => q.id === a.requestId);
      if (!req) throw new RuleError('That roll is no longer waiting.');
      if (req.actor.kind === 'org') needControl(s, ctx, req.actor.id);
      else if (ctx.role !== 'host') {
        // The player being struck may let the dice fall; the Engine rolls them, in the open.
        if (!(req.kind === 'incoming' && req.target && mayControl(s, ctx, req.target.id))) throw new RuleError('Creature dice are rolled by the host, in the open.');
        resolve(s, ctx, req, null);
        return;
      }
      resolve(s, ctx, req, a.dice);
    },
  },
  quickRoll: {
    run(s, a, ctx) {
      needControl(s, ctx, a.organismId);
      const o = org(s, a.organismId);
      const pool = poolForCheck(o, { baseline: a.baseline, pathway: a.pathway, mods: cleanMods(a.mods), scene: s.scene });
      const at = a.at == null || a.at === '' ? null : clamp(Math.trunc(Number(a.at)), 1, 60);
      const label = String(a.label || (a.pathway ? `${a.baseline} + ${a.pathway}` : a.baseline)).slice(0, 60);
      const req = { kind: 'check', actor: { kind: 'org', id: o.id, name: o.name }, label, pool, at, practice: !!a.practice };
      pushRequest(s, req);
      resolve(s, ctx, req, a.dice);
    },
  },
  'request.check': {
    host: true,
    run(s, a, ctx) {
      const o = org(s, a.organismId);
      const pool = poolForCheck(o, { baseline: a.baseline, pathway: a.pathway, mods: cleanMods(a.mods), scene: s.scene });
      const at = clamp(Math.trunc(Number(a.at) || 12), 1, 60);
      const label = String(a.label || (a.pathway ? `${a.baseline} + ${a.pathway}` : a.baseline)).slice(0, 60);
      const base = R.homeostatic(pool.dice);
      // Unhurried means unopposed: during a Pulse War nothing is unopposed, so the Director must roll.
      if (ctx.ai && a.unhurried && s.fight) throw new RuleError('Not unhurried during a Pulse War: ask for the roll.');
      if (a.unhurried && base >= at) {
        // §1.6: unopposed and unhurried, and the Baseline meets the Threshold. No dice, no Stress.
        recordRoll(s, ctx, {
          who: o.name, whoKind: 'org', whoId: o.id, label, kind: 'check', n: pool.dice, parts: pool.parts, dice: [],
          inhibitors: 0, total: base, at, success: true, overflow: 0, runaway: false, source: 'baseline', by: 'host',
          notes: [`No roll: unhurried and unopposed, and the Homeostatic Baseline (${pool.dice} dice x 3 = ${base}) meets Threshold ${at}.`],
        });
        say(s, ctx, `${o.name}: ${label}. No roll. Baseline ${base} meets Threshold ${at}.`, 'roll');
        return;
      }
      const req = { kind: 'check', actor: { kind: 'org', id: o.id, name: o.name }, label, pool, at, extra: cleanMods(a.mods) };
      if (a.unhurried) req.note = `Baseline ${base} does not meet Threshold ${at}, so this needs dice.`;
      pushRequest(s, req);
      say(s, ctx, `${o.name} is asked to roll ${label}: ${pool.dice} dice against Threshold ${at}.`, 'ask');
      // Said to the whole table too, with what it is for (Roly, 27 Nov: every roll announced, in every engine).
      announce(s, ctx, o, `is asked to roll, for this: ${label} (${pool.dice} dice)`);
      s.story[s.story.length - 1].ask = req.id;
    },
  },
  // v3: the host marks an organism's player as away (or back). The Director plays it while away.
  'organism.cover': {
    host: true,
    run(s, a, ctx) {
      const o = org(s, a.organismId);
      const on = !!a.on;
      if (!!o.covered === on) return;
      o.covered = on;
      if (on && a.why) o.coverWhy = String(a.why).slice(0, 20); else delete o.coverWhy;
      if (on && a.why === 'stand-in gone' && o.borrow) say(s, ctx, `${o.borrow.byName} has lost connection. The Director plays ${o.name} until they are back.`, 'turn');
      else if (on) say(s, ctx, `${o.name}'s player is away. The Director plays ${o.name}'s turns until they are back.`, 'turn');
      else say(s, ctx, `${o.name} is back in their own hands.`, 'turn');
    },
  },
  // ---- stand-ins
  // The host opens a body to a stand-in: it shows on the join screen under "Characters needing a player".
  'standin.open': {
    host: true,
    run(s, a, ctx) {
      if (ctx.ai) throw new RuleError('Who plays a body is the host\'s call, not the Director\'s.');
      const o = org(s, a.organismId);
      const on = !!a.on;
      if (on && o.borrow && o.playerId) throw new RuleError(`${o.borrow.byName} is already standing in for ${o.borrow.ownerName} as ${o.name}.`);
      if (!!o.open === on) return;
      o.open = on;
      if (on) say(s, ctx, `${o.name} needs a player tonight. Anyone joining can stand in.`, 'table');
      else say(s, ctx, `${o.name} is no longer offered to a stand-in.`, 'table');
    },
  },
  // A player takes an offered body. It stays its owner's: the stand-in borrows it.
  'standin.take': {
    run(s, a, ctx) {
      if (ctx.ai) throw new RuleError('A player chooses to stand in.');
      const pid = ctx.role === 'host' && a.pid ? a.pid : ctx.pid;
      const p = s.players[pid];
      if (!p) throw new RuleError('Join the table first.');
      if (!p.agreed && ctx.role !== 'host') throw new RuleError('Read session zero and agree before you take an organism.');
      const o = org(s, a.organismId);
      // A body whose player is not connected now (ctx.online: the players' screens open) needs no offer.
      const away = !!o.playerId && o.playerId !== pid && Array.isArray(ctx.online) && !ctx.online.includes(o.playerId);
      if (!o.open && !away && ctx.role !== 'host') throw new RuleError(`${o.name} has not been offered to a stand-in. Ask the host.`);
      const ownerId = (o.borrow && o.borrow.ownerId) || o.playerId || null;
      if (ownerId === pid) throw new RuleError(`${o.name} is yours. Ask the host to give it back to you.`);
      if (o.borrow && o.playerId && o.playerId !== pid) throw new RuleError(`${o.borrow.byName} is already standing in as ${o.name}.`);
      const had = p.organismId && p.organismId !== o.id ? s.organisms[p.organismId] : null;
      if (had && had.borrow && had.playerId === pid) standInLeaves(s, ctx, had, `to stand in as ${o.name}`);
      else if (had && had.playerId === pid) had.playerId = null;
      const ownerName = (o.borrow && o.borrow.ownerName) || (ownerId ? playerNameOf(s, ownerId) : '');
      o.open = false;
      o.covered = false;
      delete o.coverWhy;
      o.playerId = pid;
      p.organismId = o.id;
      if (!ownerId) { // nobody owns it any more: this is simply taking it on
        delete o.borrow;
        lootOrder(s);
        say(s, ctx, `${p.name} takes on ${o.name}.`, 'table');
        return;
      }
      p.standIn = true;
      const keep = o.borrow && o.borrow.ownerId === ownerId ? o.borrow : null; // a second stand-in the same night keeps the first record
      o.borrow = {
        ownerId, ownerName, by: pid, byName: p.name, since: keep ? keep.since : s.seq,
        was: keep ? keep.was : bodySnapshot(o), recap: keep ? keep.recap || '' : '',
        before: keep ? keep.before || [] : [], hands: [...(keep ? keep.hands || [] : []), p.name],
      };
      // What happened just before, for the stand-in's catch-up card when there is no Director recap.
      o.borrow.before = keep ? o.borrow.before : (s.story || []).filter((e) => e.kind === 'say' || e.kind === 'narration' || e.kind === 'action').slice(-6).map((e) => ({ who: e.who, kind: e.kind, text: String(e.text).slice(0, 300) }));
      lootOrder(s);
      say(s, ctx, `${p.name} stands in for ${ownerName} tonight, playing ${o.name}.`, 'table');
      s.story.push({ id: newId(s, 'a'), seq: s.seq, t: ctx.now || 0, site: s.scene.siteId, kind: 'action', who: o.name, orgId: o.id, away: false, text: `is played tonight by ${p.name}, standing in for ${ownerName}` });
    },
  },
  // The Director's "Previously…", written for the stand-in (brain/manager.js).
  'standin.recap': {
    host: true,
    run(s, a, ctx) {
      const o = org(s, a.organismId);
      if (!o.borrow) return;
      o.borrow.recap = String(a.text || '').trim().slice(0, 1500);
    },
  },
  // The owner is back: the host gives the body back, and the owner is told what happened to it.
  'standin.return': {
    host: true,
    run(s, a, ctx) {
      if (ctx.ai) throw new RuleError('Giving a body back is the host\'s call.');
      const o = org(s, a.organismId);
      const b = o.borrow;
      if (!b) throw new RuleError(`${o.name} is not borrowed.`);
      const sp = o.playerId && o.playerId !== b.ownerId ? s.players[o.playerId] : null;
      if (sp && sp.organismId === o.id) { sp.organismId = null; delete sp.standIn; }
      const owner = s.players[b.ownerId];
      o.playerId = owner ? b.ownerId : null;
      if (owner) owner.organismId = o.id;
      o.covered = false;
      delete o.coverWhy;
      o.open = false;
      const lines = (s.story || []).filter((e) => e.seq >= b.since && (e.orgId === o.id || e.who === o.name || e.kind === 'narration')).slice(-12).map((e) => ({ who: e.who, kind: e.kind, text: String(e.text).slice(0, 300) }));
      o.awayNote = { by: [...new Set(b.hands || [b.byName])].join(' and '), changes: bodyChanges(b.was, o), lines, at: s.seq };
      delete o.borrow;
      lootOrder(s);
      say(s, ctx, `${b.ownerName} is back, and ${o.name} is theirs again.${o.awayNote.by ? ` Thanks to ${o.awayNote.by} for standing in.` : ''}`, 'table');
    },
  },
  // The owner has read what happened while they were away.
  'standin.seen': {
    run(s, a, ctx) {
      const o = org(s, a.organismId);
      if (ctx.role !== 'host' && o.playerId !== ctx.pid) throw new RuleError('That is not your organism.');
      delete o.awayNote;
    },
  },
  'request.cancel': {
    host: true,
    run(s, a, ctx) {
      const req = s.requests.find((q) => q.id === a.requestId);
      if (!req) return;
      if (req.ppCost && s.fight) {
        const act = s.fight.actors[key(req.actor.kind, req.actor.id)];
        if (act) act.pp += req.ppCost;
      }
      s.requests = s.requests.filter((q) => q.id !== req.id);
      say(s, ctx, `The roll for ${req.label} is withdrawn.`, 'info');
      s.story = (s.story || []).filter((e) => e.ask !== req.id); // its announcement goes with it
    },
  },
  'request.adjust': {
    // The host adds or removes dice on a waiting roll, with a reason, before it is rolled.
    host: true,
    run(s, a, ctx) {
      const req = s.requests.find((q) => q.id === a.requestId);
      if (!req) throw new RuleError('That roll is no longer waiting.');
      const add = cleanMods([{ label: a.label || 'Director', dice: a.dice }]);
      if (!add.length) return;
      addDice(s, req, add[0].label, add[0].dice);
      const next = req.pool;
      say(s, ctx, `${req.label}: ${add[0].dice > 0 ? '+' : ''}${add[0].dice} dice (${add[0].label}). Now ${next.dice} dice.`, 'ask');
    },
  },
  'creature.roll': {
    host: true,
    run(s, a, ctx) {
      const n = clamp(Math.trunc(Number(a.n) || 1), 1, 30);
      const at = a.at == null || a.at === '' ? null : clamp(Math.trunc(Number(a.at)), 1, 60);
      const who = String(a.who || 'The Director').slice(0, 40);
      const req = { kind: 'check', actor: { kind: 'cre', id: a.cid || null, name: who }, label: String(a.label || 'Open roll').slice(0, 60), pool: R.buildPool({ fixed: n }), at };
      pushRequest(s, req);
      resolve(s, ctx, req, a.dice);
    },
  },

  // ---- the scene
  'scene.set': {
    host: true,
    run(s, a, ctx) {
      const site = ctx.scenario.sites.find((x) => x.id === a.siteId);
      if (!site) throw new RuleError('That site is not in this Vector.');
      if (s.fight) throw new RuleError('End the Pulse War before changing the scene.');
      // 3.3: "Advance +1 when: the Cohort kills and leaves a body unharvested". The moment of
      // leaving is now: each broken, uncut body at the site being walked out of is a Feeder that
      // was not killed (8.3: "in a long fight, a Feeder becomes four Feeders").
      for (const c of Object.values(s.creatures)) {
        if (c.siteId === s.scene.siteId && c.down && !c.harvested && !c.stoodDown) {
          payTrigger(s, ctx, 'bodyLeft', 1, `${c.name} was left uncut in the water`);
        }
      }
      // A printed route that costs a day (The Ninth Shift 7: "1 Beat if you walk it openly").
      const from = s.scene.siteId;
      const route = ((ctx.scenario.rules || {}).routeBeats || {});
      const cost = route[`${from}>${site.id}`] ?? route[`${from}>*`];
      const free = cost && cost.freeIf && Object.entries(cost.freeIf).every(([id, n]) => s.clocks[id] && s.clocks[id].filled <= n);
      if (cost && !free && from !== site.id) endBeat(s, ctx, cost.why || `The way to ${site.name} takes a day.`);
      s.scene = { siteId: site.id };
      if (s.map && from !== site.id) s.map.cameFrom = from; // the map brings the Cohort in by the way it came
      // A new scene re-arms the site hazards (CORE 8.1: "once per scene" resets when the place,
      // the purpose or the people change).
      s.sceneNo = (s.sceneNo || 1) + 1;
      s.requests = [];
      for (const o of Object.values(s.organisms)) o.band = null;
      say(s, ctx, `New scene: ${site.name}.`, 'scene');
      payStanding(s, ctx, worldNow(s, ctx.scenario), 'on arrival');
    },
  },
  'creature.add': {
    host: true,
    run(s, a, ctx) {
      const made = spawn(s, ctx, a.creatures, ctx.bestiary);
      if (s.fight) {
        const groups = {};
        for (const c of made) {
          if (!groups[c.group]) groups[c.group] = rollFrequency(s, ctx, 'Frequency', c.name.replace(/ [A-Z]$/, ''), c.freqMod, 'cre', c.cid);
          addToFight(s, ctx, 'cre', c.cid, groups[c.group].freq, groups[c.group].die);
        }
        sortOrder(s);
      }
      if (made.length) say(s, ctx, `${made.map((c) => c.name).join(', ')} ${made.length > 1 ? 'are' : 'is'} here.`, 'scene');
    },
  },
  // Ad-lib (Roly, 18 Nov): with the host's leave, the Director may bring one encounter a site that the
  // page does not print. It comes from the Bestiary with its printed numbers, no tougher than the
  // toughest thing printed for this site, at most three bodies, and it goes into the table's memory
  // as canon. The host may always add anything (creature.add); these limits are the Director's.
  'creature.adlib': {
    host: true,
    run(s, a, ctx) {
      if (ctx.ai && s.improv !== 'adlib') throw new RuleError('Ad-lib is off at this table: only the creatures printed for this site may come. The host turns ad-lib on in the Memory tab.');
      const why = String(a.why || '').trim().slice(0, 160);
      if (!why) throw new RuleError('Say why they are here, in the fiction: an invented encounter needs a reason the table can hear.');
      const block = (ctx.bestiary || {})[String(a.blockId || '')];
      if (!block) throw new RuleError(`No block called "${a.blockId}" in the Bestiary.`);
      const site = ((ctx.scenario || {}).sites || []).find((x) => x.id === s.scene.siteId) || {};
      const printedTier = Math.max(1, ...(site.encounter || []).map((e) => ((ctx.bestiary || {})[e.blockId] || {}).tier || 1));
      const count = clamp(Math.trunc(Number(a.count) || 1), 1, 12);
      s.adlib = s.adlib || {};
      if (ctx.ai) {
        if (s.adlib[s.scene.siteId]) throw new RuleError(`You have already brought an invented encounter to ${site.name || 'this site'} (${s.adlib[s.scene.siteId].what}). One a site.`);
        // A host's story seed was checked against the whole Vector when it was saved: its own encounter
        // may come at any site it fits, at the count and Tier the host wrote.
        const seed = a.seedId ? (s.seeds || {})[a.seedId] : null;
        const fromSeed = seed && seed.on && seed.encounter && seed.encounter.blockId === block.id && count <= seed.encounter.count;
        if (!fromSeed && (block.tier || 1) > printedTier) throw new RuleError(`${block.name} is Tier ${block.tier}; nothing printed here is above Tier ${printedTier}. An invented encounter is no tougher than the page's own.`);
        if (count > 3) throw new RuleError('An invented encounter is at most three bodies.');
        if (/\(/.test(block.name || '')) throw new RuleError(`${block.name} is a named character from a printed Vector, not a creature to invent.`);
      }
      const made = spawn(s, ctx, [{ blockId: block.id, count, band: R.BANDS.some((b) => b.id === a.band) ? a.band : 'mid' }], ctx.bestiary);
      for (const c of made) c.adlib = true;
      if (s.fight) {
        const roll = rollFrequency(s, ctx, 'Frequency', block.name, block.freqMod || 0, 'cre', made[0].cid);
        for (const c of made) addToFight(s, ctx, 'cre', c.cid, roll.freq, roll.die);
        sortOrder(s);
      }
      s.adlib[s.scene.siteId] = { seq: s.seq, what: `${count} ${block.name}`, why };
      // Canon: the table's memory keeps it, marked as invented.
      s.cast = s.cast || {};
      const key = castKey(`${block.name} at ${site.name || s.scene.siteId}`);
      if (!s.cast[key] && Object.keys(s.cast).length < MAX_CAST) {
        s.cast[key] = { id: key, name: `${block.name} at ${site.name || s.scene.siteId}`, kind: 'thread', siteId: s.scene.siteId, origin: 'improvised', firstSeq: s.seq, lastSeq: s.seq, facts: [{ text: why, seen: true, seq: s.seq, siteId: s.scene.siteId }] };
      }
      say(s, ctx, `${made.map((c) => c.name).join(', ')} ${made.length > 1 ? 'are' : 'is'} here: ${why}`, 'scene');
    },
  },
  'creature.remove': {
    host: true,
    run(s, a, ctx) {
      const c = cre(s, a.cid);
      delete s.creatures[c.cid];
      if (s.fight) {
        const k = key('cre', c.cid);
        delete s.fight.actors[k];
        s.fight.order = s.fight.order.filter((x) => x !== k);
        // Removed on its own turn: the turn goes on to whoever is next (it used to stop there).
        if (s.fight.turn === k) { s.fight.turn = null; advanceTurn(s, ctx); }
      }
      s.requests = s.requests.filter((q) => !(q.actor.kind === 'cre' && q.actor.id === c.cid) && !(q.target && q.target.kind === 'cre' && q.target.id === c.cid));
    },
  },
  // 3.1: "Advance +1 when: ... the Cohort opens a new panel (oxygen gets in; the job has a cost)."
  // Opening a panel is one event, and two different calls can be it: the site cut that harvests what
  // hangs behind the panel, and the hit or the throw that cracks one loose without cutting it. Both
  // runs of the 13 Nov evening gate paid for the same panel twice - the Director spending its one
  // discretionary advance on a panel, and the cut paying its own row on top - so the Vector pays it
  // once per scene, whichever arrives first, and `panelScene` on that Clock is what remembers.
  'panel.open': {
    host: true,
    run(s, a, ctx) {
      const site = (ctx.scenario.sites || []).find((x) => x.id === s.scene.siteId) || {};
      payPanelOnce(s, ctx, `${String(a.what || 'a panel').slice(0, 90)} is open to the oxygen`);
      // 8.2: "Cut a panel loose (a Kinetic hit, 4+ Overflow) and the lane goes opaque: every contest in
      // the room is -2 dice for everyone." The Overflow is read off the throw that opened the panel, so
      // the Director cannot choose the number, and the cloud belongs to the scene: walk on and the
      // current clears it. Every contest this scene then costs the printed dice — see poolForCheck.
      const cloud = site.panelCloud;
      if (cloud && !s.scene.cloud) {
        const r = (s.rolls || []).slice().reverse().find((x) => x.success && x.overflow != null);
        if (r && r.overflow >= (Number(cloud.overflow) || 4)) {
          s.scene.cloud = { dice: Math.trunc(Number(cloud.dice) || -2), why: String(cloud.why || 'the lane is opaque with dissolved lipid') };
          say(s, ctx, `${site.name || 'The site'}: ${s.scene.cloud.why} — every contest in this scene is ${s.scene.cloud.dice} dice.`, 'danger');
        }
      }
    },
  },
  clock: {
    host: true,
    run(s, a, ctx) {
      const c = s.clocks[a.id];
      if (!c) throw new RuleError('No such Clock.');
      if (a.stop != null) {
        c.stopped = !!a.stop;
        say(s, ctx, c.stopped ? `${c.name} stops: ${String(a.why || 'the fiction has stopped it').slice(0, 120)}. It will not move until it is started again.` : `${c.name} runs again.${a.why ? ` ${String(a.why).slice(0, 120)}` : ''}`, 'clock');
        return;
      }
      const before = c.filled;
      const delta = Math.trunc(Number(a.delta) || 0);
      if (c.stopped && ctx.role !== 'host') throw new RuleError(`${c.name} is stopped (${c.name === 'CHURN' ? 'the pump is jammed' : 'the fiction stopped it'}). It does not move until it is started again.`);
      if (c.stopped && ctx.ai) throw new RuleError(`${c.name} is stopped (the pump is jammed). It does not move until it is started again.`);
      if (a.by === 'ai' && delta > 0) {
        // Clock discipline (Vector 3.4): at most one segment per Clock per session, unless the Vector
        // prints more for a Clock (rules.aiAdvanceCap: The Ninth Shift lets BADGE and PAPER move on
        // printed triggers many times, and SHIFT only on the Engine's own beat).
        const cap = Number((((ctx.scenario || {}).rules || {}).aiAdvanceCap || {})[a.id]);
        const allowed = Number.isFinite(cap) ? cap : 1;
        if (delta > 1 || (c.aiAdvances || 0) >= allowed) throw new RuleError(`Clock discipline: ${c.name} may advance at most ${allowed === 1 ? 'one segment' : `${allowed} segments`} per session, and it already has.`);
        c.aiAdvances = (c.aiAdvances || 0) + 1;
        if (c.aiAdvances >= allowed) c.aiAdvanced = true;
      }
      c.filled = clamp(c.filled + delta, 0, c.segments);
      if (c.filled !== before) say(s, ctx, `${c.name} is at ${c.filled} of ${c.segments}.${a.why ? ` ${String(a.why).slice(0, 120)}` : ''}`, 'clock');
    },
  },
  // A working day passes (The Ninth Shift's Beat). The Vector's own rules say what a Beat pays:
  // rules.beatClocks move one segment each, and rules.beatSets fills a Clock outright on a named Beat
  // (PAPER: "the decision is issued at the end of Beat 4"). The Director calls it; the Engine counts.
  beat: {
    host: true,
    run(s, a, ctx) { endBeat(s, ctx, a.why); },
  },
  note: {
    host: true,
    run(s, a, ctx) {
      const t = String(a.text || '').trim().slice(0, 400);
      if (t) say(s, ctx, t, 'note');
    },
  },
  rest: {
    // §5.10 Reconstitution. In The First Carve each one costs a CARCASS segment (Vector §7.4).
    host: true,
    run(s, a, ctx) {
      if (s.fight) throw new RuleError('Nobody rests in a Pulse War.');
      const ids = (a.organismIds && a.organismIds.length ? a.organismIds : Object.keys(s.organisms)).filter((id) => s.organisms[id]);
      for (const id of ids) {
        const o = s.organisms[id];
        if (o.dormant) continue;
        const r = R.reconstitute({ mi: o.mi, miMax: o.miMax, atpMax: o.atpMax, vsc: o.base.VSC, hull: o.hull });
        o.mi = r.mi;
        o.atp = r.atp;
        o.stress = 0;
        o.conditions = o.conditions.filter((c) => c.name !== 'Catabolic' && c.name !== 'Bloom');
      }
      say(s, ctx, 'Reconstitution: one Fugue Interval (about an hour). Full ATP, all Stress cleared, MI healed by VSC + Hull.', 'rest');
      // ATLAS 4.1: you Grow when your Codon crosses the next threshold, and Growth happens at the next
      // Reconstitution. The rest opens it; the player chooses on their own screen.
      for (const id of ids) {
        const o = s.organisms[id];
        if (!o.playerId) continue;
        const to = levelForCodon(o.codon);
        if (to > (o.growTo || o.level) && to > o.level) {
          o.growTo = to;
          say(s, ctx, `${o.name} has the Codon to Grow to Level ${o.level + 1}${to > o.level + 1 ? ` (and on to ${to})` : ''}. Choose on your own screen.`, 'award');
        }
      }
      const rule = ctx.scenario.rules && ctx.scenario.rules.reconstitutionCostsClock;
      if (rule && s.clocks[rule] && !a.free) {
        const c = s.clocks[rule];
        c.filled = clamp(c.filled + 1, 0, c.segments);
        say(s, ctx, `Rest costs value here: ${c.name} is at ${c.filled} of ${c.segments}.`, 'clock');
      }
    },
  },

  // ---- host corrections
  set: {
    host: true,
    run(s, a, ctx) {
      const t = a.target || {};
      const v = a.value;
      const num = () => Math.trunc(Number(v) || 0);
      if (t.kind === 'org') {
        const o = org(s, t.id);
        switch (a.field) {
          case 'mi': o.mi = clamp(num(), 0, o.miMax); o.dormant = o.mi === 0; if (!o.dormant) o.conditions = o.conditions.filter((c) => !(c.name === 'Leaking' && c.auto)); break;
          case 'miMax': o.miMax = clamp(num(), 1, 400); o.mi = Math.min(o.mi, o.miMax); break;
          case 'atp': o.atp = clamp(num(), 0, o.atpMax); break;
          case 'stress': o.stress = clamp(num(), 0, R.STRESS_MAX - 1); break;
          case 'substrate': o.substrate = Math.max(0, num()); break;
          case 'codon': o.codon = Math.max(0, Number(v) || 0); break;
          case 'countdown': o.countdown = clamp(num(), 0, o.countdownMax); break;
          case 'oath': o.oath = Math.max(0, num()); if (o.oathMax == null) o.oathMax = o.oath; break;
          case 'soak': o.soak = Math.max(0, num()); break;
          case 'band': o.band = v || null; break;
          case 'name': o.name = String(v || '').trim().slice(0, 40) || o.name; o.named = true; break;
          case 'pp': { const act = actorOf(s, 'org', o.id); if (act) act.pp = Math.max(0, num()); break; }
          default: throw new RuleError(`"${a.field}" cannot be set.`);
        }
        return;
      }
      if (t.kind === 'cre') {
        const c = cre(s, t.id);
        switch (a.field) {
          case 'mi': if (c.mi != null) { c.mi = clamp(num(), 0, c.miMax); c.down = c.mi === 0; } break;
          case 'segments': if (c.segments != null) { c.segments = clamp(num(), 0, 40); c.segMax = Math.max(c.segMax, c.segments); c.down = c.segments === 0; } break;
          case 'band': c.band = v || 'near'; break;
          case 'name': c.name = String(v || '').trim().slice(0, 40) || c.name; break;
          case 'mt': c.mt = clamp(num(), 1, 40); break;
          case 'soak': c.soak = Math.max(0, num()); break;
          case 'pool': c.pool = clamp(num(), 1, 30); break;
          case 'hidden': c.hidden = !!v; break;
          case 'pp': { const act = actorOf(s, 'cre', c.cid); if (act) act.pp = Math.max(0, num()); break; }
          default: throw new RuleError(`"${a.field}" cannot be set.`);
        }
        return;
      }
      throw new RuleError('Choose an organism or a creature.');
    },
  },
  damage: {
    // A plain damage ruling by the host: soak applies once, minimum 1 (§4.8). A site's printed
    // hazard goes through `hazard` below, which also keeps the firing budget.
    host: true,
    run(s, a, ctx) {
      const amount = Math.max(0, Math.trunc(Number(a.amount) || 0));
      if (!amount) return;
      applyDamage(s, ctx, a.target || {}, amount, a.dtype, a.ignoreSoak);
    },
  },
  hazard: {
    // A printed site hazard going off. The Director may only ask for what the page prices
    // (checked in brain/tools.js, which reads the site's Hazard note); the Engine owns when it
    // may go off again. CORE 8.1: a Cycle is six seconds of combat and a scene ends when the
    // place, the purpose or the people change. So: once per Cycle inside a Pulse War, once per
    // scene outside one. The CODEX's lair action (§3.2, "once per Cycle, after everyone") is the
    // same budget seen from inside a fight.
    host: true,
    run(s, a, ctx) {
      if (!s.hazards) s.hazards = {}; // sessions saved before hazards had a budget
      const amount = Math.max(0, Math.trunc(Number(a.amount) || 0));
      if (!amount) return;
      const siteId = String(a.siteId || s.scene.siteId);
      const site = (ctx.scenario.sites || []).find((x) => x.id === siteId) || {};
      const name = site.name || siteId;
      const budget = hazardBudget(s, siteId);
      if (!budget.open) {
        throw new RuleError(budget.cycle == null
          ? `${name}: its hazard has already gone off in this scene. It goes off once per scene, so say what has changed (the Cohort moves on and comes back, or the place itself changes) before it hurts anyone again.`
          : `${name}: its hazard has already gone off in Cycle ${budget.cycle}. Once per Cycle, not twice.`);
      }
      s.hazards[siteId] = { cycle: budget.cycle, scene: budget.scene, seq: s.seq };
      if (a.why) say(s, ctx, String(a.why).slice(0, 200), 'hazard');
      // An area hazard is one firing that pays everyone at once. The Toll-Vent pocket prints
      // "1 band shift to all in the chamber", so the Director must not have to call it four
      // times (bench 13 Nov, run 3: it tried, and three of those calls were refusals).
      // The same Effect clause often prices a condition beside the damage: the Toll-Vent prints
      // "6 Kinetic, Jostled, 1 band shift to all in the chamber". Bench 13 Nov (13nov_am run 3):
      // the second firing had no set_condition after it, so Jostled never landed and no flag
      // existed to say so. The page pays it with the firing, to the same bodies it hurts.
      const paid = (a.conditions || []).filter((n) => R.CONDITIONS[n]);
      const bands = Math.max(0, Math.trunc(Number(a.bands) || 0));
      if (a.area) {
        const bodies = Object.values(s.organisms).filter((o) => o.playerId);
        for (const o of bodies) if (!nervesHold(s, ctx, o)) applyDamage(s, ctx, { kind: 'org', id: o.id }, amount, a.dtype, a.ignoreSoak);
        for (const n of paid) applyConditionTo(s, ctx, bodies, n, true);
        // Same clause, same firing: the page writes the shift beside the damage, so the Engine moves
        // the chamber rather than leaving the Director to narrate a price it never paid.
        if (bands) shiftAllBands(s, ctx, [...bodies, ...Object.values(s.creatures).filter((c) => c.siteId === siteId && !c.down)], bands, name);
        return;
      }
      const tgt = (a.target || {}).kind === 'org' ? s.organisms[(a.target || {}).id] : null;
      if (!(tgt && nervesHold(s, ctx, tgt))) applyDamage(s, ctx, a.target || {}, amount, a.dtype, a.ignoreSoak);
      if (paid.length && (a.target || {}).kind === 'org') {
        for (const n of paid) applyConditionTo(s, ctx, [org(s, a.target.id)], n, true);
      }
      if (bands && (a.target || {}).kind === 'org') shiftAllBands(s, ctx, [org(s, a.target.id)], bands, name);
    },
  },
  heal: {
    host: true,
    run(s, a, ctx) {
      const o = org(s, (a.target || {}).id);
      const amount = Math.max(0, Math.trunc(Number(a.amount) || 0));
      if (o.dormant) throw new RuleError('A Dormant organism can only be brought back by stabilisation (CORE 5.4).');
      if (ctx.ai && worldNow(s, ctx.scenario).silence) throw new RuleError('THE SILENCE is on the Row: no repair, no print, no re-fold. Nothing mends here until SHIFT comes back down or the Cohort leaves the Row.');
      const before = o.mi;
      o.mi = clamp(o.mi + amount, 0, o.miMax);
      say(s, ctx, `${o.name} recovers ${o.mi - before} MI, now ${o.mi}.`, 'rest');
    },
  },
  condition: {
    host: true,
    run(s, a, ctx) {
      if (!R.CONDITIONS[a.name]) throw new RuleError('That is not a printed condition.');
      // An area condition is one the page prices for the whole chamber. The Toll-Vent pocket
      // prints "Effect: 6 Kinetic, Jostled, 1 band shift to all in the chamber", so Jostled is
      // every body's, not one target's (bench 13 Nov: the Director put it on a single organism,
      // then had to call it again for the next one). Same set of bodies hazard_damage pays.
      if (a.area) {
        applyConditionTo(s, ctx, Object.values(s.organisms).filter((o) => o.playerId), a.name, a.on !== false);
        return;
      }
      const t = a.target || {};
      const body = t.kind === 'org' ? org(s, t.id) : cre(s, t.id);
      if (a.on === false) {
        body.conditions = body.conditions.filter((c) => c.name !== a.name);
        say(s, ctx, `${body.name} is no longer ${a.name}.`, 'info');
        return;
      }
      if (hasCond(body, a.name)) return;
      const c = { name: a.name };
      if (R.CONDITIONS[a.name].timed && s.fight) c.until = s.fight.cycle + 1;
      body.conditions.push(c);
      say(s, ctx, `${body.name} is ${a.name}: ${R.CONDITIONS[a.name].effect}`, 'info');
    },
  },
  award: {
    host: true,
    run(s, a, ctx) {
      const ids = (a.organismIds && a.organismIds.length ? a.organismIds : Object.keys(s.organisms).filter((id) => s.organisms[id].playerId));
      const codon = Number(a.codon) || 0;
      const sub = Math.trunc(Number(a.substrate) || 0);
      // The Director may pay a printed reward once per organism per site: a repeated
      // "why" at the same site is the same payment twice (a toll paid at the gate and again at the cut-lane).
      const why = String(a.why || '').trim().toLowerCase();
      s.paid = s.paid || [];
      if (why) {
        // The Director may pay a printed reward once per organism per site. The host is not
        // held to that, but what the host pays is still recorded, so the briefing stays honest
        // about what the page still owes.
        if (ctx.ai) {
          for (const id of ids) {
            if (s.paid.some((p) => p.org === id && p.site === s.scene.siteId && p.why === why)) {
              throw new RuleError(`${org(s, id).name} has already been paid for that at this site. Pay a printed reward once.`);
            }
          }
        }
        for (const id of ids) s.paid.push({ org: id, site: s.scene.siteId, why, codon, substrate: sub });
      }
      for (const id of ids) {
        const o = org(s, id);
        o.codon = Math.max(0, Math.round((o.codon + codon) * 10) / 10);
        o.substrate = Math.max(0, o.substrate + sub);
      }
      const bits = [];
      if (codon) bits.push(`${codon} Codon`);
      if (sub) bits.push(`${sub} S`);
      if (bits.length) say(s, ctx, `${bits.join(' and ')} each${a.why ? `: ${String(a.why).slice(0, 120)}` : ''}.`, 'award');
    },
  },

  // ---- Pulse War: start, order, end
  'fight.start': {
    host: true,
    run(s, a, ctx) {
      if (s.fight) throw new RuleError('A Pulse War is already running.');
      spawn(s, ctx, a.creatures, ctx.bestiary);
      const orgIds = (a.organismIds && a.organismIds.length ? a.organismIds : Object.keys(s.organisms).filter((id) => s.organisms[id].playerId));
      if (!orgIds.length) throw new RuleError('No organisms are in play yet. Players must join and choose a Hand first.');
      const here = Object.values(s.creatures).filter((c) => c.siteId === s.scene.siteId && !c.down);
      s.fight = { cycle: 1, order: [], actors: {}, turn: null, startedSeq: s.seq };
      // 3.2 and 3.3: "Advance +1 when: ... the Cohort is loud in the channels (a Pulse War, a
      // collapsed panel, a corpse left in the water)" — and §3.3 prices the same noise on the danger
      // clock: "the Cohort fights loudly". Once per scene, whichever Clocks answer: the channels
      // notice the noise, not every swing inside it.
      const loudIds = clockIds(clockTrigger(s, ctx, 'loud')).filter((id) => s.clocks[id]);
      if (loudIds.length && !loudIds.some((id) => s.clocks[id].loudScene === s.sceneNo)) {
        for (const id of loudIds) s.clocks[id].loudScene = s.sceneNo;
        // v3 (Roly, 16 Nov): a loud fight does not always reach the law. Where the Vector gives a Clock
        // a chance, the Engine throws for it; a Clock with no chance listed is paid every time.
        const chance = ((ctx.scenario || {}).rules || {}).loudChance || {};
        for (const id of loudIds) {
          if (chance[id] != null && !((ctx.rng || Math.random)() < chance[id])) { say(s, ctx, `The fight is loud, but the channels do not carry it this time: ${s.clocks[id].name} holds.`, 'clock'); continue; }
          payClock(s, ctx, id, 1, 'a Pulse War in the open: the channels are loud');
        }
      }
      for (const id of orgIds) {
        const o = org(s, id);
        const mod = o.base.DFF + condBase(o, 'DFF') + (o.pathways['Pulse Discipline'] || 0);
        const r = rollFrequency(s, ctx, 'Frequency', o.name, mod, 'org', o.id, (a.ownDice || {})[o.id]);
        addToFight(s, ctx, 'org', o.id, r.freq, r.die);
        if (a.organismIds && a.organismIds.length) s.fight.actors[key('org', o.id)].forced = true; // the host named it
      }
      // CODEX 3.2: roll Frequency once per Order-group, not per creature.
      const groups = {};
      for (const c of here) {
        if (!groups[c.group]) groups[c.group] = rollFrequency(s, ctx, 'Frequency', c.name.replace(/ [A-Z]$/, ''), c.freqMod, 'cre', c.cid, (a.ownDice || {})[c.group]);
        addToFight(s, ctx, 'cre', c.cid, groups[c.group].freq, groups[c.group].die);
      }
      sortOrder(s);
      say(s, ctx, `A Pulse War begins. Order: ${s.fight.order.map((k) => `${nameOf(s, s.fight.actors[k].kind, s.fight.actors[k].id)} (${s.fight.actors[k].freq})`).join(', ')}.`, 'turn');
      advanceTurn(s, ctx);
    },
  },
  'fight.end': {
    host: true,
    run(s, a, ctx) {
      if (!s.fight) return;
      // The Director may not end a Pulse War while a creature on this site is still up:
      // the host ends it by hand once the creatures have fled or yielded.
      const up = Object.values(s.creatures).filter((c) => c.siteId === s.scene.siteId && !c.down && !c.stoodDown);
      if (ctx.ai && up.length) {
        throw new RuleError(`${up[0].name} is still up and fighting on this site. If it has yielded, fled or was never fighting, stand it down first, with the reason.`);
      }
      const cycles = s.fight.cycle;
      s.fight = null;
      s.requests = [];
      say(s, ctx, `The Pulse War is over after ${cycles} Cycle${cycles > 1 ? 's' : ''}. Pulse Points exist only inside a fight; the next fight starts with a full set.`, 'turn');
    },
  },
  // Harvest a downed creature (cid) or, where the site allows it, the site itself.
  harvest: {
    run(s, a, ctx) {
      const o = org(s, a.organismId);
      needControl(s, ctx, o.id);
      if (o.dormant) throw new RuleError(`${o.name} is Dormant and cannot act.`);
      if (s.requests.some((q) => q.actor.kind === 'org' && q.actor.id === o.id)) throw new RuleError(`${o.name} already has a roll waiting.`);
      const site = (ctx.scenario.sites || []).find((x) => x.id === s.scene.siteId) || {};
      let h;
      let tier;
      if (a.cid) {
        const c = cre(s, a.cid);
        if (c.siteId !== s.scene.siteId) throw new RuleError(`${c.name} is not at this site.`);
        if (!c.down) throw new RuleError(`${c.name} is still up. Only a destroyed creature can be harvested.`);
        if (c.harvested) throw new RuleError(`${c.name} has already been harvested.`);
        if (c.harvestPending) throw new RuleError(`Someone is already harvesting ${c.name}.`);
        const block = (ctx.bestiary || {})[c.blockId] || {};
        tier = Number(block.tier) || 1;
        h = { cid: c.cid, what: c.name, yield: parseHarvest(block.harvest) };
        c.harvestPending = true;
      } else {
        if (!site.harvest) throw new RuleError('Nothing is printed to cut at this site. Harvest a destroyed creature instead.');
        const vc = valueClockId(ctx);
        const carcass = (s.clocks[vc] || {}).filled || 0;
        if (carcass >= ((s.clocks[vc] || {}).segments || 6)) throw new RuleError(`${vc} is full: there is nothing left worth cutting.`);
        tier = site.harvest.tier || 1;
        h = { what: site.harvest.what || 'the site', site: site.id, carcass };
      }
      const baseline = ['OSM', 'RTC'].includes(a.baseline) ? a.baseline : (o.base.RTC >= o.base.OSM ? 'RTC' : 'OSM');
      const claw = o.weapons.some((w) => w.id === 'harvest-claw' && w.carried !== false);
      const carcassNow = (s.clocks[valueClockId(ctx)] || {}).filled || 0;
      const at = R.harvestAT(tier) + (!a.cid && carcassNow >= 3 ? 2 : 0);
      const pool = poolForCheck(o, { baseline, pathway: 'Synthesis', mods: claw ? [{ label: 'Harvest Claw', dice: 2 }] : [], scene: s.scene });
      const label = `Harvest ${h.what}`.slice(0, 60);
      if (s.fight) {
        // A Synthesise action: 2 PP. The Harvest Claw gives one free Harvest per Pulse War.
        const act = actorOf(s, 'org', o.id);
        if (!act) throw new RuleError(`${o.name} is not in this fight.`);
        s.fight.freeHarvest = s.fight.freeHarvest || {};
        if (claw && !s.fight.freeHarvest[o.id]) { spendPP(s, act, 0, 'Harvest'); s.fight.freeHarvest[o.id] = true; }
        else spendPP(s, act, 2, 'Harvest (a Synthesise action)');
      } else {
        const base = R.homeostatic(pool.dice);
        if (base >= at) {
          // Ten unhurried minutes and the Baseline meets the Threshold: no dice (a Baseline pass has no Overflow).
          const notes = [`No roll: unhurried, and the Homeostatic Baseline (${pool.dice} dice x 3 = ${base}) meets Threshold ${at}.`];
          const out = applyHarvest(s, ctx, o, h, { success: true, overflow: 0 }, notes);
          recordRoll(s, ctx, { who: o.name, whoKind: 'org', whoId: o.id, label, kind: 'harvest', n: pool.dice, parts: pool.parts, dice: [], inhibitors: 0, total: base, at, success: true, overflow: 0, runaway: false, source: 'baseline', by: 'host', notes, harvest: out });
          return;
        }
      }
      pushRequest(s, { kind: 'harvest', actor: { kind: 'org', id: o.id, name: o.name }, label, pool, at, harvest: h, extra: [] });
      say(s, ctx, `${o.name} sets to harvesting ${h.what}: ${pool.dice} dice against Threshold ${at}.`, 'ask');
    },
  },
  // The post's priced choice: a d12 on the site's printed table, rolled once and then fixed.
  'post.offer': {
    host: true,
    run(s, a, ctx) {
      const site = (ctx.scenario.sites || []).find((x) => x.id === s.scene.siteId) || {};
      if (!site.post || !Array.isArray(site.pricedChoice)) throw new RuleError('There is no Tally Post with a priced choice at this site.');
      s.posts = s.posts || {};
      if (s.posts[site.id]) return; // already rolled: the offer stands
      const own = a.roll != null ? Math.trunc(Number(a.roll)) : null;
      if (own != null && (own < 1 || own > 12)) throw new RuleError('The priced choice is a d12: 1 to 12.');
      const roll = own != null ? own : 1 + Math.floor(ctx.rng() * 12);
      const row = site.pricedChoice.find((r) => roll >= r.lo && roll <= r.hi);
      s.posts[site.id] = { roll, offer: row.offer, price: row.price, takeOneIn: row.takeOneIn || 0 };
      say(s, ctx, `At the Tally Post (d12 = ${roll}): ${row.offer}. The price: ${row.price}.`, 'info');
    },
  },
  // The Tally Post weighs, grades and stamps a cut. Stamped Specimens are property; unstamped are not.
  'harvest.stamp': {
    host: true,
    run(s, a, ctx) {
      const site = (ctx.scenario.sites || []).find((x) => x.id === s.scene.siteId) || {};
      if (!site.post) throw new RuleError('There is no Tally Post at this site.');
      if (s.loot && s.loot.queue && s.loot.queue.length) throw new RuleError(`${s.loot.queue.length} harvested Specimen${s.loot.queue.length === 1 ? ' is' : 's are'} still being shared out. Finish sharing first.`);
      if (ctx.ai && Array.isArray(site.pricedChoice) && !(s.posts || {})[site.id]) throw new RuleError('Roll the post\'s priced choice first (tally_post_offer): the clerk\'s offer decides what stamp is on the table.');
      const ids = (a.organismIds && a.organismIds.length ? a.organismIds : Object.keys(s.organisms).filter((id) => s.organisms[id].playerId));
      let any = false;
      for (const id of ids) {
        const o = org(s, id);
        const sp = o.specimens || { C: 0, G: 0, P: 0, T: 0 };
        if (!GRADES.some((k) => sp[k])) continue;
        o.stamped = o.stamped || { C: 0, G: 0, P: 0, T: 0 };
        // Where the post's offer takes a share (the Guild's third), it comes off the cut as it is stamped.
        const share = ((s.posts || {})[site.id] || {}).takeOneIn || 0;
        const taken = { C: 0, G: 0, P: 0, T: 0 };
        if (share && !a.noShare) for (const k of GRADES) { taken[k] = Math.floor(sp[k] / share); sp[k] -= taken[k]; }
        if (GRADES.some((k) => taken[k])) say(s, ctx, `The post keeps its share of ${o.name}'s cut: ${gradeText(taken)}.`, 'award');
        for (const k of GRADES) { o.stamped[k] += sp[k]; sp[k] = 0; }
        o.specimens = sp;
        any = true;
        say(s, ctx, `${o.name}'s cut is weighed, graded and stamped: now holding ${gradeText(o.stamped)} stamped.`, 'award');
      }
      if (!any) throw new RuleError('Nobody is carrying an unstamped cut.');
      s.beatWork = true; // a cut signed this Beat (THE FIRST CARVE 3.1)
    },
  },
  // ---- what the place prices (THE FIRST CARVE 3.1-3.3), beyond the harvest and the fight
  // Salt is the Expanse's refrigeration (3.1): 10 S of salt per 2 Drifts. Salting a panel rewinds
  // CARCASS, salting a wound rewinds HUNGER. The Vector names what each pays (rules.clockTriggers.salt).
  salt: {
    host: true,
    run(s, a, ctx) {
      const what = a.what === 'wound' ? 'wound' : 'panel';
      const row = clockTrigger(s, ctx, what === 'wound' ? 'saltWound' : 'saltPanel');
      if (!row) throw new RuleError('This Vector prints no price for salting.');
      const drifts = Math.max(2, Math.ceil((Number(a.drifts) || 2) / 2) * 2);
      const cost = (drifts / 2) * 10;
      const o = a.organismId ? org(s, a.organismId) : Object.values(s.organisms).filter((x) => x.playerId).sort((x, y) => (y.substrate || 0) - (x.substrate || 0))[0];
      if (!o) throw new RuleError('Nobody is carrying Substrate to buy salt with.');
      if (!a.free) {
        if ((o.substrate || 0) < cost) throw new RuleError(`Salting ${drifts} Drifts of ${what} takes ${cost} S of salt, and ${o.name} has ${o.substrate || 0} S.`);
        o.substrate -= cost;
      }
      say(s, ctx, `${o.name} salts the ${what}${a.where ? ` (${String(a.where).slice(0, 60)})` : ''}: ${drifts} Drifts${a.free ? ', from salt they found' : `, ${cost} S of salt`}.`, 'award');
      const notes = payTrigger(s, ctx, what === 'wound' ? 'saltWound' : 'saltPanel', -1, `salted a ${what}`);
      if (!notes.length) say(s, ctx, `The ${what} is salted, but salt has already turned the Clock back once this scene.`, 'clock');
    },
  },
  // A haul shipped to a buyer (3.1, 3.2): stamped cuts leave the Cohort's hands for good. The Guild
  // tally receipt for a delivered haul is paper (TOLL -1), and a haul shipped keeps CARCASS from
  // advancing at the end of the Beat.
  'haul.ship': {
    host: true,
    run(s, a, ctx) {
      const site = (ctx.scenario.sites || []).find((x) => x.id === s.scene.siteId) || {};
      if (!site.post && !a.buyer) throw new RuleError('There is nobody here to ship a haul to: it goes through a Tally Post, or to a named buyer.');
      const ids = a.organismIds && a.organismIds.length ? a.organismIds : Object.keys(s.organisms);
      let any = false;
      for (const id of ids) {
        const o = org(s, id);
        const st = o.stamped || {};
        if (!GRADES.some((k) => st[k])) continue;
        o.shipped = o.shipped || { C: 0, G: 0, P: 0, T: 0 };
        for (const k of GRADES) { o.shipped[k] += st[k] || 0; st[k] = 0; }
        o.stamped = st;
        any = true;
        say(s, ctx, `${o.name}'s stamped cut is shipped${a.buyer ? ` to ${String(a.buyer).slice(0, 60)}` : ''}: ${gradeText(o.shipped)} delivered in all.`, 'award');
      }
      if (!any) throw new RuleError('Nothing stamped to ship. A cut is stamped at a Tally Post first.');
      s.beatWork = true;
      payTrigger(s, ctx, 'haulShipped', -1, 'a tally receipt for a delivered haul');
    },
  },
  // The Cohort produces paper (3.2: a valid claim, a licence, a toll chit, an Ash witness, a Guild tally
  // receipt) or turns the Gut Stone's serial in at a Warden register arch. Each kind of paper turns
  // the law Clock back once in a game; the serial is a Name, worth a segment and a future.
  paper: {
    host: true,
    run(s, a, ctx) {
      const KINDS = { claim: 'a valid claim', licence: 'a licence', chit: 'a toll chit', witness: 'an Ash witness', receipt: 'a Guild tally receipt', serial: 'the Gut Stone\'s serial, turned in at a Warden register arch' };
      const kind = KINDS[a.kind] ? a.kind : null;
      if (!kind) throw new RuleError(`Which paper? ${Object.keys(KINDS).join(', ')}.`);
      const row = clockTrigger(s, ctx, kind === 'serial' ? 'serial' : 'paper');
      if (!row) throw new RuleError('This Vector prints no price for paper.');
      s.papers = s.papers || {};
      if (s.papers[kind]) throw new RuleError(`The Cohort has already produced ${KINDS[kind]} in this game; the same paper does not pay twice.`);
      s.papers[kind] = { seq: s.seq, siteId: s.scene.siteId, note: String(a.note || '').slice(0, 120) };
      say(s, ctx, `The Cohort produces ${KINDS[kind]}${a.note ? `: ${String(a.note).slice(0, 120)}` : ''}.`, 'award');
      payTrigger(s, ctx, kind === 'serial' ? 'serial' : 'paper', -1, KINDS[kind]);
    },
  },
  // An organism swears a promise into one of its Oath boxes. The box is spent and the
  // promise is kept on its sheet, with who witnessed it and where.
  'oath.swear': {
    host: true,
    run(s, a, ctx) {
      const o = org(s, a.organismId);
      if (o.oath == null) throw new RuleError(`${o.name} has no Oath boxes printed for its Hand. An organism with Oath boxes must swear.`);
      if (o.oath <= 0) throw new RuleError(`${o.name} has no Oath boxes left.`);
      const promise = String(a.promise || '').trim().slice(0, 200);
      if (!promise) throw new RuleError('Say what is promised, in the player\'s own words.');
      if (/\bto be asked\b|ask (?:them|the player) first|own words:?\s*$/i.test(promise)) throw new RuleError('That is the Director asking itself, not a player promising. Ask what they swear, then call swear_oath with what they say.');
      // Bench run 3 of 13 Nov: the Director swore `Bresk's own words: "..." - to be asked what is
      // promised.`, the Engine wrote it into the record, and `recall` read that scaffolding back to
      // Bresk later as his own oath. The Director may only swear words that reached the table; a
      // human host may still phrase one freely (ctx.ai marks Director-only limits).
      if (ctx.ai && !spokenAtTable(s, promise)) throw new RuleError(`No player said that, so it is not an Oath yet: nothing at the table matches "${promise.slice(0, 70)}". Ask what ${o.name} swears, then call swear_oath with exactly their words.`);
      const witness = String(a.witness || '').trim().slice(0, 60);
      // A promise at this table is filed in front of somebody: the toll board's third price is "a
      // promise sworn with an Order II fold to witness it", and 3.2 rewinds TOLL for an Oath kept "in
      // front of a faction that notices". Called with Roly's delegation on 13 Nov, after the evening
      // gate filed an Oath that named nobody it was owed to. A human host may still file one freely.
      if (ctx.ai && !witness) throw new RuleError('Name who witnesses it: an Oath is owed to somebody the table can see — the Order II fold at the gate, the clerk, the crew you are dealing with.');
      o.oath -= 1;
      o.oaths = o.oaths || [];
      o.oaths.push({ id: `v${s.nextId++}`, promise, witness, siteId: s.scene.siteId, open: true });
      say(s, ctx, `${o.name} swears an Oath${witness ? `, witnessed by ${witness}` : ''}: "${promise}". Oath boxes left: ${o.oath} of ${o.oathMax}.`, 'award');
    },
  },
  // An Oath is kept or broken (CORE 11.4, FIRST CARVE p.329). Keeping one that cost something
  // real pays the table a Cohesion. Breaking one marks 2 Countdown boxes and leaves a scar, and
  // the witness drops a rung: oath-breaking is a plot, not a punishment, so the Engine only
  // writes the price and leaves the plot to the table.
  'oath.settle': {
    host: true,
    run(s, a, ctx) {
      const o = org(s, a.organismId);
      const open = (o.oaths || []).filter((v) => v.open);
      if (!open.length) throw new RuleError(`${o.name} has no Oath open.`);
      const v = a.oathId ? open.find((x) => x.id === a.oathId) : (open.length === 1 ? open[0] : null);
      if (!v) throw new RuleError(`Say which Oath: ${open.map((x) => `${x.id} ("${x.promise.slice(0, 40)}")`).join(', ')}.`);
      const why = String(a.why || '').trim().slice(0, 160);
      v.open = false;
      v.kept = !!a.kept;
      v.why = why;
      if (a.kept) {
        s.cohesion = (s.cohesion || 0) + 1;
        // 3.2: "Rewind -1 when: ... the Cohort keeps an Oath in front of a faction that notices".
        if (v.witness) payTrigger(s, ctx, 'oathKept', -1, `${o.name}'s Oath was kept in front of ${v.witness}`);
        say(s, ctx, `${o.name} keeps the Oath: "${v.promise}"${why ? ` — ${why}` : ''}. Cohesion ${s.cohesion}.`, 'award');
      } else {
        o.countdown = clamp(o.countdown + 2, 0, o.countdownMax);
        o.conditions = o.conditions || [];
        o.conditions.push({ name: 'Oath-scar', why: v.promise.slice(0, 60) });
        say(s, ctx, `${o.name} breaks the Oath: "${v.promise}"${why ? ` — ${why}` : ''}. Two Lysis Countdown boxes marked (${o.countdown} of ${o.countdownMax}), and a scar.${v.witness ? ` ${v.witness} drops a rung.` : ''}`, 'danger');
        // Codex 5.2: a broken Oath disturbs the settlement. Printed, so the Engine pays it.
        const col = s.clocks.COLONY;
        if (col && col.filled < col.segments) { col.filled += 1; say(s, ctx, `COLONY is at ${col.filled} of ${col.segments}: word of a broken Oath travels.`, 'clock'); }
      }
    },
  },
  // Sharing out the harvest. The offered player (or the host for them) takes the item or passes.
  'loot.take': {
    run(s, a, ctx) { lootDecide(s, a, ctx, true); },
  },
  'loot.pass': {
    run(s, a, ctx) { lootDecide(s, a, ctx, false); },
  },
  // A player's standing choice for a grade: 'take', 'pass', or cleared.
  'loot.auto': {
    run(s, a, ctx) {
      if (ctx.ai) throw new RuleError('The players choose what they take.');
      lootOrder(s);
      const orgId = ctx.role === 'host' ? a.organismId : (s.players[ctx.pid] || {}).organismId;
      if (!orgId || !s.organisms[orgId]) throw new RuleError('Which organism?');
      needOwn(s, ctx, s.organisms[orgId], 'A standing choice for the harvest');
      if (!GRADES.includes(a.grade)) throw new RuleError('Choose a grade: C, G, P or T.');
      if (a.rule != null && !['take', 'pass'].includes(a.rule)) throw new RuleError('Choose take, pass, or nothing.');
      setAuto(s, orgId, a.grade, a.rule || null);
      say(s, ctx, a.rule ? `${s.organisms[orgId].name} will ${a.rule} every ${a.grade} Specimen offered.` : `${s.organisms[orgId].name} will choose each ${a.grade} Specimen again.`, 'table');
      if (s.loot.offer) settleAuto(s, ctx);
    },
  },
  // The host may set the picking order by hand (a new arrival, a correction).
  'loot.order': {
    host: true,
    run(s, a, ctx) {
      if (ctx.ai) throw new RuleError('The picking order is the table\'s, not the Director\'s.');
      const cur = lootOrder(s);
      const want = (Array.isArray(a.order) ? a.order : []).filter((id) => cur.includes(id));
      if (want.length !== cur.length) throw new RuleError('Give the whole picking order, each organism once.');
      s.loot.order = want;
      if (s.loot.offer) s.loot.offer.orgId = want[0];
      say(s, ctx, `The picking order is now ${want.map((id) => s.organisms[id].name).join(', ')}.`, 'table');
    },
  },
  // The table's memory. One card per person, faction, place or thread, found again by name.
  // origin says where it came from: the page, the table (it came up in play), or improvised.
  // v3: a secret the Cohort has now learned. The text is copied onto the state so player screens
  // can list "what we know" without ever loading the secrets that are still hidden.
  'kit.found': {
    host: true,
    run(s, a, ctx) {
      const kit = (ctx.scenario && ctx.scenario.kit) || null;
      const sec = kit && kit.secrets.find((x) => x.id === a.id);
      if (!sec) throw new RuleError(`No secret "${a.id}" is printed for this Vector.`);
      s.kit = s.kit || { found: {} };
      if (s.kit.found[sec.id]) return;
      s.kit.found[sec.id] = { seq: s.seq, site: s.scene.siteId, text: sec.text, how: String(a.how || '').slice(0, 160) };
      s.kit.progressSeq = s.seq;
      s.log.push({ seq: s.seq, t: ctx.now || 0, text: `The Cohort learned: ${sec.text}`, kind: 'note' });
    },
  },
  // v3: someone with no stat block is struck, and later falls. They are people to talk to, not
  // combatants, so there is no Pulse War: one throw, and the world answers. The attempt itself is the
  // offence (pass or fail): an official struck in front of witnesses moves the law's Clock once.
  'bystander.struck': {
    host: true,
    run(s, a, ctx) {
      s.kit = s.kit || { found: {} };
      s.kit.people = s.kit.people || {};
      const key = `${s.scene.siteId}/${a.personId}`;
      const first = !s.kit.people[key];
      s.kit.people[key] = { ...(s.kit.people[key] || {}), name: a.name, by: a.by, seq: s.seq, state: (s.kit.people[key] || {}).state || 'struck' };
      const law = ((ctx.scenario || {}).rules || {}).lawClock;
      if (first && a.official && law && s.clocks[law]) payClock(s, ctx, law, 1, `${a.name} was struck in front of witnesses`);
      say(s, ctx, `${a.by} struck at ${a.name}, who was not fighting. Whatever ${a.name} was offering is withdrawn.`, 'note');
    },
  },
  'bystander.falls': {
    host: true,
    run(s, a, ctx) {
      const key = `${s.scene.siteId}/${a.personId}`;
      const p = ((s.kit || {}).people || {})[key];
      if (!p) throw new RuleError(`Nobody has struck at ${a.name}. A person falls only after strike_bystander and its throw.`);
      if (!['dead', 'fled', 'yields'].includes(a.outcome)) throw new RuleError('The outcome is dead, fled or yields.');
      if (p.state === 'dead' || p.state === 'fled') return;
      p.state = a.outcome;
      if (a.outcome === 'dead' && a.body && ctx.bestiary && ctx.bestiary[a.body]) {
        // The Bestiary prints a cut for this kind of body, so it lies there to be harvested like any other.
        const made = spawn(s, ctx, [{ blockId: a.body, count: 1, band: 'contact' }], ctx.bestiary);
        for (const c of made) { c.name = `the body of ${a.name}`; c.down = true; if (c.mi != null) c.mi = 0; if (c.segments != null) c.segments = 0; }
      }
      say(s, ctx, `${a.name} ${a.outcome === 'dead' ? 'is dead' : a.outcome === 'fled' ? 'has fled' : 'yields'}.`, 'note');
    },
  },
  'cast.remember': {
    host: true,
    run(s, a, ctx) {
      s.cast = s.cast || {};
      const list = Array.isArray(a.entries) ? a.entries : [a];
      let any = false;
      let skipped = 0;
      for (const e of list.slice(0, 20)) {
        const name = String(e.name || '').trim().slice(0, 60);
        if (!name) continue;
        if (isCohort(s, name)) { skipped += 1; continue; } // their sheet already keeps them
        const kind = CAST_KINDS.includes(e.kind) ? e.kind : 'person';
        const key = castKey(name);
        let c = s.cast[key];
        if (!c) {
          if (Object.keys(s.cast).length >= MAX_CAST) throw new RuleError(`The table's memory holds ${MAX_CAST} cards. Ask the host to clear some first.`);
          c = s.cast[key] = { id: key, name, kind, siteId: s.scene.siteId, origin: castOrigin(name, ctx, e.origin), firstSeq: s.seq, lastSeq: s.seq, facts: [] };
        }
        c.lastSeq = s.seq;
        if (e.kind && CAST_KINDS.includes(e.kind)) c.kind = e.kind;
        const fact = String(e.fact || '').trim().slice(0, 240);
        if (fact && !c.facts.some((f) => f.text.toLowerCase() === fact.toLowerCase())) {
          c.facts.push({ text: fact, seen: e.seen !== false, seq: s.seq, siteId: s.scene.siteId });
          if (c.facts.length > MAX_FACTS) c.facts = c.facts.slice(-MAX_FACTS);
        }
        any = true;
      }
      if (!any && !skipped) throw new RuleError('Give a name to remember.');
    },
  },
  // A thread comes to its end (from the D&D Director, 11 Dec 2026): the promise was kept or broken, the debt
  // paid, the grudge answered. A thread stays open, and in front of the Director as unfinished business, until
  // this is called; the host can open one again. Oaths are not threads: they have their own price (oath.settle).
  'cast.settle': {
    host: true,
    run(s, a) {
      const c = (s.cast || {})[a.id] || (s.cast || {})[castKey(a.name || '')];
      if (!c) throw new RuleError(`That is not in the table's memory. The open threads: ${Object.values(s.cast || {}).filter((x) => x.kind === 'thread' && x.open !== false).map((x) => x.name).join('; ') || 'none'}.`);
      if (c.kind !== 'thread') throw new RuleError(`Nothing to settle: ${c.name} is a ${c.kind}, not a thread. Add a fact with remember instead.`);
      if (a.reopen) { if (c.open !== false) throw new RuleError(`Nothing to do: ${c.name} is already open.`); c.open = true; delete c.outcome; c.lastSeq = s.seq; return; }
      if (c.open === false) throw new RuleError(`Nothing to do: ${c.name} was already settled (${c.outcome || 'done'}).`);
      c.open = false;
      c.outcome = String(a.outcome || '').trim().slice(0, 240) || 'settled';
      c.lastSeq = s.seq;
      c.facts.push({ text: `Settled: ${c.outcome}`, seen: a.seen !== false, seq: s.seq, siteId: s.scene.siteId });
      if (c.facts.length > MAX_FACTS) c.facts = c.facts.slice(-MAX_FACTS);
    },
  },
  'cast.forget': {
    host: true,
    run(s, a) {
      const c = (s.cast || {})[a.id];
      if (!c) throw new RuleError('That card is not in the table\'s memory.');
      if (a.fact != null) c.facts = c.facts.filter((f, i) => i !== Number(a.fact));
      else delete s.cast[a.id];
    },
  },
  // Story seeds (engine/seeds.js): the host's own material for ad-lib. Saved only when the seed reads
  // cleanly against the Bestiary and the Vector; the host's choices, never the Director's.
  'seed.save': {
    host: true,
    run(s, a, ctx) {
      if (ctx.ai) throw new RuleError('Story seeds are the host\'s.');
      const text = String(a.text || '').slice(0, 8000);
      const seed = parseSeed(text, { bestiary: ctx.bestiary || {}, scenario: ctx.scenario || {} });
      if (seed.problems.length) throw new RuleError(`The seed needs fixing first: ${seed.problems.join(' ')}`);
      s.seeds = s.seeds || {};
      if (!a.id && Object.keys(s.seeds).length >= 30) throw new RuleError('This game holds 30 seeds. Delete one first.');
      const id = a.id && s.seeds[a.id] ? a.id : newId(s, 'seed');
      const was = s.seeds[id];
      s.seeds[id] = { id, text, on: a.on != null ? !!a.on : was ? was.on : true, title: seed.title, fits: seed.fits, tone: seed.tone, cards: seed.cards, encounter: seed.encounter, secrets: seed.secrets, endings: seed.endings, warnings: seed.warnings, seq: s.seq };
      say(s, ctx, `Story seed ${was ? 'updated' : 'saved'}: ${seed.title}.`, 'note-host');
    },
  },
  'seed.toggle': {
    host: true,
    run(s, a, ctx) {
      if (ctx.ai) throw new RuleError('Story seeds are the host\'s.');
      const x = (s.seeds || {})[a.id];
      if (!x) throw new RuleError('That seed is not in this game.');
      x.on = !!a.on;
    },
  },
  'seed.remove': {
    host: true,
    run(s, a, ctx) {
      if (ctx.ai) throw new RuleError('Story seeds are the host\'s.');
      if (s.seeds) delete s.seeds[a.id];
    },
  },
  'improv.set': {
    host: true,
    run(s, a, ctx) {
      if (ctx.ai) throw new RuleError('Only the host decides how far the Director may go beyond the page.');
      if (!['page', 'callbacks', 'adlib'].includes(a.improv)) throw new RuleError('Choose "page", "callbacks" or "adlib".');
      s.improv = a.improv;
    },
  },
  // A creature yields, flees, or was never part of the fight. It takes no more turns and no
  // longer holds the Pulse War open. A player who strikes it brings it back.
  'creature.standDown': {
    host: true,
    run(s, a, ctx) {
      const c = cre(s, a.cid);
      if (c.down) throw new RuleError(`${c.name} is down.`);
      if (a.off) {
        // The host may put a stood-down creature back into the fight.
        if (!c.stoodDown) return;
        c.stoodDown = null;
        say(s, ctx, `${c.name} is back in the fight.`, 'turn');
        return;
      }
      if (c.stoodDown) throw new RuleError(`${c.name} has already stood down.`);
      const why = String(a.why || '').trim().slice(0, 120) || (ctx.ai ? '' : 'it is not fighting');
      if (!why) throw new RuleError('Say why it stands down: it yielded, it fled, or it was never fighting.');
      c.stoodDown = { why };
      say(s, ctx, `${c.name} stands down: ${why}.`, 'turn');
      if (!s.fight) return;
      const act = s.fight.actors[key('cre', c.cid)];
      if (!act) return;
      act.reserve = false;
      if (act.status === 'acting' || act.status === 'holding') {
        const wasTurn = s.fight.turn === act.key;
        finishActor(s, ctx, act, false);
        if (wasTurn || !s.fight.turn) advanceTurn(s, ctx);
      }
    },
  },
  'turn.end': {
    run(s, a, ctx) {
      if (!s.fight) throw new RuleError('There is no Pulse War running.');
      const kind = a.cid ? 'cre' : 'org';
      const id = a.cid || a.organismId;
      if (kind === 'org') needControl(s, ctx, id);
      else if (ctx.role !== 'host') throw new RuleError('Only the host moves creatures.');
      const act = s.fight.actors[key(kind, id)];
      if (!act) throw new RuleError('They are not in this fight.');
      if (act.status !== 'acting' && act.status !== 'holding') throw new RuleError('It is not their turn.');
      const wasTurn = s.fight.turn === act.key;
      finishActor(s, ctx, act, !!a.hold && act.status === 'acting');
      if (kind === 'org' && s.organisms[id]) announce(s, ctx, s.organisms[id], a.hold ? 'holds its Pulse Points for later' : 'ends its turn');
      if (wasTurn || !s.fight.turn) advanceTurn(s, ctx);
    },
  },
  'turn.next': {
    host: true,
    run(s, a, ctx) {
      if (!s.fight) throw new RuleError('There is no Pulse War running.');
      const cur = s.fight.turn ? s.fight.actors[s.fight.turn] : null;
      if (cur) finishActor(s, ctx, cur, false);
      advanceTurn(s, ctx);
    },
  },
  'cycle.end': {
    host: true,
    run(s, a, ctx) {
      if (!s.fight) throw new RuleError('There is no Pulse War running.');
      // Anyone whose turn never came still Leaks: the Cycle passed for them too.
      for (const k of s.fight.order) {
        const act = s.fight.actors[k];
        if (act.status === 'waiting') turnStartEffects(s, ctx, act);
        act.status = 'done';
      }
      s.fight.turn = null;
      endCycle(s, ctx);
      advanceTurn(s, ctx);
    },
  },

  // ---- Pulse War: what an organism does with its Pulse Points
  act: {
    run(s, a, ctx) {
      needControl(s, ctx, a.organismId);
      const o = org(s, a.organismId);
      // The log keeps the full line; the Story tells the table what the body did.
      const tell = (text, told) => { say(s, ctx, text, 'act'); announce(s, ctx, o, told); };
      if (!s.fight) throw new RuleError('Pulse Points are only spent in a Pulse War. Outside a fight, just say what you do.');
      const act = actorOf(s, 'org', o.id);
      if (!act) throw new RuleError(`${o.name} is not in this fight.`);
      if (o.dormant) throw new RuleError(`${o.name} is Dormant and cannot act.`);
      const def = R.ACTIONS[a.action];
      if (!def || a.action === 'strike') throw new RuleError('Choose Drift, Vent, Sense, Synthesise, Burst or Reserve.');
      let cost = def.cost;
      if (a.action === 'burst') cost = clamp(Math.trunc(Number(a.cost) || 3), 3, 5);
      if (a.action === 'reserve' && act.reserve) throw new RuleError('You are already holding a Reserve.');
      if (a.action === 'vent') {
        const atp = R.atpCost(2, { stress: o.stress, conditions: o.conditions.map((c) => c.name) });
        if (o.atp < atp) throw new RuleError(`Vent costs ${atp} ATP and ${o.name} has ${o.atp}.`);
        spendPP(s, act, cost, 'Vent');
        o.atp -= atp;
        act.spentAtp = true;
        o.stress = Math.max(0, o.stress - 2);
        o.conditions = o.conditions.filter((c) => c.name !== 'Overclocked' && c.name !== 'Turgid');
        tell(`${o.name} Vents: 1 PP and ${atp} ATP. Stress is ${o.stress}. ${act.pp} PP left.`, `vents, easing its Stress to ${o.stress}`);
        return;
      }
      if (a.action === 'burst' && a.burst) { beginBurst(s, ctx, o, act, a); return; }
      if (a.action === 'burst') {
        const atp = R.atpCost(cost, { stress: o.stress, conditions: o.conditions.map((c) => c.name) });
        if (o.atp < atp) throw new RuleError(`That Burst costs ${atp} ATP and ${o.name} has ${o.atp}.`);
        spendPP(s, act, cost, 'That Burst');
        o.atp -= atp;
        act.spentAtp = true;
        tell(`${o.name} begins a Burst: ${cost} PP and ${atp} ATP. ${act.pp} PP left.`, `begins an Enzymatic Burst (${cost} PP)`);
        return;
      }
      if (a.action === 'drift') cost += worldNow(s, ctx.scenario).driftExtra;
      spendPP(s, act, cost, def.name);
      if (a.action === 'drift') {
        act.drifted = true;
        // On the map: this Drift's Flow, to spend square by square (map.move).
        act.driftLeft = (act.driftCycle === s.fight.cycle ? act.driftLeft || 0 : 0) + Math.max(0, Number(o.flow) || 0); act.driftCycle = s.fight.cycle;
        if (a.band) o.band = a.band;
        o.conditions = o.conditions.filter((c) => c.name !== 'Braced');
        tell(`${o.name} Drifts${a.band ? ` to ${a.band}` : ''} (up to ${o.flow} Drifts${cost > 1 ? `, ${cost} PP while the pumps cramp` : ''}). ${act.pp} PP left.`, `drifts${a.band ? ` to ${a.band}` : ''}`);
      } else if (a.action === 'reserve') {
        act.reserve = true;
        tell(`${o.name} holds a Reserve for a Reactive Osmosis. ${act.pp} PP left.`, 'holds a Reserve, ready to Deflect or Inhibit');
      } else {
        tell(`${o.name}: ${def.name}. ${act.pp} PP left.`, `${def.name.toLowerCase()}s`);
      }
    },
  },
  strike: {
    run(s, a, ctx) {
      needControl(s, ctx, a.organismId);
      const o = org(s, a.organismId);
      if (o.dormant) throw new RuleError(`${o.name} is Dormant and cannot act.`);
      const carried = o.weapons.filter((w) => w.carried !== false);
      const w = carried.find((x) => x.id === a.weaponId) || carried[0];
      if (!w) throw new RuleError(`${o.name} carries no Apparatus.`);
      const c = cre(s, a.targetId);
      if (c.down) throw new RuleError(`${c.name} is already down.`);
      if (c.stoodDown) {
        // Striking a creature that had stood down brings it back into the fight.
        c.stoodDown = null;
        say(s, ctx, `${c.name} had stood down. Struck, it is back in the fight.`, 'turn');
      }
      const act = actorOf(s, 'org', o.id);
      const heavy = (w.props || []).includes('Heavy');
      const cost = 2 + (heavy ? 1 : 0);
      if (s.fight) {
        if (!act) throw new RuleError(`${o.name} is not in this fight.`);
        spendPP(s, act, cost, heavy ? `A Strike with the ${w.name} (Heavy)` : 'A Strike');
        act.strikes += 1;
      }
      const baseName = w.cls === 'Weight' ? 'VSC' : w.cls === 'Resonator' ? 'RTC' : w.cls === 'Projector' ? (o.base.RTC > o.base.DFF ? 'RTC' : 'DFF') : 'DFF';
      const pathName = w.cls === 'Resonator' ? 'Catalysis' : 'Membrane Penetration';
      const mods = [];
      if (w.bonus) mods.push({ label: w.name, dice: w.bonus });
      const braced = (w.props || []).includes('Braced');
      if (braced && s.fight && act && !act.drifted) mods.push({ label: 'Braced (did not Drift)', dice: 1 });
      if (a.momentum && !braced) mods.push({ label: 'Momentum', dice: a.current ? 3 : 2 });
      if (hasCond(c, 'Marked')) mods.push({ label: 'Target is Marked', dice: 2 });
      // "Every contest in the room": the Strike path reads the same ground as a check does.
      if (s.scene.cloud) mods.push({ label: String(s.scene.cloud.why || 'Clouded lane').slice(0, 40), dice: Math.trunc(Number(s.scene.cloud.dice) || 0) });
      for (const m of situationMods(a.situation)) mods.push(m);
      if (ctx.role === 'host') for (const m of cleanMods(a.mods)) mods.push(m);
      const pool = R.buildPool({ baseline: o.base[baseName] + condBase(o, baseName), pathway: o.pathways[pathName] || 0, mods, stress: o.stress });
      pool.baselineName = baseName;
      pool.pathwayName = pathName;
      const tier = clamp(a.tier || 1, 1, 5);
      const type = a.momentum && !braced ? 'Kinetic' : (w.type === 'any' ? (a.dtype || 'Kinetic') : w.type);
      pushRequest(s, {
        kind: 'attack', actor: { kind: 'org', id: o.id, name: o.name }, target: { kind: 'cre', id: c.cid, name: c.name },
        label: `Strike: ${w.name} at ${c.name}`, pool, at: creMT(c), atLabel: 'Membrane Threshold',
        weapon: { id: w.id, name: w.name, bd: (w.bd || [0])[tier - 1] || 0, type, props: w.props || [] }, ppCost: s.fight ? cost : 0, flank: !!a.flank,
      });
      say(s, ctx, `${o.name} Strikes ${c.name} with the ${w.name}${s.fight ? `: ${cost} PP, ${act.pp} left` : ''}. ${pool.dice} dice against Membrane Threshold ${creMT(c)}.`, 'act');
      announce(s, ctx, o, `strikes ${c.name} with the ${w.name}${s.fight ? ` (${cost} PP)` : ''}`);
      // A creature holding a Reserve Deflects the first attack against it (Bestiary: +4 to its defending Threshold).
      const cAct = actorOf(s, 'cre', c.cid);
      if (cAct && cAct.reserve && !cAct.reacted) {
        const req = s.requests[s.requests.length - 1];
        cAct.reserve = false;
        cAct.reacted = true;
        req.at += 4;
        req.reaction = 'deflect';
        req.reactor = c.name;
        req.chance = successChance(Math.min(30, req.pool.dice), req.at);
        say(s, ctx, `${c.name} spends its Reserve: Deflect. Its Membrane Threshold against this attack is ${req.at}.`, 'act');
      }
    },
  },
  react: {
    // §4.10 Reactive Osmosis, spent from a held Reserve against one incoming attack.
    run(s, a, ctx) {
      const req = s.requests.find((q) => q.id === a.requestId && q.kind === 'incoming');
      if (!req) throw new RuleError('That attack is no longer waiting.');
      const helperId = a.organismId || req.target.id;
      needControl(s, ctx, helperId);
      const act = actorOf(s, 'org', helperId);
      if (!act || !act.reserve) throw new RuleError('A Reactive Osmosis needs a held Reserve (1 PP, set aside on your turn).');
      if (act.reacted) throw new RuleError('One Reactive Osmosis per Cycle.');
      if (req.reaction) throw new RuleError('A reaction has already been made against this attack.');
      if (a.kind !== 'deflect' && a.kind !== 'brace' && a.kind !== 'inhibit') throw new RuleError('Choose Deflect, Brace or Inhibit.');
      const helper = s.organisms[helperId];
      if (a.kind === 'inhibit') {
        // CORE 1.8 and 4.10: 3 ATP and the Reserve take 2 dice off a hostile roll.
        const atp = R.atpCost(3, { stress: helper.stress, conditions: helper.conditions.map((c) => c.name) });
        if (helper.atp < atp) throw new RuleError(`Inhibition costs ${atp} ATP and ${helper.name} has ${helper.atp}.`);
        helper.atp -= atp;
        act.spentAtp = true;
        addDice(s, req, `Inhibited by ${helper.name}`, -2);
      }
      act.reserve = false;
      act.reacted = true;
      req.reaction = a.kind;
      req.reactor = helper.name;
      if (a.kind === 'deflect') {
        req.at += 4;
        req.chance = successChance(Math.min(30, req.pool.dice), req.at);
      }
      say(s, ctx, `${s.organisms[helperId].name} spends the Reserve: ${R.REACTIONS[a.kind].name}. ${R.REACTIONS[a.kind].does}`, 'act');
    },
  },
  overdrive: {
    // CORE 1.8: pay energy or body for dice, once per roll.
    run(s, a, ctx) {
      const req = s.requests.find((q) => q.id === a.requestId);
      if (!req || req.actor.kind !== 'org') throw new RuleError('That roll is no longer waiting.');
      needControl(s, ctx, req.actor.id);
      const o = org(s, req.actor.id);
      if (req.overdrive) throw new RuleError('You cannot Overdrive twice on the same roll.');
      const act = actorOf(s, 'org', o.id);
      if (a.with === 'mi') {
        if (o.mi <= 4) throw new RuleError(`Overdriving with the body costs 4 MI and ${o.name} has ${o.mi}.`);
        o.mi -= 4;
        addStress(s, ctx, o, 1, 'Overdrive paid in body');
        addDice(s, req, 'Overdrive (4 MI)', 4);
      } else {
        const atp = R.atpCost(4, { stress: o.stress, conditions: o.conditions.map((c) => c.name) });
        if (o.atp < atp) throw new RuleError(`Overdrive costs ${atp} ATP and ${o.name} has ${o.atp}.`);
        o.atp -= atp;
        if (act) act.spentAtp = true;
        addDice(s, req, `Overdrive (${atp} ATP)`, 2);
      }
      req.overdrive = a.with === 'mi' ? 'mi' : 'atp';
      say(s, ctx, `${o.name} Overdrives: ${req.overdrive === 'mi' ? '4 MI for 4 more dice, and 1 Stress' : '2 more dice for ATP'}. Now ${req.pool.dice} dice.`, 'act');
    },
  },
  stabilise: {
    run(s, a, ctx) {
      needControl(s, ctx, a.organismId);
      const o = org(s, a.organismId);
      const t = org(s, a.targetId);
      if (t.lysed) throw new RuleError(`${t.name} is past stabilising: the Countdown filled and the body is gone (CORE 5.6).`);
      if (!t.dormant) throw new RuleError(`${t.name} is not Dormant.`);
      if (o.dormant) throw new RuleError(`${o.name} is Dormant and cannot act.`);
      const act = actorOf(s, 'org', o.id);
      if (s.fight && act) spendPP(s, act, 2, 'Synthesise');
      const pool = poolForCheck(o, { baseline: 'RTC', pathway: 'Synthesis', mods: cleanMods(a.mods), scene: s.scene });
      pushRequest(s, {
        kind: 'stabilise', actor: { kind: 'org', id: o.id, name: o.name }, target: { kind: 'org', id: t.id, name: t.name },
        label: `Stabilise ${t.name}`, pool, at: R.stabiliseAT(t.level), ppCost: s.fight && act ? 2 : 0,
      });
      say(s, ctx, `${o.name} works to stabilise ${t.name}: ${pool.dice} dice against Threshold ${R.stabiliseAT(t.level)}.`, 'act');
    },
  },

  // ---- Pulse War: creatures (host only)
  'creature.act': {
    host: true,
    run(s, a, ctx) {
      const c = cre(s, a.cid);
      if (!s.fight) throw new RuleError('There is no Pulse War running.');
      const act = actorOf(s, 'cre', c.cid);
      if (!act) throw new RuleError(`${c.name} is not in this fight.`);
      if (c.stoodDown) throw new RuleError(`${c.name} has stood down and does not act.`);
      const cost = clamp(Math.trunc(Number(a.cost) || 1), 0, 6);
      if (a.what === 'Reserve') {
        if (c.canReact === false) throw new RuleError(`${c.name} cannot use a Reactive Osmosis.`);
        if (act.reserve) throw new RuleError(`${c.name} is already holding a Reserve.`);
        if (act.reacted) throw new RuleError('One Reactive Osmosis per Cycle.');
        spendPP(s, act, 1, 'A Reserve');
        act.reserve = true;
        say(s, ctx, `${c.name} holds a Reserve: it will Deflect the next attack against it (1 PP, ${act.pp} left).`, 'act');
        return;
      }
      spendPP(s, act, cost, String(a.what || 'That'));
      if (a.band) c.band = a.band;
      if (a.what === 'Brace' && !hasCond(c, 'Braced')) c.conditions.push({ name: 'Braced' });
      if (a.band) { c.conditions = c.conditions.filter((x) => x.name !== 'Braced'); act.drifted = true; }
      say(s, ctx, `${c.name}: ${String(a.what || 'acts').slice(0, 60)}${a.band ? ` to ${a.band}` : ''} (${cost} PP, ${act.pp} left).`, 'act');
    },
  },
  'creature.strike': {
    host: true,
    run(s, a, ctx) {
      const c = cre(s, a.cid);
      if (c.down) throw new RuleError(`${c.name} is down.`);
      if (c.stoodDown) throw new RuleError(`${c.name} has stood down and does not strike.`);
      const o = org(s, a.targetId);
      const act = actorOf(s, 'cre', c.cid);
      const cost = a.cost == null ? 2 : clamp(Math.trunc(Number(a.cost)), 0, 6);
      if (s.fight) {
        if (!act) throw new RuleError(`${c.name} is not in this fight.`);
        if (c.segments != null && !a.force) {
          const allowed = Math.floor(c.segments / 2);
          if (act.strikes >= allowed) throw new RuleError(`A swarm gets 1 Strike per 2 Segments (CORE 4.13). ${c.name} has ${c.segments} Segments and has made ${act.strikes} this Cycle.`);
        }
        spendPP(s, act, cost, 'A Strike');
        act.strikes += 1;
      }
      const mods = cleanMods(a.mods);
      if (hasCond(o, 'Marked')) mods.push({ label: 'Target is Marked', dice: 2 });
      // "Every contest in the room is -2 dice for everyone": the opaque lane reaches the creatures too.
      if (s.scene.cloud) mods.push({ label: String(s.scene.cloud.why || 'Clouded lane').slice(0, 40), dice: Math.trunc(Number(s.scene.cloud.dice) || 0) });
      const pool = R.buildPool({ fixed: c.pool, mods });
      const tAct = actorOf(s, 'org', o.id);
      pushRequest(s, {
        kind: 'incoming', actor: { kind: 'cre', id: c.cid, name: c.name }, target: { kind: 'org', id: o.id, name: o.name },
        label: `${c.name} strikes ${o.name}`, pool, at: orgMT(o), atLabel: 'Membrane Threshold', bd: c.bd, dtype: c.type,
        ppCost: s.fight ? cost : 0, canReact: !!(tAct && tAct.reserve && !tAct.reacted),
      });
      say(s, ctx, `${c.name} strikes at ${o.name}: ${pool.dice} dice against Membrane Threshold ${orgMT(o)}.`, 'act');
    },
  },
};

// --------------------------------------------------------------------- views
// What each kind of screen may see. Creature numbers stay with the host; the
// table sees evidence (Segments, a word for how hurt it looks), not the block.
// ------------------------------------------------------------------- the map (engine/map.js)
// From the D&D Director and the Skeleton, 28 Nov 2026 (docs/superpowers/specs/2026-11-28-v3-map-design.md):
// each site split into zones, a grid of squares inside each, the Cohort and the creatures here on squares.
// One square is one Drift. Standing side by side is Contact, so the Drifts between two tokens are the
// squares between them less one. With the zone map or the grid on, a creature's band is its Drifts to the
// nearest organism, worked out after every action; when something sets a band, its token moves to that
// distance first. Keys: org:<id>, cre:<cid>.
export const MAP_RULES = { square: '1 Drift', move: 6, reach: 1, range: 10, cover: { half: 2, full: 5 }, stuck: ['sequestered', 'encysted'] };
const mapKey = (kind, id) => `${kind}:${id}`;
const condsOf = (x) => (x.conditions || []).map((c) => String((c && c.name) || c).toLowerCase());
function mapUp(s) {
  const blank = MAP.newMap();
  if (!s.map) s.map = blank;
  for (const k of Object.keys(blank)) if (s.map[k] == null) s.map[k] = blank[k];
  s.map.show = { ...blank.show, ...s.map.show };
  return s.map;
}
export const mapOn = (s) => !!(s.map && s.map.show && (s.map.show.zones || s.map.show.grid));
function siteZones(s, ctx, siteId) {
  const m = mapUp(s);
  if (!m.zones[siteId]) {
    const st = ((ctx.scenario || {}).sites || []).find((x) => x.id === siteId);
    const printed = st && Array.isArray(st.zones) ? st.zones.filter((z) => z && z.name).map((z) => ({ name: z.name, note: z.note || '' })) : [];
    m.zones[siteId] = printed.length ? MAP.normZones(printed) : MAP.autoZones();
  }
  return m.zones[siteId];
}
function whoAt(s, k) { const i = String(k).indexOf(':'); const kind = k.slice(0, i); const id = k.slice(i + 1); return kind === 'org' ? s.organisms[id] : kind === 'cre' ? s.creatures[id] : null; }
// Standing: holds its square against others (a body on the floor does not).
const upright = (s, k) => { const o = whoAt(s, k); return !!o && (k.startsWith('org:') ? !o.dormant : !o.down); };
const inPlay = (s) => Object.values(s.organisms).filter((o) => o.playerId).map((o) => mapKey('org', o.id));
const creaturesHere = (s) => Object.values(s.creatures).filter((c) => c.siteId === s.scene.siteId && c.band !== 'loose').map((c) => mapKey('cre', c.cid));
function heldSquares(s, zoneId, cols, { except = '', only = null } = {}) {
  const out = new Set();
  for (const [k, p] of Object.entries(s.map.at)) {
    if (k === except || p.site !== s.scene.siteId || p.zone !== zoneId || !upright(s, k)) continue;
    if (only && !only(k)) continue;
    out.add(p.y * cols + p.x);
  }
  return out;
}
// Squares from a set of starting squares to every square of the site, through the zones' shared sides
// (crossing costs one square, landing at the same place along the side, as engine/map.js stepsBetween).
function siteSteps(m, siteId, zones, starts) {
  const grids = {}; const g = (z) => grids[z.id] || (grids[z.id] = MAP.gridOf(m, siteId, z));
  const best = {}; // zoneId -> Map(cell -> steps)
  const queue = [];
  const feed = (zid, list) => { queue.push([zid, list]); };
  const byZone = {};
  for (const p of starts) (byZone[p.zone] = byZone[p.zone] || []).push([p.x, p.y, 0]);
  for (const [zid, list] of Object.entries(byZone)) feed(zid, list);
  for (let guard = 0; queue.length && guard < 400; guard++) {
    const [zid, sources] = queue.shift();
    const z = MAP.zoneOf(zones, zid); if (!z) continue;
    const gz = g(z);
    const dist = MAP.reach(gz, sources);
    const have = best[zid] || (best[zid] = new Map());
    let better = false;
    for (const [c, d] of dist) if (!have.has(c) || have.get(c) > d) { have.set(c, d); better = true; }
    if (!better) continue;
    for (const lid of z.links || []) {
      const L = MAP.zoneOf(zones, lid); if (!L) continue;
      const side = MAP.sideToward(z, L);
      const out = MAP.edgeCells(gz, side); const gl = g(L); const into = MAP.edgeCells(gl, MAP.OPPOSITE[side]);
      const next = [];
      out.forEach(([x, y], k) => {
        const d = have.get(y * gz.cols + x); if (d == null) return;
        const j = Math.round((out.length > 1 ? k / (out.length - 1) : 0.5) * (into.length - 1));
        const cur = best[lid] && best[lid].get(into[j][1] * gl.cols + into[j][0]);
        if (cur == null || cur > d + 1) next.push([into[j][0], into[j][1], d + 1]);
      });
      if (next.length) feed(lid, next);
    }
  }
  return { best, grid: g };
}
const driftsOf = (steps) => (steps == null ? null : Math.max(0, steps - 1));
// Drifts from each creature here to the nearest organism standing at this site (null: none to measure from).
function creatureDrifts(s, ctx) {
  const m = s.map; const siteId = s.scene.siteId; const zones = siteZones(s, ctx, siteId);
  const orgs = inPlay(s).filter((k) => upright(s, k) && m.at[k] && m.at[k].site === siteId).map((k) => m.at[k]);
  if (!orgs.length) return null;
  const { best, grid } = siteSteps(m, siteId, zones, orgs);
  return { at: (p) => { const z = MAP.zoneOf(zones, p.zone); if (!z || !best[p.zone]) return null; return driftsOf(best[p.zone].get(p.y * grid(z).cols + p.x)); }, best, grid, zones };
}
// Put a creature at the distance its band says, on the free square of that band nearest where it stands.
function placeAtBand(s, ctx, k, bandId) {
  const b = R.BANDS.find((x) => x.id === bandId); if (!b) return false;
  const D = creatureDrifts(s, ctx); if (!D) return false;
  const m = s.map; const siteId = s.scene.siteId; const now = m.at[k];
  const want = Math.min(b.max, 40);
  let pick = null; let score = Infinity;
  for (const z of D.zones) {
    const gz = D.grid(z); const held = heldSquares(s, z.id, gz.cols, { except: k });
    for (let y = 0; y < gz.rows; y++) for (let x = 0; x < gz.cols; x++) {
      if (held.has(y * gz.cols + x)) continue;
      const st = D.best[z.id] && D.best[z.id].get(y * gz.cols + x);
      const d = driftsOf(st); if (d == null) continue;
      // Inside the band is best; the further outside, the worse. Then the least way from where it stands.
      const off = d < b.min ? b.min - d : d > want ? d - want : 0;
      const from = now && now.site === siteId ? (now.zone === z.id ? MAP.cheb(now, { x, y }) : 50) : 0;
      const sc = off * 1000 + from;
      if (sc < score) { score = sc; pick = { site: siteId, zone: z.id, x, y }; }
    }
  }
  if (!pick) return false;
  m.at[k] = pick;
  return true;
}
// Everyone here gets a square: the Cohort by the way it came in, a creature at its band (else the far side).
function placeAll(s, ctx) {
  const m = mapUp(s); const siteId = s.scene.siteId; const zones = siteZones(s, ctx, siteId);
  for (const k of Object.keys(m.at)) if (!whoAt(s, k) || (k.startsWith('cre:') && whoAt(s, k).band === 'loose')) delete m.at[k];
  const grids = {}; const gridFor = (z) => grids[z.id] || (grids[z.id] = MAP.gridOf(m, siteId, z));
  const valid = (p) => { if (!p || p.site !== siteId) return false; const z = MAP.zoneOf(zones, p.zone); if (!z) return false; const g = gridFor(z); return p.x >= 0 && p.y >= 0 && p.x < g.cols && p.y < g.rows; };
  const need = [];
  for (const k of [...inPlay(s), ...creaturesHere(s)]) if (!valid(m.at[k])) need.push(k);
  const entry = zones.find((z) => (z.from || []).includes(m.cameFrom)) || MAP.entryZone(zones);
  const put = (k, z, ax, ay) => { const g = gridFor(z); const c = MAP.freeNear(g, heldSquares(s, z.id, g.cols, { except: k }), ax, ay) || [0, 0]; m.at[k] = { site: siteId, zone: z.id, x: c[0], y: c[1] }; };
  for (const k of need.filter((x) => x.startsWith('org:'))) {
    const mate = inPlay(s).find((x) => x !== k && valid(m.at[x]));
    if (mate) { const p = m.at[mate]; put(k, MAP.zoneOf(zones, p.zone), p.x + 0.5, p.y + 0.5); } else put(k, entry, ...MAP.anchor(gridFor(entry), 'left'));
  }
  for (const k of need.filter((x) => x.startsWith('cre:'))) {
    const c = whoAt(s, k);
    if (c.band && placeAtBand(s, ctx, k, c.band)) continue;
    const far = zones[zones.length - 1];
    put(k, far, ...MAP.anchor(gridFor(far), 'right'));
  }
}
// After every action: tokens follow any band the action set, then every band follows the map.
function mapSync(s, ctx, before) {
  placeAll(s, ctx);
  if (!mapOn(s)) return;
  for (const c of Object.values(s.creatures)) {
    if (c.siteId !== s.scene.siteId || c.band === 'loose') continue;
    const was = before[c.cid];
    if (was !== undefined && was !== c.band && c.band) placeAtBand(s, ctx, mapKey('cre', c.cid), c.band);
  }
  const D = creatureDrifts(s, ctx); if (!D) return;
  for (const c of Object.values(s.creatures)) {
    const p = s.map.at[mapKey('cre', c.cid)];
    if (!p || c.siteId !== s.scene.siteId || c.band === 'loose') continue;
    const d = D.at(p);
    if (d != null) c.band = R.bandOf(d).id;
  }
}
// Drifts and band from one token to another, for the Director's briefing and the screens.
export function driftsBetween(s, scenario, a, b) {
  const m = s.map; if (!m || !m.at[a] || !m.at[b]) return null;
  const pa = m.at[a]; const pb = m.at[b];
  if (pa.site !== pb.site) return null;
  const zones = (m.zones || {})[pa.site] || [];
  const st = pa.zone === pb.zone ? MAP.cheb(pa, pb) : MAP.stepsBetween(m, pa.site, zones, pa, pb);
  return driftsOf(st);
}
const MAP_HANDLERS = {
  // Move an organism or a creature: to another zone, to a square, or up to someone.
  'map.move': {
    run(s, a, ctx) {
      const m = mapUp(s);
      placeAll(s, ctx);
      const raw = String(a.who || '');
      let k = raw.includes(':') ? raw : s.organisms[raw] ? mapKey('org', raw) : s.creatures[raw] ? mapKey('cre', raw) : '';
      if (!k) { const n = raw.toLowerCase(); const o = Object.values(s.organisms).find((x) => x.name.toLowerCase() === n); const c = Object.values(s.creatures).find((x) => x.siteId === s.scene.siteId && x.name.toLowerCase() === n); k = o ? mapKey('org', o.id) : c ? mapKey('cre', c.cid) : ''; }
      const who = k && whoAt(s, k);
      if (!who || !m.at[k]) throw new RuleError('Name who moves: an organism in play or a creature here.');
      const isOrg = k.startsWith('org:');
      if (isOrg) needControl(s, ctx, who.id); else if (ctx.role !== 'host') throw new RuleError('Only the host moves creatures.');
      if (isOrg ? who.dormant : who.down) throw new RuleError(`${who.name} cannot move: ${isOrg ? 'Dormant' : 'down'}.`);
      const stuck = condsOf(who).find((c) => MAP_RULES.stuck.includes(c));
      const siteId = s.scene.siteId; const zones = siteZones(s, ctx, siteId);
      const from = { ...m.at[k] };
      let zone = a.zone ? MAP.findZone(zones, a.zone) : MAP.zoneOf(zones, from.zone);
      if (a.zone && !zone) throw new RuleError(`There is no zone called "${a.zone}" here. Zones: ${zones.map((z) => z.name).join(', ')}.`);
      const g = MAP.gridOf(m, siteId, zone);
      const held = heldSquares(s, zone.id, g.cols, { except: k });
      let cell;
      if (a.x != null && a.y != null && a.x !== '' && a.y !== '') {
        const x = Math.trunc(Number(a.x)); const y = Math.trunc(Number(a.y));
        if (!(x >= 0 && y >= 0 && x < g.cols && y < g.rows)) throw new RuleError('That square is off the map.');
        cell = held.has(y * g.cols + x) ? (ctx.role === 'host' ? MAP.freeNear(g, held, x + 0.5, y + 0.5) : null) : [x, y];
        if (!cell) throw new RuleError('Someone is already there.');
      } else if (zone.id !== from.zone) {
        const path = MAP.zonePath(zones, from.zone, zone.id);
        if (!path) throw new RuleError(`${zone.name} cannot be reached from here.`);
        cell = MAP.freeNear(g, held, ...MAP.anchor(g, MAP.sideToward(zone, MAP.zoneOf(zones, path[path.length - 2]))));
      } else if (a.zone) return; // already in that zone: nothing to do
      else throw new RuleError('Say where to move: a zone or a square.');
      if (!cell) throw new RuleError(`There is no room left in ${zone.name}.`);
      const to = { site: siteId, zone: zone.id, x: cell[0], y: cell[1] };
      if (from.zone === to.zone && from.x === to.x && from.y === to.y) return;
      if (ctx.role !== 'host') {
        if (stuck) throw new RuleError(`${who.name} cannot move (${stuck}).`);
        const hostile = (x) => x.startsWith('cre:') && !(s.creatures[x.slice(4)] || {}).stoodDown;
        const blockedIn = (zid) => { const zg = MAP.gridOf(m, siteId, MAP.zoneOf(zones, zid)); return heldSquares(s, zid, zg.cols, { except: k, only: hostile }); };
        const steps = MAP.stepsBetween(m, siteId, zones, from, to, { blockedIn });
        if (steps == null) throw new RuleError('You cannot get there from here: something is in the way.');
        if (s.fight) {
          // In a Pulse War: on your own turn, and each Drift action (its PP) gives your Flow in Drifts to move.
          const act = s.fight.actors[mapKey('org', who.id)];
          if (!act || s.fight.turn !== act.key) throw new RuleError(`It is not ${who.name}'s turn.`);
          const flow = Math.max(0, Number(who.flow) || 0);
          if (!flow) throw new RuleError(`${who.name} has no Flow to move with.`);
          let left = act.driftCycle === s.fight.cycle ? (act.driftLeft || 0) : 0;
          let drifts = 0;
          while (left < steps && drifts < 6) { MAP_HANDLERS.driftOnce(s, ctx, who); left += flow; drifts += 1; }
          if (left < steps) throw new RuleError(`That is ${steps} Drifts away; ${who.name} moves ${flow} a Drift.`);
          act.driftLeft = left - steps; act.driftCycle = s.fight.cycle;
        }
      }
      m.at[k] = to;
      if (to.zone !== from.zone && !(who.hidden)) say(s, ctx, `${who.name} moves to ${zone.name}.`, 'act');
    },
  },
  'map.show': { host: true, run(s, a) { const m = mapUp(s); for (const k of ['travel', 'zones', 'grid', 'reach']) if (a[k] != null) m.show[k] = !!a[k]; } },
  'map.zones': {
    host: true,
    run(s, a, ctx) {
      const m = mapUp(s); const id = mapSiteRef(s, ctx, a.siteId);
      if (a.reset) { delete m.zones[id]; siteZones(s, ctx, id); return; }
      const list = MAP.normZones(a.zones);
      if (!list.length) throw new RuleError('A place needs at least one zone.');
      m.zones[id] = list;
    },
  },
  'map.site': {
    host: true,
    run(s, a, ctx) {
      const m = mapUp(s); const id = mapSiteRef(s, ctx, a.siteId);
      if (a.clear) { delete m.sites[id]; return; }
      const pic = mapPicture(a);
      const cols = Math.trunc(Number(a.cols) || 0); const rows = Math.trunc(Number(a.rows) || 0);
      if ((cols || rows) && !(cols >= 1 && cols <= 200 && rows >= 1 && rows <= 200)) throw new RuleError('Count the squares across and down (1 to 200).');
      m.sites[id] = { ...pic, cols, rows, walls: MAP.cleanSegs(a.walls, MAP.MAX_WALLS, cols, rows), doors: MAP.cleanSegs(a.doors, 400, cols, rows) };
      if (a.split && cols && rows) m.zones[id] = MAP.zonesFromSiteMap(cols, rows);
      if (cols && rows) for (const k of Object.keys(m.at)) if (m.at[k].site === id) delete m.at[k];
    },
  },
  'map.grid': {
    host: true,
    run(s, a, ctx) {
      const m = mapUp(s); const id = mapSiteRef(s, ctx, a.siteId);
      const z = MAP.zoneOf(siteZones(s, ctx, id), a.zoneId);
      if (!z) throw new RuleError('There is no such zone here.');
      const k = `${id}/${z.id}`;
      if (a.clear) { delete m.grids[k]; return; }
      const cols = Math.trunc(Number(a.cols) || 6); const rows = Math.trunc(Number(a.rows) || 6);
      if (!(cols >= 2 && cols <= MAP.MAX_CELLS && rows >= 2 && rows <= MAP.MAX_CELLS)) throw new RuleError(`A zone's battle map has 2 to ${MAP.MAX_CELLS} squares a side.`);
      m.grids[k] = { ...(a.url ? mapPicture(a) : {}), cols, rows, walls: MAP.cleanSegs(a.walls, MAP.MAX_WALLS, cols, rows), doors: MAP.cleanSegs(a.doors, 400, cols, rows) };
    },
  },
  'map.travel': { host: true, run(s, a) { const m = mapUp(s); if (a.clear) { m.travel = null; return; } m.travel = mapPicture(a); } },
  'map.pos': {
    host: true,
    run(s, a, ctx) {
      const m = mapUp(s); const id = mapSiteRef(s, ctx, a.siteId);
      if (a.clear) { delete m.pos[id]; return; }
      const x = Number(a.x); const y = Number(a.y);
      if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) throw new RuleError('Place it on the map.');
      m.pos[id] = { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
    },
  },
  'map.reset': { host: true, run(s) { const m = mapUp(s); for (const k of Object.keys(m.at)) if (m.at[k].site === s.scene.siteId) delete m.at[k]; } },
};
Object.defineProperty(MAP_HANDLERS, 'driftOnce', { enumerable: false, value: (s, ctx, o) => HANDLERS.act.run(s, { organismId: o.id, action: 'drift' }, ctx) });
const MAP_IMG = /^\/maps\/[a-f0-9]{16,64}\.(?:png|jpg|gif|webp)$/;
function mapPicture(a) {
  const url = String(a.url || '');
  if (!MAP_IMG.test(url)) throw new RuleError('That picture could not be used. Import it again.');
  const w = Math.trunc(Number(a.w)); const h = Math.trunc(Number(a.h));
  if (!(w > 0 && w <= 30000 && h > 0 && h <= 30000)) throw new RuleError('The picture\'s size is missing.');
  return { url, w, h };
}
function mapSiteRef(s, ctx, id) {
  if (!id) return s.scene.siteId;
  if (!((ctx.scenario || {}).sites || []).some((x) => x.id === id)) throw new RuleError('There is no such site.');
  return id;
}
Object.assign(HANDLERS, MAP_HANDLERS);

export function viewFor(state, role, pid) {
  if (role === 'host') return state;
  const s = clone(state);
  const pub = {};
  for (const c of Object.values(s.creatures)) {
    if (c.hidden) continue;
    let looks = '';
    if (c.down) looks = 'down';
    else if (c.stoodDown) looks = 'standing down';
    else if (c.segments != null) looks = `${c.segments} of ${c.segMax} Segments`;
    else {
      const f = c.mi / c.miMax;
      looks = f >= 1 ? 'unhurt' : f > 0.66 ? 'scratched' : f > 0.33 ? 'hurt' : 'badly hurt';
    }
    pub[c.cid] = {
      cid: c.cid, blockId: c.blockId, name: c.name, band: c.band, siteId: c.siteId, down: c.down, stoodDown: !!c.stoodDown, harvested: !!c.harvested,
      segments: c.segments, segMax: c.segMax, looks, conditions: c.conditions,
    };
  }
  s.creatures = pub;
  // The map: only who this screen can see, and no host notes on zones.
  if (s.map) {
    s.map.at = Object.fromEntries(Object.entries(s.map.at || {}).filter(([k]) => (k.startsWith('cre:') ? !!pub[k.slice(4)] : true)));
    s.map.zones = Object.fromEntries(Object.entries(s.map.zones || {}).map(([id, list]) => [id, list.map((z) => ({ ...z, note: '' }))]));
    delete s.map.cameFrom;
  }
  if (s.fight) {
    for (const k of Object.keys(s.fight.actors)) {
      const a = s.fight.actors[k];
      if (a.kind === 'cre' && !pub[a.id]) {
        delete s.fight.actors[k];
        s.fight.order = s.fight.order.filter((x) => x !== k);
      } else if (a.kind === 'cre') {
        a.pp = null;
        a.ppMax = null;
      }
    }
  }
  s.requests = s.requests.filter((q) => !(q.actor.kind === 'cre' && q.actor.id && !pub[q.actor.id]));
  for (const q of s.requests) { delete q.bd; }
  s.log = s.log.filter((l) => l.kind !== 'note-host');
  delete s.cast; // the Director's memory, which may hold what the players have not been told
  delete s.seeds; // the host's story seeds: their secrets are the host's
  s.me = pid && s.players[pid] ? { pid, ...s.players[pid] } : null;
  return s;
}
