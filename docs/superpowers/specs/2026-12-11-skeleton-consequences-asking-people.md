# Skeleton: consequences, asking when unclear, the game's own rule, and people (11 Dec 2026)

## Why

The D&D Director gained four habits of a human game master (pull request 1). Roly asked for the same in the
Skeleton, without a web version. The Skeleton runs any game from a module, so nothing here may belong to one
game: every enemy, exit, object, ability and rule is read from the table and the module.

## What changed for the table

1. **Threads stay open until settled.** A thread (a promise, a debt, a grudge) is shown to the Director as
   UNFINISHED BUSINESS every turn, wherever the party is, until `settle_thread` says how it ended. The host can
   Settle and Reopen on the Chronicle tab. Players still never see the table's memory.
2. **Asking when it is not clear.** `engine/unclear.js` lists what a player's words leave out (which enemy, which
   way, which thing, which ability, or nothing to act on). The Director is told to ask one short question and
   stop. Only plain cases are caught; the instructions cover the rest.
3. **The game's own rule in front of the Director.** `rulesFor` in `engine/module.js` finds the module's own text
   for what was just tried: an ability, a condition, a rest, a combat action (in a fight), or a ruling. `lookUp`
   now matches any form of a word, weighs rare words more, and puts the named section first.
4. **People.** An npc may have `at` (sites) and `knows` (facts they can tell), beside `secret`. The Director is
   shown the people of its place; the host sees them, with the clues, on the World tab. The converter's guide asks
   for the new fields, and the advice flags an `at` that is not a site.

## Approaches considered

- **Copy the D&D files across.** Not possible: they read the SRD, feet, spells and D&D's own state.
- **A shared file for all Directors.** The state shapes differ (creatures against foes, chars against pcs), so a
  shared file would need an adapter in each Director for little gain.
- **Chosen: the same behaviour written again for the Skeleton's module format**, with the same briefing headings
  and tool name as D&D, so benches and notes read alike across Directors.

## Left out on purpose

- The D&D rule cards cut a long rules chapter at its headings. A module's rules are already short named pieces,
  so there is nothing to cut.
- Showing the table's memory to players (D&D's Story tab does): the Skeleton keeps it to the host.
- The Osmotic Expanse Director (`v3/director`) is unchanged.

## Checks

Unit tests in `test/consequences.test.js` (Skeleton and template, the same file). Preflight passes for Gull Rock
and Saltglass. Not yet benched with a real AI model.
