import test from 'node:test';
import assert from 'node:assert/strict';
import { table, hero, adventure } from './helpers.js';
import { restart } from '../engine/ledger.js';

test("the DM can take a player off the table; their character stays, free to take over", () => {
  const T = table();
  T.as('p1', { type: 'join', name: 'Roly' });
  const pc = hero(T, 'p2', 'Bram');
  assert.throws(() => T.as('p2', { type: 'player.remove', pid: 'p1' }), /Only the Dungeon Master/);
  T.host({ type: 'player.remove', pid: 'p1' });
  assert.equal(T.s.players.p1, undefined);
  T.host({ type: 'player.remove', pid: 'p2' });
  assert.equal(T.s.players.p2, undefined);
  assert.equal(T.s.pcs[pc.id].playerId, null);
  assert.ok(T.s.pcs[pc.id].open, 'someone else can take the character over');
  T.as('p3', { type: 'join', name: 'Keith' });
  T.as('p3', { type: 'pc.take', pcId: pc.id });
  assert.equal(T.s.pcs[pc.id].playerId, 'p3');
});

test('a new player asks for a character whose player is here: that player or the DM answers, and nobody else', () => {
  const T = table();
  const pc = hero(T, 'p1', 'Bram');
  T.as('p2', { type: 'join', name: 'Nia' });
  T.as('p3', { type: 'join', name: 'Keith' });
  assert.throws(() => T.as('p2', { type: 'pc.take', pcId: pc.id }), /has not offered/);
  T.as('p2', { type: 'pc.ask', pcId: pc.id });
  assert.equal(T.s.pcs[pc.id].playerId, 'p1', 'asking changes nothing');
  for (const who of ['p2', 'p3']) assert.throws(() => T.as(who, { type: 'pc.answer', pcId: pc.id, pid: 'p2', yes: true }), /can answer/);
  assert.throws(() => T.ai({ type: 'pc.answer', pcId: pc.id, pid: 'p2', yes: true }), /player or the DM/);
  T.as('p1', { type: 'pc.answer', pcId: pc.id, pid: 'p2', yes: false });
  assert.equal(T.s.takeAsks[0].refused, true, 'the one who asked is told');
  T.as('p2', { type: 'pc.ask', pcId: pc.id });
  T.host({ type: 'pc.answer', pcId: pc.id, pid: 'p2', yes: true });
  assert.equal(T.s.pcs[pc.id].playerId, 'p2');
  assert.equal(T.s.players.p2.pcId, pc.id);
  assert.equal(T.s.players.p1.pcId, null);
  assert.deepEqual(T.s.takeAsks, []);
});

test('the DM deletes a character: out of the party and the fight, the player stays; the AI cannot', () => {
  const T = table();
  const a = hero(T, 'p1', 'Bram'); const b = hero(T, 'p2', 'Nia');
  T.as('p3', { type: 'join', name: 'Keith' });
  T.as('p3', { type: 'pc.ask', pcId: a.id });
  T.host({ type: 'foe.add', monster: 'goblin', count: 1 });
  T.host({ type: 'fight.start', auto: true });
  assert.throws(() => T.as('p1', { type: 'pc.retire', pcId: a.id }), /Only the Dungeon Master/);
  assert.throws(() => T.ai({ type: 'pc.retire', pcId: a.id }), /Only the DM/);
  T.host({ type: 'pc.retire', pcId: a.id });
  assert.deepEqual(Object.keys(T.s.pcs), [b.id]);
  assert.ok(T.s.players.p1 && T.s.players.p1.pcId === null);
  assert.ok(!T.s.fight || !T.s.fight.order.some((o) => o.key === `pc:${a.id}`));
  assert.ok(!(T.s.map.at || {})[`pc:${a.id}`]);
  assert.deepEqual(T.s.takeAsks, []);
  T.as('p1', { type: 'pc.create', input: { ...a.input, name: 'Bram' } });
  assert.equal(Object.keys(T.s.pcs).length, 2, 'the player can make another, even with the same name');
});

test('giving a player another character leaves their first one free for someone else', () => {
  const T = table();
  const a = hero(T, 'p1', 'Bram'); const b = hero(T, 'p2', 'Nia');
  T.host({ type: 'pc.assign', pcId: b.id, pid: 'p1' });
  assert.equal(T.s.pcs[a.id].playerId, null);
  T.as('p2', { type: 'pc.take', pcId: a.id });
  assert.equal(T.s.players.p2.pcId, a.id);
});

test('restarting: the players stay, the characters come back whole or not at all', () => {
  const T = table();
  const a = hero(T, 'p1', 'Bram');
  T.s.pcs[a.id].hp = 3;
  const keep = restart(T.s, adventure); const fresh = restart(T.s, adventure, { keepCharacters: false });
  assert.equal(keep.pcs[a.id].hp, keep.pcs[a.id].maxHp);
  assert.equal(keep.players.p1.pcId, a.id);
  assert.equal(keep.story.length, 0);
  assert.deepEqual(fresh.pcs, {});
  assert.equal(fresh.players.p1.pcId, null);
});
