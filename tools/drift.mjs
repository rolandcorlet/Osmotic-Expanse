#!/usr/bin/env node
// The drift check (Roly, 29 Nov 2026): the three Directors (D&D, Skeleton, Osmotic v3), the template and every
// rule system copied from it each keep their own copies of the same plumbing: the map, saves, memory, the AI
// connections, PDF reading. A fix made in one copy does not reach the others by itself. This lists every file
// whose copies are no longer the same, which copies agree, and which was changed last, so a fix is carried
// across on purpose. It changes nothing.
//   node tools/drift.mjs            the report (also written to drift-report.txt)
//   node tools/drift.mjs --quiet    only the drifted files
// Copies are compared without line endings, trailing spaces and whole-line comments (a copy's header note
// says where it came from; that is not drift). Exit code 1 when anything has drifted.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const quiet = process.argv.includes('--quiet');

// The places: the three Directors, the template, and every system made from it.
const systems = existsSync(join(ROOT, 'systems')) ? readdirSync(join(ROOT, 'systems'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => `systems/${d.name}`) : [];
const DIRECTORS = ['dnd/director', 'skeleton', 'v3/director'];
const TEMPLATE_FAMILY = ['skeleton', 'template', ...systems];

// 1. The plumbing every Director shares (the game rules themselves are each Director's own, and not here).
const SHARED = [
  'mapfiles.js', 'slots.js', 'brain/voice.js',
  'brain/net.js', 'brain/providers.js', 'brain/openai.js', 'brain/anthropic.js', 'brain/gemini.js', 'brain/ollama.js', 'brain/foreign.js',
  'brain/length.js', 'public/pdfread.js', 'public/face3d.js', 'public/avatar/three-face.js', 'public/avatar.js', 'public/avatar.css', 'public/flair.js', 'public/flair.css', 'engine/map.js', 'public/map.js', 'brain/memory.js', 'brain/chronicle.js', 'engine/pictures.js',
];
// Copies a Director keeps as its own on purpose (its own game rules or screens): left out of the comparison,
// and listed with the reason. The rest of that file's copies are still compared with each other.
const OWN = {
  'engine/map.js': { 'dnd/director': '5e: distances in feet, exhaustion, cover as armour class' },
  'public/map.js': { 'dnd/director': 'its own screens (feet, 5e conditions)', 'v3/director': 'its own screens (range bands from the map)' },
  'brain/memory.js': { 'dnd/director': 'its own Ledger (the log and rolls with Overflow)', 'v3/director': 'its own Ledger (as D&D)' },
  'brain/chronicle.js': { 'dnd/director': 'written for a D&D game', 'v3/director': 'its own chronicle (the Osmotic Expanse)' },
  'engine/pictures.js': { 'dnd/director': 'its own pictures (the Books tab and monster art)' },
};
// 2. The Skeleton, the template and the systems copied from it: every file, except where they are meant to differ.
const KNOWN = new Map([
  ['public/app.js', 'the template names itself "AI Director" on screen'],
  ['public/index.html', 'the template names itself "AI Director" on screen'],
  ['server.js', 'the template names itself "AI Director" when it starts'],
  ['README.md', 'each has its own README'],
  ['package.json', 'each has its own name'],
  ['MODULE-FORMAT.md', 'generated: it names where the worked example lives'],
]);
const skip = (rel) => /^(modules|example|saves|node_modules)\//.test(rel) || /^tools\/ideas-/.test(rel) || /\.(log|exit\.txt|status\.json|calls\.jsonl)$/.test(rel) || /^Start /.test(rel) || rel === 'SYSTEM.txt' || /(^|\/)preflight|(^|\/)bench[^/]*\.(log|txt|json|jsonl)$/.test(rel);

function walk(dir, base = dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, d.name);
    const rel = p.slice(base.length + 1).replace(/\\/g, '/');
    if (d.isDirectory()) { if (!skip(`${rel}/`)) walk(p, base, out); } else if (!skip(rel)) out.push(rel);
  }
  return out;
}
const norm = (t) => t.replace(/\r/g, '').split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => !/^\s*(\/\/|#(?!!)|rem\b)/i.test(l) && l !== '').join('\n');
const hash = (t) => createHash('sha1').update(t).digest('hex').slice(0, 8);
function lastChange(path) {
  try { return execFileSync('git', ['log', '-1', '--format=%cs %h', '--', path], { cwd: ROOT, encoding: 'utf8' }).trim() || 'not committed'; } catch (e) { return '?'; }
}
// Lines in one copy and not the other (a rough size of the drift).
function differ(a, b) {
  const A = a.split('\n'); const B = b.split('\n');
  const count = (xs) => xs.reduce((m, x) => m.set(x, (m.get(x) || 0) + 1), new Map());
  const ca = count(A); const cb = count(B);
  let n = 0; for (const [x, k] of ca) n += Math.max(0, k - (cb.get(x) || 0)); for (const [x, k] of cb) n += Math.max(0, k - (ca.get(x) || 0));
  return n;
}
function differ2(a, b) {
  const count = (xs) => xs.split('\n').reduce((m, x) => m.set(x, (m.get(x) || 0) + 1), new Map());
  const ca = count(a); const cb = count(b);
  let onlyA = 0; let onlyB = 0;
  for (const [x, k] of ca) onlyA += Math.max(0, k - (cb.get(x) || 0));
  for (const [x, k] of cb) onlyB += Math.max(0, k - (ca.get(x) || 0));
  return { onlyA, onlyB };
}
function compare(label, places, file) {
  const copies = places.map((p) => ({ place: p, path: `${p}/${file}` })).filter((c) => existsSync(join(ROOT, c.path)));
  if (copies.length < 2) return null;
  for (const c of copies) { c.text = norm(readFileSync(join(ROOT, c.path), 'utf8')); c.h = hash(c.text); }
  const groups = [...new Set(copies.map((c) => c.h))].map((h) => ({ h, copies: copies.filter((c) => c.h === h) }));
  if (groups.length === 1) return { label, file, ok: true, copies };
  // When each version last changed (a copy made for the template or a system is dated by the copy, so it counts
  // only when nothing else holds that version), and what it has that the largest group lacks, and back.
  for (const g of groups) {
    const own = g.copies.filter((c) => !/^(template|systems\/)/.test(c.place));
    g.when = (own.length ? own : g.copies).map((c) => lastChange(c.path)).sort().reverse()[0];
  }
  groups.sort((x, y) => y.copies.length - x.copies.length || (y.when > x.when ? 1 : -1));
  const main = groups[0];
  for (const g of groups.slice(1)) { const d = differ2(main.copies[0].text, g.copies[0].text); g.more = d.onlyB; g.less = d.onlyA; }
  return { label, file, ok: false, groups };
}

const results = [];
for (const f of SHARED) {
  const own = OWN[f] || {};
  for (const [place, why] of Object.entries(own)) if (existsSync(join(ROOT, place, f))) results.push({ label: 'shared', file: `${place}/${f}`, known: why });
  const r = compare('shared', DIRECTORS.concat(['template', ...systems]).filter((p) => !own[p]), f); if (r) results.push(r);
}
const famFiles = new Set(TEMPLATE_FAMILY.flatMap((p) => walk(join(ROOT, p))));
for (const f of [...famFiles].sort()) {
  if (SHARED.includes(f)) continue;
  // Meant to differ, but by how much: a jump in the count means a change made to one and not the other.
  if (KNOWN.has(f)) {
    const have = TEMPLATE_FAMILY.filter((p) => existsSync(join(ROOT, p, f)));
    const apart = have.slice(1).map((p) => { const d = differ2(norm(readFileSync(join(ROOT, have[0], f), 'utf8')), norm(readFileSync(join(ROOT, p, f), 'utf8'))); return `${p} ${d.onlyA + d.onlyB}`; });
    results.push({ label: 'template', file: f, known: `${KNOWN.get(f)}${apart.length ? ` (lines apart from ${have[0]}: ${apart.join(', ')})` : ''}` });
    continue;
  }
  const r = compare('template', TEMPLATE_FAMILY, f);
  if (r) results.push(r);
  else { const have = TEMPLATE_FAMILY.filter((p) => existsSync(join(ROOT, p, f))); if (have.length && have.length < TEMPLATE_FAMILY.length) results.push({ label: 'template', file: f, missing: TEMPLATE_FAMILY.filter((p) => !have.includes(p)), have }); }
}

const out = [];
const drift = results.filter((r) => r.ok === false);
const missing = results.filter((r) => r.missing);
out.push(`Drift check, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC. Places: ${DIRECTORS.join(', ')}, template${systems.length ? `, ${systems.join(', ')}` : ''}.`);
out.push(`${results.filter((r) => r.ok).length} files the same everywhere; ${drift.length} drifted; ${missing.length} missing from a copy; ${results.filter((r) => r.known).length} meant to differ.`);
out.push('');
const sect = (title, rs) => { if (!rs.length) return; out.push(`== ${title}`); for (const r of rs) {
  out.push(`  ${r.file}`);
  r.groups.forEach((g, i) => out.push(`    ${(i === 0 ? 'most copies' : `+${g.more} -${g.less} lines`).padEnd(18)} last changed ${g.when.padEnd(19)} ${g.copies.map((c) => c.place).join(', ')}`));
} out.push(''); };
sect('Plumbing shared by the Directors: drifted', drift.filter((r) => r.label === 'shared'));
sect('Skeleton, template and systems: drifted', drift.filter((r) => r.label === 'template'));
if (missing.length) { out.push('== In some copies only'); for (const r of missing) out.push(`  ${r.file}: in ${r.have.join(', ')}; not in ${r.missing.join(', ')}`); out.push(''); }
if (!quiet) {
  out.push('== Meant to differ (not compared)'); for (const r of results.filter((x) => x.known)) out.push(`  ${r.file}: ${r.known}`); out.push('');
  out.push('== The same everywhere'); out.push(`  ${results.filter((r) => r.ok).map((r) => r.file).join(', ')}`); out.push('');
}
out.push(drift.length ? 'Not every copy is the same. "+a -b lines": what that version has that the one with most copies lacks (+a), and the other way (-b). A Director may keep a difference on purpose; otherwise carry the fix across.' : 'Every copy is the same.');
const text = out.join('\n');
console.log(text);
writeFileSync(join(ROOT, 'drift-report.txt'), text.replace(/\n/g, '\r\n') + '\r\n');
process.exit(drift.length ? 1 : 0);
