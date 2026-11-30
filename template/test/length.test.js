import test from 'node:test';
import assert from 'node:assert/strict';
import { table } from './helpers.js';
import { lengthOf, lengthLine, wordLimit } from '../brain/length.js';
import { checkNarration, briefing } from '../brain/director.js';
import { mod } from './helpers.js';

test("anyone at the table picks short, standard or long replies; the Director's brief and its length check follow", () => {
  const T = table();
  T.as('p1', { type: 'join', name: 'Ann' });
  assert.equal(lengthOf(T.s), 'standard');
  assert.equal(lengthLine(T.s), '');
  T.as('p1', { type: 'reply.length', length: 'short' });
  assert.equal(T.s.replyLength, 'short');
  assert.match(T.s.story.at(-1).text, /Ann asked for short replies/);
  assert.match(briefing(T.s, mod, {}), /REPLY LENGTH: the table chose Short/);
  const ninety = `${'word '.repeat(89)}what now?`;
  assert.ok(checkNarration(ninety, T.s, mod).some((f) => /^Long/.test(f.text)), 'short: 90 words is too long');
  T.s = { ...T.s, replyLength: 'long' };
  assert.equal(wordLimit(T.s, 140), 300);
  assert.ok(!checkNarration(`${'word '.repeat(200)}what now?`, T.s, mod).some((f) => /^Long/.test(f.text)), 'long: 200 words is fine');
  assert.throws(() => T.as('p1', { type: 'reply.length', length: 'huge' }), /short, standard or long/);
});

test("the host picks the Director's face for every screen; players cannot", () => {
  const T = table();
  T.as('p1', { type: 'join', name: 'Ann' });
  assert.equal(T.s.face, undefined);
  T.host({ type: 'face.set', face: 'turtle' });
  assert.equal(T.s.face, 'turtle');
  assert.throws(() => T.as('p1', { type: 'face.set', face: 'man' }), /Only the Director/);
  assert.throws(() => T.host({ type: 'face.set', face: 'dragon' }), /not one of the Director's/);
  T.host({ type: 'face.set', face: 'pictures' });
  assert.equal(T.s.face, 'pictures');
});
