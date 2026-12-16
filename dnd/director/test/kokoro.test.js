// Kokoro, the natural voice: used by itself whenever it runs on this computer, and never missed when it does not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createVoice, TEST_LINE } from '../brain/voice.js';

function make(saved = null) {
  const saveDir = mkdtempSync(join(tmpdir(), 'kokoro-'));
  if (saved) writeFileSync(join(saveDir, 'voice.json'), JSON.stringify(saved));
  const K = { up: true, asked: [], told: 0 };
  const fetchImpl = async (url, opt = {}) => {
    if (!K.up) throw new Error('refused');
    if (url.endsWith('/audio/voices')) return new Response(JSON.stringify({ voices: [{ id: 'bm_fable' }, 'af_heart', 'not a voice'] }));
    K.asked.push([url, JSON.parse(opt.body), opt.headers]);
    return new Response('mp3', { headers: { 'content-type': 'audio/mpeg' } });
  };
  return { K, saveDir, v: createVoice({ saveDir, fetchImpl, getState: () => ({ story: [] }) }) };
}

test('with nothing set up, Kokoro speaks when it is running and the screens speak when it is not', async () => {
  const { K, v } = make();
  assert.equal(v.publicView().out, 'browser', 'not found yet');
  await v.watch(() => { K.told += 1; });
  assert.equal(v.publicView().out, 'server');
  assert.deepEqual(v.hostView().kokoro, { ready: true, voices: ['bm_fable', 'af_heart'] });
  assert.equal(K.told, 1, 'the screens are told');
  assert.ok((await v.say(TEST_LINE)).ok);
  assert.equal(K.asked[0][1].voice, 'bm_fable');
  K.up = false;
  v.configure({ out: { speed: 1.1 } });
  assert.equal((await v.say(TEST_LINE)).ok, false);
  await v.look();
  assert.equal(v.publicView().out, 'browser');
  assert.equal(K.told, 2);
});

test('an empty voice name is never sent, and older settings move to Kokoro once', async () => {
  const { K, v, saveDir } = make({ out: { engine: 'server', url: 'http://localhost:8880/v1', voice: '', model: 'kokoro' } });
  await v.watch(() => {});
  assert.equal(v.hostView().out.engine, 'auto');
  await v.say(TEST_LINE);
  assert.equal(K.asked[0][1].voice, 'bm_fable', 'Kokoro refuses an empty one');
  v.configure({ out: { engine: 'browser' } });
  assert.equal(createVoice({ saveDir, getState: () => ({ story: [] }) }).hostView().out.engine, 'browser', 'the host\'s own choice stays');
});

test('another speech server and its key are left as they are, and the key never goes to Kokoro', async () => {
  const { v, K } = make({ out: { engine: 'server', url: 'https://speech.example/v1', voice: 'x', key: 'secret' } });
  await v.watch(() => {});
  assert.equal(v.hostView().out.engine, 'server');
  v.configure({ out: { engine: 'auto' } });
  await v.say(TEST_LINE);
  assert.ok(K.asked[0][0].startsWith('http://127.0.0.1:8880/') && !K.asked[0][2].authorization);
});
