# Technical Knowledge & Research Notes

## Server Environment Capabilities
- **Fact/Decision:** Container has `/usr/bin/ffmpeg`, `/usr/bin/ffprobe`, Node.js `v22.23.2`, and 4096 MB RAM (0 swap).
- **Context:** Verified on 2026-11-21. Because RAM is 4 GB with no swap, server-side rendering should favor native FFmpeg filtergraphs + ASS kinetic subtitles + lightweight PNG/SVG overlay compositing rather than spawning heavy headless Chromium / Remotion render pools in the same container.
- **Date:** 2026-11-21
- **Status:** Active

## Industry Architecture Findings (OpusClip, Submagic, Captions)
- **Fact/Decision:** Production AI editors separate AI direction from deterministic rendering across 5 stages: (1) audio extraction + word-level timestamps, (2) LLM hook/highlight/style direction outputting structured JSON, (3) dynamic reframing / active-speaker crop tracking, (4) motion graphics and word-synced subtitle composition, and (5) FFmpeg final transcoding with audio normalization.
- **Context:** Web research conducted on 2026-11-21.
- **Date:** 2026-11-21
- **Status:** Active

## Mobile Browser Video Handling
- **Fact/Decision:** Heavy FFmpeg.wasm processing crashes low-memory mobile browsers (especially iOS Safari). Best practice is client-side lightweight proxy/compression (or chunked upload) paired with server-side FFmpeg rendering and platform safe-zone overlays.
- **Context:** Web research conducted on 2026-11-21.
- **Date:** 2026-11-21
- **Status:** Active

## Gemini Video Director & Chunked Upload Resilience
- **Fact/Decision:** `gemini-4-hydrogen` handles both dedicated `audio/mp3` verbatim word-level transcription (`WordTiming[]`) and multimodal video+audio directing, with JSON fence extraction, compact `inlineData` proxy support, and JPEG keyframe fallback. For uploads, container nginx (`client_max_body_size 32M`) and Cloud Run cap single POST payloads at 32 MB, and `error_page 502 503 504 = /warmup.html` returns HTTP 200 HTML during restarts; uploading in 4 MB raw binary chunks (`/api/uploads/init`, `PUT /chunk`, `POST /complete`) with Content-Type checks and transient HTML retries allows reliable uploads up to 250 MB.
- **Context:** Diagnosed and verified live through nginx port 8080 on 2026-11-21 / 2026-11-22.
- **Date:** 2026-11-22
- **Status:** Active

## HD Export Memory Budget, Nginx SSE Buffering & Iframe MP4 Downloads
- **Fact/Decision:**
  1. In a 4096 MB / 0 swap container, `zoompan` at `1.0x` supersampling for `1080x1920` with `-filter_complex_threads 1 -preset veryfast -crf 21 -maxrate 6M -bufsize 12M -threads 2` and `\blur1.5` ASS drop shadows keeps 1080p HD renders fast (~738 MB RSS) and cleanly below Cloud Run's 32 MB HTTP/1.1 buffered response limit.
  2. Container Nginx uses `proxy_buffering on` globally, which stalls SSE updates during 30-65s HD renders; `/api/jobs/:jobId/events` must send `X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform`, and an initial SSE comment (`: connected\n\n`), paired with a 2.5s `fetch(..., { cache: 'no-store' })` polling fallback and `404` session-expiry handling in `App.tsx`.
  3. Inside cross-origin iframes, async `await fetch()` -> `await blob()` expires browser Transient User Activation so programmatic `anchor.click()` is ignored, and some iframe sandboxes omit `allow-downloads`. Store the fetched `blob:` URL in state to render a synchronous `<a href={blobUrl} download={filename}>` link plus a direct `<a href={videoUrl} target="_blank" rel="noopener noreferrer">` tab fallback.
- **Context:** Diagnosed and verified on 2026-11-22.
- **Date:** 2026-11-22
- **Status:** Active

