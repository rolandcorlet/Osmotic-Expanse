// The Director host, prototype. Run it on one computer; every phone, tablet and
// laptop on the same network opens the address it prints.
//
//   node server.js              start, or carry on the saved session
//   node server.js --new        start a fresh session
//   node server.js --port 9000  use another port
//   node server.js --online     also open a link for players outside your network
//                               (needs the free cloudflared program)
//   node server.js --public-url https://example  show this address as the outside link
//                               (for your own port forward or tunnel)
//
// No installs: this file uses only what ships with Node 18 or later.

import http from 'node:http';
import os from 'node:os';
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';

import { newSession, newGameId, restart, apply, viewFor, RuleError } from './engine/ledger.js';
import { createMemory } from './brain/memory.js';
import { systemRng } from './engine/dice.js';
import { vectorById, vectorList, DEFAULT_VECTOR } from './data/vectors.js';
import { loadBestiary } from './data/bestiary-all.js';
import { createDirector } from './brain/manager.js';
import { createVoice } from './brain/voice.js';
import { createSlots } from './slots.js';
import { createMapStore, MAX_PICTURE } from './mapfiles.js';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : dflt; };

const PORT = Number(opt('--port', process.env.PORT || 8787));
const SAVE_DIR = opt('--saves', join(here, 'saves'));
const SAVE = join(SAVE_DIR, 'session.json');
const bestiary = loadBestiary();
// Everything said in each game, kept on disk and searched (brain/memory.js).
const memory = createMemory({ dir: join(SAVE_DIR, 'games') });
// The maps' pictures (a battle map, a travel map), kept with the saved games and named by their contents.
const pictures = createMapStore(join(SAVE_DIR, 'maps'));
const voice = createVoice({ saveDir: SAVE_DIR, getState: () => state, alsoSpeakable: (t) => publicSpeech(t) });

// The words a screen may have read aloud besides the Director's narration: everything the
// adventure shows its players, the organisms on offer, and the books every player may open.
// Compared without punctuation or case, so a sentence split on a screen still matches.
const speechNorm = (t) => String(t || '').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
let speechBooks = null;
function publicSpeech(text) {
  const t = speechNorm(text);
  if (t.length < 2) return false;
  if (speechBooks == null) {
    speechBooks = Object.values(BOOK_FILES).filter(([, hostOnly]) => !hostOnly).map(([f]) => {
      try { return speechNorm(readFileSync(join(here, '..', 'books', f), 'utf8')); } catch (e) { return ''; }
    }).join(' | ');
  }
  const strings = [];
  const walk = (v) => { if (typeof v === 'string') strings.push(v); else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  try { walk(vector.publicScenario(scenario)); } catch (e) { /* no scenario yet */ }
  for (const o of Object.values((state && state.organisms) || {})) strings.push(o.name, o.hand, o.phenotype, o.tie, o.firstMove || '', ...(o.kit || []));
  strings.push('You play one of these. In this world a character is called an organism.');
  return speechNorm(strings.join(' | ')).includes(t) || speechBooks.includes(t);
}
// Saved games: named slots, an autosave, and the Supabase backup copy (slots.js).
const slots = createSlots({
  dir: SAVE_DIR,
  getState: () => state,
  chapters: (gameId) => (gameId ? memory.chapters(gameId) : []),
  describe: (s) => {
    const v = vectorById(s.scenarioId) || vector;
    const site = ((v.scenario.sites || []).find((x) => x.id === (s.scene || {}).siteId) || {}).name || '';
    const players = Object.values(s.players || {}).map((p) => p.name).join(', ');
    return { vector: v.scenario.title, site, players };
  },
});
const rng = systemRng();

// ---------------------------------------------------------------- the session
let hostKey = opt('--host-key', '');
let tableCode = opt('--table-code', '').toUpperCase(); // asked of anyone joining from outside the home network
let publicUrl = opt('--public-url', '').replace(/\/+$/, '');
let state = null;
const history = []; // earlier Ledgers, for the host's Undo
// The Vector being played. A saved session brings its own; --vector chooses one for a fresh start.
let vector = vectorById(opt('--vector', DEFAULT_VECTOR)) || vectorById(DEFAULT_VECTOR);
let scenario = vector.scenario;
function useVector(v) { vector = v; scenario = v.scenario; }

function load() {
  if (!flag('--new') && existsSync(SAVE)) {
    try {
      const saved = JSON.parse(readFileSync(SAVE, 'utf8'));
      const was = saved.state && vectorById(saved.state.scenarioId);
      if (was) {
        useVector(was);
        state = saved.state;
        hostKey = hostKey || saved.hostKey || '';
        tableCode = tableCode || saved.tableCode || '';
      }
    } catch (e) {
      console.log('The saved session could not be read; starting a new one.');
    }
  }
  if (!state) state = newSession(scenario);
  if (!state.gameId) state.gameId = newGameId(); // a game saved before games had their own history
  if (!state.cast) state.cast = {};
  if (!state.improv) state.improv = 'callbacks';
  memory.observe(null, state);
  if (!hostKey) hostKey = randomBytes(3).toString('hex').toUpperCase();
  if (!tableCode) tableCode = Array.from(randomBytes(4), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
  save();
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      mkdirSync(SAVE_DIR, { recursive: true });
      const tmp = `${SAVE}.tmp`;
      writeFileSync(tmp, JSON.stringify({ hostKey, tableCode, savedAt: new Date().toISOString(), state }));
      renameSync(tmp, SAVE);
    } catch (e) {
      console.log(`Could not save the session: ${e.message}`);
    }
  }, 150);
}

