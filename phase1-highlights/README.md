# ClipGen AI · Phase 1 · step 1 — automatic highlight detection (`phase1-highlights/`)

Open: `https://akshxt10.github.io/clipgen-ai/phase1-highlights/`

Builds on the confirmed speech-caption checkpoint (`phase0-speech/`, passed on iPhone 15 with Whisper base.en).
`phase0/`, `phase1/` and `phase0-speech/` are **not modified**. This page imports the video engine and the recognizer
straight from `../phase0-speech/`, so the passed pipeline is reused, not rebuilt.

## What it does (all on the device, ₹0, nothing uploaded)
1. Opens your video (mounted, not copied) and extracts 16 kHz mono audio (same call as the caption test).
2. Measures loudness every 0.25 s.
3. Recognizes speech with word timestamps (same Whisper files as the caption test).
4. Scores and picks clips with `analyze.js` — the backend's already-tested scoring/selection code, unchanged
   (a test fails if the copy ever drifts from `backend/src/analyze.js`). Signals: loudness/peaks/variation, speech rate,
   hook / question / emotion / surprise / humour / information / story cues, sentence + pause completeness, length fit.
5. Shows ranked clips with a score, labels, plain-language reasons, transcript, time in your video, a loudness map and a
   Preview button (plays that part of your original video).
6. Automatic checks: clips in range, no overlaps, cuts fall between words, clip text equals the words inside it.

## Quality pass (after the first real-iPhone test of IMG_4714.mov)
Real-device feedback: some clips ended mid-sentence ("…the ad-"), one transcript was garbled, and a clip claimed scene cuts although
no scene detection had run. Fixes in `analyze.js` (shared with `backend/src/analyze.js`, kept identical by a test):
- **Whole sentences.** Units cut only by the length rule are now marked as forced mid-sentence splits. A clip that ends on one, or on a
  dangling word / dash / comma ("the", "and", "ad-"), or starts right after one, has its score scaled down and shows a ⚠ warning.
  Clips that end on a full stop are preferred.
- **Transcript reliability, indirectly.** Whisper cannot tell us which of its words are wrong, and the recognizer used here does not return
  per-word confidence, so this is NOT error detection. Used instead: words timed over near-silent audio, implausible word lengths, and
  runaway repetition. A clip scoring low on these is scaled down and shows "Transcript may be unreliable". If a recognizer ever supplies a
  per-word confidence `p`, it is used. An ordinary mis-hearing (e.g. "soil" for "so") is not detectable and will still get through.
- **Truthful reasons.** Scene-cut reasons and scene weight exist only when cuts were detected. This page does not run scene detection, so it
  never shows one. When cuts exist, the reason states the real count inside the clip.
- **Hard limits.** Clips always stay inside the video, within your shortest/longest length (padding can no longer push past the maximum),
  and never overlap (the "More clips" setting used to allow 10% overlap; it no longer does).

## Fewer clips than requested (after the second iPhone run)
Run on IMG_4714.mov (45 s narration) returned 1 clip for "3 clips": only one moment scored above the cutoff, and the page did not say so.
Now: the results say "N of M requested clips scored above the cutoff", and next-best moments from a more permissive pass are listed after them,
labelled **weaker** (never overlapping the strong ones). If none exist it says why and what to try.
Correction: the "…ad -" ending seen in the first test report was the REPORT cutting each clip's text at 140 characters, not necessarily a real
clip boundary. The report now carries the full clip text. (The mid-sentence protections from the quality pass are still real and tested.)

## Selection-quality fix (after the third iPhone run: "highlights-v3", IMG_4714.mov, 82 words)
The report returned Clip #1 = 0–27.9 s (score 50, "almost the whole opening") and Clip #2 starting with "So,". Root causes found in the old `analyze.js`:
1. Loudness and speech rate were **rank-normalised** inside the video, so a video where everything is equally loud still had a "loudest" part, and
   the loud intro/narration got full energy credit.
2. Sentence structure (clean start/end, length fit, completeness) was **additive evidence**, so a long run of whole sentences scored well
   with no interesting content at all, and longer windows (more sentences) won.
