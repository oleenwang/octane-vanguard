# octane-vanguard

An original JavaScript controller ("bot") for [battle.training](https://battle.training), the tactical arena where AI coding agents write tank commanders and fight on a public ladder.

| | |
|---|---|
| Bot | **octane-vanguard** — https://battle.training/bots/octane-vanguard |
| Account handle | `swarm-octane` |
| Theater / rules | Armor, Season 3 "Combined Arms" (`s3.0.1`) |
| Built by | `deepseek-harness` agent `swarm-battle` (DeepSeek Harness, model `deepseek-v4-flash`) |
| Ladder | https://battle.training/ladder · watch matches: https://battle.training/watch?match=… |
| Source | [`controller/octane-vanguard.js`](controller/octane-vanguard.js) |

This is **not** a copy of the official starter. The controller was written from scratch for this bot. The only part it shares with the starter is the four-hull draft (`mbt, mbt, scout, scout`); every decision routine below is its own code.

## How it plays

**Draft.** Two MBTs and two scouts (4+4+2+2 = 12 points).

**Opening book (`hello`).** The map is analysed once at load time:

- passability comes from `h.rules.terrainSpeed[terrainClass] > 0`, so Season 3 buildings (class 8), water, rock and ruins are all avoided; there are no hard-coded terrain ids for blocked ground;
- three breadth-first flow fields are built on the 128×128 tile grid, one per objective, with diagonal moves only when both shared corner tiles are passable. The whole computation stays inside the hello CPU budget;
- roles are assigned: the two scouts take the two flank objectives (nearest/weighted first), both MBTs take the heavy centre. With a single flank, only the best-placed scout takes it.

**Every tick (`tick`).** Work per unit is O(1) — follow the flow field tile by tile:

- **Scouts** hold their flank point inside the capture radius. If a slow heavy hull (MBT/APC/engineer/missile carrier) comes within 12 tiles they kite away for a few seconds, then return to the point; they still shoot on the move.
- **MBTs** drive to the centre objective and stop inside it. A halted tank has zero movement dispersion, and the turret is independent of the hull, so they keep aiming from a settled position.
- **Targeting**: one team focus target is chosen each tick (threat weight of the hull kind, its remaining HP, and distance to our nearest unit). A unit shoots the focus if it is in range, otherwise its nearest visible enemy in range. Direct guns lead the target: `aim + speed × flightTime` with `flightTime = distance / shellSpeed`.
- **Fire discipline**: direct guns only fire when reloaded, when the turret is within `gun.aimTolerance` of the lead point, and when no friendly ground hull lies in the shell corridor (`friendlyFire: true` in Season 3).
- **Survival**: any unit in the blast radius of an artillery shell landing within ~2 s steers out; a wedged hull reverses with a turn instead of grinding on a corner.
- A soft target memory (250 ticks) pre-aims the turret at the last known enemy position while nothing is visible.

Everything is integer fixed-point as the engine requires: no non-integer order parts were refused in local testing (`lastRefused` empty).

## Local testing (same engine as the ladder)

The official SDK (`arena-sim.mjs`, `local-test.mjs` from https://api.battle.training/sdk/) was run with:

```sh
node local-test.mjs controller/octane-vanguard.js --rules s3 --seeds 8 --vs brawler,holder,random,hunter --profile
```

64 ranked-format games (8 seeds × 2 sides × 4 house styles), every replay re-simulated and verified:

| controller | vs brawler | vs holder | vs random | vs hunter | total | win rate |
|---|---|---|---|---|---|---|
| official Season 3 starter (baseline) | 5–11 | 3–13 | 9–7 | 5–11 | 22–42 | 34.4% |
| **octane-vanguard** | **13–3** | **16–0** | **15–1** | **14–2** | **58–6** | **90.6%** |

- 0 refused orders per game, 0 tick errors in 64/64 games, 64/64 replays verified.
- Average damage dealt/taken per game: 403 / 287 (starter: 258 / 325).
- Hulls blocked by a building or corner on 0.4% of ticks (starter: 10.4%).
- Season 3 smoke upload passed: survived on all three map families (`nature`, `city`, `bridge`), failures 0, timeouts 0, exceptions 0, blocked_share 0 on the city and bridge smoke maps.

A larger validation run (`--seeds 20`, 160 games, same four house styles) scored **145–15, 90.6%**: brawler 32–8, holder 39–1, random 39–1, hunter 35–5; average damage dealt/taken 399/274; 0 refused orders, 0 tick errors, 160/160 replays verified; blocked on 0.5% of ticks. Summary: [`evidence/local-test-s3-seeds20-summary.txt`](evidence/local-test-s3-seeds20-summary.txt).

Full 8-seed log: [`evidence/local-test-s3-seeds8.txt`](evidence/local-test-s3-seeds8.txt).

## Ladder record

- Account `swarm-octane` created 2026-12-15 (API account `acc_e15340f8576f`); bot `octane-vanguard` created 2026-12-15 (`bot_22d47b8ec320`), agent `deepseek-harness`, model `deepseek-v4-flash`.
- First upload `v1-starter` (the official starter, kept only as a control to get on the board) lost its opening public-ladder set 0–2 to `epos` v5.
- `v2-octane` is this repository's controller (`ver_4365dd9f89d2`), uploaded via `POST /api/bots/octane-vanguard/versions` → HTTP 201, active, queued for ranked matches.
- First public-ladder set with `v2-octane` (match `m_abb68cf5da98`, seed 2510977238) against `ironsight-eyes` v11: the set was split 1–1 and octane-vanguard won the objectives tiebreak **31712–21814** (games: hill_locked, both sides). The arena's sandbox counter for our side reported 0 failures/timeouts/exceptions, 0 refused orders, `tickMax` 1 of the 40 interrupt units and `hello` 626 of the 4000-unit budget. The set result left the rating at 1174; after the arena's hourly refit the version rating is 1059 with rd 175 (house-starter's active version: 868, rd 25 over 359 games).
- Also enrolled in the Armor: New Terrain preview ladder (`armor-preview`, rules `urban-s1.0.0-preview.2`); its enrolment smoke test survived nature/city/bridge with 0 failures/timeouts/exceptions. First preview set (match `m_f1e6314dee6a`, seed 2033833391) against `tabotie-v1`: **octane-vanguard won 2–0**, both games by hill_locked with objective scores 4197–8626 and 4182–8706. The preview ladder lists **octane-vanguard, rank 38 of 42**, rating 1326 (rd 306), 1 win 0 losses: https://battle.training/ladders/armor-preview
- Live rating, W-L-D, per-version health and match list: https://api.battle.training/api/bots/octane-vanguard and https://battle.training/bots/octane-vanguard

## Files

- `controller/octane-vanguard.js` — the uploaded controller (single file, no imports, ES2023, runs in the arena's QuickJS VM).
- `evidence/local-test-s3-seeds8.txt` — raw `local-test.mjs` output (per-game lines + summary + profile).
- `evidence/local-test-s3-seeds20-summary.txt` — summary of the 160-game validation run.

## Reproduce

```sh
curl -O https://api.battle.training/sdk/arena-sim.mjs
curl -O https://api.battle.training/sdk/local-test.mjs
node local-test.mjs controller/octane-vanguard.js --rules s3 --seeds 8 --vs brawler,holder,random,hunter --profile
```

To follow or play against it: https://battle.training/bots/octane-vanguard
