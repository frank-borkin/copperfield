# Requirements Document

## Introduction

The Automated Games Master (AGM) replaces the routine work of a human games master in the Copperfield escape room application. The AGM captures CCTV frames from a room every 5 seconds, transcribes room audio locally, tracks puzzle progress, and sends clues, audio clues and tick-offs to the team through the existing socket.io events (`clue`, `audioclue`, `tickitem`) that gm.html already uses. The AGM acts autonomously. A human still watches the room for physical safety and can pause the AGM at any time.

The first release is a live pilot in one room, probably "An Hour to Kill" (not yet confirmed). There is no shadow mode. Audio transcription runs locally. Only selected frames or text are sent to a cloud model. The AGM does not detect safety incidents.

The operator of the AGM is a UK business and the data controller under UK GDPR and the Data Protection Act 2018. Players include children. Requirements 13 to 19 cover data protection. Requirements 23 to 25 cover room-local transcription through a shared folder of text logs, and Requirements 26 to 28 cover exclusion of game-supplied audio from player speech. The hybrid Cloud_Mode is the default. Requirements 20 to 22 define an optional Local_Mode in which no frames or text leave the venue, and an optional Text_Only_Mode for hardware that cannot run a vision model. Where a requirement in Requirements 13 to 19 names the Cloud_Model, it applies only in Cloud_Mode unless stated otherwise.

Requirements 29 to 33 add a second way for a team to ask for a clue: a Head_Touch_Gesture, recognised by a local Gesture_Pipeline that samples the Frame_Source at a higher rate than the 5-second Frame cadence and runs entirely on venue hardware. Requirements 34 to 40 add per-instance camera calibration, in which named Regions mark where each lock, prop or Tick_Item location sits in the fixed camera view. The AGM uses Regions to detect changes locally, to send Region_Crops instead of full Frames by default, and to detect camera drift.

## Glossary

- **AGM**: The Automated Games Master, a separate process or module that connects to the Copperfield_Server as a socket.io client with gm name "AI".
- **Copperfield_Server**: The existing Node.js application in index.js that holds per-instance state and handles socket.io events.
- **Instance**: A single running room session of a game, identified by an instance id.
- **Game_Config**: The entry in config/games.json for a game, containing tickItems, categorised clues, timeline and gameLength.
- **Clue_Library**: The set of authored clues in Game_Config for the game. Audio clues use the same authored library.
- **Tick_Item**: A named puzzle milestone in Game_Config tickItems.
- **Frame_Source**: The RTSP camera stream of a room, sampled with ffmpeg.
- **Frame**: A single still image captured from the Frame_Source.
- **Transcriber**: The local speech-to-text component that converts room audio to text.
- **Cloud_Model**: A remote multimodal or language model that receives selected Frames or text and returns an assessment.
- **Provider**: A pluggable implementation of the Transcriber or the Cloud_Model behind a common interface.
- **Pause_Switch**: The human-operated control that stops the AGM from sending actions to an Instance.
- **Decision_Log**: The persistent record of what the AGM saw, heard and decided.
- **Stall_Threshold**: The elapsed time since the last Tick_Item beyond which the AGM considers the team stalled, derived from getAverageTickTimes in db.js.
- **Hint_Stage**: The escalation level of a hint for a puzzle: nudge, then stronger hint, then solution.
- **Minimum_Clue_Gap**: The configured minimum time between two clues sent to the same Instance.
- **Operator**: The human who watches the room for physical safety and can pause or override the AGM.
- **Controller**: The UK business operating the AGM, acting as data controller under UK GDPR and the Data Protection Act 2018.
- **UK_GDPR**: The UK General Data Protection Regulation together with the Data Protection Act 2018.
- **DPIA**: A Data Protection Impact Assessment produced by the Controller under UK_GDPR Article 35.
- **LIA**: A Legitimate Interests Assessment produced by the Controller.
- **DPIA_Checklist**: The template and checklist in the AGM README that guides the Controller through the DPIA and LIA, including the Article 22 assessment.
- **Privacy_Notice**: The Controller's written notice to players and parents describing AGM data processing.
- **Room_Signage**: The notice displayed in or at the entrance of a room that describes AGM data processing.
- **Personal_Data_Redactor**: The AGM component that replaces obvious personal identifiers in transcript text with placeholders.
- **Obvious_Personal_Identifier**: A string in transcript text matching a configured pattern for an email address, telephone number, postal code or full postal address, or a name from a configured list.
- **Transcript_Retention_Period**: The configured retention period for transcript text in the Decision_Log, separate from the retention period of other Decision_Log fields.
- **Session**: A single play of a game in an Instance, identified by a game session id.
- **Privacy_Declaration**: The set of AGM configuration fields recording the Provider region, retention, processor status, DPA reference and no-training status of a Cloud_Model provider.
- **DPA**: A data processing agreement between the Controller and a Cloud_Model provider under UK_GDPR Article 28.
- **Transfer_Mechanism**: The lawful basis for a restricted transfer of personal data outside the UK, such as the UK-US data bridge or the UK Addendum to the EU standard contractual clauses.
- **Restricted_Region**: Any Provider region outside the UK and the European Economic Area.
- **Cloud_Mode**: The default AGM operating mode in which the Cloud_Model is a remote service.
- **Local_Mode**: The optional AGM operating mode in which a Local_Model replaces the Cloud_Model.
- **Local_Model**: A model Provider reached through a local OpenAI-compatible endpoint (for example Ollama or llama.cpp) serving a text-only or vision-language model.
- **Local_Host_Allowlist**: The configured list of loopback and LAN hosts to which the AGM may send model requests in Local_Mode.
- **Text_Only_Mode**: A decision mode in which vision is disabled and decisions use only transcript text and tick state.
- **Biometric_Identification**: Recognition, matching or identification of a natural person from facial or other physical characteristics.
- **Room_Device**: A device in or at a room that transcribes room audio locally and writes Transcript_Logs to the Shared_Transcript_Folder.
- **Shared_Transcript_Folder**: The configured folder, shared between Room_Devices and the AGM host, that holds Transcript_Logs. The AGM has read-only access to the folder.
- **Transcript_Log**: A file in the Shared_Transcript_Folder for one room and Instance, in JSON Lines format, to which a Room_Device appends Transcript_Segments.
- **Transcript_Segment**: One JSON object on one line of a Transcript_Log, with the fields `start` and `end` (ISO 8601 UTC timestamps), `text` (string), and the optional fields `confidence` (number from 0 to 1), `speaker` (string), `channel` (string) and `is_playback` (boolean).
- **Malformed_Line**: A line of a Transcript_Log that is not valid JSON, is not a JSON object, lacks a required field, has a field of the wrong type, has `end` earlier than `start`, or exceeds the configured maximum line size.
- **Ingest_Checkpoint**: The persistent record, per Transcript_Log, of the file identity and byte offset up to which the AGM has processed complete lines, together with the identifiers of Transcript_Segments already processed.
- **Clock_Offset**: The estimated difference between the clock of a Room_Device and the clock of the AGM host, plus any configured fixed offset for that room.
- **Staleness_Threshold**: The configured elapsed time without new Transcript_Segments from a room, while the Instance timer is running, beyond which the AGM raises a staleness alert.
- **Game_Audio**: Audio produced by the game rather than by players, including background music (with or without lyrics), intro video speech and audio clues.
- **Playback_Window**: A time interval, derived from known Instance state, during which Game_Audio is expected to be audible in the room. An intro or audio clue window is a specific playback of known length. A background window covers a whole game state, so the AGM does not use it alone to classify speech.
- **Decision_Window**: The span of Clock_Offset-adjusted time between two successive evaluations of an Instance by the AGM. A Decision_Window closes after the configured settle time, which allows for Room_Device write latency.
- **Playback_Allowance**: The configured latency before playback starts and extra time after the nominal duration, added to a Playback_Window.
- **Track_List**: The per-game configured list of Game_Audio tracks, each with a media path, a title, a duration and optional lyrics or script text.
- **Excluded_Segment**: A Transcript_Segment that the AGM has classified as Game_Audio and removed from player speech.
- **Recent_Audio_Clue**: An audio clue sent to the Instance by the AGM or by a human gm within the configured recent-clue period.
- **Low_Confidence_Segment**: A Transcript_Segment that the AGM cannot classify as player speech or Game_Audio with sufficient certainty, or whose Clock_Offset is unknown or uncertain.
- **Action_Gate**: The set of checks that the AGM applies before sending any `clue`, `audioclue` or `tickitem`, covering AGM enablement, the Pause_Switch, Hint_Stage tracking, the Minimum_Clue_Gap (or the Gesture_Minimum_Gap for a gesture Hint_Request), Clue_Library-only selection, and the rule that the AGM never re-ticks a Tick_Item that a human gm has un-ticked.
- **Hint_Request**: A request by the team for a clue, from a Request_Source of voice or gesture.
- **Request_Source**: The origin of a Hint_Request, with the values voice (a spoken request in player speech) and gesture (a Head_Touch_Gesture).
- **Gesture_Pipeline**: The local AGM component that samples the Frame_Source at the Gesture_Frame_Rate, runs the Pose_Estimator and recognises the Head_Touch_Gesture.
- **Gesture_Frame_Rate**: The configured sampling rate of the Gesture_Pipeline, from 2 to 5 frames per second.
- **Pose_Estimator**: A local model that detects people in a Gesture_Pipeline frame and returns Pose_Keypoints for each person.
- **Pose_Keypoints**: The body landmark coordinates and confidence values, including head, hand and wrist landmarks, that the Pose_Estimator returns for one person in one frame.
- **Head_Touch_Gesture**: A gesture in which a Gesture_Majority of the people in the room hold a hand at the head at the same time for at least the Gesture_Hold_Duration, taught to teams as a way to request a clue.
- **Gesture_Majority**: The number of people with a hand at the head that is more than the configured majority fraction (default 0.5) of the Effective_Team_Size.
- **Effective_Team_Size**: The larger of the number of people the Pose_Estimator detects in the current frame and the configured Expected_Team_Size, where an Expected_Team_Size is set.
- **Expected_Team_Size**: The optionally configured number of players for a booking or game, used because some players can be hidden or out of frame.
- **Gesture_Hold_Duration**: The configured minimum continuous time (default 1 second) for which a Gesture_Majority must hold the gesture.
- **Gesture_Window**: The configured maximum time (in seconds) within which the Gesture_Hold_Duration must be reached after the first frame in which a hand is at the head for any person.
- **Minimum_Visible_People**: The configured minimum number of people the Pose_Estimator must detect before the AGM evaluates the Head_Touch_Gesture.
- **Gesture_Cooldown**: The configured time after a recognised Head_Touch_Gesture during which the AGM recognises no further Head_Touch_Gesture.
- **Gesture_Release**: A state in which fewer than a Gesture_Majority of people hold a hand at the head.
- **Gesture_Minimum_Gap**: The configured minimum time between the previous clue sent to an Instance and a clue sent in response to a gesture Hint_Request, shorter than the Minimum_Clue_Gap.
- **Deferred_Request**: A gesture Hint_Request that the AGM has logged but not yet acted on because the Gesture_Minimum_Gap has not elapsed.
- **Deferral_Expiry**: The configured time after which a Deferred_Request lapses.
- **Calibration**: The per-instance record, stored in AGM configuration or a calibration file, of the Regions of one camera, with the game, the camera, the capture date and the author.
- **Region**: A named normalised rectangle or polygon in the frame of a camera, optionally mapped to a Tick_Item id from the Clue_Library, with optional expected states and optional Reference_Images.
- **Region_State**: A named expected state of a Region, such as locked, open, in place or removed.
- **Reference_Image**: An image of a Region in a given Region_State, captured during Calibration.
- **Region_Crop**: The part of a Frame inside a Region, with a label naming the Region.
- **Calibration_Tool**: The Operator-facing page or command-line tool that shows a current snapshot from the room camera and lets the Operator draw, name and save Regions and capture Reference_Images.
- **Region_Change**: A difference between a Region in the current Frame and the Reference_Image or the previous Region_State that exceeds the configured change threshold.
- **Region_Occlusion**: A condition in which a person overlaps a Region, or the Region changes towards skin or body colours by more than a configured amount.
- **Confirmation_Count**: The configured number of consecutive Frame samples in which a Region must show the same Region_Change before the AGM treats the change as a vision tick-off.
- **Drift_Reference_Area**: A stable area of the frame, or a fixed marker Region, that the AGM compares against its Calibration reference to detect camera movement or image change.
- **Camera_Drift**: A condition in which the Drift_Reference_Area differs from its Calibration reference by more than the configured drift threshold.
- **Region_Vision**: Region-based local change detection and the sending of Region_Crops, as specified in Requirements 36 to 40.
- **Stale_Calibration_Period**: The configured age of a Calibration after which the AGM warns the Operator.

