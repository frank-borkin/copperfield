# Automated Games Master (AGM)

The AGM is a separate Node.js process that connects to the Copperfield server as a socket.io client with the gm name `AI`. It watches a room camera, reads transcript text of what players say, asks a model for an assessment, and sends the same `clue`, `audioclue` and `tickitem` events that `gm.html` sends. The server keeps running room timers whether or not the AGM is running.

This file documents what exists in `agm/` today. The shared-folder transcript and game audio sections are below. The gesture and region compliance items (DPIA items, Privacy_Notice statements and go-live checks) are included below. The gesture guide and the calibration guide follow the audio sections.

> **Status.** The configuration loader, startup validation, providers, clue selector, progress model, state mirror, decision log, frame store, sessions, erasure and the operator CLIs exist. The entry point `agm/index.js` that `npm run agm` runs is not written yet, so the process cannot be started until the engine and entry point task is done.

## Safety: the Operator is responsible

**The Operator is responsible for the physical safety of players.** The AGM does not detect safety incidents of any kind (injury, distress, a player leaving the room, fire, a locked door). A human must watch the room at all times while a game timer is running. `gm.html` shows a notice to that effect while an instance is running and the AI is enabled.

## Text-only mode: check the tick-offs

In `decisionMode: "text-only"` the AGM decides from transcript text and the tick state only. No camera frames reach any model. Speech alone is less reliable than video, because players do not always say what they have done. **The Operator should check tick-offs made in text-only mode**, and untick any that are wrong. The AGM will not re-tick an item a human has unticked.

## Room signage

Put a sign in or at the entrance of every room where the AGM is enabled. Suggested wording for Cloud_Mode:

> **An AI helper is watching and listening during this game.** Camera pictures from this room may be processed by a cloud service to help give you hints. Ask a team member where to read the full privacy notice.

Adapt this to your venue. Replace "may be processed by a cloud service" with the actual provider arrangement you have documented. Replace the bracketed parts of every version with your own details.

### Room signage: child version

> **A computer helper is watching and listening while you play.**
> It uses a camera and a microphone to see how you are getting on, so it can give you hints. Ask a grown-up or a team member if you want to know more.

### Room signage: parent version

> **An AI helper is watching and listening during this game.** A camera and microphone in the room let the helper decide when to give hints and which puzzles to tick off. Camera pictures from this room may be processed by a cloud service. A team member is always watching the room too.
> The full privacy notice is [at reception / at (web address) / on the QR code below]. You can ask a team member for a copy.

### Room signage: Local_Mode variant

Use this instead of the versions above when the instance runs in `mode: "local"`.

> **An AI helper is watching and listening during this game.** Camera pictures and the words spoken in the room stay inside [venue name] and are not sent to any cloud service. The full privacy notice is [at reception / at (web address) / on the QR code below].

For a child-friendly Local_Mode sign, use the child version above and add: "Nothing leaves this building."

## Privacy_Notice wording

The Controller publishes this notice. It is a starting point written in plain language. Check it against your DPIA, your config and your real arrangements, and fill in every bracketed part. Keep the retention periods equal to `frameRetentionSec`, `logRetentionDays` and `transcriptRetentionDays` in `agm.json`. Where a sentence is marked "Cloud_Mode only" or "Local_Mode only", keep only the one that applies to the room.

### Privacy_Notice: short version for children

> **A computer helper watches and listens while you play.**
>
> - It uses a camera and a microphone in the room.
> - It looks at what you are doing and listens to what you say, so it can give you hints and tick off puzzles you have solved.
> - It does not know who you are.
> - A person is watching the room too, and can turn the helper off.
> - The pictures are deleted after [frameRetention, for example 10 minutes], unless they are kept with a hint record. Those are deleted after [logRetentionDays] days. The words you said are deleted after [transcriptRetentionDays] days.
> - *Cloud_Mode only:* The pictures may be sent to a computer company, [provider name], to help work out your hint. They are not allowed to use them to teach their computers.
> - *Local_Mode only:* The pictures and words stay inside [venue name].
> - If you have any questions, or you do not want to be watched, ask a grown-up or a team member.

### Privacy_Notice: version for parents and players

> **Privacy notice: AI games master**
>
> **Who we are.** [Venue business name] is the controller of the information described here. Contact: [name, email, postal address]. [Data protection lead or DPO, if you have one.]
>
> **What we do.** During the game, an AI system (the "AI helper") watches the room through a camera and listens to room audio. It uses what it sees and hears to give hints and to tick off puzzles the team has solved. A member of staff watches every room while a game is running. Staff can pause the AI helper, undo any tick-off and take over at any time. The AI helper does not recognise or identify individual people, and it makes no decision that has a legal or similarly significant effect on you.
>
> **What information is used.** Camera pictures (frames) from the room, the words spoken in the room turned into text, the state of the puzzles, and a record of each decision the AI helper made (the "decision log"). Speech can include personal information, and children may be playing. We try to remove obvious personal details such as email addresses and phone numbers from the text, but this does not catch everything.
>
> **Why, and our lawful basis.** To run the game safely and give players a good experience. We rely on our legitimate interests, and we have weighed them against your rights, including the rights of children. [Add any other basis you rely on.]
>
> **Who receives it.** Our staff, who run the room and the game. Our IT and hosting suppliers where they support the system. *Cloud_Mode only:* [each cloud provider, for example "Provider name, in (region)"], which processes camera pictures and transcript text for us as our processor, under a written agreement, and which is not allowed to use them to train its models. [If the region is outside the UK or EEA: say which transfer safeguard applies, for example the UK-US data bridge or the UK Addendum to the EU standard contractual clauses.] We do not sell this information.
>
> *Local_Mode only:* **Camera pictures and transcript text stay within the venue.** They are processed on our own equipment and are not sent to any cloud service.
>
> **How long we keep it.**
>
> | Information | Kept for |
> |---|---|
> | Camera pictures (frames) | [frameRetentionSec, in minutes] after they are taken. A picture that is linked to a decision log entry is kept for longer, until that entry is deleted after [logRetentionDays] days. |
> | Transcript text inside the decision log | [transcriptRetentionDays] days |
> | Other decision log fields (times, puzzle names, hints sent, reasons) | [logRetentionDays] days |
>
> We do not keep raw audio. Audio is turned into text on [our equipment in the room / our own equipment] and the audio itself is discarded.
>
> **Your rights.** You can ask us to:
>
> - give you a copy of the information we hold about you (access),
> - correct it (rectification),
> - delete it (erasure),
> - limit how we use it (restriction),
> - stop using it, where we rely on legitimate interests (objection).
>
> To do any of these, contact [contact details]. Parents and guardians can do this for their children. Tell us the date, the time and the room, so we can find the right session. We will answer within one month. Because we do not identify people, we may need the date, time and room, and details of what was said or worn, to find your information.
>
> **Complaints.** If you are unhappy with how we use your information, please tell us first. You can also complain to the Information Commissioner's Office (ICO): ico.org.uk, 0303 123 1113.
>
> **Where to read this notice.** [At reception, at (web address), and on the QR code in each room.] Ask a team member for a printed copy.

### Optional statements for other features

When a feature below is turned on, add the matching statement to the parent version. The shared-folder wording is under Shared-folder transcripts. The gesture and region statements are added with those features' documentation.

