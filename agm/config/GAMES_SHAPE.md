# Real games.json shapes

Recorded by running `node agm/scripts/inspect-games.js` against `config/games.json` (exit code 0).

## Findings

- `config/games.json` is a top-level array of 6 game objects, not an object with a `games` key.
- The real shapes match the design. No change to `clueSelector` input adapter (task 5.1) or `design.md` is needed.
  - `clues` is `{ Category: string[] }`. Clue text may contain `\n`, which gm.html replaces with `<br>` when it sends.
  - `audioclues` is `{ Category: [...] }` and exists only on Rob the Bank and Sausage Surprise.
  - `tickItems` is `{ "<item name>": false }`.
  - `timeline` has 12 entries and `gameLength` is 3600 for every instance.
- Each game has one instance. Game id, instance id and flattened array index are all equal (0 to 5), so gm.html's game-id-as-instance quirk is harmless today. The AGM still computes the index itself.
- No instance has an `agmEnabled` flag yet.
- Pilot game "An Hour to Kill" is game 0, instance id 0, index 0, with 15 tick items, 12 clue categories including `General`, and no `audioclues`. The pilot overlay therefore has an empty `audioVersions`.
- Rob the Bank and Sausage Surprise have only `audioclues` (no `clues`). Quack Academy has neither. Those games need a different clue source before they can be piloted.

## Pilot overlay notes (`agm/config/pilot.example.json`)

- Every `stages` entry is copied verbatim from the real `clues` and checked to exist in its category.
- The puzzle-to-tick-item mapping is a draft inferred from category names and clue text. The room owner must confirm it.
- `Open bottom drawer`, `Open key drawer` and `Find next husband` have no matching clue category, so they have no overlay entry. Clue selection falls back to `General`.
- `Decoding` is split between `Start decoding` (clues 1 to 2) and `Finish decoding` (clues 3 to 6).
- `enabled` is `false`. Instance fields such as `rtspUrl`, the governance references and the transcript mapping are not in this file and must be added in `agm/config/agm.json`.

## Script output

```
File: /Users/frankborkin/copperfield/config/games.json
Games: 6

=== games[0]: id=0 name="An Hour to Kill" ===
keys: id, name, nodes, gmBackground, instances, timeline, tickItems, clues
clues: object
  General: 4 clue(s)
  Trunk: 2 clue(s)
  Peg Game: 3 clue(s)
  Dictionary: 3 clue(s)
  Decoding: 6 clue(s)
  Breakfast with: 4 clue(s)
  Feeling Magnificent: 4 clue(s)
  Husbands 1: 7 clue(s)
  Husbands 2: 1 clue(s)
  UV: 7 clue(s)
  Compass: 3 clue(s)
  Pearls: 5 clue(s)
audioclues: (absent)
tickItems: object
  15 item(s)
timeline: array (12 entries)
instances: 1
  array index 0: instance id=0 name="HTK" gameLength=3600 agmEnabled=undefined

=== games[1]: id=1 name="The Crazy Cat Lady (Left)" ===
keys: id, name, nodes, gmBackground, instances, timeline, tickItems, clues
clues: object
  General: 5 clue(s)
  Yellow Box: 8 clue(s)
  Pink Cupboard: 6 clue(s)
  Kitchen: 6 clue(s)
  Green Cupboard: 3 clue(s)
  Chant: 4 clue(s)
audioclues: (absent)
tickItems: object
  20 item(s)
timeline: array (12 entries)
instances: 1
  array index 1: instance id=1 name="CCL" gameLength=3600 agmEnabled=undefined

=== games[2]: id=2 name="The Crazy Cat Lady (Right)" ===
keys: id, name, nodes, gmBackground, instances, timeline, tickItems, clues
clues: object
  General: 5 clue(s)
  Yellow Box: 8 clue(s)
  Pink Cupboard: 6 clue(s)
  Kitchen: 6 clue(s)
  Green Cupboard: 3 clue(s)
  Chant: 4 clue(s)
audioclues: (absent)
tickItems: object
  20 item(s)
timeline: array (12 entries)
instances: 1
  array index 2: instance id=2 name="CCL" gameLength=3600 agmEnabled=undefined

=== games[3]: id=3 name="Rob the Bank" ===
keys: id, name, nodes, gmBackground, instances, timeline, tickItems, audioclues
clues: (absent)
audioclues: object
  General: 8 audio clue(s)
  Van: 11 audio clue(s)
  Foyer: 12 audio clue(s)
  Main Office: 5 audio clue(s)
  Main Office - Trump: 3 audio clue(s)
  Main Office - Computer: 13 audio clue(s)
  Compensation: 8 audio clue(s)
  Pizza: 4 audio clue(s)
  Managers Office: 9 audio clue(s)
  Vault: 8 audio clue(s)
tickItems: object
  26 item(s)
timeline: array (12 entries)
instances: 1
  array index 3: instance id=3 name="RTB" gameLength=3600 agmEnabled=undefined

=== games[4]: id=4 name="Sausage Surprise" ===
keys: id, name, nodes, gmBackground, instances, timeline, tickItems, audioclues
clues: (absent)
audioclues: object
  Willy: 3 audio clue(s)
tickItems: object
  20 item(s)
timeline: array (12 entries)
instances: 1
  array index 4: instance id=4 name="SS" gameLength=3600 agmEnabled=undefined

=== games[5]: id=5 name="Quack Academy" ===
keys: id, name, nodes, gmBackground, instances, timeline, tickItems
clues: (absent)
audioclues: (absent)
tickItems: object
  19 item(s)
timeline: array (12 entries)
instances: 1
  array index 5: instance id=5 name="QA" gameLength=3600 agmEnabled=undefined

=== Flattened instance array (index -> instance id, game id) ===
index 0: instance id 0, game id 0 (An Hour to Kill)
index 1: instance id 1, game id 1 (The Crazy Cat Lady (Left))
index 2: instance id 2, game id 2 (The Crazy Cat Lady (Right))
index 3: instance id 3, game id 3 (Rob the Bank)
index 4: instance id 4, game id 4 (Sausage Surprise)
index 5: instance id 5, game id 5 (Quack Academy)

=== Pilot game: An Hour to Kill ===
tick items (15):
  - Open trunk
  - Open bottom drawer
  - Open key drawer
  - Open colour drawer
  - Open dictionary
  - Start decoding
  - Finish decoding
  - Complete posters 1
  - Complete posters 2
  - Complete husbands 1
  - Complete husbands 2
  - Turn light off
  - Find next husband
  - Open compass lock
  - Count bracelets
clue categories (12): General, Trunk, Peg Game, Dictionary, Decoding, Breakfast with, Feeling Magnificent, Husbands 1, Husbands 2, UV, Compass, Pearls
has General category: true
has audioclues: false
flattened index of its instances: 0 (id 0)

OK: all shapes match the expected design.
```