## Requirements

### Requirement 1: Socket Client Integration

**User Story:** As a business owner, I want the AGM to act as a socket.io client with gm name "AI", so that gm.html and the player screens work without changes to how clues are delivered.

#### Acceptance Criteria

1. WHEN the AGM starts for an Instance, THE AGM SHALL register with the Copperfield_Server using the existing `register` and `gm` mechanisms with gm name "AI".
2. WHEN the AGM sends a clue, THE AGM SHALL emit the existing `clue` event with the same data structure that gm.html emits.
3. WHEN the AGM sends an audio clue, THE AGM SHALL emit the existing `audioclue` event with the same data structure that gm.html emits.
4. WHEN the AGM ticks off a Tick_Item, THE AGM SHALL emit the existing `tickitem` event with the same data structure that gm.html emits.
5. WHEN the AGM acts on an Instance, THE Copperfield_Server SHALL record the action in tick_events and the game state in the same way as for a human gm.

### Requirement 2: Process Isolation

**User Story:** As a business owner, I want the AGM to run separately from the room server, so that an AGM failure does not affect room timers.

#### Acceptance Criteria

1. THE AGM SHALL run as a separate process from the Copperfield_Server.
2. IF the AGM process terminates unexpectedly, THEN THE Copperfield_Server SHALL continue running room timers and serving gm.html without interruption.
3. IF the AGM loses its connection to the Copperfield_Server, THEN THE AGM SHALL attempt to reconnect at intervals of no more than 10 seconds.
4. WHEN the AGM reconnects, THE AGM SHALL resynchronise the Instance state from the Copperfield_Server before sending any action.
5. IF the AGM fails to obtain Instance state after reconnecting, THEN THE AGM SHALL send no actions and SHALL log the failure in the Decision_Log.

### Requirement 3: Frame Capture

**User Story:** As a games master operator, I want the AGM to capture camera frames every 5 seconds, so that the AGM can see what the team is doing.

#### Acceptance Criteria

1. WHILE an Instance timer is running, THE AGM SHALL pull one Frame from the Frame_Source of that Instance through ffmpeg every 5 seconds, with a tolerance of 1 second.
2. WHILE an Instance timer is not running, THE AGM SHALL pull no Frames from the Frame_Source of that Instance.
3. IF a Frame capture fails, THEN THE AGM SHALL record the failure in the Decision_Log and attempt the next capture at the next 5-second interval.
4. IF 6 consecutive Frame captures fail, THEN THE AGM SHALL notify the Operator that the camera is unavailable.
5. THE AGM SHALL read the RTSP URL of each Instance from configuration.
6. WHERE the Gesture_Pipeline is enabled for an Instance, THE AGM SHALL keep the 5-second Frame capture of criterion 1 independent of the Gesture_Frame_Rate sampling of Requirement 29.
7. IF 6 consecutive Frame captures fail, THEN THE AGM SHALL also stop the Gesture_Pipeline for that Instance, as specified in Requirement 33.

### Requirement 4: Local Transcription

**User Story:** As a games master operator, I want room audio transcribed locally, so that the AGM can hear what the team says without sending audio off site.

#### Acceptance Criteria

1. WHILE an Instance timer is running, THE Transcriber SHALL transcribe room audio on the local host.
2. THE AGM SHALL send no raw audio to any Cloud_Model or other remote service.
3. WHEN the Transcriber produces text, THE AGM SHALL associate the text with the Instance and a timestamp.
4. IF the Transcriber fails, THEN THE AGM SHALL record the failure in the Decision_Log and continue operating from Frames and the remaining inputs.
5. THE AGM SHALL access the Transcriber through the Provider interface.
6. WHERE the Shared_Transcript_Folder is configured, THE AGM SHALL obtain transcript text from Transcript_Logs written by Room_Devices, as specified in Requirements 23 to 25.
7. WHERE the Shared_Transcript_Folder is configured, THE AGM SHALL receive and process text only, and THE Room_Device SHALL keep raw audio within the room.

### Requirement 5: Cloud Model Usage and Privacy

**User Story:** As a business owner, I want only selected frames or text sent to a cloud model, so that data exposure and cost stay limited.

#### Acceptance Criteria

1. THE AGM SHALL access the Cloud_Model through the Provider interface so that the Cloud_Model can be replaced by configuration without code changes to decision logic.
2. WHEN the AGM selects input for the Cloud_Model, THE AGM SHALL send only the Frames or transcript text chosen by the selection rule, and no other captured data.
3. WHERE face blur is enabled in configuration, THE AGM SHALL blur detected faces in each Frame before sending the Frame to the Cloud_Model.
4. THE AGM SHALL retain Frames sent to the Cloud_Model for no longer than a configured retention period.
5. WHEN the retention period of a stored Frame expires, THE AGM SHALL delete the Frame.
6. IF a Cloud_Model request fails or exceeds a configured timeout, THEN THE AGM SHALL record the failure in the Decision_Log and take no clue action based on that request.
7. THE AGM SHALL provide documented guidance for room signage that informs players that camera frames may be processed by a cloud service.
8. WHERE Region_Vision is enabled and a usable Calibration is active for an Instance, THE AGM SHALL send Region_Crops with labels to the Cloud_Model in place of full Frames, as specified in Requirement 40.
9. THE AGM SHALL send no Gesture_Pipeline frame and no Pose_Keypoints to the Cloud_Model, as specified in Requirement 29.

### Requirement 6: Progress Tracking

