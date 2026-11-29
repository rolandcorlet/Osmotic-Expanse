import test from 'node:test';
import assert from 'node:assert/strict';
import { table, diver } from './helpers.js';

test("the host can take a player off the table; their character stays with no player", () => {
  const T = table();
  T.as('p1', { type: 'join', name: 'Ann' });
  const ch = diver(T, 'p2');
  assert.throws(() => T.as('p2', { type: 'player.remove', pid: 'p1' }), /Only the/);
  T.host({ type: 'player.remove', pid: 'p1' });
  assert.equal(T.s.players.p1, undefined);
  T.host({ type: 'player.remove', pid: 'p2' });
  assert.equal(T.s.players.p2, undefined);
  assert.ok(T.s.chars[ch.id], 'the character stays in the party');
  assert.equal(T.s.chars[ch.id].playerId, null);
  assert.throws(() => T.host({ type: 'player.remove', pid: 'p2' }), /not at the table/);
  T.as('p1', { type: 'join', name: 'Ann' });
  assert.equal(T.s.players.p1.name, 'Ann', 'a removed player can join again');
});