- **Text-only mode** (`decisionMode: "text-only"`): "In this room the AI helper uses only the words spoken, not the camera picture."
- **Gesture** (`gesture.enabled`): "In this room the camera is also used to notice when most of the team make the hint gesture. This is worked out on our own equipment in the room. The camera pictures and body-position data used for it stay on that equipment and are not stored or sent anywhere. It does not identify any person."
- **Region_Vision** (`regionVision.enabled`): "In this room the AI helper may look at cropped parts of the camera picture that show puzzle items, to check whether a puzzle has been solved. Only those cropped parts are sent to the cloud service. The whole camera picture is sent only if [venue name] has turned that on for this room." Use the second sentence only in Cloud_Mode. Where `regionVision.fullFrames` is `true`, or `whenUnavailable` is `full-frames`, replace the last sentence with a statement that the whole picture is also sent [when the cropped parts cannot be used / each time], matching your configuration. In Local_Mode, say the pictures stay inside [venue name].
- **Multiple cameras** (`cameras` set): add "In this room several cameras show the room from different angles. Their pictures are joined into one before they are used." Each camera adds a view of the players, so check the DPIA's Frame capture item covers every camera position.
- **Children's version of the gesture statement:** "The camera can tell when most of you do the hint sign. The little computer in the room works that out and forgets the picture straight away. It does not know who you are."

### Using the wording

- Publish the full notice where the signage says it can be read, and keep it in step with the DPIA.
- Display the signage in or at the entrance of every enabled room, at a height and size an adult and a child can both read.
- Choose the Cloud_Mode or Local_Mode version per room. Do not display Local_Mode wording for a room that sends anything to a cloud service.
- If a retention period, provider or region changes, update the notice and the signage before the change goes live.

## DPIA_Checklist

**The Controller (the venue business) is responsible for producing and maintaining the DPIA and the LIA.** This README supplies templates and a checklist. It does not supply a completed assessment, and using the AGM does not make the Controller compliant. The `governance` config fields (`dpiaRef`, `dpiaDate`, `liaRef`, `liaDate`, see Configuration) must be filled in before an instance is enabled. Review the DPIA and the LIA whenever the processing changes (new model, new Provider, new retention period, new room) and update the `governance` dates.

### DPIA template

Copy this into your own document and complete every field.

```
DPIA reference:            ______   (goes in governance.dpiaRef)
Completed on (YYYY-MM-DD): ______   (goes in governance.dpiaDate)
Controller and contact:    ______
DPO or privacy lead:       ______
Rooms and instances covered: ______

1. Description of processing
   - What is captured: camera Frames, room audio transcribed to text, tick state, Decision_Log rows
   - Purpose: give hints and tick off puzzle progress during a game
   - Mode: Local_Mode / Cloud_Mode, decisionMode (video or text-only)
   - Who the data subjects are (adults, children, groups, staff)
   - Recipients, processors and transfers outside the UK (cloud provider, region, DPA reference)
   - Retention: frameRetentionSec, logRetentionDays, transcriptRetentionDays

2. Necessity and proportionality
   - Why the purpose cannot be met with less data (for example text-only mode, no Frame capture)
   - Data minimisation measures: redaction, face blur, short Frame retention
   - How people are informed (Privacy_Notice, Room_Signage)
   - How rights requests are handled (access, rectification, erasure, restriction, objection)

3. Risks to individuals (likelihood, severity, overall)
   - For each item in the assessment items below

4. Measures to reduce each risk, residual risk, and sign-off
   - Decision of the Controller, date, review date
```

### LIA template

```
LIA reference:             ______   (goes in governance.liaRef)
Completed on (YYYY-MM-DD): ______   (goes in governance.liaDate)

1. Purpose test: what legitimate interest is pursued (running the game safely and giving a good experience)?
2. Necessity test: is the processing needed for that interest? Is there a less intrusive way?
3. Balancing test: nature of the data, reasonable expectations of players (including children),
   likely impact, safeguards, and whether players can object or opt out.
4. Outcome: proceed / proceed with safeguards / do not proceed. Name, date, review date.
```

Where consent is the lawful basis for any part of the processing (for example special category data), record that separately. An LIA does not cover it.

### Assessment items

Record a finding and a mitigation for each item in the DPIA.