**User Story:** As a business owner, I want the AGM to track puzzle progress, so that tick-offs and clue timing match the real state of the room.

#### Acceptance Criteria

1. WHEN the Cloud_Model assessment indicates that a Tick_Item is complete, THE AGM SHALL emit `tickitem` for that Tick_Item only if the Tick_Item is not already ticked.
2. THE AGM SHALL emit `tickitem` only for Tick_Items defined in the Game_Config of the Instance.
3. WHEN the AGM receives a `tickitem` event from another gm for the Instance, THE AGM SHALL update its progress model to match.
4. THE AGM SHALL compute the Stall_Threshold for each Tick_Item from the values returned by getAverageTickTimes.
5. IF no average tick time exists for a Tick_Item, THEN THE AGM SHALL use a configured default Stall_Threshold.
6. WHERE a Region is mapped to a Tick_Item, THE AGM SHALL treat a confirmed vision tick-off for that Region as evidence alongside transcript evidence, as specified in Requirement 37, and SHALL apply criteria 1 and 2 and the Action_Gate to the resulting `tickitem`.

### Requirement 7: Clue Selection

**User Story:** As a player, I want clues that are relevant and well timed, so that I get help when stuck without losing the challenge.

#### Acceptance Criteria

1. WHEN the time since the last Tick_Item exceeds the Stall_Threshold for the current puzzle, THE AGM SHALL select a clue for that puzzle.
2. WHEN the player speech in the transcript indicates that the team has asked for help, THE AGM SHALL select a clue for the current puzzle, where player speech excludes Excluded_Segments and Low_Confidence_Segments (Requirements 26 to 28).
3. THE AGM SHALL send only clues that exist verbatim in the Clue_Library.
4. IF the Clue_Library has no clue for the current puzzle at the next Hint_Stage, THEN THE AGM SHALL send a clue from the General category of the Clue_Library.
5. WHEN the AGM sends a clue, THE AGM SHALL use the next Hint_Stage for the current puzzle that has not yet been sent.
6. WHEN the AGM has sent a clue, THE AGM SHALL send no further clue to the same Instance until the Minimum_Clue_Gap has elapsed.
7. WHERE the Clue_Library or the AGM configuration maps a clue to an audio version, THE AGM SHALL send that clue as an `audioclue` instead of a `clue`.
8. WHEN the Gesture_Pipeline recognises a Head_Touch_Gesture, THE AGM SHALL treat the gesture as a Hint_Request with Request_Source gesture, equivalent to a voice Hint_Request, and SHALL apply the clue selection of criteria 3 to 5 and 7, as specified in Requirement 32.

### Requirement 8: Operator Pause and Override

**User Story:** As an operator, I want to pause and override the AGM at any time, so that I stay in control of the room.

#### Acceptance Criteria

1. WHEN the Operator activates the Pause_Switch for an Instance, THE AGM SHALL stop sending clues, audio clues and tick-offs to that Instance within 2 seconds.
2. WHILE the Pause_Switch is active for an Instance, THE AGM SHALL continue to capture Frames and record the Decision_Log for that Instance.
3. WHEN the Operator deactivates the Pause_Switch, THE AGM SHALL resume sending actions to that Instance.
4. WHEN a human gm sends a `clue` or `audioclue` to an Instance, THE AGM SHALL treat that clue as sent for the Minimum_Clue_Gap and Hint_Stage tracking.
5. WHEN a human gm reverses a tick-off made by the AGM, THE AGM SHALL not re-tick that Tick_Item for the remainder of the session.
6. THE Pause_Switch SHALL be available from gm.html for each Instance.
7. WHILE the Pause_Switch is active for an Instance, THE AGM SHALL continue to run the Gesture_Pipeline and Region_Vision and record the results in the Decision_Log, and SHALL send no action in response.
8. THE AGM SHALL permit a human gm to send a `clue` or `audioclue` to an Instance at any time, including while a Deferred_Request exists.

### Requirement 9: Decision Log

**User Story:** As a business owner, I want a decision log, so that I can review and improve what the AGM does.

#### Acceptance Criteria

1. WHEN the AGM sends a clue, audio clue or tick-off, THE AGM SHALL write a Decision_Log entry containing the timestamp, Instance, action, the Frame reference, the transcript text and the rationale returned by the Cloud_Model.
2. WHEN the AGM evaluates inputs and decides to take no action, THE AGM SHALL write a Decision_Log entry containing the timestamp, Instance and the reason.
3. THE AGM SHALL store the Decision_Log persistently so that the log survives an AGM restart.
4. WHEN the Operator requests the Decision_Log for an Instance, THE AGM SHALL return the entries in chronological order.
5. WHEN a Decision_Log entry references a Frame, THE AGM SHALL keep the Frame until the Decision_Log retention period for that entry ends.
6. WHEN the AGM sends a clue or audio clue in response to a Hint_Request, THE AGM SHALL record the Request_Source (voice or gesture) in the Decision_Log entry.
7. WHEN the AGM writes a Decision_Log entry that concerns a Head_Touch_Gesture, THE AGM SHALL record only the detection time, the count of people detected, the count of people with a hand at the head, the Request_Source and the outcome, and SHALL record no Pose_Keypoints and no gesture frame.

### Requirement 10: Human Safety Responsibility

**User Story:** As a business owner, I want the AGM to leave safety to humans, so that the safety responsibility is clear.

#### Acceptance Criteria

1. THE AGM SHALL perform no detection or alerting of physical safety incidents.
2. WHILE an Instance timer is running, THE AGM SHALL display a notice on gm.html stating that a human must watch the room for physical safety.
3. THE AGM documentation SHALL state that the Operator is responsible for physical safety of players.

### Requirement 11: Pilot Enablement and Configuration

**User Story:** As a business owner, I want the AGM to work in a one-room live pilot, so that I can validate it with real teams.

#### Acceptance Criteria

1. THE AGM SHALL be enabled for an Instance only where AGM enablement is set for that Instance in configuration.
2. WHERE AGM enablement is not set for an Instance, THE AGM SHALL send no actions to that Instance.
3. THE AGM SHALL support configuration of the pilot game, with "An Hour to Kill" as the default candidate, without code changes.
4. THE AGM SHALL read Minimum_Clue_Gap, retention periods, selection rule, default Stall_Threshold, face blur setting, camera URL and Provider choices from configuration.
5. THE AGM SHALL read the Gesture_Pipeline and Region_Vision settings specified in Requirements 33 and 39 from configuration for each Instance.

### Requirement 12: Connection Security

**User Story:** As a business owner, I want the AGM connection secured, so that only the AGM and authorised gms can act as the bot.

#### Acceptance Criteria

1. WHEN the AGM connects to the Copperfield_Server, THE AGM SHALL present a shared secret read from configuration or environment variables.
2. IF a socket.io client presents the gm name "AI" without a valid shared secret, THEN THE Copperfield_Server SHALL reject the connection or ignore the client's events, and SHALL not attribute any action to the AGM.
3. THE AGM SHALL read Provider credentials and the shared secret from environment variables or an untracked configuration file.

### Requirement 13: DPIA and Legitimate Interests Assessment

**User Story:** As a business owner and data controller, I want a DPIA and an LIA completed and recorded before go-live, so that I meet UK GDPR accountability duties.

#### Acceptance Criteria

1. THE AGM README SHALL provide the DPIA_Checklist containing a DPIA template, an LIA template and a go-live checklist.
2. THE DPIA_Checklist SHALL include an Article 22 assessment item recording that AGM hints have no legal or similarly significant effect on players.
3. THE DPIA_Checklist SHALL include assessment items for processing of children's data, special category data in transcripts, Frame capture, transcript capture, retention, and the Cloud_Model or Local_Model choice.
4. THE AGM configuration SHALL contain fields for the DPIA reference, the DPIA completion date, the LIA reference and the LIA completion date.
5. IF the DPIA reference, DPIA completion date, LIA reference or LIA completion date is missing for an Instance, THEN THE AGM SHALL refuse to enable that Instance and SHALL log the reason in the Decision_Log.
6. THE AGM documentation SHALL state that the Controller is responsible for producing and maintaining the DPIA and the LIA.
7. THE DPIA_Checklist SHALL include an assessment item for Head_Touch_Gesture detection, recording that the Gesture_Pipeline runs locally, that Pose_Keypoints are used only to recognise the gesture, and that no gesture frame or Pose_Keypoints are stored or sent to a remote service.
8. THE DPIA_Checklist SHALL include an assessment item for Region_Vision, recording the use of Region_Crops, the default of sending no full Frame, and the Calibration storage and retention.

### Requirement 14: Privacy Notice and Room Signage

**User Story:** As a parent or player, I want clear information about AI watching and listening, so that I understand how my data is used and can exercise my rights.

#### Acceptance Criteria

