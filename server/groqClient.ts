import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import type {
  CaptionPhrase,
  ContentStyleMode,
  EditScript,
  MediaInfo,
  PlatformTarget,
  SilenceInterval,
  TranscriptPhrase,
  WordTiming,
} from '../src/types/editor.ts';

const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
const GROQ_WHISPER_MODEL = 'whisper-large-v3-turbo';
const GROQ_PRIMARY_LLM = 'llama-3.3-70b-versatile';
const GROQ_FAST_LLM = 'llama-3.1-8b-instant';
const MAX_GROQ_AUDIO_BYTES = 24 * 1024 * 1024; // Free tier limit is 25 MB

export function isGroqConfigured(): boolean {
  return Boolean(process.env.GROQ_API_KEY && process.env.GROQ_API_KEY.trim().length > 8);
}

function getGroqKey(): string | null {
  const key = process.env.GROQ_API_KEY?.trim();
  return key && key.length > 8 ? key : null;
}

function runFfmpegSplit(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (c: Buffer) => {
      stderr += c.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg split exited ${code}: ${stderr.slice(-500)}`));
    });
  });
}

interface GroqVerboseWord {
  word?: string;
  start?: number;
  end?: number;
}

interface GroqVerboseSegment {
  text?: string;
  start?: number;
  end?: number;
}

interface GroqVerboseResponse {
  text?: string;
  words?: GroqVerboseWord[];
  segments?: GroqVerboseSegment[];
}

function pickEmphasisWord(words: string[]): string | undefined {
  const stopWords = new Set([
    'the', 'and', 'but', 'for', 'that', 'this', 'with', 'you', 'your', 'are', 'was',
    'were', 'have', 'has', 'had', 'not', 'from', 'they', 'their', 'what', 'when',
    'just', 'like', 'into', 'about', 'there', 'then', 'than', 'some', 'more',
  ]);
  const candidates = words
    .map((w) => w.replace(/[^a-zA-Z0-9'-]/g, ''))
    .filter((w) => w.length >= 3 && !stopWords.has(w.toLowerCase()));
  if (candidates.length === 0) return undefined;
  return candidates.sort((a, b) => b.length - a.length)[0];
}

function groupWordsIntoCaptionPhrases(
  allWords: WordTiming[],
  maxDur: number,
): CaptionPhrase[] {
  if (allWords.length === 0) return [];
  const phrases: CaptionPhrase[] = [];
  let bucket: WordTiming[] = [];

  const flush = () => {
    if (bucket.length === 0) return;
    const text = bucket.map((w) => w.word).join(' ').replace(/\s+/g, ' ').trim();
    if (text) {
      const startSec = Math.max(0, Math.round(bucket[0].startSec * 100) / 100);
      const endSec = Math.min(
        maxDur,
        Math.max(startSec + 0.12, Math.round(bucket[bucket.length - 1].endSec * 100) / 100),
      );
      phrases.push({
        id: `cap_${phrases.length + 1}`,
        startSec,
        endSec,
        text: text.slice(0, 70),
        emphasisWord: pickEmphasisWord(bucket.map((w) => w.word)),
        words: bucket.map((w) => ({
          word: w.word,
          startSec: Math.round(w.startSec * 100) / 100,
          endSec: Math.max(
            Math.round(w.startSec * 100) / 100 + 0.04,
            Math.round(w.endSec * 100) / 100,
          ),
        })),
      });
    }
    bucket = [];
  };

  for (let i = 0; i < allWords.length; i++) {
    const curr = allWords[i];
    const prev = bucket.length > 0 ? bucket[bucket.length - 1] : null;
    const gap = prev ? curr.startSec - prev.endSec : 0;
    const nextLen = bucket.map((w) => w.word).join(' ').length + 1 + curr.word.length;

    if (
      bucket.length > 0 &&
      (gap > 0.28 || bucket.length >= 4 || nextLen > 28)
    ) {
      flush();
    }

    bucket.push(curr);

    // Break cleanly right after sentence or clause punctuation
    if (/[.!?,;:]$/.test(curr.word) && bucket.length >= 2) {
      flush();
    }
  }
  flush();

  return phrases;
}

async function callGroqWhisperChunk(
  apiKey: string,
  chunkPath: string,
): Promise<GroqVerboseResponse | null> {
  const bytes = fs.readFileSync(chunkPath);
  if (bytes.byteLength === 0 || bytes.byteLength > 25 * 1024 * 1024) {
    return null;
  }

  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'audio/mpeg' }), path.basename(chunkPath));
  form.append('model', GROQ_WHISPER_MODEL);
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'word');
  form.append('timestamp_granularities[]', 'segment');
  form.append('temperature', '0');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 35000);
  try {
    const res = await fetch(`${GROQ_BASE_URL}/audio/transcriptions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: form,
      signal: controller.signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.warn(`[groqWhisper] HTTP ${res.status}: ${errText.slice(0, 240)}`);
      return null;
    }
    return (await res.json()) as GroqVerboseResponse;
  } catch (err) {
    console.warn('[groqWhisper] Request error:', err instanceof Error ? err.message : err);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function transcribeWithGroqWhisper(params: {
  audioPath: string;
  workDir: string;
  durationSec: number;
}): Promise<CaptionPhrase[] | null> {
  const apiKey = getGroqKey();
  if (!apiKey) return null;
  const { audioPath, workDir, durationSec } = params;
  if (!fs.existsSync(audioPath)) return null;

  const stat = fs.statSync(audioPath);
  if (stat.size === 0) return null;

  const collectedWords: WordTiming[] = [];

  if (stat.size <= MAX_GROQ_AUDIO_BYTES) {
    const resp = await callGroqWhisperChunk(apiKey, audioPath);
    if (!resp) return null;
    if (Array.isArray(resp.words) && resp.words.length > 0) {
      for (const w of resp.words) {
        const wordText = String(w.word || '').trim();
        if (!wordText) continue;
        const ws = Math.max(0, Math.min(durationSec - 0.04, Number(w.start) || 0));
        const we = Math.max(ws + 0.05, Math.min(durationSec, Number(w.end) || ws + 0.16));
        collectedWords.push({ word: wordText, startSec: ws, endSec: we });
      }
    } else if (Array.isArray(resp.segments) && resp.segments.length > 0) {
      // Fallback if only segments were returned
      for (const seg of resp.segments) {
        const segText = String(seg.text || '').trim();
        if (!segText) continue;
        const s = Math.max(0, Number(seg.start) || 0);
        const e = Math.max(s + 0.15, Math.min(durationSec, Number(seg.end) || s + 1.0));
        const tokens = segText.split(/\s+/).filter(Boolean);
        const step = (e - s) / Math.max(1, tokens.length);
        tokens.forEach((tok, idx) => {
          collectedWords.push({
            word: tok,
            startSec: s + idx * step,
            endSec: s + (idx + 1) * step,
          });
        });
      }
    }
  } else {
    // Split long MP3 into 1200-second (20-min) chunks under 24 MB
    const chunkDur = 1200;
    const chunkFiles: string[] = [];
    try {
      for (let offset = 0; offset < durationSec; offset += chunkDur) {
        const chunkPath = path.join(workDir, `groq_chunk_${Math.round(offset)}.mp3`);
        await runFfmpegSplit([
          '-y',
          '-ss',
          String(offset),
          '-t',
          String(chunkDur),
          '-i',
          audioPath,
          '-c',
          'copy',
          chunkPath,
        ]);
        if (fs.existsSync(chunkPath) && fs.statSync(chunkPath).size > 0) {
          chunkFiles.push(chunkPath);
          const resp = await callGroqWhisperChunk(apiKey, chunkPath);
          if (resp?.words?.length) {
            for (const w of resp.words) {
              const wordText = String(w.word || '').trim();
              if (!wordText) continue;
              const ws = Math.max(0, Math.min(durationSec - 0.04, offset + (Number(w.start) || 0)));
              const we = Math.max(ws + 0.05, Math.min(durationSec, offset + (Number(w.end) || 0.16)));
              collectedWords.push({ word: wordText, startSec: ws, endSec: we });
            }
          }
        }
      }
    } finally {
      for (const f of chunkFiles) {
        if (fs.existsSync(f)) fs.rmSync(f, { force: true });
      }
    }
  }

  if (collectedWords.length === 0) return null;
  return groupWordsIntoCaptionPhrases(collectedWords, durationSec);
}

async function callGroqChatJson(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
): Promise<unknown | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const res = await fetch(`${GROQ_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.warn(`[groqChat:${model}] HTTP ${res.status}: ${errText.slice(0, 220)}`);
      return null;
    }
    const payload = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = payload.choices?.[0]?.message?.content;
    if (!content) return null;
    return JSON.parse(content);
  } catch (err) {
    console.warn(`[groqChat:${model}] Request failed:`, err instanceof Error ? err.message : err);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export interface ViralWindowCandidate {
  startSec: number;
  endSec: number;
  hookTitle: string;
  viralityScore: number;
  viralityReason: string;
}

export async function rankViralMomentsWithGroq(params: {
  transcript: TranscriptPhrase[];
  durationSec: number;
  targetDurationSec: number;
  clipCount: number;
  platform: PlatformTarget;
  styleMode: ContentStyleMode;
  customPrompt?: string;
}): Promise<ViralWindowCandidate[] | null> {
  const apiKey = getGroqKey();
  if (!apiKey || params.transcript.length === 0) return null;

  const {
    transcript,
    durationSec,
    targetDurationSec,
    clipCount,
    platform,
    styleMode,
    customPrompt,
  } = params;

  // Compact transcript lines so prompt stays well within Groq free-tier TPM
  const transcriptLines = transcript
    .map((t) => `[${t.startSec.toFixed(1)}-${t.endSec.toFixed(1)}] ${t.text}`)
    .join('\n')
    .slice(0, 14000);

  const minWindowDur = Math.min(durationSec, Math.max(8, Math.round(targetDurationSec * 0.9)));
  const maxWindowDur = Math.min(durationSec, targetDurationSec);

  const systemPrompt =
    'You are a viral short-form producer. Identify the strongest non-overlapping viral clip windows from a video transcript. Return valid JSON only.';
  const userPrompt = `Source duration: ${durationSec.toFixed(1)}s
Target clip length: ${minWindowDur}s to ${maxWindowDur}s (aim right around ${maxWindowDur}s when source length allows; do NOT pick short 18-22s clips if ${maxWindowDur}s is requested!)
Platform: ${platform}, Style: ${styleMode}
Custom note: ${customPrompt || 'None'}
Requested top clips: ${clipCount}

Transcript:
${transcriptLines}

Return JSON with key "clips": an array of up to ${clipCount} distinct, non-overlapping windows ranked best first:
{
  "clips": [
    {
      "startSec": number,
      "endSec": number,
      "hookTitle": "3 to 7 word punchy hook (no emojis or em dashes)",
      "viralityScore": integer 60 to 99,
      "viralityReason": "1 concise sentence explaining hook and payoff"
    }
  ]
}
Ensure (endSec - startSec) is between ${minWindowDur}s and ${maxWindowDur}s whenever source duration >= ${maxWindowDur}s, and end cleanly on complete thoughts.`;

  const raw =
    (await callGroqChatJson(apiKey, GROQ_PRIMARY_LLM, systemPrompt, userPrompt)) ??
    (await callGroqChatJson(apiKey, GROQ_FAST_LLM, systemPrompt, userPrompt));

  if (!raw || typeof raw !== 'object') return null;
  const list = (raw as { clips?: unknown }).clips;
  if (!Array.isArray(list) || list.length === 0) return null;

  const normalized: ViralWindowCandidate[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const startSec = Math.max(0, Math.min(durationSec - 4, Number(obj.startSec) || 0));
    let endSec = Math.max(startSec + 4, Math.min(durationSec, Number(obj.endSec) || startSec + targetDurationSec));
    if (durationSec - startSec >= minWindowDur && endSec - startSec < minWindowDur) {
      endSec = Math.min(durationSec, startSec + maxWindowDur);
    }
    const hookTitle = String(obj.hookTitle || 'Watch this key moment').trim().slice(0, 70);
    const viralityScore = Math.max(50, Math.min(99, Math.round(Number(obj.viralityScore) || 84)));
    const viralityReason = String(obj.viralityReason || 'Strong opening hook and clear payoff.').trim().slice(0, 180);
    normalized.push({ startSec, endSec, hookTitle, viralityScore, viralityReason });
  }

  return normalized.slice(0, clipCount);
}

export async function tweakEditScriptWithGroq(params: {
  currentScript: EditScript;
  mediaInfo: MediaInfo;
  transcript: TranscriptPhrase[];
  targetDurationSec: number;
  instruction: string;
}): Promise<unknown | null> {
  const apiKey = getGroqKey();
  if (!apiKey) return null;

  const { currentScript, mediaInfo, transcript, targetDurationSec, instruction } = params;
  const compactScript = {
    ...currentScript,
    captions: currentScript.captions.slice(0, 60).map((c) => ({
      id: c.id,
      startSec: c.startSec,
      endSec: c.endSec,
      text: c.text,
      emphasisWord: c.emphasisWord,
    })),
  };

  const transcriptSnippet = transcript
    .slice(0, 120)
    .map((t) => `[${t.startSec.toFixed(2)}-${t.endSec.toFixed(2)}] ${t.text}`)
    .join('\n')
    .slice(0, 6000);

  const systemPrompt =
    'You update short-form video Edit Script JSON objects accurately based on user feedback. Output valid JSON matching the exact input Edit Script schema. Avoid emojis and em dashes.';

  const userPrompt = `Update this Edit Script JSON per the user instruction.
Source duration: ${mediaInfo.durationSec.toFixed(2)}s (fps: ${mediaInfo.fps}).
Target edited duration limit: ${targetDurationSec}s MAX.
User request: "${instruction}"

Current Edit Script JSON:
${JSON.stringify(compactScript)}

Transcript reference:
${transcriptSnippet}

Valid values:
- captionStyle: "karaoke_bold" | "pop_clean" | "minimal_bottom" | "none"
- captionFont: "liberation_sans" | "jetbrains_mono" | "dejavu_sans"
- cropFocus: "auto" | "center" | "left" | "right" | "gaming_split"
- colorPreset: "natural" | "studio_crisp" | "cinematic_warm" | "high_contrast"
- filmLook: "clean" | "cinematic_vignette" | "film_16mm"
- editIntensity: "minimal" | "balanced" | "high_energy"
- cameraMotion: "static" | "push_in" | "pull_out" | "pan_left" | "pan_right"
- transitionIn: "cut" | "smoothleft" | "smoothright" | "wipeleft" | "slideup" | "fadewhite" | "dissolve" | "circleopen"
- stageLayout: "full" | "split_stage"
- motionGraphics[].type: "selection_box" | "headline_punch" | "list_cascade" | "stacked_rows" | "step_grid" | "flow_pipeline" | "terminal_meter" | "polarity_invert" | "lower_third" | "stat_callout" | "keyword_badge"

Return the full updated Edit Script JSON object.`;

  return (
    (await callGroqChatJson(apiKey, GROQ_PRIMARY_LLM, systemPrompt, userPrompt)) ??
    (await callGroqChatJson(apiKey, GROQ_FAST_LLM, systemPrompt, userPrompt))
  );
}

export async function compileFallbackBatchWithGroq(params: {
  mediaInfo: MediaInfo;
  transcript: TranscriptPhrase[];
  silenceIntervals: SilenceInterval[];
  candidateWindows: ViralWindowCandidate[];
  targetDurationSec: number;
  clipCount: number;
  platform: PlatformTarget;
  styleMode: ContentStyleMode;
  customPrompt?: string;
}): Promise<unknown[] | null> {
  const apiKey = getGroqKey();
  if (!apiKey) return null;

  const {
    mediaInfo,
    transcript,
    silenceIntervals,
    candidateWindows,
    targetDurationSec,
    clipCount,
    platform,
    styleMode,
    customPrompt,
  } = params;

  const effectiveTargetDur = Math.min(targetDurationSec, mediaInfo.durationSec);
  const minTargetDur = Math.min(effectiveTargetDur, Math.max(8, effectiveTargetDur * 0.9));
  const transcriptLines = transcript
    .slice(0, 220)
    .map((t) => `[${t.startSec.toFixed(2)}-${t.endSec.toFixed(2)}] ${t.text}`)
    .join('\n')
    .slice(0, 11000);

  const silenceSummary =
    silenceIntervals.length > 0
      ? silenceIntervals
          .slice(0, 15)
          .map((s) => `${s.startSec.toFixed(1)}-${s.endSec.toFixed(1)}`)
          .join(', ')
      : 'None';

  const windowHint =
    candidateWindows.length > 0
      ? candidateWindows
          .map(
            (w, i) =>
              `${i + 1}. [${w.startSec.toFixed(1)}-${w.endSec.toFixed(1)}] Score ${w.viralityScore}: "${w.hookTitle}"`,
          )
          .join('\n')
      : 'Pick the strongest opening hook and payoff segments.';

  const systemPrompt =
    'You are an expert short-form video producer. Output valid JSON only matching the requested schema. Avoid emojis and em dashes.';

  const userPrompt = `Compile up to ${clipCount} distinct short-form Edit Script objects for a ${mediaInfo.durationSec.toFixed(2)}s (${mediaInfo.width}x${mediaInfo.height}, ${mediaInfo.fps}fps) video.
Target platform: ${platform}
Style mode: ${styleMode}
Custom prompt: ${customPrompt || 'None'}
Target edited duration per clip: ${minTargetDur.toFixed(1)}s to ${effectiveTargetDur.toFixed(1)}s (aim close to ${effectiveTargetDur.toFixed(1)}s!).
Detected silences (avoid these): ${silenceSummary}
Candidate viral windows:
${windowHint}

Transcript:
${transcriptLines || 'No spoken transcript available; pick evenly paced visual segments within duration.'}

Return JSON object with key "clips": an array of up to ${clipCount} objects, each containing:
- detectedCategory: "talking_head" | "gaming" | "vlog_cinematic"
- hookTitle: short 3-7 word hook (no emojis or em dashes)
- viralityScore: integer 60-99
- viralityReason: 1 short sentence
- directorSummary: 1-2 sentences
- researchInsights: string[] (2-3 items)
- cropFocus: "auto"
- captionStyle: "karaoke_bold" | "pop_clean" | "minimal_bottom" | "none"
- captionFont: "liberation_sans" | "jetbrains_mono" | "dejavu_sans"
- colorPreset: "natural" | "studio_crisp" | "cinematic_warm" | "high_contrast"
- filmLook: "clean" | "cinematic_vignette" | "film_16mm"
- editIntensity: "minimal" | "balanced" | "high_energy"
- showProgressBar: true
- motionGraphicsEnabled: true
- audioNormalize: true
- sfxEnabled: true
- segments: [{ startSec, endSec, reason, zoomPunch (1.0-1.06 if already portrait, 1.0-1.15 if landscape), cameraMotion ("static"|"push_in"|"pull_out"), cropX (0.5), cropXEnd (0.5), speed (1.0), transitionIn ("cut" on index 0, otherwise "cut"|"smoothleft"|"smoothright"|"dissolve"), stageLayout ("full" or "split_stage" when a graphic card is shown) }]
- captions: []
- motionGraphics: 2-3 non-overlapping objects placed after 3.0s with { type ("polarity_invert"|"list_cascade"|"stacked_rows"|"stat_callout"|"keyword_badge"|"lower_third"), startSec, endSec, title, subtitle, accentColor ("amber"|"cyan"|"white") }
- socialCopy: { title, description, hashtags }`;

  const raw =
    (await callGroqChatJson(apiKey, GROQ_PRIMARY_LLM, systemPrompt, userPrompt)) ??
    (await callGroqChatJson(apiKey, GROQ_FAST_LLM, systemPrompt, userPrompt));

  if (!raw || typeof raw !== 'object') return null;
  const list = (raw as { clips?: unknown }).clips;
  if (!Array.isArray(list) || list.length === 0) return null;
  return list;
}

