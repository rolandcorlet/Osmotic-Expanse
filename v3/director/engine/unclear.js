// What a player said that cannot be acted on yet, because the words leave out the one thing that decides what
// happens: which creature, which way, or anything to act on at all. A human game master asks; so the Director
// is told to (from the D&D Director, 11 Dec 2026). Only plain cases are caught here (the Director's own
// judgement covers the rest), and each is worded as a question to put, never as a guess.
//
//   notClear(state, scenario, site, lines, asked)  ->  [{ who, said, why, choices }]
//   lines: the story's "say" entries from players since the Director last spoke.
//   asked: the Director's last words, so "yes" to a yes-or-no question is taken as the answer it is.

const STOP = new Set('the and with from into onto over that this then them they their there here what when where which who will would could should have has had not but for you your our out off his her its are was were been being just some any one two all'.split(' '));
const wordsOf = (t) => String(t || '').toLowerCase().replace(/[’']/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w));
const has = (text, list) => list.some((w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(text));

const ATTACK = /\b(attack|strike|hit|shoot|stab|slash|swing at|fire at|charge|kill|fight)\b/i;
const ANYONE = /\b(nearest|closest|first|last|biggest|smallest|leader|all of them|them all|everyone|each of them|whoever|the one (who|that|with|by|on|at|near)|same one|that one|it again|him again|her again)\b/i;
const LEAVE = /\b(let'?s (go|leave|move on|head out|get out of here)|we (go|leave|move on|head out|set off|press on)|i (leave|head out|move on|set off)|(go|leave|head out|move on|set off|press on)\W*$)/i;
const THIN = /^\W*(i\s+)?(do (it|that|this)|try( it| that)?|go( for it)?|use it|yes|yep|ok(ay)?|sure|fine|help)\W*$/i;
const ECHO = /^\W*(same|me too|what (he|she|they) said)\W*$/i;
// The Director's last sentence was a question a yes or an "ok" answers ("Do you pay the toll?").
export const yesOrNo = (asked) => /^["'“(]?\s*(do|does|did|will|would|are|is|can|could|shall|should|have|has)\b[^?]*\?\s*["'”)]?$/i.test((String(asked || '').trim().split(/(?<=[.!?])\s+/).pop() || '').trim());

export function notClear(state, scenario, site, lines, asked = '') {
  const out = [];
  const foes = Object.values(state.creatures || {}).filter((c) => c.siteId === (site || {}).id && !c.down && !c.hidden && !c.stoodDown);
  const said = (lines || []).filter((e) => e && e.orgId && String(e.text || '').trim()); // only what a player's organism said
  for (const e of said) {
    const text = String(e.text).trim();
    const who = e.who || 'A player';
    const add = (why, choices = []) => { if (!out.some((x) => x.who === who && x.why === why)) out.push({ who, said: text.slice(0, 120), why, choices: choices.slice(0, 5) }); };
    // "I attack", with more than one creature to choose from and none named.
    if (ATTACK.test(text) && foes.length > 1 && !ANYONE.test(text)) {
      const kinds = [...new Set(foes.map((c) => c.name.replace(/\s+[A-Z]$/, '')))];
      const named = has(text, [...new Set(foes.flatMap((c) => wordsOf(c.name.replace(/\s+[A-Z]$/, ''))))]) || foes.some((c) => new RegExp(`\\b${c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text));
      if (!named && (kinds.length > 1 || !/\b(a|an|one of the|the) \w+/.test(text))) add(`did not say which creature (${foes.length} are in the scene)`, kinds.length > 1 ? kinds : foes.map((c) => c.name));
    }
    // "Let's go", with more than one way on and none named.
    const ways = ((site || {}).to || (scenario.sites || []).filter((x) => Math.abs(x.n - (site || {}).n) === 1).map((x) => x.id)).map((id) => (scenario.sites || []).find((x) => x.id === id)).filter(Boolean);
    if (LEAVE.test(text) && ways.length > 1 && !state.fight) {
      const names = ways.flatMap((x) => wordsOf(x.name));
      if (!has(text, [...new Set(names)]) && !/\b(back|home|on|onward|ahead|deeper|further|in|out|up|down|inside|outside)\b/i.test(text.replace(LEAVE, ''))) add('did not say which way', ways.map((x) => x.name));
    }
    // Words too thin to act on: unless a roll is waiting on them, or they answer a yes-or-no question.
    const waiting = (state.requests || []).some((q) => q.actor && q.actor.kind === 'org' && q.actor.id === e.orgId);
    if (THIN.test(text) && !waiting && !yesOrNo(asked)) add('did not say what they do');
    // "Same", with nobody else having just said what they do.
    if (ECHO.test(text) && !said.some((x) => x !== e && x.orgId !== e.orgId)) add('did not say what they do');
  }
  return out.slice(0, 3);
}