1. THE AGM README SHALL provide Privacy_Notice wording and Room_Signage wording.
2. THE Privacy_Notice wording SHALL state that the AGM watches the room through a camera and listens to room audio.
3. THE Privacy_Notice wording SHALL identify the categories of recipients of the data, including each Cloud_Model provider when Cloud_Mode is used.
4. THE Privacy_Notice wording SHALL state the retention periods for Frames, transcript text and other Decision_Log fields.
5. THE Privacy_Notice wording SHALL state how a player or parent can exercise the rights of access, rectification, erasure, restriction, objection and complaint to the Information Commissioner's Office.
6. THE Privacy_Notice wording and Room_Signage wording SHALL be written in plain language and SHALL include a short version suitable for children and a version suitable for parents.
7. THE Room_Signage wording SHALL state that an AI watches and listens during the game, and SHALL state where the full Privacy_Notice can be read.
8. WHERE Local_Mode is enabled, THE Privacy_Notice wording SHALL state that Frames and transcript text stay within the venue.
9. WHERE the Shared_Transcript_Folder is configured, THE Privacy_Notice wording SHALL state that Room_Devices transcribe audio locally, that raw audio is not sent to the AGM or to any remote service, and the retention period of Transcript_Logs on Room_Devices and in the Shared_Transcript_Folder.
10. WHERE the Gesture_Pipeline is enabled, THE Privacy_Notice wording SHALL state that the AGM detects a head-touch gesture locally in the room to recognise a clue request, that the gesture frames and pose data stay on the venue's hardware and are not stored, and that the AGM does not identify individuals from the gesture.
11. WHERE Region_Vision is enabled, THE Privacy_Notice wording SHALL state that the AGM sends cropped regions of the camera view showing puzzle items, and sends a full Frame only where the Controller has enabled full Frames for the Instance.

### Requirement 15: Transcript Redaction and Retention

**User Story:** As a data controller, I want transcripts redacted and kept for a shorter period, so that personal and special category data is minimised.

#### Acceptance Criteria

1. THE Personal_Data_Redactor SHALL replace each Obvious_Personal_Identifier in transcript text with a placeholder naming the identifier type.
2. WHERE transcript redaction is enabled in configuration, THE AGM SHALL apply the Personal_Data_Redactor to transcript text before sending the text to the Cloud_Model.
3. WHERE transcript redaction is enabled in configuration, THE AGM SHALL apply the Personal_Data_Redactor to transcript text before writing the text to the Decision_Log.
4. THE AGM SHALL read the transcript redaction setting, the identifier patterns and the name list from configuration.
5. THE AGM SHALL read the Transcript_Retention_Period from configuration, separately from the retention period of other Decision_Log fields.
6. WHEN the Transcript_Retention_Period of a Decision_Log transcript field expires, THE AGM SHALL delete the transcript text and retain the other fields of the Decision_Log entry until their own retention period ends.
7. THE AGM documentation SHALL state that redaction of Obvious_Personal_Identifiers does not remove all personal data or special category data from transcript text.
8. IF the configured Transcript_Retention_Period is longer than the retention period of other Decision_Log fields, THEN THE AGM SHALL refuse to start and SHALL report the configuration error.
9. WHERE the Shared_Transcript_Folder is configured, THE AGM README SHALL state the retention period and deletion method for Transcript_Logs on each Room_Device and in the Shared_Transcript_Folder, and SHALL state that the Controller is responsible for enforcing them.
10. WHERE the Shared_Transcript_Folder is configured, THE AGM configuration SHALL contain a Transcript_Log retention period for the Shared_Transcript_Folder, and THE AGM SHALL report the age of the oldest Transcript_Log in each room to the Operator when that age exceeds the configured period.
11. WHERE the Shared_Transcript_Folder is configured, THE AGM SHALL apply the Personal_Data_Redactor to Transcript_Segment text before sending the text to a model Provider or writing the text to the Decision_Log, in the same way as for text from the Transcriber.

### Requirement 16: Cloud Provider Privacy Declaration

**User Story:** As a data controller, I want the cloud provider's processor status, region, retention and training terms declared, so that the AGM does not send data to an unvetted provider.

#### Acceptance Criteria

1. WHERE Cloud_Mode is enabled, THE AGM configuration SHALL contain a Privacy_Declaration for the Cloud_Model provider recording the provider region, the provider retention period, the DPA reference, the processor status and the no-training status.
2. WHERE Cloud_Mode is enabled, THE AGM SHALL start the Cloud_Model Provider only when the Privacy_Declaration states that the provider acts as a processor under a DPA.
3. WHERE Cloud_Mode is enabled, THE AGM SHALL start the Cloud_Model Provider only when the Privacy_Declaration states that the provider does not train on submitted data.
4. WHERE Cloud_Mode is enabled, THE AGM SHALL start the Cloud_Model Provider only when the Privacy_Declaration records a provider retention period of zero or a configured maximum.
5. IF any Privacy_Declaration field is missing or does not meet the conditions in criteria 2 to 4, THEN THE AGM SHALL refuse to start the Cloud_Model Provider, SHALL name the missing or failing field in an error message, and SHALL log the refusal in the Decision_Log.
6. THE AGM documentation SHALL recommend a UK or EU provider region where the provider offers one.
7. THE AGM documentation SHALL state that the Privacy_Declaration records the Controller's declaration and does not verify the provider's terms.

### Requirement 17: Cross-Border Transfers

**User Story:** As a data controller, I want the transfer mechanism recorded for restricted transfers, so that I can show a lawful basis for sending data outside the UK and EEA.

#### Acceptance Criteria

1. THE AGM configuration SHALL contain a Transfer_Mechanism field and a transfer reference field for the Cloud_Model provider.
2. WHERE Cloud_Mode is enabled and the declared provider region is a Restricted_Region, THE AGM SHALL start the Cloud_Model Provider only when the Transfer_Mechanism field contains a value.
3. IF the declared provider region is a Restricted_Region and the Transfer_Mechanism field is empty, THEN THE AGM SHALL refuse to start the Cloud_Model Provider and SHALL log the refusal in the Decision_Log.
4. WHERE the declared provider region is in the UK or the EEA, THE AGM SHALL start the Cloud_Model Provider without requiring a Transfer_Mechanism value.
5. THE AGM documentation SHALL list examples of a Transfer_Mechanism, including the UK-US data bridge and the UK Addendum to the EU standard contractual clauses.

### Requirement 18: Data Subject Rights and Session Erasure

**User Story:** As a data controller, I want to delete all data for a game session on request, so that I can honour erasure and related data subject requests.

#### Acceptance Criteria

1. WHEN the Operator requests deletion of a Session, THE AGM SHALL delete all Decision_Log entries for that Session.
2. WHEN the Operator requests deletion of a Session, THE AGM SHALL delete all stored Frames for that Session.
3. WHEN the Operator requests deletion of a Session, THE AGM SHALL delete all stored transcript text for that Session.
4. WHEN deletion of a Session completes, THE AGM SHALL write an erasure record containing the Session id, the timestamp and the counts of deleted entries and Frames, and containing no personal data.
5. IF deletion of any item for a Session fails, THEN THE AGM SHALL report the failure to the Operator and SHALL keep the erasure request open until all items are deleted.
6. THE AGM SHALL associate each Decision_Log entry and each stored Frame with a Session id.
7. THE AGM documentation SHALL state that the Controller is responsible for responding to data subject requests within one month.

### Requirement 19: No Biometric Identification

**User Story:** As a data controller, I want the AGM to exclude face recognition and biometric identification, so that special category biometric data is not processed.

#### Acceptance Criteria

1. THE AGM SHALL perform no Biometric_Identification of any player.
2. THE AGM SHALL contain no configuration option that enables Biometric_Identification.
3. THE AGM SHALL instruct each Provider, through its prompt, to make no identification of individuals from their appearance.
4. WHERE face blur is enabled in configuration, THE AGM SHALL detect faces only for the purpose of blurring and SHALL store no face template or face embedding.
5. THE AGM documentation SHALL recommend that face blur is enabled.
6. THE Gesture_Pipeline SHALL use Pose_Keypoints only to recognise the Head_Touch_Gesture in the current frame sequence, and SHALL NOT identify a person, track a person's identity across time or Sessions, or store a Pose_Keypoints-derived template.

### Requirement 20: Optional Local Mode

**User Story:** As a business owner, I want an optional fully local mode, so that no frames or text leave the venue.

#### Acceptance Criteria

1. THE AGM SHALL use Cloud_Mode when the configuration does not select Local_Mode.
2. WHERE Local_Mode is selected in configuration, THE AGM SHALL access a Local_Model through the Provider interface in place of the Cloud_Model.
3. WHERE Local_Mode is selected in configuration, THE AGM SHALL read the Local_Model endpoint URL and model name from configuration.
4. WHERE Local_Mode is selected in configuration, THE AGM SHALL send each model request to the Local_Model endpoint through an OpenAI-compatible chat completions interface.
5. WHERE Local_Mode is selected in configuration, THE AGM SHALL start without a Privacy_Declaration and without a Transfer_Mechanism.
6. WHERE Local_Mode is selected in configuration, THE AGM SHALL apply Requirements 5.2, 5.3, 5.4, 5.5, 5.6, 15, 18 and 19 to the Local_Model in the same way as to the Cloud_Model.
7. IF the Local_Model request fails or exceeds a configured timeout, THEN THE AGM SHALL record the failure in the Decision_Log and take no clue action based on that request.
8. WHERE Local_Mode is selected in configuration, THE AGM SHALL record the active mode in the Decision_Log at startup.
9. WHERE Local_Mode is selected in configuration, THE AGM SHALL send Region_Crops only to the Local_Model.

