// Society in playable cards (v3). Facts are from "SOCIETY RULES AND SOCIAL NORMS"; the delivery is
// new: what it is in plain words, what people say, what happens if you break it, and how it comes
// up at the table. The Director reaches these through look_up, so they cost nothing until needed.
import { QUORUM } from './quorum.js';
import { CORE } from './core.js';
import { ATLAS } from './atlas.js';
import { CODEX } from './codex.js';

export const PRECEPTS = [
  { n: 1, id: 'containment', name: 'Containment', plain: 'Nobody enters a colony without being read at the gate.', enforcer: 'the Wardens and the Membrane', says: ['"Hold still for the reading."', '"Unread is unwelcome."'], broken: 'A fine or a day sealed up; opening an illegal door gets the tool cut out of you.', inPlay: ['a gate that reads everyone', 'smuggling', 'a hidden pipe'] },
  { n: 2, id: 'non-waste', name: 'Non-Waste', plain: 'Every body must be harvested or properly buried. Leaving the dead to rot is a crime.', enforcer: 'the Wardens and the Ash', says: ['"Nothing unwasted."', '"Who is cutting this one?"'], broken: 'Forced work for the keepers of the dead, a day per body.', inPlay: ['a fight leaves bodies: someone must deal with them', 'the Ash arrive with a licence', 'scavengers gather'] },
  { n: 3, id: 'catalysis-is-debt', name: 'Catalysis is debt', plain: 'If you make or mend something for someone, it must be written down. Gifts create debts.', enforcer: 'the Ash', says: ['"Is that on the Ledger?"', '"I will owe you a line."'], broken: 'A fine of twice the gift\'s value.', inPlay: ['healing a stranger', 'a favour offered instead of pay', 'someone refusing help so as not to owe'] },
  { n: 4, id: 'tonicity-is-truth', name: 'Tonicity is truth', plain: 'You may not lie about what you are: your family line, your nature, your promises. Masks are illegal, except at the Swell festival.', enforcer: 'the Nucleolus', says: ['"State what you are."', '"Your scent says otherwise."'], broken: 'Ten days sealed up; worse if done in a public vote.', inPlay: ['disguises', 'forged papers', 'being asked to state what you are'] },
  { n: 5, id: 'the-code-is-written', name: 'The Code is written', plain: 'Do not rewrite a region\'s rules and do not cut the Sequence Forest.', enforcer: 'the Wardens and the Curators', says: ['"It is written."'], broken: 'Loss of wealth and standing, and powerful people take an interest.', inPlay: ['ancient machinery', 'someone wanting a record changed'] },
  { n: 6, id: 'a-body-is-its-own-argument', name: 'A body is its own argument', plain: 'Nobody may alter a body without its consent. The victim can prosecute in person; this is called Argument.', enforcer: 'the victim', says: ['"I did not consent."', '"I invoke Argument."'], broken: 'The graft is cut out; repeat offenders are struck from the register.', inPlay: ['patents on living traits', 'forced grafts', 'who speaks for someone who cannot'] },
  { n: 7, id: 'the-membrane-is-mercy', name: 'The Membrane is mercy', plain: 'Do not break the world\'s outer wall or trade with what is outside it.', enforcer: 'the Wardens', says: ['"Nothing good is out there."'], broken: 'Struck from the register.', inPlay: ['things from outside', 'the Deep Choir, who deny this law'] },
];

export const NORMS = [
  { id: 'register', name: 'The Register', plain: 'The official list of who exists. If you are on it you have rights. If you are not, you are Unlisted and have none.', says: ['"Are you listed?"', '"There is no line for that name."'], broken: 'Forging a line is a serious crime, though ordinary people often sympathise.', inPlay: ['papers checked at any gate', 'someone offering to make a person legal', 'the threat of being struck off'] },
  { id: 'unlisted', name: 'The Unlisted', plain: 'People with no entry on the Register. Invisible to tax and to law, and unprotected by either.', says: ['"Nobody saw me."', '"I cannot sign."'], broken: '', inPlay: ['a helper who cannot be a witness', 'a newborn or newly made person with no entry', 'saying where someone came from can unlist them'] },
  { id: 'condition', name: 'Condition (class)', plain: 'Wealth shows on the body. The Dry are dense and rich. The Settled are the middle. The Swollen are watery and poor. Proverb: "Salt calls salt; water finds the floor."', says: ['"You look diluted."', '"She has concentrated nicely."'], broken: '', inPlay: ['who gets served first', 'who is believed', 'being ruined is called being diluted'] },
  { id: 'oath', name: 'Oaths', plain: 'A promise written into your body, usually before a witness. Kept, it earns trust. Broken, it scars you and everyone can tell.', says: ['"Swear it."', '"Witnessed."'], broken: 'The Oath\'s own cost, and loss of standing.', inPlay: ['paying with a promise instead of money', 'an official who has been told not to swear', 'a promise that becomes inconvenient'] },
  { id: 'ledger', name: 'The Ledger', plain: 'The world\'s memory of who owes what. A written, witnessed line beats any argument.', says: ['"Show me the line."', '"That is only a rumour."'], broken: '', inPlay: ['a claim voided by one entry', 'debts inherited from family', 'a clerk who can find the page'] },
  { id: 'proof', name: 'Proof', plain: 'A smell or a rumour is not proof. A recorded line is. Showing the truth to a whole crowd at once (a Reveal) also counts.', says: ['"A smell is not proof."', '"Everybody saw."'], broken: '', inPlay: ['players who know something but cannot prove it', 'choosing where and to whom a truth is said', 'a truth that would harm the one who tells it'] },
  { id: 'quorum', name: 'The Quorum', plain: 'How a colony decides: everybody signals at once, like a vote you can smell. Silencing it is one of the worst crimes.', says: ['"The air has it."'], broken: 'Struck from the register.', inPlay: ['a crowd deciding in front of the Cohort', 'someone trying to sway or silence a vote'] },
  { id: 'trial', name: 'Justice is a reading', plain: 'An accused person is not only questioned. Their body is read, because a body\'s chemistry is testimony.', says: ['"Submit to assay."'], broken: '', inPlay: ['being accused', 'evidence that is somebody\'s body', 'the three ways out: pay, swear, or run'] },
  { id: 'yielding', name: 'Yielding', plain: 'Hurting someone who has given up is against custom, and everyone who watches is shaken by it.', says: ['"I yield."'], broken: 'Ten days sealed up.', inPlay: ['an enemy surrenders', 'the Cohort surrenders'] },
  { id: 'hearth', name: 'The Hearth', plain: 'A shared meal and warmth. Eating together builds trust; refusing a bowl is an insult.', says: ['"Sit. Eat."'], broken: '', inPlay: ['being offered food by people who dislike you', 'a place to rest and talk'] },
];

