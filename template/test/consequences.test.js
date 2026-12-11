// What the party sets in motion stays in play, unclear words are asked about, and the game's own rule is put in
// front of the Director (carried over from the D&D Director, 11 Dec 2026). Nothing here belongs to one game:
// the tests use the worked example (Saltglass).
import test from 'node:test';
import assert from 'node:assert/strict';
import { viewFor } from '../engine/ledger.js';
import { briefing } from '../brain/director.js';
import { toolbox } from '../brain/tools.js';
import { lookUp, rulesFor, peopleAt } from '../engine/module.js';
import { notClear, yesOrNo } from '../engine/unclear.js';
import { adviseAdventure } from '../engine/schema.js';
import { makeRng } from '../engine/dice.js';
import { mod, table, diver } from './helpers.js';

const adv = mod.adventures[0];
const seqNow = (T) => T.s.story[T.s.story.length - 1].seq; // as the Director counts: its own last line

test('a thread stays open as unfinished business until it is settled, and can be opened again', () => {
  const T = table(4);
  diver(T, 'p1', 0);
  T.host({ type: 'cast.remember', name: 'The debt to Zorbleck', kind: 'thread', fact: 'The divers promised Zorbleck half the salvage.' });
  T.host({ type: 'cast.remember', name: 'Zorbleck', kind: 'person', fact: 'Lent the divers a lantern.' });
  let b = briefing(T.s, mod, {});
  assert.match(b, /UNFINISHED BUSINESS \(1 open/);
  assert.match(b, /The debt to Zorbleck \(begun at Lamp Dock, HERE\): The divers promised Zorbleck half the salvage/);
  assert.match(b, /THE TABLE HAS MET \(1 on record/, 'the open thread is not counted with the people');
  T.host({ type: 'site.move', siteId: 'causeway' });
  assert.match(briefing(T.s, mod, {}), /UNFINISHED BUSINESS[^]*The debt to Zorbleck \(begun at Lamp Dock\)/, 'leaving the place does not end it');
  const id = Object.values(T.s.cast).find((c) => c.kind === 'thread').id;
  T.host({ type: 'cast.settle', id, outcome: 'Paid in full on the dock.' });
  b = briefing(T.s, mod, {});
  assert.doesNotMatch(b, /UNFINISHED BUSINESS/);
  assert.match(b, /The debt to Zorbleck \(thread, settled: Paid in full on the dock\./);
  assert.equal(T.s.cast[id].open, false);
  assert.throws(() => T.host({ type: 'cast.settle', id, outcome: 'again' }), /already settled/);
  T.host({ type: 'cast.settle', id, reopen: true });
  assert.match(briefing(T.s, mod, {}), /UNFINISHED BUSINESS \(1 open/);
  assert.throws(() => T.host({ type: 'cast.settle', name: 'Zorbleck', outcome: 'x' }), /not a thread/);
  assert.equal(viewFor(T.s, 'player').cast, undefined, 'players still never see the table\'s memory');
});

test('the Director settles a thread with its tool; settling twice is a note, not a refusal', () => {
  const T = table(4);
  diver(T, 'p1', 0);
  const tb = toolbox({ state: T.s, mod, rng: makeRng(1) });
  tb.run('remember', { name: 'The promise to ring the bell', kind: 'thread', fact: 'Sworn on the dock.' });
  assert.deepEqual(tb.run('settle_thread', { name: 'the promise to ring the bell', outcome: 'The bell was rung.' }), { settled: true });
  assert.match(tb.run('settle_thread', { name: 'The promise to ring the bell', outcome: 'again' }).note, /Nothing changed/);
  assert.match(tb.run('settle_thread', { name: 'No such thing', outcome: 'x' }).refused, /not in the table's memory/);
});

test('words that cannot be acted on are listed for the Director to ask about', () => {
  const T = table(4);
  const c = diver(T, 'p1', 0);
  T.host({ type: 'narrate', text: 'Lamp Dock. What do you do?' });
  const from = seqNow(T);
  T.as('p1', { type: 'say', text: 'ok' });
  let b = briefing(T.s, mod, { lastSeq: from });
  assert.match(b, /NOT CLEAR YET[^]*said "ok" but did not say what they do/);
  // Plain words raise nothing.
  const T2 = table(4); diver(T2, 'p1', 0);
  T2.host({ type: 'narrate', text: 'Lamp Dock. What do you do?' });
  const from2 = seqNow(T2);
  T2.as('p1', { type: 'say', text: 'I ask Auntie Pell about the map.' });
  assert.doesNotMatch(briefing(T2.s, mod, { lastSeq: from2 }), /NOT CLEAR YET/);
  // Which way: the causeway leads back to the dock and on to the nave.
  const site = adv.sites.find((s) => s.id === 'causeway');
  const say = (text) => [{ kind: 'say', pid: 'p1', who: c.name, text }];
  const state = { ...T.s, scene: { ...T.s.scene, siteId: 'causeway' } };
  assert.match(notClear(state, mod, site, adv, say('Let\'s go'))[0].why, /which way/);
  assert.deepEqual(notClear(state, mod, site, adv, say('Let\'s go'))[0].choices, ['Lamp Dock', 'The Drowned Nave']);
  assert.deepEqual(notClear(state, mod, site, adv, say('We press on to the nave')), []);
  assert.deepEqual(notClear(state, mod, site, adv, say('We go back')), []);
  // Which enemy: two kinds stand here and none is named.
  const foes = { a: { id: 'a', name: 'Glass eel 1', siteId: 'causeway' }, b: { id: 'b', name: 'Drowned chorister', siteId: 'causeway' }, c: { id: 'c', name: 'Glass eel 2', siteId: 'causeway', hidden: true } };
  const fight = { ...state, creatures: foes };
  assert.match(notClear(fight, mod, site, adv, say('I attack!'))[0].why, /which enemy \(2 stand here\)/);
  assert.deepEqual(notClear(fight, mod, site, adv, say('I attack the eel')), []);
  assert.deepEqual(notClear(fight, mod, site, adv, say('I attack the nearest one')), []);
  assert.deepEqual(notClear({ ...state, creatures: { a: foes.a } }, mod, site, adv, say('I attack!')), [], 'one enemy: nothing to ask');
  // An ability asked for without its name.
  assert.match(notClear(state, mod, site, adv, say('I use my ability'))[0].why, /which ability/);
  const named = mod.handbook.abilities[0].name;
  assert.deepEqual(notClear(state, mod, site, adv, say(`I use my ability, ${named}`)), []);
  // "Yes" to a yes-or-no question is an answer; "same" needs someone to be the same as.
  assert.deepEqual(notClear(state, mod, site, adv, say('yes'), 'The rope is taut. Do you pull it?'), []);
  assert.equal(notClear(state, mod, site, adv, say('yes'), 'The rope is taut. What do you do?').length, 1);
  assert.equal(yesOrNo('It waits. Will you ring it, Moll?'), true);
  assert.equal(yesOrNo('Moll, what do you do?'), false);
  assert.match(notClear(state, mod, site, adv, say('same'))[0].why, /did not say what they do/);
  assert.deepEqual(notClear(state, mod, site, adv, [{ kind: 'say', pid: 'p2', who: 'Other', text: 'I tie off the line' }, ...say('same')]), []);
  // The Director's own lines and the host's are never questioned.
  assert.deepEqual(notClear(state, mod, site, adv, [{ kind: 'say', who: 'Director', text: 'ok' }]), []);
});

test('the game\'s own rule for what was just tried is put in the briefing, word for word', () => {
  const T = table(4);
  diver(T, 'p1', 0);
  T.host({ type: 'narrate', text: 'Lamp Dock. What do you do?' });
  const from = seqNow(T);
  T.as('p1', { type: 'say', text: 'We find a ledge and rest a while.' });
  const b = briefing(T.s, mod, { lastSeq: from });
  assert.match(b, /THE RULE BOOK ON WHAT WAS JUST TRIED/);
  assert.ok(b.includes(mod.rules.rest.short), 'the rest rule is the module\'s own words');
  const cond = mod.rules.conditions[0];
  assert.deepEqual(rulesFor(mod, [`How do I stop being ${cond.name.toLowerCase()}?`])[0], { title: `Condition: ${cond.name}`, text: `${cond.effect}${cond.ends ? ` Ends: ${cond.ends}` : ''}` });
  const ab = mod.handbook.abilities[0];
  assert.equal(rulesFor(mod, [`I use ${ab.name} on the rope`])[0].title, `Ability: ${ab.name}`);
  const ruling = mod.rules.rulings[0];
  assert.equal(rulesFor(mod, ['Can the two of us roll together on this?'])[0].text, ruling.a);
  // A combat action only in a fight; everyday words never bring a card.
  const act = mod.rules.combat.actions.find((a) => a.id === 'brace');
  assert.deepEqual(rulesFor(mod, ['I brace against the pillar']), []);
  assert.match(rulesFor(mod, ['I brace against the pillar'], { fight: true })[0].text, new RegExp(act.does.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.deepEqual(rulesFor(mod, ['I use my lamp and move to the door'], { fight: true }), []);
  assert.deepEqual(rulesFor(mod, ['I look at the boats.']), []);
});

test('looking a rule up finds it by any form of the word, the named section first', () => {
  const cond = mod.rules.conditions.find((c) => /ing$/.test(c.name)) || mod.rules.conditions[0];
  assert.equal(lookUp(mod, `how do I stop ${cond.name.toLowerCase()}`)[0].title, `Condition: ${cond.name}`);
  assert.equal(lookUp(mod, 'resting')[0].title, 'Rest');
  assert.equal(lookUp(mod, 'can two divers roll together')[0].title, `Ruling: ${mod.rules.rulings[0].q}`);
  assert.deepEqual(lookUp(mod, 'the of and'), []);
  assert.ok(lookUp(mod, 'Auntie Pell', { hidden: false }).every((h) => h.book !== 'Adventure'), 'players\' searches still skip the Director\'s notes');
  const tb = toolbox({ state: table(4).s, mod, rng: makeRng(1) });
  assert.match(tb.run('look_up_rules', { query: 'rest' }).note, /book's own words/);
});

test('the people of a place are shown with what they want, know and hide; the advice reads the new fields', () => {
  const dock = adv.sites.find((s) => s.id === 'dock');
  assert.deepEqual(peopleAt(adv, dock).map((n) => n.name), ['Auntie Pell']);
  assert.deepEqual(peopleAt(adv, adv.sites.find((s) => s.id === 'nave')), []);
  const T = table(4); diver(T, 'p1', 0);
  const b = briefing(T.s, mod, {});
  assert.match(b, /PEOPLE HERE[^]*- Auntie Pell, Dock boss\. Wants: [^]*Knows: [^]*bell chamber is reached through the nave[^]*Hides: She sold the map twice\./);
  T.host({ type: 'site.move', siteId: 'causeway' });
  assert.doesNotMatch(briefing(T.s, mod, {}), /PEOPLE HERE/);
  assert.doesNotMatch(JSON.stringify(viewFor(T.s, 'player', 'p1')), /sold the map twice/);
  // With no "at", a person is found where the place's own text names them.
  const loose = { ...adv, npcs: [{ name: 'Auntie Pell', role: 'Dock boss' }] };
  assert.deepEqual(peopleAt(loose, dock).map((n) => n.name), ['Auntie Pell']);
  // The advice: a place that does not exist, and a "knows" that is not a list.
  const bad = { ...adv, npcs: [{ name: 'Nobody', at: ['nowhere'], knows: 'everything' }] };
  const errs = adviseAdventure(mod, bad).join('\n');
  assert.match(errs, /npc "Nobody" is at "nowhere", which is not a site/);
  assert.match(errs, /"knows" is a list of short facts/);
  assert.doesNotMatch(adviseAdventure(mod, adv).join('\n'), /npc/);
  assert.deepEqual(peopleAt(bad, dock), [], 'a place that does not exist is no place, and the text does not name them');
});