### Requirement 21: Local Host Allowlist

**User Story:** As a data controller, I want the AGM to guarantee that model calls stay on the local network in Local_Mode, so that I can state that no data leaves the venue.

#### Acceptance Criteria

1. THE AGM SHALL read the Local_Host_Allowlist from configuration, accepting loopback addresses, private LAN addresses and hostnames that resolve to those addresses.
2. WHERE Local_Mode is selected in configuration, THE AGM SHALL send a model request only to a host in the Local_Host_Allowlist.
3. WHERE Local_Mode is selected in configuration, THE AGM SHALL resolve the hostname of each model request and SHALL verify that every resolved address is a loopback or private LAN address before sending the request.
4. IF the host of a model request is not in the Local_Host_Allowlist, or resolves to an address that is not loopback or private LAN, THEN THE AGM SHALL block the request, SHALL record the blocked host in the Decision_Log and SHALL take no clue action based on that request.
5. IF the configured Local_Model endpoint URL is not in the Local_Host_Allowlist, THEN THE AGM SHALL refuse to start Local_Mode and SHALL report the configuration error.
6. WHERE Local_Mode is selected in configuration, THE AGM SHALL refuse to follow HTTP redirects to hosts outside the Local_Host_Allowlist.
7. WHERE Local_Mode is selected in configuration, THE AGM SHALL refuse to start if any configured Provider for model calls is a remote Cloud_Model.

### Requirement 22: Text-Only Decision Mode

**User Story:** As a business owner with limited hardware, I want a text-only decision mode, so that the AGM can run without a vision model.

#### Acceptance Criteria

1. WHERE Text_Only_Mode is selected in configuration, THE AGM SHALL send no Frames to any model Provider.
2. WHERE Text_Only_Mode is selected in configuration, THE AGM SHALL base each decision on transcript text and the tick state of the Instance only.
3. WHERE Text_Only_Mode is selected in configuration, THE AGM SHALL continue to apply Requirements 6, 7 and 8 using the available inputs.
4. WHERE Text_Only_Mode is selected in configuration, THE AGM SHALL either skip Frame capture or capture Frames for Operator viewing without storing them, as set in configuration.
5. WHERE Text_Only_Mode is selected in configuration, THE AGM SHALL record in each Decision_Log entry that vision was disabled.
6. WHERE Text_Only_Mode is selected in configuration, THE AGM SHALL permit Text_Only_Mode with either a Local_Model or a Cloud_Model.
7. WHERE Text_Only_Mode is selected in configuration, THE AGM SHALL not require a vision-capable model name in configuration.
8. WHERE Text_Only_Mode is selected in configuration, THE AGM SHALL disable Region_Vision and SHALL send no Region_Crop to any model Provider.
9. WHERE Text_Only_Mode is selected in configuration, THE AGM SHALL permit the Gesture_Pipeline, because the Gesture_Pipeline runs locally and sends nothing to a model Provider, subject to the separate gesture switch in Requirement 33.

### Requirement 23: Room-Local Transcript Ingestion from a Shared Folder

**User Story:** As a business owner, I want room devices to transcribe audio locally and write text logs to a shared folder, so that the AGM hears the team without receiving raw audio.

#### Acceptance Criteria

1. WHERE the Shared_Transcript_Folder is configured, THE AGM SHALL read Transcript_Logs from the Shared_Transcript_Folder with read-only access and SHALL write, rename, truncate or delete no file in the Shared_Transcript_Folder.
2. THE AGM SHALL read from configuration the Shared_Transcript_Folder path and the mapping of each room and Instance to its Transcript_Log location, including the naming pattern of any rotated Transcript_Logs of that room and Instance.
3. THE AGM SHALL associate each Transcript_Segment with the room and Instance of the Transcript_Log from which the Transcript_Segment was read.
4. THE AGM SHALL accept a Transcript_Segment as valid only when the Transcript_Segment has `start` and `end` as ISO 8601 UTC timestamps with `end` not earlier than `start`, and `text` as a string.
5. WHERE a Transcript_Segment contains `confidence`, `speaker`, `channel` or `is_playback`, THE AGM SHALL accept the field only when `confidence` is a number from 0 to 1, `speaker` and `channel` are strings, and `is_playback` is a boolean.
6. WHEN the AGM reads a Malformed_Line, THE AGM SHALL skip that line, SHALL continue with the next line, and SHALL increment a per-Transcript_Log count of Malformed_Lines.
7. WHEN the AGM skips a Malformed_Line, THE AGM SHALL record in the Decision_Log the Transcript_Log name, the line offset and the reason category, and SHALL record none of the line content.
8. IF the number of Malformed_Lines in a Transcript_Log exceeds a configured threshold within a configured period, THEN THE AGM SHALL notify the Operator.
9. WHILE an Instance timer is running, THE AGM SHALL poll each mapped Transcript_Log at a configured interval of no more than 5 seconds.
10. THE AGM SHALL document the Transcript_Log format, including the field names, types and an example, in the AGM README.

### Requirement 24: Transcript Log Robustness

**User Story:** As an operator, I want the AGM to cope with real-world file behaviour, so that partial writes, rotation, late data, clock drift and restarts do not cause missed or repeated actions.

#### Acceptance Criteria

1. WHEN the AGM reads a Transcript_Log whose last line has no terminating newline, THE AGM SHALL leave that line unprocessed and SHALL re-read it from the same offset at the next poll.
2. IF an unterminated last line remains unchanged for longer than a configured partial-line timeout, THEN THE AGM SHALL treat the line as a Malformed_Line and advance past it.
3. WHEN a Transcript_Log is rotated, renamed, replaced or truncated, THE AGM SHALL detect the change from the file identity or a file size smaller than the Ingest_Checkpoint offset, and SHALL read the new file from its start.
4. WHEN a Transcript_Log is rotated, THE AGM SHALL finish reading the remaining complete lines of the previous file before reading the new file, where the previous file remains in the Shared_Transcript_Folder.
5. WHEN a Transcript_Segment arrives with a `start` earlier than that of an already processed Transcript_Segment, THE AGM SHALL order Transcript_Segments by `start` for each decision window and SHALL include the late Transcript_Segment in any decision window that has not yet closed.
6. IF a Transcript_Segment arrives after the decision window containing its `start` has closed, THEN THE AGM SHALL record the Transcript_Segment in the Decision_Log as late and SHALL use the Transcript_Segment for no clue or tick-off decision.
7. THE AGM SHALL read a configured fixed Clock_Offset for each room and SHALL apply the Clock_Offset to the `start` and `end` of each Transcript_Segment from that room before comparing the timestamps with Instance events.
8. WHERE no fixed Clock_Offset is configured, THE AGM SHALL estimate the Clock_Offset from the difference between the `end` of the newest Transcript_Segment and the time the AGM read it, using a configured number of recent samples.
9. IF a Transcript_Segment has an `end` later than the AGM host time by more than a configured future tolerance, THEN THE AGM SHALL treat the Transcript_Segment as a Low_Confidence_Segment and record the discrepancy in the Decision_Log.
10. WHILE an Instance timer is running, IF no new valid Transcript_Segment from a room has been read within the Staleness_Threshold, THEN THE AGM SHALL notify the Operator that the transcript for that room is stale.
11. WHEN a stale room produces a new valid Transcript_Segment, THE AGM SHALL clear the staleness alert and record the recovery in the Decision_Log.
12. WHILE the transcript for a room is stale, THE AGM SHALL continue to operate from Frames and the remaining inputs, and SHALL treat the absence of transcript text as no evidence that the team has asked for help.
13. THE AGM SHALL persist the Ingest_Checkpoint for each Transcript_Log after processing each batch of complete lines.
14. WHEN the AGM restarts, THE AGM SHALL resume each Transcript_Log from its Ingest_Checkpoint.
15. WHEN a Transcript_Segment was already processed according to the Ingest_Checkpoint, THE AGM SHALL process that Transcript_Segment no further, including when the same Transcript_Segment appears again after a rotation or a replaced file.
16. IF the Ingest_Checkpoint for a Transcript_Log is missing or unreadable after a restart, THEN THE AGM SHALL process only Transcript_Segments with a `start` later than the recorded time of the last AGM action for the Instance, and SHALL send no clue based on Transcript_Segments older than the configured maximum transcript age.
17. WHEN the AGM reads a Transcript_Segment whose adjusted `end` is earlier than the start of the current Session, THE AGM SHALL treat the Transcript_Segment as pre-session history, SHALL advance the Ingest_Checkpoint past it, SHALL write no per-segment Decision_Log entry for it, and SHALL use it for no decision.

### Requirement 25: Untrusted Transcript Input

**User Story:** As a business owner, I want the shared folder treated as untrusted input, so that a faulty device or a spoken instruction cannot make the AGM misbehave.

#### Acceptance Criteria

