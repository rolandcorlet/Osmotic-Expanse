// Who reads the story aloud, and the secure address a phone needs for its microphone (Roly, 16 Dec: "there is
// no voice narration and no voice input"). The server runs for real, with a throwaway save folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import https from 'node:https';

const here = join(dirname(fileURLToPath(import.meta.url)), '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('the table screen is known to be open or not, and the same game answers over https', async () => {
  const saves = mkdtempSync(join(tmpdir(), 'dnd-voice-')); const port = 20000 + Math.floor(Math.random() * 20000);
  const p = spawn(process.execPath, ['server.js', '--port', String(port), '--saves', saves, '--no-library'], { cwd: here, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`; const table = new AbortController();
  const poll = async () => (await (await fetch(`${base}/api/poll?role=player&pid=ann`)).json()).tableOpen;
  try {
    let info = null;
    for (let i = 0; i < 60 && !(info && info.securePort); i++) { await wait(250); info = await fetch(`${base}/api/info`).then((r) => r.json(), () => null); }
    assert.equal(info && info.securePort, port + 1);
    assert.equal(await poll(), false, 'nobody reads for the room: the players\' own screens do');
    await fetch(`${base}/api/events?role=table`, { signal: table.signal });
    assert.equal(await poll(), true, 'a table screen is open: it reads for the room');
    table.abort();
    for (let i = 0; i < 20 && await poll(); i++) await wait(100);
    assert.equal(await poll(), false, 'it closed: the players\' screens take over again');
    const { cert } = JSON.parse(readFileSync(join(saves, 'secure.json'), 'utf8'));
    const page = await new Promise((res, rej) => https.get({ host: 'localhost', family: 4, port: port + 1, path: '/api/info', ca: cert, agent: false }, (r) => { let t = ''; r.on('data', (d) => { t += d; }); r.on('end', () => res(JSON.parse(t))); }).on('error', rej));
    assert.equal(page.title, info.title);
  } finally {
    const gone = new Promise((r) => p.on('exit', r)); p.kill(); await gone; rmSync(saves, { recursive: true, force: true });
  }
});
