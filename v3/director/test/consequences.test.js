// What the Cohort sets in motion stays in play, unclear words are asked about, and the core rule for what was
// just tried is put in front of the Director (carried over from the D&D Director, 11 Dec 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newSession, apply, viewFor } from '../engine/ledger.js';
import { makeRng } from '../engine/dice.js';
import { scenario } from '../data/first-carve.js';
import { toolbox } from '../brain/tools.js';
import { briefing } from '../brain/director.js';
import { notClear, yesOrNo } from '../engine/unclear.js';
import { rulesFor } from '../data/kit/society.js';

const bestiary = JSON.parse(readFileSync(new URL('../data/bestiary.json', import.meta.url), 'utf8'));
const rng = makeRng(11);
const ctx = (role, pid) => ({ role, pid, rng, now: 0, scenario, bestiary });
function seated() {
  let s = newSession(scenario);
  for (const [pid, who, hand, name] of [['p1', 'Roly', 'wall', 'Bresk of the Sixth Choir'], ['p2', 'Sam', 'eyes', 'Brost of the Third Current']]) {
    s = apply(s, { type: 'join', name: who }, ctx('player', pid));
    s = apply(s, { type: 'zero.agree' }, ctx('player', pid));
    s = apply(s, { type: 'claim', organismId: hand, name }, ctx('player', pid));
  }
  return s;
}
const host = (s, a) => apply(s, a, ctx('host', null));
const brief = (s) => briefing(s, scenario, bestiary, {});

