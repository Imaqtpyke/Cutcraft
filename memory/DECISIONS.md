# Approved Decisions

## Phased Delivery (V1 First)
- **Fact/Decision:** Start with a rock-solid V1 before layering on heavier advanced motion graphics or generative B-roll.
- **Context:** User confirmed V1-first approach on 2026-11-21.
- **Date:** 2026-11-21
- **Status:** Active

## Content Categories Supported
- **Fact/Decision:** Support talking-head/educational, gaming, and vlog/cinematic editing styles from the start via category-aware AI director presets.
- **Context:** User confirmed all three categories are needed.
- **Date:** 2026-11-21
- **Status:** Active

## Persistent Memory Enabled
- **Fact/Decision:** Maintain project context and decisions in `memory/*.md` files.
- **Context:** User confirmed creating memory files on 2026-11-21.
- **Date:** 2026-11-21
- **Status:** Active

## V2 Motion Graphics & Transitions Architecture (FFmpeg + libass)
- **Fact/Decision:** Use FFmpeg `xfade`/`acrossfade`, 2x supersampled `zoompan`, and `libass` `\p1` vector motion graphics + animated progress bar instead of Remotion/headless Chromium, and remove the redundant `gemini-3.5-transcribe` call in favor of single-pass multimodal `gemini-4-hydrogen`.
- **Context:** Fits cleanly inside the 4 GB RAM / 0-swap container while delivering transitions, camera motion, safe-zone-aware callout cards, modern fonts, and lower API quota usage. Approved by user on 2026-11-21.
- **Date:** 2026-11-21
- **Status:** Active

## V3.0 Video-Only Focus, Hybrid Groq/Gemini & Instant Preview
- **Fact/Decision:** Removed Story Sequence (`storyPipeline.ts`, `storyboardParser.ts`, and all upload/UI/API branches) to focus exclusively on video editing; integrated Groq (`whisper-large-v3-turbo` + `llama-3.3-70b-versatile` / `llama-3.1-8b-instant` via native `fetch`) alongside Gemini visual directing, added 1/3/5 multi-clip extraction, instant browser timeline preview, dynamic `cropX` to `cropXEnd` panning, and FFmpeg input-seeking.
- **Context:** Explicitly requested and approved by user on 2026-11-30; `GROQ_API_KEY` configured server-side via Secrets (`.env.example` updated), with automatic Gemini fallback when absent.
- **Date:** 2026-11-30
- **Status:** Active

## V3.1 Two-Step Clip Discovery, Model Switcher & Face-Safe Portrait Framing
- **Fact/Decision:** Removed all sprite/cat chatter bubbles and left-side dock station text, replacing them with an `AI Model` switcher (`Gemini 4 Hydrogen` | `Gemini 3.1 Flash Lite`) persisted in `localStorage`. Multi-clip runs (`clipCount > 1`) pause at `selecting_clips` after lightweight discovery so users preview and check which clips to edit via `ClipSelectionView` (`POST /api/jobs/:jobId/compile-clips`) before spending directing/rendering tokens. Updated portrait `talking_head` renders and live preview with forehead-clear hook cards, chest-level compact badges, automatic `split_stage` grid backdrop on large cards, gentle zoom/pan caps, and sentence-boundary duration top-up.
- **Context:** Explicitly approved by user on 2026-11-30.
- **Date:** 2026-11-30
- **Status:** Active

## V3.2 Clean Dock Controls & Music Montage Mode (Pixabay + Noisy.la)
- **Fact/Decision:** Removed the redundant `Model` button from `StudioDock` bottom controls so model switching lives inside `CreateEditSheet` and the clip selection views. Added `music_montage` mode using FFmpeg mono `f32le` PCM onset/BPM extraction, Gemini audio mood/niche directing, Pixabay Video API search with mandatory local MP4 caching (`/tmp/cutcraft-jobs/<jobId>/stock`), `MontageSelectionView` clip preview/search/song-start selection (`Best Drop` vs `Intro 0:00`), piecewise `setpts` velocity ramps, drop flashes, `-14 LUFS` `loudnorm`, Noisy-compliant intro limits (`min(11s, 30%)`), and manual TikTok sound linking reminder. Kept `"Your Own Multi-Clip Pack"` and Pexels unimplemented per user instruction, and prohibited scraping third-party anime clip sites.
- **Context:** Explicitly approved by user on 2026-12-01; `PIXABAY_API_KEY` configured in `.env.example` / Secrets.
- **Date:** 2026-12-01
- **Status:** Active

