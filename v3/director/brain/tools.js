// The Director's tools. Each one is a thin, checked doorway into the Ledger:
// the model asks, the Engine decides, and a refusal comes back in plain words.
// The model can change nothing except through these.

import { lookUp } from '../data/kit/society.js';
import { apply, RuleError, orgMT, worldNow, directed } from '../engine/ledger.js';
import * as R from '../engine/rules.js';

const S = (description, extra = {}) => ({ type: 'string', description, ...extra });
const I = (description) => ({ type: 'integer', description });
const B = (description) => ({ type: 'boolean', description });
const obj = (properties, required = []) => ({ type: 'object', properties, required });

const BAND_IDS = R.BANDS.map((b) => b.id);
const lower = (v) => String(v || '').trim().toLowerCase();

// ---- finding things by id or by name ----------------------------------------
function findOrg(s, ref) {
  const k = lower(ref);
  // Organisms in the Pulse War are found even when their player has left: the Director plays them.
  const list = Object.values(s.organisms).filter((o) => o.playerId || (s.fight && s.fight.actors[`org:${o.id}`]));
  return list.find((o) => o.id === k) || list.find((o) => lower(o.name) === k) || list.find((o) => lower(o.hand) === k || lower(o.hand) === `the ${k}`)
    || list.find((o) => k && lower(o.name).startsWith(k)) || null;
}
// The amounts a site prints under Pays: Codon values, and Substrate values or ranges.
// A model may send a flag as true, "true", "True" or "yes": all mean yes. (Run of 16 Nov: "True" was read as false and a kept Oath was marked broken.)
// Which sites one step reaches: a site may list its own (`to`, for a Vector whose map is not a line,
// such as The Ninth Shift's alley off the Row); otherwise the sites before and after it.
export const reachable = (sc, site) => site.to || sc.sites.filter((x) => Math.abs(x.n - site.n) === 1).map((x) => x.id);
const truthy = (v) => v === true || (typeof v === 'string' && /^\s*(true|yes|y|1)\s*$/i.test(v));

