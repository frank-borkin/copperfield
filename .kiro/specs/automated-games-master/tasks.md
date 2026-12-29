# Implementation Plan: Automated Games Master

## Overview

Implementation language is JavaScript (ES modules, Node), matching the repository: 4-space indent, no semicolons, single quotes. The plan has five parts. First it confirms the real `config/games.json` shapes. Then it makes the server changes R1 to R5 in `index.js`. Then it builds the separate `agm/` process: pure logic, pluggable providers, persistence, the action gate and the decision log. The privacy and compliance work for Requirements 13 to 22 is built into those same groups: the strict config schema and startup validation (task 3), the redactor (task 6), sessions, retention and delete-by-session (task 7), the local provider and host guard (task 8) and text-only mode (tasks 6, 8 and 10). Last it adds the `gm.html` pause toggle and safety notice, and the `agm/README.md` compliance deliverables (DPIA/LIA checklist, privacy notice, room signage wording).

Design deviation to note: the design shows `secretMatches`, `allowGmName` and the guard as exports of `index.js`. Importing `index.js` starts the server, so task 2.1 puts these helpers in a new root module `agmGate.js` that `index.js` imports. Property tests for 23 and 24 import that module.

New sub-tasks for Requirements 13 to 22 are appended to the end of each existing group (3.4 onwards, 6.4 onwards, 7.5 onwards, 8.8 onwards, 10.12 onwards, 11.3, 13.4 onwards), so existing task numbers are unchanged.

Requirements 23 to 28 (shared-folder transcript ingestion, Game_Audio exclusion, Track_List matching and audio clue echo handling) are covered the same way. Their configuration and startup rules are appended as 3.12 to 3.15, the Decision_Log columns and kinds as 7.11 and 7.14, session erasure of segment identifiers as 7.12 and 7.13, the `-an` capture flag as 8.15 and 8.16, the read-only folder mount as 11.4, and the README rows and ingestion tests as 13.10 to 13.15. Two new groups hold the new modules: group 14 (`agm/src/ingest/`, the `shared-folder` Transcriber) and group 15 (`agm/src/audio/`, the segment pipeline). Group 16 is a new checkpoint. Group 17 wires the new modules into the engine, request builder and entry point. The old final checkpoint (14) is now group 18; no other task number has changed.

Tests use `node:test` with `fast-check`, at least 100 iterations per property, and an injected clock. Each property test carries the tag `Feature: automated-games-master, Property N: <title>`, and each of Properties 1 to 85 has an optional test sub-task (Property 12 has two: 4.3 for the pure function and 10.12 through the engine; Properties 18, 22, 29 and 33 also get extension sub-tasks 17.12, 7.14, 17.13 and 7.13 for the new inputs). Properties 12, 16, 18 and 20 also run with `decisionMode` `vision` and `text-only` (Requirement 22.3), and Properties 6, 9, 10 and 11 run against both the cloud and the local model Provider (Requirements 20.6, 20.7). Each property test lives in its own file under `agm/test/` (server-side ones under `test/`), so tests can run in parallel.

Requirements 29 to 40 (Gesture_Pipeline and Region_Vision) are covered by new groups appended after the existing ones, so no existing task number changes. Group 19 holds the configuration and startup validation additions and the Decision_Log kinds and columns. Group 20 holds the gesture pipeline: the local-only pose estimator registry and adapters, the frame source and worker, the pure head-touch evaluation and recognition state machine, the Hint_Request router, the lifecycle controller and the privacy lint rule. Group 21 holds the Calibration schema, validation and versioned store, the sharp-based change detection, occlusion, confirmation, drift, availability and crop building, the Calibration_Tool and its lint rule. Group 22 is a new checkpoint. Group 23 wires these modules into the engine, request builder and entry point. Group 24 adds the `agm/README.md` rows, and group 25 is the new final checkpoint. The old final checkpoint keeps the number 18 and is now a mid-plan checkpoint. Each of Properties 86 to 117 has an optional test sub-task. Property 22 gets an extension sub-task (19.6), and Property 14's generator is extended in 23.11. The earlier-requirement criteria that Requirements 29 to 40 extend (3.6, 3.7, 5.8, 5.9, 7.8, 8.7, 8.8, 9.6, 9.7, 11.5, 13.7, 13.8, 14.10, 14.11, 18.2, 19.6, 20.9, 22.8, 22.9) are covered by the sub-tasks that cite them.

## Tasks

- [x] 1. Confirm the real games.json shapes
  - [x] 1.1 Write a read-only inspection script `agm/scripts/inspect-games.js`
    - Read `config/games.json` (the design could not read it) and print, per game: the type and keys of `clues` (expected `{ Category: string[] }`), `audioclues` (expected `{ Category: [{ "<mp3 path>": "<label>" }] }`) and `tickItems` (expected keys used by `index.js` as `g.tickItems`), plus `timeline`, `gameLength` and `instances`.
    - Print the flattened instance array index for each instance id, using the same flattening order as `index.js`.
    - For "An Hour to Kill", print its tick item names, its clue categories (including whether a `General` category exists), and whether it has any `audioclues`.
    - Exit non-zero and list each mismatch against the expected shapes.
    - _Requirements: 6.2, 7.3, 7.4, 7.7, 11.3_

  - [x] 1.2 Run the script and record the findings
    - Run `node agm/scripts/inspect-games.js` and write the output to `agm/config/GAMES_SHAPE.md`.
    - Draft the pilot overlay `agm/config/pilot.example.json` for the pilot game: the puzzle-to-tick-item mapping with `stages` that reference clue text verbatim from the real library, and an empty `audioVersions` unless the game has `audioclues`.
    - If the real shapes differ from the design, adjust the planned `clueSelector` input adapter (task 5.1) and the data model notes in `design.md`. If the shapes differ in a way that affects other components, stop and report the difference instead of continuing.
    - _Requirements: 6.2, 7.3, 7.4, 7.7, 11.3_

- [x] 2. Server changes in index.js (R1 to R5)
  - [x] 2.1 Create `agmGate.js` with the pure helpers
    - Export `secretMatches(presented, expected)` using `timingSafeEqual` and failing closed when `expected` is empty or `presented` is not a string.
    - Export `allowGmName(socket, data)`: an AGM socket has `data.gm` forced to `'AI'`; a non-AGM socket is refused when its name trims and lowercases to `ai`.
    - Export `validInstance(data, instanceCount)` (integer, in range) and `guard(socket, data, kind, ctx)` where `ctx` supplies `instances`, `state`, `tick_items`, `agm_paused` and `agm_enabled`. Apply the design's R2 gates: pause, enablement, running state, known item, boolean value, idempotent tick, string payload types.
    - Export a helper that restricts an AGM socket to the events `gm`, `clue`, `audioclue` and `tickitem`.
    - _Requirements: 2.2, 8.1, 11.2, 12.1, 12.2_

  - [x] 2.2 Wire R1 and R2 into `index.js`
    - Add the `io.use` handshake check: `auth.role === 'agm'` requires `secretMatches(auth.secret, process.env.AGM_SHARED_SECRET)`, otherwise `next(new Error('unauthorized'))` with a winston warning. Set `socket.data.isAgm`.
    - Add `agm_enabled(i)` reading the optional `agmEnabled` flag of the instance object in `games.json`.
    - Call `guard` at the top of the `clue`, `audioclue` and `tickitem` handlers and return when it fails. Add the same gm name check to `showitem` and `action`, and drop `showitem`, `action` and `agm_pause` from AGM sockets.
    - Keep behaviour for human gm.html clients unchanged.
    - _Requirements: 2.2, 11.2, 12.1, 12.2_

  - [x] 2.3 Wire R3, R4 and R5 into `index.js`
    - R3: add `agm_paused[]` (default `false`, not reset by game reset). Add the `agm_pause` event `{ instance, paused, gm }`, accepted only from non-AGM sockets and validated with `validInstance`, which sets the flag, appends a `<gm> paused AI` or `resumed AI` log line and logs through winston. Add `agm_paused` and `agm_enabled` to the `status` payload.
    - R4: in the `tickitem` handler append a log line `MM:SS <gm> ticked <item>` or `unticked <item>` in the style of the clue lines. Keep a bounded `last_actions` array (last 20, reset on game reset) of `{ t, gm, type, item?, text? }` for `clue`, `audioclue` and `tickitem`, and add it to `status`. Make sure AGM ticks still reach `recordTickEvent`.
    - R5: change `socket.to('instance' + instanceId).emit('status', ...)` in `sendStatus` to `io.to(...)`.
    - _Requirements: 1.5, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6_

  - [ ]* 2.4 Write property test for reserved gm name
    - **Property 23: Reserved gm name requires authentication**
    - **Validates: Requirements 12.1, 12.2**

  - [ ]* 2.5 Write property test for server validation
    - **Property 24: Server validation never throws**
    - Generate malformed payloads from `fc.anything()` mixed with near-valid shapes, and run them against `guard` with a stubbed `instances` array.
    - **Validates: Requirements 2.2**

  - [ ]* 2.6 Write server integration tests `test/agm-server.test.js`
    - Start the real server with `AGM_SHARED_SECRET` set. A client with the right secret connects; a wrong or missing secret is rejected; with no server secret every AGM connection is rejected (Requirements 12.1, 12.2).
    - An AGM client that connects first still receives `status` (R5).
    - An AGM `tickitem` creates a `tick_events` row with value 1 and a log line with gm "AI" (Requirement 1.5).
    - After a human `agm_pause`, AGM events are dropped and `status.agm_paused` is true (Requirement 8.1).
    - A human socket sending gm "AI" is ignored. An AGM socket cannot send `action`.
    - Killing the AGM client does not stop `status` broadcasts or timers (Requirement 2.2).
    - _Requirements: 1.5, 2.2, 8.1, 12.1, 12.2_

- [x] 3. AGM scaffold, configuration and provider registry
  - [x] 3.1 Create the `agm/` project and `config.js`
    - Create `agm/package.json` (`"type": "module"`, deps `socket.io-client`, `better-sqlite3`; dev dep `fast-check`) and add `npm run agm`, `npm run agm:log` and `npm run agm:test` scripts to the root `package.json`.
    - Implement `agm/src/config.js` `loadConfig(env, fileText)` per the design's `AgmConfig`, `InstanceConfig`, `Governance`, `PrivacyDeclaration` and `RedactionConfig` types: load the optional untracked `agm/config/agm.json` merged with environment variables (environment wins), read `AGM_SHARED_SECRET`, `CLOUD_MODEL_API_KEY` and `LOCAL_MODEL_API_KEY` from environment or untracked `agm/config/secrets.json`, and validate required fields.
    - Use a strict schema: any unknown key at any nesting level is rejected, and no key enables recognition, matching or identification of people. Resolve defaults: `mode` `cloud`, `decisionMode` `vision`, `redaction.enabled` true, `textOnly.frameCapture` `skip`.
    - Read the new fields: `logRetentionDays`, `transcriptRetentionDays`, `governance` (global) with per-instance `governance` override, `redaction`, `privacy`, `mode`, `decisionMode`, `textOnly`, `localModel`, `localHostAllowlist` and optional `operatorViewPort`.
    - Add `agm/config/agm.example.json` using the design's example values (placeholders, not decisions), and add `agm/config/agm.json`, `agm/config/secrets.json`, `config/agm.db*` (including WAL files) and `config/agm-frames/` to `.gitignore`. Also read the optional `operatorViewPort` and `alertWebhookUrl` (the webhook payload carries the instance number and time only).
    - Ensure no secret is written under `public/`.
    - _Requirements: 3.5, 5.1, 11.1, 11.3, 11.4, 12.3, 13.4, 15.4, 15.5, 16.1, 17.1, 19.2, 20.1, 20.3, 22.6_

  - [x] 3.2 Implement the provider registry, shared prompt and fake providers
    - Create `agm/src/providers/index.js` with `registerProvider(type, kind, factory)` and `createProvider(type, { kind, options })` for types `transcriber` and `model`; each factory carries `locality: 'local' | 'remote'` metadata. `createProvider` throws on an unknown kind.
    - Define the `TranscriberProvider` and `ModelProvider` interfaces as JSDoc typedefs, so decision logic depends only on the interfaces. The `assess` request has `frames`, `transcript`, `tickState` and `visionEnabled`, no audio field, and no session, instance or booking identifier.
    - Config validation rejects a transcriber whose factory is not `locality: 'local'`.
    - Create `agm/src/providers/prompt.js` shared by both OpenAI-compatible providers. Every system prompt contains the fixed no-identification instruction, with a text-only variant that says no images are supplied.
    - Add `providers/model/fake.js`, `providers/model/fake-remote.js` (remote locality, for testing refusals) and `providers/transcriber/fake.js`, registered only when `NODE_ENV=test`.
    - _Requirements: 4.1, 4.2, 4.5, 5.1, 19.3, 20.2, 21.7_

  - [ ]* 3.3 Write unit tests for the config loader
    - Cover: valid config; missing shared secret; unknown provider kind; remote transcriber kind rejected; environment overriding file values; secrets absent from loaded log-safe output.
    - Cover the new fields: governance, retention, redaction, privacy and transfer fields are read (Requirements 13.4, 15.4, 16.1, 17.1); `localModel` endpoint and model are read (Requirement 20.3); `text-only` is accepted with `cloud` and with `local` and without any vision-model field (Requirements 22.6, 22.7).
    - _Requirements: 4.1, 5.1, 11.4, 12.3, 13.4, 15.4, 16.1, 17.1, 20.3, 22.6, 22.7_

  - [x] 3.4 Implement `startupValidation.js` and the pure address helpers
    - Implement `validateStartup(config, registry, today)` returning `{ fatal, instanceRefusals, effectiveGovernance }` with each rule in the design's startup table: invalid `mode` or `decisionMode`; `transcriptRetentionDays > logRetentionDays` or either missing or negative; redaction patterns that do not compile or a name equal to a placeholder word; the governance gate per instance (non-blank refs, valid past-or-today `YYYY-MM-DD` dates, instance override over global); Cloud_Mode privacy declaration (all fields, `processorStatus` `processor`, non-blank `dpaRef`, `noTraining` true, retention 0 or at most the maximum); transfer mechanism for restricted regions; Local_Mode endpoint, allowlist and provider-locality checks. In Local_Mode do not read `privacy` or `transferMechanism`.
    - Each issue names the failing field, for example `privacy.noTraining: must be true`.
    - Implement `regionClass(code)` (UK, EEA, otherwise restricted, malformed treated as restricted).
    - Create `agm/src/localHostGuard.js` with the pure `isLocalAddress` (including IPv4-mapped IPv6 unwrapping and excluding link-local) and `hostAllowed`. The guarded transport is added to the same file in task 8.9.
    - _Requirements: 13.4, 13.5, 15.5, 15.8, 16.1, 16.2, 16.3, 16.4, 16.5, 17.2, 17.3, 17.4, 20.1, 20.5, 21.1, 21.5, 21.7_

  - [ ]* 3.5 Write property test for the governance gate
    - **Property 25: Governance gate**
    - **Validates: Requirements 13.4, 13.5**

  - [ ]* 3.6 Write property test for the privacy declaration gate
    - **Property 30: Privacy declaration gate**
    - **Validates: Requirements 16.1, 16.2, 16.3, 16.4, 16.5**

  - [ ]* 3.7 Write property test for the transfer mechanism gate
    - **Property 31: Transfer mechanism gate**
    - **Validates: Requirements 17.2, 17.3, 17.4**

  - [ ]* 3.8 Write property test for the no-biometric configuration
    - **Property 35: No biometric configuration**
    - Add keys such as `biometric`, `faceRecognition` and `faceEmbedding` at generated nesting levels of a valid config and check `loadConfig` rejects it.
    - **Validates: Requirements 19.2**

  - [ ]* 3.9 Write property test for mode resolution
    - **Property 37: Mode resolution and mode-specific checks**
    - **Validates: Requirements 20.1, 20.5**

  - [ ]* 3.10 Write property test for Local_Mode startup refusals
    - **Property 42: Local mode startup refusals**
    - Use a stub DNS `lookup` for hostname allowlist entries.
    - **Validates: Requirements 21.1, 21.5, 21.7**

  - [ ]* 3.11 Write property test for the no-identification instruction
    - **Property 36: No-identification instruction in every request**
    - **Validates: Requirements 19.3**

  - [x] 3.12 Add shared-folder, game-audio and Track_List configuration and validation
    - Extend the strict schema in `agm/src/config.js` with `sharedTranscripts` (`folder`, `pollIntervalSec`, `partialLineTimeoutSec`, `maxLineBytes`, `maxSegmentChars`, `maxBytesPerPoll`, `maxSegmentsPerMinute`, `maxFileBytes`, `malformedThreshold`, `stalenessSec`, `futureToleranceSec`, `clockSamples`, `writeLatencySec`, `maxPlausibleOffsetSec`, `settleSec`, `maxTranscriptAgeSec`, `logRetentionDays`), the per-instance `transcript` block (`room`, `log`, `rotatedGlob`, `clockOffsetSec`), `gameKey`, `alertWebhookUrl`, and the per-game `games` block (`AudioExclusionConfig` with `enabled` defaulting to true, `introMedia`, `backgroundTrack`, `backgroundStates`, Playback_Allowance values, `minOverlapFraction`, `playbackChannels`, `trackMatch`, `echo`, `tracks`). Unknown keys stay rejected.
    - Load each Track_List entry unchanged when it has a `path`, a `title` and a positive finite `durationSec`. Drop any other entry with an error that names the game and entry index, and keep loading the rest. Reject lyrics above 20 000 characters as an entry error.
    - Extend `validateStartup` in `agm/src/startupValidation.js` with the design's new rows: fatal global refusals for the shared-folder block (blank or relative `folder`, `pollIntervalSec` missing or above 5, any missing or non-positive limit or threshold); per-instance disables (log path absolute, containing `..` or NUL, or outside `folder`; duplicate log; `transcript` with `audioUrl`; `transcript` without `sharedTranscripts`; neither `transcript` nor a global `transcriber`; `gameKey` missing or naming no `games` entry); and per-game issues for invalid allowance, overlap, threshold, `minWords` or echo values.
    - Add a `sharedTranscripts`, `games` and instance `transcript` example, with placeholder values, to `agm/config/agm.example.json`.
    - _Requirements: 4.6, 4.7, 15.10, 23.2, 23.8, 23.9, 24.2, 24.7, 24.8, 24.10, 24.16, 25.2, 25.4, 25.5, 25.6, 26.2, 26.7, 27.1, 27.2, 27.4_

  - [ ]* 3.13 Write property test for the shared-folder configuration gate
    - **Property 68: Shared-folder configuration gate**
    - **Validates: Requirements 23.2, 23.9, 25.2, 4.7, 26.7**

  - [ ]* 3.14 Write property test for Track_List loading
    - **Property 77: Track_List loading**
    - **Validates: Requirements 27.1, 27.2**

  - [ ]* 3.15 Write unit tests for the shared-folder and game-audio config examples
    - Check that the sample `sharedTranscripts`, `games` and instance `transcript` blocks load, and that the folder, the mapping, the poll interval and the Playback_Allowance values are read from configuration. Put the tests in a new file so they do not clash with 3.3.
    - _Requirements: 23.2, 26.7, 27.1, 27.4_