## Frame-Exact A/V Sync & Speech Subtitle Guarantees
- **Fact/Decision:**
  1. `zoompan` + VFR sources + `xfade` offset math can accumulate >1s A/V drift across cuts unless both video and audio branches per segment are snapped to exact 30fps frame multiples (`rawFrames = Math.round(rawDur * 30)`, `overlapFrames = Math.round(overlap * 30)`), padded (`tpad=stop_mode=clone` / `apad`), and hard-trimmed (`trim=duration=...` / `atrim=duration=...`) with `setpts=PTS-STARTPTS` and `12ms` micro-fades on hard cuts.
  2. Never pass `"No spoken dialogue detected"` to the Edit Director when `mediaInfo.hasAudio` is true; provide a 3-tier transcription fallback (word-level schema -> free word-level JSON -> compact phrase-only JSON) and disallow `captionStyle: 'none'` when speech exists unless explicitly requested by the user. Snap cut boundaries away from word interiors (`WordTiming`) to prevent mid-word audio splices.
  3. On portrait 9:16 clips, place subtitles at `0.185` bottom margin (chest/collarbone, clear of speaker face & bottom UI) and place `stat_callout`/`keyword_badge` at `0.555` height (above captions, below speaker face).
- **Context:** Diagnosed by inspecting user's exported 30s TikTok clip and verified to `0.0010s` A/V sync on 2026-11-22.
- **Date:** 2026-11-22
- **Status:** Active

## Gemini Free-Tier 5 RPM Quota & Single-Call Multimodal Directing
- **Fact/Decision:**
  1. `gemini-4-hydrogen` Free Tier enforces a 5 requests/minute cap (`GenerateRequestsPerMinutePerProjectPerModel-FreeTier`). Sending `[videoPart, audioPart, compilePrompt]` in a single unified `generateContent` call (reducing API calls from 3-7 down to 1 per video) preserves both visual directing and audio-accurate verbatim captions without exhausting per-minute quota.
  2. Never match `"check your plan and billing details"` as a hard-fatal error check, because Google appends that boilerplate to transient per-minute `429 RESOURCE_EXHAUSTED` responses too. Parse `Please retry in Xs` / `retryDelay` (excluding `RequestsPerDay` or `"quotaValue": "0"`), surface a `'waiting'` status to the client, wait once, and auto-retry.
- **Context:** Fixed `job_mwrnhc34_8gkc8i` 429 failure on 2026-11-22.
- **Date:** 2026-11-22
- **Status:** Active

## Story Sequence Extraction, Batch Rendering & Large Export Downloads
- **Fact/Decision:**
  1. Container ships `unzip` and Ghostscript (`gs`, usable with `-sDEVICE=png16m -r150 -dLastPage=151`), while `pdftoppm` and the `zip` CLI are absent.
  2. Rendering 15-150 slides in a single FFmpeg `filter_complex` overflows memory; splitting into `BATCH_SIZE = 8` slide sub-clips with symmetric integer-frame `xfade` overlaps (0 overlap at batch seams), concatenating via `-c copy`, then burning `.ass` captions/graphics/CTA outro over the continuous untouched `loudnorm` TTS audio keeps memory flat and A/V sync exact.
  3. Cloud Run / nginx buffered response cap (32 MB) is bypassed for large long-form MP4 exports by sending `HEAD` to inspect `Content-Length` and fetching 8 MB HTTP `206` `Range` slices into a client `Blob` URL.
- **Context:** Implemented and verified on 2026-11-22 for both short-form (13-beat TikTok markdown + CTA) and long-form Story Sequence support.
- **Date:** 2026-11-22
- **Status:** Outdated

## Gemini 503 Overload Resilience & Free-Tier Fallback Chain
- **Fact/Decision:** Handle `503 UNAVAILABLE` / transient `5xx` spikes with exponential backoff + random jitter (~3s, ~7s) instead of firing back-to-back fallback passes against the same overloaded endpoint. If `gemini-4-hydrogen` remains unavailable, fall back to free-tier `gemini-3.1-flash-lite`, and finally to Groq Llama (`llama-3.3-70b-versatile`) with Groq Whisper transcript when `GROQ_API_KEY` is present. Map `503` / `high demand` explicitly in `toFriendlyErrorMessage`.
- **Context:** Diagnosed from `job_mx3kx77q_drzymt/error.log` on 2026-11-30.
- **Date:** 2026-11-30
- **Status:** Active
