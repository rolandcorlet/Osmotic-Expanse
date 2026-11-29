// The AI Director's face (Roly's avatar kit, 29 Nov 2026): the same file in the D&D Director, the Skeleton (and
// the template and every system made from it) and the Osmotic Expanse v3 Director, like flair.js.
//
// One face per screen, made once and moved into the screen's slot after each render (the pictures stay
// loaded). Each screen drives its own face from what it already has: its own voice (the browser's, word by word,
// or the speech server's audio), the Director thinking, and the story's new lines for a mood. Nothing extra goes
// over the network. Pictures: /avatar/full (440px, the table) and /avatar/mobile (220px, phones and the host).
//
//   const face = createFace({ tier: 'mobile' })   el: the face; place(slot) moves it in
//   face.think(on)                                the Director is working on its turn (a pulsing ring)
//   face.speak(text, { audio })                   talking: the mouth follows the words; audio: the speech
//                                                 server's clip playing (timed from its own clock), else an
//                                                 estimate; face.word() for each word the browser voice reports
//   face.quiet()                                  the voice stopped: listening, then idle
//   face.mime(text)                               no voice on this screen: the mouth moves for the narration
//   face.react(texts)                             new lines of the story: a mood for a moment (a fight, a
//                                                 natural 20, a fumble, a death, a quest done)
// Colours are the screen's own (--warn-c thinking, --accent talking, --ok listening, --dim a mood), so the Colours
// tab changes them; with the Effects setting Off (no .fx-on on the body) the ring stays still and there is no
// blinking or glancing.

const POSES = ['idle', 'listening', 'eyesClosed', 'angry', 'surprised', 'happy', 'alarmed', 'lookLeft', 'lookRight', 'prayToGod', 'facepalm'];
const TALK = [['talk_0', 0], ['talk_1', 0.15], ['talk_2', 0.4], ['talk_3', 0.7], ['talk_4', 1]];
// The story's moments that show on the face (the words of the three Directors' Engines).
const MOODS = [
  ['prayToGod', /\b(dies|is dead|has died|is slain|dissolves for good|lost for good|killed)\b/i],
  ['alarmed', /\b(roll initiative|a fight!|initiative order|combat begins|the fight (?:starts|begins)|pulse war (?:begins|starts)|ambush|is down\b|falls unconscious)/i],
  ['surprised', /\b(natural 20|critical hit|a critical|gleam|flawless|surge)\b/i],
  ['facepalm', /\b(natural 1\b|fumble|botch|snag)\b/i],
  ['happy', /\b(quest complete|the fight is over|victory|reaches level|levels? up|is ready to grow|ready to level)\b/i],
  ['angry', /\b(roars|snarls|is enraged|furious|rages)\b/i],
];
const MOOD_MS = 2800;
const fxOn = () => document.body.classList.contains('fx-on') && !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);

export function moodOf(text) {
  for (const [mood, re] of MOODS) if (re.test(String(text || ''))) return mood;
  return '';
}
// The words of a line and when each starts and ends (seconds), spread over a length of time by their size.
export function wordTimes(text, seconds) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const weight = words.map((w) => w.replace(/[^\p{L}\p{N}]/gu, '').length + 1 + (/[.!?;:,]$/.test(w) ? 3 : 0));
  const total = weight.reduce((a, b) => a + b, 0);
  let t = 0;
  return words.map((w, i) => { const len = (weight[i] / total) * seconds; const seg = { word: w, start: t, end: t + len * 0.78 }; t += len; return seg; });
}
// About how long a voice takes to say a line (2.6 words a second, a pause at each full stop).
export const sayTime = (text) => { const w = String(text || '').split(/\s+/).filter(Boolean).length; return Math.max(0.8, w / 2.6 + (String(text).match(/[.!?]/g) || []).length * 0.25); };