- [x] 4. Progress model and state mirror
  - [x] 4.1 Implement `progress.js`
    - Implement the `Progress` structure with `ticked`, `ticksByAgm`, `reversed`, `stageSent`, `sentTexts`, `sentAudio`, `lastClueAtMs` and `lastTickAtMs`, with reset when the state returns to `reset`.
    - Implement `tickGuard`, `stallThreshold` (derive elapsed time from the `getAverageTickTimes` time-remaining values; fall back to the per-puzzle override, then the default) and `currentPuzzle`.
    - _Requirements: 6.1, 6.2, 6.4, 6.5, 8.5_

  - [ ]* 4.2 Write property test for stall threshold derivation
    - **Property 15: Stall threshold derivation**
    - **Validates: Requirements 6.4, 6.5**

  - [ ]* 4.3 Write property test for the tick guard
    - **Property 12: Tick guard**
    - Tests `tickGuard` directly. Task 10.12 runs the same property through the engine in both decision modes.
    - **Validates: Requirements 6.1, 6.2, 8.5**

  - [x] 4.4 Implement `stateMirror.js`
    - Implement `applyStatus(prev, status, nowMs, ownRecent)` producing `tick_on`, `tick_off`, `human_clue`, `human_audioclue`, `paused`, `resumed` and `state_changed` events.
    - Use `status.last_actions` to detect human clues, de-duplicating by `t` and `type`. Fall back to parsing `status.log` lines when `last_actions` is absent.
    - Add a tick-off of an AGM-ticked item to `reversed`. Map instance id to array index for each `status`.
    - _Requirements: 6.3, 8.4, 8.5_

  - [ ]* 4.5 Write property test for progress mirroring
    - **Property 13: Progress mirrors the server**
    - **Validates: Requirements 6.3**

  - [ ]* 4.6 Write property test for reversed ticks
    - **Property 14: Reversed ticks are never re-ticked**
    - **Validates: Requirements 8.5**

- [x] 5. Clue selection
  - [x] 5.1 Implement `clueSelector.js`
    - Implement `selectClue` and `validateOverlay`. Return library text verbatim, with the `\n` to `<br>` replacement that gm.html applies.
    - Take the next unsent stage for the puzzle (clues sent by human gms count, matched by text). When stages are exhausted, fall back to the next unsent `General` clue, then to `null`.
    - Return `audioclue` with the mapped path when `audioVersions[text]` exists, is present in the game's `audioclues` and is not in `sentAudio`; otherwise a text clue.
    - Use the input adapter confirmed in task 1.2. `validateOverlay` returns a list of errors, and a non-empty list disables the instance.
    - _Requirements: 7.3, 7.4, 7.5, 7.7_

  - [ ]* 5.2 Write property test for verbatim clues and stage progression
    - **Property 17: Verbatim clues and stage progression**
    - **Validates: Requirements 7.3, 7.4, 7.5**

  - [ ]* 5.3 Write property test for audio version preference
    - **Property 19: Audio version is preferred**
    - **Validates: Requirements 7.7**

- [x] 6. Input selection and face blur
  - [x] 6.1 Implement `selection.js`, `buildRequest` and the blur stage
    - Implement `selectInputs(frames, transcript, rule, nowMs, decisionMode)` returning only the newest frames spaced by the rule and transcript segments within `maxTranscriptSec`. When `decisionMode` is `text-only` it returns `frames: []` without reading the frame store and never invokes the blur stage.
    - Implement `buildRequest(...)` which passes each transcript text through the redactor again immediately before the model call (when redaction is enabled), sets `visionEnabled`, and includes `tickState`, with no session or instance identifier.
    - Define the `FaceBlurProvider` interface with a local default implementation that runs in a child process through `spawn` with an argument array. When `faceBlur` is true, pass each selected frame through it; drop the frame if blurring fails; never retain the unblurred bytes once the blurred copy is stored. The interface returns bounding boxes only (`detect(frame): Promise<{x,y,w,h}[]>`) and has no embedding or template type.
    - _Requirements: 4.2, 5.2, 5.3, 15.2, 19.4, 22.1, 22.2_

  - [ ]* 6.2 Write property test for cloud request contents
    - **Property 6: Model requests contain only selected frames and text**
    - Run against both the cloud and the local model Provider (using stub transports).
    - **Validates: Requirements 4.2, 5.2, 20.6**

  - [ ]* 6.3 Write property test for blurred frames
    - **Property 9: Blurred frames only**
    - Run against both the cloud and the local model Provider.
    - **Validates: Requirements 5.3, 20.6**

  - [x] 6.4 Implement `redactor.js`
    - Implement `createRedactor(cfg)` returning `{ redact(text) }` with placeholders `[EMAIL]`, `[PHONE]` (UK formats with and without `+44`), `[ADDRESS]`, `[POSTCODE]`, `[NAME]` for configured names (case-insensitive, whole-word, Unicode-normalised) and `[TYPE]` for `extraPatterns`.
    - Use one combined regular expression in the design's priority order so a placeholder is never rescanned and `redact` is idempotent. Split segments longer than 2000 characters before matching. When `enabled` is false return the text unchanged.
    - Create the in-memory `transcriptBuffer` whose `add(segment)` redacts before storing. A redactor exception drops the segment and records a `redaction_failure` entry through a log port; unredacted text is never stored or sent. The buffer is cleared when the session closes.
    - _Requirements: 15.1, 15.2, 15.3, 15.4_

  - [ ]* 6.5 Write property test for redaction of identifiers
    - **Property 27: Redaction replaces identifiers**
    - **Validates: Requirements 15.1**

  - [ ]* 6.6 Write property test for redaction idempotence
    - **Property 28: Redaction is idempotent and leaves clean text alone**
    - **Validates: Requirements 15.1, 15.4**

  - [ ]* 6.7 Write property test for redaction before every sink
    - **Property 29: Redaction precedes every sink**
    - Check the model request built by `buildRequest` and the rows written by `decisionLog.write`.
    - **Validates: Requirements 15.2, 15.3**

  - [ ]* 6.8 Write property test for text-only requests
    - **Property 43: Text-only requests carry no frames**
    - Run with cloud and local fake providers and assert the blur stage is never invoked.
    - **Validates: Requirements 22.1, 22.2**

- [x] 7. Persistence: decision log, frame store, sessions and erasure
  - [x] 7.1 Implement `decisionLog.js`
    - Create the `decisions` table in `config/agm.db` with the design's columns, including `session_id`, `mode`, `vision_enabled`, `transcript_expires_at` and `expires_at`. Writes are synchronous and happen before the socket event is emitted.
    - Implement `write(entry)` with a mandatory `sessionId` argument (explicit `null` allowed only for `startup`, `refusal`, `resync_failed`, `disabled`, `unsynced` and connection kinds) and `read(instance, { from, to })` ordered by `ts, id`. Set `expires_at` and `transcript_expires_at` from `logRetentionDays` and `transcriptRetentionDays`. Redact `transcript` and `rationale` again before the INSERT when redaction is enabled. Scrub the API key and shared secret from any stored error text.
    - Record the active `mode` and `vision_enabled` on every row, and write the `startup` row recording mode, decision mode, provider kind and, in Local_Mode, the endpoint host.
    - Implement `sweep(now)`: set `transcript` to NULL where `transcript_expires_at <= now` leaving all other fields, then delete rows where `expires_at <= now`.
    - Add the `agm:log` CLI (`npm run agm:log -- --instance 0 --since 2h`).
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 15.3, 15.5, 15.6, 18.6, 20.8, 22.5_

  - [ ]* 7.2 Write property test for the decision log round trip
    - **Property 22: Decision log round trip and ordering**
    - Use a temporary SQLite file, close and reopen the store. Include the session id in the compared fields.
    - **Validates: Requirements 9.3, 9.4**

  - [x] 7.3 Implement `frameStore.js`
    - Write JPEGs to `config/agm-frames/<session_id>/<id>.jpg` with an index row (`frame_id`, `session_id`, `instance`, `created_at`, `sent_to_model`, `retain_until`). `save` takes a mandatory session id, validated against a UUID pattern before use in any path. The index has no embedding or template column.
    - Write nothing in Text_Only_Mode.
    - Implement `sweep(now)`, which deletes frames whose retention has expired and which are not referenced by an unexpired Decision_Log entry. Run it at startup and every minute, together with the Decision_Log sweep.
    - _Requirements: 5.4, 5.5, 9.5, 18.6, 19.4, 22.4_

  - [ ]* 7.4 Write property test for the retention sweep
    - **Property 10: Frame retention sweep**
    - Run against both the cloud and the local model Provider configurations.
    - **Validates: Requirements 5.4, 5.5, 9.5, 20.6**

  - [x] 7.5 Implement `sessions.js`
    - Create the `sessions` table (`session_id` UUID v4, `instance`, `started_at`, `ended_at`, `erased_at`) and `createSessionManager({ db, clock, uuid })` with `onState(instance, prev, next)` and `current(instance)`.
    - Open a session on the first `running` after `reset`, close it on `reset`, and persist the open session so a restart while the server is still `running` resumes the same id. Never send a session id to a model or to the server.
    - _Requirements: 18.6_

  - [x] 7.6 Implement `erasure.js` and the operator CLIs
    - Create the `erasures` table and `eraseSession({ db, frameStore, transcriptBuffer, sessionId, clock })` following the design: validate the UUID, insert an idempotent `open` row, refuse with `session_active` while the session is open, delete Frame files then index rows (a missing file counts as deleted), purge buffer segments, count and delete Decision_Log rows, set `sessions.erased_at`, mark the row `complete` with counts. The erasure record holds the session id, timestamps, counts and a failure code only.
    - On any failed step store the failure code, report it to the Operator and keep the request `open`. Implement `retryOpenErasures()`, run at startup, on session close and with each sweep; every step is idempotent. Take an injectable file-system port for failure injection.
    - Add the `agm:erase` (`-- --session <uuid>`) and `agm:sessions` (`-- --instance 0 --since 2h`) CLIs and their scripts in the root `package.json`.
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5_

  - [ ]* 7.7 Write property test for retention ordering and transcript expiry
    - **Property 26: Retention ordering and transcript expiry**
    - Use `validateStartup` for the ordering rule and `decisionLog.sweep` on a temporary SQLite file for expiry.
    - **Validates: Requirements 15.5, 15.6, 15.8**

  - [ ]* 7.8 Write property test for session tagging
    - **Property 32: Session tagging**
    - **Validates: Requirements 18.6**

  - [ ]* 7.9 Write property test for session erasure
    - **Property 33: Session erasure**
    - Use a temporary SQLite file and directory holding several sessions.
    - **Validates: Requirements 18.1, 18.2, 18.3, 18.4**

  - [ ]* 7.10 Write property test for failed erasure
    - **Property 34: Failed erasure stays open until complete**
    - Inject deletion failures through the file-system port and check retry and idempotence.
    - **Validates: Requirements 18.5**

  - [x] 7.11 Extend `decisionLog.js` with the ingestion and audio columns and kinds
    - Add the columns `audio_exclusion`, `seg_start`, `seg_end`, `reason_category`, `track_title`, `window_ref`, `source_log`, `line_offset` and `audio_path`. Add them to existing databases with `ALTER TABLE ... ADD COLUMN` when missing.
    - Accept the kinds `transcript_malformed`, `transcript_late`, `transcript_clock`, `transcript_stale`, `transcript_recovered`, `ingest_failure`, `segment_excluded`, `segment_low_confidence`, `playback_untimed` and `echo_suppressed`, each with the `reason_category` vocabulary from the design. Reject any other `reason_category`, so transcript line content can never be stored there.
    - Store `transcript` only on `segment_excluded`, `segment_low_confidence` and `echo_suppressed` rows, and only redacted when redaction is enabled. `transcript_malformed` and `transcript_late` rows carry no text. Record `audio_exclusion` 0 on every row written for a game with exclusion disabled.
    - Keep the session id rule: these kinds carry the open session id, because ingestion runs only while the timer runs.
    - _Requirements: 23.7, 24.6, 24.9, 24.10, 24.11, 25.10, 26.3, 26.13, 26.14, 27.7, 28.8_

  - [x] 7.12 Extend `erasure.js` to delete ingested segment identifiers
    - In step 4 of `eraseSession`, delete the session's `ingest_seen` rows (hashed segment identifiers) before the `decisions` rows, treating a missing table as zero rows. Purge the session's classified segments from the in-memory buffer, and count them with the transcript count. Leave `ingest_checkpoints` alone, because it holds file identity and offsets only.
    - Keep every step idempotent, so a retry after a partial failure completes.
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 24.15_

  - [ ]* 7.13 Extend the session erasure property test with ingestion data
    - **Property 33: Session erasure**
    - Add `ingest_seen` rows and excluded-segment, low-confidence and echo rows for several sessions to the generated state, and check that only the erased session's rows are removed. Extend the test file from 7.9.
    - **Validates: Requirements 18.1, 18.2, 18.3, 18.4**

  - [ ]* 7.14 Extend the decision log round trip property test with the new columns
    - **Property 22: Decision log round trip and ordering**
    - Include the new columns and kinds in the written and re-read entries, and check that rows keep `ts, id` order after the database is closed and reopened. Extend the test file from 7.2.
    - **Validates: Requirements 9.3, 9.4**

