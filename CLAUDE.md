# CLAUDE.md

Notes for Claude Code sessions in this repository. The owner is Roly. Start with `README.md` for what is where;
this file is how to work here.

## What this is

An original tabletop RPG (the Osmotic Expanse), its books, and AI Directors that run tabletop games: a small
Node server on the host's computer with a host console (`/host`), a shared table screen (`/table`) and players'
phones (`/play`). The AI narrates and calls tools; a rules **Engine** owns every number.

| Where | What | Most active? |
|---|---|---|
| `dnd/director/` | The D&D 5e Director (SRD 5.1 only) | Yes, the most-changed folder |
| `v3/director/` | The Osmotic Expanse Director | Yes |
| `skeleton/` | A game-free Director; each game is a module of JSON files | Yes |
| `template/` | A blank copy of the Skeleton; `New rule system.bat` copies it to `systems/<name>/` | Yes |
| `dnd/dm/`, `dnd/players/` | Offline Assistants, **built** from the Director's screens (`dnd/assistants/build.mjs`) | |
| `site/`, `players/` | The two Vercel sites | |
| `books/`, `v3/books/` | The books in Markdown (`.docx` are generated, never committed) | |
| `archive/` | Old versions. Nothing current depends on them; don't edit them | |

## The Directors share plumbing: carry fixes across

The three Directors, the template and every `systems/*` copy each keep **their own copy** of the same files
(map, saves, voice, AI providers, PDF reading, the avatar and face, memory, chronicle). The list is `SHARED` in
`tools/drift.mjs`, with the copies that differ on purpose in `OWN`.

- When you fix a shared file, make the same fix in the other copies in the same piece of work, unless that copy
  is listed in `OWN` for a reason that applies.
- The Skeleton and the template should match file for file, except where they are meant to differ.
- Afterwards run `node tools/drift.mjs --quiet` (it changes nothing; exit 1 means something drifted) and say what
  it reports.
- `template/` stays blank: never build a game in `template/modules/`.

## Tests and benches

- Unit tests: `node --test` from `dnd/director`, `v3/director`, `skeleton` or `template` (Node 18+, no installs).
  Run the tests of every folder you changed.
- Preflight (no AI): `node tools/preflight.mjs --module <id>` in the Skeleton, the template or a system.
- Benches (`tools/bench.mjs`) play a scripted table with a real AI model. They need a model set up on this computer
  and take a long time. Don't start one unless asked; read a bench's `.log` / `.status.json` / `.exit.txt` when
  asked about one.
- A bench gate counts **refusals, leaks, errors and stalled fights**. A harmless slip is a **note**, not a refusal.
  Many past commits move cases from one to the other; keep that distinction.

## Rules the games keep

- Players never see a DC, AC, a monster's hit points or the Director's own notes ("leaks").
- Rolls asked for are said in the story with what they are for; the Director waits for a player to say what
  they try before asking for a look-or-notice roll.
- D&D content comes only from the SRD 5.1 (`dnd/data/srd.json`). Never copy text from the Player's Handbook, DMG
  or Monster Manual into committed files.

## Private things: never commit, never publish

- `saves/` anywhere: it holds live API keys (e.g. `v3/director/saves/director.json`, a Gemini key). Also `.env*`.
- `dnd/director/library/`, source PDFs, adventures and campaign folders beside the Directors, and
  `systems/*/modules/*/`: the owner's own copies of books. `.gitignore` covers these; check `git status` before
  committing and never use `git add -f` on them.
- Bench and converter logs (`*.log`, `*.status.json`, `*.exit.txt`, `*.calls.jsonl`) stay on the computer that
  ran them.
- Large 3D head sources (FBX, multi-million triangles) are converted to GLB at 50k/20k triangles before they are
  committed. Ask before committing a large binary.

## Windows launchers (the `.bat` files)

The owner runs things by double-clicking `.bat` files at the top of the repo and in each Director. A new
long-running job gets a launcher in the same pattern: `cd /d "%~dp0"`, output to a `.log`, the exit code to a
`.exit.txt` that Claude can read afterwards, and those files added to `.gitignore`. `Sponge git sync.bat`
(pull with rebase, then push `main`) is the model.

## Git and deploying

- One branch: `main`. GitHub is the source of truth, and every push to `main` redeploys both Vercel sites (see
  `docs/DEPLOY.md`). `.vercelignore` keeps the books, docs, `v3/` and tools off the websites.
- Work happens both in cloud sessions and on this computer. Pull (`git pull --rebase origin main`) before starting
  local work, so the two don't diverge.
- Commit and push only when asked.
- Commit subjects are plain English describing what changed for the people at the table, not code jargon. Name
  the Director when it isn't all of them, e.g. "Skeleton: a player finishing a quest where it ends gets one nudge"
  or "Host can remove a player from the table". The body says why, in a few plain sentences.

## How to write for Roly

Plain language, in the READMEs, the screens and replies alike: say what something does for the table, not how
it is coded. The READMEs are kept up to date with each feature (what it does and how to use it); update the
README of a folder you change.

## Design docs

Larger features get a spec and plan in `docs/superpowers/specs/` and `docs/superpowers/plans/`, named
`YYYY-MM-DD-<topic>.md`.