test('a thread stays open as unfinished business until it is settled, and can be opened again', () => {
  let s = seated();
  s = host(s, { type: 'cast.remember', name: 'The debt to Zorbleck', kind: 'thread', fact: 'The Cohort promised Zorbleck a share of the cut.' });
  s = host(s, { type: 'cast.remember', name: 'Zorbleck', kind: 'person', fact: 'Lent the Cohort a lamp.' });
  let b = brief(s);
  assert.match(b, /# UNFINISHED BUSINESS \(1 open/);
  assert.match(b, /- The debt to Zorbleck \(begun at [^)]*, HERE\): The Cohort promised Zorbleck a share of the cut/);
  assert.match(b, /THE TABLE HAS MET \(1 on record/, 'the open thread is not counted with the people');
  const id = Object.values(s.cast).find((c) => c.kind === 'thread').id;
  s = host(s, { type: 'cast.settle', id, outcome: 'Paid in full at the gate.' });
  b = brief(s);
  assert.doesNotMatch(b, /UNFINISHED BUSINESS/);
  assert.match(b, /The debt to Zorbleck \(thread, settled: Paid in full at the gate\./);
  assert.throws(() => host(s, { type: 'cast.settle', id, outcome: 'again' }), /already settled/);
  s = host(s, { type: 'cast.settle', id, reopen: true });
  assert.match(brief(s), /# UNFINISHED BUSINESS \(1 open/);
  assert.throws(() => host(s, { type: 'cast.settle', name: 'Zorbleck', outcome: 'x' }), /not a thread/);
  assert.throws(() => apply(s, { type: 'cast.settle', id, outcome: 'x' }, ctx('player', 'p1')), /./, 'a player cannot settle a thread');
  assert.equal(viewFor(s, 'player', 'p1').cast, undefined, 'players still never see the table\'s memory');
});

test('the Director settles a thread with its tool; settling twice is a note, not a refusal', () => {
  const tb = toolbox({ state: seated(), scenario, bestiary, rng: makeRng(1) });
  tb.run('remember', { name: 'The grudge of the skiff crew', kind: 'thread', fact: 'The Cohort jumped the queue.' });
  assert.deepEqual(tb.run('settle_thread', { name: 'the grudge of the skiff crew', outcome: 'Bought them a drink.' }), { settled: true });
  assert.match(tb.run('settle_thread', { name: 'The grudge of the skiff crew', outcome: 'again' }).note, /Nothing changed/);
  assert.match(tb.run('settle_thread', { name: 'No such thing', outcome: 'x' }).refused, /not in the table's memory/);
});

test('words that cannot be acted on are listed for the Director to ask about', () => {
  let s = seated();
  const site = scenario.sites.find((x) => x.id === s.scene.siteId);
  const org = Object.values(s.organisms).find((o) => o.playerId === 'p1');
  const say = (text, o = org) => [{ kind: 'say', orgId: o.id, who: o.name, text }];
  // Thin words; but "yes" answers a yes-or-no question, and a line from someone with no organism is left alone.
  assert.match(notClear(s, scenario, site, say('ok'), 'The queue stops. What do you do?')[0].why, /did not say what they do/);
  assert.deepEqual(notClear(s, scenario, site, say('yes'), 'The drone holds out a form. Do you pay the toll?'), []);
  assert.deepEqual(notClear(s, scenario, site, [{ kind: 'say', orgId: null, who: 'Sam', text: 'ok' }], 'What do you do?'), []);
  assert.equal(yesOrNo('It waits. Will you swear it, Bresk?'), true);
  assert.equal(yesOrNo('Bresk, what do you do?'), false);
  // "Same" needs someone to be the same as.
  const other = Object.values(s.organisms).find((o) => o.playerId === 'p2');
  assert.match(notClear(s, scenario, site, say('same'), 'What do you do?')[0].why, /did not say what they do/);
  assert.deepEqual(notClear(s, scenario, site, [...say('I pay the toll', other), ...say('same')], 'What do you do?'), []);
  // Which creature: two kinds in the scene and none named.
  const foes = { a: { cid: 'a', name: 'Gnaw Swarm A', siteId: site.id }, b: { cid: 'b', name: 'Fold Sentinel', siteId: site.id }, c: { cid: 'c', name: 'Gnaw Swarm B', siteId: site.id, hidden: true } };
  const fight = { ...s, creatures: foes };
  const q = notClear(fight, scenario, site, say('I attack!'), '');
  assert.match(q[0].why, /which creature \(2 are in the scene\)/);
  assert.deepEqual(q[0].choices, ['Gnaw Swarm', 'Fold Sentinel']);
  assert.deepEqual(notClear(fight, scenario, site, say('I strike the sentinel'), ''), []);
  assert.deepEqual(notClear(fight, scenario, site, say('I hit the nearest one'), ''), []);
  assert.deepEqual(notClear({ ...s, creatures: { a: foes.a } }, scenario, site, say('I attack!'), ''), [], 'one creature: nothing to ask');
  // In the briefing, after the Director's last line.
  s = host(s, { type: 'narrate', text: 'The queue stops. What do you do?' });
  s = apply(s, { type: 'say', text: 'ok' }, ctx('player', 'p1'));
  assert.match(brief(s), /# NOT CLEAR YET[^]*said "ok" but did not say what they do/);
  let s2 = host(seated(), { type: 'narrate', text: 'The queue stops. What do you do?' });
  s2 = apply(s2, { type: 'say', text: 'I ask the skiff crew what the hold-up is.' }, ctx('player', 'p1'));
  assert.doesNotMatch(brief(s2), /NOT CLEAR YET/);
});

test('the core rule for what was just tried is put in the briefing as the book has it', () => {
  assert.deepEqual(rulesFor(['I look at the toll board.']), []);
  assert.equal(rulesFor(['Before we go, I harvest what we killed.'])[0].id, 'harvest');
  assert.equal(rulesFor(['I swear to bring the ledger back.'])[0].id, 'oaths');
  assert.equal(rulesFor(['Can we rest here?'])[0].id, 'rest');
  assert.deepEqual(rulesFor(['It bolts, so I chase it and harvest later.', 'We rest']).map((c) => c.id), ['harvest', 'chase']);
  let s = host(seated(), { type: 'narrate', text: 'The swarm is down. What do you do?' });
  s = apply(s, { type: 'say', text: 'I harvest the body before the drones come.' }, ctx('player', 'p1'));
  const b = brief(s);
  assert.match(b, /# THE RULE BOOK ON WHAT WAS JUST TRIED/);
  assert.match(b, /- Harvest \(Core 2\.4, 8\.3\): A Synthesise action and a roll/);
});