// The browser tab's icon: one letter for the screen (D Director, T Table, P Player), drawn in the theme's colours.
const TAB_LETTER = { host: 'D', table: 'T', player: 'P' };
export function setTabIcon(role) {
  const letter = TAB_LETTER[role];
  if (!letter || typeof document === 'undefined') return;
  const css = getComputedStyle(document.documentElement);
  const v = (name, fallback) => (css.getPropertyValue(name).trim() || fallback);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="1.5" y="1.5" width="29" height="29" rx="7" fill="${v('--panel', '#1a1d24')}" stroke="${v('--accent', '#7aa2f7')}" stroke-width="3"/><text x="16" y="23" font-size="20" font-weight="700" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" fill="${v('--accent', '#7aa2f7')}">${letter}</text></svg>`;
  let link = document.querySelector('link[rel~="icon"]');
  if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link); }
  link.type = 'image/svg+xml';
  link.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function createFace({ tier = 'mobile', base = '/avatar' } = {}) {
  const el = document.createElement('div');
  el.className = 'dface idle';
  el.setAttribute('aria-hidden', 'true');
  const img = (name) => `<img data-p="${name}" src="${base}/${tier}/${name}.webp" alt="" draggable="false" decoding="async">`;
  el.innerHTML = `<div class="dface-ring"></div>${POSES.map(img).join('')}${TALK.map(([n]) => img(n)).join('')}`;
  const pic = (name) => el.querySelector(`img[data-p="${name}"]`);
  const all = [...el.querySelectorAll('img')];

  let state = 'idle';          // idle | thinking | talking | listening
  let mood = '';               // a moment's mood over the state
  let moodTimer = null; let listenTimer = null; let blinkTimer = null; let glanceTimer = null;
  let raf = 0; let speech = null; // the talking: { times, start, audio, boundary }
  let thinking = false;

  function show(name) { for (const i of all) i.classList.toggle('on', i.dataset.p === name); }
  // The jaw, 0 (shut) to 1 (wide): the two nearest talking frames, faded between.
  function jaw(v) {
    v = Math.max(0, Math.min(1, v));
    let lo = TALK[0]; let hi = TALK[TALK.length - 1];
    for (let i = 0; i < TALK.length - 1; i++) if (v >= TALK[i][1] && v <= TALK[i + 1][1]) { lo = TALK[i]; hi = TALK[i + 1]; break; }
    const t = (v - lo[1]) / ((hi[1] - lo[1]) || 1);
    for (const i of all) { i.classList.remove('on'); i.style.opacity = ''; }
    const a = pic(lo[0]); const b = pic(hi[0]);
    a.classList.add('on'); a.style.opacity = String(1 - t);
    if (b !== a) { b.classList.add('on'); b.style.opacity = String(t); }
  }
  function clearJaw() { for (const [n] of TALK) pic(n).style.opacity = ''; }
  function draw() {
    const look = mood && state !== 'talking' ? 'mood' : state;
    el.className = `dface ${look}${look === 'mood' ? ` m-${mood}` : ''}`;
    if (state === 'talking') return; // the mouth draws itself
    clearJaw();
    show(mood || (state === 'listening' ? 'listening' : 'idle'));
  }
  function set(s) { state = s; draw(); }

  // ---- talking -----------------------------------------------------------------------------------------
  function tick() {
    raf = 0;
    if (!speech) return;
    const now = speech.audio && !speech.audio.paused && Number.isFinite(speech.audio.currentTime) ? speech.audio.currentTime : (performance.now() - speech.start) / 1000;
    if (speech.audio && Number.isFinite(speech.audio.duration) && speech.audio.duration > 0 && !speech.timed) { speech.times = wordTimes(speech.text, speech.audio.duration); speech.timed = true; }
    if (speech.boundary) { jaw(performance.now() < speech.openTill ? speech.open : 0.05); } else {
      const seg = speech.times.find((s) => now >= s.start && now < s.end);
      if (seg) { if (seg !== speech.seg) { speech.seg = seg; speech.open = 0.45 + Math.random() * 0.5; } jaw(speech.open); } else jaw(0.05);
      if (!speech.audio && now > (speech.times.length ? speech.times[speech.times.length - 1].end + 0.3 : 0)) { speech = null; afterSpeech(); return; }
    }
    raf = requestAnimationFrame(tick);
  }
  function stopTalk() { if (raf) cancelAnimationFrame(raf); raf = 0; speech = null; }
  function afterSpeech() {
    clearTimeout(listenTimer);
    set(thinking ? 'thinking' : 'listening');
    if (!thinking) listenTimer = setTimeout(() => { if (state === 'listening') set('idle'); }, 9000);
  }
  function speak(text, { audio = null } = {}) {
    clearTimeout(listenTimer);
    stopTalk();
    mood = ''; clearTimeout(moodTimer);
    speech = { text, audio, start: performance.now(), times: wordTimes(text, sayTime(text)), boundary: false, openTill: 0, open: 0 };
    set('talking');
    raf = requestAnimationFrame(tick);
  }
  // A word the browser's voice has reached: from then on its words move the mouth, not the estimate.
  function word(len = 4) {
    if (!speech) speak('');
    speech.boundary = true;
    speech.open = 0.45 + Math.random() * 0.5;
    speech.openTill = performance.now() + Math.min(420, 90 + len * 45);
    if (!raf) raf = requestAnimationFrame(tick);
  }
  function quiet() { stopTalk(); afterSpeech(); }
  // No voice on this screen: the mouth still moves for the narration, at a voice's pace.
  function mime(text) { speak(text); }

  // ---- thinking, moods ---------------------------------------------------------------------------------
  function think(on) {
    thinking = !!on;
    if (state === 'talking') return;
    if (thinking) { clearTimeout(listenTimer); set('thinking'); } else if (state === 'thinking') set('listening');
    if (!thinking && state === 'listening') { clearTimeout(listenTimer); listenTimer = setTimeout(() => { if (state === 'listening') set('idle'); }, 9000); }
  }
  function react(texts) {
    let m = '';
    for (const t of [].concat(texts || [])) { const x = moodOf(t); if (x) { m = x; break; } }
    if (!m || state === 'talking') return '';
    mood = m; draw();
    clearTimeout(moodTimer);
    moodTimer = setTimeout(() => { mood = ''; draw(); }, MOOD_MS);
    return m;
  }

  // ---- life: a blink now and then, a glance when idle -----------------------------------------------
  function blink() {
    clearTimeout(blinkTimer);
    blinkTimer = setTimeout(() => {
      if (fxOn() && !mood && (state === 'idle' || state === 'listening' || state === 'thinking')) {
        show('eyesClosed');
        setTimeout(() => { if (!mood && state !== 'talking') draw(); }, 140);
      }
      blink();
    }, 2600 + Math.random() * 3800);
  }
  function glance() {
    clearTimeout(glanceTimer);
    glanceTimer = setTimeout(() => {
      if (fxOn() && state === 'idle' && !mood) { const g = Math.random() < 0.5 ? 'lookLeft' : 'lookRight'; show(g); setTimeout(() => { if (state === 'idle' && !mood) draw(); }, 1200); }
      glance();
    }, 14000 + Math.random() * 16000);
  }
  draw(); blink(); glance();

  return {
    el,
    place(slot) { if (slot && el.parentNode !== slot) slot.appendChild(el); },
    think, speak, word, quiet, mime, react, set,
    get state() { return mood || state; },
    destroy() { stopTalk(); for (const t of [moodTimer, listenTimer, blinkTimer, glanceTimer]) clearTimeout(t); el.remove(); },
  };
}
