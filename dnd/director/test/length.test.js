import test from 'node:test';
import assert from 'node:assert/strict';
import { table, adventure, srd } from './helpers.js';
import { briefing, checkNarration } from '../brain/director.js';

test("anyone at the table picks short, standard or long replies; the Director's brief and its length check follow", () => {
  const T = table();
  T.as('p1', { type: 'join', name: 'Roly' });
  T.as('p1', { type: 'reply.length', length: 'short' });
  assert.equal(T.s.replyLength, 'short');
  assert.match(briefing(T.s, adventure, srd), /REPLY LENGTH: the table chose Short/);
  assert.ok(checkNarration(`${'word '.repeat(89)}Bryn, what do you do?`, T.s).some((f) => /^Long/.test(f.text)));
  T.host({ type: 'reply.length', length: 'long' });
  assert.ok(!checkNarration(`${'word '.repeat(200)}Bryn, what do you do?`, T.s).some((f) => /^Long/.test(f.text)));
  assert.throws(() => T.as('p1', { type: 'reply.length', length: 'huge' }), /short, standard or long/);
});