// ------------------------------------------------------------- live screens
const screens = new Set(); // { res, role, pid }

let director = null; // the AI Director: created once the session is loaded

// The players whose screens are open now (Roly, 29 Nov: someone logging on could not take over the body of
// a player who was not there). A body whose player is not connected can be stood in for.
// A phone whose live stream is held back asks for the Ledger instead (/api/poll): it is connected too, for 20
// seconds after it last asked (4 Dec, as the D&D Director).
const polled = new Map(); // pid -> when it last asked
const onlinePids = () => {
  const now = Date.now();
  return [...new Set([...[...screens].filter((sc) => sc.role === 'player' && sc.pid).map((sc) => sc.pid), ...[...polled].filter(([, t]) => now - t < 20000).map(([p]) => p)])];
};
function payloadFor(role, pid) {
  const view = { ...viewFor(state, role, pid), online: onlinePids(), voice: voice.publicView(), ...(role === 'host' ? { voiceHost: voice.hostView() } : {}) };
  return director ? { ...view, director: director.view(role) } : view;
}

function send(screen) {
  screen.res.write(`event: state\ndata: ${JSON.stringify(payloadFor(screen.role, screen.pid))}\n\n`);
}

function broadcast() {
  for (const sc of screens) {
    try { send(sc); } catch (e) { screens.delete(sc); }
  }
}

setInterval(() => {
  for (const sc of screens) {
    try { sc.res.write(': still here\n\n'); } catch (e) { screens.delete(sc); }
  }
}, 20000).unref();

// ------------------------------------------------------------------ helpers
// A device on the home network joins freely. Anything arriving from outside it
// (a port forward, or the --online link) must carry the table code.
function isLocal(req) {
  if (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers.forwarded) return false;
  const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (ip === '::1' || ip.startsWith('127.') || ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.')) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  return /^f[cde]/i.test(ip); // private and link-local IPv6
}

function codeOk(q) {
  return String(q.t || '').toUpperCase() === tableCode;
}

function access(req, q) {
  if (q.role === 'host') {
    return q.key && String(q.key).toUpperCase() === hostKey ? { role: 'host' } : { error: 'That host key is not right.', need: 'key' };
  }
  if (!isLocal(req) && !codeOk(q)) return { error: 'This table needs its table code.', need: 'code' };
  return { role: q.role === 'player' && q.pid ? 'player' : 'table' };
}

function addresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const n of list || []) if (n.family === 'IPv4' && !n.internal) out.push(n.address);
  }
  return out;
}