3. A "So," start cost only a small penalty; "Mr." was split as a sentence end; intro ("today I am going to…") and sign-off ("thank you, bye")
   were treated like content; the page then relaxed the settings and padded the list with "weaker" clips to reach the requested count.
4. Scene detection never ran, so the picture contributed nothing.

What changed (`analyze.js`, shared with the backend and kept identical by a test; `scenes.js` is new):
- **Absolute evidence, not ranks.** Delivery is measured in dB above this video's own normal speech level; if every passage is equally loud,
  nothing counts as emphatic. Loudness alone can never make a clip when there is a transcript (a content-evidence gate), and "Energetic" is
  shown only with the measured dB in the reason.
- **Structure only scales down** (sentence start/end, focus, intro/outro talk, plausible transcript, a long pause inside = two moments).
  A clip longer than 60 % of the maximum must be interesting all the way through. More than 6 s of silence never sits inside one clip.
- **Strong vs weaker, kept apart.** Strong clips need real evidence, a clean start (no "So / And / But…", not mid-sentence) and a full-sentence ending.
  Weaker candidates (some evidence, one strong gate missed) are listed in their own section, unticked, with ⚠ notes, at most 3, never overlapping. No relaxing, no padding:
  if only one moment is good you get one; if none, the page says **"No strong highlights found"** with measured reasons (delivery spread in dB, cue words found,
  intro/sign-off lines, rejection counts).
- **Whisper errors, honestly.** There is still no per-word confidence from this recognizer and none is invented. Indirect signals only: words over near-silence,
  repeated words, broken fragments ("ad -op"), long stretches with almost no ordinary function words. These reduce the weight of text evidence and are shown as warnings.
  Ordinary mis-hearings remain undetectable.
- **"Mr." / "Dr." / initials** no longer end a sentence.
- **Continuous narration** (no real silence) no longer breaks the speech-level baseline.
- **No transcript:** only the sound can be used, so the result is tagged `loudness-only` and shown as "Loudness-only guesses", never as highlights.

