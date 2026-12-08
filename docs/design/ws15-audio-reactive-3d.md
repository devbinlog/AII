# WS-15 — Audio-Reactive 3D Experience

"Make Your Sound Visible": generated sound is analysed in the browser and drives 3D objects,
glow and lights through allow-listed mappings.

Branch `feat/ws15-audio-reactive-3d`, worktree `AII-ws15`, from `main` `90b7aab`
(WS-11…14). Mock data mode only. No Supabase, database, migration or WS-10 file touched; no
new package; no external, commercial or uploaded audio; no microphone; no network audio.

## Audit (what existed)

| Area | Finding | Decision |
|---|---|---|
| Audio playback | None. Release tracks carry `audioUrl` / `previewUrl` fields, always `null` in mock data; the page says "Audio preview not available". No `<audio>`, no player. | New engine; nothing to conflict with. Track URLs are not used (external audio is out of scope). |
| `src/lib/engine/audio/analyzer.ts` | 2D Creative Engine `AudioAnalyzer` (AnalyserNode wrapper, bands 20–250/250–2k/2k–16k Hz, fixed-alpha smoothing). Exported, used by no page; 2D pages use `mock-frame.ts` simulated frames. | Evaluated, not reused: no RMS/peak from the time domain, smoothing per call (frame-rate dependent), allocates a new array per frame, owns no context or source. Left unchanged so the 2D engine and its tests keep working. |
| Spatial runtime (WS-12…14) | `SpatialCanvas` per-mount materials; `useFrame` drives idle and one-shot motion on an inner group; frameloop always/demand/never; viewport pauses offscreen/hidden; WebGL fallback. | Extended in place: one `AudioDriver` inside the canvas, offsets on the same inner group and materials. |
| Builder (WS-13) | Edits the immersive scene only; inspector has WS-14 override section; Preview renders `Immersive3DSpace`. | Inspector section + scene "Sound" section; preview gets sound through `Immersive3DSpace`. |

## 1. Audio architecture

```
user gesture ─► AudioEngine (one per tab, src/lib/audio/engine.ts)
                 AudioContext ── AudioBufferSourceNode (generated, looped)
                                   └► AnalyserNode (fft 2048, no internal smoothing)
                                        └► GainNode (volume / mute) ─► speakers
                 read(now) ─► FFT + time domain (≤ 30 /s) ─► extractFeatures ─► smoothFeatures
                                                                    │
SceneAudioPanel (HTML)  ◄── useSceneAudio(scene) ── SpatialAudioInput {source, active, intensity}
                                                                    │
SpatialViewport ─► SpatialCanvas ─► AudioDriver.useFrame ─► AudioReactor.step (pure maths)
                                        ├► SpatialObject inner group: scale × (1 + s), rotation.y + r
                                        ├► BrandMaterial / glTF materials: emissiveIntensity + e
                                        └► SceneLights: intensity × (1 + l)
```

- `src/lib/audio/features.ts`: pure band/RMS/peak extraction and smoothing.
- `src/lib/audio/signals.ts`: three generated programmes (code-synthesised, seeded).
- `src/lib/audio/engine.ts`: context lifecycle, sampling throttle, ownership, page policy.
- `src/lib/spatial/audio-runtime.ts`: pure mapping maths and the per-mount reactor.
- `src/components/spatial/scene-audio.tsx`: hook + HTML panel shared by every page.

## 2. Frequency bands

| Band | Edges | Bins at 48 kHz / 2048 (23.4 Hz per bin) | at 44.1 kHz / 2048 |
|---|---|---|---|
| bass | 20–250 Hz | 1–10 | 1–11 |
| mid | 250–2,000 Hz | 11–85 | 12–92 |
| treble | 2,000–8,000 Hz | 86–341 | 93–371 |

A bin is included when its centre `k · sampleRate / fftSize` lies in `[low, high)`; DC (bin 0) is
excluded; the upper edge is clamped to Nyquist; a band narrower than one bin uses the nearest
bin. Bins are computed from the real `AudioContext.sampleRate` (48 kHz on the test machine).

## 3. Feature extraction