function artFor(blockId) {
  if (!blockId) return null;
  const dir = join(here, 'public', 'creatures');
  const own = join(dir, `${blockId}.webp`);
  if (existsSync(own)) return own;
  const order = String((bestiary[blockId] || {}).order || '').match(/^Order ([IVX]+)/);
  const shared = order ? join(dir, `order-${order[1]}.webp`) : '';
  return shared && existsSync(shared) ? shared : null;
}
const artList = () => Object.fromEntries(Object.keys(bestiary).filter((id) => artFor(id)).map((id) => [id, 1]));

const FILES = {
  '/app.js': ['public/app.js', 'text/javascript'],
  '/gen.js': ['public/gen.js', 'text/javascript'],
  '/membrane.js': ['public/membrane.js', 'text/javascript'],
  '/app.css': ['public/app.css', 'text/css'],
  '/flair.css': ['public/flair.css', 'text/css'],
  '/flair.js': ['public/flair.js', 'text/javascript'],
  '/avatar.js': ['public/avatar.js', 'text/javascript'],
  '/avatar.css': ['public/avatar.css', 'text/css'],
  '/face3d.js': ['public/face3d.js', 'text/javascript'],
  '/map.js': ['public/map.js', 'text/javascript'],
  '/map.css': ['public/map.css', 'text/css'],
  '/engine/map.js': ['engine/map.js', 'text/javascript'],
  '/engine/rules.js': ['engine/rules.js', 'text/javascript'],
  '/engine/odds.js': ['engine/odds.js', 'text/javascript'],
  '/engine/bursts.js': ['engine/bursts.js', 'text/javascript'],
  '/engine/words.js': ['engine/words.js', 'text/javascript'],
  '/data/chargen/model.generated.js': ['data/chargen/model.generated.js', 'text/javascript'],
  '/data/chargen/build.js': ['data/chargen/build.js', 'text/javascript'],
  '/data/apparatus.js': ['data/apparatus.js', 'text/javascript'],
};
const PAGES = new Set(['/', '/table', '/play', '/host']);
// id -> [file in v3/books, host only]
const BOOK_FILES = {
  'quick-start': ['PLAYERS-QUICK-START-v3.md', false],
  core: ['CORE-RULEBOOK-v3.md', false],
  atlas: ['PLAYERS-ATLAS-v3.md', false],
  society: ['SOCIETY-RULES-AND-SOCIAL-NORMS-v3.md', false],
  quorum: ['QUORUM-v3.md', false],
  bestiary: ['LYTIC-BESTIARY-v3.md', true],
  codex: ['DIRECTORS-CODEX-v3.md', true],
};

function json(res, code, body) {
  const text = JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 65536) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

