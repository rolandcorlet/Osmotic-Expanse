// The Director's face (public/avatar.js): the pieces that need no screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { moodOf, wordTimes, sayTime, mouthShapes } from '../public/avatar.js';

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

test("the mouth follows the spelling: shut for m, b, p; lip on teeth for f; wide for a; widest when shouted", () => {
  assert.deepEqual(mouthShapes('mum'), [0, 0.27, 0]);
  assert.equal(mouthShapes('Bam')[0], 0);
  assert.equal(mouthShapes('five')[0], 0.15);
  assert.ok(mouthShapes('cat').includes(0.7));
  assert.ok(mouthShapes('Halt!').includes(1));
  assert.deepEqual(mouthShapes('...'), [0.4]);
});
test("the new moods: a wince at damage, a raised brow at a lie, a whistle at a rest", () => {
  assert.equal(moodOf('Bram takes 7 slashing damage.'), 'grimacing');
  assert.equal(moodOf('The Tidewife loses 4 Segments.'), 'grimacing');
  assert.equal(moodOf('Moll rolls Insight: 14.'), 'eyebrowRaised');
  assert.equal(moodOf('The party finishes a long rest.'), 'whistling');
  assert.equal(moodOf('Bryn rolls a natural 20 and the ghoul takes 12 damage.'), 'surprised');
});

test("the 3D head's mouth: shut for m, round for oo, wide for a", async () => {
  const { sounds } = await import('../public/face3d.js');
  assert.deepEqual(sounds('mum')[0], [0, 0]);
  assert.ok(sounds('moon').some(([open, round]) => round === 1 && open > 0));
  assert.ok(sounds('cat').some(([open]) => open >= 0.7));
});

test('the faces to choose from: the seven heads and the pictures; an unknown face is the man', async () => {
  const { FACES, faceOf } = await import('../public/avatar.js');
  assert.deepEqual(FACES.map(([id]) => id), ['man', 'bust', 'guardian', 'pirate', 'gorilla', 'turtlebust', 'turtle', 'pictures']);
  assert.equal(faceOf({ face: 'pirate' }), 'pirate');
  assert.equal(faceOf({ face: 'dragon' }), 'man');
  assert.equal(faceOf(null), 'man');
});
