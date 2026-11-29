// The Director's face (public/avatar.js): the pieces that need no screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { moodOf, wordTimes, sayTime } from '../public/avatar.js';

test("the story's moments give the face a mood; ordinary lines give none", () => {
  assert.equal(moodOf('A fight! Order: Moll (12), Glass eel 1 (9).'), 'alarmed');
  assert.equal(moodOf('Bryn rolls a natural 20.'), 'surprised');
  assert.equal(moodOf('Ivo Glim: a fumble.'), 'facepalm');
  assert.equal(moodOf('Sefa Rook dies.'), 'prayToGod');
  assert.equal(moodOf('Quest complete: Raise the glass bell.'), 'happy');
  assert.equal(moodOf('The party reaches The Causeway.'), '');
});
test("a line's words are spread over the time it takes to say, in order", () => {
  const t = wordTimes('The tide turns, and the lamps gutter.', 3);
  assert.equal(t.length, 7);
  for (let i = 1; i < t.length; i++) assert.ok(t[i].start >= t[i - 1].end);
  assert.ok(t.at(-1).end <= 3);
  assert.ok(sayTime('one two three four five six seven eight nine ten.') > 3);
});