// Raw bytes (a clip from the talk button), capped.
function readBytes(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function act(role, pid, action) {
  if (action.type === 'undo') {
    if (role !== 'host') throw new RuleError('Only the host can undo.');
    if (!history.length) throw new RuleError('Nothing to undo.');
    const seq = state.seq;
    const was = state;
    state = history.pop();
    const undoneAfter = state.seq;
    state.seq = seq + 1; // screens must see a newer Ledger, never an older one
    useVector(vectorById(state.scenarioId) || vector); // undoing a new game brings its Vector back
    changed(was, state, { undoneAfter });
    return;
  }
  if (action.type === 'session.new') {
    if (role !== 'host') throw new RuleError('Only the host can start a new game.');
    const next = action.vectorId ? vectorById(action.vectorId) : vector;
    if (!next) throw new RuleError(`There is no Vector called "${action.vectorId}".`);
    if (director && director.busy && director.busy()) throw new RuleError('The Director is in the middle of a turn. Wait for it, or set it to Off, then start the new game.');
    history.push(state);
    const seq = state.seq;
    const old = state;
    useVector(next);
    state = restart(old, scenario, { keepPlayers: !!action.keepPlayers, carry: action.carry !== false });
    state.seq = seq + 1;
    if (director) director.reset();
    changed(old, state);
    return;
  }
  const next = apply(state, action, { role, pid, rng, now: Date.now(), scenario, bestiary, online: onlinePids() });
  history.push(state);
  if (history.length > 60) history.shift();
  const prev = state;
  state = next;
  changed(prev, state);
}

// Load a saved game in place of this one. Undo brings this one back.
function loadSaved(rec) {
  if (director && director.busy && director.busy()) throw new RuleError('The Director is in the middle of a turn. Wait for it, or set it to Off, then load the game.');
  const was = vectorById(rec.state && rec.state.scenarioId);
  if (!was) throw new RuleError('That saved game is from a Vector this Director does not have.');
  history.push(state);
  const old = state;
  const seq = state.seq;
  useVector(was);
  state = rec.state;
  state.seq = seq + 1;
  if (!state.cast) state.cast = {};
  if (!state.improv) state.improv = 'callbacks';
  // A game restored from the backup brings its chronicle with it.
  if (state.gameId && !memory.chapters(state.gameId).length) for (const ch of rec.chapters || []) memory.addChapter(state.gameId, ch);
  if (director) director.reset();
  changed(old, state);
  save();
  broadcast();
}

// Every change to the Ledger goes into the game's history. Leaving a site closes a chapter.
function changed(prev, next, opts = {}) {
  memory.observe(prev, next, opts);
  if (opts.undoneAfter == null && prev && director && prev.gameId === next.gameId && prev.scene.siteId !== next.scene.siteId) {
    director.chapter({ siteId: prev.scene.siteId, why: 'left' });
  }
}

// The Director's finished turn becomes the live Ledger.
function commit(next) {
  history.push(state);
  if (history.length > 60) history.shift();
  const prev = state;
  state = next.seq > state.seq ? next : { ...next, seq: state.seq + 1 };
  changed(prev, state);
  save();
  broadcast();
}

// Player actions the Director should answer.
const ANSWERED = { say: 'a player spoke', roll: 'a roll was made', 'turn.end': 'a turn ended' };

// ------------------------------------------------------------------- server
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const q = Object.fromEntries(url.searchParams);
  try {
    if (req.method === 'GET' && PAGES.has(url.pathname)) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(readFileSync(join(here, 'public', 'index.html')));
      return;
    }
    // v3: creature pictures for the player and table screens. A block with no portrait of its own
    // falls back to its Order's picture where one exists.
    if (req.method === 'GET' && url.pathname.startsWith('/creatures/')) {
      const file = artFor((url.pathname.match(/^\/creatures\/([a-z0-9-]+)\.webp$/) || [])[1]);
      if (!file) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': 'image/webp', 'cache-control': 'public, max-age=86400' });
      res.end(readFileSync(file));
      return;
    }
    // A map picture (named by its contents, so no name can be guessed).
    if (req.method === 'GET' && url.pathname.startsWith('/maps/')) {
      const pic = pictures.get(url.pathname.slice(6));
      if (!pic) { json(res, 404, { ok: false, error: 'No such picture.' }); return; }
      res.writeHead(200, { 'content-type': pic.type, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' });
      res.end(pic.bytes);
      return;
    }
    // The host imports a picture for a map: the bytes come raw, and only a real image is kept.
    if (req.method === 'POST' && url.pathname === '/api/map/upload') {
      if (!(q.key && String(q.key).toUpperCase() === hostKey)) { json(res, 403, { ok: false, error: 'Only the host can import maps.' }); return; }
      const parts = []; let size = 0;
      try { for await (const ch of req) { size += ch.length; if (size > MAX_PICTURE) throw new Error('big'); parts.push(ch); } } catch (e) { json(res, 200, { ok: false, error: 'That picture is too big (25 MB at most).' }); return; }
      try { json(res, 200, { ok: true, url: pictures.put(Buffer.concat(parts)) }); } catch (e) { json(res, 200, { ok: false, error: e.message }); }
      return;
    }
    // The Director's face (public/avatar): the pictures do not change, so a phone keeps them a day.
    // The 3D heads (public/avatar/man, bust, guardian, pirate, turtle, turtlebust, gorilla) and the part of three.js they need: a day too.
    const head = /^\/avatar\/((?:man|bust|guardian|pirate|turtle|turtlebust|gorilla)\/(?:head-(?:full|mobile)\.glb|poster-(?:full|mobile)\.webp)|three-face\.js)$/.exec(url.pathname);
    if (req.method === 'GET' && head && existsSync(join(here, 'public', 'avatar', head[1]))) {
      const type = head[1].endsWith('.glb') ? 'model/gltf-binary' : head[1].endsWith('.js') ? 'text/javascript' : 'image/webp';
      res.writeHead(200, { 'content-type': type, 'cache-control': 'public, max-age=86400' });
      res.end(readFileSync(join(here, 'public', 'avatar', head[1])));
      return;
    }
    const pose = /^\/avatar\/(full|mobile)\/([A-Za-z_0-9]+)\.webp$/.exec(url.pathname);
    if (req.method === 'GET' && pose && existsSync(join(here, 'public', 'avatar', pose[1], `${pose[2]}.webp`))) {
      res.writeHead(200, { 'content-type': 'image/webp', 'cache-control': 'public, max-age=86400' });
      res.end(readFileSync(join(here, 'public', 'avatar', pose[1], `${pose[2]}.webp`)));
      return;
    }
    if (req.method === 'GET' && FILES[url.pathname]) {
      const [file, type] = FILES[url.pathname];
      res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
      res.end(readFileSync(join(here, file)));
      return;
    }
    // v3: the books the game shows on its Books tab. The Codex and the Bestiary are for the host only.
    if (req.method === 'GET' && url.pathname.startsWith('/books/')) {
      const id = (url.pathname.match(/^\/books\/([a-z-]+)\.md$/) || [])[1];
      const book = BOOK_FILES[id];
      if (!book) { res.writeHead(404); res.end(); return; }
      if (book[1] && !access(req, { ...q, role: 'host' }).role) { json(res, 403, { error: 'Only the host can read this book.' }); return; }
      const file = join(here, '..', 'books', book[0]);
      if (!existsSync(file)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' });
      res.end(readFileSync(file));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/info') {
      const out = { title: scenario.title, port: PORT, addresses: addresses(), voice: voice.publicView() };
      const isHost = !!(q.key && String(q.key).toUpperCase() === hostKey);
      const trusted = isLocal(req) || codeOk(q) || isHost;
      if (trusted && publicUrl) out.online = `${publicUrl}/play?t=${tableCode}`;
      // Every way in, for each screen (Roly, 27 Nov): players, the table screen and (for the host only) the host
      // console, on this network and from anywhere when the --online link is up.
      const lan = addresses()[0] || 'localhost';
      out.links = {
        lan: { play: `http://${lan}:${PORT}/play`, table: `http://${lan}:${PORT}/table`, ...(isHost ? { host: `http://${lan}:${PORT}/host?key=${hostKey}` } : {}) },
        online: trusted && publicUrl ? { play: `${publicUrl}/play?t=${tableCode}`, table: `${publicUrl}/table?t=${tableCode}`, ...(isHost ? { host: `${publicUrl}/host?key=${hostKey}` } : {}) } : null,
        code: trusted ? tableCode : '',
      };
      json(res, 200, out);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/scenario') {
      const who = access(req, q);
      if (!who.role) { json(res, 403, who); return; }
      const role = who.role;
      if (role === 'host') {
        const blocks = Object.values(bestiary).map((b) => ({
          id: b.id, name: b.name, order: b.order, cls: b.cls, tier: b.tier, statLine: b.statLine, traits: b.traits,
          special: b.special, weakness: b.weakness, harvest: b.harvest, tactics: b.tactics, segments: b.segments,
        }));
        json(res, 200, { ...scenario, bestiary: blocks, vectors: vectorList(), voice: voice.hostView(), art: artList() });
      } else {
        json(res, 200, { ...vector.publicScenario(scenario), art: artList() });
      }
      return;
    }
    // The same view as the live stream, fetched once: the page falls back to this when a tunnel or proxy holds the stream back.
    if (req.method === 'GET' && url.pathname === '/api/poll') {
      const who = access(req, q);
      if (!who.role) { json(res, 403, who); return; }
      if (q.pid) polled.set(q.pid, Date.now());
      json(res, 200, payloadFor(who.role, q.pid || null));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/events') {
      const who = access(req, q);
      if (!who.role) { json(res, 403, who); return; }
      const role = who.role;
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write(': ' + ' '.repeat(2048) + '\n\n'); // padding so a buffering proxy flushes the first event
      const screen = { res, role, pid: q.pid || null };
      screens.add(screen);
      // Who is connected changes who can be stood in for: every screen hears when a player comes or goes.
      if (screen.role === 'player' && screen.pid) broadcast(); else send(screen);
      req.on('close', () => { screens.delete(screen); if (screen.role === 'player' && screen.pid) broadcast(); });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/action') {
      const body = await readBody(req);
      const who = access(req, body);
      if (!who.role) { json(res, 403, who); return; }
      const role = who.role;
      try {
        act(role, body.pid || null, body.action || {});
      } catch (e) {
        if (e instanceof RuleError || /dice|die/i.test(e.message)) { json(res, 200, { ok: false, error: e.message }); return; }
        throw e;
      }
      save();
      broadcast();
      const type = (body.action || {}).type;
      if (director && ANSWERED[type] && (role === 'player' || type === 'say')) director.playerActed(ANSWERED[type]);
      if (director && type === 'standin.take' && director.recap) director.recap(String(body.action.organismId || '')).then(() => {}, () => {});
      json(res, 200, { ok: true, seq: state.seq });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/voice/say') {
      const body = await readBody(req);
      const who = access(req, body);
      if (!who.role) { json(res, 403, who); return; }
      const out = await voice.say(body.text);
      if (!out.ok) { json(res, 200, out); return; }
      res.writeHead(200, { 'content-type': out.type, 'cache-control': 'no-store' });
      res.end(out.bytes);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/voice/hear') {
      const who = access(req, q);
      if (who.role !== 'player') { json(res, 403, who.role ? { error: 'Only a seated player can talk.' } : who); return; }
      let bytes;
      try { bytes = await readBytes(req, voice.limits.MAX_CLIP); } catch (e) { json(res, 200, { ok: false, error: 'That was too long. Keep it under about a minute.' }); return; }
      json(res, 200, await voice.hear(bytes, String(req.headers['content-type'] || 'audio/webm').split(';')[0]));
      return;
    }
    // Saved games, for the host's Saves tab.
    if (req.method === 'POST' && url.pathname === '/api/saves') {
      const body = await readBody(req);
      const who = access(req, { ...body, role: 'host' });
      if (!who.role) { json(res, 403, who); return; }
      const out = { ok: true };
      try {
        switch (body.op) {
          case 'save': out.saved = await slots.save(body.name); break;
          case 'load': loadSaved(slots.read(String(body.id || ''))); break;
          case 'delete': slots.remove(String(body.id || '')); break;
          case 'config': slots.configure({ url: body.url, key: body.secret }); break; // `key` is the host key
          case 'test': await slots.test(); break;
          case 'pushAll': out.copied = await slots.pushAll(); break;
          case 'cloudList': out.cloudSlots = await slots.cloudList(); break;
          case 'restore': out.restored = await slots.restore(String(body.id || '')); break;
          default: break;
        }
      } catch (e) {
        out.ok = false;
        out.error = e.message;
      }
      out.slots = slots.list();
      out.cloud = slots.cloudView();
      json(res, 200, out);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/director') {
      const body = await readBody(req);
      const who = access(req, { ...body, role: 'host' });
      if (!who.role) { json(res, 403, who); return; }
      if (body.op === 'voice') { voice.configure(body); json(res, 200, { ok: true }); return; }
      await director.op(body);
      json(res, 200, { ok: true });
      return;
    }
    json(res, 404, { error: 'Not found.' });
  } catch (e) {
    console.error(e);
    json(res, 500, { error: 'The Director host hit a problem. See its window for details.' });
  }
});

// --online: ask cloudflared for a temporary public address that leads to this host.
function startTunnel() {
  const line = '-'.repeat(62);
  let child;
  try {
    child = spawn('cloudflared', ['tunnel', '--url', `http://localhost:${PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    child = null;
  }
  const missing = () => {
    console.log(line);
    console.log(' --online needs the free "cloudflared" program, and it was not found.');
    console.log(' Windows: open a Command Prompt and run');
    console.log('     winget install --id Cloudflare.cloudflared');
    console.log(' then close this window and start again.');
    console.log(' Play on your own network still works meanwhile.');
    console.log(line);
  };
  if (!child) { missing(); return; }
  child.on('error', missing);
  const read = (buf) => {
    const m = String(buf).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m && publicUrl !== m[0]) {
      publicUrl = m[0];
      console.log(line);
      console.log(' For players anywhere (send them this link):');
      console.log(`   Join           ${publicUrl}/play?t=${tableCode}`);
      console.log(`   Table screen   ${publicUrl}/table?t=${tableCode}`);
      console.log(' For you, the host, from anywhere (it asks for the host key):');
      console.log(`   Host console   ${publicUrl}/host`);
      console.log(' The links change each time the host is started with --online.');
      console.log(line);
    }
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  child.on('exit', (code) => { if (publicUrl) console.log(` The outside link has closed (cloudflared stopped${code ? `, code ${code}` : ''}).`); publicUrl = opt('--public-url', ''); });
  const stop = () => { try { child.kill(); } catch (e) { /* already gone */ } };
  process.on('exit', stop);
  process.on('SIGINT', () => process.exit(0));
  process.on('SIGTERM', () => process.exit(0));
}

load();
// A stand-in whose phone has gone (Roly, 18 Nov): after 90 seconds with no screen open for them, the
// Director plays the body, and it goes back to them by itself when they reconnect. Only stand-ins:
// for an owner, "Player away" stays the host's call.
const goneSince = new Map();
const connected = (pid) => [...screens].some((x) => x.pid === pid) || Date.now() - (polled.get(pid) || 0) < 20000;
setInterval(() => {
  for (const o of Object.values(state.organisms || {})) {
    if (!o.borrow || !o.playerId) continue;
    const here = connected(o.playerId);
    try {
      if (here) {
        goneSince.delete(o.id);
        if (o.covered && o.coverWhy === 'stand-in gone') { act('host', null, { type: 'organism.cover', organismId: o.id, on: false }); save(); broadcast(); }
      } else if (!o.covered) {
        if (!goneSince.has(o.id)) goneSince.set(o.id, Date.now());
        else if (Date.now() - goneSince.get(o.id) > 90000) {
          act('host', null, { type: 'organism.cover', organismId: o.id, on: true, why: 'stand-in gone' });
          goneSince.delete(o.id);
          save(); broadcast();
        }
      }
    } catch (e) { /* the next check tries again */ }
  }
}, 15000).unref();

// The autosave: every five minutes while the game is changing, one slot per game (and its backup copy).
let autoSeq = -1;
setInterval(() => {
  if (!state || state.seq === autoSeq) return;
  autoSeq = state.seq;
  slots.autosave().catch((e) => console.log(`The autosave could not be written: ${e.message}`));
}, Number(opt('--autosave-ms', '300000'))).unref();

director = createDirector({ getState: () => state, commit, act: (a) => { act('host', null, a); save(); broadcast(); }, memory, getScenario: () => scenario, bestiary, saveDir: SAVE_DIR, rng, onChange: broadcast });
director.init();
voice.watch(broadcast).then((on) => { if (on) console.log(' The Director speaks with Kokoro, running on this computer.'); });
server.listen(PORT, '0.0.0.0', () => {
  const ips = addresses();
  const line = '-'.repeat(62);
  console.log(line);
  console.log(' The Osmotic Expanse - Director v3');
  console.log(` Vector: ${scenario.title}`);
  console.log(line);
  console.log(' On this computer:');
  console.log(`   Host console   http://localhost:${PORT}/host?key=${hostKey}`);
  console.log(`   Table screen   http://localhost:${PORT}/table`);
  if (ips.length) {
    console.log(' For players, on the same Wi-Fi or network:');
    for (const ip of ips) console.log(`   Join           http://${ip}:${PORT}/play`);
  } else {
    console.log(' No network address found: other devices cannot join yet.');
  }
  if (publicUrl) {
    console.log(` Outside link:    ${publicUrl}/play?t=${tableCode}`);
    console.log(` Table outside:   ${publicUrl}/table?t=${tableCode}`);
    console.log(` Host outside:    ${publicUrl}/host   (asks for the host key)`);
  }
  console.log(` Host key: ${hostKey}   (keep it to yourself)`);
  console.log(` Table code: ${tableCode}   (asked of anyone joining from outside your network)`);
  console.log(' Close this window, or press Ctrl+C, to stop. The session is saved.');
  console.log(line);
  if (flag('--online')) startTunnel();
});