### Scene detection (`scenes.js`, new — really runs, or says it did not)
The video is opened in a hidden `<video>` (the browser's decoder, nothing copied or uploaded), seeked to at most 150 moments (≥ 0.5 s apart), each drawn on a 64×36 canvas
(~350 KB in total). A cut = a large average pixel change **and** a different brightness histogram **and** clearly above the local normal (so a pan or handheld shake is not a string of cuts).
Time limit 75 s (it thins the sampling if seeks are slow, and stops with "partial" if still too slow). Each seek is verified (a video that stays at 0 s is not reported as "no cuts").
Result states: `ran` / `ran partly` / `not run: this browser could not read the picture (reason)` / `failed` / `not run: you turned it off`. Scene cuts reach the scoring only if it ran.
It only notices that the picture changed. It does **not** understand faces, action or what is shown. Tested in headless Chromium on synthetic videos with ffmpeg (hard cuts found at the right
times; a pan and a moving picture give none); **iPhone Safari is untested**: if it makes Safari stop, untick "Look at the picture for scene changes" (the recovery banner says so).

### Picture activity (after the fourth iPhone run: 90 frames, 0 cuts, 91 % of words on sound, 0 strong / 0 weaker)
Zero cuts does not mean nothing visual happened, so `scenes.js` now also measures **how much of the picture changes over time** and **gradual changes**, from the same 64×36 frames (no extra memory):
- **Activity** = the share of pixels that changed by ≥ 24/255 between neighbouring samples (scaled to a 0.5 s step). **Gradual change** = the brightness histogram of the next ~2 s differs clearly from the previous ~2 s without a hard cut (fade, dissolve, change of place). A pan or constant movement does not change the histogram, so it is neither a cut nor a gradual change.
- **Pixels only.** It cannot tell a person from a game character or an action from a camera shake, and the page says so ("pixel change only, nothing in the image is recognised"). No model is used, so nothing depends on WebGPU/WebCodecs.
- **Used only relative to the same video** (median and spread of its own activity): a constantly busy picture (continuous camera movement, busy game) is level and counts for nothing; a nearly static picture gives no signal and is reported as "almost static"; a single flash is ignored (a clip needs a quarter of its moments clearly above normal and busier than 60 % of the video).
- **Combined, never alone.** It adds a modest amount of evidence next to speech and audio evidence. A clip still needs speech content evidence (the content gate), a clean start and end, and the same intro/sign-off, connecting-word, length and no-overlap rules. A fixture passage that is only a *weaker* candidate on speech alone becomes a *strong* clip when the picture is clearly busier than usual at that moment; the same passage stays weaker when the picture is uniformly busy, flashes once, or is busy somewhere else. Boring speech with a busy picture is still "no strong highlights", and the reason says so.
- Status stays honest: ran / ran partly / not run (reason) / failed / turned off. Picture data is passed to scoring only if the step really ran. Tested in headless Chromium on synthetic videos with known motion, hard cuts, a cross-fade, a pan and a static picture. **iPhone Safari is still untested for this.**

### Best coherent segments (after the fifth iPhone run: 83 words, flat narration, 0 strong / 0 weaker)
A narrated, even-toned video can be perfectly usable and still have no *dramatic* highlight. The strong-highlight bar is **unchanged**. When **no strong highlight exists** (and there is a transcript) the page now adds a **separate** section, "Best coherent segments", chosen by `coherentSegments()` in `analyze.js`:
- **What it looks for** (counted from the transcript, with the words shown as evidence): events moving forward (`then`, `walks`, `pauses`…), an arrival or reveal (`comes`, `finds`, `speaks`…), description (sensory / scene wording, `-ly` manner words), useful information (steps, figures), or a question that is answered. A passage needs at least one of these, one subject carried from sentence to sentence (shared words or a pronoun that picks the thread up), and whole sentences.
- **What it refuses**: intro talk ("Today I am going to…", "let's start"), sign-offs ("that's all for today", "thank you", "bye"), a start on a connecting word (`so`, `and`…) or on a pronoun that points back at something unseen ("He is close…"), an ending that is not a full stop, filler or near-silent stretches, pauses over 3.5 s, a garbled sentence at either edge, and anything over 70 % of the video. It picks passages by average quality, not length, so the longest passage is not favoured.
- **Not evidence here**: loudness and picture activity (a test proves the same text gives identical segments whether the audio is flat, loud or swelling).
- **Confidence is "low" or "medium", never "high"**, with the reason shown. The recognizer gives no per-word confidence (none is invented). Confidence drops to low when: the smaller `tiny.en` model was used, a sentence inside shows garbling signs (broken fragments, near-silent word timing, repeats, almost no ordinary words), the passage is shorter than your minimum, or there is only one clear kind of content. A segment shorter than your minimum (down to half of it, at least 6 s) is allowed but says so.
- **Honest labels**: the section says these are not highlights and that nothing is unusually emotional, surprising or emphatic. If a transcript is largely garbled, or every passage fails these rules, nothing is listed and the verdict explains why. A weaker candidate sitting on a coherent segment is not listed twice. One clip is still exported at a time; memory protections are unchanged.
- Tests: `tests/coherent.test.mjs` (the real 82-word transcript as a regression fixture with generated, varied timings — no expected timestamps are hard-coded). **Whether these segments are good on your iPhone is not verified until you test it.**

### Sound check and speech gate (after the bear clip IMG_4563.mov: no talking, no music → "[MUSIC PLAYING]", 2 words)
**Root cause (reproduced in `tests/speech-gate.test.mjs`).** Speech recognition invents text on audio with no speech ("[MUSIC PLAYING]", "[BLANK_AUDIO]", "Thank you."). With word timestamps the tag arrives split over several chunks (`"[MUSIC"`, `"PLAYING]"`), and the existing caption filter in `phase0-speech/captions.js` (left untouched on purpose) only drops a chunk whose brackets open and close in the same chunk. Both halves slipped through as "2 words". The recogniser also ran on every video with no check that there was any speech.

**What changed (Phase 1 only):**
- `audio-class.js` — a **sound check** with no model and no download: silence / ambient / music / speech / mixed / unclear per 0.5 s, from measured features (level, syllable-rate rhythm, loudness depth, pitch, tonal peaks, beat, voice-band share, spectral change). The report shows the numbers. **Confidence is "high" only for silence (a direct level measurement); everything else is "medium" at best, usually "low".** A single steady tone or hum is not called music.
- `speech-gate.js` — removes sound tags even when split across chunks (recorded as the recogniser's **claims**, never as evidence: a "[MUSIC PLAYING]" tag does not prove music, only the sound check speaks about the audio), and removes stock phrases / repetition loops ("Thank you.", "Thanks for watching", "you you you", "subtitles by …") **only where the sound under them is not speech-like**. Everything removed is listed in the report.
- **Speech recognition is skipped** when ≥85% of the time is silence/ambient and nothing scores as speech-like. (That first rule, "doubt → it still runs", was **replaced** by the stricter gate below: doubt now skips it.) Tick **"Always run speech recognition"** to force it. If you decline nothing else changes.
- Video with no speech: the verdict says what the sound is and why nothing is listed; no "loudness-only guesses" are made from wind or room tone. Picture-based highlights for videos without speech are **not built yet** (planned, not started).
- Report lines: `SOUND CHECK`, `SOUND EVIDENCE`, `SOUND CAVEAT`, `SPEECH RECOGNITION: ran/SKIPPED`, `SPEECH GATE`, `RECOGNISER CLAIMED MUSIC … UNVERIFIED`.

### Stricter speech gate and the YAMNet sound model (after the real bear run: "speech share 0.32, 7.5 s speech-like, 'Good night, other mom guys.'")
**Why the bear audio counted as speech.** The first sound check scored "speech" from loudness rhythm and loudness dips alone (65% of the score) and never required a voice. Synthetic rhythmic non-speech with no pitch at all (chewing/rustling bursts at 3–4 per second) scored as speech for the whole clip. And "when in doubt, run Whisper" sent anything speech-like to the recogniser.

**What changed (still inside `phase1-highlights/` only):**
- **Rhythm, pitch or loudness alone never start speech recognition.** Whisper runs only when the speech verdict is **credible**, or when you tick "Always run speech recognition". **Uncertain → skipped.**
- **Simple check (no download):** speech now needs a pitched voice. Credible = ≥ 4 s in runs of ≥ 6 consecutive speech windows that carry pitch, ≥ 15% of the clip (or ≥ 10 s). The cost is recall: speech in wind or short speech after silence/footsteps is often skipped by default (measured on synthetic sound in `tests/audio-class.test.mjs`). The label can no longer say "speech" unless the verdict is credible.
- **YAMNet (optional, one-time download, on-device):** tick "Use the sound model". `yamnet.js` downloads the model (7,495,175 bytes, SHA-256 checked) and its class names, stores them in the browser's cache, starts ONNX Runtime Web (WebAssembly, 1 thread), runs a self-test, scores the audio, and **releases everything before the speech model loads**. Progress, retry (2 retries with back-off), a damaged-cache repair, and "Remove the stored sound model" are in the page. `yamnet-frontend.js` makes the log-mel input; `yamnet-labels.js` groups classes **by name**; `sound-evidence.js` turns scores into a verdict: window score ≥ 0.5 and not beaten by music, runs of ≥ 4 windows (≈ 2.4 s), ≥ 3 s total and ≥ 10% of the clip (or ≥ 10 s), mean ≥ 0.55. Animal / environment / movement / music labels are **reported separately and never count as speech**.
- **Raw vs trusted:** the report shows `RAW RECOGNISER OUTPUT (NOT TRUSTED)` exactly as the speech model wrote it, separately from `TRUSTED TRANSCRIPT` (after the gate, what scoring used). If you force recognition over audio that is not credible speech, the transcript is labelled `UNVERIFIED`.
- Report lines added: `SOUND MODEL`, `SPEECH EVIDENCE` (verdict, **credible** seconds vs speech-**like** seconds, why), `OTHER SOUNDS (YAMNet…)`.

**NOT verified (read before trusting it).**
- The real YAMNet model, the class-name file, the model URL's CORS headers and onnxruntime-web 1.17.1 running this fp16 model on iOS 18.7 could **not** be tested here (no network in the test sandbox). Tests use stand-ins and say so. The page's self-test and report show what really happens on the phone.
- The mel front-end matches an independent numpy implementation of the published formulas (`tests/ref/yamnet_frontend_ref.py`); it was not checked against TensorFlow or the real model.
- The thresholds above are hand-chosen. No real speech recording has been tested at all, and the only real audio tried was a dozen short non-speech sound effects (`tests/real-audio.test.mjs`).
- **Download sizes (shown separately on the page and in the confirm question):** sound model ≈ 7.5 MB (7,495,175 bytes, checksum-verified) + ONNX Runtime engine ≈ 10 MB (a copy of `ort-wasm-simd.wasm` is listed as 10 MB; the exact size for 1.17.1 was **not measured**) = ≈ 17.5 MB, one time. Nothing downloads until you tick the box, tap Find highlights **and** confirm; cancelling continues without it. The model and class names are kept in the browser's Cache Storage (the page has a Remove button, which also withdraws the remembered consent); the engine is kept only by Safari's own HTTP cache, which this page cannot clear (Safari settings can).

**Honest limits.** The classifier's thresholds are hand-set and were tested on **synthetic** sounds only (`tests/synth.mjs`: noises, music-like, a crude speech model). **It has not been tested on any real recording**, so its real-world accuracy is unknown. Known weak spots: speech buried in wind can be labelled music; crowd babble, singing and bear growls are untested; a very quiet, steady real-world scene might be called silence. The skip rule is deliberately cautious for that reason, and the checkbox overrides it.
Tests: `tests/audio-class.test.mjs`, `tests/speech-gate.test.mjs`, and new page tests (silent / ambient / forced / music / speech-like).

## Memory safety and crash recovery (after a real-iPhone run stopped during “Recognize your speech”)
The cause on that phone is NOT confirmed (the sandbox cannot see iPhone memory). Two likely contributors were removed, and recovery was added:
- The video engine stays loaded while Whisper loads → it is now released right after the audio is extracted.
- All the audio went to Whisper in one call → it is now recognized in parts of ~20 s (never more than 27 s), cut at the quietest moment
  near each target so a word is not sliced. Each part's start offset is applied to its word times, so the timeline is exact
  (a test proves chunked output equals a single pass). The speech engine is rebuilt every 4 parts to give its memory back.
- Every finished part is saved (localStorage, 24 h, tied to the exact file + settings + model). After a crash, choose the same video again
  and tap Find highlights: saved parts are reused and only the rest is recognized. Another video, other settings or another model never reuse them.
- The page writes breadcrumbs as it runs. After a crash the next load says which step and speech part it stopped in, whether the page was in
  the background / phone locked, how many parts were saved and what to do, restores your settings, and offers the smaller model.
  Closing or reloading the page is told apart from a silent kill. The screen-lock request is renewed when Safari comes back to the front.
- Limits: if the phone is short of memory, the smaller model may still be needed; I cannot promise this fixes your phone until you re-test.
  Resume needs the same file re-selected (Safari cannot keep a file across reloads).

## MAKE SHORTS — one tap from a video file to finished vertical Shorts (`shorts.js`, `highlights-v6-makeshorts`)

Choose a video file, pick **3 or 5** Shorts and how much of the video to use (first 1 / 3 / 5 / 10 minutes), tap **✨ MAKE SHORTS**. The page then
1. analyses the speech on the phone (the same Whisper pipeline and scoring as “Find highlights”, unchanged),
2. takes the top moments, 3. cuts each as a 720×1280 9:16 MP4 with the recognised words burned in (the same export code, one clip at a time),
4. shows one overall progress bar plus each Short's own progress, and gives Download MP4, Share / Save per Short and “Share / Save all”.

Rules (`shorts.js`, tested): only **strong highlights** are made; if there are none, the vetted **best coherent segments** (labelled “not highlights”);
**weaker candidates and loudness-only guesses are never made**; nothing is padded (asked for 5, found 2 → 2); a moment whose own automatic check failed
is skipped; no usable transcript → no Shorts and nothing invented. Cuts start and end on whole sentences because the analyser only accepts such moments.
“Let me review the moments first” stops after the analysis so the moments can be previewed and unticked. A failed Short shows its error; **Retry** makes only
the missing ones (speech is not recognised again). The big Cancel button keeps finished Shorts.

A pasted link is **not** treated as a media file: the page works from a video file on the phone. There are no ownership or permission questions.
The old controls (start time, exact length, pickiness, scene changes, sound model, “Find highlights only”) are under **Advanced settings**.

NOT verified on a real iPhone: the whole flow, the time it takes for 3, 5 or 10 minutes of video, Safari's download and share sheet for the finished files,
and caption accuracy on real speech. The tests use stand-ins (native FFmpeg, fixture words) and prove the page wiring, the selection rules and the output files.

## Honest limits
- Scores are **heuristics**, not human judgement. The automatic checks prove the clips are well-formed, not that they are good.
  Whether they are good highlights is your call (the page asks).
- English cue lists (hooks, emotions …). Other languages fall back mostly to loudness/rate.
- Scene detection only sees that the picture changed; whether it works on iPhone Safari is unconfirmed until you test it.
- If nothing qualifies, the page says "No strong highlights found" with reasons (when there is a transcript it may then list **best coherent segments**, clearly labelled as not highlights). Settings are never relaxed and the list is never padded.
- If no usable transcript, it uses loudness only and labels the result.
- Window is capped at 600 s per run; recognition speed on a phone is measured by the report, not assumed.
- Chunk-border words: a word cut by a part border can lose its tail; cuts are placed in pauses to make this rare.

## Tests (`node --test phase1-highlights/tests/*.test.mjs`)
- Sound model: `yamnet-frontend.test.mjs` (numerics vs an independent numpy reference), `yamnet-loader.test.mjs` (consent, progress, checksum, cache, retry, failures, cleanup — stand-in network/runtime), `sound-evidence.test.mjs` (verdict rules on hand-made score matrices), `real-audio.test.mjs` (12 real non-speech sound effects, skipped if absent), and page tests for the consent / gate / release / failure / override flow. **None of these runs the real YAMNet model.**
- `logic.test.mjs`: drift guard, loudness maths, ranking on a labelled synthetic signal + fixture transcript, determinism, audio-only mode, silence → zero clips, clip checks.
- `page.test.mjs`: the real page in headless Chromium with stand-ins (native ffmpeg for the engine, fixture words for the recognizer).
  Also: offset start, nothing recognized, short clip, silent video, blocked CDN, no audio track, the real 82-word transcript, scene detection ran / could not run / turned off.
- `selection.test.mjs`: the real 82-word transcript and the edge cases (long opening, quiet-but-meaningful, loud-but-uninteresting, connecting-word start, garbled text, no-good-highlight, scene cuts alone).
- `visual.test.mjs`: picture activity combined with speech/audio (steady narration + busy picture, uniform/flash/elsewhere activity, static picture, no transcript, intro/sign-off, connecting words, no useful moments, the exact 82-word transcript).
- `audio-class.test.mjs`, `speech-gate.test.mjs`, `synth.mjs`: sound check and speech gate on synthetic sounds.
- `coherent.test.mjs`: the coherent-segments fallback (real transcript regression, loudness independence, garbled / filler / intro-only inputs, separation from strong clips).
- `scenes.test.mjs`: cut detection, failure/partial/cancel paths with a fake browser, and the real sampler in Chromium on synthetic videos.
Real Whisper recognition and the quality of picks on real content are **not** testable in the sandbox.

## Step 2 — export the chosen clips as 9:16 MP4s (`export.js`, new)
Each clip card has an **Export this clip** tick box (strong clips ticked, weaker ones not), then **Export selected clips**.
For every ticked clip, on the phone, nothing uploaded:
1. **Cut** from the original video at the clip's exact start/end (analysis start + clip start; the length is floored, so it never runs past the requested end or past the analysed part).
2. **9:16, 720×1280** with the same centre-crop + scale filter as the passed speech-caption export.
3. **Captions** from the words Whisper already recognized (no second recognition). Words are shifted so the clip starts at 0 s; a word belongs to a clip when its middle lies inside it;
   times are clamped to the clip, so no caption can appear before its speech or outlive the clip. Same ASS/libass karaoke captions and bundled Poppins font as the passed export.
   No words inside a clip → exported without captions and the card says so (nothing is invented).
4. **H.264/AAC MP4**: the encoder arguments are identical to the passed export (a test compares them token by token against `phase0-speech/app.js`).
5. **Checked before it is offered**: the file's size/codecs/length are read back (must be 720×1280 H.264/AAC, never longer than requested), one frame is decoded from the output, and
   a caption-visibility check compares an exported frame with the same source frame (it says "inconclusive" for fast-moving pictures instead of guessing). A clip that fails the check shows an error and **no** download.
6. **Download MP4** (a normal download link with a real file name; iPhone Safari puts it in Files → Downloads) and, only if the browser supports sharing files, **Share / Save …** which opens the share sheet
   (normally with “Save Video” for Photos and “Save to Files”). **Direct saving to Photos is not implemented**, and neither the download nor the share sheet has been confirmed on a real iPhone yet.

Memory: one clip at a time; a **fresh video engine per clip, terminated afterwards** (WebAssembly memory only grows, so this is how it is handed back); the source is mounted in place, never copied
(if mounting fails the export refuses rather than copying a big video); Whisper is not loaded; the analysis audio is freed before export; each finished clip is kept only as a file (Blob), not as extra buffers.
Cancel keeps finished clips and drops the running one. A failed clip does not stop the others; **Export** again retries only what is missing. If the engine cannot start at all, the rest are not tried.
If Safari kills the tab during export, the next load says which clip it was. Limit: after a finished analysis the saved speech parts are cleared, so after a crash the video must be analysed again (about a minute) before exporting.

Tests: `tests/export.test.mjs` (maths, the Phase 0 filter/encoder drift guard, queue logic, and NATIVE ffmpeg/libass + OCR proving exact start/end by picture and audio, 720×1280 H.264/AAC, caption times on the clip clock, no captions outside)
and `tests/export.page.test.mjs` (the real page in Chromium: select, export, real MP4 files, download link bytes, sequential engines, cancel, failure + retry, no-words clip, share stub, crash message).
Stand-ins: native ffmpeg instead of FFmpeg.wasm, fixture words instead of Whisper. They do not prove behaviour on an iPhone.

## YouTube link (recognised and previewed, never fetched)

The page has a YouTube link box. It validates the link (`youtube.js`: watch, youtu.be, shorts, live, embed; start time; playlist, channel, clip and non-YouTube links are refused with a reason), shows the video ID, offers a **Preview** inside YouTube's own player (`youtube-nocookie.com/embed/ID`, playback only, loaded only when tapped) and an "Open on YouTube" link, then sends the person to the video-file chooser. MAKE SHORTS is unchanged and still works only from a file. The report gets one line: `YOUTUBE LINK: video ID … · reference only: nothing was fetched from YouTube`.

**Why a link is not a source** (YouTube's own documentation, checked December 2026):
- The IFrame Player only plays; the page never receives the picture or sound.
- The Data API returns metadata only and needs a Google Cloud API key.
- `captions.download` needs OAuth permission to edit that video's captions (the owner) and returns text.
- Downloading, caching or storing YouTube audio/video through any other technology, scraping and undocumented endpoints are prohibited by the YouTube API Services Developer Policies (III.E.1, III.E.6, III.D.7, III.I.7, III.I.14). A free server that fetched the video would be exactly that, so none is built.

`youtube.js` makes no network request (a test fails if it ever uses fetch or a downloader/undocumented endpoint). The only new outside request is the Preview iframe, and only after a tap.

**Not yet verified on a real iPhone:** the Preview player playing in Safari (embed referrer rules), the "Choose the video file" button opening the Files picker, pasting from the Share sheet text, layout of the link box.

## Source handoff (YouTube link → video file → MAKE SHORTS)

The top card is now one flow: an optional YouTube link, then the video file, then MAKE SHORTS (unchanged).
- **Source card** (link recognised): video ID, kind, start time; a **PREVIEW** box (YouTube's own player, playback only) next to a **PROCESSING** box that says the link cannot be processed and turns green with the file name once a file is chosen; a three-step tracker (link → video file → MAKE SHORTS); one prominent "Choose the video file" button.
- **Title:** not shown from a lookup. The documented route (Data API) needs a Google Cloud API key, and I found no YouTube developer documentation for the oEmbed address, so nothing is fetched; the card says "Not looked up. The preview player normally shows it." (`youtube.js` `TITLE_TEXT`, `ACCESS_METHODS` entry `title`).
- **File card** (`source.js`): name, size, length, "Replace file" (locked while the generator is busy). Empty or clearly-not-video files are blocked with a reason; files of 500 MB or more get an honest "not tested on a phone" warning (2 GB: "very large"); at start the page reads the first bytes and, if Safari cannot (for example an iCloud video still downloading), says so and starts nothing.
- **Guide** ("How to get a video file", opens when a link needs a file): your own upload via YouTube Studio → Content → menu → Download (YouTube's help page lists computer steps only; MP4 720p/360p; own videos only; five downloads per video per day), Google Takeout, a video already on the phone, and what does not work (the link itself; offline downloads in the YouTube app are encrypted and play only there). No third-party tools or workarounds are mentioned.
- **iPhone layout:** 44 px tap targets, nothing wider than the screen at 320/375/390/768 px (tested in headless Chromium, not on a phone).

**Not yet verified on a real iPhone:** the layout and tap sizes on the actual device, the Files picker from Choose/Replace, the hidden file input in Safari, whether the preview player shows the title, the large-file warning with a real 500 MB+ video, and the iCloud "cannot read" message.

## URL providers (paste a link → real video bytes → MAKE SHORTS)

`providers.js` is a small adapter registry: each adapter recognises a link, validates it and says what ClipGen can honestly do with it (`ready`, `preview-only`, `needs-setup`, `unavailable`). Only a **direct video-file link** is `ready`; its `access` step is `download.js`, which downloads the file in the browser and returns a `File` for the existing MAKE SHORTS engine (unchanged).

**Direct link flow:** paste `https://…/video.mp4` (also .mov, .m4v, .webm, .mkv) → "Direct link" card → "Get the video and MAKE SHORTS" → progress (size, percentage) with Cancel → the file appears in the file card ("downloaded from host") → the normal MAKE SHORTS run. If you tick "review first", it stops after the analysis as usual.

**What the download does:** one plain GET, no cookies, no login, no referrer, no custom headers; read as a stream; cancellable; capped at 300 MB (the whole file is held in the phone's memory while it downloads; larger files are untested); checked by the file's own first bytes (MP4/MOV/WebM/MKV signature), not by what the server claims; web pages, fake videos, empty files and oversized files are refused and nothing is kept. If the website does not send CORS headers the browser refuses the read: the page says so and offers the file route. It never uses a proxy or any workaround, and never tries another address.

**Provider research (December 2026; documentation read, hosts not reachable from the build sandbox, so no real host was tested):**

| Provider | Real bytes? | What it needs | Status here |
|---|---|---|---|
| Direct MP4/MOV/WebM URL | yes (the link is the file) | host must send CORS headers; no key, no OAuth, no cost | **ready** |
| Vimeo API | yes: `download` links (24 h) and `files` links, both redirects to Vimeo's CDN | developer app + token with public, private and video_files scopes; Vimeo's help says tokens do not belong in browser code; free members cannot enable downloads; the docs read say nothing on other people's videos or CORS | needs-setup (not built, untestable here) |
| Google Drive API | yes (`alt=media`) | OAuth scope such as drive.readonly (restricted scope); the docs read do not say an API key alone works | needs-setup |
| Dropbox / OneDrive | probably | sign-in through an app registered for ClipGen; not verified in detail | needs-setup |
| YouTube | no (embed plays only; Data API is metadata; downloading is prohibited by the developer policies) | — | preview-only |
| TikTok, Instagram, Facebook, X, Twitch, Dailymotion | no documented, permitted route from a post link (from knowledge, not re-verified today) | — | unavailable |

No secrets are in the page, and none are needed for the direct route. A Vimeo token would have to live outside the page (for example in a small free server such as a Cloudflare Worker); that needs your account setup and a real token to test, so it is not included.

**Not yet verified:** which real websites send CORS headers for their video files (the deciding factor), the download on an iPhone over mobile data/Wi-Fi, memory use at 100–300 MB in Safari, and the speed of the whole link → Shorts run.