## Pre-Generation Edit Options (Video Edit & Music Montage)
- **Fact/Decision:** Added a reusable, spacious `EditOptionsPanel` inside `CreateEditSheet` (and as a collapsible adjust panel inside `ClipSelectionView` and `MontageSelectionView`) so users can set `Motion Graphics`, `Top Progress Bar`, `Transition SFX` (default `On` for Video Edit, `Off` for Music Montage), `Captions` (`Auto` / style / `Off` in Video Edit), and expandable `Look & Pacing (Optional)` (`Pacing Intensity`, `Color Grade`, `Film Look`) before AI generation runs. Enforced in `server.ts` and `geminiDirector.ts` prompts + sanitization.
- **Context:** Explicitly approved by user on 2026-12-01 (`"Proceed, and make it clean not cramped"`).
- **Date:** 2026-12-01
- **Status:** Active

## V3.3 Multi-Source Royalty-Free & Public Domain Stock Integration
- **Fact/Decision:** Integrated Coverr Video API (`COVERR_API_KEY` via Secrets, `urls=true`, clickable Coverr attribution in `MontageSelectionView` and `ReviewWorkspace`), NASA Image & Video Library (keyless Public Domain), and Internet Archive (keyless, strictly filtered to Public Domain / CC0 `licenseurl` values and MP4 derivatives <= 35 MB) alongside Pixabay in `server/stockProviders.ts` and `server.ts`. Added source selector (`All Sources`, `Pixabay`, `Coverr`, `NASA`, `Internet Archive`) and provider tags in `MontageSelectionView.tsx`, and removed the hard Pixabay-only startup gate so keyless sources always work.
- **Context:** Explicitly approved by user on 2026-12-01 (`"proceed"`).
- **Date:** 2026-12-01
- **Status:** Active

## V3.4 Every-Beat Phase-Locked Sync & Beat Transition Inspector
- **Fact/Decision:** Upgraded `Music Montage` to estimate exact `beatPhaseSec` and build a phase-locked every-beat grid snapped to local onset peaks alongside drop transients (`beatAnalyzer.ts`). Added selectable `Beat Cut Pacing` (`every_beat`, `every_2_beats`, `drops_only`) across `CreateEditSheet`, `EditOptionsPanel`, `MontageSelectionView`, `server.ts`, and `geminiDirector.ts`. Added reusable `BeatTimelineStrip` so users can visually inspect every detected beat, drop, cut timestamp, stock clip pairing, and transition effect both before compiling (`MontageSelectionView`) and in `ReviewWorkspace`. Lowered sub-second `xfade` thresholds to `0.36s` with synchronized `0.15` frame-rounded overlap compensation across `geminiDirector.ts`, `mediaPipeline.ts`, `InteractivePreviewPlayer.tsx`, `BeatTimelineStrip.tsx`, and `ReviewWorkspace.tsx`, plus chunked 2-stage FFmpeg compilation (`BATCH_SIZE = 12`) when segment count exceeds 16.
- **Context:** Explicitly approved by user on 2026-12-01 (`"proceed"`).
- **Date:** 2026-12-01
- **Status:** Active

## V3.5 Your Own Multi-Clip Pack & FFmpeg Auto Scene Detection
- **Fact/Decision:** Added `My Clips Only`, `My Clips + Stock`, and `Stock Clips Only` modes to `Music Montage` (`CreateEditSheet.tsx`, `server.ts`, `MontageSelectionView.tsx`). Supports up to 25 uploaded video files per batch (up to 500 MB each) via 4 MB chunked upload endpoints (`/api/uploads/:jobId/pack/init`, `/chunk`, `/api/jobs/:jobId/pack/process`), processed on the server by `server/sceneDetector.ts` in a strict 2-worker FFmpeg queue (`select='gt(scene,T)',showinfo` with `0.38` Standard, `0.28` Sensitive/Anime, `0.50` Strict/Action, or `Off`) and an even 48-scene pack budget so 15–25 uploaded videos stay fast inside 4 GB RAM.
- **Context:** Explicitly approved by user on 2026-12-01 (`"proceed"`).
- **Date:** 2026-12-01
- **Status:** Active