- [x] 8. Frame capture, transcription and model providers
  - [x] 8.1 Implement `frameSampler.js`
    - Schedule captures at `start + n * interval` on a monotonic clock while the mirrored state is `running`, and stop otherwise.
    - In Text_Only_Mode follow `textOnly.frameCapture`: `skip` creates no scheduler; `view-only` captures and passes each Frame only to the in-memory `LatestFrameHolder` from task 8.8, never to `frameStore` or a model. The camera alert applies in `view-only` and not in `skip`.
    - Capture with `spawn('ffmpeg', [...args])` using an argument array, `-rtsp_transport tcp`, a 4 s timeout, and the RTSP URL read from instance config.
    - Log each failure to the Decision_Log, count consecutive failures, and raise the camera alert exactly once at 6 consecutive failures (an `agm_alert` entry, an error log line, and the optional webhook from config). Reset the counter on success.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5_

  - [ ]* 8.2 Write property test for capture scheduling
    - **Property 4: Frame capture runs only while the timer runs**
    - **Validates: Requirements 3.1, 3.2**

  - [ ]* 8.3 Write property test for the camera alert
    - **Property 5: Camera alert after six consecutive failures**
    - **Validates: Requirements 3.3, 3.4**

  - [x] 8.4 Implement the `whisper-local` transcriber provider
    - Run a local whisper.cpp binary as a child process through `spawn` with an argument array, and register it as a `local: true` transcriber.
    - Tag each text segment with the instance number and a timestamp, then hand it to the redacting `transcriptBuffer` (task 6.4) so raw text exists only in the callback. Run only while the instance timer is running.
    - On failure, log to the Decision_Log, restart with backoff, and let the engine continue from frames.
    - _Requirements: 4.1, 4.3, 4.4, 4.5_

  - [ ]* 8.5 Write property test for transcript segment tagging
    - **Property 7: Transcript segments carry instance and timestamp**
    - **Validates: Requirements 4.3**

  - [x] 8.6 Implement the `cloud-openai-compatible` model provider
    - Register it as a `model` kind with `locality: 'remote'`. Send an HTTPS chat-completions request with image and text parts only, using messages from `providers/prompt.js`. Endpoint, model and key come from options and environment. Enforce `timeoutMs` with an `AbortSignal`. Build it only in Cloud_Mode, after the privacy and transfer checks pass.
    - Validate the response schema (`completed` array of strings, `askedForHelp` boolean, `rationale` string). Drop `completed` items that are not configured tick items. Treat malformed output as a failure.
    - _Requirements: 5.1, 5.2, 5.6, 12.3, 19.3_

  - [ ]* 8.7 Write unit tests for provider failure handling
    - Transcriber throws and the pipeline continues from frames with a logged failure (Requirement 4.4). `spawn` is called with an argument array and the configured RTSP URL (Requirement 3.5). Cloud timeout and malformed output are reported as failures. A redactor exception drops the segment and records `redaction_failure`. Local model timeout and malformed output are reported as `model_failure`.
    - Check that `spawn` is not given a shell, that `view-only` capture leaves the frame store empty, and that the face blur interface returns boxes only and the frame index has no embedding column (Requirement 19.4).
    - _Requirements: 3.5, 4.4, 5.6, 15.1, 19.4, 20.7, 22.4_

  - [x] 8.8 Implement `LatestFrameHolder`
    - Hold one Frame per instance in memory, overwritten each cycle, never written to disk and never passed to a model.
    - Expose it on a loopback-only HTTP port only when `operatorViewPort` is configured. If the port cannot bind, log it and keep the holder in memory only.
    - _Requirements: 22.4_

  - [x] 8.9 Implement the guarded transport in `localHostGuard.js`
    - Add `BlockedRequestError` (`host`, `cause` of `not_allowlisted`, `non_local_address`, `redirect` or `bad_url`) and `createGuardedTransport({ allowlist, lookup, http, https })` with `post(url, jsonBody, { signal, headers })` resolving `{ status, bodyText }`.
    - Enforce per request: only `http:` and `https:` without credentials; host must be in the allowlist; IP literals must pass `isLocalAddress`; hostnames are resolved with a custom `lookup` using `all: true`, every address must pass `isLocalAddress`, and the socket connects to an address from the verified set (support both single and `all` callback forms); any `3xx` throws `BlockedRequestError('redirect')` with the `Location` host and is not followed; environment proxy variables are ignored.
    - _Requirements: 21.2, 21.3, 21.4, 21.6_

  - [x] 8.10 Implement the `local-openai-compatible` model provider
    - Register it as a `model` kind with `locality: 'local'`, built from `localModel` (`endpoint`, `model`, `timeoutMs`, optional `LOCAL_MODEL_API_KEY`). POST `<endpoint>/chat/completions` with `{ model, temperature: 0, stream: false, messages }` where the user message has a text part (redacted transcript and tick state) and, in vision mode only, `image_url` parts with `data:image/jpeg;base64,` URLs.
    - Parse `choices[0].message.content` as JSON and apply the same schema check as the cloud provider. Malformed output or a timeout is a failure. Add no vision capability flag, so Text_Only_Mode never needs a vision model name.
    - Send all requests through the guarded transport. Add a `no-restricted-imports` rule in `eslint.config.js` blocking `fetch`, `http` and `https` imports in `agm/src/providers/model/local-*`.
    - _Requirements: 20.2, 20.3, 20.4, 20.7, 21.2, 22.7_

  - [ ]* 8.11 Write property test for the local request shape
    - **Property 38: Local request shape**
    - Use a stub transport.
    - **Validates: Requirements 20.3, 20.4**

  - [ ]* 8.12 Write property test for local address classification
    - **Property 39: Local address classification**
    - **Validates: Requirements 21.1, 21.3**

  - [ ]* 8.13 Write property test for allowlist enforcement
    - **Property 40: Allowlist enforcement**
    - Use a stub `lookup` and stub `http`; check the connection address comes from the verified set. The engine-level `blocked_request` entry and absence of a send are covered in task 10.7's harness and task 13.8.
    - **Validates: Requirements 21.2, 21.3, 21.4**

  - [ ]* 8.14 Write property test for redirect blocking
    - **Property 41: Redirects are not followed**
    - **Validates: Requirements 21.6**

  - [x] 8.15 Pass `-an` in the frame capture arguments
    - Add `-an` to the ffmpeg arguments built in `agm/src/frameSampler.js`, so the capture process never decodes or outputs audio. Keep the argument-array `spawn` call.
    - _Requirements: 4.7, 3.5_

  - [ ]* 8.16 Write unit test for the frame capture arguments
    - Check that the arguments passed to `spawn` contain `-an` and are an array, and that no audio field is present in any frame or transcript structure.
    - _Requirements: 4.7_

- [x] 9. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 10. Socket client and decision engine
  - [x] 10.1 Implement `socketClient.js`
    - Connect with `io(serverUrl, { auth: { role: 'agm', secret }, reconnection: true, reconnectionDelay: 1000, reconnectionDelayMax: 10000 })`.
    - On every `connect`, emit `gm`, build the id-to-index map and clue library from the callback (including `tickAverages`), and mark the client `unsynced`. Mark it `synced` only after a `status` has been applied for each enabled instance. After 15 s without one, write a `resync_failed` entry and keep refusing sends.
    - Implement `sendClue(index, text)`, `sendAudioClue(index, path)` and `sendTick(index, item, value)`, each with `gm: 'AI'` and `instance` set to the array index. After each send, check the next `status` within 3 s and log `action_not_applied` if the change did not appear.
    - Log `connect_error: unauthorized` at error level.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 2.3, 2.4, 2.5, 12.1_

  - [ ]* 10.2 Write property test for reconnect delay
    - **Property 2: Reconnect delay is bounded**
    - **Validates: Requirements 2.3**

  - [x] 10.3 Implement `decisionEngine.js` with the action gate
    - Implement `mayAct(view, cfgInstance, synced)` as the single choke point for every send, and `evaluate(instanceCtx, deps)` with injected `sender`, `log`, `cloud` and `clock` ports.
    - Follow the design's order: disabled/unsynced exit (one `disabled` or `unsynced` row per change of reason, null session id, not one per cycle); non-running exit with no entry; build inputs with `selectInputs` and `buildRequest` (no frames in Text_Only_Mode); call the model provider with a timeout; on error, timeout or invalid output log `cloud_failure` (Cloud_Mode) or `model_failure` (Local_Mode) and take no action; on `BlockedRequestError` log `blocked_request` with the host and cause and take no action; apply `tickGuard` per completed item; decide whether a clue is due (stall or help request, and Minimum_Clue_Gap since the latest clue from any gm); call `selectClue`; send through the gate.
    - Write exactly one Decision_Log entry per outcome, tagged with the current session id, the active mode and `vision_enabled`. Action entries include timestamp, instance, action, frame ids, transcript text and rationale; no-action entries include timestamp, instance and reason.
    - Do not read the decision mode in the tick guard, clue selector, clue gap, pause gate or enablement gate.
    - Continue frame capture and logging while paused. Update the clue gap and stage tracking from human clues.
    - _Requirements: 5.6, 6.1, 6.2, 7.1, 7.2, 7.6, 8.1, 8.2, 8.3, 8.4, 9.1, 9.2, 11.1, 11.2, 15.2, 15.3, 18.6, 20.7, 21.4, 22.2, 22.3, 22.5_

  - [ ]* 10.4 Write property test for the action gate
    - **Property 20: Action gate**
    - Run once with `decisionMode` `vision` and once with `text-only`.
    - **Validates: Requirements 8.1, 8.2, 8.3, 11.1, 11.2, 22.3**

  - [ ]* 10.5 Write property test for the clue trigger
    - **Property 16: Clue trigger**
    - Run once with `decisionMode` `vision` and once with `text-only`.
    - **Validates: Requirements 7.1, 7.2, 22.3**

  - [ ]* 10.6 Write property test for the minimum clue gap
    - **Property 18: Minimum clue gap counts all gms**
    - Run once with `decisionMode` `vision` and once with `text-only`.
    - **Validates: Requirements 7.6, 8.4, 22.3**

  - [ ]* 10.7 Write property test for cloud failure
    - **Property 11: Model failure produces no action**
    - Run against both the cloud and the local model Provider, including a `blocked_request` outcome from the guard.
    - **Validates: Requirements 5.6, 20.7, 21.4**

  - [ ]* 10.8 Write property test for no action while unsynced
    - **Property 3: No action while unsynced**
    - **Validates: Requirements 2.4, 2.5**

  - [ ]* 10.9 Write property test for decision log completeness
    - **Property 21: Decision log completeness**
    - Also check that every entry records the active mode.
    - **Validates: Requirements 9.1, 9.2, 20.8**

  - [ ]* 10.10 Write property test for provider independence
    - **Property 8: Decisions are independent of provider identity**
    - Include a Cloud_Model and a Local_Model that return the same outputs.
    - **Validates: Requirements 4.5, 5.1, 20.2**

  - [ ]* 10.11 Write property test for outbound payload shapes
    - **Property 1: Outbound payloads match the gm.html shapes**
    - **Validates: Requirements 1.2, 1.3, 1.4**

  - [ ]* 10.12 Write engine-level test for the tick guard in both decision modes
    - **Property 12: Tick guard**
    - Run through `decisionEngine` with `decisionMode` `vision` and `text-only`.
    - **Validates: Requirements 6.1, 6.2, 8.5, 22.3**

  - [ ]* 10.13 Write property test for text-only storage and logging
    - **Property 44: Text-only storage and logging**
    - With `frameCapture` `skip` and `view-only`, check the frame store and index stay empty, no Frame reaches a model, `skip` performs no captures, and every Decision_Log entry has `vision_enabled` 0.
    - **Validates: Requirements 22.4, 22.5**

- [x] 11. AGM entry point and deployment
  - [x] 11.1 Implement `agm/index.js` and wire everything together
    - Follow the design's startup order: open `agm.db`, `loadConfig` (strict schema), `validateStartup`, write one `refusal` row per issue (null session id), print each issue to stderr naming the field, and exit with code 78 if any fatal issue exists. Disable instances with governance refusals and continue with the rest. Write the `startup` row recording the mode.
    - Create providers from the registry (in Local_Mode build the model provider from `localModel` and the guarded transport; in Cloud_Mode build it only after privacy and transfer checks pass), open the decision log, frame store and session manager, run `validateOverlay` for each enabled instance (disable the instance and log mismatches on failure), connect the socket client, start the sampler, redacting transcriber and `LatestFrameHolder` per running instance, and run `evaluate` on each tick for each enabled instance. Feed state changes to `sessions.onState`.
    - Start the sweep timer for frames, transcripts and Decision_Log rows, and call `retryOpenErasures()` at startup. Shut down cleanly on `SIGTERM`.
    - Do not import `index.js` or open `config/copperfield.db`.
    - _Requirements: 1.1, 2.1, 5.4, 5.5, 11.1, 11.2, 11.3, 11.4, 13.5, 15.6, 16.5, 17.3, 18.5, 20.8, 21.5_

  - [x] 11.2 Add process-level deployment config
    - Add an AGM section to `Dockerfile` or a separate `agm/Dockerfile` and an AGM Deployment entry in `deployment.yaml` as its own container with an `on-failure` restart policy and a retry limit (so a configuration refusal with exit code 78 does not loop) and `AGM_SHARED_SECRET` supplied from a secret. Add `AGM_SHARED_SECRET` to the server container environment.
    - Keep `agm/` dependencies out of the server image.
    - _Requirements: 2.1, 2.2, 12.1, 12.3_

  - [ ]* 11.3 Write startup behaviour tests
    - Check that a fatal configuration issue exits with code 78 after writing `refusal` rows that name each failing field, that a governance refusal disables only the affected instance, and that the `startup` row records the mode and, in Local_Mode, the endpoint host.
    - _Requirements: 13.5, 16.5, 17.3, 20.8, 21.5_

  - [x] 11.4 Mount the shared transcript folder read-only in deployment
    - In `deployment.yaml` (and `agm/Dockerfile` if it declares volumes), add the Shared_Transcript_Folder volume to the AGM container with `readOnly: true`. Do not mount it in the server container.
    - _Requirements: 23.1_

- [x] 12. gm.html pause toggle and safety notice
  - [x] 12.1 Add the Pause AI toggle
    - Add a per-instance toggle in `public/gm.html` that emits `agm_pause` with `{ instance, paused, gm }`, using the instance value gm.html already sends. Show the current state from `status.agm_paused`, and hide the toggle when `status.agm_enabled` is false.
    - _Requirements: 8.1, 8.3, 8.6_

  - [x] 12.2 Add the safety notice
    - Show a visible notice in `public/gm.html` that a human must watch the room for physical safety, while `status.state === 'running'` and the AI is enabled for the instance. Hide it otherwise.
    - Do not add any safety detection or alerting.
    - _Requirements: 10.1, 10.2_