export function printedPays(site) {
  const text = String(((site || {}).host || {}).pays || '');
  // Amounts the Engine pays itself at harvest are not the Director's to award.
  const auto = Object.values((site || {}).harvestPays || {}).map((x) => Number(x.codon)).filter(Boolean);
  // "15 Codon ... 10 more if ..." prints 10 too (Ninth Shift bench, 16 Nov: the clerk's sums were refused);
  // "Endings pay 40-120 Codon" prints the whole range.
  const codon = [...text.matchAll(/(\d+(?:\.\d+)?) (?:Codon|more\b)/g)].map((m) => Number(m[1])).filter((n) => !auto.includes(n));
  const codonRanges = [...text.matchAll(/(\d+)\s*(?:-|–|to)\s*(\d+) Codon/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const substrate = [...text.matchAll(/(\d+)(?: to (\d+))? S\b/g)].map((m) => [Number(m[1]), Number(m[2] || m[1])]);
  return { codon, codonRanges, substrate };
}

// Every site's Hazard note prices itself on the page, but not in one shape. The First Carve prints
// three: an Effect clause ("Trigger: a Kinetic hit, a Strike, Momentum. Effect: 6 Kinetic, Jostled"),
// a standing patch that hurts once a Cycle ("at CARCASS 3+, 1 Lytic damage per Cycle"), and a bare
// amount behind a Clock ("on a Clock, fires at TOLL 5. 20 Kinetic, 2-band shift"). Reading only the
// first left the Soft Field and the Render Hall unpriced, so the Director could name any number from
// 1 to 20 there. Damage types are the three CORE 8.1 prints (KINETIC, LYTIC, OSMOTIC), which keeps
// "Tier 1", "soak 1" and "CARCASS 3+" out of the match.
const DMG_TYPES = 'Kinetic|Lytic|Osmotic';
const PER_CYCLE = new RegExp(`(\\d+)\\s+(${DMG_TYPES})\\s+(?:damage\\s+)?per\\s+Cycle`, 'i');
export function hazardSpec(site) {
  const text = String(((site || {}).host || {}).hazard || '');
  const tr = text.match(/Trigger:\s*([^.]*)/i);
  const eff = text.match(new RegExp(`Effect:\\s*(\\d+)\\s+(${DMG_TYPES})`, 'i'))
    || text.match(PER_CYCLE)
    // Last resort: a number that opens a clause and names a damage type ("... fires at TOLL 5. 20 Kinetic, ...").
    || text.match(new RegExp(`(?:^|[.,;:]\\s*)(\\d+)\\s+(${DMG_TYPES})\\b`, 'i'));
  // "on a Clock, fires at TOLL 5" (the Render Charge) and "at CARCASS 3+, 1 Lytic damage per
  // Cycle" (the slough patches) both hang the damage on a Clock value. "visible after CARCASS 1"
  // is a clue, not a price, so it is deliberately not matched.
  const gate = text.match(/\bat\s+([A-Z]{3,})\s+(\d+)\s*\+?/);
  return {
    text,
    none: !text || /^\s*none\b/i.test(text),
    trigger: tr ? tr[1].trim() : '',
    amount: eff ? Number(eff[1]) : null,
    type: eff ? eff[2] : '',
    // A standing patch: the page says it hurts every Cycle, so it is not a one-off detonation.
    standing: PER_CYCLE.test(text),
    // An area hazard pays every body in one firing ("1 band shift to all in the chamber"), so the
    // Director never has to call it once per organism. Only the page's own words make it area.
    area: /\ball (?:in|around) the chamber\b|\bthe whole (?:chamber|field|carcass)\b|\bto all\b|\beveryone in it\b|\bthe carcass ends\b/i.test(text),
    // A Clock-gated hazard may not go off before the Clock reaches the printed segment.
    clockGate: gate ? { clock: gate[1].toUpperCase(), at: Number(gate[2]) } : null,
    // Conditions the same note prices alongside the damage — the Toll-Vent prints "Effect: 6
    // Kinetic, Jostled, 1 band shift to all in the chamber", so Jostled is the chamber's too.
    // Cut at "Counter:" so the page's advice ("Brace and ride it") cannot read as a price.
    conditions: Object.keys(R.CONDITIONS).filter((n) => new RegExp(`\\b${n}\\b`, 'i').test(String(text).split(/\bCounter:/i)[0])),
    // And the same clause throws people: "1 band shift to all in the chamber", "20 Kinetic, 2-band
    // shift". A bare "a band shift" is one step. The Engine moves everyone outward from the blast
    // (see shiftAllBands); a clause that names a direction ("toward the breach") is not this one.
    bands: (() => {
      const clause = String(text).split(/\bCounter:/i)[0];
      const n = clause.match(/(\d+)[\s-]band shift/i);
      if (n) return Math.max(1, Math.trunc(Number(n[1])));
      return /\bband shift\b/i.test(clause) && !/toward|inward/i.test(clause) ? 1 : 0;
    })(),
  };
}

// Some models send a list as JSON text: read it if it parses, otherwise ignore it.
function listOf(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') { try { const p = JSON.parse(v.replace(/:\s*\+(\d)/g, ': $1')); return Array.isArray(p) ? p : []; } catch (e) { return []; } }
  return [];
}

function findCre(s, ref) {
  const k = lower(ref);
  const list = Object.values(s.creatures).filter((c) => c.siteId === s.scene.siteId);
  return list.find((c) => c.cid === k) || list.find((c) => lower(c.name) === k) || list.find((c) => k && lower(c.name).startsWith(k)) || null;
}
// The refusal names what is actually here, so the model never has to say where it read the list.
// (13 Nov gate, run 1: the Director told the table "Next briefing will carry the Soft Field" - the
// vocabulary came out of our own strings, and echoing it is a leak.)
const whoIsHere = (s) => Object.values(s.organisms).filter((o) => o.playerId).map((o) => `${o.id} (${o.name})`).join(', ');
const whatIsHere = (s) => Object.values(s.creatures).filter((c) => c.siteId === s.scene.siteId).map((c) => c.cid).join(', ');
const noOrg = (ref, s) => ({ refused: `No organism called "${ref}" is in play. Here: ${whoIsHere(s) || 'nobody has claimed a body yet'}.` });
// A refusal for acting out of turn says whose turn it is, so the next call is the right one.
const withTurn = (T, no) => {
  if (!T.state.fight || !/\bturn\b/i.test(String(no))) return no;
  return `${no} Acting now: ${T.fightBrief().acting_now}.`;
};
// Acting out of turn changes nothing: it is a note that says who is up, not a rule broken.
const outOfTurn = (T, no, c) => (T.state.fight && /\bnot .*\bturn\b/i.test(String(no))
  ? { note: `${c.name} has no turn right now, so nothing changed. Acting now: ${T.fightBrief().acting_now}.`, ...T.fightBrief() }
  // Out of Pulse Points for it (First Carve bench, 28 Nov: a Strike at 2 PP with 1 left): its turn is spent. A note.
  : /costs? \d+ PP and .+ has \d+/i.test(String(no))
    ? { note: `Nothing changed: ${no} Its Pulse Points are spent: end its turn.`, ...(T.state.fight ? T.fightBrief() : {}) }
    : { refused: withTurn(T, no) });
// The organism an away-player tool acts for. Only a directed organism is the Director's to play.
const awayOrg = (T, ref) => {
  const o = findOrg(T.state, ref);
  if (!o) return noOrg(ref, T.state);
  if (!directed(o)) return { note: `${o.name} is not away, so they act for themselves. Nothing changed. Put the question to them.`, ...(T.state.fight ? T.fightBrief() : {}) };
  return { o };
};
const noCre = (ref, s) => ({ refused: `No creature called "${ref}" is in this scene. Here: ${whatIsHere(s) || 'nothing has been brought in at this site'}.` });

function lastRoll(s) {
  const r = s.rolls[s.rolls.length - 1];
  if (!r) return null;
  const out = { who: r.who, what: r.label, dice: r.dice, total: r.total, against: r.at, success: r.success, overflow: r.overflow, runaway: r.runaway };
  if (r.damage != null) out.damage = r.damage;
  if (r.segments != null) out.segments_removed = r.segments;
  if (r.notes && r.notes.length) out.notes = r.notes;
  return out;
}

// The Long Swallow 6.4: the Tolerance Threshold from the Host's mood.
export function toleranceAT(state, scenario, sponsored) {
  const tol = (scenario.rules || {}).tolerance;
  if (!tol) return null;
  const w = worldNow(state, scenario);
  if (w.toleranceAT) return w.toleranceAT; // Wary or worse: 18, sponsored or not
  return sponsored ? tol.sponsored : tol.base;
}
export function goodwillName(state, scenario) {
  const c = state.clocks.GOODWILL;
  const def = (scenario.clocks || []).find((x) => x.id === 'GOODWILL');
  return c && def ? def.stages[c.filled] : '';
}

// ---- the tools ---------------------------------------------------------------
export const TOOLS = [
  {
    name: 'ask_for_roll',
    description: 'Ask one organism to roll (or pass on its Baseline). Use for anything uncertain an organism attempts, once its player has said what it tries (\"I probe the wound lip\"), or when a hazard forces it: when you set a scene or a body has just moved, ask what it does and wait, with no roll yet. The story tells the table what the roll is for. The player rolls on their own screen; the result comes back to you on the turn after. End your turn after calling this.',
    parameters: obj({
      organism: S('Organism id, for example "wall".'),
      baseline: S('Which Baseline.', { enum: R.BASELINES }),
      pathway: S('Which Pathway, or leave out for Baseline only.', { enum: R.PATHWAYS }),
      threshold: I('The Activation Threshold: 8, 12, 16 or 20 from the ladder, or a number the page prints here.'),
      what_for: S('A few words the player will see, for example "Cross the wound lip".'),
      modifiers: { type: 'array', description: 'Dice added or removed by circumstance: an item of kit or an ally +1, good position +1, wrong tonic -1 or -2, cover -2.', items: obj({ label: S('Why.'), dice: I('Dice to add (positive) or remove (negative).') }, ['label', 'dice']) },
      unhurried: B('True when the attempt is unopposed and unhurried: the Homeostatic Baseline is compared first, and it may need no roll at all.'),
      facing: S('Who the organism is dealing with, when the Vector pays a standing in dice (The Ninth Shift\'s BADGE: "hegemony", "court", "row" or "other"); those dice are added for you.'),
      sponsored: B('A Tolerance contest where the Cohort is sponsored or carries a valid token (The Long Swallow: AT 10).'),
    }, ['organism', 'baseline', 'threshold', 'what_for']),
    run(a, T) {
      // No organism named (bench 20 Nov, 6 times in 6 runs): the roll belongs to whoever just spoke.
      let who = a.organism;
      if (!who) {
        const said = [...(T.state.story || [])].reverse().find((e) => e.kind === 'say' && e.orgId);
        if (said) who = said.orgId;
        else return { note: `Nothing asked: say which organism rolls (organism: ${Object.values(T.state.organisms).filter((x) => x.playerId).map((x) => `${x.id} (${x.name})`).join(', ')}).` };
      }
      const o = findOrg(T.state, who);
      if (!o) return noOrg(who, T.state);
      let at = Math.trunc(Number(a.threshold));
      if (!(at >= 8 && at <= 28)) return { refused: 'A Threshold is between 8 and 28: use the ladder (8, 12, 16, 20) or a number the page prints here.' };
      // In a Pulse War a Strike is rolled by the table on the player's own turn; asking for it as a check
      // gives a free extra throw (bench 15 Nov: "Flail the Protease Warden" asked of a player whose turn it was not).
      if (T.state.fight && /\b(?:flail|strike|swing|stab|slash|attack|lunge|thrust|hack|cleave|claw at|drive the (?:dagger|blade))\b/i.test(String(a.what_for))) {
        return { note: `A Strike in a Pulse War is not a check you ask for: the player Strikes on their own turn, and the table rolls it. Nothing changed. Acting now: ${T.fightBrief().acting_now}. Put the question to them.`, ...T.fightBrief() };
      }
      if (T.state.requests.some((q) => q.actor.kind === 'org' && q.actor.id === o.id)) return { note: `Nothing asked: ${o.name} already has a roll waiting. Wait for it.` };
      // The Long Swallow 6.4: a Tolerance contest's Threshold is printed and the Engine knows the mood.
      const tol = ((T.scenario.rules || {}).tolerance);
      if (tol && /\b(tolerance|sentinel|challenge|antigen|chemically correct|read as (?:own|self))\b/i.test(String(a.what_for))) {
        const want = toleranceAT(T.state, T.scenario, truthy(a.sponsored));
        // The Engine knows the printed Threshold, so it uses it (bench 20 Nov: asked at 12, the page said 14).
        if (at !== want) { a.__tolNote = `The Threshold is the printed one, AT ${want} (${truthy(a.sponsored) ? 'sponsored' : `GOODWILL ${goodwillName(T.state, T.scenario)}`}), not ${at}.`; at = want; }
      }
      const mods = listOf(a.modifiers);
      const bd = (T.scenario.rules || {}).badgeDice;
      const badge = T.state.clocks.BADGE;
      if (bd && badge && bd.against.includes(String(a.facing || '').toLowerCase())) {
        // Bench 17 Nov (Ninth Shift 7): the Director added "BADGE 0, Kin of the Row −1" itself and the
        // Engine added it again. BADGE is paid here, once.
        for (let i = mods.length - 1; i >= 0; i--) if (/badge|kin of the row|contractor|nine-badges/i.test(String(mods[i].label || ''))) mods.splice(i, 1);
        const dice = bd.dice[badge.filled] || 0;
        if (dice) mods.push({ label: `BADGE ${badge.filled}, ${bd.reads[badge.filled]}`, dice });
      }
      const before = T.state.rolls.length;
      const no = T.do({ type: 'request.check', organismId: o.id, baseline: a.baseline, pathway: a.pathway || '', at, label: a.what_for, mods, unhurried: a.unhurried === true || String(a.unhurried).toLowerCase() === 'true' });
      if (no) return { refused: no };
      if (T.state.rolls.length > before) return { no_roll_needed: true, note: `Unhurried, and ${o.name}'s Homeostatic Baseline meets ${at}. It simply succeeds. There is no Overflow.` };
      const q = T.state.requests[T.state.requests.length - 1];
      // An away player's organism is directed: the table rolls its dice in the open, now.
      if (directed(o)) {
        const no2 = T.do({ type: 'roll', requestId: q.id });
        if (no2) return { refused: no2 };
        return { ...lastRoll(T.state), note: `${o.name} is away, so the Director played this roll. Narrate the result, then go on.` };
      }
      return { waiting_for: o.name, dice: q.pool.dice, threshold: at, chance_percent: Math.round((q.chance || 0) * 100), note: `${a.__tolNote ? `${a.__tolNote} ` : ''}${a.organism ? '' : `It is ${o.name}'s roll (they spoke last). `}Tell the player what the roll is for, then end your turn.` };
    },
  },
  {
    name: 'open_roll',
    description: 'Roll dice in the open for a non-player (not an attack). For example a drone opening the wound lip.',
    parameters: obj({ who: S('Who is rolling.'), dice: I('How many dice.'), threshold: I('The Threshold, if there is one.'), what_for: S('A few words.') }, ['who', 'dice', 'what_for']),
    run(a, T) {
      const no = T.do({ type: 'creature.roll', who: a.who, n: a.dice, at: a.threshold == null ? '' : a.threshold, label: a.what_for });
      return no ? { refused: no } : lastRoll(T.state);
    },
  },
  {
    name: 'bring_creatures',
    description: 'Bring creatures printed for the current site into the scene. Only this site\'s printed creatures are allowed.',
    parameters: obj({ block: S('The block id the page prints for this site, for example "gnaw-swarm".'), count: I('How many.'), band: S('How far from the Cohort.', { enum: BAND_IDS }) }, ['block', 'count']),
    run(a, T) {
      const site = T.site();
      const printed = (site.encounter || []).find((e) => e.blockId === lower(a.block));
      if (!printed) return { refused: `"${a.block}" is not printed for ${site.name}. Printed here: ${(site.encounter || []).map((e) => `${e.count} ${e.blockId}`).join(', ') || 'nothing'}.` };
      const have = Object.values(T.state.creatures).filter((c) => c.siteId === site.id && c.blockId === printed.blockId).length;
      let count = Math.trunc(Number(a.count) || 1);
      if (count < 1) return { refused: 'Bring at least one.' };
      // Asking for what is already here changes nothing: say so, do not count it as an error.
      if (have >= printed.count) return { note: `All ${printed.count} printed here ${printed.count === 1 ? 'is' : 'are'} already in the scene. Nothing more to bring.` };
      if (have + count > printed.count) count = printed.count - have;
      const ids = new Set(Object.keys(T.state.creatures));
      const no = T.do({ type: 'creature.add', creatures: [{ blockId: printed.blockId, count, band: BAND_IDS.includes(a.band) ? a.band : 'near' }] });
      if (no) return { refused: no };
      return { arrived: Object.values(T.state.creatures).filter((c) => !ids.has(c.cid)).map((c) => ({ id: c.cid, name: c.name, band: c.band })) };
    },
  },
  {
    name: 'invent_encounter',
    description: 'Only when AD-LIB IS ON (the host has chosen it): bring creatures the page does not print here, from the Bestiary, because the story calls for them. One invented encounter a site, at most three bodies, no tougher than what this site prints. Say why they are here in a sentence the players could hear; it is written into the table\'s memory as canon. Use it rarely: the printed encounters come first.',
    parameters: obj({ block: S('A Bestiary block id, for example "drifter-shoal".'), count: I('How many (1 to 3).'), band: S('How far from the Cohort.', { enum: BAND_IDS }), why: S('Why they are here, in the fiction.'), seed: S('The id of the host\'s story seed this encounter comes from, when it does.') }, ['block', 'count', 'why']),
    run(a, T) {
      const ids = new Set(Object.keys(T.state.creatures));
      const no = T.do({ type: 'creature.adlib', blockId: lower(a.block), count: a.count, band: a.band, why: a.why, seedId: a.seed || undefined });
      if (no) return { refused: no };
      return { arrived: Object.values(T.state.creatures).filter((c) => !ids.has(c.cid)).map((c) => ({ id: c.cid, name: c.name, band: c.band })) };
    },
  },
  {
    name: 'start_pulse_war',
    description: 'Begin a Pulse War with the creatures in the scene. Frequency is rolled for everyone and the first turn begins.',
    parameters: obj({}),
    run(a, T) {
      const no = T.do({ type: 'fight.start' });
      if (no) return { refused: no };
      return T.fightBrief();
    },
  },
  {
    name: 'end_pulse_war',
    description: 'End the Pulse War: one side can no longer fight, has fled, has yielded, or has what it wanted.',
    parameters: obj({}),
    run(a, T) {
      if (!T.state.fight) return { note: 'There is no Pulse War running, so there is nothing to end.' };
      const up = Object.values(T.state.creatures).filter((c) => c.siteId === T.state.scene.siteId && !c.down && !c.stoodDown);
      if (up.length) {
        return { note: `The Pulse War is still running: ${up.map((c) => c.name).join(', ')} ${up.length > 1 ? 'are' : 'is'} up and fighting. Nothing changed. If ${up.length > 1 ? 'they have' : 'it has'} yielded or fled, call creature_stand_down for each with the reason, then end the war; otherwise play the next turn.`, ...T.fightBrief() };
      }
      const no = T.do({ type: 'fight.end' });
      return no ? { refused: no } : { ended: true };
    },
  },
  {
    name: 'creature_move',
    description: 'On a creature\'s turn: it Drifts to a new band (1 Pulse Point).',
    parameters: obj({ creature: S('Creature id in this scene.'), band: S('Where it ends up, measured from the Cohort.', { enum: BAND_IDS }) }, ['creature', 'band']),
    run(a, T) {
      const c = findCre(T.state, a.creature);
      if (!c) return noCre(a.creature, T.state);
      const no = T.do({ type: 'creature.act', cid: c.cid, what: 'Drift', cost: 1, band: a.band });
      if (/costs \d+ PP and .* has \d+/i.test(String(no))) return { note: `${c.name} has no Pulse Points left, so it cannot Drift this turn. Nothing changed. End its turn with end_creature_turn.`, ...T.fightBrief() };
      return no ? outOfTurn(T, no, c) : { moved: c.name, band: (T.state.creatures[c.cid] || {}).band || a.band, pulse_points_left: T.pp('cre', c.cid) }; // the band as the map has it
    },
  },
  {
    name: 'creature_strike',
    description: 'On a creature\'s turn: it attacks one organism. Its dice are rolled in the open and any damage lands at once. If the target holds a Reserve, the roll waits for their reaction and you must end your turn.',
    parameters: obj({ creature: S('Creature id in this scene.'), target: S('Organism id.') }, ['creature', 'target']),
    run(a, T) {
      const c = findCre(T.state, a.creature);
      if (!c) return noCre(a.creature, T.state);
      const o = findOrg(T.state, a.target);
      if (!o) return noOrg(a.target, T.state);
      if (c.band === 'far' || c.band === 'loose') return { note: `${c.name} is at ${c.band}, so it cannot strike yet. Nothing changed. Drift it closer with creature_move first (it needs the Pulse Points), or end its turn with end_creature_turn.`, ...T.fightBrief() };
      const act = T.state.fight ? T.state.fight.actors[`cre:${c.cid}`] : null;
      // A swarm bites once per 2 Segments (CORE 4.13): the first Strike costs 2 PP, further bites in the allowance cost none.
      const cost = c.segments != null && act && act.strikes > 0 ? 0 : 2;
      const no = T.do({ type: 'creature.strike', cid: c.cid, targetId: o.id, cost });
      if (no) return outOfTurn(T, no, c);
      const q = T.state.requests[T.state.requests.length - 1];
      if (q.canReact) return { waiting: true, note: `${o.name} holds a Reserve and may Deflect or Brace before the dice fall. Say the strike is coming, and end your turn.` };
      const no2 = T.do({ type: 'roll', requestId: q.id });
      if (no2) return { refused: no2 };
      const r = lastRoll(T.state);
      const t = T.state.organisms[o.id];
      return { ...r, hit: r.success, target: t.name, target_mi: `${t.mi}/${t.miMax}`, target_dormant: t.dormant, pulse_points_left: T.pp('cre', c.cid) };
    },
  },
  {
    name: 'creature_special',
    description: 'On a creature\'s turn: it uses a printed Special or another printed action that is not a Strike or a Drift (for example Brace). This only spends its Pulse Points and records it; describe the effect from the block and use other tools for any damage or condition.',
    parameters: obj({ creature: S('Creature id.'), what: S('The printed name, for example "Brace" or "Swarm Over".'), cost: I('Its printed Pulse Point cost.') }, ['creature', 'what', 'cost']),
    run(a, T) {
      const c = findCre(T.state, a.creature);
      if (!c) return noCre(a.creature, T.state);
      const no = T.do({ type: 'creature.act', cid: c.cid, what: String(a.what || 'Special').slice(0, 40), cost: a.cost });
      return no ? outOfTurn(T, no, c) : { done: a.what, pulse_points_left: T.pp('cre', c.cid) };
    },
  },
  {
    name: 'creature_reserve',
    description: 'On a creature\'s turn: it holds 1 Pulse Point in Reserve. It then Deflects the next attack against it this Cycle (+4 to its Membrane Threshold). Open to Standards, Elites and swarm clusters. Say aloud that it is holding something back.',
    parameters: obj({ creature: S('Creature id.') }, ['creature']),
    run(a, T) {
      const c = findCre(T.state, a.creature);
      if (!c) return noCre(a.creature, T.state);
      const no = T.do({ type: 'creature.act', cid: c.cid, what: 'Reserve', cost: 1 });
      return no ? outOfTurn(T, no, c) : { holding_reserve: c.name, pulse_points_left: T.pp('cre', c.cid) };
    },
  },
  {
    name: 'organism_act',
    description: 'On the turn of an organism whose player is away (the Director plays it): it spends Pulse Points on one action. Only for an away player; a player acts for themselves. Drift needs a band. Then end its turn with organism_end_turn, or strike with organism_strike.',
    parameters: obj({
      organism: S('Organism id, for example "wall".'),
      action: S('Which action.', { enum: ['drift', 'vent', 'sense', 'synthesise', 'burst', 'reserve'] }),
      band: S('For Drift: where it ends up, measured from the Cohort.', { enum: BAND_IDS }),
      burst: S('For Burst: the name of a Burst this organism knows, for example "Enzyme Spit". It pays the printed ATP and PP, rolls in the open and lands at once.'),
      target: S('For a Burst aimed at a creature: the creature id.'),
      ally: S('For a Burst aimed at an organism (a heal or shield): its id. Leave out for itself.'),
      cost: I('Only for a Burst with no name: 3 to 5 Pulse Points.'),
    }, ['organism', 'action']),
    run(a, T) {
      const r = awayOrg(T, a.organism);
      if (r.o === undefined) return r;
      const o = r.o;
      if (a.action === 'burst' && a.burst) {
        const c = a.target ? findCre(T.state, a.target) : null;
        if (a.target && !c) return noCre(a.target, T.state);
        const no = T.do({ type: 'act', organismId: o.id, action: 'burst', burst: a.burst, targetId: c ? c.cid : undefined, allyId: a.ally || undefined });
        if (no) return outOfTurn(T, no, o);
        const q = T.state.requests[T.state.requests.length - 1];
        const no2 = T.do({ type: 'roll', requestId: q.id });
        if (no2) return { refused: no2 };
        return { ...lastRoll(T.state), who: o.name, burst: a.burst, pulse_points_left: T.pp('org', o.id) };
      }
      const act = a.action === 'drift' ? { type: 'act', organismId: o.id, action: 'drift', band: BAND_IDS.includes(a.band) ? a.band : undefined }
        : a.action === 'burst' ? { type: 'act', organismId: o.id, action: 'burst', cost: a.cost }
          : { type: 'act', organismId: o.id, action: a.action };
      const no = T.do(act);
      return no ? outOfTurn(T, no, o) : { done: a.action, name: o.name, pulse_points_left: T.pp('org', o.id), ...T.fightBrief() };
    },
  },
  {
    name: 'organism_strike',
    description: 'On the turn of an organism whose player is away: it attacks one creature in reach. Its dice are rolled in the open and any damage lands at once. If the creature holds a Reserve, the roll waits and you must end the turn.',
    parameters: obj({ organism: S('Organism id.'), target: S('Creature id in this scene.'), weapon: S('Apparatus id, or leave out for its first carried weapon.') }, ['organism', 'target']),
    run(a, T) {
      const r = awayOrg(T, a.organism);
      if (r.o === undefined) return r;
      const o = r.o;
      const c = findCre(T.state, a.target);
      if (!c) return noCre(a.target, T.state);
      const no = T.do({ type: 'strike', organismId: o.id, targetId: c.cid, weaponId: a.weapon || undefined });
      if (no) return outOfTurn(T, no, o);
      const q = T.state.requests[T.state.requests.length - 1];
      if (q.canReact) return { waiting: true, note: `${c.name} holds a Reserve and may Deflect before the dice fall. Say the strike is coming, and end the turn.` };
      const no2 = T.do({ type: 'roll', requestId: q.id });
      if (no2) return { refused: no2 };
      return { ...lastRoll(T.state), who: o.name, target: c.name, pulse_points_left: T.pp('org', o.id) };
    },
  },
  {
    name: 'organism_end_turn',
    description: 'End the turn of an away organism: it passes to whoever acts next, and you are told who.',
    parameters: obj({ organism: S('Organism id.') }, ['organism']),
    run(a, T) {
      const r = awayOrg(T, a.organism);
      if (r.o === undefined) return r;
      const no = T.do({ type: 'turn.end', organismId: r.o.id });
      return no ? outOfTurn(T, no, r.o) : T.fightBrief();
    },
  },
  {
    name: 'creature_stand_down',
    description: 'A creature leaves the fight without being destroyed: it has yielded, it has fled, it has what it wanted, or it was never fighting (a clerk honouring a filed oath). Standing down ends its turn at once (do not call end_creature_turn for it); it takes no more turns and no longer keeps the Pulse War open. If a player strikes it afterwards it rejoins the fight. Never use this for a creature that is still attacking.',
    parameters: obj({ creature: S('Creature id in this scene.'), why: S('Why it stands down, in a few words the players can hear.') }, ['creature', 'why']),
    run(a, T) {
      const c = findCre(T.state, a.creature);
      if (!c) return noCre(a.creature, T.state);
      // Saying it twice is not a rule break: the body is already out of the fight. The 13 Nov
      // afternoon gate's run 2 took a refusal for restating a swarm it had already stood down, which
      // only taught the model to argue with it. Told as a note, with the state it is in.
      if (c.stoodDown) return { stood_down: c.name, note: `${c.name} is already stood down (${c.stoodDown.why || 'it is not fighting'}): nothing changed. It rejoins only if a player strikes it.` };
      const no = T.do({ type: 'creature.standDown', cid: c.cid, why: a.why });
      return no ? { refused: no } : { stood_down: c.name, ...(T.state.fight ? T.fightBrief() : {}) };
    },
  },
  {
    name: 'end_creature_turn',
    description: 'End a creature\'s turn: it passes to whoever acts next, and you are told who.',
    parameters: obj({ creature: S('Creature id.') }, ['creature']),
    run(a, T) {
      const c = findCre(T.state, a.creature);
      // An id that names no creature (a player, an organism, a body part) has no creature turn to end: a note, not a refusal.
      if (!c) return { note: `"${a.creature}" is not a creature, so there is no creature turn to end. A player ends their own turn. Creatures here: ${whatIsHere(T.state) || 'none'}. Nothing changed.`, ...(T.state.fight ? T.fightBrief() : {}) };
      // A creature that is down or has stood down has no turn to end: say so without a refusal.
      if (T.state.fight && (c.down || c.stoodDown)) return { note: `${c.name} is out of the fight and has no turn to end.`, ...T.fightBrief() };
      // Ending a turn it is not taking is a no-op, not a rule break: say who is up instead.
      const act = T.state.fight && T.state.fight.actors[`cre:${c.cid}`];
      if (act && act.status !== 'acting' && act.status !== 'holding') return { note: `${c.name} is not acting, so it has no turn to end. Nothing changed.`, ...T.fightBrief() };
      const no = T.do({ type: 'turn.end', cid: c.cid });
      return no ? outOfTurn(T, no, c) : T.fightBrief();
    },
  },
  {
    name: 'hazard_damage',
    description: 'A printed hazard hurts an organism. Soak applies. Use the damage the page prints here, never your own number: only the hazard this site prints, at the number and the damage type it prints. A creature\'s own attack, sting or trailing field is not a hazard - that belongs to the creature, on its own turn, inside a Pulse War. A hazard goes off only on its printed trigger or as the Cost of a FAILED roll: never after a roll that landed. It goes off once per Cycle inside a Pulse War, and once per scene outside one (CORE 8.1): ground the page prices "per Cycle" may go off again each Cycle, a detonation may not. Where the page prices the hazard for the whole chamber, one call pays every body at the site: never call it once per organism. Say in `trigger` what set it off: the words from the site\'s printed Trigger line, or "failed roll" when it is the Cost of the throw that just failed.',
    parameters: obj({ organism: S('Organism id.'), amount: I('Printed damage.'), type: S('Damage type, for example Kinetic or Lytic.'), trigger: S('What set the hazard off: the words printed in the site\'s Trigger line (for example "a Strike"), or "failed roll" when this is the Cost of the roll that just failed.'), why: S('What caused it, in a line the players can hear.') }, ['organism', 'amount', 'trigger', 'why']),
    run(a, T) {
      const o = findOrg(T.state, a.organism);
      if (!o) return noOrg(a.organism, T.state);
      {
        // v3 bench 16 Nov: Osk fell into the haze and the damage was charged to Ilm. A bystander has no
        // sheet: what happens to them is told, never paid by a player's organism.
        const k = ((T.scenario.kit || {}).sites || {})[T.site().id];
        const why = String(a.why || '');
        const mine = [o.name, o.hand].some((n) => n && why.toLowerCase().includes(String(n).split(/\s+/).pop().toLowerCase())) || why.toLowerCase().includes(String(o.name).split(/\s+/)[0].toLowerCase());
        const other = (k ? k.people : []).map((p) => (p.name.match(/[A-Z][a-z]+(?:-[A-Z][a-z]+)?/g) || []).pop()).filter((n) => n && new RegExp(`\\b${n}\\b`).test(why));
        if (other.length && !mine) return { refused: `That harm is ${other[0]}'s, not ${o.name}'s. A bystander has no sheet: describe what happens to them in words, and call hazard_damage only for an organism who is in the hazard themselves.` };
      }
      const amount = Math.trunc(Number(a.amount));
      if (!(amount >= 1 && amount <= 20)) return { refused: 'Hazard damage is between 1 and 20: use the printed number.' };
      // The Engine keeps the hazard to what the page prints: the Trigger and Effect clauses are
      // written in every site's Hazard note, so the Director cannot invent either. (Bench 12 Nov:
      // hazards are the one place the Engine was letting an unprinted ruling through.)
      const spec = hazardSpec(T.site());
      if (spec.none) return { refused: `No hazard is printed for ${T.site().name}. Nothing here hurts an organism on its own.` };
      // No number printed (Long Swallow bench, 28 Nov: three crushes in the Churn): nothing to pay. A note; narrate it without MI lost.
      if (spec.amount == null) return { note: `Nothing changed: the Hazard note for ${T.site().name} prints no damage number, so nothing here costs an organism MI. Narrate it without harm. It reads: "${spec.text}"` };
      // The Churn's fill is the Engine's own (it pays the surge when the CHURN Clock fills): a call for it
      // is nothing to do, not a broken rule (Long Swallow bench, 21 Nov).
      // Bench 27 Nov: trigger "the fill" with "the Churn's squeeze" in the why, at the Nine-Cycle Churn.
      if ((/\bchurn\b[^.]{0,20}\bfill|\bfill\b[^.]{0,20}\bchurn\b|\bsurge\b/i.test(`${a.trigger} ${a.why}`) || /^(?:the )?fill$/i.test(String(a.trigger || '').trim())) && T.state.clocks.CHURN) return { note: `Nothing paid: the Churn's fill is paid by the Engine itself when the CHURN Clock fills (it stands at ${T.state.clocks.CHURN.filled} of ${T.state.clocks.CHURN.segments}). Describe the water building, nothing more.` };
      if (amount !== spec.amount) return { refused: `The hazard printed for ${T.site().name} does ${spec.amount}${spec.type ? ` ${spec.type}` : ''}, not ${amount}. It reads: "${spec.text}"` };
      // A hazard the page hangs on a Clock cannot go off early: "fires at TOLL 5" is a rule, not
      // a suggestion, and the Render Charge is the whole carcass ending.
      if (spec.clockGate) {
        const c = T.state.clocks[spec.clockGate.clock];
        if (c && c.filled < spec.clockGate.at) return { note: `Nothing paid: at ${T.site().name} the page fires this hazard at ${spec.clockGate.clock} ${spec.clockGate.at}, and ${c.name} is at ${c.filled}. It has not triggered yet: the danger is there to see, not to feel.` };
      }
      // "The carcass ends" is a one-time detonation, then a chase: once it has fired there is no second
      // blast, only the race out (bench 15 Nov: it went off in four Cycles running and killed the table).
      if (/\bthe carcass ends\b/i.test(spec.text) && (T.state.hazards || {})[T.site().id]) {
        return { note: `The ${T.site().name} hazard has already gone off, and the page prints it as a single ending, not a repeating blast. Nothing changed. Narrate the race out through the exit and put the cost on throws (ask_for_roll), never a second detonation.` };
      }
      const trig = lower(a.trigger);
      if (!trig) return { refused: `Name what set the hazard off: "failed roll", or the words printed in the Trigger line here (${spec.trigger || 'this site prints no Trigger clause: it runs on its own notes or a Clock'}).` };
      if (trig === 'failed roll' || trig === 'failed-roll') {
        const last = T.state.rolls[T.state.rolls.length - 1];
        if (!last) return { refused: 'There is no roll for this to be the cost of.' };
        if (last.success) return { refused: `${last.who}'s throw succeeded (${last.total} against ${last.at}), so a hazard is not its price. The printed trigger here is: ${spec.trigger || 'the page prints no Trigger clause here'}.` };
      } else if (spec.trigger) {
        const words = trig.split(/[^a-z0-9]+/).filter((w) => w.length > 3);
        const miss = words.filter((w) => !lower(spec.trigger).includes(w));
        if (miss.length) return { refused: `"${a.trigger}" is not a printed trigger for the hazard at ${T.site().name}. The page prints: ${spec.trigger}.` };
      }
      // The Engine keeps when it may go off again, and who the page pays, so the Director is told
      // what it just spent rather than trying the same detonation once per body.
      const f = T.state.fight;
      const no = T.do({ type: 'hazard', siteId: T.site().id, area: spec.area === true, target: { kind: 'org', id: o.id }, amount, dtype: a.type || '', conditions: spec.conditions, bands: spec.bands, why: a.why });
      if (spec.area && /already gone off in/.test(String(no))) {
        const paidAlready = Object.values(T.state.organisms).filter((x) => x.playerId).map((x) => `${x.name} MI ${x.mi}/${x.miMax}`);
        return { note: `The area hazard at ${T.site().name} already hurt every body at the site, once, with one call (once per Cycle in a Pulse War, once per scene outside one). Nothing changed. Narrate it from here.`, also_paid: paidAlready };
      }
      if (no) return { refused: `${no}${spec.area ? ' That hazard is an area one: one call pays every body at the site, so it cannot go off again for the next one.' : ''}` };
      const t = T.state.organisms[o.id];
      const paid = spec.area ? Object.values(T.state.organisms).filter((x) => x.playerId).map((x) => `${x.name} MI ${x.mi}/${x.miMax}`) : [];
      return {
        organism: t.name, mi: `${t.mi}/${t.miMax}`, dormant: t.dormant,
        ...(paid.length ? { also_paid: paid } : {}),
        // What the same Effect clause prices besides damage: the Engine put it on them.
        ...(spec.conditions.length ? { also_set: spec.conditions.map((n) => `${n} on ${spec.area ? 'every body at the site' : 'it'}, from the printed Effect clause`) } : {}),
        ...(spec.bands ? { also_shifted: `${spec.bands} band${spec.bands > 1 ? 's' : ''} outward for every body at the site, from the same clause — never call a band shift yourself` } : {}),
        spent: f ? `this hazard is spent until Cycle ${f.cycle + 1}` : 'this hazard is spent until the scene changes',
      };
    },
  },
  {
    name: 'set_condition',
    description: 'Put a printed condition on an organism or a creature, or take it off. Where the page prices the condition for the whole chamber ("Jostled ... to all in the chamber"), set all_bodies: one call covers every body the Cohort has here, so never call it once per organism.',
    parameters: obj({ target: S('Organism id or creature id. Name the one the effect started on; when all_bodies is true every body the Cohort has here is covered.'), condition: S('The condition.', { enum: Object.keys(R.CONDITIONS) }), on: B('True to apply, false to remove.'), all_bodies: B('True when the page prices this condition for every body at the site, not for one of them.') }, ['target', 'condition', 'on']),
    run(a, T) {
      // An area condition is the page's, so the Engine pays the chamber once. HANDOFF's open
      // item 6: after the gas pocket went off, Jostled had to be applied one body at a time -
      // four calls for the one price the Effect clause writes as one.
      if (a.all_bodies === true) {
        const no = T.do({ type: 'condition', area: true, name: a.condition, on: a.on !== false });
        if (no) return { refused: no };
        const carrying = a.on !== false;
        const bodies = Object.values(T.state.organisms).filter((x) => x.playerId)
          .map((x) => `${x.name}: ${carrying ? (x.conditions.some((c) => c.name === a.condition) ? a.condition : `not ${a.condition}`) : (x.conditions.some((c) => c.name === a.condition) ? `still ${a.condition}` : 'clear')}`);
        return bodies.length ? { done: true, area: true, bodies } : { done: true, note: 'No Cohort body is here, so the condition landed on no one.' };
      }
      const o = findOrg(T.state, a.target);
      const c = o ? null : findCre(T.state, a.target);
      if (!o && !c) return { refused: `Nothing called "${a.target}" is here. If the page prices this for the whole chamber, set all_bodies instead of naming bodies one at a time.` };
      const no = T.do({ type: 'condition', target: o ? { kind: 'org', id: o.id } : { kind: 'cre', id: c.cid }, name: a.condition, on: a.on !== false });
      return no ? { refused: no } : { done: true };
    },
  },
  {
    name: 'open_panel',
    description: 'The Cohort opens a new panel at this site: a hit or a throw cracks one loose and the oxygen gets in. The site pays for that itself (CARCASS +1, 3.1), so never spend your one Clock advance on a panel. Call it at the moment a panel comes open, not for one merely mentioned. If a cut at this site has already paid for a panel in this scene it answers that the price is already in.',
    parameters: obj({ what: S('What was opened, in a few words the players can hear, for example "a hanging lipid panel".') }, ['what']),
    run(a, T) {
      const pc = [].concat(((T.scenario.rules || {}).clockTriggers || {}).panelOpens || [])[0];
      if (!pc || !T.state.clocks[pc]) return { refused: 'No panel opens in this Vector: there is nothing of that kind to cut here.' };
      const before = T.state.clocks[pc] || {};
      const already = before.panelScene === (T.state.sceneNo || 1);
      const no = T.do({ type: 'panel.open', what: a.what });
      if (no) return { refused: no };
      const c = T.state.clocks[pc] || {};
      return already
        ? { already_paid: true, clock: `${c.name} ${c.filled}/${c.segments}`, note: `The site has already paid for opening a panel in this scene (${c.name} ${c.filled}/${c.segments}): nothing further is owed, and do not spend your own advance on it.` }
        : { panel_opened: String(a.what || 'a panel'), clock: `${c.name} ${c.filled}/${c.segments}` };
    },
  },
  {
    name: 'move_clock',
    description: 'Advance or rewind one of the Clocks on the table by one segment, for a reason the page prints. Never because a roll failed. Each Clock may advance at most once per session. The Vector pays the triggers it prints itself (opening a panel, cutting a body down, leaving a body uncut, a Pulse War in the open, an Oath kept before a witness), so never spend your one advance on a Clock that has already moved.',
    parameters: obj({ clock: S('Which Clock, by its name on the table (for The First Carve: CARCASS, TOLL or HUNGER).'), change: I('+1 to advance, -1 to rewind (0 with stop).'), why: S('The reason, said to the table.'), stop: B('Only when the fiction stops a Clock outright (the Churn\'s pump jammed): true stops it, false starts it again. Use change 0.') }, ['clock', 'change', 'why']),
    run(a, T) {
      if (a.stop === true || a.stop === false || a.stop === 'true' || a.stop === 'false') {
        if (!T.state.clocks[a.clock]) return { refused: `No Clock called ${a.clock}.` };
        const no = T.do({ type: 'clock', id: a.clock, stop: a.stop === true || a.stop === 'true', why: a.why, by: 'ai' });
        if (no) return { refused: no };
        const c = T.state.clocks[a.clock];
        return { clock: c.name, stopped: !!c.stopped };
      }
      let d = Math.trunc(Number(a.change));
      // A Clock moved by several at once (Long Swallow bench, 28 Nov: CHURN +4): it moves one segment, as the rules say.
      const many = Math.abs(d) > 1;
      if (many) d = Math.sign(d);
      if (d !== 1 && d !== -1) return { refused: 'A Clock moves one segment at a time: +1 or -1.' };
      // Your one advance is spent: that is a note, not a rule break, and it must not be narrated as a move.
      if (!T.state.clocks[a.clock]) return { refused: `No Clock called ${a.clock}. This Vector has: ${Object.keys(T.state.clocks).join(', ')}.` };
      const was = T.state.clocks[a.clock];
      if (was && d > 0 && was.aiAdvanced) return { clock: was.name, now: `${was.filled}/${was.segments}`, note: `${was.name} has already taken your one advance this session. Nothing moved: do not name it as moving, and do not try it again.` };
      // TOLL at 3 or more is barred to the Director: the Engine pays TOLL for noise itself, and a discretionary
      // advance here can tip the Render Charge before the party reaches the Gut Stone scene.
      const barAt = ((T.scenario.rules || {}).directorAdvanceBar || {})[a.clock];
      if (was && barAt != null && d > 0 && was.filled >= barAt) return { clock: was.name, now: `${was.filled}/${was.segments}`, note: `${was.name} is at ${was.filled}/${was.segments}. You may not advance it yourself from here; the Engine pays it when the table is loud. Nothing moved: do not name it as moving, and do not try it again.` };
      const no = T.do({ type: 'clock', id: a.clock, delta: d, why: a.why, by: 'ai' });
      if (no) return { refused: no };
      const c = T.state.clocks[a.clock];
      return { clock: c.name, now: `${c.filled}/${c.segments}`, ...(many ? { note: `A Clock moves one segment at a time, so ${c.name} moved ${d > 0 ? 'on' : 'back'} one, not ${Math.abs(Math.trunc(Number(a.change)))}. Narrate one segment.` } : {}) };
    },
  },
  {
    name: 'end_beat',
    description: 'A working day (a Beat) ends. Only in a Vector that counts days: this moves the Clocks a day pays, and issues anything dated to that Beat, so never move those Clocks yourself for the passing of time. Call it once when the table has spent a day, and say aloud what it moved.',
    parameters: obj({ why: S('What filled the day, in a few words the players can hear.') }, ['why']),
    run(a, T) {
      const before = JSON.stringify(Object.values(T.state.clocks).map((c) => c.filled));
      const no = T.do({ type: 'beat', why: a.why });
      if (no) return { refused: no };
      const now = Object.values(T.state.clocks).map((c) => `${c.name} ${c.filled}/${c.segments}`).join(' · ');
      return { beat: T.state.beat, clocks: now, moved: before !== JSON.stringify(Object.values(T.state.clocks).map((c) => c.filled)) };
    },
  },
  {
    name: 'salt',
    description: 'The Cohort salts a panel or a wound (salt is refrigeration here: 10 S of salt per 2 Drifts, paid by the organism you name, or free when it is salt they found). Salting a panel turns CARCASS back one, salting a wound turns HUNGER back one, once a scene each. Only when a player says they do it.',
    parameters: obj({ what: { type: 'string', enum: ['panel', 'wound'], description: 'A panel (CARCASS) or a wound (HUNGER).' }, drifts: I('How many Drifts are salted (2 or more).'), organism: S('Who pays for the salt.'), free: { type: 'boolean', description: 'True when it is salt the Cohort found, such as the first crew\'s cache.' }, where: S('Which panel or wound, in a few words.') }, ['what']),
    run(a, T) {
      const o = a.organism ? findOrg(T.state, a.organism) : null;
      if (a.organism && !o) return { refused: `There is no organism called "${a.organism}".` };
      const no = T.do({ type: 'salt', what: a.what, drifts: a.drifts, organismId: o ? o.id : undefined, free: !!a.free, where: a.where });
      if (no) return { refused: no };
      return { clocks: Object.values(T.state.clocks).map((c) => `${c.name} ${c.filled}/${c.segments}`).join(' · ') };
    },
  },
  {
    name: 'ship_haul',
    description: 'Ship the Cohort\'s stamped cuts to a buyer: through the Tally Post here, or to a buyer you name. Shipped cuts are safe for good, the tally receipt is paper (TOLL back one, once a scene), and a haul shipped today keeps CARCASS from moving at the end of the Beat. Only cuts already stamped can ship.',
    parameters: obj({ buyer: S('Who takes the haul, when it is not the Tally Post here.') }, []),
    run(a, T) {
      const no = T.do({ type: 'haul.ship', buyer: a.buyer });
      if (no) return { refused: no };
      return { shipped: true, toll: T.state.clocks.TOLL ? `${T.state.clocks.TOLL.filled}/${T.state.clocks.TOLL.segments}` : undefined };
    },
  },
  {
    name: 'produce_paper',
    description: 'The Cohort produces paper the law accepts: a valid claim, a licence, a toll chit, an Ash witness, a Guild tally receipt, or the Gut Stone\'s serial turned in at a Warden register arch. Each kind turns TOLL back one, once in a game. Only when the players have the paper in the fiction.',
    parameters: obj({ kind: { type: 'string', enum: ['claim', 'licence', 'chit', 'witness', 'receipt', 'serial'], description: 'Which paper.' }, note: S('Whose paper, in a few words.') }, ['kind']),
    run(a, T) {
      const no = T.do({ type: 'paper', kind: a.kind, note: a.note });
      if (no) return { refused: no };
      return { toll: T.state.clocks.TOLL ? `${T.state.clocks.TOLL.filled}/${T.state.clocks.TOLL.segments}` : undefined };
    },
  },
  {
    name: 'award',
    description: 'Pay Codon or Substrate the page prints for this site (its "Pays" line), to every organism in play or to named ones.',
    parameters: obj({ codon: { type: 'number', description: 'Codon each.' }, substrate: I('Substrate (S) each.'), why: S('What it is for, as printed.'), organisms: { type: 'array', items: { type: 'string' }, description: 'Organism ids. Leave out for everyone.' } }, ['why']),
    run(a, T) {
      const codon = Number(a.codon) || 0;
      const sub = Math.trunc(Number(a.substrate) || 0);
      if (codon < 0 || sub < 0) return { refused: 'An award cannot be negative.' };
      // Nothing to pay is not a rule break (bench 15 Nov: an award of 0 "for a G Specimen" failed the gate on its own).
      if (!codon && !sub) return { note: 'No amount was given, so nothing was paid and nothing changed. Specimens come from harvest, not from award; award pays only the Codon or Substrate this site prints.' };
      // Ruling (12 Nov 2026): the Director pays only what this site prints under Pays.
      const printed = printedPays(T.site());
      const auto = Object.entries(T.site().harvestPays || {}).find(([, x]) => Number(x.codon) === codon);
      if (codon && auto) return { refused: `${codon} Codon is paid when a ${auto[0].replace(/-/g, ' ')} is harvested: harvest a destroyed one and it comes with the cut. It is not paid for one that left, was given water, or was not cut.` };
      if (codon && !printed.codon.includes(codon) && !printed.codonRanges.some(([lo, hi]) => codon >= lo && codon <= hi)) return { note: `Nothing paid: ${codon} Codon is not printed for this site. Printed here: ${printed.codon.length ? printed.codon.map((n) => `${n} Codon`).join(', ') : 'no Codon'}. Pay one printed amount for what the page names, or nothing.` };
      if (sub && !printed.substrate.some(([lo, hi]) => sub >= lo && sub <= hi)) return { refused: `${sub} S is not printed for this site. Printed here: ${printed.substrate.length ? printed.substrate.map(([lo, hi]) => (lo === hi ? `${lo} S` : `${lo} to ${hi} S`)).join(', ') : 'no Substrate'}. Pay a printed amount, or nothing.` };
      const ids = (a.organisms || []).map((r) => findOrg(T.state, r)).filter(Boolean).map((o) => o.id);
      const no = T.do({ type: 'award', codon, substrate: sub, why: a.why, organismIds: ids });
      return no ? { refused: no } : { paid: true };
    },
  },
  {
    name: 'harvest',
    description: 'An organism harvests a destroyed creature, or (where the page lets this site be cut) the site itself. The Specimens do not go to the harvester: each is offered round the Cohort\'s picking order, and the players take or pass on their own screens. Its Threshold is tier x 4 + 8, the pool is OSM or RTC with Synthesis (+2 with a Harvest Claw), it costs 1 Bulk, and in a Pulse War 2 Pulse Points on that organism\'s own turn. Outside a fight it may pass with no roll. The result lists the Specimens: never invent Specimen counts, grades or prices yourself.',
    parameters: obj({ organism: S('Organism id.'), creature: S('Id of a creature listed here under "Can be harvested now". A creature still up, or stood down, cannot be harvested: kill it first or leave it. To cut the site itself, leave this out entirely: a site id or name never belongs here.'), baseline: S('OSM or RTC. Leave out for the better one.', { enum: ['OSM', 'RTC'] }) }, ['organism']),
    run(a, T) {
      const o = findOrg(T.state, a.organism);
      if (!o) return noOrg(a.organism, T.state);
      let cid = null;
      if (a.creature) {
        const here = T.site();
        const want = lower(a.creature);
        // The site itself is not a creature. Naming it is a slip of the hand, not an illegal act:
        // say so without a refusal, and let the next call cut the site (bench, 12 Nov 2026).
        if (want && [here.id, here.name, here.short].some((n) => want === lower(n))) {
          return { note: `The ${here.name} is the site, not a creature. To cut the site itself, call harvest with no creature.` };
        }
        const c = findCre(T.state, a.creature);
        if (!c) return noCre(a.creature, T.state);
        cid = c.cid;
      }
      if (o.dormant) {
        const able = Object.values(T.state.organisms).filter((x) => x.playerId && !x.dormant).map((x) => x.name);
        return { note: `${o.name} is Dormant and cannot cut. Nothing changed. Someone who is up can: ${able.join(', ') || 'no one is up'}.` };
      }
      // Cutting a site that prints nothing to cut changes nothing: a note, so the Director narrates the
      // attempt instead (Long Swallow bench, 27 Nov: "a Pristine Sequence stack" at the Shelf).
      if (!cid && !T.site().harvest) {
        const down = Object.values(T.state.creatures || {}).filter((c) => c.siteId === T.site().id && (c.destroyed || c.dead || c.mi <= 0)).map((c) => c.name);
        return { note: `Nothing changed: nothing is printed to cut at ${T.site().name}.${down.length ? ` A destroyed creature can be harvested: ${down.join(', ')}.` : ''} If the players want what they see here, it is bought, traded or earned in the scene, not cut.` };
      }
      const before = T.state.rolls.length;
      const no = T.do({ type: 'harvest', organismId: o.id, cid, baseline: a.baseline });
      if (no) return { refused: no };
      if (T.state.rolls.length > before) {
        const r = T.state.rolls[T.state.rolls.length - 1];
        const L = T.state.loot || {};
        const who = L.offer ? T.state.organisms[L.offer.orgId].name : null;
        return { no_roll_needed: true, result: r.harvest, note: (r.notes || []).join(' '), sharing: L.queue && L.queue.length ? `${L.queue.length} Specimen${L.queue.length === 1 ? '' : 's'} now go round the picking order, one at a time; ${who} chooses first. The players take or pass on their own screens: do not say who gets what, do not ask anyone to take or pass, and end on what the Cohort does next. Sharing does not hold them up.` : undefined };
      }
      const q = T.state.requests[T.state.requests.length - 1];
      return { waiting_for: o.name, dice: q.pool.dice, threshold: q.at, note: 'The roll is on their screen. Narrate the cut beginning, and end your turn.' };
    },
  },
  {
    name: 'tally_post_offer',
    description: 'When the Cohort reaches a Tally Post: roll the printed priced choice (a d12, once). The result is what the clerk offers and what it costs. It does not change: calling again returns the same offer. Tell the players the offer and its price in your own words; any clock change in the price is yours to make with move_clock when they accept.',
    parameters: obj({}),
    run(a, T) {
      const no = T.do({ type: 'post.offer' });
      if (no) return { refused: no };
      return (T.state.posts || {})[T.state.scene.siteId];
    },
  },
  {
    name: 'stamp_cut',
    description: 'At a Tally Post: the cut the Cohort carries is weighed, graded and stamped, which makes it property. Use only when the players bring their cut to the post and the claim stands.',
    parameters: obj({ organisms: { type: 'array', items: { type: 'string' }, description: 'Organism ids. Leave out for everyone carrying a cut.' } }),
    run(a, T) {
      const ids = (a.organisms || []).map((r) => findOrg(T.state, r)).filter(Boolean).map((o) => o.id);
      const no = T.do({ type: 'harvest.stamp', organismIds: ids });
      if (no) return { refused: no };
      const g = (x) => ['C', 'G', 'P', 'T'].filter((k) => x && x[k]).map((k) => `${x[k]} ${k}`).join(', ') || 'none';
      const holding = Object.values(T.state.organisms).filter((o) => o.playerId && o.stamped).map((o) => `${o.name}: ${g(o.stamped)} stamped`);
      return { stamped: true, now_holding: holding, note: 'Any share the post took is already off these counts. Say only these numbers.' };
    },
  },
  {
    name: 'swear_oath',
    description: 'An organism swears a promise into one of its Oath boxes (for example to pay a toll). The box is spent and the promise recorded on its sheet. Use the player\'s own words for the promise, and name in `witness` who it is owed to — the fold at the gate, the clerk, the crew being dealt with: a promise owed to nobody is not filed here. A promise is also not the throw itself: if the players are about to attempt something, that is a roll, and what they owe somebody for attempting it is the promise. Only an organism whose line shows Oath boxes can swear. Never state an Oath-box count yourself: the count comes back with the result.',
    parameters: obj({ organism: S('Organism id.'), promise: S('What is promised, in the player\'s words. If the player has not said, ask them first.'), witness: S('Who it is owed to and who witnesses it, for example "the Order II fold at the Toll-Vent".') }, ['organism', 'promise', 'witness']),
    run(a, T) {
      const o = findOrg(T.state, a.organism);
      if (!o) return noOrg(a.organism, T.state);
      const no = T.do({ type: 'oath.swear', organismId: o.id, promise: a.promise, witness: a.witness || '' });
      // Bench 20 Nov (Gemini, 4 times in 3 runs): the player offered "a promise" without saying it,
      // and the Director wrote one for them. Nothing was sworn: a note sends it to ask for the words.
      if (no && /^No player said that/.test(no)) return { note: `Nothing sworn yet: ${o.name}'s player has not said the promise in their own words. Ask them, in one question, what exactly ${o.name} swears and to whom; call swear_oath with their words when they answer.` };
      if (no) return { refused: no };
      const t = T.state.organisms[o.id];
      return { sworn: true, oath_boxes_left: `${t.oath}/${t.oathMax}` };
    },
  },
  {
    name: 'strike_bystander',
    description: 'A player attacks someone who is not a combatant: a clerk, a bystander, an official at a desk. These people have no numbers and there is no Pulse War with them. Before you call this, say out loud what it will cost: they are not fighting back, witnesses are watching, the law will hear of it, and whatever this person was offering is gone for good. If the player still wants it, call this. It pays what the world charges for the attempt and calls one throw. After the throw: on a success call bystander_falls with what the player intended; on a failure the person gets clear or is shielded, and is still lost to the Cohort as a friend. Never use it for a creature printed for the site: those are brought with bring_creatures and fought.',
    parameters: obj({ organism: S('Organism id of the attacker.'), who: S('Who is struck, as named for you at this site, for example "Nine-Folds" or "the Tally Post clerk".'), baseline: S('VSC for force, DFF for speed.', { enum: ['VSC', 'DFF'] }) }, ['organism', 'who']),
    run(a, T) {
      const o = findOrg(T.state, a.organism);
      if (!o) return noOrg(a.organism, T.state);
      const p = findPerson(T, a.who);
      if (!p) return { refused: `Nobody called "${a.who}" is named for you at this site. People here: ${sitePeople(T).map((x) => x.name).join('; ') || 'none'}.` };
      if (p.block) return { refused: `${p.name} is a creature printed for this site: bring it with bring_creatures (block "${p.block}") and fight it in a Pulse War.` };
      const st = personState(T, p);
      if (st && (st.state === 'dead' || st.state === 'fled')) return { note: `${p.name} is already ${st.state === 'dead' ? 'dead' : 'gone'}. Nothing happened.` };
      if (p.beyond) return { note: `${p.name} is far beyond anything the Cohort can hurt: the blow is turned aside without effort and without anger. No throw. Say so, and say what it has cost them in that person's patience.` };
      if (T.state.fight) return { refused: 'Finish the Pulse War first.' };
      const no = T.do({ type: 'bystander.struck', personId: p.id, name: p.name, official: !!p.official, by: o.name });
      if (no) return { refused: no };
      const no2 = T.do({ type: 'request.check', organismId: o.id, baseline: a.baseline === 'DFF' ? 'DFF' : 'VSC', pathway: '', at: 12, label: `Strike at ${p.name}, who is not fighting`, mods: [], unhurried: false });
      if (no2) return { refused: no2 };
      return { throw_called_for: o.name, paid: p.official ? 'The law has noticed: its Clock has moved.' : 'Witnesses saw it.', then: 'Stop and wait for the throw. On a success call bystander_falls. Either way, this person tells the Cohort nothing more and offers nothing more.' };
    },
  },
  {
    name: 'bystander_falls',
    description: 'After a successful strike_bystander throw: what became of the person. dead, fled or yields, as the player intended and as fits. If the Bestiary prints a cut for that kind of body it will lie there to be harvested; otherwise there is nothing to cut, and the keepers of the dead will want to know why a body was left.',
    parameters: obj({ who: S('The person, as named for you.'), outcome: S('What happened.', { enum: ['dead', 'fled', 'yields'] }) }, ['who', 'outcome']),
    run(a, T) {
      const p = findPerson(T, a.who);
      if (!p) return { refused: `Nobody called "${a.who}" is named for you at this site.` };
      const last = (T.state.rolls || []).slice(-1)[0];
      const no = T.do({ type: 'bystander.falls', personId: p.id, name: p.name, outcome: a.outcome, body: p.body || '' });
      if (no) return { refused: no };
      const cut = a.outcome === 'dead' && p.body && T.bestiary && T.bestiary[p.body];
      return { fallen: p.name, outcome: a.outcome, body: a.outcome !== 'dead' ? undefined : (cut ? 'It lies where it fell and can be harvested like any other body.' : 'Nothing is printed to cut from this body. Leaving the dead unharvested is its own offence here: say who will come for it.'), last_throw: last ? undefined : undefined };
    },
  },
  {
    name: 'look_up',
    description: 'Look up how this world and its rules work before you answer: a core rule in plain words (the one roll, how hard something is, what a failed roll costs, health and Stress, going down and dying, how a fight runs, harvest, Oaths, rest), a law (the seven Precepts), a custom (the Register, Oaths, proof, class, yielding), how society runs (Standing, the six organs and seven offices of a colony, a Quorum vote, a Convocation, the Ledger of favours, trials, duels, festivals, charters), or what a word means in plain words. Use it when a player asks "what does that mean?", "is that legal?", "how would people here react?", or tries something the site does not cover and you need to know what the world would do. It returns short cards; say them in your own words.',
    parameters: obj({ about: S('A few words, for example "lying about who you are", "unlisted", "what is a Tally Post".') }, ['about']),
    run(a, T) {
      const cards = lookUp(a.about, (T.scenario.kit || {}).glossary || []);
      return cards.length ? { cards } : { cards: [], note: 'Nothing is written about that. Rule it by common sense and what the people present want, and keep it consistent afterwards.' };
    },
  },
  {
    name: 'reveal_secret',
    description: 'Mark one of this Vector\'s printed secrets as learned by the Cohort, at the moment your narration tells them. Call it in the same turn you say it. A secret can be learned anywhere the players look for it: the printed leads are suggestions, not the only doors. Once marked it is listed for the players under "what we know", and you never need to hint at it again.',
    parameters: obj({ secret: S('The secret id as listed for you, for example "legal" or "not-whale".'), how: S('A few words on how they learned it.') }, ['secret']),
    run(a, T) {
      const kit = T.scenario.kit;
      if (!kit) return { note: 'This Vector prints no secrets list.' };
      const id = String(a.secret || '').trim();
      if (((T.state.kit || {}).found || {})[id]) return { note: 'The Cohort already knows that. Nothing changed.' };
      // Bench 17 Nov (Long Swallow 4): a clue the Director invented ("fresh-cut") is not a rule broken,
      // just nothing to mark. Say so, and list what is still hidden, rather than refuse.
      if (!kit.secrets.some((x) => x.id === id)) {
        const hidden = kit.secrets.filter((x) => !((T.state.kit || {}).found || {})[x.id]).map((x) => x.id);
        return { note: `"${id}" is not one of this Vector's printed secrets, so there is nothing to mark; what you narrated stands as a detail. ${hidden.length ? `Still hidden: ${hidden.join(', ')}.` : 'Every printed secret is already known.'}` };
      }
      const no = T.do({ type: 'kit.found', id, how: a.how });
      if (no) return { refused: `${no} Printed ids: ${kit.secrets.map((x) => x.id).join(', ')}.` };
      const left = kit.secrets.filter((x) => x.must && !T.state.kit.found[x.id]).length;
      return { learned: id, still_hidden: left };
    },
  },
  {
    name: 'recall',
    description: 'Search everything said and done in this game, the chronicle of earlier sites and nights, and the people, places and threads the table has met. Use it before you bring someone back, and whenever a player asks what happened, what someone said, or who someone is. Set for_players true when you are answering a player: then only what the table was actually told comes back. Answer only from what it returns; if nothing comes back, the organism does not remember it clearly. Never invent a past.',
    parameters: obj({ query: S('A few words: names, places, things. For example "drone clerk claim" or "who witnessed Bresk oath".'), for_players: B('True when answering a player\'s question: only what the table was told.') }, ['query']),
    run(a, T) {
      if (!T.memory) return { hits: [], note: 'This game has no history yet.' };
      const forPlayers = truthy(a.for_players);
      const r = T.memory.search(String(a.query || ''), { forPlayers });
      return r.hits.length ? r : { hits: [], note: 'Nothing on record matches. Do not invent it: say the organism does not remember it clearly, or ask what they mean.' };
    },
  },
  {
    name: 'remember',
    description: 'Write a person, faction, place or thread into the table\'s memory so it stays consistent for the rest of the game: when you give someone a name, a player names something, or a fact about someone is settled at the table (a debt, a grudge, a promise, what they want). A thread is unfinished business the Cohort\'s own words or deeds set in motion: it stays in front of you until you call settle_thread. One short fact in plain words. Calling it again with the same name adds a fact to the same card. Set seen false only for a fact the players have not been told.',
    parameters: obj({ name: S('The name the table uses, for example "the drone clerk" or "Reader-Behind-Nine-Urn".'), kind: S('What it is: a person, a faction, a place, or a thread (a debt, a grudge, a promise, a claim: something unresolved).', { enum: ['person', 'faction', 'place', 'thread'] }), fact: S('One short fact worth remembering.'), seen: B('False only when the players have not been told this.') }, ['name', 'kind', 'fact']),
    run(a, T) {
      const nm = String(a.name || '').trim().toLowerCase().replace(/^the /, '');
      const own = Object.values(T.state.organisms).find((o) => [o.name, o.hand].some((v) => v && String(v).toLowerCase().replace(/^the /, '') === nm) || String(o.name).toLowerCase().split(/ of (?:the )?/).includes(nm));
      if (own) return { note: `${own.name} is a player's organism: their sheet already keeps them. Remember the people and threads around them instead.` };
      const no = T.do({ type: 'cast.remember', name: a.name, kind: a.kind, fact: a.fact, seen: !(a.seen === false || a.seen === 'false') });
      if (no) return { refused: no };
      const k = Object.values(T.state.cast || {}).find((c) => c.name.toLowerCase() === String(a.name).trim().toLowerCase());
      return { remembered: true, card: k ? { name: k.name, origin: k.origin, facts: k.facts.length } : null };
    },
  },
  {
    name: 'settle_thread',
    description: 'Close a thread shown under UNFINISHED BUSINESS when it has truly come to its end in play: the debt was paid, the grudge answered, the claim heard, the one who got away dealt with. Say how it ended in one short line; that stays on record. Do not settle a thread just because the Cohort left: it waits for them. This is for threads only: an Oath shown as OPEN is closed with settle_oath, which pays its price.',
    parameters: obj({ name: S('The thread\'s name as UNFINISHED BUSINESS shows it.'), outcome: S('One short line on how it ended, and who ended it.') }, ['name', 'outcome']),
    run(a, T) {
      const no = T.do({ type: 'cast.settle', name: a.name, outcome: a.outcome });
      // Settled twice, or not a thread: harmless. A note, not a refusal.
      if (no && /^Nothing to (do|settle)/.test(no)) return { note: `Nothing changed: ${no}` };
      return no ? { refused: no } : { settled: true };
    },
  },
  {
    name: 'settle_oath',
    description: 'Close an Oath shown as OPEN: kept when the organism did the thing it promised, broken when it walked away from it or the moment to keep it has passed. The price is written for you: keeping pays the table a Cohesion, breaking marks two Lysis Countdown boxes and a scar, and the witness drops a rung. Settle before the Cohort leaves the site where the Oath was sworn. Never state Cohesion, Lysis boxes or a scar yourself: they come back with the result. Oath-breaking is a plot, not a punishment: narrate what it costs in the fiction, do not scold the player.',
    parameters: obj({ organism: S('Organism id.'), kept: B('True when the promise was met, false when it was broken.'), oath: S('The Oath id shown as OPEN. Leave out when only one is open.'), why: S('One short line on what met or broke it.') }, ['organism', 'kept']),
    run(a, T) {
      const o = findOrg(T.state, a.organism);
      if (!o) return noOrg(a.organism, T.state);
      const kept = truthy(a.kept);
      // Run 2 of the 13 Nov evening gate settled an Oath it had already closed in the same run and was
      // refused for it. The briefing prints every closed Oath on the organism's own line, so this is
      // restating rather than breaking: answer with a note and the state, and do not mark the run.
      const oaths = o.oaths || [];
      if (!oaths.some((v) => v.open)) {
        const closed = oaths.filter((v) => !v.open).map((v) => `${v.id} ${v.kept ? 'kept' : 'BROKEN'}`).join(', ');
        return { settled: 'nothing open', note: `${o.name} has no Oath open${closed ? ` (${closed})` : ''}: it is already closed. Never settle the same Oath twice.` };
      }
      const no = T.do({ type: 'oath.settle', organismId: o.id, oathId: a.oath, kept, why: a.why || '' });
      if (no) return { refused: no };
      const t = T.state.organisms[o.id];
      return kept
        ? { settled: 'kept', cohesion: T.state.cohesion }
        : { settled: 'broken', lysis_boxes: `${t.countdown}/${t.countdownMax}`, scar: true };
    },
  },
  {
    name: 'rest',
    description: 'The Cohort takes a Reconstitution: about an hour. Full ATP, Stress cleared, some MI healed. In some Vectors it costs a Clock segment (The First Carve: CARCASS): say so before they choose.',
    parameters: obj({}),
    run(a, T) {
      const no = T.do({ type: 'rest' });
      const rc = T.state.clocks[(T.scenario.rules || {}).reconstitutionCostsClock];
      return no ? { refused: no } : { rested: true, ...(rc ? { [rc.id.toLowerCase()]: `${rc.filled}/${rc.segments}` } : {}) };
    },
  },
  {
    name: 'change_site',
    description: 'The Cohort leaves by an exit and arrives at the next site. Only the sites listed as reachable from here can be reached. The new site\'s situation reaches you on your next turn: end your turn after calling this with a single line on the way there, and open the new scene next turn.',
    parameters: obj({ site: S('The site id, for example "soft-field".') }, ['site']),
    run(a, T) {
      const here = T.site();
      const to = T.scenario.sites.find((x) => x.id === lower(a.site));
      if (!to) return { refused: `No site "${a.site}". Sites: ${T.scenario.sites.map((x) => x.id).join(', ')}.` };
      if (to.id === here.id) return { note: `The Cohort is already at ${here.name}. Nothing changed: narrate it from here.` };
      if (!reachable(T.scenario, here).includes(to.id)) return { refused: `${to.name} cannot be reached from ${here.name} in one step.` };
      const no = T.do({ type: 'scene.set', siteId: to.id });
      return no ? { refused: no } : { arrived_at: to.name, note: 'End your turn now with one sentence about the way there and no question. Do not describe the new place yet: what is there reaches you on your next turn, and you open it then.' };
    },
  },
];

// ---- running a tool against a sandbox copy of the Ledger -------------------------
const sitePeople = (T) => ((((T.scenario.kit || {}).sites || {})[T.site().id] || {}).people || []);
function findPerson(T, who) {
  const w = String(who || '').toLowerCase().replace(/^the\s+/, '').trim();
  if (!w) return null;
  return sitePeople(T).find((p) => p.id === w || p.name.toLowerCase().includes(w) || w.includes(p.id.replace(/-/g, ' ')) || p.name.toLowerCase().split(/[^a-z-]+/).some((t) => t.length > 3 && w.includes(t))) || null;
}
const personState = (T, p) => (((T.state.kit || {}).people || {})[`${T.site().id}/${p.id}`]) || null;

export function toolbox({ state, scenario, bestiary, rng, now, memory = null }) {
  // The Director acts as the host, but the Engine must know it is the Director (ai: true).
  const ctx = { role: 'host', pid: null, rng, now, scenario, bestiary, ai: true };
  const T = {
    state,
    scenario,
    bestiary,
    memory,
    refusals: 0,
    do(action) {
      try {
        T.state = apply(T.state, action, ctx);
        return null;
      } catch (e) {
        if (e instanceof RuleError || /dice|die/i.test(e.message)) return e.message;
        throw e;
      }
    },
    site: () => scenario.sites.find((x) => x.id === T.state.scene.siteId) || scenario.sites[0],
    pp(kind, id) {
      const a = T.state.fight && T.state.fight.actors[`${kind}:${id}`];
      return a ? a.pp : 0;
    },
    fightBrief() {
      const f = T.state.fight;
      if (!f) return { pulse_war: 'over' };
      const nm = (k) => { const a = f.actors[k]; return (a.kind === 'org' ? T.state.organisms[a.id] : T.state.creatures[a.id]).name; };
      const cur = f.turn ? f.actors[f.turn] : null;
      return {
        cycle: f.cycle,
        order: f.order.map(nm),
        acting_now: cur ? nm(f.turn) : 'nobody: waiting on those holding Pulse Points',
        acting_is: cur ? (cur.kind === 'org' ? (directed(T.state.organisms[cur.id]) ? 'an away player: you act for them' : 'a player: describe the moment and ask what they do') : 'a creature: act for it') : '',
      };
    },
    run(name, args) {
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) { T.refusals += 1; return { refused: `There is no tool called "${name}".` }; }
      let out;
      try { out = tool.run(args || {}, T); } catch (e) { out = { refused: `That could not be done: ${e.message}` }; }
      if (out && out.refused) T.refusals += 1;
      return out;
    },
  };
  return T;
}

export { orgMT };