| Feature | Definition |
|---|---|
| bass / mid / treble | mean of the analyser's byte magnitudes in the band ÷ 255 (0 = −90 dB, 1 = −25 dB) |
| rms | √(mean x²) of 2048 time-domain samples ÷ 0.5 (≈ −6 dBFS reads 1), clamped |
| peak | max \|x\| of the window |
| isActive | true only while sound plays (or test features are injected) |

- Smoothing: attack 25 ms, release 180 ms, by elapsed time (frame-rate independent).
  The AnalyserNode's own `smoothingTimeConstant` is set to 0: it smooths per *call*, so old
  energy faded at a rate that depended on how often something read (found by E2E: a 100 Hz
  tone still showed in bass seconds after switching to 1 kHz).
- Non-finite input becomes 0; everything is clamped to 0..1; not playing → zeros.
- Sampling is decoupled from rendering: `read()` runs the FFT at most every 33 ms, renderers
  interpolate through the mapping smoothing. Measured 23–24 samples/s at 60 fps.
- These are energy measurements, not BPM, beat detection, loudness (LUFS) or mood.
  The mean-of-bins measure suits broadband music; a single pure tone fills few bins of a wide
  band, so its absolute band level is small (1 kHz tone → mid ≈ 0.09, 5 kHz → treble ≈ 0.03),
  while the band ranking is unambiguous (others < 0.01). Mappings compensate with sensitivity.

## 4. Mapping contract

```ts
interface AudioMapping { enabled; sourceBand: "BASS"|"MID"|"TREBLE"|"RMS";
  targetProperty: "OBJECT_SCALE"|"MATERIAL_EMISSIVE_INTENSITY"|"OBJECT_ROTATION_OFFSET"|"LIGHT_INTENSITY";
  sensitivity 0..4; smoothing 0..0.95; minValue ≥ 0; maxValue ≤ limit; minValue ≤ maxValue }
Placement3D.audio?: AudioMapping[]          // ≤ 3, one per placement target
Scene3D.audio?: { signal: "pulse"|"shimmer"|"spectrum"; lighting?: AudioMapping /* LIGHT_INTENSITY */ }
```

| Target | Output (runtime offset) | Limit | Max change |
|---|---|---|---|
| OBJECT_SCALE | fraction added to the placement scale | 0.5 (1.5×) | 1.5 /s |
| MATERIAL_EMISSIVE_INTENSITY | emissive intensity added to the effective material | 2 | 4 /s |
| OBJECT_ROTATION_OFFSET | radians around Y | 0.6 | 2 rad/s |
| LIGHT_INTENSITY | fraction added to every scene light | 1.5 | 3 /s |

- Strict zod objects: unknown keys (`expression`, `shader`, `url`, `onBeat` …) fail; zod 4
  rejects NaN and ±Infinity; `signal` is a key of generated programmes, never a URL.
- `output = min + (max − min) · clamp(level · sensitivity)` × effect strength, then smoothed
  and slew-limited. The runtime clamps again, so even data that bypassed the schema cannot
  exceed the limits.
- Material override (WS-14) is untouched: the audio emissive offset is added on top of the
  effective (asset + override) material at draw time.
- **Schema version stays 1.** The fields are optional; every v1 document is still valid.
  Old strict readers would reject the new fields (forward-incompatible), as with WS-14.
- **Published immutability**: sound is published as *new versions* — space v2 and Moonwave
  release v2 (`SPATIAL_SCENE_SOUND_VERSIONS`); the v1 objects stay unchanged, and the
  repository now serves the newest version of a scene. The builder's next draft becomes v3.

## 5. Spatial runtime integration

- Static data (asset, placement, override, scene) is never written. Offsets live in a reactor
  created per mounted canvas (`useMemo([scene])`), so two canvases, pages or placements of
  the same asset never share effects.
- Scale/rotation are applied to the inner group that idle and one-shot animations already
  use; the outer group keeps the stored transform. Emissive is applied per frame to the mesh's
  own material (procedural: declarative per mesh; glTF: cloned per instance) — no shared
  `THREE.Material` is mutated. With all offsets at 0 the declared values are drawn again.
- Stop: offsets glide to exactly 0 (snap below 1e-4); in demand mode the driver keeps
  invalidating until rest, then rendering stops.
- Frame policy: `always` while (idle motion and motion allowed) **or** (sound active and the
  scene has mappings); otherwise `demand`; `never` while offscreen or the tab is hidden.
