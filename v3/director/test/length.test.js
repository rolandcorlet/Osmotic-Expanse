import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newSession, apply } from '../engine/ledger.js';
import { makeRng } from '../engine/dice.js';
import { scenario } from '../data/first-carve.js';
import { briefing, checkNarration } from '../brain/director.js';

const bestiary = JSON.parse(readFileSync(new URL('../data/bestiary.json', import.meta.url), 'utf8'));
const rng = makeRng(3);
const ctx = (role, pid) => ({ role, pid, rng, now: 0, scenario, bestiary });

test("anyone at the table, the table screen too, picks short, standard or long replies; the brief and the length check follow", () => {
  let s = newSession(scenario);
  s = apply(s, { type: 'join', name: 'Roly' }, ctx('player', 'p1'));
  s = apply(s, { type: 'reply.length', length: 'short' }, ctx('player', 'p1'));
  assert.equal(s.replyLength, 'short');
  assert.match(briefing(s, scenario, bestiary), /REPLY LENGTH: the table chose Short/);
  assert.ok(checkNarration(`${'word '.repeat(120)}what now?`, s).some((f) => /^Long/.test(f.text)));
  s = apply(s, { type: 'reply.length', length: 'long' }, ctx('table', null));
  assert.equal(s.replyLength, 'long');
  assert.ok(!checkNarration(`${'word '.repeat(200)}what now?`, s).some((f) => /^Long/.test(f.text)));
  assert.throws(() => apply(s, { type: 'say', text: 'hi' }, ctx('table', null)), /only watches/);
});

test("the host picks the Director's face for every screen; players and the table cannot; a new game keeps it", async () => {
  let s = newSession(scenario);
  s = apply(s, { type: 'join', name: 'Roly' }, ctx('player', 'p1'));
  s = apply(s, { type: 'face.set', face: 'guardian' }, ctx('host', null));
  assert.equal(s.face, 'guardian');
  assert.throws(() => apply(s, { type: 'face.set', face: 'man' }, ctx('player', 'p1')), /Only the host/);
  assert.throws(() => apply(s, { type: 'face.set', face: 'dragon' }, ctx('host', null)), /not one of the Director's/);
  const { restart } = await import('../engine/ledger.js');
  assert.equal(restart(s, scenario).face, 'guardian');
});
