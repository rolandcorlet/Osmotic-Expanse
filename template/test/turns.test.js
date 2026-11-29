// The turns of a fight follow the party at the table (Roly, 29 Nov: a character whose player had left
// kept getting turns, the fight stalled on them, and a turn went back to the wrong person).
import test from 'node:test';
import assert from 'node:assert/strict';
import { table, diver } from './helpers.js';
import { currentKey } from '../engine/ledger.js';

const order = (T) => T.s.fight.order.map((o) => o.key);
function fight(T) { T.host({ type: 'site.move', siteId: 'causeway' }); T.host({ type: 'fight.start' }); }

test('a character whose player has left is not in the fight', () => {
  const T = table(5);
  const a = diver(T, 'p1', 0);
  const b = diver(T, 'p2', 1);
  T.host({ type: 'player.remove', pid: 'p2' });
  fight(T);
  assert.ok(order(T).includes(`char:${a.id}`));
  assert.ok(!order(T).includes(`char:${b.id}`));
});

test('a player who leaves on their own turn passes it on, and everyone still gets one turn a round', () => {
  const T = table(7);
  diver(T, 'p1', 0);
  const b = diver(T, 'p2', 1);
  fight(T);
  for (let i = 0; i < 6 && currentKey(T.s) !== `char:${b.id}`; i++) T.host({ type: 'fight.next' });
  assert.equal(currentKey(T.s), `char:${b.id}`);
  const round = T.s.fight.round;
  const last = T.s.fight.turn === T.s.fight.order.length - 1;
  T.host({ type: 'player.remove', pid: 'p2' });
  assert.ok(!order(T).includes(`char:${b.id}`));
  assert.notEqual(currentKey(T.s), `char:${b.id}`);
  assert.equal(T.s.fight.round, last ? round + 1 : round);
  assert.equal(T.s.fight.used || 0, 0, 'the next one starts a fresh turn');
});

test('a player who joins in the middle of a fight gets turns', () => {
  const T = table(9);
  diver(T, 'p1', 0);
  fight(T);
  const c = diver(T, 'p3', 1);
  assert.ok(order(T).includes(`char:${c.id}`));
  assert.match(T.s.story.map((e) => e.text).join(' '), new RegExp(`${c.name} joins the fight`));
});

test('a creature taken out before the turn keeps the turn on the same one', () => {
  const T = table(11);
  diver(T, 'p1', 0);
  fight(T);
  T.host({ type: 'fight.next' });
  const now = currentKey(T.s);
  const i = T.s.fight.turn;
  const other = T.s.fight.order.find((o, k) => k < i && o.key.startsWith('creature:'));
  if (other) { T.host({ type: 'creature.remove', id: other.key.slice(9) }); assert.equal(currentKey(T.s), now); }
});