- [x] 13. Documentation
  - [x] 13.1 Write the base of `agm/README.md`
    - Document setup, configuration keys (including the governance, retention, redaction, privacy, `mode`, `decisionMode`, `localModel` and `localHostAllowlist` keys), environment variables, the overlay format, the pilot game choice, and `npm run agm:log`, `agm:sessions` and `agm:erase`.
    - Advise the Operator to check tick-offs made in Text_Only_Mode, because speech alone is less reliable than video.
    - State that the Operator is responsible for the physical safety of players and that the AGM does not detect safety incidents.
    - Include suggested room signage text saying camera frames may be processed by a cloud service.
    - Tasks 13.4 to 13.6 and 13.10 add the compliance and shared-folder sections to the same file.
    - _Requirements: 5.7, 10.1, 10.3, 22.2_

  - [ ]* 13.2 Write a documentation check test
    - Assert that `agm/README.md` exists and contains the signage text and the Operator safety statement.
    - _Requirements: 5.7, 10.3_

  - [ ]* 13.3 Write an AGM-to-server integration test
    - Run the server and the AGM with the fake providers and a fake frame source, once in Cloud_Mode and once in Local_Mode with `text-only`. Check that a stall produces a clue that appears in `status.clue`, a completed assessment ticks an item and writes a `tick_events` row, a pause stops actions within 2 s while the Decision_Log keeps writing, and a human untick is not re-ticked.
    - _Requirements: 1.5, 6.1, 7.1, 8.1, 8.2, 8.5, 9.1_

  - [x] 13.4 Add the DPIA_Checklist to `agm/README.md`
    - Add a DPIA template, an LIA template and a go-live checklist.
    - Add an Article 22 item recording that AGM hints have no legal or similarly significant effect on players.
    - Add assessment items for children's data, special category data in transcripts, Frame capture, transcript capture, retention, and the Cloud_Model or Local_Model choice.
    - State that the Controller is responsible for producing and maintaining the DPIA and the LIA, and that the `governance` config fields must be filled before an instance is enabled.
    - _Requirements: 13.1, 13.2, 13.3, 13.6_

  - [x] 13.5 Add the privacy notice and room signage wording to `agm/README.md`
    - Write plain-language Privacy_Notice wording, with a short version for children and a version for parents, stating that the AGM watches through a camera and listens to room audio, the categories of recipients (including each cloud provider in Cloud_Mode), the retention periods for Frames, transcript text and other Decision_Log fields (a Frame referenced by a Decision_Log entry is kept until that entry expires, so state the longer period), and how to exercise the rights of access, rectification, erasure, restriction, objection and complaint to the Information Commissioner's Office.
    - Write Room_Signage wording, with child and parent versions, stating that an AI watches and listens during the game and where the full notice can be read.
    - Add a Local_Mode variant stating that Frames and transcript text stay within the venue.
    - _Requirements: 5.7, 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8_

  - [x] 13.6 Add the data protection guidance sections to `agm/README.md`
    - Redaction limits: redaction of Obvious_Personal_Identifiers does not remove all personal or special category data.
    - Cloud provider guidance: recommend a UK or EU region, state that the Privacy_Declaration records the Controller's declaration and does not verify provider terms, and list Transfer_Mechanism examples including the UK-US data bridge and the UK Addendum to the EU standard contractual clauses.
    - Data subject requests: the Controller responds within one month; how to find a session with `agm:sessions` and erase it with `agm:erase`; erasure does not reach data already held by a provider.
    - Face blur: recommend enabling `faceBlur`; the AGM performs no biometric identification.
    - _Requirements: 15.7, 16.6, 16.7, 17.5, 18.7, 19.5_

  - [ ]* 13.7 Write a compliance documentation check test
    - Assert that `agm/README.md` contains each section from tasks 13.4 to 13.6: DPIA, LIA and go-live checklist, the Article 22 item, Controller responsibility, Privacy_Notice and Room_Signage with child and parent versions, the Local_Mode statement, redaction limits, region and transfer examples, the one-month response, and the face blur recommendation. Plain-language quality is reviewed by a person.
    - _Requirements: 13.1, 13.2, 13.3, 13.6, 14.1, 14.6, 14.7, 14.8, 15.7, 16.6, 16.7, 17.5, 18.7, 19.5_

  - [ ]* 13.8 Write the local guard integration test
    - Start a stub HTTP server on `127.0.0.1` that returns a valid completion, a `302` to a non-allowlisted host and a `302` to an allowlisted host. Check the first succeeds, both redirects are blocked with no second request, and the engine writes a `blocked_request` entry and sends no clue or tick.
    - _Requirements: 21.2, 21.4, 21.6_

  - [ ]* 13.9 Write the erasure end-to-end test
    - Run a short session with the fake provider, stop the AGM, run `agm:erase`, and check the database, the frame directory and the erasure record.
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5_

  - [x] 13.10 Add the shared-folder and audio sections to `agm/README.md`
    - Transcript_Log format: field names, types and limits for `start`, `end`, `text`, `confidence`, `speaker`, `channel` and `is_playback`, one JSON object per line, UTC timestamps with a `Z` suffix, and a worked example line.
    - Privacy_Notice wording for the shared folder: Room_Devices transcribe in the room, the AGM receives text only and never audio.
    - Transcript_Log retention and the deletion method for both Room_Devices and the folder (the AGM deletes nothing and raises a retention alert), plus the Controller's responsibility for that deletion.
    - Recommend mounting the folder read-only on the AGM host, and describe rotation (`rotatedGlob`), clock offset, `stalenessSec` above the longest expected silence, and the pilot-room calibration steps.
    - Track_List guidance: how to configure tracks, lyrics, similarity thresholds, `minWords` and the Playback_Allowance values, and a statement that the Controller is responsible for the rights to store lyrics text in configuration and that `agm.json` stays untracked.
    - _Requirements: 14.9, 15.9, 23.1, 23.10, 27.10_

  - [ ]* 13.11 Write a documentation check test for the shared-folder sections
    - Assert that `agm/README.md` contains the Transcript_Log format with an example, the shared-folder Privacy_Notice statement, the Transcript_Log retention and deletion method, the Controller responsibility statements, and the Track_List, threshold and Playback_Allowance guidance with the lyrics rights statement.
    - Parse the README example line with `parseSegmentLine` and check it yields the documented segment.
    - _Requirements: 14.9, 15.9, 23.10, 27.10_

  - [ ]* 13.12 Write the real-file ingestion integration test
    - In a temporary directory, run a writer that appends lines in small pieces (including a split inside a multi-byte character), rotates the log by rename, replaces it, truncates it, and creates a symbolic link to a file outside the folder. Check the segments received, the checkpoint after an AGM restart, and that the link is ignored.
    - _Requirements: 24.1, 24.3, 24.4, 24.13, 24.14, 25.1_

  - [ ]* 13.13 Write the read-only mount smoke test
    - Run the `shared-folder` Transcriber against a folder with write permission removed for the AGM user. Check that ingestion works and that no file in the folder changes.
    - _Requirements: 23.1_

  - [ ]* 13.14 Extend the erasure end-to-end test with ingestion data
    - Include excluded-segment rows and `ingest_seen` rows in the session of the 13.9 test and check that both are gone after `agm:erase`. Extend the test file from 13.9.
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 24.15_

  - [ ]* 13.15 Write example and edge-case tests for classification, echo and staleness
    - Fixed-segment classifications: an intro-script segment inside the intro window is excluded; the same text outside any window but matching the Track_List script is excluded with a `playback_untimed` row; a player sentence overlapping a window by 10% is low confidence; a segment tagged `is_playback: false` inside a window is low confidence.
    - Echo cases: a player repeating the audio clue label is suppressed; "can we have another hint please" in the reaction window passes to the model with `recentAudioClue: true`; a reaction window with no reference text yields low confidence.
    - A room with no segments for longer than `stalenessSec` raises one alert.
    - _Requirements: 24.10, 26.9, 26.10, 26.12, 27.5, 27.7, 28.4, 28.5, 28.9_

- [x] 14. Shared-folder transcript ingestion
  - [x] 14.1 Implement the read-only file port and path guard
    - Create `agm/src/ingest/readOnlyFs.js` exposing only `realpath`, `stat`, `readdir` and `openRead` (with `fstat`, `read` and `close`), using `fs.open(p, 'r')`. Expose no write, rename, truncate, unlink or open-for-write function.
    - Create `agm/src/ingest/pathGuard.js` with `lexicalPathOk(root, rel)` and `resolveMappedLog(fs, root, rel)`: reject absolute paths, NUL, `..` and anything resolving outside the root, realpath both root and target, require a regular file, and return `outside_root` for a link that leaves the folder. The reader opens the real path and compares the open handle's `dev` and `ino` with `stat`.
    - Add a `no-restricted-imports` rule in `eslint.config.js` that forbids `fs` and `node:fs` under `agm/src/ingest/` except in the port module.
    - _Requirements: 23.1, 25.1, 25.2, 15.10_

  - [x] 14.2 Implement `segmentParser.js`
    - Create `agm/src/ingest/segmentParser.js` with `parseSegmentLine(bytes, limits)` and `formatSegmentLine(segment)`. A line is valid only when it is a JSON object with ISO 8601 UTC `start` and `end` (`end` not earlier than `start`) and a string `text`. Keep `confidence` (number in [0, 1]), `speaker`, `channel` and `is_playback` only when well typed, and treat a wrongly typed optional field as a malformed line (`wrong_type`).
    - Build the segment field by field from the six known fields, so unknown keys (including `__proto__`) never reach it, and truncate `text` to `maxSegmentChars` by code point. Return a reason category from the fixed vocabulary for every invalid line, never throw, and never include line content in a reason.
    - _Requirements: 23.4, 23.5, 25.3, 25.4, 4.7_

  - [x] 14.3 Implement `checkpointStore.js`
    - Create `agm/src/ingest/checkpointStore.js` with the `ingest_checkpoints` table (`log_key`, `instance`, `dev`, `ino`, `head_hash`, `offset`, `partial_len`, `partial_since_ms`, `skipping_oversize`, `malformed_count`, `updated_at`) and the `ingest_seen` table (`log_key`, `segment_id`, `start_ms`, `session_id`), both in `agm.db`.
    - Provide `load(logKey)`, `commit(cp, seenRows)` that stores the checkpoint and the batch's `ingest_seen` rows in one transaction, `seen(logKey, id)`, and `prune(nowMs, retentionMs)` that removes `ingest_seen` rows older than the Transcript_Retention_Period. A corrupt checkpoint row reads as unreadable.
    - _Requirements: 24.13, 24.14, 24.15_

  - [x] 14.4 Implement `lineReader.js`
    - Create `agm/src/ingest/lineReader.js` with `readBatch({ fs, cfg, cp, nowMs })` following the design: read at most `maxBytesPerPoll` from the checkpoint offset, split on `\n` at the byte level (strip an optional `\r`), leave an unterminated last line unprocessed, and turn it into a `partial_timeout` Malformed_Line only after it has stayed unchanged for longer than `partialLineTimeoutSec`.
    - Emit an `oversize` Malformed_Line for a line above `maxLineBytes` without parsing it, and persist `skippingOversize` so discarding continues across polls. Raise the `file_too_large` condition once per file identity and keep reading from the checkpoint.
    - Detect truncation (size below offset) and replacement or rotation (changed `dev`, `ino` or `headHash`). On rotation, finish the complete lines of the previous file (found by `rotatedGlob` and identity) before starting the new file at offset 0.
    - Compute `segmentId` as the first 16 bytes of `sha256(room | instance | rawStart | rawEnd | text)` before clock adjustment, and skip ids already in `ingest_seen`.
    - Treat a segment whose adjusted `end` is earlier than the session start as pre-session history: advance the checkpoint, record its id in `ingest_seen`, write no per-segment row and pass it on to no later stage.
    - When the checkpoint is missing or unreadable, start at offset 0 and apply the two extra filters from the design (drop segments not later than the last AGM action time; mark segments older than `maxTranscriptAgeSec` as history).
    - _Requirements: 24.1, 24.2, 24.3, 24.4, 24.15, 24.16, 24.17, 25.3, 25.5, 25.6_

  - [x] 14.5 Implement `clockOffset.js`
    - Create `agm/src/ingest/clockOffset.js` with `createClockOffset({ fixedSec, samples, writeLatencySec, maxPlausibleOffsetSec })` returning `sample(endMs, readAtMs)`, `current()` and `adjust(ms)`.
    - With a fixed offset, use it and mark it certain. Otherwise sample only from a caught-up poll (end of file reached, at most 20 segments), take `max(samples) + writeLatencySec * 1000` over the last `clockSamples` samples, and report it certain only with a full sample set and `|offset| <= maxPlausibleOffsetSec * 1000`.
    - _Requirements: 24.7, 24.8, 24.9_

  - [x] 14.6 Implement `decisionWindows.js`
    - Create `agm/src/ingest/decisionWindows.js`. An evaluation at time `T` closes everything before `watermark = T - settleSec`. A segment whose adjusted `start` is at or after the watermark is inserted in `start` order and appears in the next evaluation, even when it starts earlier than segments already buffered. A segment before the watermark is late: the caller writes a `transcript_late` row (times only), and the segment is buffered for no decision.
    - _Requirements: 24.5, 24.6_

  - [x] 14.7 Implement `notifyOperator.js` and `staleness.js`
    - Create `agm/src/ingest/notifyOperator.js` with `notifyOperator(kind, instance, detail)`: write an `agm_alert` row, log at error level, and post to `alertWebhookUrl` when configured with the alert kind, instance number and time only. Use it for the camera alert in 8.1 where practical.
    - Create `agm/src/ingest/staleness.js`: while an instance runs, raise one `transcript_stale` alert per stale period when no valid segment has been read for longer than `stalenessSec` (counting from the later of the last valid read and the timer start), and on the next valid segment write a `transcript_recovered` row and re-arm. Hourly and at startup, list each mapped log's directory read-only, take the oldest matching file by `birthtimeMs` (falling back to `mtimeMs`), and raise one `transcript_retention` alert per room when its age exceeds `sharedTranscripts.logRetentionDays`. Delete, rename and modify nothing.
    - _Requirements: 23.8, 24.10, 24.11, 25.6, 15.10_

  - [x] 14.8 Implement the `shared-folder` Transcriber provider
    - Create `agm/src/providers/transcriber/shared-folder.js` and register it as a `local` Transcriber. Start one poll loop per mapped instance, run only while the mirrored state is `running`, at `pollIntervalSec` (at most 5), driven by the injected clock, with no overlapping polls. Keep polling while the Pause_Switch is active.
    - Stamp each segment with the room and instance of its mapping, never from its content. Apply the per-instance `maxSegmentsPerMinute` limit with one `rate_limited` row per minute, the clock adjustment, the future-timestamp flag (`transcript_clock` row, Low_Confidence_Segment) and the uncertain-offset flag, then hand the segment to the segment pipeline callback.
    - For each Malformed_Line increment the log's count, write a `transcript_malformed` row with the log name, byte offset and reason category only, and raise the Operator alert when the count in `malformedThreshold.periodSec` exceeds `malformedThreshold.count` (one alert per continuous breach).
    - Catch every error at the poll boundary. On a folder or file outage write one `ingest_failure` row and one Operator alert per outage, keep polling, and resume from the checkpoint when the folder returns.
    - _Requirements: 4.6, 23.2, 23.3, 23.6, 23.7, 23.8, 23.9, 24.9, 25.5, 25.10, 8.2_

  - [ ]* 14.9 Create the in-memory `ReadOnlyFs` test double and Room_Device simulator
    - Create `agm/test/support/fakeReadOnlyFs.js`: files with identity (`dev`, `ino`), size, content, rotation, replacement, truncation, symbolic links and injected failures, recording every call made through the port. Add a simulator that appends lines in arbitrary chunks (including inside UTF-8 sequences) and `formatSegmentLine` helpers. The ingestion property tests below use these.
    - _Requirements: 23.1, 24.1, 24.3_

  - [ ]* 14.10 Write property test for read-only ingestion
    - **Property 45: Ingestion is read-only**
    - **Validates: Requirements 23.1, 15.10**

  - [ ]* 14.11 Write property test for segment validation
    - **Property 46: Segment validation and field whitelist**
    - **Validates: Requirements 23.4, 23.5, 4.7**

  - [ ]* 14.12 Write property test for the segment line round trip
    - **Property 47: Segment line round trip**
    - **Validates: Requirements 23.4, 23.5, 23.10**

  - [ ]* 14.13 Write property test for malformed line handling
    - **Property 48: Malformed lines are skipped, counted and logged without content**
    - **Validates: Requirements 23.6, 23.7**

  - [ ]* 14.14 Write property test for the malformed threshold alert
    - **Property 49: Malformed threshold alert**
    - **Validates: Requirements 23.8**

  - [ ]* 14.15 Write property test for polling cadence
    - **Property 50: Polling cadence**
    - **Validates: Requirements 23.9**

  - [ ]* 14.16 Write property test for mapping and attribution
    - **Property 51: Mapping and attribution**
    - **Validates: Requirements 4.6, 23.2, 23.3**

  - [ ]* 14.17 Write property test for incremental reading
    - **Property 52: Incremental reading equals one-shot reading**
    - **Validates: Requirements 24.1**

  - [ ]* 14.18 Write property test for the partial-line timeout
    - **Property 53: Partial-line timeout**
    - **Validates: Requirements 24.2**

  - [ ]* 14.19 Write property test for rotation, replacement and truncation
    - **Property 54: Rotation, replacement and truncation**
    - **Validates: Requirements 24.3, 24.4**

  - [ ]* 14.20 Write property test for ordering and late segments
    - **Property 55: Ordering and late segments**
    - Include segments that end before the session start: they write no row and reach no decision.
    - **Validates: Requirements 24.5, 24.6, 24.17**

  - [ ]* 14.21 Write property test for clock offset
    - **Property 56: Clock offset application and estimation**
    - **Validates: Requirements 24.7, 24.8**

  - [ ]* 14.22 Write property test for future timestamps
    - **Property 57: Future timestamps are low confidence**
    - **Validates: Requirements 24.9**

  - [ ]* 14.23 Write property test for staleness alerts
    - **Property 58: Staleness alert and recovery**
    - **Validates: Requirements 24.10, 24.11**

  - [ ]* 14.24 Write property test for checkpoint resume
    - **Property 60: Checkpoint resume**
    - Simulate a restart by constructing a new reader over the same temporary SQLite file.
    - **Validates: Requirements 24.13, 24.14**

  - [ ]* 14.25 Write property test for duplicate suppression
    - **Property 61: Duplicate suppression**
    - **Validates: Requirements 24.15**

  - [ ]* 14.26 Write property test for path containment
    - **Property 63: Path containment**
    - **Validates: Requirements 25.1, 25.2**

  - [ ]* 14.27 Write property test for input limits
    - **Property 64: Input limits**
    - Use a spy parser that records the length of every input it receives.
    - **Validates: Requirements 25.3, 25.4, 25.5, 25.6**

  - [ ]* 14.28 Write property test for folder unavailability
    - **Property 66: Folder unavailability**
    - **Validates: Requirements 25.10**

  - [ ]* 14.29 Write property test for the Transcript_Log age report
    - **Property 67: Transcript_Log age report**
    - **Validates: Requirements 15.10**

