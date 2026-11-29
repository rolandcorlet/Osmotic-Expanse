import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newSession, apply } from '../engine/ledger.js';
import { makeRng } from '../engine/dice.js';
import { scenario } from '../data/first-carve.js';

const bestiary = JSON.parse(readFileSync(new URL('../data/bestiary.json', import.meta.url), 'utf8'));
const rng = makeRng(5);
const ctx = (role, pid) => ({ role, pid, rng, now: 0, scenario, bestiary });

test("the host can take a player off the table; their organism stays for the Director", () => {
  let s = newSession(scenario);
  s = apply(s, { type: 'join', name: 'Roly' }, ctx('player', 'p1'));
  s = apply(s, { type: 'join', name: 'Sam' }, ctx('player', 'p2'));
  s = apply(s, { type: 'zero.agree' }, ctx('player', 'p2'));
  s = apply(s, { type: 'claim', organismId: 'wall', name: 'Bresk' }, ctx('player', 'p2'));
  assert.throws(() => apply(s, { type: 'player.remove', pid: 'p1' }, ctx('player', 'p2')));
  s = apply(s, { type: 'player.remove', pid: 'p1' }, ctx('host', null));
  assert.equal(s.players.p1, undefined);
  s = apply(s, { type: 'player.remove', pid: 'p2' }, ctx('host', null));
  assert.equal(s.players.p2, undefined);
  assert.ok(s.organisms.wall, 'the organism stays');
  assert.equal(s.organisms.wall.playerId, null);
  assert.throws(() => apply(s, { type: 'player.remove', pid: 'p2' }, ctx('host', null)), /not at the table/);
  s = apply(s, { type: 'join', name: 'Sam' }, ctx('player', 'p2'));
  assert.equal(s.players.p2.organismId, null, 'a removed player can join again, fresh');
});