export function lookUp(query, glossary = []) {
  const words = String(query || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  if (!words.length) return [];
  const score = (text) => words.reduce((n, w) => n + (text.includes(w) ? 1 : 0), 0);
  const hits = [];
  for (const p of PRECEPTS) { const s = score(`${p.name} ${p.plain} ${p.inPlay.join(' ')} precept law`.toLowerCase()); if (s) hits.push({ s, card: { kind: `Precept ${p.n}`, name: p.name, in_plain_words: p.plain, enforced_by: p.enforcer, people_say: p.says, if_broken: p.broken, comes_up_as: p.inPlay } }); }
  for (const p of NORMS) { const s = score(`${p.name} ${p.plain} ${p.inPlay.join(' ')}`.toLowerCase()); if (s) hits.push({ s, card: { kind: 'custom', name: p.name, in_plain_words: p.plain, people_say: p.says, if_broken: p.broken || undefined, comes_up_as: p.inPlay } }); }
  for (const q of QUORUM) { const s = score(`${q.name} ${q.plain} ${q.when} ${q.id.replace(/-/g, ' ')}`.toLowerCase()); if (s) hits.push({ s, card: { kind: `society rule (${q.ch})`, name: q.name, in_plain_words: q.plain, use_it_when: q.when, the_rule: q.rule, sounds_like: q.table } }); }
  for (const q of CORE) { const s = score(`${q.name} ${q.plain} ${q.when} ${q.id.replace(/-/g, ' ')}`.toLowerCase()); if (s) hits.push({ s, card: { kind: `core rule (${q.ch})`, name: q.name, in_plain_words: q.plain, use_it_when: q.when, the_rule: q.rule, sounds_like: q.table } }); }
  for (const q of ATLAS) { const s = score(`${q.name} ${q.plain} ${q.when} ${q.id.replace(/-/g, ' ')} ${q.keys || ''}`.toLowerCase()); if (s) hits.push({ s, card: { kind: `Player's Atlas (${q.ch})`, name: q.name, in_plain_words: q.plain, use_it_when: q.when, the_rule: q.rule, sounds_like: q.table } }); }
  for (const q of CODEX) { const s = score(`${q.name} ${q.plain} ${q.when} ${q.keys || ''}`.toLowerCase()); if (s) hits.push({ s: s * 0.8, card: { kind: `Director's Codex (${q.ch})`, name: q.name, in_plain_words: q.plain, use_it_when: q.when, the_rule: q.rule.slice(0, 24) } }); }
  for (const g of glossary) { const s = score(`${g.word} ${g.plain}`.toLowerCase()) + (words.includes(g.word.toLowerCase()) ? 3 : 0); if (s) hits.push({ s, card: { kind: 'word', name: g.word, in_plain_words: g.plain } }); }
  return hits.sort((a, b) => b.s - a.s).slice(0, 4).map((h) => h.card);
}

// The core rule for what a player has just said they try (from the D&D Director, 11 Dec 2026), so the Director
// runs it as the book has it and not from memory. Only deeds the book has a rule of their own for; a plain
// look, walk or word brings nothing. Each entry: the words that name the deed, and the core rule's id.
const DEEDS = [
  [/\b(harvest(s|ing)?|carv(e|es|ing) (it|them|the|up|out)|cut(s|ting)? (what|it up|them up|the (body|bodies|carcass|kill))|butcher(s|ing)?)\b/i, 'harvest'],
  [/\b(i|we) (swear|vow|promise|give my word|give our word)\b|\bmy oath\b|\bon my (name|oath)\b/i, 'oaths'],
  [/\b(we|i) (rest|make camp|take a (rest|breather|reconstitution))\b|\b(let'?s|can we|shall we) rest\b|\breconstitut/i, 'rest'],
  [/\b(chase|pursue|run (it|him|her|them) down|go after (it|him|her|them)|flee|run for it|outrun|get away from)\b/i, 'chase'],
  [/\b(dying|bleeding out|drag (him|her|them|it) (clear|out|back)|stabili[sz]e|bring (him|her|them) back|is (he|she|it) dead)\b/i, 'dying'],
  [/\b(close in|close the distance|back off|fall back|keep my distance|drift (in|out|closer|away)|get (in )?(close|closer) to)\b/i, 'bands'],
];
export function rulesFor(lines, limit = 2) {
  const out = [];
  for (const line of lines || []) {
    for (const [re, id] of DEEDS) {
      if (!re.test(String(line || '')) || out.some((x) => x.id === id)) continue;
      const q = CORE.find((x) => x.id === id);
      if (q) out.push({ id, name: q.name, where: q.ch, rule: q.rule });
    }
  }
  return out.slice(0, limit);
}