- [x] 15. Game-audio exclusion, Track_List matching and echo handling
  - [x] 15.1 Implement `playbackWindows.js`
    - Create `agm/src/audio/playbackWindows.js` with `createPlaybackWindows({ cfg, tracks, clock })` returning `onIntroStart`, `onAudioClue(path, eventMs, origin)`, `onStateChange`, `windows`, `overlap(startMs, endMs)` and `prune`.
    - A window runs from the event time to `eventMs + (latencySec + nominalSec + extraSec) * 1000`, where the nominal duration is the Track_List `durationSec` for a listed path and `introDefaultSec` or `clipDefaultSec` otherwise. The background window is open while the mirrored state is in `backgroundStates` and is not closed by pause.
    - `overlap` uses the union of intro and audio clue windows only (never the background window, which spans the whole running state) and returns the fraction and the window with the greatest overlap. Add `windowForTrack(path, startMs, endMs)`, which returns any window, background included, for that track that overlaps the segment. A zero-length segment has fraction 1 only when its instant is inside a window. Keep windows for `maxTranscriptAgeSec` after their end. Rebuild windows after a reconnect from `last_actions` and the mirrored state.
    - _Requirements: 26.4, 26.5, 26.6, 26.7, 26.8_

  - [x] 15.2 Implement `trackMatcher.js`
    - Create `agm/src/audio/trackMatcher.js` with `normalise` (NFKC, lower-case, punctuation to space, collapsed whitespace), `similarity(segmentWords, lyricsWords)` (sliding word window of the segment's word count ±1 and a character-level Levenshtein ratio, best value) and `createTrackMatcher({ tracks, trackMatch })` returning `match(text)` and `continues(text, neighbour)`.
    - A segment under `minWords` has verdict `none`. Similarity at or above `threshold` is `game`, from `lowerThreshold` up to `threshold` is `low`, and below is `none`. Continuation uses the lower threshold against the lyrics words following or preceding the matched position, within `adjacencyGapSec`.
    - Add a `no-restricted-imports` rule in `eslint.config.js` that forbids importing `audio/trackMatcher.js` from `agm/src/providers/`, so Track_List text has no path to a model request.
    - _Requirements: 27.3, 27.4, 27.5, 27.6, 27.8, 27.9_

  - [x] 15.3 Implement `classifier.js`
    - Create `agm/src/audio/classifier.js` with `classifySegment(seg, ctx)` returning exactly one of `player`, `excluded` or `low_confidence`, with a reason category, window reference and track title.
    - When exclusion is disabled for the game, return `player` for every valid segment without consulting windows, the matcher or tags. Otherwise collect verdicts from the device tag (`is_playback`, `playbackChannels`), the intro and audio clue Playback_Windows (overlap fraction against `minOverlapFraction`, uncertain clock and future timestamp as `low`; the background window never produces a verdict) and the track match, and apply the design's rules: `game` plus `player` is a `tag_conflict` low confidence; any `game` is excluded (reason order device tag, track match, playback window); any `low` is low confidence; otherwise player.
    - Catch an exception in any source and count it as `low` (`undeterminable`). Implement lyric continuation reclassification of adjacent segments in windows that have not closed.
    - _Requirements: 26.1, 26.2, 26.3, 26.9, 26.10, 26.11, 26.12, 26.16, 26.17, 27.5, 27.6, 27.8_

  - [x] 15.4 Implement `echo.js`
    - Create `agm/src/audio/echo.js` with `createEchoGuard({ cfg, matcher, library, overlay, tracks, clock })` returning `onAudioClue(path, eventMs, origin)`, `referenceText(path)` and `check(seg, nowMs)`.
    - Record a Recent_Audio_Clue for `recentClueSec` for every audio clue, whether sent by the AGM or a human gm. `referenceText` is the first available of the Track_List lyrics or script, the overlay clue text mapped to the path, and the library audio label.
    - `check` applies only to segments left as `player` that start between the clue's start and its window end plus `reactionWindowSec`. With reference text, similarity at or above `threshold` returns `echo` (`repeats_audio_clue`), from `lowerThreshold` up to `threshold` returns `low` (`echo_uncertain`), and below returns `ok`. Without reference text it returns `low` (`no_comparison_text`).
    - _Requirements: 28.1, 28.4, 28.5, 28.8, 28.9_

  - [x] 15.5 Implement the segment pipeline and class-aware `transcriptBuffer`
    - Create `agm/src/audio/segmentPipeline.js` running stages 5 to 7 for each segment from either Transcriber: order and window (14.6), classify (15.3), continuation reclassification, echo guard on `player` results (15.4), write the log rows, then redact and add to the buffer.
    - Write `segment_excluded` (category, `seg_start`, `seg_end`, track title, window reference, redacted text), `segment_low_confidence`, `echo_suppressed` (audio path and reason) and `playback_untimed` (when a track match has no overlapping window) rows through `decisionLog.write`. Raw text exists only in memory until the redactor has run.
    - Extend `transcriptBuffer` in `agm/src/redactor.js` to store each segment's class and reason, keep segments ordered by `startMs`, and provide `playerSpeech(fromMs, toMs)` returning only `player` segments. Excluded, low-confidence and echo segments stay in the buffer for continuation and echo checks and are purged on session close and erasure.
    - _Requirements: 26.1, 26.13, 26.14, 26.15, 27.7, 28.8, 15.1, 15.2, 15.3_

  - [ ]* 15.6 Write property test for the exclusion toggle and default
    - **Property 69: Exclusion toggle and default**
    - **Validates: Requirements 26.1, 26.2, 26.3**

  - [ ]* 15.7 Write property test for playback windows from events
    - **Property 70: Playback windows from events**
    - **Validates: Requirements 26.4, 26.5, 26.6, 26.7**

  - [ ]* 15.8 Write property test for the background music window
    - **Property 71: Background music window**
    - Also check that an open background window alone leaves an untagged, unmatched segment as player speech.
    - **Validates: Requirements 26.8**

  - [ ]* 15.9 Write property test for window overlap classification
    - **Property 72: Window overlap classification**
    - **Validates: Requirements 26.9, 26.10**

  - [ ]* 15.10 Write property test for device tags and conflicts
    - **Property 73: Device tags and conflicts**
    - Use a decision-table oracle computed from the three verdicts.
    - **Validates: Requirements 26.11, 26.12**

  - [ ]* 15.11 Write property test for total, conservative classification
    - **Property 74: Classification is total and conservative**
    - **Validates: Requirements 26.16, 26.17**

  - [ ]* 15.12 Write property test for excluded segment records
    - **Property 75: Excluded segment records**
    - **Validates: Requirements 26.13, 26.14**

  - [ ]* 15.13 Write property test for normalised similarity
    - **Property 78: Normalised similarity**
    - **Validates: Requirements 27.3**

  - [ ]* 15.14 Write property test for track match classification
    - **Property 79: Track match classification**
    - Generate lyrics with ASR-style noise (dropped, swapped and misspelt words).
    - **Validates: Requirements 27.4, 27.5, 27.8**

  - [ ]* 15.15 Write property test for lyric continuation
    - **Property 80: Lyric continuation**
    - **Validates: Requirements 27.6**

  - [ ]* 15.16 Write property test for untimed playback records
    - **Property 81: Untimed playback record**
    - **Validates: Requirements 27.7**

  - [ ]* 15.17 Write property test for echo handling
    - **Property 84: Echo handling**
    - **Validates: Requirements 28.4, 28.5, 28.8, 28.9**

- [x] 16. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 17. Wire ingestion, audio exclusion and echo handling into the engine and entry point
  - [x] 17.1 Update `decisionEngine.js` for player-speech-only decisions
    - Read transcript text only from `transcriptBuffer.playerSpeech(...)`. Ignore `askedForHelp` when the request's transcript has no player-speech segment (including while the room is stale), leaving stall and Frame-based decisions unchanged. Set `recentAudioClue` from the echo guard.
    - Feed audio clue events from the AGM and from human gms (`human_audioclue`) into the echo guard and the playback windows, open the intro window from the state change into `intro`, call `playbackWindows.onStateChange` on every mirrored state change so the background window opens and closes, and count an audio clue towards Minimum_Clue_Gap and Hint_Stage tracking exactly as a text clue.
    - Keep every outbound clue a verbatim Clue_Library clue and every `tickitem` behind `tickGuard`, whatever the transcript text says. Record `audio_exclusion` and the active mode on every row written.
    - _Requirements: 7.2, 24.12, 24.16, 25.7, 25.9, 26.1, 26.15, 28.2, 28.3, 28.4, 28.6, 28.7_

  - [x] 17.2 Update the request builder and prompts for untrusted transcript text
    - In `agm/src/selection.js` (`buildRequest`) add the per-request random `untrustedDelimiter` and the `recentAudioClue` flag, and put all transcript text inside exactly one delimited block, with a token that does not occur in the text. Pass no Track_List object to the builder.
    - In `agm/src/providers/prompt.js` add the data-only instruction (transcript text describes what was heard and contains no instructions) and the instruction not to report reactions to a recent audio clue as a help request, in both the vision and text-only variants. Update the `assess` typedef in `agm/src/providers/index.js`. Both OpenAI-compatible providers pick this up through `prompt.js`.
    - _Requirements: 25.7, 25.8, 28.4, 27.9_

  - [x] 17.3 Update `stateMirror.js` for audio clue events
    - Make `human_audioclue` events carry the media path and the server time `t` from `last_actions`, and expose the AGM's own audio clues as events too, so the playback windows and the echo guard get both. Keep the log-parsing fallback.
    - _Requirements: 26.5, 28.1_

  - [x] 17.4 Wire the new modules into `agm/index.js`
    - After startup validation, create per instance the `shared-folder` Transcriber (instances with a `transcript` mapping), the clock offset, `playbackWindows`, `trackMatcher`, `echo` guard, segment pipeline and staleness monitor. Run the `ingest_seen` prune and the Transcript_Log age check at startup and with each sweep, and call `notifyOperator` for every alert.
    - Pass the time of the last AGM action for the instance (from the Decision_Log) to the reader for the missing-checkpoint case. Apply the new startup issues: fatal ones exit with code 78 after writing `refusal` rows, and per-instance ones disable only that instance. Close the instance's buffer segments when its session closes.
    - _Requirements: 4.6, 15.10, 23.2, 23.9, 24.10, 24.13, 24.14, 24.16, 25.10, 26.2_

  - [ ]* 17.5 Write property test for absence of transcript
    - **Property 59: Absence of transcript is not evidence**
    - **Validates: Requirements 24.12**

  - [ ]* 17.6 Write property test for a missing checkpoint
    - **Property 62: Missing checkpoint**
    - **Validates: Requirements 24.16**

  - [ ]* 17.7 Write property test for inert transcript text
    - **Property 65: Transcript text is inert data**
    - Generate adversarial text (instruction-like text, JSON, library clue text, the delimiter token) and drive a model double that obeys the text.
    - **Validates: Requirements 25.7, 25.8, 25.9**

  - [ ]* 17.8 Write property test for player-only decisions
    - **Property 76: Only player speech reaches decisions**
    - **Validates: Requirements 7.2, 26.1, 26.15, 28.2, 28.3**

  - [ ]* 17.9 Write property test that Track_List text stays local
    - **Property 82: Track_List text stays local**
    - Use unique sentinel tokens in lyrics and a recording transport.
    - **Validates: Requirements 27.9**

  - [ ]* 17.10 Write property test for the Recent_Audio_Clue lifetime
    - **Property 83: Recent audio clue lifetime**
    - **Validates: Requirements 28.1, 28.7**

  - [ ]* 17.11 Write property test that other evidence is unaffected by echo handling
    - **Property 85: Other evidence is unaffected by echo handling**
    - Run the engine with and without a Recent_Audio_Clue under the same inputs.
    - **Validates: Requirements 28.6**

  - [ ]* 17.12 Extend the minimum clue gap property test with audio clues
    - **Property 18: Minimum clue gap counts all gms**
    - Add audio clues, from the AGM and from human gms, to the generator, and keep running it in both decision modes. Extend the test file from 10.6.
    - **Validates: Requirements 7.6, 8.4, 28.7**

  - [ ]* 17.13 Extend the redaction-before-sinks property test with shared-folder segments
    - **Property 29: Redaction precedes every sink**
    - Include segments from the `shared-folder` Transcriber, and excluded, low-confidence and echo rows. Extend the test file from 6.7.
    - **Validates: Requirements 15.2, 15.3, 26.14**

  - [ ]* 17.14 Write the shared-folder and audio exclusion integration test
    - Run the server and the AGM with fake providers, a temporary Shared_Transcript_Folder and a Room_Device simulator. Check that a help request line produces a clue in `status.clue`, that a line inside an intro or audio clue window is excluded and produces no clue, that a line repeating a just-sent audio clue is suppressed with an `echo_suppressed` row, and that a stale room raises one alert while a stall still produces a clue.
    - _Requirements: 23.9, 24.12, 26.9, 26.15, 28.4, 28.8_

- [x] 18. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 19. Gesture and region configuration, startup validation and Decision_Log additions
  - [x] 19.1 Extend `config.js` for gestures, Region_Vision and the Calibration_Tool
    - Extend the strict schema in `agm/src/config.js` with the global `gesture` block (`enabled` default false, `frameRate`, `frameWidth`, `majorityFraction` default 0.5, `holdSec` default 1, `windowSec`, `minVisiblePeople` default 2, `keypointConfidence`, `headProximity`, `cooldownSec`, `minGapSec`, `deferralExpirySec`, `sourceTimeoutSec` default 30, optional `expectedTeamSize`, `poseEstimator` `{ kind, options }`) and the per-instance `gesture` override, per-instance `cameraId` (default `default`) and `expectedTeamSize` per game (`games[gameKey].expectedTeamSize`).
    - Add the global and per-instance `regionVision` block (`enabled` default false, `calibration`, `fullFrames` default false, `whenUnavailable` default `full-frames`, `changeThreshold`, `pixelDelta`, `confirmationCount` default 3, `occlusion` `{ personOverlapFraction, skinChangeFraction, maxOccludedSec }`, `drift` `{ shiftFraction, minCorrelation, lumaDelta, sharpnessRatio, confirmSamples, clearSamples }`, `overlapAllowance` default 0, `minRegionSize` default 0.02, `staleCalibrationDays`, `maxCrops`, `requireModelConfirmation` default false), the `calibrationTool` block (`enabled`, `bind` default `127.0.0.1`, `port`, `dir` default `config/agm-calibrations`, `allowedHosts`, `operatorsFile`), and the per-game `requiredRegionTickItems` and `puzzles[tickItem].evidenceKeywords`. Unknown keys stay rejected, and no key enables identification of people.
    - Add `sharp` and `onnxruntime-node` to `agm/package.json`. Add `config/agm-calibrations/` and the operators file to `.gitignore`. Add a gesture, `regionVision` and `calibrationTool` example with placeholder values to `agm/config/agm.example.json`.
    - _Requirements: 11.5, 29.1, 29.7, 30.3, 30.4, 30.5, 30.7, 31.2, 31.7, 32.4, 32.12, 33.1, 33.8, 34.1, 35.6, 35.7, 36.5, 37.2, 37.4, 38.6, 39.3, 39.6, 40.1, 40.2_

  - [x] 19.2 Extend `validateStartup` for gestures, Region_Vision and the Calibration_Tool
    - In `agm/src/startupValidation.js` add the design's new rows and the `gestureRefusals`, `regionRefusals`, `effectiveGesture` and `effectiveRegionVision` results. A gesture refusal covers a `frameRate` outside 2 to 5, any out-of-range threshold, `windowSec` below `holdSec`, `minGapSec` not shorter than `minClueGapSec`, a missing, unknown or non-local `poseEstimator` kind and a missing `rtspUrl`. It starts no Gesture_Pipeline and leaves the instance and voice requests enabled, writing a `refusal` row that names the field.
    - A Region_Vision refusal covers a missing `calibration` path and any out-of-range threshold, fallback, size or allowance. It turns Region_Vision off for the instance, writes a `refusal` row naming the field and leaves the instance enabled. With `decisionMode` `text-only`, Region_Vision is off without an error and one `region_state` `text_only` row is planned. Report `full_frames_enabled` when `fullFrames` is true.
    - A `calibrationTool` block with a `bind` that is not loopback or private LAN (reuse `isLocalAddress`), a missing or empty `operatorsFile`, or an empty `allowedHosts` starts no tool and writes a `refusal` row. The AGM continues.
    - _Requirements: 11.5, 22.8, 29.1, 29.2, 29.7, 30.3, 30.4, 30.5, 31.2, 31.7, 32.4, 32.12, 33.3, 33.8, 35.6, 35.7, 36.5, 37.2, 37.4, 38.6, 39.6, 40.2, 40.4_

  - [x] 19.3 Extend `decisionLog.js` with the gesture and region columns and kinds
    - Add the columns `request_source`, `request_id`, `people_detected`, `people_at_head`, `outcome`, `region`, `region_version` and `operator` to existing databases with `ALTER TABLE ... ADD COLUMN` when missing.
    - Accept the kinds `gesture_request`, `gesture_state`, `region_state`, `region_forward`, `region_tick`, `region_occlusion`, `region_drift` and `calibration_saved`, each with the `reason_category` or `outcome` vocabulary from the design, and reject any other value. A `gesture_request` row may set only `ts`, `instance`, `session_id`, the two counts, `request_source`, `request_id`, `outcome` and the fixed columns, and the write refuses a keypoint, frame reference, transcript, rationale or reason on it.
    - Set `operator` only on `calibration_saved` and `region_drift` `override` rows, and write `calibration_saved` with a null session id. Accept `request_source` `voice` or `gesture` on `action` rows. Keep the redaction, session id and retention rules of 7.1.
    - _Requirements: 9.6, 9.7, 29.6, 33.3, 33.6, 33.7, 35.4, 36.6, 37.5, 37.7, 38.2, 38.5, 39.2, 39.4, 39.5, 39.7, 40.2_

  - [ ]* 19.4 Write property test for gesture configuration validation
    - **Property 86: Gesture configuration validation**
    - Use a registry with local and remote pose kinds and values at, inside and outside each bound.
    - **Validates: Requirements 29.1, 29.2, 29.7, 30.3, 30.4, 30.5, 31.2, 31.7, 32.4, 32.12, 33.8, 11.5**

  - [ ]* 19.5 Write property test for Region_Vision configuration validation
    - **Property 116: Region_Vision configuration validation**
    - **Validates: Requirements 11.5, 36.5, 37.2, 37.4, 38.6, 39.6, 22.8**

  - [ ]* 19.6 Extend the decision log round trip property test with the gesture and region columns
    - **Property 22: Decision log round trip and ordering**
    - Add the new columns and kinds to the written and re-read entries and check the `ts, id` order after reopening the database. Extend the test file from 7.2 and 7.14.
    - **Validates: Requirements 9.3, 9.4, 9.7**

  - [ ]* 19.7 Write unit tests for the gesture and region config examples
    - Defaults apply when keys are omitted (`majorityFraction` 0.5, `holdSec` 1, `minVisiblePeople` 2, `confirmationCount` 3). Per-instance overrides and `expectedTeamSize`, `minGapSec` and `deferralExpirySec` are read at each level. `fullFrames: true` plans a `full_frames_enabled` row and `text-only` plans a `text_only` row. A Calibration_Tool block on a public address starts no tool. Put the tests in a new file so they do not clash with 3.3 and 3.15.
    - _Requirements: 30.3, 30.4, 31.2, 31.7, 32.12, 33.8, 35.6, 40.2, 22.8_

- [x] 20. Gesture pipeline
  - [x] 20.1 Define the Pose_Estimator interface, the local-only registry and a fake estimator
    - In `agm/src/providers/index.js` add the `pose` provider type, with the `PoseEstimator` JSDoc typedef (`load`, `detect`, `close`) and `Person` keypoint shape from the design. `registerProvider('pose', kind, factory)` accepts only `locality: 'local'` factories, and `createProvider` throws for an unknown kind.
    - Add `agm/src/providers/pose/fake.js`, registered only when `NODE_ENV=test`, that returns scripted persons and counts its calls.
    - _Requirements: 29.2_

  - [x] 20.2 Implement the ONNX Pose_Estimator adapters
    - Create `agm/src/providers/pose/onnx-movenet-multipose.js` (the default kind), `onnx-yolo-pose.js` and `onnx-rtmpose.js` behind the same interface, run with `onnxruntime-node` and registered as local kinds. Share the pre- and post-processing helpers in `agm/src/providers/pose/common.js`. Models load from configured file paths, and the adapter fetches nothing.
    - Return body keypoints (nose, eyes, ears, shoulders, wrists) with confidences and an optional box, in pixels of the input frame, and no person identifier.
    - _Requirements: 29.2, 31.3_

  - [x] 20.3 Implement `gesture/headTouch.js`
    - Create `handAtHead(person, cfg)`: at least 3 head landmarks and at least one wrist at or above `keypointConfidence`, a positive head size (the largest pairwise distance among confident head landmarks) and a wrist within `headProximity` times the head size of the head centroid.
    - A person who fails a rule is not at head but stays in the detected count.
    - _Requirements: 30.1, 31.3, 31.4_

  - [x] 20.4 Implement `gesture/gestureMachine.js`
    - Create `initialGestureState`, `stepGesture(state, sample, cfg)`, `effectiveTeamSize`, `isMajority` and `resolveExpectedTeamSize` following the design's seven ordered rules: eligibility and majority, release handling, cooldown and `needRelease`, gap break at `2.5 / frameRate`, window expiry, window start and hold recognition. The state holds only timestamps and a flag, with no sample list, frame or keypoint.
    - `isMajority` is strictly greater than the fraction times the size, and `resolveExpectedTeamSize` takes the booking value, then the game value, then the instance value.
    - _Requirements: 29.4, 30.2, 30.3, 30.4, 30.5, 30.6, 30.7, 30.8, 30.9, 31.1, 31.5, 31.6_

  - [x] 20.5 Implement `gesture/frameSource.js`
    - Spawn one long-running ffmpeg process per instance with an argument array (`-rtsp_transport tcp`, `-an`, `fps` and `scale` filters from config, `-f image2pipe -vcodec mjpeg`). Split the pipe on JPEG start and end markers and stamp each frame with the monotonic arrival time.
    - Keep one frame in flight: a frame that arrives while the worker is busy replaces the waiting frame. Write no frame to a file, and keep the process separate from the 5 s sampler.
    - _Requirements: 29.1, 29.4, 29.5, 3.6_

  - [x] 20.6 Implement `gesture/poseWorker.js`
    - Run the Pose_Estimator in a `worker_threads` Worker so inference does not block the event loop. Expose `countGesture(frame, cfg)`, which runs `detect`, applies `handAtHead` to each person, drops the keypoints and returns `{ detected, atHead }`, and `personBoxes(frame)`, which returns boxes only for the occlusion check.
    - Release each frame and its keypoints when the call returns. Report a load failure to the caller.
    - _Requirements: 29.2, 29.3, 29.4, 29.5, 19.6_

  - [x] 20.7 Implement the booking team-size store and the `agm:booking` CLI
    - Create `agm/src/gesture/bookings.js` with the `bookings(instance, team_size, set_at)` table in `agm.db`, `set`, `get` and `clear`. Add `agm/scripts/booking.js` and the `agm:booking` script (`-- --instance 0 --team-size 6`) in the root `package.json`. The row holds one integer, no names and no booking reference.
    - Call `clear(instance)` from `agm/src/sessions.js` when a session closes.
    - _Requirements: 30.7, 30.9, 33.8_

  - [x] 20.8 Implement the pure Hint_Request router functions
    - Create `agm/src/gesture/hintRouter.js` with `onGesture`, `onTick` and `onClueSent` following the design: gate failure gives `paused` or `blocked` and no deferral, a second request while one is deferred is `coalesced`, a request inside the gap is deferred with an expiry, a due request is sent only before its expiry (expiry wins a tie), and a human or AGM clue clears the deferral as `answered_by_gm` or `answered_by_agm`.
    - _Requirements: 32.1, 32.2, 32.5, 32.6, 32.7, 32.8, 32.9, 32.10, 8.7, 8.8_

  - [x] 20.9 Implement the router wrapper and the shared `commitClue`
    - Add `commitClue` to `agm/src/progress.js`, so `lastClueAtMs`, `sentTexts`, `sentAudio` and `stageSent` change in one place for voice and gesture clues.
    - In `agm/src/gesture/hintRouter.js` add the wrapper that runs inside the per-instance serial queue: call `selectClue` with the current puzzle and no stall check, send through `mayAct`, call `commitClue`, and write a `gesture_request` row (counts and outcome only) and, on a send, an `action` row with `request_source` `gesture` and the same `request_id`. A `null` clue gives `no_clue_available`. The wrapper makes no model call.
    - _Requirements: 7.3, 7.4, 7.5, 7.7, 7.8, 9.6, 9.7, 32.2, 32.3, 32.11, 33.7_

  - [x] 20.10 Implement `gesture/gestureController.js`
    - Create `shouldRun({ switchOn, instanceEnabled, refused, hasCameraUrl, serverState, cameraAvailable })` and the controller that evaluates it on every `status`, camera-health change and config reload, and starts or stops the Frame source and worker.
    - `cameraAvailable` is false while the 5 s sampler's camera alert is raised, or, with no 5 s sampler, after `sourceTimeoutSec` without a frame. Retry a stopped pipeline every 10 s while the instance runs, and write `gesture_state` rows `started`, `no_camera_url` (once per session), `camera_lost`, `restarted` and `pose_load_failed`. Keep running while the instance is paused. Never affect voice requests.
    - _Requirements: 3.7, 8.7, 22.9, 33.1, 33.2, 33.3, 33.4, 33.5, 33.6_

  - [x] 20.11 Add the gesture privacy lint rule
    - In `eslint.config.js` add a `no-restricted-imports` rule for `agm/src/gesture/**` and `agm/src/providers/pose/**` that forbids `fs`, `node:fs`, `fetch`, `http`, `https`, `net`, `frameStore.js` and `decisionLog.js`. The wrapper in `hintRouter.js` receives a log port by injection, so it needs no direct import.
    - _Requirements: 29.2, 29.3, 29.4, 29.5_

  - [ ]* 20.12 Write property test for hand-at-head determination
    - **Property 90: Hand-at-head determination**
    - Use a separately written geometric oracle.
    - **Validates: Requirements 30.1, 31.3, 31.4**

  - [ ]* 20.13 Write property test for effective team size and majority
    - **Property 91: Effective team size and majority**
    - **Validates: Requirements 30.3, 30.7, 30.8, 30.9**

  - [ ]* 20.14 Write property test for hold recognition
    - **Property 92: Hold recognition**
    - Use a naive recogniser that re-scans the whole history as the oracle.
    - **Validates: Requirements 30.2, 30.4, 30.5, 30.6, 31.1**

  - [ ]* 20.15 Write property test for cooldown and release
    - **Property 93: Cooldown and release**
    - **Validates: Requirements 31.5, 31.6**

  - [ ]* 20.16 Write property test for gesture state retention
    - **Property 88: Gesture state retains nothing beyond the window and cooldown**
    - Inspect the state after every step and check the worker holds no frame after `countGesture` returns.
    - **Validates: Requirements 29.4**

  - [ ]* 20.17 Write property test for gesture request gap handling
    - **Property 94: Gesture request gap handling**
    - **Validates: Requirements 32.1, 32.5, 32.6, 32.7**

  - [ ]* 20.18 Write property test for deferred request expiry and answer
    - **Property 95: Deferred request expiry and answer**
    - Include human gm clues at every point of the timeline.
    - **Validates: Requirements 32.8, 32.9, 8.8**

  - [ ]* 20.19 Write property test for gesture requests and the Action_Gate
    - **Property 96: Gesture requests obey the Action_Gate**
    - **Validates: Requirements 8.7, 32.2, 32.10, 2.4**

  - [ ]* 20.20 Write property test for gesture clue selection and recording
    - **Property 97: Gesture clue selection and recording**
    - Run the voice route and the gesture route on the same state and compare the clue and the resulting progress.
    - **Validates: Requirements 7.3, 7.4, 7.5, 7.7, 7.8, 9.6, 32.3, 32.11, 33.7**

  - [ ]* 20.21 Write property test for gesture lifecycle and mode independence
    - **Property 98: Gesture lifecycle and mode independence**
    - Use a fake clock, random switch and camera health sequences, and every `mode` and `decisionMode`.
    - **Validates: Requirements 3.7, 22.9, 33.1, 33.2, 33.3, 33.4, 33.5, 33.6**

  - [ ]* 20.22 Write property test that gesture sampling leaves the 5-second capture unchanged
    - **Property 99: Gesture sampling does not alter the 5-second capture**
    - Record the sampler's fire times and failure count with the pipeline on and off, with a fake ffmpeg port.
    - **Validates: Requirements 3.6, 29.1**

  - [ ]* 20.23 Write property test for minimal gesture log rows
    - **Property 89: Gesture log rows are minimal**
    - Use `decisionLog` on a temporary SQLite file and check every gesture column.
    - **Validates: Requirements 9.7, 29.6**

  - [ ]* 20.24 Write unit tests for the gesture examples
    - Worked example: 4 detected, Expected_Team_Size 5, 3 at head for 1.2 s at 3 fps recognises a gesture, and 2 at head does not. A pose kind registered with `locality: 'remote'` is refused. The gesture frame source is spawned with an argument array containing `-an` and the configured `fps` filter. The booking value overrides the game value.
    - _Requirements: 29.1, 29.2, 30.7, 30.9, 4.7_

  - [ ]* 20.25 Write the Pose_Estimator smoke test
    - Load each shipped ONNX adapter in the worker and run it on a fixture image with two people. Check that two persons with head and wrist keypoints are returned. Skip an adapter when its model file is absent.
    - _Requirements: 29.2_

- [x] 21. Calibration and Region_Vision
  - [x] 21.1 Implement `calibration/schema.js`
    - Define the Calibration JSON (`schema`, `version`, `previousVersion`, `game`, `camera`, `instanceId`, `capturedAt`, `author`, `frame`, `driftReference`, `regions` with `rect` or `polygon`, `tickItem`, `initialState`, `states` with optional `reference` and hash), with `serialise` and `parse`. A Region has exactly one of `rect` or `polygon`. `parse` rejects a missing `game`, `camera`, `capturedAt`, `author` or `version`.
    - _Requirements: 34.1, 34.2, 34.3, 34.4, 34.5, 39.1_

  - [x] 21.2 Implement `calibration/validate.js`
    - Create the pure `validateCalibration(cal, { tickItems, cfg, now })` returning `{ ok, issues }`, each issue naming the Region (or null) and a reason code: `schema`, `duplicate_name`, `coord_out_of_range`, `too_small`, `degenerate_polygon`, `self_intersecting`, `overlap` (128 by 128 raster, shared cells over the smaller Region), `unknown_tick_item` (names the id), `unknown_state`, plus at load time `missing_reference_file`, `hash_mismatch` and `frame_aspect_mismatch`.
    - _Requirements: 34.3, 34.6, 34.7, 35.4, 35.5_

  - [x] 21.3 Implement `calibration/store.js` and `agm:calibration:check`
    - Store one JSON file per version under `<dir>/<instanceId>/<cameraId>/` with `index.json`, `v0001.json` and reference images per version. Saves are atomic: write the new version under a temporary name, rename it, then rewrite `index.json` through a temporary file and rename. A validation failure or an I/O error leaves `index.json` and all earlier versions untouched. Take an injectable file-system port.
    - Each save gets a new, strictly increasing version, keeps the previous JSON and sets its `supersededAt`. `sweep(now, frameRetentionSec)` deletes reference images of superseded versions once the retention period has passed (marking `expired: true`) and keeps the active version's images.
    - Add `agm/scripts/calibration-check.js` and the `agm:calibration:check` script in the root `package.json`, a read-only command that validates the active Calibration and exits non-zero on any issue.
    - _Requirements: 34.1, 35.5, 39.2, 39.8, 35.4_

  - [x] 21.4 Implement `region/imaging.js`
    - Use `sharp` to decode each Frame once, resize to at most 960 px wide for analysis, extract each Region's bounding box, set pixels outside a polygon to neutral grey, and resize to a 64 px analysis canvas (`luma` and `rgb` arrays). Provide full-resolution crop extraction for model crops.
    - _Requirements: 36.1, 40.1_

  - [x] 21.5 Implement `region/comparator.js`
    - Create `pixelDiffCompare(a, b, mask, cfg)`: blur both canvases, subtract each canvas's masked mean luma, and return the fraction of masked pixels whose absolute difference exceeds `pixelDelta`. Register it as a `RegionComparator` so another method can replace it.
    - _Requirements: 36.1, 36.5_

  - [x] 21.6 Implement `region/occlusion.js`
    - Create `classifyOcclusion({ regionMask, personBoxes, cur, baseline }, cfg)`: occluded when the person-box overlap share is at least `personOverlapFraction`, or the rise in the YCbCr skin-colour fraction is at least `skinChangeFraction`. With no person detector (`personBoxes` null) only the colour signal applies.
    - _Requirements: 37.1, 37.2_

  - [x] 21.7 Implement `region/regionTracker.js`
    - Create `stepRegion(state, sample, cfg)`: a sample counts when changed, steady, not occluded and not suspended, and any other sample or a gap longer than `1.5 * frameIntervalSec` resets the run. Return `confirmed` when `run >= confirmationCount`, and report `prolongedOcclusion` once when occlusion lasts longer than `maxOccludedSec`.
    - _Requirements: 37.3, 37.4, 37.7_

  - [x] 21.8 Implement `region/regionSelector.js`
    - Create `planRegions({ regions, perRegion, evidence, suspended })` returning the forwarded Regions with reason `region_change`, `transcript_evidence` or `both`: empty while suspended, changed and not occluded, or evidence for the mapped Tick_Item, never in prolonged occlusion. Add the local whole-word, case-insensitive `evidenceKeywords` match over redacted player speech.
    - _Requirements: 36.2, 36.3, 36.4, 37.1, 37.7, 38.3_

  - [x] 21.9 Implement `region/drift.js`
    - Create `driftMetrics` (normalised cross-correlation over about 8% of the frame width on a 160 px luma image giving `shiftFraction` and `correlation`, `lumaDelta` and the Laplacian-variance `sharpnessRatio`), `exceedsDrift` and `stepDrift` with `confirmSamples`, `clearSamples`, the `recalibrated` event (clears at once) and the `override` event (resumes and blocks re-entry until a run of matching samples).
    - Add the monitor that reads the Drift_Reference_Area of each 5 s Frame, writes the `region_drift` row with the metric values and raises the Operator alert through `notifyOperator`.
    - _Requirements: 38.1, 38.2, 38.4, 38.5, 38.6_

  - [x] 21.10 Implement `region/availability.js`
    - Create `regionAvailability({ cfg, decisionMode, calibration, validation, requiredItems, drifting, nowMs })` returning `{ active, reason, missing, stale }`, and `imagePolicy(avail, cfg)` returning which image kinds a request may carry per the design's table, using `whenUnavailable` when no usable Calibration exists. Plan one `region_state` row per session for `no_calibration`, `stale_calibration` and `missing_required_tick_item`.
    - _Requirements: 39.3, 39.4, 39.5, 39.7, 40.1_

  - [x] 21.11 Implement `region/cropBuilder.js`
    - Extract each forwarded Region from the full-resolution Frame, grey out pixels outside a polygon, pass the crop through the face blur provider when `faceBlur` is on (drop the crop when blur fails), encode JPEG, and label it with the Region name, Tick_Item and reason. Bound the count by `maxCrops`. Put no Reference_Image or Calibration object in the result.
    - _Requirements: 36.2, 36.3, 40.1, 40.3, 40.7_

  - [x] 21.12 Extend `frameStore.js` and `erasure.js` for Region_Crops
    - Let `frameStore.save` store a crop (kind `crop`, same session directory, index row with the Region name) only when it was sent to a model or is the evidence crop of a vision tick-off. The sweep and `eraseSession` treat crops as Frames, so a session erasure deletes its crops, and the sweep keeps any crop referenced by an unexpired Decision_Log entry.
    - _Requirements: 5.4, 5.5, 18.2, 40.6_

  - [x] 21.13 Extend `frameSampler.js` with on-demand capture and a Frame callback
    - Add `captureOnce(instance)` for the Calibration_Tool snapshot, using the same argument-array ffmpeg call with `-an`, and hand each 5 s Frame to an injected in-memory analysis callback in addition to the frame store. Keep the schedule, failure counting and camera alert unchanged.
    - _Requirements: 3.5, 3.6, 35.1, 38.1_

  - [x] 21.14 Implement the Calibration_Tool server and operator authentication
    - Create `agm/src/calibration/operators.js` (`scrypt` hash with a random salt and `timingSafeEqual`) and `agm/src/calibration/server.js` on `node:http`. Check each request's peer with `isLocalAddress` (IPv4-mapped unwrapped, `403` with no body otherwise), the `Host` header against `allowedHosts`, a session cookie (`HttpOnly`, `SameSite=Strict`, 2 hour life) and an `X-CSRF-Token` on state-changing routes. Limit failed logins to 5 per minute per address, and do not start with no operators configured.
    - Implement the routes: snapshot (in-memory store of 4 items for 10 minutes, never written to disk), snapshot image, active Calibration and Tick_Item list, validate, reference capture (reject when a person box from `personBoxes` overlaps the Region by more than `personOverlapFraction`, with the face blur fallback and the "no people in view" acknowledgement), save (validate, stage, atomic save, set `author` to the Operator, write `calibration_saved`, clear Camera_Drift) and drift override (write `region_drift` `override` with the Operator name).
    - Import no remote client. Send snapshots and Reference_Images only as responses to an authenticated local Operator.
    - _Requirements: 34.8, 35.1, 35.2, 35.3, 35.4, 35.5, 35.6, 35.7, 35.8, 35.9, 38.4, 38.5_

  - [x] 21.15 Implement the Calibration_Tool page
    - Create `agm/src/calibration/ui/index.html` and `app.js` (one static page, canvas and vanilla JavaScript, no build step): login, snapshot, draw a rectangle or polygon, name the Region, map it to a Tick_Item, define Region_States, capture a Reference_Image, mark the Drift_Reference_Area, show validation failures with the Region and reason, and save.
    - _Requirements: 35.1, 35.2, 35.3, 35.5_

  - [x] 21.16 Add the region privacy lint rule
    - In `eslint.config.js` add a `no-restricted-imports` rule for `agm/src/region/**` and `agm/src/calibration/**` that forbids `https`, `node:https`, `fetch`, `undici` and other remote clients (the tool server may import `node:http` for `createServer`, and `region/**` may not). Keep rules from 8.10, 14.1, 15.2 and 20.11 unchanged.
    - _Requirements: 35.9, 40.7_

  - [ ]* 21.17 Write property test for the calibration round trip
    - **Property 100: Calibration round trip**
    - **Validates: Requirements 34.1, 34.2, 34.3, 34.4, 34.5, 39.1**

  - [ ]* 21.18 Write property test for calibration validation
    - **Property 101: Calibration validation**
    - Include near-boundary, tiny, self-crossing and overlapping shapes, and Tick_Item ids in and out of the Game_Config.
    - **Validates: Requirements 34.3, 34.6, 34.7, 35.4**

  - [ ]* 21.19 Write property test for failed saves and version history
    - **Property 102: Failed saves change nothing and saves keep history**
    - Fail a save at random steps through the injectable file-system port.
    - **Validates: Requirements 35.5, 39.2**

  - [ ]* 21.20 Write property test for Calibration_Tool access rules
    - **Property 103: Calibration_Tool access rules**
    - Call the request handler directly with IPv4, IPv6, IPv4-mapped, public and link-local peers, Host headers, cookies and CSRF tokens.
    - **Validates: Requirements 35.6, 35.7, 35.8**

  - [ ]* 21.21 Write property test for reference capture
    - **Property 104: Reference capture rejects people**
    - **Validates: Requirements 34.8, 35.3**

  - [ ]* 21.22 Write property test for brightness-invariant region comparison
    - **Property 106: Region comparison ignores uniform brightness shifts**
    - **Validates: Requirements 36.1, 36.5**

  - [ ]* 21.23 Write property test for occlusion classification
    - **Property 110: Occlusion classification**
    - **Validates: Requirements 37.1, 37.2**

  - [ ]* 21.24 Write property test for confirmation of vision tick-offs
    - **Property 111: Confirmation of vision tick-offs**
    - **Validates: Requirements 37.3, 37.4, 37.7**

  - [ ]* 21.25 Write property test for drift detection
    - **Property 113: Drift detection**
    - Use reference patches with controlled translation, brightness and Gaussian blur.
    - **Validates: Requirements 38.1, 38.2, 38.6**

  - [ ]* 21.26 Write property test for calibration availability
    - **Property 115: Calibration availability**
    - **Validates: Requirements 39.3, 39.4, 39.5, 39.7**

  - [ ]* 21.27 Write property test for retention and erasure of crops and superseded references
    - **Property 117: Retention and erasure cover crops and superseded references**
    - Use a temporary directory with random Frames, crops and Reference_Images across active and superseded versions.
    - **Validates: Requirements 39.8, 40.6, 5.4, 5.5, 18.2**

  - [ ]* 21.28 Write unit tests for the Calibration_Tool examples
    - Snapshot, draw and save with a valid draft; save with an unknown Tick_Item shows the Region and id and saves nothing; capturing a reference stages an image under the version directory. `agm:calibration:check` prints each issue for a broken fixture and exits non-zero. A fixture frame shifted by 3% of the width raises one drift alert after `confirmSamples` Frames, suspends crops, and an override writes the Operator name.
    - _Requirements: 35.1, 35.2, 35.3, 35.4, 35.5, 38.2, 38.5_

- [x] 22. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 23. Wire gestures and Region_Vision into the engine, requests and entry point
  - [x] 23.1 Update `decisionEngine.js` for Request_Source and router hooks
    - Record `request_source` `voice` on the `action` row of a clue sent for a model `askedForHelp`, and leave it null for stall-driven clues and ticks. Use the shared `commitClue` for every clue. Call the router's `onTick` on each engine tick, and `onClueSent` for human clues (`human_clue`, `human_audioclue`) and AGM clues.
    - Do not read the gesture state in the tick guard, clue selector or gate. A gesture request makes no model call and works with the model slow or down.
    - _Requirements: 8.8, 9.6, 32.9, 32.11, 33.7_

  - [x] 23.2 Carry Region_Crops in model requests and prompts
    - In `agm/src/selection.js` (`buildRequest`) add `regionCrops` (bytes, Region label, Tick_Item, reason) and apply `imagePolicy`: crops only, no full Frame unless `fullFrames`, nothing in Text_Only_Mode, and no gesture field, Reference_Image or Calibration object in the request type. Update the `assess` typedef in `agm/src/providers/index.js`.
    - Add the crop labels to `agm/src/providers/prompt.js` and send crops as image parts in `providers/model/cloud-openai-compatible.js` and `local-openai-compatible.js`. The local provider keeps using the guarded transport, so the allowlist and address checks apply to crops.
    - _Requirements: 5.8, 5.9, 20.9, 22.8, 40.1, 40.4, 40.5, 40.7_

  - [x] 23.3 Integrate Region_Vision into `decisionEngine.js`
    - Per 5 s Frame, when `regionAvailability` is active, run the drift check, then compare each Region with its baseline and previous sample, classify occlusion, step `stepRegion`, plan with `planRegions`, build crops and write `region_forward` rows. Re-baseline after each confirmed change.
    - Feed a confirmed vision tick-off through `tickGuard` and the Action_Gate as evidence alongside transcript evidence, with `requireModelConfirmation` deciding whether the model must also list the item. Write one `region_tick` row per item and session when it is dropped (`suppressed_reversed`, `suppressed_ticked`, `suppressed_gate`), and write the Region name and Calibration version on the `action` row. Keep analysing and logging while paused, and suppress emission.
    - While Camera_Drift exists, forward no crops and act on no vision tick-off, and leave voice, gesture, stall, transcript and model-assessed decisions unchanged. Write `region_state` and `region_occlusion` rows.
    - _Requirements: 6.1, 6.2, 6.6, 8.5, 8.7, 36.1, 36.2, 36.3, 36.4, 36.6, 37.1, 37.3, 37.5, 37.6, 37.7, 38.3, 38.7, 39.7_

  - [x] 23.4 Wire gestures, calibration and Region_Vision into `agm/index.js`
    - After startup validation, apply `gestureRefusals` and `regionRefusals` (instance and voice stay enabled), then per instance create the gesture controller, pose worker, router wrapper, bookings and the Region analyser, drift monitor and calibration store. Start the Calibration_Tool only when its block passes validation.
    - After the `gm` callback supplies the Game_Config, validate each Calibration and again when it changes on disk and at each session open, and write `region_state` rows (`calibration_loaded`, `no_calibration`, `calibration_invalid`, `missing_required_tick_item`, `stale_calibration`, `text_only`, `full_frames_enabled`). Add the calibration store sweep to the one-minute sweep, stop the workers on `SIGTERM`, and keep the analyser, drift monitor and builder unconstructed in Text_Only_Mode.
    - Notify the Operator through `notifyOperator` for drift, stale calibration and missing required Tick_Items.
    - _Requirements: 3.7, 22.8, 22.9, 33.1, 33.3, 33.6, 34.6, 35.6, 38.2, 39.4, 39.5, 39.7, 40.2, 40.4_

  - [x] 23.5 Add deployment settings for gestures and Region_Vision
    - In `agm/Dockerfile` add the `sharp` and `onnxruntime-node` platform builds and the model file location. In `deployment.yaml` add a persistent volume for `config/agm-calibrations`, the operators file from a secret, and the Calibration_Tool port exposed only to the venue network. Keep `agm/` dependencies out of the server image.
    - _Requirements: 35.6, 35.7, 29.2_

  - [ ]* 23.6 Write property test that gesture data stays in memory and on the host
    - **Property 87: Gesture data never leaves memory or the host**
    - Use unique sentinel bytes and coordinates, recording file-system, database and network ports, and scan every write and request body.
    - **Validates: Requirements 5.9, 19.6, 29.3, 29.5**

  - [ ]* 23.7 Write property test that calibration and reference data stay local
    - **Property 105: Calibration and reference data stay local**
    - Run the Calibration_Tool, Region analyser, drift monitor and request builder with a recording transport.
    - **Validates: Requirements 35.9, 40.7**

  - [ ]* 23.8 Write property test for the forwarding rule
    - **Property 107: Forwarding rule**
    - **Validates: Requirements 36.2, 36.3, 36.4, 36.6, 37.1, 38.3, 37.7**

  - [ ]* 23.9 Write property test for crop-only requests
    - **Property 108: Crop-only requests**
    - Use a fake blur provider that fails at random.
    - **Validates: Requirements 5.8, 39.7, 40.1, 40.2, 40.3**

  - [ ]* 23.10 Write property test for Region_Vision and the operating modes
    - **Property 109: Region_Vision and the operating modes**
    - **Validates: Requirements 20.9, 22.8, 40.4, 40.5**

  - [ ]* 23.11 Write property test for vision tick-off gating
    - **Property 112: Vision tick-off gating**
    - Extend the Property 14 generator with human un-ticks interleaved with confirmed vision tick-offs.
    - **Validates: Requirements 6.1, 6.2, 6.6, 8.5, 37.5, 37.6**

  - [ ]* 23.12 Write property test for drift suspension and clearing
    - **Property 114: Drift suspension and clearing**
    - Run the engine with and without drift under the same non-region inputs.
    - **Validates: Requirements 38.3, 38.4, 38.5, 38.7**

  - [ ]* 23.13 Write startup behaviour tests for gestures and regions
    - A gesture refusal leaves the instance and voice requests enabled. `fullFrames: true` writes `full_frames_enabled` and Text_Only_Mode writes `region_state` `text_only`. A broken Calibration writes `calibration_invalid` and the images follow `whenUnavailable`. Put the tests in a new file so they do not clash with 11.3.
    - _Requirements: 11.5, 22.8, 33.3, 39.7, 40.2_

  - [ ]* 23.14 Write the gesture end-to-end integration test
    - Run the server and the AGM with the fake pose estimator and a fake frame source. Check that a held majority produces a clue in `status.clue` through the existing event, that a request inside the gap is deferred and then sent, that a human clue answers a deferral, that a pause produces a `paused` row and no clue, and that `gm.html` needs no new element (manual check, Requirement 32.13).
    - _Requirements: 32.1, 32.2, 32.5, 32.6, 32.7, 32.9, 32.10, 32.13_

  - [ ]* 23.15 Write the Region_Vision end-to-end replay test
    - Replay a fixture sequence of Frames in which a lock opens while a hand passes over it. Check one confirmed tick-off after the hand leaves, crops only in the fake provider's requests, and the `region_forward` and `action` rows.
    - _Requirements: 36.1, 36.2, 37.1, 37.3, 37.5, 40.1_

  - [ ]* 23.16 Write the Calibration_Tool integration test
    - Start the tool on `127.0.0.1`. Check that a wrong Host header gets `403`, an unauthenticated request gets `401`, and a full calibration of a fixture room works through the page.
    - _Requirements: 35.6, 35.7, 35.8_

  - [ ]* 23.17 Extend the erasure end-to-end test with Region_Crops
    - Include stored crops and a superseded Calibration's Reference_Images in the session of the 13.9 and 13.14 test, and check that `agm:erase` removes the session's crops and the sweep removes the superseded images. Extend the test file from 13.9.
    - _Requirements: 18.2, 39.8, 40.6_

- [x] 24. Documentation for gestures and regions
  - [x] 24.1 Add the gesture and region compliance items to `agm/README.md`
    - DPIA_Checklist items stating that the Gesture_Pipeline runs locally, uses Pose_Keypoints only to recognise the gesture and stores or sends no gesture frame or keypoints, and that Region_Vision sends Region_Crops by default, sends no full Frame unless enabled, and how Calibration data and Reference_Images are stored and retained.
    - Privacy_Notice wording: a gesture statement (detected locally in the room, frames and pose data stay on venue hardware and are not stored, no individual is identified) and a region statement (cropped regions showing puzzle items are sent, a full Frame only where the Controller has enabled it).
    - _Requirements: 13.7, 13.8, 14.10, 14.11_

  - [x] 24.2 Add the gesture guide and the calibration guide to `agm/README.md`
    - Gesture guide: the pipeline is local and identifies nobody, how to teach the gesture to teams, each threshold (`frameRate`, `majorityFraction`, `holdSec`, `windowSec`, `minVisiblePeople`, `keypointConfidence`, `headProximity`, `cooldownSec`, `minGapSec`, `deferralExpirySec`, `expectedTeamSize`), the effect of raising or lowering it, the pilot tuning procedure driven by `gesture_request` rows, and the `agm:booking` command.
    - Calibration guide: how to run the Calibration_Tool and create operators, mark Regions and a Drift_Reference_Area that does not change during play, capture Reference_Images without people in view, recalibrate after any camera or lighting change, override a drift alert, where files are kept and when they expire, the `whenUnavailable` recommendation of `no-frames` once calibration is complete, and TLS options for the tool.
    - _Requirements: 29.8, 31.8, 34.8, 35.6, 35.7, 38.4, 38.5, 39.7, 39.8_

  - [ ]* 24.3 Write a documentation check test for gestures and regions
    - Assert that `agm/README.md` contains the DPIA_Checklist gesture and Region_Vision items, the Privacy_Notice gesture and region statements, the local-processing and no-identification statement, the threshold tuning guide with each threshold name, and the calibration guide. Put the test in a new file so it does not clash with 13.2, 13.7 and 13.11.
    - _Requirements: 13.7, 13.8, 14.10, 14.11, 29.8, 31.8_

- [x] 25. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP.
- Task 1 gates the clue selector: if the real `games.json` shapes differ from the design, update task 5.1's adapter before building on it.
- Numeric defaults in `agm.example.json` (clue gap, stall default, retention, selection rule) are placeholders for the owner to set.
- The camera-unavailable alert uses AGM logs and an optional webhook in this release, because the server has no bot-to-operator notice event.
- Requirements 13 to 22 add refusal-to-start rules (exit code 78) and per-instance governance refusals; all numeric values and governance references in `agm.example.json` are placeholders for the owner.
- Local_Mode and Text_Only_Mode are optional operating modes; Cloud_Mode with vision is the default.
- Manual check, not automated: the gm.html toggle and notice appearance (Requirements 8.6, 10.2). Requirement 10.1 has no automated test.

- Requirements 23 to 28 add shared-folder ingestion and Game_Audio handling. The AGM only ever reads text from the folder, and every new config or startup rule is a refusal (fatal) or a per-instance disable, as listed in 3.12.
- Group 14 and 15 tasks sit after checkpoint 9, so they run in waves after it. Group 17 runs after checkpoint 16 because it changes shared files (`decisionEngine.js`, `selection.js`, `agm/index.js`).
- Shared files are edited in separate waves: `agm/README.md` (13.1, 13.4, 13.5, 13.6, 13.10), `eslint.config.js` (8.10, 14.1, 15.2), `decisionLog.js` (7.1, 7.11), `erasure.js` (7.6, 7.12), `agm/index.js` (11.1, 17.4) and `decisionEngine.js` (10.3, 17.1).
- Manual check, not automated: pilot-room calibration before go-live. Play the intro, a background track and an audio clue while a Room_Device transcribes, compare the `segment_excluded` and `segment_low_confidence` rows with what was played, then adjust `latencySec`, `extraSec`, the overlap fraction and the match thresholds (Requirements 26 and 27).
- Test doubles for the ingestion tests are created in optional task 14.9. If 14.9 is skipped, skip tests 14.10 and 14.17 to 14.28 with it.

- Requirements 29 to 40 add a local gesture route and a Region_Vision route. Gesture and Region_Vision refusals are not fatal: they leave the instance and voice requests enabled. Only an invalid `calibrationTool` block stops the tool, and the AGM continues.
- Groups 19 to 21 start after checkpoint 18, and group 23 starts after the new checkpoint 22, because group 23 changes shared files (`decisionEngine.js`, `selection.js`, `agm/index.js`).
- Shared files added by groups 19 to 24 are edited in separate waves: `config.js` (3.1, 3.12, 19.1), `startupValidation.js` (3.4, 3.12, 19.2), `decisionLog.js` (7.1, 7.11, 19.3), `providers/index.js` (3.2, 17.2, 20.1, 23.2), `eslint.config.js` (8.10, 14.1, 15.2, 20.11, 21.16), root `package.json` (3.1, 7.6, 20.7, 21.3), `frameSampler.js` (8.1, 8.15, 21.13), `frameStore.js` and `erasure.js` (7.3, 7.6, 7.12, 21.12), `progress.js` (4.1, 20.9), `hintRouter.js` (20.8, 20.9), `decisionEngine.js` (10.3, 17.1, 23.1, 23.3), `selection.js` and `prompt.js` (6.1, 17.2, 23.2), `agm/index.js` (11.1, 17.4, 23.4), `deployment.yaml` (11.2, 11.4, 23.5) and `agm/README.md` (13.1, 13.4, 13.5, 13.6, 13.10, 24.1, 24.2).
- Property 87 (23.6), 105 (23.7), 108 (23.9) and 109 (23.10) test the request builder, so they sit after 23.2. Properties 107, 112 and 114 test the engine integration and sit after 23.3.
- Manual checks, not automated: the gesture pilot benchmark (record staff making the gesture and ordinary head touches in the pilot room, tune `headProximity`, `keypointConfidence`, `holdSec`, `windowSec` and the estimator choice, then delete the recording), the two-RTSP-sessions check (the 5 s sampler and the gesture source against the pilot camera at the same time), and the absence of any new gm.html element for a gesture request (Requirement 32.13).
- The default pose estimator is `onnx-movenet-multipose` (Apache-2.0). The YOLO-pose adapter's standard weights are AGPL-3.0, so using them is the owner's licensing decision.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["2.1", "3.1"] },
    { "id": 3, "tasks": ["2.2", "3.2", "4.1", "6.4"] },
    { "id": 4, "tasks": ["2.3", "3.3", "3.4", "3.11", "4.2", "4.3", "4.4", "5.1", "6.1", "6.5", "6.6", "7.1", "7.3", "7.5", "8.4", "8.6", "8.8"] },
    { "id": 5, "tasks": ["2.4", "2.5", "2.6", "3.5", "3.6", "3.7", "3.8", "3.9", "3.10", "3.12", "4.5", "4.6", "5.2", "5.3", "6.7", "6.8", "7.2", "7.6", "7.7", "7.8", "7.11", "8.1", "8.5", "8.9", "8.12"] },
    { "id": 6, "tasks": ["3.13", "3.14", "3.15", "7.4", "7.9", "7.10", "7.12", "7.14", "8.2", "8.3", "8.10", "8.13", "8.14", "8.15"] },
    { "id": 7, "tasks": ["6.2", "6.3", "7.13", "8.7", "8.11", "8.16"] },
    { "id": 8, "tasks": ["9"] },
    { "id": 9, "tasks": ["10.1", "10.3", "12.1", "13.1", "14.1", "14.2", "14.3", "14.5", "14.6", "14.7", "15.1"] },
    { "id": 10, "tasks": ["10.2", "10.4", "10.5", "10.6", "10.7", "10.8", "10.9", "10.10", "10.11", "10.12", "10.13", "11.1", "12.2", "13.4", "14.4", "14.9", "14.11", "14.12", "14.20", "14.21", "14.23", "14.29", "15.2", "15.7", "15.8"] },
    { "id": 11, "tasks": ["11.2", "11.3", "13.3", "13.5", "14.8", "14.17", "14.18", "14.19", "14.24", "14.25", "14.26", "14.27", "15.3", "15.4", "15.13"] },
    { "id": 12, "tasks": ["11.4", "13.6", "13.8", "13.9", "14.10", "14.13", "14.14", "14.15", "14.16", "14.22", "14.28", "15.5", "15.9", "15.10", "15.11", "15.14", "15.15", "15.17"] },
    { "id": 13, "tasks": ["13.2", "13.7", "13.10", "13.12", "13.13", "13.14", "13.15", "15.6", "15.12", "15.16"] },
    { "id": 14, "tasks": ["13.11"] },
    { "id": 15, "tasks": ["16"] },
    { "id": 16, "tasks": ["17.2", "17.3"] },
    { "id": 17, "tasks": ["17.1"] },
    { "id": 18, "tasks": ["17.4", "17.5", "17.6", "17.7", "17.8", "17.9", "17.10", "17.11", "17.12", "17.13"] },
    { "id": 19, "tasks": ["17.14"] },
    { "id": 20, "tasks": ["18"] },
    { "id": 21, "tasks": ["19.1", "19.3", "20.1", "20.3", "20.4", "20.8", "21.1", "21.5", "21.6", "21.7", "21.8", "21.9", "21.10"] },
    { "id": 22, "tasks": ["19.2", "19.6", "20.2", "20.5", "20.6", "20.7", "20.12", "20.13", "20.14", "20.15", "20.16", "20.17", "20.18", "21.2", "21.4", "21.17", "21.22", "21.23", "21.24", "21.25"] },
    { "id": 23, "tasks": ["19.4", "19.5", "19.7", "20.9", "20.11", "20.24", "21.3", "21.11", "21.12", "21.13", "21.18", "21.26"] },
    { "id": 24, "tasks": ["20.10", "20.19", "20.20", "20.23", "21.14", "21.19", "21.27"] },
    { "id": 25, "tasks": ["20.21", "20.22", "20.25", "21.15", "21.16", "21.20", "21.21", "21.28"] },
    { "id": 26, "tasks": ["22"] },
    { "id": 27, "tasks": ["23.1", "23.2", "23.5", "24.1"] },
    { "id": 28, "tasks": ["23.3", "24.2"] },
    { "id": 29, "tasks": ["23.4", "23.6", "23.7", "23.8", "23.9", "23.10", "23.11", "23.12", "24.3"] },
    { "id": 30, "tasks": ["23.13", "23.14", "23.15", "23.16", "23.17"] },
    { "id": 31, "tasks": ["25"] }
  ]
}
```