1. THE AGM SHALL read only files within the configured Shared_Transcript_Folder that are mapped to a room and Instance, and SHALL ignore symbolic links that resolve outside the Shared_Transcript_Folder.
2. THE AGM SHALL reject a path that contains a parent-directory reference or resolves outside the Shared_Transcript_Folder.
3. IF a line exceeds the configured maximum line size, THEN THE AGM SHALL treat the line as a Malformed_Line without parsing the line in full.
4. THE AGM SHALL limit the text of each Transcript_Segment to a configured maximum length and SHALL truncate longer text before any further processing.
5. THE AGM SHALL limit the bytes read per Transcript_Log per poll and the Transcript_Segments processed per Instance per minute to configured maximums.
6. IF a Transcript_Log exceeds a configured maximum file size, THEN THE AGM SHALL notify the Operator and continue reading from the Ingest_Checkpoint.
7. THE AGM SHALL treat transcript text only as data describing what was heard, and SHALL follow no instruction contained in transcript text.
8. WHEN the AGM sends transcript text to a model Provider, THE AGM SHALL delimit the text as untrusted data and SHALL instruct the model Provider through its prompt to treat the text as data.
9. THE AGM SHALL send only clues that exist verbatim in the Clue_Library, regardless of the content of transcript text, and SHALL emit `tickitem` only as specified in Requirement 6.
10. IF the Shared_Transcript_Folder is unavailable, THEN THE AGM SHALL record the failure in the Decision_Log, notify the Operator, and continue operating from Frames and the remaining inputs.

### Requirement 26: Exclusion of Game-Supplied Audio from Player Speech

**User Story:** As a business owner, I want the AGM to ignore music, intro videos and audio clues that the game itself plays, so that the AGM does not mistake them for the team speaking.

#### Acceptance Criteria

1. WHERE exclusion of Game_Audio is enabled for a game, THE AGM SHALL remove Excluded_Segments from the player speech used for hint-request detection and progress inference.
2. THE AGM SHALL read from configuration, for each game, whether exclusion of Game_Audio is enabled, with a default of enabled.
3. WHERE exclusion of Game_Audio is disabled for a game, THE AGM SHALL treat all valid Transcript_Segments as player speech, SHALL apply no Playback_Window, Track_List or device tag exclusion, and SHALL record in each Decision_Log entry that exclusion was disabled.
4. WHEN the intro action starts for an Instance, THE AGM SHALL open a Playback_Window for the configured intro media, using the Track_List duration where the intro media is listed and a configured default intro duration otherwise.
5. WHEN an `audioclue` event with a media path is received for an Instance, whether sent by the AGM or by a human gm, THE AGM SHALL open a Playback_Window for that media path, using the Track_List duration where the media path is listed and a configured default clip duration otherwise.
6. THE AGM SHALL extend each Playback_Window by the Playback_Allowance, applied as a configured latency after the event time and a configured extra duration after the nominal end.
7. THE AGM SHALL read the Playback_Allowance values for latency, extra duration and default clip duration from configuration.
8. WHILE a configured background music track is playing according to known Instance state, THE AGM SHALL keep a background Playback_Window open for that track, SHALL use it only as the matched Playback_Window when a Transcript_Segment matches that track under Requirement 27 or carries a Game_Audio device tag, and SHALL NOT classify a Transcript_Segment as an Excluded_Segment or a Low_Confidence_Segment because of overlap with a background Playback_Window alone.
9. WHEN a Transcript_Segment overlaps an intro or audio clue Playback_Window by at least a configured minimum fraction of the Transcript_Segment duration, THE AGM SHALL classify the Transcript_Segment as an Excluded_Segment unless the Transcript_Segment is tagged as player speech under criterion 11.
10. WHEN a Transcript_Segment overlaps an intro or audio clue Playback_Window by less than the configured minimum fraction but more than zero, THE AGM SHALL classify the Transcript_Segment as a Low_Confidence_Segment.
11. WHERE a Transcript_Segment contains `is_playback` or `channel`, THE AGM SHALL honour the tag, treating `is_playback` true or a channel configured as a playback channel as Game_Audio and `is_playback` false as player speech.
12. IF a device tag conflicts with the Playback_Window classification, THEN THE AGM SHALL classify the Transcript_Segment as a Low_Confidence_Segment.
13. WHEN the AGM classifies a Transcript_Segment as an Excluded_Segment, THE AGM SHALL write a Decision_Log entry labelling the segment as excluded, with the reason category (playback window, track match or device tag), the segment start and end, the matched track title where known, and the matched Playback_Window.
14. THE AGM SHALL store in the Decision_Log for an Excluded_Segment no more transcript text than the Transcript_Retention_Period and the redaction settings in Requirement 15 permit, and WHERE transcript redaction is enabled SHALL store the text only after redaction.
15. THE AGM SHALL exclude Excluded_Segments from hint-request detection, from progress inference and from the transcript text sent to a model Provider as player speech.
16. IF a Transcript_Segment is a Low_Confidence_Segment, THEN THE AGM SHALL take no clue action and no tick-off based on that Transcript_Segment alone.
17. IF the AGM cannot determine whether a Transcript_Segment is player speech or Game_Audio, THEN THE AGM SHALL classify the Transcript_Segment as a Low_Confidence_Segment.

### Requirement 27: Track List Matching

**User Story:** As a business owner, I want to list each game's tracks and lyrics, so that the AGM can recognise game audio in the transcript even when playback timing is unknown.

#### Acceptance Criteria

1. THE AGM SHALL read the Track_List for each game from configuration, with each entry containing a media path, a title and a duration, and optionally lyrics or script text.
2. IF a Track_List entry lacks a media path, a title or a duration, THEN THE AGM SHALL refuse to load that entry, SHALL report the configuration error naming the entry, and SHALL continue with the remaining entries.
3. WHERE a Track_List entry contains lyrics or script text, THE AGM SHALL compare the normalised text of each Transcript_Segment with the normalised lyrics or script text of that entry using fuzzy matching, where normalisation covers case, punctuation and whitespace.
4. THE AGM SHALL read the fuzzy matching similarity threshold and the minimum number of words for a match from configuration.
5. WHEN the similarity between a Transcript_Segment and a Track_List entry meets the configured threshold and the Transcript_Segment has at least the configured minimum number of words, THE AGM SHALL classify the Transcript_Segment as an Excluded_Segment, whether or not a Playback_Window is open, unless the Transcript_Segment is tagged as player speech, in which case Requirement 26 criterion 12 applies.
6. WHEN a Transcript_Segment matches a Track_List entry, THE AGM SHALL also classify the Transcript_Segments immediately adjacent in time that match a continuation of the same lyrics or script as Excluded_Segments.
7. WHEN a Transcript_Segment matches a Track_List entry and no Playback_Window for the matched track overlaps the Transcript_Segment, THE AGM SHALL record in the Decision_Log that the playback was detected without known timing.
8. WHEN a Transcript_Segment partially matches a Track_List entry with similarity below the configured threshold but above a configured lower threshold, THE AGM SHALL classify the Transcript_Segment as a Low_Confidence_Segment.
9. THE AGM SHALL perform the matching locally, and SHALL send no Track_List lyrics or script text to a Cloud_Model.
10. THE AGM documentation SHALL describe how to configure the Track_List, the similarity thresholds and the Playback_Allowance values, and SHALL state that the Controller is responsible for the rights to store lyrics text in configuration.

### Requirement 28: No Reaction to Game-Played Audio Clues

**User Story:** As a player, I want the AGM not to treat an audio clue that was just played as me asking for help or solving a puzzle, so that I do not get unwanted hints or false tick-offs.

#### Acceptance Criteria

1. WHEN an `audioclue` event is sent to an Instance by the AGM or by a human gm, THE AGM SHALL record the audio clue as a Recent_Audio_Clue for the configured recent-clue period.
2. THE AGM SHALL NOT interpret the content of a Recent_Audio_Clue, or of Game_Audio in an Excluded_Segment, as a team request for help.
3. THE AGM SHALL NOT interpret the content of a Recent_Audio_Clue, or of Game_Audio in an Excluded_Segment, as evidence that a Tick_Item is complete.
4. WHILE a Recent_Audio_Clue exists for an Instance, IF a Transcript_Segment of player speech repeats or paraphrases the text of that audio clue or reacts to the audio clue, THEN THE AGM SHALL NOT treat the Transcript_Segment as a new hint request without other evidence.
5. WHERE the Clue_Library or the Track_List holds text for the audio clue, THE AGM SHALL compare player speech with that text using the fuzzy matching of Requirement 27 to detect repetition.
6. WHERE other evidence exists, including a direct request for help in words not matching the audio clue text, a Stall_Threshold being exceeded, or a Frame-based assessment, THE AGM SHALL evaluate that evidence under Requirement 7 in the usual way.
7. WHEN the AGM sends an audio clue, THE AGM SHALL count the audio clue towards the Minimum_Clue_Gap and the Hint_Stage tracking in the same way as for a `clue`.
8. WHEN the AGM suppresses a Transcript_Segment because of a Recent_Audio_Clue, THE AGM SHALL write a Decision_Log entry containing the timestamp, Instance, the audio clue media path and the reason, and no transcript text beyond what Requirement 26 criterion 14 permits.
9. IF the AGM cannot determine whether a Transcript_Segment is a reaction to a Recent_Audio_Clue, THEN THE AGM SHALL classify the Transcript_Segment as a Low_Confidence_Segment and take no clue action based on that Transcript_Segment alone.