- The builder's editing canvas never receives audio (no provider), so TransformControls and
  undo history are unaffected; live audio never enters the document or its history.

## 6. Artist space

`/artists/[slug]/space` (v2): "Spectrum" programme. Bass → identity size (≤ +22 %), treble →
identity glow (+1.4) and prism glow (+1.6), mid → Moonwave disc turn (≤ 0.5 rad), loudness →
lights (+80 %). The panel sits after the info panel and the object list: placed above them it
pushed the list down on phones, and the WS-12 Back/Forward test then returned to a scroll
position where the 3D view was offscreen (paused, no frame) — reproduced 4/4, fixed 4/4.
The object list, links and camera controls work with sound off, blocked, unavailable, or
without WebGL.

## 7. Release integration

`/releases/rel_001` (v2): "Pulse" programme (bass-heavy). Bass → identity size (≤ +18 %),
loudness → identity glow (+1.2) and lights (+60 %), mid → disc turn (≤ 0.6 rad). Same engine,
panel and runtime as the space; mappings differ per scene (per page). Release information,
links, tracklist and CTAs are unchanged. Release `rel_002` (no 3D) and the campaign page (3D
without sound) show no sound controls. There is no existing player to conflict with.

## 8. Builder integration

- Object inspector → "Responds to sound": per target a switch ("Size / Glow / Turn follows the
  sound"), band, sensitivity, smoothing, rest/peak values; "Reset sound response" removes the
  field. Scene tab → "Sound": test signal (or none), "Lights follow loudness" with the same
  fields.
- Pure operations (`setPlacementAudio`, `clearPlacementAudio`, `setSceneAudio`): clamping,
  refusals for unknown keys/bands/targets/non-finite values, same reference on no-op, one undo
  step per change, saved through the existing draft API and `validateDocument`.
- Preview uses the real WS-12 viewer with the sound panel. Leaving preview stops the sound.
- Still only the immersive scene is editable; release/campaign scenes are not (not claimed).

## 9. AudioContext lifecycle

- Created lazily inside `play()` (called from a click/keyboard handler), once per tab, reused
  by every page and signal (measured: 1 context after 5 release↔space loops with playback).
- One owner at a time; `release(owner)` on unmount stops the owner's sound (route change).
  Pause = `suspend()` (position kept, resume does not restart); Stop = source stopped +
  `suspend()`. Tab hidden → paused with a message; `pagehide` → stop.
- No `HTMLMediaElement`, hence no `MediaElementAudioSourceNode` that could be created twice.
- Offscreen: visuals pause; the sound keeps playing (the viewer chose to listen) and only the
  15 Hz level meter keeps sampling.

## 10. Browser autoplay policy

Nothing plays or is created before Play (verified: 0 contexts after load, scroll, wheel, keys
and 3D input). `resume()` is requested before the first `await` in the gesture handler. If
the context does not reach `running` within 2.5 s, or stays suspended, the panel shows
"The browser blocked the sound. Press Play again" (role=alert) — never a silent failure. No
Web Audio → "This browser can't play sound here…". Errors → "The sound couldn't start…".

## 11. Performance (dev server, Windows 10, system Edge via Playwright, Intel UHD 630)

| Page | Sound | CPU (TaskDuration) | FPS | Draw calls | Triangles | FFT samples/s | FFT cost |
|---|---|---|---|---|---|---|---|
| Release | off | 6.4 % | 60 | 13 | 10,960 | 0 | — |
| Release | on | 7.0 % | 60 | 13 | 10,960 | 24 | 0.15 ms |
| Space | off | 7.7 % | 60 | 34 | 16,620 | 0 | — |
| Space | on | 8.5 % | 60 | 34 | 16,620 | 23 | 0.14 ms |

- Reduced motion, release: sound off 0 fps (demand, 0.2 % CPU); on 60 fps (`always`, 7.4 %);
  after stop back to 0 fps.
- Offscreen with sound playing: `frameloop=never`, 0 frames, 15 samples/s (meter), 2.9 % CPU.
- No React state per sample: features and offsets live in refs/plain objects; the meter writes
  DOM styles directly at ~15 Hz (4 Hz under reduced motion).
- Route loop ×5 (release → space → release, playing on both): WebGL contexts live 1, canvases
  1, AudioContexts 1, engine idle after each navigation. JS heap 21.9 → 31.8 MB with sound and
  21.9 → 32.2 MB without — the same growth (≈1 MB per loop of two navigations), i.e. the
  pre-existing dev-server growth noted in WS-14, not added by audio. Production mode cannot be
  measured in MOCK_ONLY (the production server refuses mock mode).

## 12. Accessibility

- Play/Pause/Stop are native buttons with visible names ("Play sound"/"Resume sound"); Volume
  and Effect strength are labelled range inputs with `aria-valuetext` (%); Mute and "3D reacts
  to the sound" are labelled checkboxes. Status line `role=status`, errors `role=alert`.
- Sound and visual motion are separate controls (mute keeps visuals; the reactivity switch and
  effect strength keep sound). Reduced motion: no size or turn changes, glow and light at 35 %
  of their range, and the panel says so.
- Flash limiting: attack/release smoothing, per-target slew limits (e.g. glow ≤ 4 units/s),
  bounded outputs, a user strength control. This is an engineering limit, not a certified
  photosensitive-seizure (PSE) analysis.
- axe-core (WCAG 2.1 A/AA) at 1366 px and 390 px, sound off and playing: 0 violations in the
  panel; the release page's 2 colour-contrast hits and 1 label mismatch pre-date WS-15.

## 13. Security and copyright

Generated programmes only (deterministic code, no samples); no external, uploaded or streamed
audio; no microphone permission; signal is an allow-listed key; mappings are strict data
with finite bounded numbers and allow-listed targets; no script, expression or shader; the
interaction allow-list is unchanged; asset ownership, draft/published separation and the GLB
pipeline are unchanged. The development hook `window.__aiiAudio` (feature injection, pure
test tones) is installed only when `NODE_ENV !== "production"`.

## 14. Tests

- Unit/contract (Vitest, +64): bin mapping (44.1/48 kHz, FFT sizes, Nyquist, narrow bands,
  invalid input), band/RMS/peak extraction, silence, NaN/Infinity, smoothing; generated
  signal determinism and spectra (independent DFT); engine lifecycle with a fake context
  (gesture-only creation, reuse, pause/resume/stop, owner release, blocked/hung/rejected
  resume, unavailable, hidden tab, volume/mute, sampling throttle, injection); mapping schema,
  v1 compatibility, v2 = v1 + sound, newest-version repository, resolution copies, override
  preservation, per-page isolation, clamping, reduced motion, slew limit, stop → exact 0,
  reactor isolation; builder ops, undo/redo, save/restore, validator rejection, preview.
- E2E `audio-reactive-3d.spec.ts` (16 tests × 3 projects): REAL AUDIO (gesture policy,
  playback controls, keyboard, touch, route cleanup, hidden tab, pure tones 100 Hz/1 kHz/5 kHz →
  bass/mid/treble, generated pulse → bass mappings); INJECTED + REAL RENDER (canvas pixels:
  identity grows on screen, glow brightens, prism glows, picture restores after stop; static
  material data unchanged); reduced motion; reactivity switch and strength; unavailable;
  simulated autoplay block; no-WebGL; pages without sound.
- Builder (`builder-3d.spec.ts`, appended to the serial edge-only block): mapping edit,
  clamping, undo/redo, scene signal, save → reload, preview with real sound driving the draft
  mapping, history unaffected, fan space unchanged, reset.

## 15. Known limitations

- Mock only; mappings for the release scene come from fixtures (no release builder).
- Generated test programmes only; real tracks need licensed audio and a storage decision.
- Mean-of-bins band energy under-reads narrow tones (by design; see §3).
- Firefox, Safari/WebKit, real phones and screen readers: not run. Touch is emulated.
- Offscreen, the level meter keeps sampling while sound plays (cheap, measured above).
- Production-build CPU/heap: not measurable in MOCK_ONLY.

## 16. Future audio roadmap

1. Licensed track playback (one `MediaElementAudioSourceNode` per element, guarded by a
   WeakMap) with signed URLs from storage, behind the same engine and panel.
2. Release scene editing in the builder; per-track mappings.
3. Optional onset/beat estimation as a separate, clearly labelled feature.
4. Supabase: mappings are part of the published scene document; no new table needed.
5. Production-mode performance baseline once a non-mock data mode can run.
