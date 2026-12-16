import test from 'node:test';
import assert from 'node:assert/strict';
import { table, diver, mod } from './helpers.js';
import { restart } from '../engine/ledger.js';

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

test('a new player asks for a character whose player is here: that player or the host answers, and nobody else', () => {
  const T = table();
  const ch = diver(T, 'p1');
  T.as('p2', { type: 'join', name: 'Nia' });
  T.as('p3', { type: 'join', name: 'Keith' });
  T.as('p2', { type: 'char.ask', charId: ch.id });
  assert.equal(T.s.chars[ch.id].playerId, 'p1', 'asking changes nothing');
  for (const who of ['p2', 'p3']) assert.throws(() => T.as(who, { type: 'char.answer', charId: ch.id, pid: 'p2', yes: true }), /can answer/);
  assert.throws(() => T.ai({ type: 'char.answer', charId: ch.id, pid: 'p2', yes: true }), /player or the host/);
  T.host({ type: 'char.answer', charId: ch.id, pid: 'p2', yes: false });
  assert.equal(T.s.takeAsks[0].refused, true);
  T.as('p2', { type: 'char.ask', charId: ch.id });
  T.as('p1', { type: 'char.answer', charId: ch.id, pid: 'p2', yes: true });
  assert.equal(T.s.chars[ch.id].playerId, 'p2');
  assert.equal(T.s.players.p2.charId, ch.id);
  assert.equal(T.s.players.p1.charId, null);
  assert.deepEqual(T.s.takeAsks, []);
});

test('the host deletes a character: off the party, the fight and the map; the AI cannot', () => {
  const T = table();
  const a = diver(T, 'p1'); const b = diver(T, 'p2', 1);
  T.host({ type: 'creature.add', base: mod.bestiary.creatures[0].id, count: 1 });
  T.host({ type: 'fight.start' });
  assert.throws(() => T.as('p1', { type: 'char.delete', charId: a.id }), /Only the/);
  assert.throws(() => T.ai({ type: 'char.delete', charId: a.id }), /Only the host/);
  T.host({ type: 'char.delete', charId: a.id });
  assert.deepEqual(Object.keys(T.s.chars), [b.id]);
  assert.equal(T.s.players.p1.charId, null);
  assert.ok(T.s.fight && !T.s.fight.order.some((o) => o.key === `char:${a.id}`));
  assert.ok(!T.s.map.at[`char:${a.id}`]);
  T.as('p1', { type: 'char.pregen', index: 0 });
  assert.equal(Object.keys(T.s.chars).length, 2, 'the player can choose again');
});

test('giving a player another character leaves their first one free', () => {
  const T = table();
  const a = diver(T, 'p1'); const b = diver(T, 'p2', 1);
  T.host({ type: 'char.release', charId: b.id, playerId: 'p1' });
  assert.equal(T.s.chars[a.id].playerId, null);
  T.as('p2', { type: 'char.take', charId: a.id });
  assert.equal(T.s.players.p2.charId, a.id);
});

test('restarting: the players stay, the characters come back whole or not at all', () => {
  const T = table();
  const a = diver(T, 'p1');
  T.s.chars[a.id].health = 1; T.s.chars[a.id].strain = 2; T.s.hostNotes = 'mind the well';
  T.s.quests[0].done = true;
  const keep = restart(T.s, mod); const fresh = restart(T.s, mod, { keepCharacters: false });
  assert.equal(keep.chars[a.id].health, keep.chars[a.id].healthMax);
  assert.equal(keep.chars[a.id].strain, 0);
  assert.equal(keep.players.p1.charId, a.id);
  assert.equal(keep.quests[0].done, false);
  assert.equal(keep.hostNotes, 'mind the well');
  assert.notEqual(keep.gameId, undefined);
  assert.deepEqual(fresh.chars, {});
  assert.equal(fresh.players.p1.charId, null);
});