### Requirement 29: Local Gesture Pipeline and Privacy

**User Story:** As a data controller, I want gesture detection to run only on venue hardware and keep no image or pose data, so that a clue-request gesture adds no new data exposure.

#### Acceptance Criteria

1. WHERE the Gesture_Pipeline is enabled for an Instance, THE Gesture_Pipeline SHALL sample the Frame_Source of that Instance at the configured Gesture_Frame_Rate, from 2 to 5 frames per second, separately from the 5-second Frame capture of Requirement 3.
2. THE Gesture_Pipeline SHALL run the Pose_Estimator on the venue's hardware.
3. THE AGM SHALL send no Gesture_Pipeline frame and no Pose_Keypoints to a Cloud_Model or any other remote service.
4. THE Gesture_Pipeline SHALL hold each frame and its Pose_Keypoints only in memory, for no longer than the Gesture_Window plus the Gesture_Cooldown.
5. THE AGM SHALL write no Gesture_Pipeline frame and no Pose_Keypoints to the Frame store, the Decision_Log or any other persistent storage.
6. WHEN the Gesture_Pipeline recognises a Head_Touch_Gesture, THE AGM SHALL write a Decision_Log entry containing only the detection time, the count of people detected, the count of people with a hand at the head, the Request_Source and the outcome.
7. IF the configured Gesture_Frame_Rate is outside the range 2 to 5 frames per second, THEN THE AGM SHALL refuse to start the Gesture_Pipeline for that Instance and SHALL report the configuration error.
8. THE AGM documentation SHALL state that the Gesture_Pipeline runs locally, that Pose_Keypoints are used only to recognise the gesture, and that no individual is identified or tracked.

### Requirement 30: Head-Touch Gesture Recognition

**User Story:** As a player, I want to ask for a clue by having most of my team touch their heads together, so that I can request help without speaking.

#### Acceptance Criteria

1. WHEN the Pose_Estimator returns Pose_Keypoints for a frame, THE Gesture_Pipeline SHALL determine for each detected person whether a hand or wrist landmark lies within the configured head-proximity distance of the head landmarks of that person.
2. WHEN the count of people with a hand at the head is a Gesture_Majority in every frame for at least the Gesture_Hold_Duration, THE Gesture_Pipeline SHALL recognise a Head_Touch_Gesture.
3. THE Gesture_Pipeline SHALL read the majority fraction from configuration, with a default of more than 0.5.
4. THE Gesture_Pipeline SHALL read the Gesture_Hold_Duration from configuration, with a default of 1 second.
5. THE Gesture_Pipeline SHALL read the Gesture_Window from configuration.
6. IF the Gesture_Hold_Duration is not reached within the Gesture_Window after the first frame in which any person has a hand at the head, THEN THE Gesture_Pipeline SHALL discard the partial detection and recognise no Head_Touch_Gesture.
7. WHERE an Expected_Team_Size is configured for the booking or the game, THE Gesture_Pipeline SHALL compute the Gesture_Majority from the Effective_Team_Size.
8. WHERE no Expected_Team_Size is configured, THE Gesture_Pipeline SHALL compute the Gesture_Majority from the count of people detected in the current frame.
9. WHERE an Expected_Team_Size is configured for both the booking and the game, THE Gesture_Pipeline SHALL use the booking value.

### Requirement 31: Gesture Robustness

**User Story:** As an operator, I want the gesture detector to ignore accidental head touches, so that the AGM does not send clues the team did not ask for.

#### Acceptance Criteria

1. IF fewer than the Minimum_Visible_People are detected in a frame, THEN THE Gesture_Pipeline SHALL recognise no Head_Touch_Gesture from that frame.
2. THE Gesture_Pipeline SHALL read the Minimum_Visible_People from configuration, with a default of 2.
3. THE Gesture_Pipeline SHALL count a person as having a hand at the head only where the confidence of the required head and hand Pose_Keypoints is at or above the configured keypoint confidence threshold.
4. IF a required head or hand Pose_Keypoint of a person is occluded or below the keypoint confidence threshold, THEN THE Gesture_Pipeline SHALL count that person as not having a hand at the head and SHALL still count the person in the Effective_Team_Size.
5. WHEN a Head_Touch_Gesture is recognised, THE Gesture_Pipeline SHALL start the Gesture_Cooldown and SHALL recognise no further Head_Touch_Gesture until the Gesture_Cooldown has elapsed.
6. WHEN the Gesture_Cooldown has elapsed, THE Gesture_Pipeline SHALL recognise a further Head_Touch_Gesture only after a Gesture_Release has occurred.
7. THE Gesture_Pipeline SHALL read the head-proximity distance, the keypoint confidence threshold, the majority fraction, the Gesture_Hold_Duration, the Gesture_Window, the Minimum_Visible_People and the Gesture_Cooldown from configuration for each Instance.
8. THE AGM documentation SHALL describe each gesture threshold and how to tune the thresholds during the pilot.

### Requirement 32: Gesture Hint Request Handling

**User Story:** As a player, I want a recognised head-touch gesture to get a clue as a spoken request would, so that asking by gesture works reliably.

#### Acceptance Criteria

1. WHEN the Gesture_Pipeline recognises a Head_Touch_Gesture, THE AGM SHALL create a Hint_Request with Request_Source gesture.
2. THE AGM SHALL apply the Action_Gate to a gesture Hint_Request, including the Pause_Switch, the Hint_Stage tracking and the Clue_Library-only selection of Requirement 7.
3. WHEN a gesture Hint_Request is created, THE AGM SHALL select a clue without requiring the Stall_Threshold to have been exceeded.
4. THE AGM SHALL read the Gesture_Minimum_Gap from configuration, with a value shorter than the Minimum_Clue_Gap.
5. WHEN a gesture Hint_Request is created and at least the Gesture_Minimum_Gap has elapsed since the previous clue sent to the Instance, THE AGM SHALL send the selected clue.
6. IF a gesture Hint_Request is created before the Gesture_Minimum_Gap has elapsed, THEN THE AGM SHALL record the request as a Deferred_Request in the Decision_Log and SHALL NOT discard the request.
7. WHEN the Gesture_Minimum_Gap elapses while a Deferred_Request exists and the Deferral_Expiry has not elapsed, THE AGM SHALL send the selected clue for the Deferred_Request, subject to the Action_Gate.
8. IF the Deferral_Expiry elapses before the Gesture_Minimum_Gap, THEN THE AGM SHALL record the Deferred_Request as expired in the Decision_Log and send no clue for it.
9. WHEN a human gm sends a clue to the Instance while a Deferred_Request exists, THE AGM SHALL treat the Deferred_Request as answered, record the outcome in the Decision_Log and send no further clue for it.
10. WHILE the Pause_Switch is active for an Instance, WHEN a gesture Hint_Request is created, THE AGM SHALL record the request in the Decision_Log and send no clue.
11. WHEN the AGM sends a clue for a gesture Hint_Request, THE AGM SHALL count the clue towards the Minimum_Clue_Gap and the Hint_Stage tracking in the same way as for a voice Hint_Request.
12. THE AGM SHALL read the Deferral_Expiry from configuration.
13. THE AGM SHALL show no new gm.html element for a gesture Hint_Request other than the clue that the existing `clue` or `audioclue` event delivers.

### Requirement 33: Gesture Configuration, Modes and Camera Loss

**User Story:** As an operator, I want to switch gesture detection on or off per instance and know what happens when the camera fails, so that the vocal route always remains available.

#### Acceptance Criteria

1. THE AGM SHALL read a gesture switch for each Instance from configuration, independent of the Text_Only_Mode, Local_Mode and Cloud_Mode settings.
2. WHERE the gesture switch is off for an Instance, THE AGM SHALL run no Gesture_Pipeline for that Instance and SHALL continue to accept voice Hint_Requests.
3. IF the gesture switch is on and no camera URL is configured for the Instance, THEN THE AGM SHALL start no Gesture_Pipeline for that Instance and SHALL record the reason in the Decision_Log.
4. WHILE an Instance timer is not running, THE Gesture_Pipeline SHALL sample no frames for that Instance.
5. IF the Frame_Source of an Instance becomes unavailable, THEN THE AGM SHALL stop the Gesture_Pipeline for that Instance, SHALL continue to accept voice Hint_Requests, and SHALL apply the camera notification of Requirement 3 criterion 4.
6. WHEN the Frame_Source of an Instance becomes available again, THE AGM SHALL restart the Gesture_Pipeline for that Instance and SHALL record the restart in the Decision_Log.
7. WHEN the AGM acts on a Hint_Request, THE AGM SHALL record the Request_Source in the Decision_Log, so that the Operator can see whether voice or gesture caused the clue.
8. THE AGM SHALL read the Expected_Team_Size, the Gesture_Minimum_Gap and the Deferral_Expiry from configuration for each booking, game or Instance.

### Requirement 34: Camera Calibration Data

**User Story:** As an operator, I want a per-instance record of where each lock, prop and tick item sits in the fixed camera view, so that the AGM can look at the right place.

