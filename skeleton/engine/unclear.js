// What a player said that cannot be acted on yet, because the words leave out the one thing that decides what
// happens: which enemy, which way, which thing, which ability. A human game master asks; so the Director is
// told to (from the D&D Director, 11 Dec 2026). Only plain cases are caught here (the Director's own judgement
// covers the rest), and each is worded as a question to put, never as a guess. Nothing here is about any one
// game: the enemies, exits, objects and abilities are read from the table and the module.
//
//   notClear(state, mod, site, adventure, lines)  ->  [{ who, said, why, choices }]
//   lines: the story's "say" entries from players since the Director last spoke.
//   asked: the Director's last words, so "yes" to a yes-or-no question is taken as the answer it is.

const STOP = new Set('the and with from into onto over that this then them they their there here what when where which who will would could should have has had not but for you your our out off his her its are was were been being just some any one two all'.split(' '));
const wordsOf = (t) => String(t || '').toLowerCase().replace(/[’']/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w));
const has = (text, list) => list.some((w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(text));

const ATTACK = /\b(attack|strike|hit|shoot|stab|slash|swing at|fire at|charge|kill|fight)\b/i;
const ANYONE = /\b(nearest|closest|first|last|biggest|smallest|leader|all of them|them all|everyone|each of them|whoever|the one (who|that|with|by|on|at|near)|same one|that one|it again|him again|her again)\b/i;
const POWER = /\b(use(s)? (an? |my |some |one of my )?(abilit(y|ies)|power|gift|magic|spell|trick)s?|cast(s)? (a |my |some |another )?(spell|magic))\b/i;
const LEAVE = /\b(let'?s (go|leave|move on|head out|get out of here)|we (go|leave|move on|head out|set off|press on)|i (leave|head out|move on|set off)|(go|leave|head out|move on|set off|press on)\W*$)/i;
const USE = /\b(open|pull|push|read|search|use|touch|take|lift|turn|press)(s|es)? (it|that|this|the thing)\b/i;
const THIN = /^\W*(i\s+)?(do (it|that|this)|try( it| that)?|go( for it)?|use it|yes|yep|ok(ay)?|sure|fine|help)\W*$/i;
const ECHO = /^\W*(same|me too|what (he|she|they) said)\W*$/i;
// The Director's last sentence was a question a yes or an "ok" answers ("Do you open the door?").
export const yesOrNo = (asked) => /^["'“(]?\s*(do|does|did|will|would|are|is|can|could|shall|should|have|has)\b[^?]*\?\s*["'”)]?$/i.test((String(asked || '').trim().split(/(?<=[.!?])\s+/).pop() || '').trim());

export function notClear(state, mod, site, adventure, lines, asked = '') {
  const out = [];
  const foes = Object.values(state.creatures || {}).filter((k) => k.siteId === (site || {}).id && !k.down && !k.hidden);
  const abilities = (((mod || {}).handbook || {}).abilities || []).map((a) => String(a.name || '').toLowerCase()).filter(Boolean);
  for (const e of lines || []) {
    const text = String(e.text || '').trim();
    if (!text || !e.pid) continue; // only what a player said
    const who = e.who || 'A player';
    const add = (why, choices = []) => { if (!out.some((x) => x.who === who && x.why === why)) out.push({ who, said: text.slice(0, 120), why, choices: choices.slice(0, 5) }); };
    // "I attack", with more than one enemy to choose from and none named.
    if (ATTACK.test(text) && foes.length > 1 && !ANYONE.test(text)) {
      const kinds = [...new Set(foes.map((k) => k.name.replace(/\s+\d+$/, '')))];
      const named = has(text, [...new Set(foes.flatMap((k) => wordsOf(k.name)))]);
      if (!named && (kinds.length > 1 || !/\b(a|an|one of the|the) \w+/.test(text))) add(`did not say which enemy (${foes.length} stand here)`, kinds.length > 1 ? kinds : foes.map((k) => k.name));
    }
    // "I use my power", with no ability named.
    if (POWER.test(text) && abilities.length && !abilities.some((a) => text.toLowerCase().includes(a))) add('did not say which ability, or on whom');
    // "Let's go", with more than one way on and none named.
    const exits = ((site || {}).exits || []).map((id) => ((adventure || {}).sites || []).find((y) => y.id === id)).filter(Boolean);
    if (LEAVE.test(text) && exits.length > 1 && !state.fight) {
      const names = exits.flatMap((x) => wordsOf(x.name));
      if (!has(text, [...new Set(names)]) && !/\b(back|home|on|onward|ahead|north|south|east|west|up|down|inside|outside)\b/i.test(text.replace(LEAVE, ''))) add('did not say which way', exits.map((x) => x.name));
    }
    // "I open it", with more than one thing here that can be used.
    const objects = ((site || {}).objects || []).map((o) => (typeof o === 'string' ? o : o.name)).filter(Boolean);
    if (USE.test(text) && objects.length > 1 && !has(text, objects.flatMap((o) => wordsOf(o)))) add('did not say which thing', objects);
    // Words too thin to act on: unless a roll is waiting on them, or they answer a yes-or-no question.
    if (THIN.test(text) && !(state.requests || []).some((r) => (state.chars[r.charId] || {}).name === who) && !yesOrNo(asked)) add('did not say what they do');
    // "Same", with nobody else having just said what they do.
    if (ECHO.test(text) && !(lines || []).some((x) => x !== e && x.pid && x.pid !== e.pid && String(x.text || '').trim())) add('did not say what they do');
  }
  return out.slice(0, 3);
}