- **Article 22 (automated decisions).** Record that AGM hints have no legal or similarly significant effect on players. The AGM only sends hints and tick-offs inside a game. A human can pause the AI, override any tick-off and take over at any time. Confirm this stays true if the AGM is ever used for anything else (for example scoring, pricing, refusals or exclusion).
- **Children's data.** Players may be children. Record how the Controller assesses the risk to them, which Privacy_Notice version is used for them and for parents, how parental questions are answered, and whether processing is justified for children at all in each room.
- **Special category data in transcripts.** Speech can reveal health, religion, ethnicity or other special category data, even though the AGM does not look for it. Record the Article 9 position, whether text redaction is enabled, and the limits of redaction (it is pattern based and does not remove all personal or special category data).
- **Frame capture.** Record whether Frames are captured at all (text-only mode captures none unless `textOnly.frameCapture` is `view-only`), the sampling interval, the number and position of cameras (a tiled Frame holds every camera's view), face blur, where Frames are stored, `frameRetentionSec`, and the longer period for a Frame referenced by a retained Decision_Log row.
- **Transcript capture.** Record what audio is transcribed, where (on venue hardware or a cloud service), who can read the transcript, `transcriptRetentionDays`, and how transcript text is deleted.
- **Retention.** Record each retention period (Frames, transcript text, other Decision_Log fields), the reason for each, and how deletion is carried out and checked. The AGM sweeps expired data itself. Backups and the `agm:erase` CLI for erasure requests are the Controller's to manage.
- **Cloud_Model or Local_Model choice.** Record which mode is used and why. For Cloud_Mode, record each cloud provider, its role as processor, the data processing agreement reference, the region and any international transfer mechanism, and that it does not train on your data (these match the `privacy` declaration). For Local_Mode, record that data stays on venue hardware and who secures it.

- **Gesture_Pipeline (`gesture.enabled`).** Record that the pipeline runs locally on venue hardware (`agm/src/gesture`), with a local pose estimator (`gesture.poseEstimator`) that runs in a worker thread. Record that Pose_Keypoints are used only to decide whether the hint gesture is being made, and that no gesture frame or keypoints are written to disk, to `agm.db`, to the Decision_Log, or sent to any model or provider. The gesture frame source writes nothing to a file, and each frame and its keypoints are released after each call. Record that the pipeline identifies nobody (it counts gestures and head positions, and keeps no face or body template). The `gesture_request` Decision_Log rows hold counts and timings, not images. Record the effect of a gesture: a request for a hint routed through the normal clue rules, and nothing else.
- **Region_Vision (`regionVision.enabled`).** Record what leaves the venue. By default Region_Vision sends only Region_Crops (the bounding box of each Region that changed or that the transcript points to, with pixels outside a polygon Region set to grey, and faces blurred when `faceBlur` is on). A crop whose blur fails is dropped, never sent unblurred. `regionVision.maxCrops` limits the number per request. **No full Frame is sent unless `regionVision.fullFrames` is `true`, or `regionVision.whenUnavailable` is `full-frames` and Region_Vision cannot be used** (no calibration, invalid calibration, or a required tick item with no Region). Record which of these applies to each room, and why. **For venues that chose crops for privacy, set `whenUnavailable` to `no-frames`** (the default is `full-frames`). The AGM then sends no image at all while Region_Vision is unavailable, instead of falling back to full Frames. Drift is the exception: while drift is flagged, only `fullFrames` decides whether full Frames are sent. Record that crops are Frame data for the retention period `frameRetentionSec`, and that a Reference_Image or Calibration object is never sent to a model. Startup records a `region_state` row of `full_frames_enabled` when `fullFrames` is `true`. Region_Vision is switched off in `text-only` mode.
- **Calibration data and Reference_Images.** Record where they are kept and for how long. Calibration files live under `calibrationTool.dir` (default `config/agm-calibrations`), in `<instanceId>/<cameraId>/` as numbered versions with an `index.json`. Reference_Images are photographs of the room, taken without people in view, kept inside the version directory on venue hardware. When a version is superseded, the AGM deletes its Reference_Images after `frameRetentionSec` and marks them expired. The active version is kept until it is replaced. A calibration older than `regionVision.staleCalibrationDays` raises a `stale_calibration` alert. Include the calibration directory and `agm-operators.json` in your backup and access-control decisions. Backups are the Controller's to manage.

### Go-live checklist

Tick each item before enabling an instance.

- [ ] DPIA completed and signed off by the Controller, and `governance.dpiaRef` and `governance.dpiaDate` set.
- [ ] LIA completed and signed off by the Controller, and `governance.liaRef` and `governance.liaDate` set.
- [ ] Article 22 item recorded: AGM hints have no legal or similarly significant effect on players.
- [ ] Children's data, special category data in transcripts, Frame capture, transcript capture, retention and model choice items assessed.
- [ ] Cloud_Mode only: `privacy` declaration complete, processor agreement in place, region and transfers documented.
- [ ] Privacy_Notice published and Room_Signage displayed in every enabled room.
- [ ] Retention periods set in config and match the Privacy_Notice.
- [ ] Gesture enabled only: DPIA records that the Gesture_Pipeline is local, uses Pose_Keypoints only to recognise the gesture, stores and sends no gesture frame or keypoints, and identifies nobody. The Privacy_Notice has the gesture statement.
- [ ] Region_Vision enabled only: DPIA records that Region_Crops are sent by default and no full Frame is sent unless `fullFrames` or the `whenUnavailable: "full-frames"` fallback allows it, and records how Calibration data and Reference_Images are stored and retained. The Privacy_Notice has the region statement.
- [ ] Redaction enabled (or the decision to disable it recorded in the DPIA).
- [ ] A named human watches each room while a game runs (see the Operator safety section).
- [ ] A process exists to answer rights requests, including erasure.
- [ ] Review date for the DPIA and LIA diarised.

## Data protection guidance

### Redaction limits

Redaction of Obvious_Personal_Identifiers (email addresses, UK phone numbers, postcodes and addresses, plus any names you list in `redaction.names`) does **not** remove all personal data or special category data. It is pattern based. Speech can still contain names you did not list, health details, religion, ethnicity, descriptions of people, and anything said in an unexpected form. Treat redacted transcript text as still being personal data. Cover it in the DPIA, the retention periods, and the Privacy_Notice. Do not tell players or parents that transcripts are anonymised.

### Cloud provider guidance

- **Choose a UK or EU region.** Where you can, set the provider's processing region to the UK or the European Economic Area. A region elsewhere is a Restricted_Region and needs a Transfer_Mechanism (`privacy.transferMechanism` and `privacy.transferRef`) before the instance starts.
- **The Privacy_Declaration records your declaration. It does not verify the provider's terms.** The AGM checks that the fields are present and consistent. It does not read the provider's contract, check its region, or confirm that it does not train on your data. The Controller must check these against the signed DPA and the provider's current terms, and keep the declaration up to date.
- **Transfer_Mechanism examples** for a restricted transfer of personal data outside the UK:
  - The UK-US data bridge (the UK Extension to the EU-US Data Privacy Framework), where the US provider is certified to it.
  - The UK Addendum to the EU standard contractual clauses (the EU SCCs with the ICO's UK Addendum).
  - The ICO's International Data Transfer Agreement (IDTA).
  - Another mechanism recognised under UK GDPR Chapter V, such as UK adequacy regulations or binding corporate rules, recorded with its reference.

  Record which one applies, and its reference, in `privacy.transferMechanism` and `privacy.transferRef`, and in the DPIA. Take legal advice if unsure.

### Data subject requests

The Controller is responsible for responding to data subject requests, and must respond within one month.

1. Ask the person for the date, time and room of the game. The AGM does not identify people, so these details are how you find the right session.
2. Find the session: `npm run agm:sessions -- --instance <n> --since <period>` lists sessions for an instance with their session ids.
3. Review the session's Decision_Log entries with `npm run agm:log -- --instance <n> --since <period>` if you need to answer an access request.
4. Erase it, if the request is for erasure and you accept it: `npm run agm:erase -- --session <uuid>`. This deletes the stored Frames, buffered transcript segments and Decision_Log rows for that session. It refuses while the session is still open. A failed step is reported and the request stays open until every item is deleted.
5. **Erasure does not reach data already held by a provider.** In Cloud_Mode, Frames and transcript text that were sent to a cloud provider are outside the AGM's control. Ask the provider to delete them under your DPA, and check the provider's retention (`privacy.providerRetentionDays`). Also deal with backups of `agm.db` and `agm-frames/`, which the AGM does not manage.

Restriction, rectification and objection requests are handled by the Controller outside the AGM. Record the outcome of every request.

### Face blur and no biometric identification

Set `faceBlur` to `true`. The AGM then blurs faces locally before any Frame is stored or sent to a model, which reduces what a provider or a reader of stored Frames can see.

The AGM performs no biometric identification. It does not recognise, match or identify anyone from their face or body. There is no configuration option that turns this on. Faces are detected only to blur them, and no face template or face embedding is stored. Each prompt tells the model not to identify people from their appearance. The same applies to the Privacy_Notice: do not tell players that the AGM knows who they are.

## Shared-folder transcripts
Room_Devices in each room turn speech into text on their own hardware and append that text to a Transcript_Log in a shared folder. The AGM reads the logs and receives **text only, never audio**. An instance that sets `transcript` must not set `audioUrl`, and the instance is refused at startup if it does.
### Transcript_Log format
One JSON object per line (JSON Lines), UTF-8, each line ended by `\n`. Field names are case sensitive.
| Field | Type | Required | Rule |
|---|---|---|---|
| `start` | string | yes | ISO 8601 UTC with a `Z` suffix, for example `2025-03-01T19:30:05Z`. Up to 6 fractional digits are accepted. An offset such as `+01:00`, or a missing `Z`, is invalid. |
| `end` | string | yes | Same format as `start`. Must not be earlier than `start`. |
| `text` | string | yes | What was heard. Text longer than `sharedTranscripts.maxSegmentChars` characters is cut to that length before any other processing. |
| `confidence` | number | no | From 0 to 1 inclusive. |
| `speaker` | string | no | A label from the device. The AGM does not identify anyone from it. |
| `channel` | string | no | A device channel name. A channel listed in a game's `playbackChannels` marks the segment as game audio. |
| `is_playback` | boolean | no | `true` marks the segment as game audio (music, intro video, audio clue). `false` marks it as player speech. |
Worked example (one line in the file):
```json
{"start":"2025-03-01T19:30:05.250Z","end":"2025-03-01T19:30:08.900Z","text":"can we have a hint for the trunk","confidence":0.91,"speaker":"s1","channel":"room-mic","is_playback":false}
```
Rules the AGM applies:
- The room and instance of a segment come from the configured mapping of the log file, never from the line.
- A line is skipped as a Malformed_Line if it is not valid UTF-8 or JSON, is not an object, lacks `start`, `end` or `text`, has a field of the wrong type or out of range, has `end` before `start`, or is longer than `maxLineBytes`. The Decision_Log records the log name, the line offset and a reason category (`not_json`, `not_object`, `missing_field`, `wrong_type`, `end_before_start`). It never records the line content. The AGM alerts the Operator when `malformedThreshold.count` lines are skipped within `malformedThreshold.periodSec`.
- A last line without a newline is left alone and read again at the next poll. After `partialLineTimeoutSec` unchanged, it is treated as malformed and skipped.
- Duplicates are dropped. The AGM stores a hash of each processed segment, so a segment is processed once even after a restart, a rotation or a replaced file.
- Segments that end before the current session started are skipped as history. They are not used for decisions and get no Decision_Log row of their own.
- Transcript text is data. The AGM follows no instruction in it, and sends only clues that exist word for word in the clue library.
- With `maxSegmentsPerMinute` and `maxBytesPerPoll` set, a faulty device cannot flood the AGM. A log larger than `maxFileBytes` raises an Operator alert, and reading continues.
### Shared folder privacy wording
Add this to the parent version of the Privacy_Notice for each room that uses the shared folder, and keep the "We do not keep raw audio" line in the table section.
> **Speech in this room is turned into text by a device in the room.** The AI helper receives the text only. It never receives a recording of what you say. The device writes the text to a log on [venue name]'s own network. The log is deleted after [Transcript_Log retention period, for example 7 days].
For the children's version, add: "A small box in the room writes down what you say as words. The helper reads the words. It does not hear you."
### Transcript_Log retention and deletion
**The AGM deletes nothing in the shared folder.** It reads files through a read-only layer (`agm/src/ingest/readOnlyFs.js`) that has no write, rename, truncate or delete call. It also does not delete anything on the Room_Devices.
- `sharedTranscripts.logRetentionDays` is the retention period you have set for Transcript_Logs. Once a mapped log directory holds a file older than that, the AGM raises one `transcript_retention` Operator alert per room. The alert is a reminder. It does not delete the file.
- **The Controller is responsible for the deletion**, on the Room_Device and in the shared folder. Do it with a scheduled job on the device or file server that removes rotated files older than the period (for example `find /srv/copperfield/transcripts -name '*.jsonl' -mtime +7 -delete`, run by cron on the file server), or by the Room_Device's own rotation limit. Also delete backups and snapshots of the folder on the same schedule.
- Keep `sharedTranscripts.logRetentionDays` equal to the period in the Privacy_Notice. Check the job after a change of device or folder.
- Text the AGM copies into the Decision_Log follows `transcriptRetentionDays`. That is separate from the log files.
- The AGM's own checkpoint tables in `config/agm.db` hold file offsets and hashes of processed segments, not text.
### Mount the folder read-only
Mount the shared folder on the AGM host as read-only (for example an NFS or SMB mount with `ro`). The AGM does not write there, so a read-only mount costs nothing and removes any chance of damage from a software fault. The AGM also refuses a mapped log path that is absolute, contains `..`, or resolves outside `sharedTranscripts.folder` (including through a symbolic link), and ignores such files.
If the folder is unavailable, the AGM writes an `ingest_failure` row, alerts the Operator, keeps polling and carries on from frames and the other inputs. It resumes from its checkpoint when the folder returns.
### Mapping a room
Each enabled instance has a `transcript` block, and each `transcript.log` must be unique and relative to `sharedTranscripts.folder`:
```json
"transcript": { "room": "example-room", "log": "example-room/instance-0.jsonl", "rotatedGlob": "instance-0.*.jsonl", "clockOffsetSec": 0 }
```
| Key | Meaning |
|---|---|
| `room` | Room name. The AGM tags each segment with it. |
| `log` | Path of the live log under the shared folder. |
| `rotatedGlob` | Optional name pattern (`*` and `?`) for the rotated files of the same log, looked for in the same directory as `log`. When the live file is renamed, the AGM finishes the complete lines of the renamed file first (found by file identity), then reads the new file from its start. A file that is replaced or becomes smaller than the saved offset is also read again from its start. |
| `clockOffsetSec` | Optional fixed offset, device clock minus AGM host clock, in seconds. Set it when you know it. When it is absent, the AGM estimates the offset from the `end` of the newest segment against the time it read it, over the last `clockSamples` caught-up polls plus `writeLatencySec`. |
Prefer a fixed offset, and keep the room devices and the AGM host synchronised with NTP. An estimated offset larger than `maxPlausibleOffsetSec` is treated as uncertain, and segments read while the offset is uncertain are low confidence. A segment ending later than the host time by more than `futureToleranceSec` is also low confidence, and the Decision_Log records the difference.
### The `sharedTranscripts` block
`agm.example.json` holds a full example. Every number below is a placeholder.
| Key | Meaning |
|---|---|
| `folder` | Absolute path of the shared folder. |
| `pollIntervalSec` | Poll period while a timer runs. Above 0 and at most 5. |
| `partialLineTimeoutSec` | How long an unterminated last line may stay unchanged. |
| `maxLineBytes`, `maxSegmentChars` | Longest line and longest segment text. |
| `maxBytesPerPoll`, `maxSegmentsPerMinute`, `maxFileBytes` | Read limits per log and per instance. |
| `malformedThreshold` | `{ count, periodSec }` for the malformed-line alert. |
| `stalenessSec` | See below. |
| `futureToleranceSec`, `clockSamples`, `writeLatencySec`, `maxPlausibleOffsetSec` | Clock settings. |
| `settleSec` | How long a decision window stays open for late segments. A segment whose `start` falls in a window that has closed is recorded as late and used for no decision. Segments inside the open window are ordered by `start`. |
| `maxTranscriptAgeSec` | If a checkpoint is lost, the AGM processes only segments newer than the last AGM action for the instance and sends no clue from segments older than this. |
| `logRetentionDays` | Transcript_Log retention, used for the retention alert. |
**`stalenessSec` must be longer than the longest silence you expect in a game.** While a timer runs, if no valid segment arrives for a room within this time, the AGM alerts the Operator that the transcript is stale, and writes `transcript_stale` to the Decision_Log. If it is too short, quiet teams cause false alerts. While a room is stale, the AGM carries on from frames and the other inputs, and counts the missing text as no evidence that the team asked for help. The next valid segment writes `transcript_recovered` and clears the alert.
Alerts use the same path as other Operator alerts: an `agm_alert` row in the Decision_Log, an error log line, and the webhook at `alertWebhookUrl` if set. The webhook carries the alert kind, instance number and time only.
### Pilot-room calibration
Do this in the pilot room before the first live game.
1. Set up the Room_Device and the folder mount. Check `agm.json` loads with no `sharedTranscripts` or `transcript` errors.
2. Set the device and AGM host clocks from the same NTP source. Say a short phrase and compare the `end` in the log with the host time. Put the difference in `clockOffsetSec`, or leave it out and watch that the estimate settles near the real difference.
3. Rotate the log by hand while a test game is running. Check that no line is lost and none is processed twice.
4. Stop the device for longer than `stalenessSec`. Check that the stale alert appears, then clears when the device restarts.
5. Run a game with the intro, an audio clue and the background music playing. Check in `npm run agm:log` that those segments are labelled excluded and that player speech is not.
6. Set `stalenessSec` above the longest silence seen, with a margin. Repeat the checks after any change of device, folder or clock arrangement.
## Game audio and the Track_List
Music, the intro video and audio clues played in the room are picked up by the microphone. The AGM must not mistake them for the team speaking. Settings are per game, under `games.<gameKey>` in `agm.json`, and an instance selects one with `gameKey`. A game with an invalid audio block refuses every instance that names it. Exclusion is on by default. With `enabled: false`, every valid segment is treated as player speech, no window, track or device tag exclusion applies, and each Decision_Log entry records that exclusion was disabled.
### How a segment is classified
Each segment is classified as player speech, an Excluded_Segment or a Low_Confidence_Segment, using these sources:
1. A device tag: `is_playback: true`, or a `channel` in `playbackChannels`, means game audio. `is_playback: false` means player speech. If a tag disagrees with the window or track result, the segment is low confidence.
2. A Playback_Window: the AGM opens one when the intro starts (length from the track's `durationSec` if `introMedia` is listed, otherwise `introDefaultSec`) and when an `audioclue` event is seen for an instance, whether sent by the AGM or by a human gm (length from the track's `durationSec`, otherwise `clipDefaultSec`). A segment overlapping a window by at least `minOverlapFraction` of its own duration is excluded. A smaller, non-zero overlap is low confidence.
3. A track match: see below.
4. Anything the AGM cannot decide, such as an uncertain clock, is low confidence.
The `backgroundTrack` keeps a background window open while the instance state in `backgroundStates` applies. Overlap with that window alone never excludes a segment or makes it low confidence. It only names the matched window when the text matches the track or a device tag says game audio.
Excluded segments are not used for hint detection, progress inference or the transcript sent to a model. Low-confidence segments cause no clue and no tick on their own. Every excluded segment gets a Decision_Log entry with the reason (playback window, track match or device tag), the start and end, the track title when known, and the window. The text stored follows the redaction and retention settings.
### Playback_Allowance
The window is shifted and lengthened to allow for real playback delays:
| Key | Meaning |
|---|---|
| `latencySec` | Delay after the event time before playback is expected to start. |
| `extraSec` | Time added after the nominal end. |
| `clipDefaultSec` | Length for an audio clue not in the Track_List. |
| `introDefaultSec` | Length for the intro when not in the Track_List. |
Measure these in the pilot room. Start with a short latency, such as 1 s, and an extra period of a few seconds, then watch the excluded segments around a played clip. Too small a value lets the tail of a clip through as player speech. Too large a value excludes real speech.
### Track_List
`games.<gameKey>.tracks` is an array. Each entry:
| Key | Required | Meaning |
|---|---|---|
| `path` | yes | The media path, the same as the game's `introMedia`, `backgroundTrack` or an `audioclue` path. |
| `title` | yes | A name for the Decision_Log. |
| `durationSec` | yes | Duration in seconds, above 0. |
| `lyrics` | no | The lyrics or script text, up to 20000 characters. |
An entry that lacks a path, title or duration, has a bad type, or has over-long lyrics is dropped. Startup reports a configuration error that names the game and entry number, and the other entries load.
When `lyrics` is set, the AGM compares each segment with it. Case, punctuation and spacing are ignored. The matching is done on the AGM host. **No lyrics or script text is sent to a model provider, including a cloud model.**
| Key (`games.<gameKey>.trackMatch`) | Meaning |
|---|---|
| `threshold` | Similarity from 0 to 1 at or above which a segment counts as a match. Above `lowerThreshold`, at most 1. |
| `lowerThreshold` | A similarity from this value up to the threshold is a partial match, and the segment is low confidence. At least 0, below `threshold`. |
| `minWords` | Fewest words a segment needs to count as a match. An integer of 1 or more. A short segment such as "oh no" cannot match by chance. |
| `adjacencyGapSec` | Neighbouring segments within this gap that continue the same lyrics are also excluded. |
A matching segment is excluded whether or not a window is open, unless a device tag says it is player speech (then it is low confidence). A match with no open window is logged as playback detected without known timing. Start with a threshold of about 0.8, a lower threshold of about 0.6 and `minWords` of 4, then adjust from the pilot room's results. A higher threshold misses more garbled playback. A lower one risks excluding players who read the lyrics aloud.
**The Controller is responsible for holding the rights to store lyrics or script text in configuration.** Store only text you have the right to keep, or leave `lyrics` out and rely on windows and device tags. `agm/config/agm.json` stays untracked and must not be committed. Keep it out of source control, backups that leave the venue, and any shared location.
### Audio clues and echo
After an `audioclue` is sent, by the AGM or a human gm, the AGM keeps it as a recent audio clue for `echo.recentClueSec`. During that time, player speech that repeats or paraphrases the clue text (compared with the same fuzzy matching, using the Track_List or clue library text), or reacts to it within `echo.reactionWindowSec`, is not treated as a new hint request, and is not read as evidence that a puzzle is done. This applies when nothing else supports it. A direct request for help in other words, an exceeded stall time or a frame-based assessment is still evaluated as usual. If the AGM cannot tell whether a segment is a reaction, it is low confidence. Each suppression is logged with the time, instance, clue path and reason. An audio clue sent by the AGM counts towards the minimum clue gap and hint stage tracking in the same way as a text clue.
## Gesture guide
**Status.** The modules in `agm/src/gesture` exist and are tested. Wiring them into `agm/index.js` (starting the pipeline per instance, routing Hint_Requests into the engine) is completed by task 23.4. Until then, setting `gesture.enabled` does nothing at run time. **Known deployment gap:** the AGM image (`agm/Dockerfile`) is distroless and includes a static `ffmpeg` (used by the gesture frame source to read the RTSP camera) but not `whisper-cli`, which the default transcriber needs. Resolve this (build an image that includes it, or run the AGM on a host that has it) before using the AGM with real audio.
### What the gesture pipeline does
The Head_Touch_Gesture is a hand held at the head. The pipeline samples the camera at `frameRate`, runs a pose estimator that must be local (`gesture.poseEstimator`, for example `onnx-local`), counts how many people are visible and how many have a hand at the head, and releases each frame and its keypoints straight away. It stores nothing and sends nothing off the venue's hardware. It identifies nobody: it counts people and head positions and keeps no face or body template. When a majority holds the gesture long enough, it makes a Hint_Request that goes through the normal clue rules (clue gap, pause, gating), and a `gesture_request` row is written to the Decision_Log with counts and timings only.
### Teaching the gesture to teams
Tell teams in the briefing, and on the room signage, to place one hand flat on their head, and hold it for about a second, when they want a hint. Ask most of the team to do it together. A single player cannot trigger a hint unless the team is small (see `expectedTeamSize`). After a hint, the gesture is ignored for `cooldownSec`, and the hand must come down before the next gesture counts. Tell players the camera notices the gesture on the room's own equipment and that nobody is identified (see the gesture statements in the Privacy_Notice section).
### Thresholds
Set these under `gesture` in `agm.json`. A room can override any of them under `instances[n].gesture`. Startup refuses to start the gesture pipeline for an instance whose values are out of range, names the field, and lets the instance continue without gestures.
| Key | Range and default | Raising it | Lowering it |
|---|---|---|---|
| `frameRate` | Frames per second, 2 to 5. Example 3. | Reacts faster and costs more CPU. | Saves CPU, but short holds are easier to miss. |
| `majorityFraction` | At least 0 and below 1. Default 0.5. | The share of the team at the head must be strictly above this fraction. A higher value needs more of the team. | A lower value lets a smaller part of the team trigger a hint. |
| `holdSec` | Positive. Default 1. | Players must hold longer. Fewer accidental triggers, more missed attempts. | Quicker response, more false triggers from people scratching their heads. |
| `windowSec` | Positive and not below `holdSec`. Example 3. | Players get longer to line up the gesture. | A short window needs the team to move together. |
| `minVisiblePeople` | Positive integer. Default 2. | Needs more people in view before any gesture counts. | At 1, a single visible person can trigger a hint. |
| `keypointConfidence` | 0 to 1. Example 0.5. | Ignores uncertain keypoints. Fewer false detections, more people dropped from the count. | Accepts poor detections. More false detections. |
| `headProximity` | Positive. Example 0.6. | The wrist may be further from the head (measured in head sizes). More detections, more false ones. | The hand must be closer to the head. |
| `cooldownSec` | Not below 0. Example 120. | Longer quiet period after a gesture. | A repeat gesture can trigger a hint sooner. |
| `minGapSec` | Positive and shorter than `minClueGapSec`. Example 60. | A gesture must wait longer after the last clue. | A gesture can bring a clue sooner after the last one. |
| `deferralExpirySec` | Positive. Example 30. | A gesture made too soon after a clue is held, and sent once the gap allows, for this long. A higher value holds it for longer. | A lower value drops the held request sooner. |
| `expectedTeamSize` | Optional positive integer. | The majority is measured against the larger of the people detected and this number, so a high value stops a few visible players from triggering a hint when others are out of view. | A low value, or none, relies on the people the camera sees. |
`sourceTimeoutSec` (default 30) sets how long the camera may be silent before the source is treated as stalled. `frameWidth` (default 640) is the width the frame is scaled to for pose estimation.
`expectedTeamSize` can come from three places. The booking value (set with `agm:booking`, below) wins, then the game, then the instance setting.
### Pilot tuning procedure
1. Start with the example values in `agm.example.json`. Keep `gesture.enabled` false for the other rooms.
2. Run pilot games with real teams of different sizes. Ask the staff to note each time a team makes the gesture, and each time a hint appears that nobody asked for.
3. Print the rows with `npm run agm:log -- --instance 0 --since 2h` and look at the `gesture_request` rows. Each has the number of people detected, the number at the head and the outcome (sent, deferred, paused, blocked or coalesced).
4. If teams make the gesture and no `gesture_request` row appears, lower `holdSec` or `majorityFraction`, or raise `headProximity` or `windowSec`. Check `minVisiblePeople` and `keypointConfidence`, and the camera view of the team.
5. If rows appear that nobody asked for, raise `holdSec`, `majorityFraction`, `keypointConfidence`, or lower `headProximity`.
6. If rows show `deferred` often, teams are asking soon after a clue. Compare `minGapSec` and `deferralExpirySec` with `minClueGapSec`.
7. Change one value at a time. Repeat after any change of camera position, lighting or pose model.
### The `agm:booking` command
Records the number of players booked for an instance, so the majority is measured against the real team size. It stores one integer per instance in `config/agm.db`, with no names and no booking reference.
- `npm run agm:booking -- --instance 0 --team-size 6` sets the size.
- `npm run agm:booking -- --instance 0 --show` prints it.
- `npm run agm:booking -- --instance 0 --clear` removes it.
Give exactly one of `--team-size`, `--show` and `--clear`. `--db <path>` or `AGM_DB` names another database file. Clear or update it between groups.
## Calibration guide
**Status.** The modules in `agm/src/region` and `agm/src/calibration` exist and are tested. Starting the Calibration_Tool and wiring regions into `agm/index.js` and the request builder is completed by task 23.4. The two operator commands below already work against stored calibrations. The image includes `ffmpeg`, so snapshots work in Docker.
Region_Vision sends small crops of the puzzle areas (Region_Crops) to the model instead of the whole Frame. A Calibration describes those areas for one camera in one room.
### Operators and the Calibration_Tool
The tool is a small web page served by the AGM. It is off unless `calibrationTool.enabled` is true.
| Key | Meaning |
|---|---|
| `bind` | Address to listen on. Default `127.0.0.1`. Must be loopback or a private LAN address. |
| `port` | Port. Example 3103. |
| `dir` | Where Calibrations are kept. Default `config/agm-calibrations`. |
| `allowedHosts` | Host header values the tool accepts, for example `["127.0.0.1:3103"]`. At least one is required. Requests with any other `Host` get 403, which blocks DNS rebinding. |
| `operatorsFile` | Path to the untracked operators file. At least one operator is required or the tool will not start. |
Requests from a non-local address get 403. Login is by operator name and token. A session lasts 2 hours, uses an `HttpOnly`, `SameSite=Strict` cookie and a CSRF token, and login is limited to 5 attempts a minute per address.
**Creating operators.** The operators file is JSON: an array (or `{ "operators": [...] }`) of `{ "name", "salt", "scryptHash" }` records, with hex strings. Tokens are never stored. There is no CLI for this. Generate a record from the `agm/` directory with `hashToken` from `src/calibration/operators.js`:
```
node --input-type=module -e "import { hashToken } from './src/calibration/operators.js'; console.log(JSON.stringify({ name: 'alex', ...(await hashToken(process.argv[1])) }))" 'a-long-random-token'
```
Add the printed record to the file, give the token to the person in private, and keep the file out of source control. To remove an operator, delete the record and restart the AGM.
**TLS.** The tool serves plain HTTP only. It shows live pictures of the room, so keep it on loopback and reach it through an SSH tunnel (`ssh -L 3103:127.0.0.1:3103 host`, then open `http://127.0.0.1:3103`), or put a TLS reverse proxy in front and add the proxy's public host name to `allowedHosts`. Do not expose it beyond the venue network.
### Making a Calibration
1. With nobody in the room, open the tool, log in, choose the instance and take a snapshot.
2. Draw one Region (a rectangle or a polygon) around each puzzle area the game needs, and link it to its Tick_Item. Name the Region_States (for example `open` and `closed`) and set the initial state. Regions must not overlap beyond `regionVision.overlapAllowance`, and must be at least `minRegionSize` of the frame.
3. Capture a Reference_Image for each Region_State with **no people in view**. The tool refuses a reference that overlaps a detected person above `occlusion.personOverlapFraction`.
4. Mark a Drift_Reference_Area on something that does not change during play (a fixed shelf, door frame or wall feature, not a puzzle, prop or a place where people stand), and capture its drift reference.
5. Press Validate, fix what it reports, then Save. Saving makes a new version and keeps the earlier ones.
Check a saved Calibration from the command line, with no tool needed:
`npm run agm:calibration:check -- --instance 0` (options `--camera <id>`, `--dir <path>`, `--games <path>`, `--config-dir <path>`). It prints the problems found. Exit code 0 means valid, 1 a usage or load error or no Calibration, 2 means the Calibration has issues.
### Multiple cameras (tiled picture)
A room can have more than one camera, so one puzzle can be seen from several angles. Add `cameras` to the instance in `agm.json`:
```
"cameras": ["rtsp://cam-a/stream", "rtsp://cam-b/stream", "rtsp://cam-c/stream"],
"tileWidth": 1280,
"tileHeight": 720
```
- Each sample grabs one Frame from every camera, scales it to fit a `tileWidth` x `tileHeight` tile (padding with black, never stretching) and joins the tiles left to right, in the order listed, as one JPEG. Three cameras at the defaults give a 3840 x 720 picture.
- Everything downstream (frame store, Calibration_Tool snapshots, Region_Vision, the model request) sees that one picture, so there is one Calibration for the instance. Draw Regions on the tiled picture.
- **Keep the order and the tile size fixed.** Moving a camera in the list, adding or removing one, or changing `tileWidth` or `tileHeight` moves every Region. Recalibrate after any of these.
- **Several Regions for one puzzle.** Draw one Region in each tile that shows the puzzle and link each to the same Tick_Item. Validation allows this. Each Region is judged on its own, and the item is ticked when any one of them is confirmed. The angles do not have to agree, so a Region in a tile that sees the puzzle badly can tick it wrongly. Check tick-offs the first few games. `regionVision.maxCrops` limits the crops per request, so raise it if you mark one puzzle several times.
- **A camera that fails** leaves a black tile. The AGM writes one warning to stderr when it fails and one when it returns. Regions in a black tile cannot confirm anything. If every camera fails, the capture fails and the usual camera alert applies (six failures in a row). Watch stderr: the camera alert alone will not tell you that one camera is down.
- **Drift monitoring** uses one Drift_Reference_Area, so it watches one tile only. Put it on the camera most likely to be knocked, or recalibrate on a schedule.
- **Gesture and audio** keep using `rtspUrl` (one camera). Choose the camera that sees the whole team best. The head-touch majority is not computed across tiles, because a person seen in several tiles would be counted several times.
- Frames are taken from each camera one after another within a few seconds, not at the same instant.
- If `rtspUrl` and `cameras` differ, `rtspUrl` is used for gesture and audio only.
### Recalibrate after a change
Recalibrate whenever the camera is moved, bumped or replaced, or the lighting changes (new bulbs, blinds, time of day). Drift monitoring compares the live Drift_Reference_Area with its reference. When shift, correlation, brightness or sharpness passes the `regionVision.drift` limits for `confirmSamples` samples in a row, the AGM raises an alert and stops using regions. Saving a new Calibration clears the alert. If the alert is wrong, for example after a one-off change you have checked, use **Override drift alert** in the tool. The override is logged against the operator's name. A Calibration older than `regionVision.staleCalibrationDays` raises a stale-calibration alert.
### Where files are kept and when they expire
Under `calibrationTool.dir`: `<instance>/<camera>/index.json`, one `vNNNN.json` per version, and a `vNNNN/` directory with the Reference_Images. Saves are atomic, so a failed save leaves the earlier versions as they were. This folder holds pictures of the room, so keep it untracked, access-controlled and out of backups that leave the venue. The active version is kept. Reference_Images of a superseded version are deleted once `frameRetentionSec` has passed since it was superseded, and the Calibration file is marked as expired. The AGM's periodic sweep does this, and `agm:erase` removes the Region_Crops stored with a session.
### `whenUnavailable`
`regionVision.whenUnavailable` decides what happens when regions cannot be used (no Calibration, a stale one, a missing required Tick_Item, or drift). The default `full-frames` falls back to sending the whole Frame, and needs the full-frame statement in the Privacy_Notice. Once calibration is complete and checked, **set it to `no-frames`**: the AGM then sends no picture at all while regions are unavailable and relies on text and the other inputs, so the privacy position is the one you documented. Return to `full-frames` only if your DPIA covers it.
## Setup

Requirements: Node.js, `ffmpeg` on the path (frame sampling from the RTSP camera), and for the default transcriber a `whisper.cpp` binary (`whisper-cli`) with a model file.

1. Install dependencies for the AGM only: `cd agm && npm install`. The server image does not need these.
2. Copy `agm/config/agm.example.json` to `agm/config/agm.json` and edit it. The example values are placeholders, not decisions. `agm.json` is untracked.
3. Set the shared secret (see Environment variables). The server must have the same `AGM_SHARED_SECRET`, or it rejects the AGM.
4. In `config/games.json` set `"agmEnabled": true` on each instance where the AGM may act. The server drops AGM events for any other instance.
5. Add one entry per room under `instances` in `agm.json`, with `enabled: true` only when ready (see Pilot game and overlay).
6. Run `npm run agm` from the repository root.

The AGM never opens `copperfield.db`. It writes its own `config/agm.db` and, when frames are kept, `config/agm-frames/`. Both are untracked.

## npm scripts (repository root)

| Script | Command | Purpose |
|---|---|---|
| `npm run agm` | `node agm/index.js` | Run the AGM (entry point not yet written). |
| `npm run agm:test` | `node --test agm/test/` | Run the AGM tests. |
| `npm run agm:log` | `node agm/src/logCli.js` | Print the Decision_Log. |
| `npm run agm:sessions` | `node agm/src/sessionsCli.js` | List sessions. |
| `npm run agm:erase` | `node agm/src/eraseCli.js` | Erase one session. |

### Operator CLIs

All three read `config/agm.db` unless `--db <path>` or the `AGM_DB` environment variable names another file.

- `npm run agm:log -- --instance 0 --since 2h` prints the Decision_Log entries for an instance, oldest first. `--instance` is required. `--since` takes a number with `s`, `m`, `h` or `d`.
- `npm run agm:sessions -- --instance 0 --since 2h` lists sessions for an instance, with the session id you need for erasure.
- `npm run agm:erase -- --session <uuid>` deletes the frames, buffered transcript segments and Decision_Log rows for that session and records the erasure. It refuses while the session is still open (`session_active`). A failed step is reported and the request stays open, and it is retried at startup. `--frames <dir>` overrides the frame directory.

## Configuration

Settings come from `agm/config/agm.json` merged with environment variables. Environment wins. The schema is strict: an unknown key at any level is a startup error, and no key can enable recognising or identifying people. Every problem is reported with the name of the failing field, for example `privacy.noTraining: must be true`.

### Modes

| Key | Values | Default | Meaning |
|---|---|---|---|
| `mode` | `cloud`, `local` | `cloud` | `cloud`: model calls go to a remote service and need a `privacy` declaration. `local`: calls go to a model on loopback or the LAN, restricted by `localHostAllowlist`. |
| `decisionMode` | `vision`, `text-only` | `vision` | `text-only`: no frames reach any model. Works with either `mode`. |
| `textOnly.frameCapture` | `skip` | `skip` | In text-only mode no frames are captured. |

### General keys

| Key | Meaning |
|---|---|
| `serverUrl` | Copperfield server URL. Required. |
| `minClueGapSec` | Minimum seconds between clues for an instance. |
| `defaultStallSec` | Seconds without progress before a hint is considered, unless a puzzle sets `stallSeconds`. |
| `frameIntervalSec` | Seconds between sampled frames. |
| `frameRetentionSec` | How long stored frames are kept. |
| `faceBlur` | Blur faces locally before any frame is stored or sent. Recommended. |
| `selection` | `maxFrames`, `maxTranscriptSec`, `everyNthFrame`: what goes into each model request. |
| `transcriber` | `{ kind, options }`. Only local kinds are accepted. `whisper-local` takes `model`, `binary` (default `whisper-cli`), `args`. |
| `cloudModel` | `{ kind, options, timeoutMs }`. Kind `cloud-openai-compatible`. Used when `mode` is `cloud`. |
| `localModel` | `{ kind, endpoint, model, timeoutMs }`. Kind `local-openai-compatible`. Used when `mode` is `local`. |
| `localHostAllowlist` | Hosts or addresses the local model client may contact. Requests and redirects to any other host are blocked. |
| `operatorViewPort`, `alertWebhookUrl` | Optional. The webhook payload carries the instance number and time only. |

### Governance (required before an instance is enabled)

An instance does not start unless the Controller's data protection assessments are recorded. Set a global `governance` block, and override it per instance if needed:

```json
"governance": { "dpiaRef": "DPIA-2025-01", "dpiaDate": "2025-01-15", "liaRef": "LIA-2025-01", "liaDate": "2025-01-15" }
```

References must be non-blank. Dates must be real `YYYY-MM-DD` dates, today or earlier. An instance with an incomplete block is refused and the refusal is written to the Decision_Log.

### Retention

| Key | Meaning |
|---|---|
| `logRetentionDays` | How long Decision_Log rows are kept. |
| `transcriptRetentionDays` | How long the transcript text inside a row is kept. Must not exceed `logRetentionDays`. Both are required and non-negative. |

A sweep runs at startup and every minute. When transcript retention ends, the `transcript` field is cleared and the rest of the row stays until `logRetentionDays`. A frame that a retained Decision_Log row refers to is kept until that row expires, so frames can be kept longer than `frameRetentionSec`.

### Redaction

`redaction.enabled` defaults to `true`. Transcript text is redacted on arrival, again before each model request and again before each Decision_Log write. Email addresses, UK phone numbers, postcodes and addresses are replaced with placeholders such as `[EMAIL]` and `[PHONE]`. `redaction.names` lists names to replace with `[NAME]`. `redaction.extraPatterns` adds your own regular expressions. A pattern that does not compile, or a name that equals a placeholder word, is a startup error. Redaction is pattern based and does not remove all personal data.

### Cloud privacy declaration

Used only when `mode` is `cloud`. The block records the Controller's declaration about the provider. The AGM does not verify the provider's terms. All fields are required and the AGM refuses to start the instance otherwise:

| Key | Requirement |
|---|---|
| `privacy.providerName` | Non-blank. |
| `privacy.region` | Provider processing region as a country code (`GB`, `IE`, `US`, ...). UK and EEA are not restricted. Anything else, or a malformed code, is a restricted region. |
| `privacy.providerRetentionDays`, `privacy.maxProviderRetentionDays` | Provider retention must be 0 or at most the maximum you allow. |
| `privacy.processorStatus` | Must be `processor`. |
| `privacy.dpaRef` | Reference to the signed data processing agreement. Non-blank. |
| `privacy.noTraining` | Must be `true`: the provider must not train on your data. |
| `privacy.transferMechanism`, `privacy.transferRef` | Required when the region is restricted. |

In Local_Mode the `privacy` and transfer fields are not read.

### Local mode

`localModel.endpoint` must be a URL whose host is in `localHostAllowlist` and is a loopback or private LAN address. Link-local addresses are refused. The client does not follow a redirect to a host outside the allowlist. A blocked request is written to the Decision_Log as `blocked_request` and no clue or tick follows it.

### Instances

Each entry in `instances`:

| Key | Meaning |
|---|---|
| `instanceId` | Server instance id. Required, unique. The AGM computes the server array index itself. |
| `enabled` | Default `false`. When `true`, `rtspUrl` is required. |
| `rtspUrl`, `audioUrl` | Camera stream. `audioUrl` may equal `rtspUrl`. |
| `cameras`, `tileWidth`, `tileHeight` | Optional. Several camera streams captured as one tiled picture. See Multiple cameras in the Calibration guide. `rtspUrl` is still required. Default tile size is 1280 x 720. |
| `governance` | Optional override of the global block. |
| `puzzles`, `audioVersions` | The overlay (below). |
| `gameKey` | Key into `games` for the audio exclusion and the Track_List. |
| `transcript` | Shared-folder transcript mapping (`room`, `log`, `rotatedGlob`, `clockOffsetSec`). Documented in Shared-folder transcripts. |

The `sharedTranscripts` and `games` blocks are in `agm.example.json` and are documented in Shared-folder transcripts and Game audio and the Track_List.

## Environment variables

| Variable | Meaning |
|---|---|
| `AGM_SHARED_SECRET` | Required. Must equal the server's `AGM_SHARED_SECRET`. If the server has none, it rejects the AGM. |
| `CLOUD_MODEL_API_KEY` | API key for the cloud model. |
| `LOCAL_MODEL_API_KEY` | API key for the local model, if it needs one. |
| `AGM_DB` | Database path used by the operator CLIs. |

The three secrets may instead be put in the untracked `agm/config/secrets.json` as `{ "AGM_SHARED_SECRET": "...", ... }`. Keep secrets out of `public/`, source control and logs.

Settings that override `agm.json`: `AGM_SERVER_URL`, `AGM_MIN_CLUE_GAP_SEC`, `AGM_DEFAULT_STALL_SEC`, `AGM_FRAME_INTERVAL_SEC`, `AGM_FRAME_RETENTION_SEC`, `AGM_LOG_RETENTION_DAYS`, `AGM_TRANSCRIPT_RETENTION_DAYS`, `AGM_FACE_BLUR`, `AGM_MODE`, `AGM_DECISION_MODE`, `AGM_TEXT_ONLY_FRAME_CAPTURE`, `AGM_REDACTION_ENABLED`, `AGM_OPERATOR_VIEW_PORT`, `AGM_ALERT_WEBHOOK_URL`.

## Pilot game and overlay

The pilot game is **An Hour to Kill** (game 0, instance id 0, array index 0, 15 tick items, no `audioclues`). Its clues are in `config/games.json`. The shapes found in the real file are recorded in `agm/config/GAMES_SHAPE.md`. Re-run `node agm/scripts/inspect-games.js` after editing `games.json`. It exits non-zero on any mismatch.

`games.json` has no mapping from a puzzle to its clues, so the AGM reads that mapping from an **overlay** kept in its own config. `agm/config/pilot.example.json` is a draft overlay for the pilot. Copy its `instances[0]` entry (`puzzles`, `audioVersions`, `gameKey`) into the matching entry in `agm.json` and add `rtspUrl`, governance and transcript settings.

```json
"puzzles": {
    "Open trunk": {
        "stages": [
            { "category": "Trunk", "text": "There is a padlock on Ruby's trunk. Have you found the key yet?" },
            { "category": "Trunk", "text": "You've missed a key in the box below the mirror" }
        ],
        "stallSeconds": 420,
        "evidenceKeywords": []
    }
},
"audioVersions": { "<clue text>": "media/<game>/audioclues/4.mp3" }
```

- The key under `puzzles` is a tick item name from the game's `tickItems`.
- `stages` is ordered: nudge, stronger hint, solution. Each `category` and `text` must match the game's `clues` exactly. The AGM sends the library text unchanged, with `\n` turned into `<br>` as `gm.html` does.
- When the stages for a puzzle run out, the AGM falls back to the next unsent `General` clue, then sends nothing.
- `stallSeconds` is optional and overrides `defaultStallSec` for that puzzle.
- `audioVersions` maps a clue text to an audio path. The path must exist in the game's `audioclues`, and is used instead of the text when it has not been sent already. The pilot has no audio clues, so it is empty.
- If an overlay reference is not found verbatim in the library, the instance is not enabled.
- The puzzle-to-tick-item mapping in `pilot.example.json` is a draft inferred from category names. The room owner must confirm it. `Open bottom drawer`, `Open key drawer` and `Find next husband` have no matching clue category.

## Server settings the AGM relies on

- The server authenticates the AGM by the socket handshake (`auth.role: "agm"` with the shared secret). With no `AGM_SHARED_SECRET` on the server, AGM connections are rejected.
- The AGM can only send `gm`, `clue`, `audioclue` and `tickitem`. It cannot start, finish, reset or change the clock of a game.
- A human gm can pause the AI per instance from `gm.html`. The server then drops AGM events at once.
- A tick-off is sent only while the game is running, for a known item, and only if it changes the item's value.