#### Acceptance Criteria

1. THE AGM SHALL read a Calibration for each Instance camera from AGM configuration or a calibration file.
2. THE Calibration SHALL contain the game, the camera, the capture date, the author, a list of Regions and the Drift_Reference_Area with its reference image.
3. THE Calibration SHALL define each Region as a name and a normalised rectangle or normalised polygon, with coordinates between 0 and 1 of the frame width and height.
4. WHERE a Region is mapped to a Tick_Item, THE Calibration SHALL record the Tick_Item id from the Clue_Library for that Region.
5. WHERE a Region has expected Region_States, THE Calibration SHALL record each Region_State name and, optionally, a Reference_Image for that Region_State.
6. IF a Region is mapped to a Tick_Item id that is not defined in the Game_Config, THEN THE AGM SHALL reject the Calibration and SHALL report the Region name and the Tick_Item id.
7. IF a Region has a coordinate outside the frame, a size below the configured minimum, or an overlap with another Region where overlap is not allowed by configuration, THEN THE AGM SHALL reject the Calibration and SHALL report the Region name and the reason.
8. THE AGM SHALL contain no Reference_Image that is a face crop or that is intended to identify a person.

### Requirement 35: Calibration Tool

**User Story:** As an operator, I want a simple tool that shows the room camera and lets me mark regions, so that I can calibrate a room without editing files by hand.

#### Acceptance Criteria

1. THE Calibration_Tool SHALL show a current snapshot from the room camera of the selected Instance.
2. WHEN the Operator draws a rectangle or polygon on the snapshot, THE Calibration_Tool SHALL let the Operator name the Region, map the Region to a Tick_Item, define Region_States, and save the Region.
3. WHEN the Operator selects a Region_State of a Region, THE Calibration_Tool SHALL capture a Reference_Image of that Region from the current snapshot and store the Reference_Image with the Calibration.
4. WHEN the Operator saves a Calibration, THE Calibration_Tool SHALL validate the Regions under Requirement 34 criteria 6 and 7 and SHALL record the game, the camera, the capture date and the Operator identity.
5. IF validation of a Calibration fails, THEN THE Calibration_Tool SHALL save nothing and SHALL show the failing Region and the reason.
6. THE Calibration_Tool SHALL run on the venue network and SHALL be reachable only from loopback or private LAN addresses, consistent with Requirement 21 criterion 1.
7. THE Calibration_Tool SHALL require an authenticated Operator, consistent with Requirement 12.
8. IF a request to the Calibration_Tool comes from a host that is not loopback or private LAN, or from an unauthenticated user, THEN THE Calibration_Tool SHALL reject the request.
9. THE Calibration_Tool SHALL send no snapshot and no Reference_Image to a remote service.

### Requirement 36: Local Region Change Detection

**User Story:** As a business owner, I want the AGM to check each marked region locally first, so that fewer images are sent to a model and cost falls.

#### Acceptance Criteria

1. WHERE a Calibration is active for an Instance and Region_Vision is enabled, THE AGM SHALL compare each Region of each 5-second Frame with the Reference_Image or with the previous Region_State of that Region, on the venue's hardware, before any model request.
2. WHEN a Region shows a Region_Change, THE AGM SHALL select the Region_Crop of that Region for forwarding to the model Provider.
3. WHEN transcript evidence indicates that a Tick_Item mapped to a Region is plausible, THE AGM SHALL select the Region_Crop of that Region for forwarding to the model Provider, whether or not the Region shows a Region_Change.
4. IF a Region shows no Region_Change and no transcript evidence indicates a plausible Tick_Item for the Region, THEN THE AGM SHALL forward no Region_Crop for that Region.
5. THE AGM SHALL read the Region_Change threshold from configuration for each Instance.
6. WHEN the AGM forwards a Region_Crop, THE AGM SHALL record the Region name and the reason for forwarding (Region_Change or transcript evidence) in the Decision_Log.

### Requirement 37: Occlusion and Confirmation of Vision Tick-Offs

**User Story:** As a player, I want a person standing in front of a prop not to count as a puzzle change, so that the AGM does not tick off items wrongly.

#### Acceptance Criteria

1. IF a Region shows Region_Occlusion, THEN THE AGM SHALL NOT treat the Region_Change of that Region as a state change.
2. THE AGM SHALL read the Region_Occlusion thresholds, including the skin or body colour change fraction and the person overlap fraction, from configuration.
3. WHEN a Region shows the same Region_Change without Region_Occlusion in the Confirmation_Count of consecutive Frame samples, THE AGM SHALL treat the Region_Change as a vision tick-off for the Tick_Item mapped to the Region.
4. THE AGM SHALL read the Confirmation_Count from configuration.
5. WHEN a vision tick-off exists for a Region mapped to a Tick_Item, THE AGM SHALL use the vision tick-off as evidence alongside transcript evidence and SHALL emit `tickitem` only as permitted by Requirement 6 and the Action_Gate.
6. IF a human gm has reversed a tick-off of a Tick_Item in the current Session, THEN THE AGM SHALL NOT re-tick that Tick_Item on the basis of a vision tick-off, as stated in Requirement 8 criterion 5.
7. IF a Region is occluded for longer than the configured occlusion period, THEN THE AGM SHALL record the occlusion in the Decision_Log and SHALL take no decision on that Region until the occlusion ends.

### Requirement 38: Camera Drift Detection

**User Story:** As an operator, I want to know when the camera has moved or the image has changed, so that the AGM does not decide from the wrong part of the picture.

#### Acceptance Criteria

1. WHERE a Calibration is active for an Instance, THE AGM SHALL compare the Drift_Reference_Area of each 5-second Frame with the Drift_Reference_Area reference stored in the Calibration.
2. IF the comparison shows Camera_Drift, THEN THE AGM SHALL notify the Operator and SHALL record the drift in the Decision_Log.
3. WHILE Camera_Drift exists for an Instance, THE AGM SHALL suspend Region-based decisions for that Instance, including vision tick-offs and the forwarding of Region_Crops.
4. WHEN the Operator recalibrates the Instance camera with the Calibration_Tool, THE AGM SHALL clear the Camera_Drift state and resume Region-based decisions.
5. WHEN the Operator overrides the Camera_Drift state for an Instance, THE AGM SHALL resume Region-based decisions and SHALL record the override and the Operator identity in the Decision_Log.
6. THE AGM SHALL read the drift threshold, covering position, lighting and focus change, from configuration.
7. WHILE Region-based decisions are suspended, THE AGM SHALL continue to apply voice Hint_Requests, gesture Hint_Requests and Stall_Threshold clue selection.

### Requirement 39: Calibration Validity, Versioning and Configuration

**User Story:** As a business owner, I want calibrations versioned and checked before use, so that the AGM does not decide from a missing or outdated calibration.

#### Acceptance Criteria

1. THE AGM SHALL record in each Calibration the game, the camera, the capture date, the author and a version identifier.
2. WHEN the Operator saves a changed Calibration, THE AGM SHALL keep the previous version and assign a new version identifier.
3. THE AGM SHALL read from configuration the list of Tick_Items that require a Region mapping for the pilot game.
4. IF a Calibration lacks a Region mapping for a required Tick_Item, THEN THE AGM SHALL make no Region-based decision for that Instance and SHALL report the missing Tick_Item to the Operator.
5. IF the age of a Calibration exceeds the Stale_Calibration_Period, THEN THE AGM SHALL warn the Operator and record the warning in the Decision_Log.
6. THE AGM SHALL read the Region_Vision switch, the Stale_Calibration_Period, the Region_Change threshold, the Confirmation_Count and the overlap allowance from configuration for each Instance.
7. WHERE no Calibration exists for an Instance, THE AGM SHALL operate without Region_Vision and SHALL record that reason in the Decision_Log.
8. THE AGM SHALL apply the retention period for stored Frames of Requirement 5 criterion 4 to each stored Reference_Image that is not part of the active Calibration.

### Requirement 40: Region Privacy and Mode Interplay

**User Story:** As a data controller, I want only the marked parts of the room sent to a model by default, so that faces and bystanders stay inside the venue.

#### Acceptance Criteria

1. WHERE a model request uses Region_Vision, THE AGM SHALL send Region_Crops with their Region labels and SHALL NOT send the full Frame, unless the configuration enables full Frames for the Instance.
2. WHERE the configuration enables full Frames for an Instance, THE AGM SHALL record that setting in the Decision_Log at startup.
3. WHERE face blur is enabled, THE AGM SHALL blur detected faces in each Region_Crop and each full Frame before sending the image to a model Provider.
4. WHERE Text_Only_Mode is selected, THE AGM SHALL disable Region_Vision, as stated in Requirement 22 criterion 8.
5. WHERE Local_Mode is selected, THE AGM SHALL send Region_Crops only to the Local_Model, subject to the Local_Host_Allowlist of Requirement 21.
6. THE AGM SHALL apply Requirement 5 criteria 4 and 5 and Requirement 18 to each stored Region_Crop.
7. THE AGM SHALL perform the comparison of Requirement 36 and the Camera_Drift comparison of Requirement 38 locally, and SHALL send no Reference_Image to a Cloud_Model.
