// The turns of a Pulse War follow the party at the table (Roly, 29 Nov: a character whose player had left
// kept getting turns, and the fight stalled on them).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newSession, apply } from '../engine/ledger.js';
import { makeRng } from '../engine/dice.js';
import { scenario } from '../data/first-carve.js';

const bestiary = JSON.parse(readFileSync(new URL('../data/bestiary.json', import.meta.url), 'utf8'));
const rng = makeRng(13);
const ctx = (role, pid) => ({ role, pid, rng, now: 0, scenario, bestiary });
function seat(s, pid, who, hand) {
  s = apply(s, { type: 'join', name: who }, ctx('player', pid));
  s = apply(s, { type: 'zero.agree' }, ctx('player', pid));
  return apply(s, { type: 'claim', organismId: hand, name: `${who}'s body` }, ctx('player', pid));
}
const host = (s, a) => apply(s, a, ctx('host', null));

test('a body whose player leaves the table sits out the Pulse War, and the turn goes on', () => {
  let s = newSession(scenario);
  s = seat(s, 'p1', 'Roly', 'wall');
  s = seat(s, 'p2', 'Sam', 'eyes');
  s = host(s, { type: 'fight.start' });
  assert.ok(s.fight.actors['org:wall'] && s.fight.actors['org:eyes']);
  const turnWas = s.fight.turn;
  const leaving = turnWas && turnWas.startsWith('org:') ? s.organisms[turnWas.slice(4)].playerId : 'p2';
  s = host(s, { type: 'player.remove', pid: leaving });
  const gone = Object.values(s.organisms).find((o) => !o.playerId && (o.id === 'wall' || o.id === 'eyes'));
  assert.ok(!s.fight.actors[`org:${gone.id}`], 'it sits out');
  assert.notEqual(s.fight.turn, `org:${gone.id}`);
  assert.ok(s.fight.turn, 'someone is acting');
  assert.match(s.log.map((e) => e.text).join(' '), /sits out the Pulse War/);
});

test('a player who sits down in the middle of a Pulse War joins it', () => {
  let s = newSession(scenario);
  s = seat(s, 'p1', 'Roly', 'wall');
  s = host(s, { type: 'fight.start' });
  s = seat(s, 'p2', 'Sam', 'eyes');
  assert.ok(s.fight.actors['org:eyes']);
  assert.match(s.log.map((e) => e.text).join(' '), /joins the Pulse War/);
});

test('someone who logs on can stand in for a body whose player is not connected', () => {
  let s = newSession(scenario);
  s = seat(s, 'p1', 'Roly', 'wall');
  s = apply(s, { type: 'join', name: 'Keith' }, ctx('player', 'p2'));
  s = apply(s, { type: 'zero.agree' }, ctx('player', 'p2'));
  const on = (online) => ({ ...ctx('player', 'p2'), online });
  assert.throws(() => apply(s, { type: 'standin.take', organismId: 'wall' }, on(['p1', 'p2'])), /not been offered/);
  s = apply(s, { type: 'standin.take', organismId: 'wall' }, on(['p2']));
  assert.equal(s.organisms.wall.playerId, 'p2');
  assert.equal(s.organisms.wall.borrow.ownerId, 'p1', 'it stays Roly\'s, and goes back to him');
});
