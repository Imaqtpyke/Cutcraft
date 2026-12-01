import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import type {
  AiDirectorModel,
  AudioAnalysisSummary,
  BeatMarker,
  BeatSyncPace,
  CameraMotion,
  CaptionFont,
  CaptionPhrase,
  ClipCandidate,
  CutSegment,
  DiscoveryCandidate,
  EditIntensity,
  EditScript,
  FilmLook,
  JobConfig,
  MediaInfo,
  MontageClipCandidate,
  MotionGraphicItem,
  MotionGraphicType,
  PlatformTarget,
  ResearchSource,
  SilenceInterval,
  StageLayout,
  TranscriptPhrase,
  TransitionType,
  VelocityCurve,
  WordTiming,
} from '../src/types/editor.ts';
import {
  compileFallbackBatchWithGroq,
  isGroqConfigured,
  rankViralMomentsWithGroq,
  transcribeWithGroqWhisper,
  tweakEditScriptWithGroq,
  type ViralWindowCandidate,
} from './groqClient.ts';
import { extractKeyframesForFallback } from './mediaPipeline.ts';

const MODEL_DIRECTOR = 'gemini-4-hydrogen';
const MODEL_FALLBACK = 'gemini-3.1-flash-lite';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isFatalApiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (/API_KEY_INVALID|PERMISSION_DENIED|GEMINI_API_KEY|\b401\b|\b403\b/i.test(msg)) {
    return true;
  }
  if (/RESOURCE_EXHAUSTED|\b429\b/i.test(msg)) {
    const isPerMinute = /RequestsPerMinute|Please retry in|retryDelay/i.test(msg);
    const isHardZero = /"quotaValue"\s*:\s*"0"|RequestsPerDay/i.test(msg);
    return !isPerMinute || isHardZero;
  }
  return false;
}

function isTransientCapacityError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (/\b503\b|\b500\b|\b502\b|\b504\b|UNAVAILABLE|high demand|overloaded|Service Unavailable|INTERNAL|ETIMEDOUT|ECONNRESET|fetch failed|timeout/i.test(msg)) {
    return true;
  }
  return parseRetryDelayMs(err) !== null;
}

function parseRetryDelayMs(err: unknown): number | null {
  const msg = err instanceof Error ? err.message : String(err);
  if (!/RESOURCE_EXHAUSTED|\b429\b/i.test(msg)) return null;
  if (/"quotaValue"\s*:\s*"0"|RequestsPerDay/i.test(msg)) return null;

  const textMatch = msg.match(/Please retry in\s+([0-9.]+)s/i);
  if (textMatch) {
    return Math.min(65000, Math.max(5000, Math.ceil(Number(textMatch[1]) * 1000) + 1500));
  }
  const jsonMatch = msg.match(/"retryDelay"\s*:\s*"([0-9.]+)s"/i);
  if (jsonMatch) {
    return Math.min(65000, Math.max(5000, Math.ceil(Number(jsonMatch[1]) * 1000) + 1500));
  }
  if (/RequestsPerMinute/i.test(msg)) {
    return 55000;
  }
  return null;
}

async function callWithRateLimitWait<T>(
  fn: () => Promise<T>,
  onWaiting?: (waitSec: number, reason?: 'rate_limit' | 'overload') => void,
  maxOverloadRetries = 2,
): Promise<T> {
  let overloadAttempts = 0;
  let rateLimitAttempts = 0;

  while (true) {
    try {
      return await fn();
    } catch (err) {
      const rateDelayMs = parseRetryDelayMs(err);
      if (rateDelayMs !== null && rateLimitAttempts < 1) {
        rateLimitAttempts += 1;
        const waitSec = Math.ceil(rateDelayMs / 1000);
        console.info(`[geminiDirector] Hit per-minute rate limit; waiting ${waitSec}s before automatic retry.`);
        onWaiting?.(waitSec, 'rate_limit');
        await new Promise((r) => setTimeout(r, rateDelayMs));
        continue;
      }

      const msg = err instanceof Error ? err.message : String(err);
      const isOverload = /\b503\b|\b500\b|\b502\b|\b504\b|UNAVAILABLE|high demand|overloaded|Service Unavailable|INTERNAL|ETIMEDOUT|ECONNRESET|fetch failed|timeout/i.test(
        msg,
      );
      if (isOverload && overloadAttempts < maxOverloadRetries) {
        const baseDelay = 3000 * Math.pow(2, overloadAttempts);
        const jitterMs = Math.round(Math.random() * 1500);
        const delayMs = Math.min(18000, baseDelay + jitterMs);
        const waitSec = Math.max(2, Math.ceil(delayMs / 1000));
        overloadAttempts += 1;
        console.info(
          `[geminiDirector] Upstream server busy (attempt ${overloadAttempts}/${maxOverloadRetries}); backing off ${waitSec}s before retry.`,
        );
        onWaiting?.(waitSec, 'overload');
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }

      throw err;
    }
  }
}

async function generateWithModelFallback<T>(params: {
  preferredModel?: AiDirectorModel;
  runWithModel: (model: string) => Promise<T>;
  onWaiting?: (waitSec: number, reason?: 'rate_limit' | 'overload') => void;
  onFallbackModel?: (fallbackModel: AiDirectorModel) => void;
}): Promise<T> {
  const { preferredModel = MODEL_DIRECTOR, runWithModel, onWaiting, onFallbackModel } = params;
  const primaryModel: AiDirectorModel =
    preferredModel === 'gemini-3.1-flash-lite' ? MODEL_FALLBACK : MODEL_DIRECTOR;
  const secondaryModel: AiDirectorModel =
    primaryModel === MODEL_DIRECTOR ? MODEL_FALLBACK : MODEL_DIRECTOR;

  try {
    return await callWithRateLimitWait(() => runWithModel(primaryModel), onWaiting, 2);
  } catch (primaryErr) {
    if (isFatalApiError(primaryErr)) {
      throw primaryErr;
    }
    if (!isTransientCapacityError(primaryErr)) {
      throw primaryErr;
    }
    console.warn(
      `[geminiDirector] Primary model ${primaryModel} busy (${primaryErr instanceof Error ? primaryErr.message.slice(0, 120) : primaryErr}); switching to ${secondaryModel}.`,
    );
    onFallbackModel?.(secondaryModel);
    return await callWithRateLimitWait(() => runWithModel(secondaryModel), onWaiting, 1);
  }
}

function extractJsonText(rawText: string): string {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return cleaned.slice(firstBrace, lastBrace + 1);
  }
  return cleaned || '{}';
}

function getTargetAspectRatio(platform: PlatformTarget): '9:16' | '1:1' | '16:9' {
  if (platform === 'square') return '1:1';
  if (platform === 'landscape') return '16:9';
  return '9:16';
}

async function prepareVideoPart(ai: GoogleGenAI, proxyPath: string) {
  const fileSize = fs.statSync(proxyPath).size;

  if (fileSize <= 8 * 1024 * 1024) {
    return {
      part: {
        inlineData: {
          mimeType: 'video/mp4',
          data: fs.readFileSync(proxyPath).toString('base64'),
        },
      },
      uploadedName: null as string | null,
    };
  }

  try {
    const uploaded = await ai.files.upload({
      file: proxyPath,
      config: { mimeType: 'video/mp4' },
    });

    if (uploaded.name) {
      let fileState = uploaded;
      for (let i = 0; i < 30; i++) {
        if (fileState.state === 'ACTIVE') {
          return {
            part: {
              fileData: {
                fileUri: fileState.uri!,
                mimeType: fileState.mimeType || 'video/mp4',
              },
            },
            uploadedName: uploaded.name,
          };
        }
        if (fileState.state === 'FAILED') {
          throw new Error('Gemini file processing returned FAILED.');
        }
        await new Promise((r) => setTimeout(r, 1200));
        fileState = await ai.files.get({ name: uploaded.name });
      }
    }
  } catch (err) {
    if (isFatalApiError(err)) {
      throw err;
    }
    if (fileSize <= 14 * 1024 * 1024) {
      console.info('[prepareVideoPart] Using inline video proxy payload.');
      return {
        part: {
          inlineData: {
            mimeType: 'video/mp4',
            data: fs.readFileSync(proxyPath).toString('base64'),
          },
        },
        uploadedName: null as string | null,
      };
    }
    throw err;
  }

  if (fileSize <= 14 * 1024 * 1024) {
    return {
      part: {
        inlineData: {
          mimeType: 'video/mp4',
          data: fs.readFileSync(proxyPath).toString('base64'),
        },
      },
      uploadedName: null as string | null,
    };
  }
  throw new Error('Could not prepare video proxy for Gemini analysis.');
}

function normalizeCategory(v: unknown): 'talking_head' | 'gaming' | 'vlog_cinematic' {
  const s = String(v ?? '').toLowerCase().trim();
  if (s.includes('gam')) return 'gaming';
  if (s.includes('talk') || s.includes('edu')) return 'talking_head';
  return 'vlog_cinematic';
}

function normalizeCropFocus(
  v: unknown,
): 'auto' | 'center' | 'left' | 'right' | 'gaming_split' {
  const s = String(v ?? '').toLowerCase().trim();
  if (s === 'left' || s === 'right' || s === 'center' || s === 'gaming_split') return s;
  return 'auto';
}

function normalizeCaptionStyle(
  v: unknown,
): 'karaoke_bold' | 'pop_clean' | 'minimal_bottom' | 'none' {
  const s = String(v ?? '').toLowerCase().trim();
  if (s === 'pop_clean' || s === 'minimal_bottom' || s === 'none') return s;
  return 'karaoke_bold';
}

function normalizeCaptionFont(v: unknown): CaptionFont {
  const s = String(v ?? '').toLowerCase().trim();
  if (s === 'jetbrains_mono' || s.includes('mono')) return 'jetbrains_mono';
  if (s === 'dejavu_sans' || s.includes('dejavu')) return 'dejavu_sans';
  return 'liberation_sans';
}

function normalizeColorPreset(
  v: unknown,
): 'natural' | 'studio_crisp' | 'cinematic_warm' | 'high_contrast' {
  const s = String(v ?? '').toLowerCase().trim();
  if (s === 'studio_crisp' || s === 'cinematic_warm' || s === 'high_contrast') return s;
  return 'natural';
}

function normalizeFilmLook(v: unknown): FilmLook {
  const s = String(v ?? '').toLowerCase().trim();
  if (s === 'cinematic_vignette' || s.includes('vignette')) return 'cinematic_vignette';
  if (s === 'film_16mm' || s.includes('16mm') || s.includes('grain')) return 'film_16mm';
  return 'clean';
}

function normalizeIntensity(v: unknown): 'minimal' | 'balanced' | 'high_energy' {
  const s = String(v ?? '').toLowerCase().trim();
  if (s === 'minimal' || s === 'high_energy') return s;
  return 'balanced';
}

function normalizeCameraMotion(v: unknown): CameraMotion {
  const s = String(v ?? '').toLowerCase().trim();
  if (s === 'push_in' || s === 'pull_out' || s === 'pan_left' || s === 'pan_right') {
    return s;
  }
  return 'static';
}

function normalizeTransition(v: unknown): TransitionType {
  const s = String(v ?? '').toLowerCase().trim();
  if (
    s === 'smoothleft' ||
    s === 'smoothright' ||
    s === 'wipeleft' ||
    s === 'slideup' ||
    s === 'fadewhite' ||
    s === 'dissolve' ||
    s === 'circleopen'
  ) {
    return s;
  }
  if (s === 'flash') return 'fadewhite';
  return 'cut';
}

function normalizeStageLayout(v: unknown): StageLayout {
  const s = String(v ?? '').toLowerCase().trim();
  if (s === 'split_stage' || s === 'split') return 'split_stage';
  return 'full';
}

function normalizeMotionGraphicType(v: unknown): Exclude<MotionGraphicType, 'hook_card'> {
  const s = String(v ?? '').toLowerCase().trim();
  if (
    s === 'lower_third' ||
    s === 'stat_callout' ||
    s === 'keyword_badge' ||
    s === 'selection_box' ||
    s === 'polarity_invert' ||
    s === 'stacked_rows' ||
    s === 'list_cascade' ||
    s === 'step_grid' ||
    s === 'flow_pipeline' ||
    s === 'terminal_meter' ||
    s === 'headline_punch'
  ) {
    return s;
  }
  return 'keyword_badge';
}

function normalizeAccentColor(v: unknown): 'amber' | 'cyan' | 'white' {
  const s = String(v ?? '').toLowerCase().trim();
  if (s === 'cyan' || s === 'white') return s;
  return 'amber';
}

function synthesizeWeightedWords(text: string, startSec: number, endSec: number): WordTiming[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const totalDur = Math.max(0.12, endSec - startSec);
  const weights = tokens.map((w) => Math.max(2, w.replace(/[^a-zA-Z0-9]/g, '').length + 1));
  const weightSum = weights.reduce((a, b) => a + b, 0);

  let cursor = startSec;
  return tokens.map((word, idx) => {
    const share = (weights[idx] / weightSum) * totalDur;
    const wStart = Math.round(cursor * 100) / 100;
    const wEnd =
      idx === tokens.length - 1
        ? Math.round(endSec * 100) / 100
        : Math.round(Math.min(endSec, cursor + share) * 100) / 100;
    cursor += share;
    return {
      word,
      startSec: wStart,
      endSec: Math.max(wStart + 0.04, wEnd),
    };
  });
}

function sanitizeCaptionPhrases(
  rawCaptions: Array<{
    startSec: number;
    endSec: number;
    text: string;
    emphasisWord?: string;
    words?: Array<{ word: string; startSec: number; endSec: number }>;
  }>,
  maxDur: number,
): CaptionPhrase[] {
  const cleaned: CaptionPhrase[] = [];
  let prevEnd = 0;

  for (let idx = 0; idx < rawCaptions.length; idx++) {
    const c = rawCaptions[idx];
    const text = String(c.text || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 70);
    if (!text) continue;

    let startSec = Math.max(prevEnd, Math.min(maxDur - 0.08, Number(c.startSec) || 0));
    let endSec = Math.max(startSec + 0.12, Math.min(maxDur, Number(c.endSec) || startSec + 0.5));
    if (endSec <= startSec + 0.06) continue;

    const textTokens = text.split(/\s+/).filter(Boolean);
    let words: WordTiming[] | undefined;

    if (Array.isArray(c.words) && c.words.length > 0) {
      const sanitizedWords: WordTiming[] = [];
      let wCursor = startSec;
      for (let wIdx = 0; wIdx < c.words.length; wIdx++) {
        const rw = c.words[wIdx];
        const wordStr = String(rw.word || '').trim();
        if (!wordStr) continue;
        const ws = Math.max(wCursor, Math.min(endSec - 0.04, Number(rw.startSec) || wCursor));
        const we = Math.max(ws + 0.05, Math.min(endSec, Number(rw.endSec) || ws + 0.18));
        sanitizedWords.push({
          word: wordStr,
          startSec: Math.round(ws * 100) / 100,
          endSec: Math.round(we * 100) / 100,
        });
        wCursor = we;
      }

      if (sanitizedWords.length > 0) {
        words = sanitizedWords;
        startSec = words[0].startSec;
        endSec = Math.max(startSec + 0.1, words[words.length - 1].endSec);
      }
    }

    if (!words && textTokens.length > 0) {
      words = synthesizeWeightedWords(text, startSec, endSec);
    }

    const displayText =
      words && words.length > 0 ? words.map((w) => w.word).join(' ').slice(0, 70) : text;

    prevEnd = endSec;
    cleaned.push({
      id: `cap_${cleaned.length + 1}`,
      startSec: Math.round(startSec * 100) / 100,
      endSec: Math.round(endSec * 100) / 100,
      text: displayText,
      emphasisWord: c.emphasisWord?.trim(),
      words,
    });
  }

  return cleaned;
}

const RawTranscriptSchema = z.object({
  phrases: z
    .array(
      z.object({
        startSec: z.coerce.number(),
        endSec: z.coerce.number(),
        text: z.string(),
        emphasisWord: z.string().optional(),
        words: z
          .array(
            z.object({
              word: z.string(),
              startSec: z.coerce.number(),
              endSec: z.coerce.number(),
            }),
          )
          .optional()
          .default([]),
      }),
    )
    .optional()
    .default([]),
});

const TRANSCRIPT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    phrases: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          startSec: { type: Type.NUMBER },
          endSec: { type: Type.NUMBER },
          text: { type: Type.STRING },
          emphasisWord: { type: Type.STRING },
          words: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                word: { type: Type.STRING },
                startSec: { type: Type.NUMBER },
                endSec: { type: Type.NUMBER },
              },
              required: ['word', 'startSec', 'endSec'],
            },
          },
        },
        required: ['startSec', 'endSec', 'text', 'words'],
      },
    },
  },
  required: ['phrases'],
};

async function transcribeVerbatimWordTimings(params: {
  ai: GoogleGenAI;
  audioPath: string | null;
  mediaInfo: MediaInfo;
  model?: string;
}): Promise<CaptionPhrase[]> {
  const { ai, audioPath, mediaInfo, model = MODEL_DIRECTOR } = params;
  if (!audioPath || !fs.existsSync(audioPath)) return [];

  const audioSize = fs.statSync(audioPath).size;
  if (audioSize === 0 || audioSize > 12 * 1024 * 1024) return [];

  const audioPart = {
    inlineData: {
      mimeType: 'audio/mp3',
      data: fs.readFileSync(audioPath).toString('base64'),
    },
  };

  const transcribePrompt = `Listen carefully to the entire audio track (${mediaInfo.durationSec.toFixed(2)}s).
Transcribe EVERY spoken word 100% verbatim in exact chronological order.
Rules:
1. Do NOT paraphrase, skip, summarize, or drop any spoken word (including short words, fast words, or trailing words).
2. Group consecutive words into punchy 1-to-4 word subtitle phrases (max 28 characters per phrase) broken naturally at speech pauses or clauses.
3. For each phrase, provide exact audio timestamps [startSec, endSec] in seconds within [0, ${mediaInfo.durationSec.toFixed(2)}], plus the "words" array with exact word-level { word, startSec, endSec } timestamps accurate to 0.05s for EVERY word in that phrase.
4. Ensure startSec matches the exact moment the voice begins each word (no early or delayed offsets).
5. Pick the strongest keyword in the phrase as "emphasisWord" (or empty string if none).
6. If there is no spoken voice in the audio, return { "phrases": [] }.`;

  const phraseOnlyPrompt = `Listen carefully to the entire audio track (${mediaInfo.durationSec.toFixed(2)}s).
Transcribe ALL spoken speech 100% verbatim in exact chronological order as 2-to-4 word subtitle phrases.
Return JSON: { "phrases": [{ "startSec": number, "endSec": number, "text": string, "emphasisWord": string }] }.
Every second of speech must be covered accurately from 0 to ${mediaInfo.durationSec.toFixed(2)}s.`;

  const tryParseTranscript = (rawText: string) => {
    const parsed = JSON.parse(extractJsonText(rawText));
    const validated = RawTranscriptSchema.parse(parsed);
    return sanitizeCaptionPhrases(validated.phrases, mediaInfo.durationSec);
  };

  try {
    const res1 = await ai.models.generateContent({
      model,
      contents: { parts: [audioPart, { text: transcribePrompt }] },
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: TRANSCRIPT_RESPONSE_SCHEMA,
      },
    });
    const out1 = tryParseTranscript(res1.text ?? '');
    if (out1.length > 0) return out1;
  } catch (err1) {
    if (isFatalApiError(err1)) throw err1;
    if (isTransientCapacityError(err1)) throw err1;
    console.warn('[transcribeVerbatimWordTimings] Schema pass failed, retrying:', err1 instanceof Error ? err1.message : err1);
  }

  try {
    const res2 = await ai.models.generateContent({
      model,
      contents: { parts: [audioPart, { text: transcribePrompt }] },
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
      },
    });
    const out2 = tryParseTranscript(res2.text ?? '');
    if (out2.length > 0) return out2;
  } catch (err2) {
    if (isFatalApiError(err2)) throw err2;
    if (isTransientCapacityError(err2)) throw err2;
    console.warn('[transcribeVerbatimWordTimings] Word-level JSON pass failed, trying compact phrase pass:', err2 instanceof Error ? err2.message : err2);
  }

  try {
    const res3 = await ai.models.generateContent({
      model,
      contents: { parts: [audioPart, { text: phraseOnlyPrompt }] },
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
      },
    });
    return tryParseTranscript(res3.text ?? '');
  } catch (err3) {
    if (isFatalApiError(err3)) throw err3;
    if (isTransientCapacityError(err3)) throw err3;
    console.warn('[transcribeVerbatimWordTimings] Audio-only fallback failed; director will transcribe from video.', err3 instanceof Error ? err3.message : err3);
    return [];
  }
}

const RawEditScriptSchema = z.object({
  detectedCategory: z.any().optional(),
  hookTitle: z.string().optional().default('Watch this moment'),
  viralityScore: z.coerce.number().optional(),
  viralityReason: z.string().optional(),
  directorSummary: z.string().optional().default('Edited for maximum retention and clarity.'),
  researchInsights: z.array(z.string()).optional().default([]),
  cropFocus: z.any().optional(),
  captionStyle: z.any().optional(),
  captionFont: z.any().optional(),
  colorPreset: z.any().optional(),
  filmLook: z.any().optional(),
  editIntensity: z.any().optional(),
  showProgressBar: z.boolean().optional().default(true),
  motionGraphicsEnabled: z.boolean().optional().default(true),
  audioNormalize: z.boolean().optional().default(true),
  sfxEnabled: z.boolean().optional().default(true),
  segments: z
    .array(
      z.object({
        startSec: z.coerce.number(),
        endSec: z.coerce.number(),
        reason: z.string().optional().default('Key segment'),
        zoomPunch: z.coerce.number().optional(),
        cameraMotion: z.any().optional(),
        cropX: z.coerce.number().optional(),
        cropXEnd: z.coerce.number().optional(),
        speed: z.coerce.number().optional(),
        transitionIn: z.any().optional(),
        stageLayout: z.any().optional(),
        sourceClipId: z.string().optional(),
        velocityCurve: z.any().optional(),
        flashIn: z.boolean().optional(),
      }),
    )
    .optional()
    .default([]),
  captions: z
    .array(
      z.object({
        startSec: z.coerce.number(),
        endSec: z.coerce.number(),
        text: z.string(),
        emphasisWord: z.string().optional(),
      }),
    )
    .optional()
    .default([]),
  motionGraphics: z
    .array(
      z.object({
        type: z.any().optional(),
        startSec: z.coerce.number(),
        endSec: z.coerce.number(),
        title: z.string(),
        subtitle: z.string().optional(),
        items: z.array(z.string()).optional(),
        accentColor: z.any().optional(),
      }),
    )
    .optional()
    .default([]),
  socialCopy: z
    .object({
      title: z.string().optional().default('New Short Edit'),
      description: z.string().optional().default('Edited automatically with CutCraft Studio.'),
      hashtags: z.array(z.string()).optional().default(['#shorts', '#videoedit']),
    })
    .optional(),
});

const RawBatchResponseSchema = z.object({
  clips: z.array(RawEditScriptSchema).min(1),
});

function sanitizeEditScript(
  raw: z.infer<typeof RawEditScriptSchema>,
  mediaInfo: MediaInfo,
  config: JobConfig,
  researchSources: ResearchSource[],
  authoritativeCaptions?: CaptionPhrase[],
): EditScript {
  const maxDur = mediaInfo.durationSec;
  const minSpeed = mediaInfo.fps >= 24 ? 0.65 : 0.85;
  const requestedTargetDur = Math.max(4, Math.min(90, Number(config.targetDurationSec) || 30));

  let segments = raw.segments
    .map((s, idx) => {
      const startSec = Math.max(0, Math.min(maxDur - 0.5, Number(s.startSec) || 0));
      const endSec = Math.max(startSec + 0.5, Math.min(maxDur, Number(s.endSec) || maxDur));
      const cropX = Math.min(1.0, Math.max(0.0, Number(s.cropX ?? 0.5)));
      const rawCropXEnd =
        s.cropXEnd !== undefined && Number.isFinite(Number(s.cropXEnd))
          ? Math.min(1.0, Math.max(0.0, Number(s.cropXEnd)))
          : cropX;
      const rawVel = String(s.velocityCurve || '').toLowerCase().trim();
      const velocityCurve: VelocityCurve | undefined =
        rawVel === 'ramp_in' || rawVel === 'ramp_out' || rawVel === 'steady' || rawVel === 'beat_pulse'
          ? (rawVel as VelocityCurve)
          : undefined;
      return {
        id: `seg_${idx + 1}`,
        startSec: Math.round(startSec * 100) / 100,
        endSec: Math.round(endSec * 100) / 100,
        reason: (s.reason || 'Selected key moment').slice(0, 120),
        zoomPunch: Math.min(1.25, Math.max(1.0, Number(s.zoomPunch) || 1.0)),
        cameraMotion: normalizeCameraMotion(s.cameraMotion),
        cropX: Math.round(cropX * 100) / 100,
        cropXEnd: Math.round(rawCropXEnd * 100) / 100,
        speed: Math.min(1.5, Math.max(minSpeed, Number(s.speed) || 1.0)),
        transitionIn: idx === 0 ? ('cut' as const) : normalizeTransition(s.transitionIn),
        stageLayout: normalizeStageLayout(s.stageLayout),
        ...(s.sourceClipId ? { sourceClipId: String(s.sourceClipId) } : {}),
        ...(velocityCurve ? { velocityCurve } : {}),
        ...(typeof s.flashIn === 'boolean' ? { flashIn: s.flashIn } : {}),
      };
    })
    .filter((s) => s.endSec - s.startSec >= 0.45);

  if (segments.length === 0) {
    const fallbackEnd = Math.min(maxDur, requestedTargetDur);
    segments = [
      {
        id: 'seg_1',
        startSec: 0,
        endSec: Math.max(0.5, Math.round(fallbackEnd * 100) / 100),
        reason: 'Primary clip segment',
        zoomPunch: 1.05,
        cameraMotion: 'push_in',
        cropX: 0.5,
        cropXEnd: 0.5,
        speed: 1.0,
        transitionIn: 'cut',
        stageLayout: 'full',
      },
    ];
  }

  const cappedSegments: CutSegment[] = [];
  let accum = 0;
  let prevRawDur = 0;

  for (const seg of segments) {
    const rawDur = (seg.endSec - seg.startSec) / seg.speed;
    const isTransition = cappedSegments.length > 0 && seg.transitionIn !== 'cut';
    const overlap =
      isTransition && prevRawDur >= 1.1 && rawDur >= 1.1
        ? Math.min(0.16, prevRawDur * 0.14, rawDur * 0.14)
        : 0;
    const netAdd = rawDur - overlap;

    if (accum + netAdd <= requestedTargetDur + 0.15) {
      const normalizedSeg: CutSegment = {
        ...seg,
        id: `seg_${cappedSegments.length + 1}`,
        transitionIn: cappedSegments.length === 0 ? ('cut' as const) : seg.transitionIn,
      };
      cappedSegments.push(normalizedSeg);
      accum += netAdd;
      prevRawDur = rawDur;
    } else {
      const remaining = requestedTargetDur - accum + overlap;
      if (remaining >= 0.9 || cappedSegments.length === 0) {
        const trimmedRawDur = Math.max(0.5, remaining);
        const trimmedEndSec = Math.min(
          maxDur,
          Math.round((seg.startSec + trimmedRawDur * seg.speed) * 100) / 100,
        );
        if (trimmedEndSec - seg.startSec >= 0.45) {
          const actualRawDur = (trimmedEndSec - seg.startSec) / seg.speed;
          const actualOverlap =
            isTransition && prevRawDur >= 1.1 && actualRawDur >= 1.1
              ? Math.min(0.16, prevRawDur * 0.14, actualRawDur * 0.14)
              : 0;
          cappedSegments.push({
            ...seg,
            id: `seg_${cappedSegments.length + 1}`,
            endSec: trimmedEndSec,
            transitionIn: cappedSegments.length === 0 ? ('cut' as const) : seg.transitionIn,
          });
          accum += actualRawDur - actualOverlap;
        }
      }
      break;
    }
  }

  let captions: CaptionPhrase[];
  if (authoritativeCaptions && authoritativeCaptions.length > 0) {
    captions = authoritativeCaptions.map((c, idx) => ({
      ...c,
      id: `cap_${idx + 1}`,
    }));
  } else {
    captions = sanitizeCaptionPhrases(raw.captions || [], maxDur);
  }

  // Snap segment boundaries away from mid-word interiors
  const allWords: WordTiming[] = captions.flatMap((c) =>
    c.words && c.words.length > 0 ? c.words : [{ word: c.text, startSec: c.startSec, endSec: c.endSec }],
  );
  if (allWords.length > 0) {
    for (let i = 0; i < cappedSegments.length; i++) {
      const seg = cappedSegments[i];
      if (seg.startSec > 0.08) {
        const hitStart = allWords.find(
          (w) => seg.startSec > w.startSec + 0.05 && seg.startSec < w.endSec - 0.05,
        );
        if (hitStart) {
          seg.startSec = Math.max(0, Math.round((hitStart.startSec - 0.04) * 100) / 100);
        }
      }
      if (seg.endSec < maxDur - 0.08) {
        const hitEnd = allWords.find(
          (w) => seg.endSec > w.startSec + 0.05 && seg.endSec < w.endSec - 0.05,
        );
        if (hitEnd && hitEnd.endSec + 0.05 - seg.startSec >= 0.5) {
          seg.endSec = Math.min(maxDur, Math.round((hitEnd.endSec + 0.05) * 100) / 100);
        }
      }
    }
  }

  const computeSegmentsAccum = (segs: CutSegment[]): number => {
    let total = 0;
    let prevRaw = 0;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const rawD = Math.max(0.4, (s.endSec - s.startSec) / Math.max(minSpeed, s.speed || 1));
      const ov =
        i > 0 && s.transitionIn !== 'cut' && prevRaw >= 1.1 && rawD >= 1.1
          ? Math.min(0.16, prevRaw * 0.14, rawD * 0.14)
          : 0;
      total += rawD - ov;
      prevRaw = rawD;
    }
    return total;
  };

  // Top-up duration if source is long enough (>= 92% target) but AI undershot (< 85% target)
  let currentAccum = computeSegmentsAccum(cappedSegments);
  if (
    maxDur >= requestedTargetDur * 0.92 &&
    currentAccum < requestedTargetDur * 0.85 &&
    cappedSegments.length > 0
  ) {
    const lastSeg = cappedSegments[cappedSegments.length - 1];
    const isChronological = cappedSegments.every(
      (s, i) => i === 0 || s.startSec >= cappedSegments[i - 1].endSec - 0.05,
    );
    if (isChronological && lastSeg.endSec < maxDur - 0.6) {
      const deficitOut = requestedTargetDur - currentAccum;
      const desiredEnd = Math.min(maxDur, lastSeg.endSec + deficitOut * lastSeg.speed);
      let chosenEnd = desiredEnd;
      if (captions.length > 0) {
        const boundaryCandidates = captions.filter(
          (c) => c.endSec > lastSeg.endSec + 1.2 && c.endSec <= Math.min(maxDur, desiredEnd + 1.2),
        );
        if (boundaryCandidates.length > 0) {
          const sentenceEnd = boundaryCandidates
            .filter((c) => /[.!?]$/.test(c.text.trim()) && Math.abs(c.endSec - desiredEnd) <= 3.0)
            .sort((a, b) => Math.abs(a.endSec - desiredEnd) - Math.abs(b.endSec - desiredEnd))[0];
          const nearestPhrase = boundaryCandidates
            .slice()
            .sort((a, b) => Math.abs(a.endSec - desiredEnd) - Math.abs(b.endSec - desiredEnd))[0];
          chosenEnd = Math.min(maxDur, (sentenceEnd || nearestPhrase).endSec + 0.06);
        }
      }
      if (chosenEnd > lastSeg.endSec + 0.5) {
        lastSeg.endSec = Math.round(chosenEnd * 100) / 100;
        currentAccum = computeSegmentsAccum(cappedSegments);
      }
    }

    // If extending tail hit maxDur and we are still significantly short, extend first segment lead-in
    if (isChronological && currentAccum < requestedTargetDur * 0.85 && cappedSegments[0].startSec > 0.8) {
      const firstSeg = cappedSegments[0];
      const deficitOut = requestedTargetDur - currentAccum;
      const desiredStart = Math.max(0, firstSeg.startSec - deficitOut * firstSeg.speed);
      let chosenStart = desiredStart;
      if (captions.length > 0) {
        const leadCandidates = captions.filter(
          (c) => c.startSec >= Math.max(0, desiredStart - 1.0) && c.startSec < firstSeg.startSec - 1.0,
        );
        if (leadCandidates.length > 0) {
          const nearestStart = leadCandidates
            .slice()
            .sort((a, b) => Math.abs(a.startSec - desiredStart) - Math.abs(b.startSec - desiredStart))[0];
          chosenStart = Math.max(0, nearestStart.startSec - 0.04);
        }
      }
      if (chosenStart < firstSeg.startSec - 0.4) {
        firstSeg.startSec = Math.round(chosenStart * 100) / 100;
        currentAccum = computeSegmentsAccum(cappedSegments);
      }
    }
  }

  const detectedCategory = normalizeCategory(raw.detectedCategory);
  const resolvedCropFocus = normalizeCropFocus(raw.cropFocus);
  const resolvedAspectRatio = getTargetAspectRatio(config.platform);
  const isPortraitSource = mediaInfo.width / Math.max(1, mediaInfo.height) < 0.78;
  const isPortraitTalkingHead = isPortraitSource && detectedCategory === 'talking_head';

  // Protect vertical talking-head subjects from aggressive zoom/pan clipping
  if (isPortraitTalkingHead && resolvedCropFocus !== 'gaming_split') {
    for (let i = 0; i < cappedSegments.length; i++) {
      const seg = cappedSegments[i];
      seg.zoomPunch = Math.min(1.06, Math.max(1.0, seg.zoomPunch));
      if (seg.cameraMotion === 'pan_left' || seg.cameraMotion === 'pan_right') {
        seg.cameraMotion = i % 2 === 0 ? 'push_in' : 'static';
      }
      seg.cropX = Math.round(Math.min(0.58, Math.max(0.42, seg.cropX)) * 100) / 100;
      seg.cropXEnd = Math.round(
        Math.min(0.58, Math.max(0.42, seg.cropXEnd ?? seg.cropX)) * 100,
      ) / 100;
    }
  }

  const resolvedMotionGraphicsEnabled =
    typeof config.motionGraphicsEnabled === 'boolean'
      ? config.motionGraphicsEnabled
      : Boolean(raw.motionGraphicsEnabled);

  const motionGraphics: MotionGraphicItem[] = resolvedMotionGraphicsEnabled
    ? (raw.motionGraphics || [])
        .map((mg, idx) => {
          const mgType = normalizeMotionGraphicType(mg.type);
          const minDur = mgType === 'polarity_invert' ? 0.8 : 1.1;
          const startSec = Math.max(0, Math.min(maxDur - 0.7, Number(mg.startSec) || 0));
          const endSec = Math.max(
            startSec + minDur,
            Math.min(maxDur, Number(mg.endSec) || startSec + (mgType === 'polarity_invert' ? 1.4 : 2.5)),
          );
          const cleanedItems = Array.isArray(mg.items)
            ? mg.items.map((x) => String(x || '').trim().slice(0, 38)).filter(Boolean).slice(0, 5)
            : undefined;
          const rawSub = mg.subtitle ? String(mg.subtitle).trim().slice(0, 90) : undefined;
          const resolvedSub =
            rawSub || (cleanedItems && cleanedItems.length > 0 ? cleanedItems.join(' | ').slice(0, 90) : undefined);

          return {
            id: `mg_${idx + 1}`,
            type: mgType,
            startSec: Math.round(startSec * 100) / 100,
            endSec: Math.round(endSec * 100) / 100,
            title: String(mg.title || '').trim().slice(0, 46),
            subtitle: resolvedSub,
            ...(cleanedItems && cleanedItems.length > 0 ? { items: cleanedItems } : {}),
            accentColor: normalizeAccentColor(mg.accentColor),
          };
        })
        .filter((mg) => mg.title.length > 0 && mg.endSec > mg.startSec + 0.7)
        .slice(0, 5)
    : [];

  // Automatic split_stage slicing for 9:16 talking-head videos when heavy cards/diagrams appear
  let finalSegments = cappedSegments;
  if (
    isPortraitTalkingHead &&
    resolvedAspectRatio === '9:16' &&
    resolvedMotionGraphicsEnabled &&
    motionGraphics.length > 0 &&
    resolvedCropFocus !== 'gaming_split'
  ) {
    const SPLIT_STAGE_TYPES = new Set<MotionGraphicType>([
      'headline_punch',
      'selection_box',
      'list_cascade',
      'stacked_rows',
      'step_grid',
      'flow_pipeline',
      'terminal_meter',
    ]);
    const splitGraphics = motionGraphics.filter((mg) => SPLIT_STAGE_TYPES.has(mg.type));
    for (const mg of splitGraphics) {
      const nextList: CutSegment[] = [];
      for (const seg of finalSegments) {
        if (seg.stageLayout === 'split_stage') {
          nextList.push(seg);
          continue;
        }
        const ovStart = Math.max(seg.startSec, mg.startSec);
        const ovEnd = Math.min(seg.endSec, mg.endSec);
        if (ovEnd - ovStart < 0.85) {
          nextList.push(seg);
          continue;
        }
        const preDur = ovStart - seg.startSec;
        const postDur = seg.endSec - ovEnd;
        const splitStart = preDur >= 0.8 ? ovStart : seg.startSec;
        const splitEnd = postDur >= 0.8 ? ovEnd : seg.endSec;

        if (splitStart > seg.startSec + 0.05) {
          nextList.push({
            ...seg,
            endSec: Math.round(splitStart * 100) / 100,
          });
        }
        nextList.push({
          ...seg,
          startSec: Math.round(splitStart * 100) / 100,
          endSec: Math.round(splitEnd * 100) / 100,
          transitionIn: splitStart > seg.startSec + 0.05 ? 'cut' : seg.transitionIn,
          stageLayout: 'split_stage',
          cameraMotion: 'static',
          zoomPunch: 1.0,
        });
        if (splitEnd < seg.endSec - 0.05) {
          nextList.push({
            ...seg,
            startSec: Math.round(splitEnd * 100) / 100,
            transitionIn: 'cut',
          });
        }
      }
      finalSegments = nextList;
    }
    finalSegments = finalSegments.map((s, idx) => ({
      ...s,
      id: `seg_${idx + 1}`,
      transitionIn: idx === 0 ? ('cut' as const) : s.transitionIn,
    }));
  }

  accum = computeSegmentsAccum(finalSegments);

  const insights =
    raw.researchInsights.length > 0
      ? raw.researchInsights.slice(0, 5)
      : ['Applied dynamic subject framing, smooth camera motion, and audio loudness normalization.'];

  const userRequestedNoCaptions =
    config.captionStyle === 'none' ||
    /\b(no\s+captions?|no\s+subtitles?|without\s+captions?|without\s+subtitles?)\b/i.test(
      config.customPrompt || '',
    );
  let resolvedCaptionStyle =
    config.captionStyle && config.captionStyle !== 'auto'
      ? config.captionStyle
      : normalizeCaptionStyle(raw.captionStyle);
  if (userRequestedNoCaptions) {
    resolvedCaptionStyle = 'none';
  } else if (captions.length === 0 && !mediaInfo.hasAudio) {
    resolvedCaptionStyle = 'none';
  } else if (captions.length > 0 && resolvedCaptionStyle === 'none') {
    resolvedCaptionStyle = 'karaoke_bold';
  }

  return {
    detectedCategory,
    hookTitle: (raw.hookTitle || 'Watch till the end').trim().slice(0, 70),
    directorSummary: (raw.directorSummary || 'Structured edit compiled for mobile retention.').trim(),
    researchInsights: insights,
    researchSources,
    targetDurationSec: Math.round(accum * 10) / 10,
    aspectRatio: resolvedAspectRatio,
    cropFocus: resolvedCropFocus,
    captionStyle: resolvedCaptionStyle,
    captionFont: normalizeCaptionFont(raw.captionFont),
    colorPreset:
      config.colorPreset && config.colorPreset !== 'auto'
        ? config.colorPreset
        : normalizeColorPreset(raw.colorPreset),
    filmLook:
      config.filmLook && config.filmLook !== 'auto'
        ? config.filmLook
        : normalizeFilmLook(raw.filmLook),
    editIntensity:
      config.editIntensity && config.editIntensity !== 'auto'
        ? config.editIntensity
        : normalizeIntensity(raw.editIntensity),
    showProgressBar:
      typeof config.showProgressBar === 'boolean'
        ? config.showProgressBar
        : Boolean(raw.showProgressBar),
    motionGraphicsEnabled: resolvedMotionGraphicsEnabled,
    audioNormalize: Boolean(raw.audioNormalize),
    sfxEnabled:
      typeof config.sfxEnabled === 'boolean' ? config.sfxEnabled : Boolean(raw.sfxEnabled),
    segments: finalSegments,
    captions,
    motionGraphics,
    socialCopy: {
      title: (raw.socialCopy?.title || 'New Short Clip').trim(),
      description: (raw.socialCopy?.description || 'Edited automatically with CutCraft Studio.').trim(),
      hashtags: (raw.socialCopy?.hashtags || ['#shorts', '#tiktok']).slice(0, 8),
    },
  };
}

const EDIT_SCRIPT_PROPERTIES = {
  detectedCategory: { type: Type.STRING },
  hookTitle: { type: Type.STRING },
  viralityScore: { type: Type.NUMBER },
  viralityReason: { type: Type.STRING },
  directorSummary: { type: Type.STRING },
  researchInsights: { type: Type.ARRAY, items: { type: Type.STRING } },
  cropFocus: { type: Type.STRING },
  captionStyle: { type: Type.STRING },
  captionFont: { type: Type.STRING },
  colorPreset: { type: Type.STRING },
  filmLook: { type: Type.STRING },
  editIntensity: { type: Type.STRING },
  showProgressBar: { type: Type.BOOLEAN },
  motionGraphicsEnabled: { type: Type.BOOLEAN },
  audioNormalize: { type: Type.BOOLEAN },
  sfxEnabled: { type: Type.BOOLEAN },
  segments: {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        startSec: { type: Type.NUMBER },
        endSec: { type: Type.NUMBER },
        reason: { type: Type.STRING },
        zoomPunch: { type: Type.NUMBER },
        cameraMotion: { type: Type.STRING },
        cropX: { type: Type.NUMBER },
        cropXEnd: { type: Type.NUMBER },
        speed: { type: Type.NUMBER },
        transitionIn: { type: Type.STRING },
        stageLayout: { type: Type.STRING },
        sourceClipId: { type: Type.STRING },
        velocityCurve: { type: Type.STRING },
        flashIn: { type: Type.BOOLEAN },
      },
      required: ['startSec', 'endSec', 'reason'],
    },
  },
  captions: {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        startSec: { type: Type.NUMBER },
        endSec: { type: Type.NUMBER },
        text: { type: Type.STRING },
        emphasisWord: { type: Type.STRING },
      },
      required: ['startSec', 'endSec', 'text'],
    },
  },
  motionGraphics: {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        type: { type: Type.STRING },
        startSec: { type: Type.NUMBER },
        endSec: { type: Type.NUMBER },
        title: { type: Type.STRING },
        subtitle: { type: Type.STRING },
        items: { type: Type.ARRAY, items: { type: Type.STRING } },
        accentColor: { type: Type.STRING },
      },
      required: ['type', 'startSec', 'endSec', 'title'],
    },
  },
  socialCopy: {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING },
      description: { type: Type.STRING },
      hashtags: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ['title', 'description', 'hashtags'],
  },
};

const EDIT_SCRIPT_REQUIRED = [
  'detectedCategory',
  'hookTitle',
  'directorSummary',
  'researchInsights',
  'cropFocus',
  'captionStyle',
  'captionFont',
  'colorPreset',
  'filmLook',
  'editIntensity',
  'showProgressBar',
  'motionGraphicsEnabled',
  'audioNormalize',
  'sfxEnabled',
  'segments',
  'motionGraphics',
  'socialCopy',
];

const EDIT_SCRIPT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: EDIT_SCRIPT_PROPERTIES,
  required: [...EDIT_SCRIPT_REQUIRED, 'captions'],
};

const BATCH_EDIT_SCRIPT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    clips: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: EDIT_SCRIPT_PROPERTIES,
        required: EDIT_SCRIPT_REQUIRED,
      },
    },
  },
  required: ['clips'],
};

function buildTranscriptSummaryBlock(captions: CaptionPhrase[]): string {
  if (captions.length === 0) return '';
  return captions
    .slice(0, 260)
    .map((c) => `[${c.startSec.toFixed(2)}-${c.endSec.toFixed(2)}] ${c.text}`)
    .join('\n');
}

function modelDisplayName(model: AiDirectorModel): string {
  return model === 'gemini-3.1-flash-lite' ? 'Gemini 3.1 Flash Lite' : 'Gemini 4 Hydrogen';
}

function buildSnippetForWindow(captions: CaptionPhrase[], startSec: number, endSec: number): string {
  const overlapping = captions
    .filter((c) => c.endSec >= startSec - 0.1 && c.startSec <= endSec + 0.1)
    .map((c) => c.text.trim())
    .filter(Boolean);
  if (overlapping.length === 0) return 'Visual highlight window.';
  const joined = overlapping.join(' ').replace(/\s+/g, ' ').trim();
  return joined.length > 175 ? `${joined.slice(0, 172)}...` : joined;
}

const RawDiscoverySchema = z.object({
  clips: z
    .array(
      z.object({
        startSec: z.coerce.number(),
        endSec: z.coerce.number(),
        hookTitle: z.string().optional().default('Watch this moment'),
        viralityScore: z.coerce.number().optional().default(84),
        viralityReason: z.string().optional().default('Strong opening hook and clear payoff.'),
      }),
    )
    .optional()
    .default([]),
});

export async function discoverViralCandidates(params: {
  proxyPath: string;
  audioPath: string | null;
  mediaInfo: MediaInfo;
  silenceIntervals: SilenceInterval[];
  config: JobConfig;
  onPhase?: (phase: 'transcribing' | 'researching' | 'waiting', detail?: string) => void;
}): Promise<{
  candidates: DiscoveryCandidate[];
  captions: CaptionPhrase[];
  transcriptPhrases: TranscriptPhrase[];
}> {
  const { proxyPath, audioPath, mediaInfo, config, onPhase } = params;
  const ai = getAiClient();
  const workDir = path.dirname(proxyPath);
  const preferredModel = config.aiModel || MODEL_DIRECTOR;
  const requestedClips = Math.max(2, Math.min(5, Number(config.clipCount) || 3));
  const effectiveTargetDur = Math.min(config.targetDurationSec, mediaInfo.durationSec);
  const minWindowDur = Math.min(mediaInfo.durationSec, Math.max(8, Math.round(effectiveTargetDur * 0.9)));

  // Step 1: Transcribe speech once (Groq Whisper preferred, Gemini fallback)
  let captions: CaptionPhrase[] = [];
  if (mediaInfo.hasAudio && audioPath && isGroqConfigured()) {
    onPhase?.('transcribing', 'Transcribing word-level speech with Groq Whisper');
    const groqOut = await transcribeWithGroqWhisper({
      audioPath,
      workDir,
      durationSec: mediaInfo.durationSec,
    });
    if (groqOut && groqOut.length > 0) {
      captions = groqOut;
    }
  }

  if (captions.length === 0 && mediaInfo.hasAudio && audioPath) {
    onPhase?.('transcribing', `Transcribing speech with ${modelDisplayName(preferredModel)}`);
    try {
      const geminiTx = await generateWithModelFallback({
        preferredModel,
        runWithModel: (model) => transcribeVerbatimWordTimings({ ai, audioPath, mediaInfo, model }),
        onWaiting: (waitSec, reason) =>
          onPhase?.(
            'waiting',
            reason === 'overload'
              ? `AI servers are busy. Auto-retrying in ${waitSec}s`
              : `Gemini rate limit reached. Auto-retrying in ${waitSec}s`,
          ),
        onFallbackModel: (fb) =>
          onPhase?.('transcribing', `Primary AI model busy. Switching to ${modelDisplayName(fb)}`),
      });
      if (geminiTx.length > 0) {
        captions = geminiTx;
      }
    } catch (err) {
      if (isFatalApiError(err)) throw err;
    }
  }

  const transcriptPhrases: TranscriptPhrase[] = captions.map((c) => ({
    startSec: c.startSec,
    endSec: c.endSec,
    text: c.text,
    words: c.words,
  }));

  onPhase?.('researching', `Finding top ${requestedClips} viral clip windows`);

  // Step 2: Lightweight window ranking before full directing tokens are spent
  let rankedWindows: ViralWindowCandidate[] = [];
  if (captions.length > 0 && isGroqConfigured()) {
    const groqRanked = await rankViralMomentsWithGroq({
      transcript: transcriptPhrases,
      durationSec: mediaInfo.durationSec,
      targetDurationSec: config.targetDurationSec,
      clipCount: requestedClips,
      platform: config.platform,
      styleMode: config.styleMode,
      customPrompt: config.customPrompt,
    });
    if (groqRanked && groqRanked.length > 0) {
      rankedWindows = groqRanked;
    }
  }

  if (rankedWindows.length === 0) {
    const transcriptBlock = buildTranscriptSummaryBlock(captions);
    const discoveryPrompt = `Identify the TOP ${requestedClips} distinct, non-overlapping viral clip windows from this ${mediaInfo.durationSec.toFixed(1)}s video.
Target clip length: ${minWindowDur.toFixed(0)}s to ${effectiveTargetDur.toFixed(0)}s each (aim close to ${effectiveTargetDur.toFixed(0)}s when source length allows).
Platform: ${config.platform}, Style: ${config.styleMode}
Custom note: ${config.customPrompt || 'None'}
${transcriptBlock ? `\nTranscript:\n${transcriptBlock.slice(0, 10000)}` : ''}

Return valid JSON:
{
  "clips": [
    {
      "startSec": number,
      "endSec": number,
      "hookTitle": "3 to 7 word hook (no emojis or em dashes)",
      "viralityScore": integer 60 to 99,
      "viralityReason": "1 short sentence explaining hook and payoff"
    }
  ]
}`;

    let uploadedName: string | null = null;
    try {
      let contents: unknown = discoveryPrompt;
      if (!transcriptBlock) {
        const videoPrep = await prepareVideoPart(ai, proxyPath);
        uploadedName = videoPrep.uploadedName;
        contents = { parts: [videoPrep.part, { text: discoveryPrompt }] };
      }
      const res = await generateWithModelFallback({
        preferredModel,
        runWithModel: (model) =>
          ai.models.generateContent({
            model,
            contents: contents as Parameters<typeof ai.models.generateContent>[0]['contents'],
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
            },
          }),
        onWaiting: (waitSec, reason) =>
          onPhase?.(
            'waiting',
            reason === 'overload'
              ? `AI servers are busy. Auto-retrying in ${waitSec}s`
              : `Gemini rate limit reached. Auto-retrying in ${waitSec}s`,
          ),
        onFallbackModel: (fb) =>
          onPhase?.('researching', `Primary AI model busy. Switching to ${modelDisplayName(fb)}`),
      });
      const parsed = RawDiscoverySchema.parse(JSON.parse(extractJsonText(res.text ?? '{}')));
      rankedWindows = parsed.clips.map((c, idx) => {
        const startSec = Math.max(0, Math.min(mediaInfo.durationSec - 4, Number(c.startSec) || 0));
        let endSec = Math.max(
          startSec + 4,
          Math.min(mediaInfo.durationSec, Number(c.endSec) || startSec + effectiveTargetDur),
        );
        if (mediaInfo.durationSec - startSec >= minWindowDur && endSec - startSec < minWindowDur) {
          endSec = Math.min(mediaInfo.durationSec, startSec + effectiveTargetDur);
        }
        return {
          startSec: Math.round(startSec * 100) / 100,
          endSec: Math.round(endSec * 100) / 100,
          hookTitle: String(c.hookTitle || `Clip Highlight ${idx + 1}`).trim().slice(0, 70),
          viralityScore: Math.max(55, Math.min(99, Math.round(Number(c.viralityScore) || 86 - idx * 4))),
          viralityReason: String(c.viralityReason || 'Strong opening hook and clear payoff.').trim().slice(0, 180),
        };
      });
    } catch (err) {
      if (isFatalApiError(err)) throw err;
      console.warn('[discoverViralCandidates] Lightweight ranking fallback:', err instanceof Error ? err.message : err);
    } finally {
      if (uploadedName) {
        ai.files.delete({ name: uploadedName }).catch(() => {});
      }
    }
  }

  // Deterministic window fallback if no ranked windows came back
  if (rankedWindows.length === 0) {
    const span = Math.max(4, effectiveTargetDur);
    const step = Math.max(4, (mediaInfo.durationSec - span) / Math.max(1, requestedClips - 1));
    for (let i = 0; i < requestedClips; i++) {
      const startSec = Math.min(Math.max(0, mediaInfo.durationSec - span), Math.round(i * step * 10) / 10);
      const endSec = Math.min(mediaInfo.durationSec, Math.round((startSec + span) * 10) / 10);
      if (rankedWindows.some((w) => Math.abs(w.startSec - startSec) < 2)) continue;
      rankedWindows.push({
        startSec,
        endSec,
        hookTitle: `Clip Highlight ${i + 1}`,
        viralityScore: 90 - i * 4,
        viralityReason: 'Selected balanced highlight segment across timeline.',
      });
    }
  }

  const candidates: DiscoveryCandidate[] = rankedWindows
    .slice(0, requestedClips)
    .sort((a, b) => b.viralityScore - a.viralityScore)
    .map((w, idx) => ({
      id: `cand_${idx + 1}`,
      startSec: Math.round(w.startSec * 100) / 100,
      endSec: Math.round(w.endSec * 100) / 100,
      hookTitle: w.hookTitle,
      viralityScore: w.viralityScore,
      viralityReason: w.viralityReason,
      transcriptSnippet: buildSnippetForWindow(captions, w.startSec, w.endSec),
    }));

  return { candidates, captions, transcriptPhrases };
}

export async function compileSelectedCandidates(params: {
  proxyPath: string;
  audioPath: string | null;
  mediaInfo: MediaInfo;
  silenceIntervals: SilenceInterval[];
  config: JobConfig;
  selectedCandidates: DiscoveryCandidate[];
  cachedCaptions?: CaptionPhrase[];
  onPhase?: (phase: 'transcribing' | 'researching' | 'directing' | 'waiting', detail?: string) => void;
}): Promise<{
  clips: ClipCandidate[];
  editScript: EditScript;
  transcriptPhrases: TranscriptPhrase[];
}> {
  const {
    proxyPath,
    audioPath,
    mediaInfo,
    silenceIntervals,
    config,
    selectedCandidates,
    cachedCaptions,
    onPhase,
  } = params;
  const ai = getAiClient();
  const workDir = path.dirname(proxyPath);
  const preferredModel = config.aiModel || MODEL_DIRECTOR;
  const targetClipCount = Math.max(1, selectedCandidates.length);
  const authoritativeCaptions =
    cachedCaptions && cachedCaptions.length > 0 ? cachedCaptions : undefined;

  const candidateWindows: ViralWindowCandidate[] = selectedCandidates.map((c) => ({
    startSec: c.startSec,
    endSec: c.endSec,
    hookTitle: c.hookTitle,
    viralityScore: c.viralityScore,
    viralityReason: c.viralityReason,
  }));

  const { part: videoPart, uploadedName } = await prepareVideoPart(ai, proxyPath);
  const includeAudioInGemini =
    !authoritativeCaptions &&
    Boolean(
      audioPath &&
        fs.existsSync(audioPath) &&
        fs.statSync(audioPath).size > 0 &&
        fs.statSync(audioPath).size <= 12 * 1024 * 1024,
    );
  const audioPart = includeAudioInGemini
    ? {
        inlineData: {
          mimeType: 'audio/mp3',
          data: fs.readFileSync(audioPath!).toString('base64'),
        },
      }
    : null;

  try {
    const silenceSummary =
      silenceIntervals.length > 0
        ? silenceIntervals
            .slice(0, 20)
            .map((s) => `${s.startSec.toFixed(2)}s-${s.endSec.toFixed(2)}s (${s.durationSec.toFixed(2)}s)`)
            .join(', ')
        : 'None detected.';

    const effectiveTargetDur = Math.min(config.targetDurationSec, mediaInfo.durationSec);
    const minAimDur = Math.min(effectiveTargetDur, Math.max(8, effectiveTargetDur * 0.9));
    const targetAspect = getTargetAspectRatio(config.platform);
    const isPortraitSource = mediaInfo.width / Math.max(1, mediaInfo.height) < 0.78;
    const researchSources: ResearchSource[] = [];
    const transcriptBlock = authoritativeCaptions
      ? buildTranscriptSummaryBlock(authoritativeCaptions)
      : '';

    const candidateWindowHint =
      candidateWindows.length > 0
        ? `\nUser-Selected Clip Window(s) to Direct & Compile (compile ONLY these exact windows!):\n${candidateWindows
            .map(
              (w, i) =>
                `${i + 1}. [${w.startSec.toFixed(1)}s - ${w.endSec.toFixed(1)}s] Score ${w.viralityScore}: "${w.hookTitle}" (${w.viralityReason})`,
            )
            .join('\n')}`
        : '';

    onPhase?.(
      'directing',
      targetClipCount > 1
        ? `Directing ${targetClipCount} selected clips with ${modelDisplayName(preferredModel)}`
        : `Directing selected clip with ${modelDisplayName(preferredModel)}`,
    );

    const sharedRules = `Video Metadata:
- Source Dimensions: ${mediaInfo.width}x${mediaInfo.height} (${isPortraitSource ? 'Already Vertical Portrait 9:16' : 'Landscape/Wide'}, fps: ${mediaInfo.fps})
- Source Duration: ${mediaInfo.durationSec.toFixed(2)} seconds
- Has Audio Track: ${mediaInfo.hasAudio ? 'YES' : 'NO'}
- Target Platform: ${config.platform} (Aspect Ratio: ${targetAspect})
- Target Edited Duration per Clip: ${minAimDur.toFixed(1)}s to ${effectiveTargetDur.toFixed(1)}s (aim right around ${effectiveTargetDur.toFixed(1)}s; do NOT stop early at 18-22s when ${effectiveTargetDur.toFixed(0)}s is requested!)
- User Requested Style: ${config.styleMode}
- User Pre-Generation Options: Motion Graphics=${config.motionGraphicsEnabled === false ? 'OFF (return motionGraphics: [] and motionGraphicsEnabled: false)' : 'ON'}, Progress Bar=${config.showProgressBar === false ? 'OFF' : 'ON'}, Transition SFX=${config.sfxEnabled === false ? 'OFF' : 'ON'}, Captions=${config.captionStyle || 'auto'}, Pacing=${config.editIntensity || 'auto'}, Color=${config.colorPreset || 'auto'}, FilmLook=${config.filmLook || 'auto'}
- User Custom Note: ${config.customPrompt || 'None'}

Dead-Air Silences:
${silenceSummary}
${transcriptBlock ? `\nVerified Word-Aligned Transcript (ALREADY transcribed verbatim; you may return captions: []):\n${transcriptBlock.slice(0, 9000)}` : ''}
${candidateWindowHint}

CRITICAL RULES:
1. ${authoritativeCaptions ? 'CAPTIONS ALREADY VERIFIED: Verbatim word-level captions are already captured. Set captions: [] to keep output fast and focus on visual framing, hooks, cuts, and motionGraphics.' : mediaInfo.hasAudio ? '100% VERBATIM SUBTITLE CAPTIONS: Listen closely to EVERY spoken word from 0.00s to ' + mediaInfo.durationSec.toFixed(2) + 's. Transcribe EVERY spoken word verbatim in captions[] as punchy 2-to-4 word phrases ({ startSec, endSec, text, emphasisWord }) with exact timestamps accurate to 0.05s.' : 'No audio track in source video.'}
2. ACCURATE DURATION: Select segments per clip whose total edited duration sum((endSec - startSec) / speed) lands between ${minAimDur.toFixed(1)}s and ${effectiveTargetDur.toFixed(1)}s whenever source length allows.
3. CLEAN SPEECH BOUNDARY CUTS: Place segment startSec and endSec ONLY at natural sentence pauses so no spoken word is ever chopped mid-word.
4. PORTRAIT-SAFE SUBJECT FRAMING: ${isPortraitSource ? 'Source is already 9:16 portrait! For talking_head, keep zoomPunch between 1.0 and 1.05, keep cropX/cropXEnd centered near 0.50, and NEVER use pan_left or pan_right (use "static" or gentle "push_in").' : 'Set cropX and cropXEnd (0.0 left to 1.0 right) so the main speaker/subject stays centered! Keep cropFocus="auto" unless gaming_split is needed.'}
5. FACE-SAFE STAGE & TRANSITIONS: Keep at least 60% of cuts as clean "cut"; Segment 1 must be "cut". On talking_head 9:16 segments where multi-item diagrams or large headline cards appear ("headline_punch", "selection_box", "list_cascade", "stacked_rows", "step_grid", "flow_pipeline", "terminal_meter"), set stageLayout: "split_stage" so graphics never cover the speaker's face; keep "full" with chest-level badges ("lower_third", "stat_callout", "keyword_badge") or "polarity_invert" on punchlines.
6. MOTION GRAPHICS VARIETY: ${config.motionGraphicsEnabled === false ? 'Motion Graphics are turned OFF by the user: return motionGraphics: [] and motionGraphicsEnabled: false.' : 'Include 2 to 4 non-overlapping motionGraphics callouts (placed after 2.9s). No emojis or em dashes.'}`;

    const notifyWait = (waitSec: number, reason?: 'rate_limit' | 'overload') => {
      onPhase?.(
        'waiting',
        reason === 'overload'
          ? `AI servers are busy. Auto-retrying in ${waitSec}s`
          : `Gemini rate limit reached. Auto-retrying in ${waitSec}s`,
      );
    };
    const notifyFallbackModel = (fb: AiDirectorModel) => {
      onPhase?.('directing', `Primary AI model busy. Switching to ${modelDisplayName(fb)}`);
    };
    const mediaParts = audioPart ? [videoPart, audioPart] : [videoPart];

    let rawClips: Array<z.infer<typeof RawEditScriptSchema>> = [];
    let lastCompileError: unknown = null;

    if (targetClipCount > 1) {
      const batchPrompt = `You are an expert short-form producer compiling the ${targetClipCount} user-selected viral clip(s) into deterministic Edit Script JSON objects.
${audioPart ? 'Attached are BOTH video visuals (MP4) and audio (MP3).' : 'Attached is the video clip (MP4).'}

${sharedRules}

Output JSON matching:
{
  "clips": [
    // Exactly ${targetClipCount} clips matching the User-Selected Clip Windows in order.
  ]
}`;

      try {
        const res = await generateWithModelFallback({
          preferredModel,
          runWithModel: (model) =>
            ai.models.generateContent({
              model,
              contents: { parts: [...mediaParts, { text: batchPrompt }] },
              config: {
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                responseMimeType: 'application/json',
                responseSchema: BATCH_EDIT_SCRIPT_RESPONSE_SCHEMA,
              },
            }),
          onWaiting: notifyWait,
          onFallbackModel: notifyFallbackModel,
        });
        const parsed = JSON.parse(extractJsonText(res.text ?? ''));
        rawClips = RawBatchResponseSchema.parse(parsed).clips;
      } catch (err1) {
        if (isFatalApiError(err1)) throw err1;
        lastCompileError = err1;
        if (!isTransientCapacityError(err1)) {
          try {
            const res2 = await generateWithModelFallback({
              preferredModel,
              runWithModel: (model) =>
                ai.models.generateContent({
                  model,
                  contents: { parts: [...mediaParts, { text: batchPrompt }] },
                  config: {
                    thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                    responseMimeType: 'application/json',
                  },
                }),
              onWaiting: notifyWait,
              onFallbackModel: notifyFallbackModel,
            });
            const parsed2 = JSON.parse(extractJsonText(res2.text ?? ''));
            rawClips = RawBatchResponseSchema.parse(parsed2).clips;
          } catch (err2) {
            if (isFatalApiError(err2)) throw err2;
            lastCompileError = err2;
          }
        }
      }
    }

    if (rawClips.length === 0) {
      const singlePrompt = `You are an expert short-form video director compiling the deterministic Edit Script JSON for our FFmpeg video engine.
${audioPart ? 'Attached are BOTH the video visuals (MP4) AND the isolated clean speech audio track (MP3).' : 'Attached is the video clip (MP4).'}

${sharedRules}

Output a valid JSON object matching the EditScript keys (including segments[] with cropX and cropXEnd, motionGraphics[], hookTitle, viralityScore, viralityReason, directorSummary, socialCopy${authoritativeCaptions ? '' : ', and captions[]'}).`;

      let parsedJson: unknown = null;
      try {
        const compileResponse = await generateWithModelFallback({
          preferredModel,
          runWithModel: (model) =>
            ai.models.generateContent({
              model,
              contents: { parts: [...mediaParts, { text: singlePrompt }] },
              config: {
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                responseMimeType: 'application/json',
                responseSchema: EDIT_SCRIPT_RESPONSE_SCHEMA,
              },
            }),
          onWaiting: notifyWait,
          onFallbackModel: notifyFallbackModel,
        });
        parsedJson = JSON.parse(extractJsonText(compileResponse.text ?? ''));
      } catch (err1) {
        if (isFatalApiError(err1)) throw err1;
        lastCompileError = err1;
      }

      if (!parsedJson && !isTransientCapacityError(lastCompileError)) {
        try {
          const compileResponse2 = await generateWithModelFallback({
            preferredModel,
            runWithModel: (model) =>
              ai.models.generateContent({
                model,
                contents: { parts: [...mediaParts, { text: singlePrompt }] },
                config: {
                  thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                  responseMimeType: 'application/json',
                },
              }),
            onWaiting: notifyWait,
            onFallbackModel: notifyFallbackModel,
          });
          parsedJson = JSON.parse(extractJsonText(compileResponse2.text ?? ''));
        } catch (err2) {
          if (isFatalApiError(err2)) throw err2;
          lastCompileError = err2;
        }
      }

      if (!parsedJson && !isTransientCapacityError(lastCompileError)) {
        const framePaths = await extractKeyframesForFallback(
          proxyPath,
          workDir,
          mediaInfo.durationSec,
          6,
        );
        try {
          const frameParts = framePaths.map((fp) => ({
            inlineData: {
              mimeType: 'image/jpeg',
              data: fs.readFileSync(fp).toString('base64'),
            },
          }));
          const fallbackParts = audioPart ? [...frameParts, audioPart] : frameParts;
          const compileResponse3 = await generateWithModelFallback({
            preferredModel,
            runWithModel: (model) =>
              ai.models.generateContent({
                model,
                contents: {
                  parts: [
                    ...fallbackParts,
                    {
                      text: `${singlePrompt}\n\nNote: Sampled ${framePaths.length} evenly-spaced video frames across ${mediaInfo.durationSec.toFixed(1)}s above.`,
                    },
                  ],
                },
                config: {
                  thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                  responseMimeType: 'application/json',
                },
              }),
            onWaiting: notifyWait,
            onFallbackModel: notifyFallbackModel,
          });
          parsedJson = JSON.parse(extractJsonText(compileResponse3.text ?? ''));
        } catch (err3) {
          if (isFatalApiError(err3)) throw err3;
          lastCompileError = err3;
        } finally {
          const framesDir = path.join(workDir, 'fallback_frames');
          if (fs.existsSync(framesDir)) {
            fs.rmSync(framesDir, { recursive: true, force: true });
          }
        }
      }

      if (parsedJson) {
        rawClips = [RawEditScriptSchema.parse(parsedJson)];
      } else if (isGroqConfigured()) {
        onPhase?.('directing', 'Gemini servers busy. Compiling Edit Script with Groq Llama');
        const transcriptForGroq: TranscriptPhrase[] = (authoritativeCaptions || []).map((c) => ({
          startSec: c.startSec,
          endSec: c.endSec,
          text: c.text,
          words: c.words,
        }));
        const groqFallbackClips = await compileFallbackBatchWithGroq({
          mediaInfo,
          transcript: transcriptForGroq,
          silenceIntervals,
          candidateWindows,
          targetDurationSec: config.targetDurationSec,
          clipCount: targetClipCount,
          platform: config.platform,
          styleMode: config.styleMode,
          customPrompt: config.customPrompt,
        });
        if (groqFallbackClips && groqFallbackClips.length > 0) {
          rawClips = groqFallbackClips.map((item) => RawEditScriptSchema.parse(item));
          console.info(`[compileSelectedCandidates] Compiled ${rawClips.length} clip(s) via Groq Llama fallback.`);
        }
      }

      if (rawClips.length === 0) {
        throw lastCompileError instanceof Error
          ? lastCompileError
          : new Error('503 UNAVAILABLE: AI director is currently experiencing high demand.');
      }
    }

    let finalCaptions = authoritativeCaptions;
    if (
      !finalCaptions &&
      mediaInfo.hasAudio &&
      rawClips.every((c) => c.captions.length === 0) &&
      audioPath &&
      !/\b(no\s+captions?|no\s+subtitles?|without\s+captions?|without\s+subtitles?)\b/i.test(
        config.customPrompt || '',
      )
    ) {
      onPhase?.('transcribing', 'Recovering verbatim word-level timestamps');
      try {
        const rec = await generateWithModelFallback({
          preferredModel,
          runWithModel: (model) => transcribeVerbatimWordTimings({ ai, audioPath, mediaInfo, model }),
          onWaiting: notifyWait,
          onFallbackModel: notifyFallbackModel,
        });
        if (rec.length > 0) finalCaptions = rec;
      } catch (transErr) {
        if (isFatalApiError(transErr)) throw transErr;
      }
    }

    const candidates: ClipCandidate[] = rawClips
      .slice(0, targetClipCount)
      .map((raw, idx) => {
        const script = sanitizeEditScript(
          raw,
          mediaInfo,
          config,
          researchSources,
          finalCaptions,
        );
        const rankedMeta = candidateWindows[idx];
        const score = Math.max(
          50,
          Math.min(
            99,
            Math.round(Number(raw.viralityScore) || rankedMeta?.viralityScore || 92 - idx * 4),
          ),
        );
        const reason = (
          raw.viralityReason ||
          rankedMeta?.viralityReason ||
          script.directorSummary ||
          'Strong opening hook and concise payoff.'
        )
          .trim()
          .slice(0, 180);

        return {
          id: `clip_${idx + 1}`,
          title: script.hookTitle,
          viralityScore: score,
          viralityReason: reason,
          durationSec: script.targetDurationSec,
          editScript: script,
        };
      })
      .sort((a, b) => b.viralityScore - a.viralityScore);

    const primaryScript = candidates[0].editScript;
    const transcriptPhrases: TranscriptPhrase[] = (finalCaptions || primaryScript.captions).map((c) => ({
      startSec: c.startSec,
      endSec: c.endSec,
      text: c.text,
      words: c.words,
    }));

    return {
      clips: candidates,
      editScript: primaryScript,
      transcriptPhrases,
    };
  } finally {
    if (uploadedName) {
      ai.files.delete({ name: uploadedName }).catch(() => {});
    }
  }
}

export async function runAiDirectorBatch(params: {
  proxyPath: string;
  audioPath: string | null;
  mediaInfo: MediaInfo;
  silenceIntervals: SilenceInterval[];
  config: JobConfig;
  onPhase?: (phase: 'transcribing' | 'researching' | 'directing' | 'waiting', detail?: string) => void;
}): Promise<{
  clips: ClipCandidate[];
  editScript: EditScript;
  transcriptPhrases: TranscriptPhrase[];
}> {
  const { proxyPath, audioPath, mediaInfo, silenceIntervals, config, onPhase } = params;
  const ai = getAiClient();
  const workDir = path.dirname(proxyPath);
  const preferredModel = config.aiModel || MODEL_DIRECTOR;
  const requestedClips = Math.max(1, Math.min(5, Number(config.clipCount) || 1));

  // Step 1: Fast Groq Whisper word-level transcription when GROQ_API_KEY is available
  let groqCaptions: CaptionPhrase[] | null = null;
  if (mediaInfo.hasAudio && audioPath && isGroqConfigured()) {
    onPhase?.('transcribing', 'Transcribing word-level speech with Groq Whisper');
    groqCaptions = await transcribeWithGroqWhisper({
      audioPath,
      workDir,
      durationSec: mediaInfo.durationSec,
    });
    if (groqCaptions && groqCaptions.length > 0) {
      console.info(`[runAiDirectorBatch] Groq Whisper transcribed ${groqCaptions.length} caption phrases.`);
    }
  }

  onPhase?.('researching', 'Preparing visual analysis and pacing candidates');

  // If multi-clip requested (>1) and Groq didn't transcribe yet, transcribe once via Gemini so candidate windows align cleanly
  if (requestedClips > 1 && mediaInfo.hasAudio && !groqCaptions && audioPath) {
    onPhase?.('transcribing', 'Transcribing speech for multi-clip moment detection');
    try {
      const geminiTx = await generateWithModelFallback({
        preferredModel,
        runWithModel: (model) => transcribeVerbatimWordTimings({ ai, audioPath, mediaInfo, model }),
        onWaiting: (waitSec, reason) =>
          onPhase?.(
            'waiting',
            reason === 'overload'
              ? `AI servers are busy. Auto-retrying in ${waitSec}s`
              : `Gemini free-tier rate limit reached. Auto-retrying in ${waitSec}s`,
          ),
        onFallbackModel: (fb) =>
          onPhase?.('transcribing', `Primary AI model busy. Switching to ${modelDisplayName(fb)}`),
      });
      if (geminiTx.length > 0) {
        groqCaptions = geminiTx;
      }
    } catch (err) {
      if (isFatalApiError(err)) throw err;
    }
  }

  const authoritativeCaptions = groqCaptions && groqCaptions.length > 0 ? groqCaptions : undefined;

  // Step 2: Rank viral candidate windows using Groq Llama when multiple clips are requested and transcript exists
  let candidateWindows: ViralWindowCandidate[] = [];
  if (requestedClips > 1 && authoritativeCaptions && isGroqConfigured()) {
    const transcriptForRank: TranscriptPhrase[] = authoritativeCaptions.map((c) => ({
      startSec: c.startSec,
      endSec: c.endSec,
      text: c.text,
      words: c.words,
    }));
    const ranked = await rankViralMomentsWithGroq({
      transcript: transcriptForRank,
      durationSec: mediaInfo.durationSec,
      targetDurationSec: config.targetDurationSec,
      clipCount: requestedClips,
      platform: config.platform,
      styleMode: config.styleMode,
      customPrompt: config.customPrompt,
    });
    if (ranked && ranked.length > 0) {
      candidateWindows = ranked;
    }
  }

  // Step 3: Prepare visual proxy + optional audio for Gemini multimodal Director
  const { part: videoPart, uploadedName } = await prepareVideoPart(ai, proxyPath);

  const includeAudioInGemini =
    !authoritativeCaptions &&
    Boolean(
      audioPath &&
        fs.existsSync(audioPath) &&
        fs.statSync(audioPath).size > 0 &&
        fs.statSync(audioPath).size <= 12 * 1024 * 1024,
    );
  const audioPart = includeAudioInGemini
    ? {
        inlineData: {
          mimeType: 'audio/mp3',
          data: fs.readFileSync(audioPath!).toString('base64'),
        },
      }
    : null;

  try {
    const silenceSummary =
      silenceIntervals.length > 0
        ? silenceIntervals
            .slice(0, 20)
            .map((s) => `${s.startSec.toFixed(2)}s-${s.endSec.toFixed(2)}s (${s.durationSec.toFixed(2)}s)`)
            .join(', ')
        : 'None detected.';

    const effectiveTargetDur = Math.min(config.targetDurationSec, mediaInfo.durationSec);
    const minAimDur = Math.min(effectiveTargetDur, Math.max(8, effectiveTargetDur * 0.9));
    const targetAspect = getTargetAspectRatio(config.platform);
    const isPortraitSource = mediaInfo.width / Math.max(1, mediaInfo.height) < 0.78;
    const researchSources: ResearchSource[] = [];

    const transcriptBlock = authoritativeCaptions
      ? buildTranscriptSummaryBlock(authoritativeCaptions)
      : '';

    const candidateWindowHint =
      candidateWindows.length > 0
        ? `\nPre-Ranked Viral Candidate Windows to Compile:\n${candidateWindows
            .map(
              (w, i) =>
                `${i + 1}. [${w.startSec.toFixed(1)}s - ${w.endSec.toFixed(1)}s] Score ${w.viralityScore}: "${w.hookTitle}" (${w.viralityReason})`,
            )
            .join('\n')}`
        : '';

    onPhase?.(
      'directing',
      requestedClips > 1
        ? `Directing top ${requestedClips} viral clips with ${modelDisplayName(preferredModel)}`
        : `Directing cuts, framing, and motion graphics with ${modelDisplayName(preferredModel)}`,
    );

    const sharedRules = `Video Metadata:
- Source Dimensions: ${mediaInfo.width}x${mediaInfo.height} (${isPortraitSource ? 'Already Vertical Portrait 9:16' : 'Landscape/Wide'}, fps: ${mediaInfo.fps})
- Source Duration: ${mediaInfo.durationSec.toFixed(2)} seconds
- Has Audio Track: ${mediaInfo.hasAudio ? 'YES' : 'NO'}
- Target Platform: ${config.platform} (Aspect Ratio: ${targetAspect})
- Target Edited Duration per Clip: ${minAimDur.toFixed(1)}s to ${effectiveTargetDur.toFixed(1)}s (aim right around ${effectiveTargetDur.toFixed(1)}s; do NOT stop early at 18-22s when ${effectiveTargetDur.toFixed(0)}s is requested!)
- User Requested Style: ${config.styleMode}
- User Pre-Generation Options: Motion Graphics=${config.motionGraphicsEnabled === false ? 'OFF (return motionGraphics: [] and motionGraphicsEnabled: false)' : 'ON'}, Progress Bar=${config.showProgressBar === false ? 'OFF' : 'ON'}, Transition SFX=${config.sfxEnabled === false ? 'OFF' : 'ON'}, Captions=${config.captionStyle || 'auto'}, Pacing=${config.editIntensity || 'auto'}, Color=${config.colorPreset || 'auto'}, FilmLook=${config.filmLook || 'auto'}
- User Custom Note: ${config.customPrompt || 'None'}

Dead-Air Silences:
${silenceSummary}
${transcriptBlock ? `\nVerified Word-Aligned Transcript (ALREADY transcribed verbatim; you may return captions: []):\n${transcriptBlock.slice(0, 9000)}` : ''}
${candidateWindowHint}

CRITICAL RULES:
1. ${authoritativeCaptions ? 'CAPTIONS ALREADY VERIFIED: Verbatim word-level captions are already captured. Set captions: [] to keep output fast and focus on visual framing, hooks, cuts, and motionGraphics.' : mediaInfo.hasAudio ? '100% VERBATIM SUBTITLE CAPTIONS: Listen closely to EVERY spoken word from 0.00s to ' + mediaInfo.durationSec.toFixed(2) + 's. Transcribe EVERY spoken word verbatim in captions[] as punchy 2-to-4 word phrases ({ startSec, endSec, text, emphasisWord }) with exact timestamps accurate to 0.05s.' : 'No audio track in source video.'}
2. ACCURATE DURATION: Select segments per clip whose total edited duration sum((endSec - startSec) / speed) lands between ${minAimDur.toFixed(1)}s and ${effectiveTargetDur.toFixed(1)}s whenever source length allows.
3. CLEAN SPEECH BOUNDARY CUTS: Place segment startSec and endSec ONLY at natural sentence pauses so no spoken word is ever chopped mid-word.
4. PORTRAIT-SAFE SUBJECT FRAMING: ${isPortraitSource ? 'Source is already 9:16 portrait! For talking_head, keep zoomPunch between 1.0 and 1.05, keep cropX/cropXEnd centered near 0.50, and NEVER use pan_left or pan_right (use "static" or gentle "push_in").' : 'Set cropX and cropXEnd (0.0 left to 1.0 right) so the main speaker/subject stays centered! Keep cropFocus="auto" unless gaming_split is needed.'}
5. FACE-SAFE STAGE & TRANSITIONS: Keep at least 60% of cuts as clean "cut"; Segment 1 must be "cut". On talking_head 9:16 segments where multi-item diagrams or large headline cards appear ("headline_punch", "selection_box", "list_cascade", "stacked_rows", "step_grid", "flow_pipeline", "terminal_meter"), set stageLayout: "split_stage" so graphics never cover the speaker's face; keep "full" with chest-level badges ("lower_third", "stat_callout", "keyword_badge") or "polarity_invert" on punchlines.
6. MOTION GRAPHICS VARIETY: ${config.motionGraphicsEnabled === false ? 'Motion Graphics are turned OFF by the user: return motionGraphics: [] and motionGraphicsEnabled: false.' : 'Include 2 to 4 non-overlapping motionGraphics callouts (placed after 2.9s). No emojis or em dashes.'}`;

    const notifyWait = (waitSec: number, reason?: 'rate_limit' | 'overload') => {
      onPhase?.(
        'waiting',
        reason === 'overload'
          ? `AI servers are busy. Auto-retrying in ${waitSec}s`
          : `Gemini free-tier rate limit reached. Auto-retrying in ${waitSec}s`,
      );
    };
    const notifyFallbackModel = (fb: AiDirectorModel) => {
      onPhase?.('directing', `Primary AI model busy. Switching to ${modelDisplayName(fb)}`);
    };
    const mediaParts = audioPart ? [videoPart, audioPart] : [videoPart];

    let rawClips: Array<z.infer<typeof RawEditScriptSchema>> = [];
    let lastCompileError: unknown = null;

    if (requestedClips > 1) {
      const batchPrompt = `You are an expert short-form producer compiling the TOP ${requestedClips} distinct, non-overlapping viral clips from this video.
${audioPart ? 'Attached are BOTH video visuals (MP4) and audio (MP3).' : 'Attached is the video clip (MP4).'}

${sharedRules}

Output JSON matching:
{
  "clips": [
    // Up to ${requestedClips} distinct clips ranked highest viralityScore (60-99) first.
    // Include viralityScore (integer 60-99) and viralityReason (1 short sentence) on each clip!
  ]
}`;

      try {
        const res = await generateWithModelFallback({
          preferredModel,
          runWithModel: (model) =>
            ai.models.generateContent({
              model,
              contents: { parts: [...mediaParts, { text: batchPrompt }] },
              config: {
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                responseMimeType: 'application/json',
                responseSchema: BATCH_EDIT_SCRIPT_RESPONSE_SCHEMA,
              },
            }),
          onWaiting: notifyWait,
          onFallbackModel: notifyFallbackModel,
        });
        const parsed = JSON.parse(extractJsonText(res.text ?? ''));
        rawClips = RawBatchResponseSchema.parse(parsed).clips;
      } catch (err1) {
        if (isFatalApiError(err1)) throw err1;
        lastCompileError = err1;
        if (!isTransientCapacityError(err1)) {
          try {
            const res2 = await generateWithModelFallback({
              preferredModel,
              runWithModel: (model) =>
                ai.models.generateContent({
                  model,
                  contents: { parts: [...mediaParts, { text: batchPrompt }] },
                  config: {
                    thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                    responseMimeType: 'application/json',
                  },
                }),
              onWaiting: notifyWait,
              onFallbackModel: notifyFallbackModel,
            });
            const parsed2 = JSON.parse(extractJsonText(res2.text ?? ''));
            rawClips = RawBatchResponseSchema.parse(parsed2).clips;
          } catch (err2) {
            if (isFatalApiError(err2)) throw err2;
            lastCompileError = err2;
          }
        }
      }
    }

    // Single-clip flow (or fallback if batch schema couldn't parse)
    if (rawClips.length === 0) {
      const singlePrompt = `You are an expert short-form video director compiling the deterministic Edit Script JSON for our FFmpeg video engine.
${audioPart ? 'Attached are BOTH the video visuals (MP4) AND the isolated clean speech audio track (MP3).' : 'Attached is the video clip (MP4).'}

${sharedRules}

Output a valid JSON object matching the EditScript keys (including segments[] with cropX and cropXEnd, motionGraphics[], hookTitle, viralityScore, viralityReason, directorSummary, socialCopy${authoritativeCaptions ? '' : ', and captions[]'}).`;

      let parsedJson: unknown = null;
      try {
        const compileResponse = await generateWithModelFallback({
          preferredModel,
          runWithModel: (model) =>
            ai.models.generateContent({
              model,
              contents: { parts: [...mediaParts, { text: singlePrompt }] },
              config: {
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                responseMimeType: 'application/json',
                responseSchema: EDIT_SCRIPT_RESPONSE_SCHEMA,
              },
            }),
          onWaiting: notifyWait,
          onFallbackModel: notifyFallbackModel,
        });
        parsedJson = JSON.parse(extractJsonText(compileResponse.text ?? ''));
      } catch (err1) {
        if (isFatalApiError(err1)) throw err1;
        lastCompileError = err1;
      }

      if (!parsedJson && !isTransientCapacityError(lastCompileError)) {
        try {
          const compileResponse2 = await generateWithModelFallback({
            preferredModel,
            runWithModel: (model) =>
              ai.models.generateContent({
                model,
                contents: { parts: [...mediaParts, { text: singlePrompt }] },
                config: {
                  thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                  responseMimeType: 'application/json',
                },
              }),
            onWaiting: notifyWait,
            onFallbackModel: notifyFallbackModel,
          });
          parsedJson = JSON.parse(extractJsonText(compileResponse2.text ?? ''));
        } catch (err2) {
          if (isFatalApiError(err2)) throw err2;
          lastCompileError = err2;
        }
      }

      if (!parsedJson && !isTransientCapacityError(lastCompileError)) {
        const framePaths = await extractKeyframesForFallback(
          proxyPath,
          workDir,
          mediaInfo.durationSec,
          6,
        );
        try {
          const frameParts = framePaths.map((fp) => ({
            inlineData: {
              mimeType: 'image/jpeg',
              data: fs.readFileSync(fp).toString('base64'),
            },
          }));
          const fallbackParts = audioPart ? [...frameParts, audioPart] : frameParts;
          const compileResponse3 = await generateWithModelFallback({
            preferredModel,
            runWithModel: (model) =>
              ai.models.generateContent({
                model,
                contents: {
                  parts: [
                    ...fallbackParts,
                    {
                      text: `${singlePrompt}\n\nNote: Sampled ${framePaths.length} evenly-spaced video frames across ${mediaInfo.durationSec.toFixed(1)}s above.`,
                    },
                  ],
                },
                config: {
                  thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                  responseMimeType: 'application/json',
                },
              }),
            onWaiting: notifyWait,
            onFallbackModel: notifyFallbackModel,
          });
          parsedJson = JSON.parse(extractJsonText(compileResponse3.text ?? ''));
        } catch (err3) {
          if (isFatalApiError(err3)) throw err3;
          lastCompileError = err3;
        } finally {
          const framesDir = path.join(workDir, 'fallback_frames');
          if (fs.existsSync(framesDir)) {
            fs.rmSync(framesDir, { recursive: true, force: true });
          }
        }
      }

      if (parsedJson) {
        rawClips = [RawEditScriptSchema.parse(parsedJson)];
      } else if (isGroqConfigured()) {
        onPhase?.('directing', 'Gemini servers busy. Compiling Edit Script with Groq Llama');
        const transcriptForGroq: TranscriptPhrase[] = (authoritativeCaptions || []).map((c) => ({
          startSec: c.startSec,
          endSec: c.endSec,
          text: c.text,
          words: c.words,
        }));
        const groqFallbackClips = await compileFallbackBatchWithGroq({
          mediaInfo,
          transcript: transcriptForGroq,
          silenceIntervals,
          candidateWindows,
          targetDurationSec: config.targetDurationSec,
          clipCount: requestedClips,
          platform: config.platform,
          styleMode: config.styleMode,
          customPrompt: config.customPrompt,
        });
        if (groqFallbackClips && groqFallbackClips.length > 0) {
          rawClips = groqFallbackClips.map((item) => RawEditScriptSchema.parse(item));
          console.info(`[runAiDirectorBatch] Compiled ${rawClips.length} clip(s) via Groq Llama fallback.`);
        }
      }

      if (rawClips.length === 0) {
        throw lastCompileError instanceof Error
          ? lastCompileError
          : new Error('503 UNAVAILABLE: AI director is currently experiencing high demand.');
      }
    }

    // Ensure verbatim captions exist if Gemini skipped captions despite audio and Groq wasn't configured
    let finalCaptions = authoritativeCaptions;
    if (
      !finalCaptions &&
      mediaInfo.hasAudio &&
      rawClips.every((c) => c.captions.length === 0) &&
      audioPath &&
      !/\b(no\s+captions?|no\s+subtitles?|without\s+captions?|without\s+subtitles?)\b/i.test(
        config.customPrompt || '',
      )
    ) {
      onPhase?.('transcribing', 'Recovering verbatim word-level timestamps');
      try {
        const rec = await generateWithModelFallback({
          preferredModel,
          runWithModel: (model) => transcribeVerbatimWordTimings({ ai, audioPath, mediaInfo, model }),
          onWaiting: notifyWait,
          onFallbackModel: notifyFallbackModel,
        });
        if (rec.length > 0) finalCaptions = rec;
      } catch (transErr) {
        if (isFatalApiError(transErr)) throw transErr;
      }
    }

    const candidates: ClipCandidate[] = rawClips
      .slice(0, requestedClips)
      .map((raw, idx) => {
        const script = sanitizeEditScript(
          raw,
          mediaInfo,
          config,
          researchSources,
          finalCaptions,
        );
        const rankedMeta = candidateWindows[idx];
        const score = Math.max(
          50,
          Math.min(
            99,
            Math.round(Number(raw.viralityScore) || rankedMeta?.viralityScore || 92 - idx * 4),
          ),
        );
        const reason = (
          raw.viralityReason ||
          rankedMeta?.viralityReason ||
          script.directorSummary ||
          'Strong opening hook and concise payoff.'
        )
          .trim()
          .slice(0, 180);

        return {
          id: `clip_${idx + 1}`,
          title: script.hookTitle,
          viralityScore: score,
          viralityReason: reason,
          durationSec: script.targetDurationSec,
          editScript: script,
        };
      })
      .sort((a, b) => b.viralityScore - a.viralityScore);

    const primaryScript = candidates[0].editScript;
    const transcriptPhrases: TranscriptPhrase[] = (finalCaptions || primaryScript.captions).map((c) => ({
      startSec: c.startSec,
      endSec: c.endSec,
      text: c.text,
      words: c.words,
    }));

    return {
      clips: candidates,
      editScript: primaryScript,
      transcriptPhrases,
    };
  } finally {
    if (uploadedName) {
      ai.files.delete({ name: uploadedName }).catch(() => {});
    }
  }
}

export async function runAiDirector(params: {
  proxyPath: string;
  audioPath: string | null;
  mediaInfo: MediaInfo;
  silenceIntervals: SilenceInterval[];
  config: JobConfig;
  onPhase?: (phase: 'transcribing' | 'researching' | 'directing' | 'waiting', detail?: string) => void;
}): Promise<{ editScript: EditScript; transcriptPhrases: TranscriptPhrase[] }> {
  const { editScript, transcriptPhrases } = await runAiDirectorBatch({
    ...params,
    config: { ...params.config, clipCount: 1 },
  });
  return { editScript, transcriptPhrases };
}

export async function tweakEditScriptWithAi(params: {
  currentScript: EditScript;
  mediaInfo: MediaInfo;
  transcript: TranscriptPhrase[];
  config: JobConfig;
  instruction: string;
  onWaiting?: (waitSec: number) => void;
}): Promise<EditScript> {
  const { currentScript, mediaInfo, transcript, config, instruction, onWaiting } = params;
  const preferredModel = config.aiModel || MODEL_DIRECTOR;

  const preservedCaptions =
    transcript.length > 0
      ? transcript.map((t, idx) => ({
          id: `cap_${idx + 1}`,
          startSec: t.startSec,
          endSec: t.endSec,
          text: t.text,
          words: t.words,
          emphasisWord: currentScript.captions[idx]?.emphasisWord,
        }))
      : undefined;

  const preserveMontageFields = (nextScript: EditScript): EditScript => {
    const isMontage =
      config.mode === 'music_montage' ||
      currentScript.segments.some((s) => Boolean(s.sourceClipId));
    if (!isMontage) return nextScript;

    return {
      ...nextScript,
      targetDurationSec: currentScript.targetDurationSec,
      segments: currentScript.segments.map((orig, idx) => {
        const tweaked = nextScript.segments[idx];
        return {
          ...orig,
          cameraMotion: tweaked?.cameraMotion || orig.cameraMotion,
          transitionIn: idx === 0 ? 'cut' : tweaked?.transitionIn || orig.transitionIn,
          velocityCurve: tweaked?.velocityCurve || orig.velocityCurve,
          flashIn: typeof tweaked?.flashIn === 'boolean' ? tweaked.flashIn : orig.flashIn,
          zoomPunch: tweaked?.zoomPunch || orig.zoomPunch,
          reason: tweaked?.reason || orig.reason,
        };
      }),
    };
  };

  // Try ultra-fast Groq Llama text update first if GROQ_API_KEY is configured
  if (isGroqConfigured()) {
    try {
      const groqRaw = await tweakEditScriptWithGroq({
        currentScript,
        mediaInfo,
        transcript,
        targetDurationSec: config.targetDurationSec,
        instruction,
      });
      if (groqRaw) {
        const validatedGroq = RawEditScriptSchema.parse(groqRaw);
        const mergedCaps = preservedCaptions?.map((pc, idx) => ({
          ...pc,
          emphasisWord: validatedGroq.captions[idx]?.emphasisWord || pc.emphasisWord,
        }));
        console.info('[tweakEditScriptWithAi] Applied tweak via Groq Llama.');
        return preserveMontageFields(
          sanitizeEditScript(
            validatedGroq,
            mediaInfo,
            config,
            currentScript.researchSources,
            mergedCaps,
          ),
        );
      }
    } catch (err) {
      console.warn('[tweakEditScriptWithAi] Groq tweak invalid, falling back to Gemini:', err instanceof Error ? err.message : err);
    }
  }

  const ai = getAiClient();
  const compactScript = {
    ...currentScript,
    captions: currentScript.captions.map((c) => ({
      id: c.id,
      startSec: c.startSec,
      endSec: c.endSec,
      text: c.text,
      emphasisWord: c.emphasisWord,
    })),
  };

  const prompt = `Update this existing Edit Script based on the user's plain-English feedback.
Source duration: ${mediaInfo.durationSec.toFixed(2)}s (fps: ${mediaInfo.fps}).
Target edited duration limit: ${config.targetDurationSec}s MAX.
User request: "${instruction}"

Current Edit Script JSON:
${JSON.stringify(compactScript)}

Available Transcript:
${transcript.map((t) => `[${t.startSec.toFixed(2)}-${t.endSec.toFixed(2)}] ${t.text}`).join('\n')}

Valid values reminder:
- cameraMotion: "static" | "push_in" | "pull_out" | "pan_left" | "pan_right"
- transitionIn: "cut" | "smoothleft" | "smoothright" | "wipeleft" | "slideup" | "fadewhite" | "dissolve" | "circleopen"
- stageLayout: "full" | "split_stage"
- captionFont: "liberation_sans" | "jetbrains_mono" | "dejavu_sans"
- filmLook: "clean" | "cinematic_vignette" | "film_16mm"
- motionGraphics[].type: "selection_box" | "headline_punch" | "list_cascade" | "stacked_rows" | "step_grid" | "flow_pipeline" | "terminal_meter" | "polarity_invert" | "lower_third" | "stat_callout" | "keyword_badge"

Preserve valid timestamps within [0, ${mediaInfo.durationSec.toFixed(2)}]. Avoid emojis and em dashes.`;

  const response = await generateWithModelFallback({
    preferredModel,
    runWithModel: (model) =>
      ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: EDIT_SCRIPT_RESPONSE_SCHEMA,
        },
      }),
    onWaiting: (waitSec) => onWaiting?.(waitSec),
  });

  const parsed = JSON.parse(extractJsonText(response.text ?? '{}'));
  const validated = RawEditScriptSchema.parse(parsed);

  const mergedCaptions = preservedCaptions?.map((pc, idx) => ({
    ...pc,
    emphasisWord: validated.captions[idx]?.emphasisWord || pc.emphasisWord,
  }));

  return preserveMontageFields(
    sanitizeEditScript(
      validated,
      mediaInfo,
      config,
      currentScript.researchSources,
      mergedCaptions,
    ),
  );
}

const execFileAsync = promisify(execFile);

function resolveAudioMimeType(audioPath: string): string {
  const ext = path.extname(audioPath).toLowerCase();
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.m4a' || ext === '.mp4' || ext === '.mov') return 'audio/mp4';
  if (ext === '.aac') return 'audio/aac';
  if (ext === '.ogg') return 'audio/ogg';
  if (ext === '.flac') return 'audio/flac';
  return 'audio/mp3';
}

const RawMontageMusicSchema = z.object({
  genre: z.string().optional().default('Hip Hop / Electronic'),
  mood: z.string().optional().default('High-Energy Cinematic'),
  recommendedNiches: z
    .array(
      z.union([
        z.string(),
        z.object({
          niche: z.string(),
          score: z.coerce.number().optional().default(88),
          reason: z.string().optional().default('Matches track tempo and energy.'),
        }),
      ]),
    )
    .optional()
    .default([]),
  searchQueries: z
    .array(
      z.object({
        query: z.string(),
        videoType: z.enum(['all', 'film', 'animation']).optional().default('all'),
      }),
    )
    .optional()
    .default([]),
  suggestedHookTitle: z.string().optional().default('Feel the rhythm shift'),
  suggestedColorPreset: z.string().optional().default('high_contrast'),
  suggestedFilmLook: z.string().optional().default('cinematic_vignette'),
});

const NICHE_QUERY_DEFAULTS: Record<string, Array<{ query: string; videoType: 'all' | 'film' | 'animation' }>> = {
  'Anime / Animation': [
    { query: 'neon cyberpunk animation', videoType: 'animation' },
    { query: 'abstract light trails', videoType: 'animation' },
    { query: 'samurai silhouette night', videoType: 'all' },
  ],
  Anime: [
    { query: 'neon cyberpunk animation', videoType: 'animation' },
    { query: 'abstract light trails', videoType: 'animation' },
    { query: 'tokyo neon night', videoType: 'all' },
  ],
  Sports: [
    { query: 'basketball dunk slow', videoType: 'film' },
    { query: 'boxing training gym', videoType: 'film' },
    { query: 'running track sprint', videoType: 'film' },
  ],
  Aesthetic: [
    { query: 'city lights night car', videoType: 'film' },
    { query: 'ocean waves sunset', videoType: 'film' },
    { query: 'neon rain street', videoType: 'all' },
  ],
  Fashion: [
    { query: 'streetwear model portrait', videoType: 'film' },
    { query: 'fashion runway lights', videoType: 'film' },
  ],
  Gaming: [
    { query: 'cyberpunk neon corridor', videoType: 'animation' },
    { query: 'futuristic glitch space', videoType: 'animation' },
  ],
  Motivation: [
    { query: 'gym workout weights', videoType: 'film' },
    { query: 'mountain sunrise summit', videoType: 'film' },
  ],
  History: [
    { query: 'ancient architecture ruins', videoType: 'film' },
    { query: 'museum statue dramatic', videoType: 'film' },
  ],
  'Film & TV': [
    { query: 'cinematic night street', videoType: 'film' },
    { query: 'dramatic silhouette smoke', videoType: 'film' },
  ],
};

function buildFallbackMusicAnalysis(params: {
  beatData: {
    durationSec: number;
    bpm: number;
    beatPhaseSec?: number;
    beatMarkers: BeatMarker[];
    bestWindowStartSec: number;
  };
  config: JobConfig;
}): AudioAnalysisSummary {
  const { beatData, config } = params;
  const allowed =
    config.allowedNiches && config.allowedNiches.length > 0
      ? config.allowedNiches
      : ['Aesthetic', 'Sports', 'Anime / Animation'];

  const searchQueries: AudioAnalysisSummary['searchQueries'] = [];
  for (const niche of allowed) {
    const preset = NICHE_QUERY_DEFAULTS[niche] || NICHE_QUERY_DEFAULTS.Aesthetic;
    for (const q of preset) {
      if (searchQueries.length < 5 && !searchQueries.some((x) => x.query === q.query)) {
        searchQueries.push(q);
      }
    }
  }

  return {
    durationSec: beatData.durationSec,
    bpm: beatData.bpm,
    ...(typeof beatData.beatPhaseSec === 'number' ? { beatPhaseSec: beatData.beatPhaseSec } : {}),
    genre: beatData.bpm >= 125 ? 'Phonk / High-Energy Trap' : 'Hip Hop / Cinematic Beat',
    mood: beatData.bpm >= 120 ? 'High-Energy Drive' : 'Moody Atmospheric Pulse',
    recommendedNiches: allowed.slice(0, 4).map((niche, idx) => ({
      niche,
      score: Math.max(78, 94 - idx * 4),
      reason: `Strong visual pace match for ${beatData.bpm} BPM rhythmic transitions.`,
    })),
    searchQueries: searchQueries.slice(0, 4),
    bestAudioStartSec: beatData.bestWindowStartSec,
    beatMarkers: beatData.beatMarkers,
    suggestedHookTitle: 'Synced to every drop',
    suggestedColorPreset: 'high_contrast',
    suggestedFilmLook: 'cinematic_vignette',
  };
}

export async function analyzeMusicForMontage(params: {
  audioPath: string;
  beatData: {
    durationSec: number;
    bpm: number;
    beatPhaseSec?: number;
    beatMarkers: BeatMarker[];
    bestWindowStartSec: number;
  };
  config: JobConfig;
  onPhase?: (phase: 'researching' | 'waiting', detail?: string) => void;
}): Promise<AudioAnalysisSummary> {
  const { audioPath, beatData, config, onPhase } = params;
  const preferredModel = config.aiModel || MODEL_DIRECTOR;
  const ai = getAiClient();

  onPhase?.(
    'researching',
    `Listening to track (${beatData.bpm} BPM) and matching visual niches`,
  );

  let inlineAudioPath = audioPath;
  let cleanupSlicePath: string | null = null;

  try {
    const stat = fs.statSync(audioPath);
    const ext = path.extname(audioPath).toLowerCase();
    const isVideoContainer = ['.mp4', '.mov', '.m4v', '.webm', '.mkv'].includes(ext);

    if (stat.size > 11 * 1024 * 1024 || isVideoContainer) {
      const slicePath = `${audioPath}.gemini_slice.mp3`;
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-ss',
          Math.max(0, beatData.bestWindowStartSec).toFixed(2),
          '-t',
          '45',
          '-i',
          audioPath,
          '-vn',
          '-ac',
          '1',
          '-ar',
          '22050',
          '-b:a',
          '96k',
          slicePath,
        ],
        { maxBuffer: 4 * 1024 * 1024 },
      );
      inlineAudioPath = slicePath;
      cleanupSlicePath = slicePath;
    }

    const audioBase64 = fs.readFileSync(inlineAudioPath).toString('base64');
    const mimeType = resolveAudioMimeType(inlineAudioPath);
    const allowedText =
      config.allowedNiches && config.allowedNiches.length > 0
        ? config.allowedNiches.join(', ')
        : 'Auto-Detect (pick best from Sports, Aesthetic, Fashion, History, Motivation, Gaming, Anime / Animation, Film & TV)';

    const prompt = `Listen carefully to this music track and plan a short-form beat-synced montage edit.
Detected audio metadata:
- Duration: ${beatData.durationSec.toFixed(1)}s
- Estimated Tempo: ${beatData.bpm} BPM
- Highest-energy drop window starts at: ${beatData.bestWindowStartSec.toFixed(1)}s
- Target Edit Duration: ${config.targetDurationSec}s (${getTargetAspectRatio(config.platform)})
- Allowed Niches Preference: ${allowedText}
- User Creative Direction: ${config.customPrompt || 'None'}

Tasks:
1. Identify genre and mood (2-4 words).
2. Recommend 3-4 best-matching visual niches with score (75-99) and short 1-sentence reason (strictly honor Allowed Niches Preference if specified).
3. Generate 3 to 5 clean, concrete English search queries for Pixabay's royalty-free Video API (2 to 4 words each, no punctuation or quotes).
   - For Anime / Animation or stylized gaming visuals, set videoType to "animation" (e.g. "neon cyberpunk city", "abstract glowing tunnel", "katana silhouette dark").
   - For Sports, Fashion, Aesthetic, Motivation, History, or Film & TV, use videoType "film" or "all" (e.g. "basketball dunk night", "sports car drift", "rain neon street").
4. Suggest a punchy 3 to 6 word opening hook title (plain text only, NO emojis, NO em dashes) and the best color preset ("natural" | "studio_crisp" | "cinematic_warm" | "high_contrast") + film look ("clean" | "cinematic_vignette" | "film_16mm").

Return strictly valid JSON:
{
  "genre": "string",
  "mood": "string",
  "recommendedNiches": [{ "niche": "string", "score": 92, "reason": "string" }],
  "searchQueries": [{ "query": "string", "videoType": "all" | "film" | "animation" }],
  "suggestedHookTitle": "string",
  "suggestedColorPreset": "high_contrast",
  "suggestedFilmLook": "cinematic_vignette"
}`;

    const response = await generateWithModelFallback({
      preferredModel,
      runWithModel: (model) =>
        ai.models.generateContent({
          model,
          contents: {
            parts: [
              { inlineData: { mimeType, data: audioBase64 } },
              { text: prompt },
            ],
          },
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
          },
        }),
      onWaiting: (waitSec, reason) =>
        onPhase?.(
          'waiting',
          reason === 'overload'
            ? `AI servers busy. Auto-retrying in ${waitSec}s`
            : `Gemini rate limit reached. Auto-retrying in ${waitSec}s`,
        ),
      onFallbackModel: (fb) =>
        onPhase?.('researching', `Primary AI busy. Analyzing music with ${modelDisplayName(fb)}`),
    });

    const parsed = RawMontageMusicSchema.parse(
      JSON.parse(extractJsonText(response.text ?? '{}')),
    );

    const fallback = buildFallbackMusicAnalysis({ beatData, config });
    const cleanedQueries = parsed.searchQueries
      .map((q) => ({
        query: q.query.replace(/["'`]/g, '').trim().slice(0, 60),
        videoType: (q.videoType || 'all') as 'all' | 'film' | 'animation',
      }))
      .filter((q) => q.query.length >= 2)
      .slice(0, 5);

    const normalizedNiches = parsed.recommendedNiches
      .map((item, idx) =>
        typeof item === 'string'
          ? {
              niche: item.trim().slice(0, 32),
              score: Math.max(76, 94 - idx * 4),
              reason: `Fits the ${beatData.bpm} BPM mood and visual pacing.`,
            }
          : {
              niche: item.niche.trim().slice(0, 32),
              score: Math.min(99, Math.max(70, Math.round(item.score))),
              reason: item.reason.trim().slice(0, 140),
            },
      )
      .filter((n) => n.niche.length > 0)
      .slice(0, 4);

    const cleanHook = parsed.suggestedHookTitle
      .replace(/[\u2014\u2013]/g, '-')
      .replace(/[^\w\s.,!?:'"-]/g, '')
      .trim()
      .slice(0, 52);

    return {
      durationSec: beatData.durationSec,
      bpm: beatData.bpm,
      ...(typeof beatData.beatPhaseSec === 'number' ? { beatPhaseSec: beatData.beatPhaseSec } : {}),
      genre: parsed.genre.trim().slice(0, 48) || fallback.genre,
      mood: parsed.mood.trim().slice(0, 48) || fallback.mood,
      recommendedNiches: normalizedNiches.length > 0 ? normalizedNiches : fallback.recommendedNiches,
      searchQueries: cleanedQueries.length > 0 ? cleanedQueries : fallback.searchQueries,
      bestAudioStartSec: beatData.bestWindowStartSec,
      beatMarkers: beatData.beatMarkers,
      suggestedHookTitle: cleanHook || fallback.suggestedHookTitle,
      suggestedColorPreset: normalizeColorPreset(parsed.suggestedColorPreset),
      suggestedFilmLook: normalizeFilmLook(parsed.suggestedFilmLook),
    };
  } catch (err) {
    if (isFatalApiError(err)) throw err;
    console.warn(
      '[analyzeMusicForMontage] Falling back to beat-based niche plan:',
      err instanceof Error ? err.message : err,
    );
    return buildFallbackMusicAnalysis({ beatData, config });
  } finally {
    if (cleanupSlicePath && fs.existsSync(cleanupSlicePath)) {
      fs.rmSync(cleanupSlicePath, { force: true });
    }
  }
}

interface BeatSlot {
  index: number;
  outStartSec: number;
  outEndSec: number;
  durationSec: number;
  isDrop: boolean;
}

function buildBeatAlignedSlots(
  beatMarkers: BeatMarker[],
  audioStartSec: number,
  targetDurationSec: number,
  bpm: number,
  beatSyncPace: BeatSyncPace = 'every_2_beats',
): BeatSlot[] {
  const safeBpm = Math.max(70, bpm || 120);
  const beatPeriod = 60 / safeBpm;
  const minSlotFloor = beatSyncPace === 'every_beat' ? 0.38 : 0.65;
  const windowEnd = audioStartSec + targetDurationSec;

  const localBeats = beatMarkers
    .filter((b) => b.timeSec >= audioStartSec - 0.15 && b.timeSec <= windowEnd - minSlotFloor)
    .map((b) => ({
      relSec: Math.max(0, Math.round((b.timeSec - audioStartSec) * 100) / 100),
      isDrop: Boolean(b.isDrop),
      strength: b.strength,
    }))
    .sort((a, b) => a.relSec - b.relSec);

  const firstBeatNearZero = localBeats.find((b) => b.relSec <= 0.28);
  const selectedCuts: Array<{ time: number; isDrop: boolean }> = [
    { time: 0, isDrop: Boolean(firstBeatNearZero?.isDrop) },
  ];

  if (beatSyncPace === 'every_beat') {
    for (const beat of localBeats) {
      if (beat.relSec < minSlotFloor) continue;
      if (targetDurationSec - beat.relSec < minSlotFloor) continue;
      const lastTime = selectedCuts[selectedCuts.length - 1].time;
      const gap = beat.relSec - lastTime;
      if (gap < minSlotFloor) {
        if (
          beat.isDrop &&
          selectedCuts.length > 1 &&
          !selectedCuts[selectedCuts.length - 1].isDrop &&
          beat.relSec - selectedCuts[selectedCuts.length - 2].time >= minSlotFloor
        ) {
          selectedCuts[selectedCuts.length - 1] = { time: beat.relSec, isDrop: true };
        }
        continue;
      }
      selectedCuts.push({ time: beat.relSec, isDrop: beat.isDrop });
    }
  } else {
    const minGap =
      beatSyncPace === 'drops_only'
        ? Math.max(1.4, beatPeriod * 3.0)
        : Math.max(0.75, beatPeriod * 1.65);
    const maxGap =
      beatSyncPace === 'drops_only'
        ? Math.max(3.0, beatPeriod * 4.5)
        : Math.max(1.8, beatPeriod * 3.1);

    for (const beat of localBeats) {
      if (beat.relSec < minGap * 0.75) continue;
      if (targetDurationSec - beat.relSec < 0.7) continue;
      const lastTime = selectedCuts[selectedCuts.length - 1].time;
      const gap = beat.relSec - lastTime;
      if (gap < minGap) {
        if (
          beat.isDrop &&
          selectedCuts.length > 1 &&
          !selectedCuts[selectedCuts.length - 1].isDrop &&
          beat.relSec - selectedCuts[selectedCuts.length - 2].time >= minGap
        ) {
          selectedCuts[selectedCuts.length - 1] = { time: beat.relSec, isDrop: true };
        }
        continue;
      }
      if (
        beatSyncPace === 'drops_only'
          ? beat.isDrop || gap >= maxGap
          : beat.isDrop || gap >= maxGap || beat.strength >= 0.56
      ) {
        selectedCuts.push({ time: beat.relSec, isDrop: beat.isDrop });
      }
    }
  }

  const refined: Array<{ time: number; isDrop: boolean }> = [selectedCuts[0]];
  const stepDur =
    beatSyncPace === 'every_beat'
      ? Math.max(minSlotFloor, beatPeriod)
      : beatSyncPace === 'drops_only'
        ? Math.max(1.6, Math.min(2.8, beatPeriod * 4))
        : Math.max(0.95, Math.min(2.0, beatPeriod * 2));
  const fillThreshold = beatSyncPace === 'every_beat' ? stepDur * 1.65 : stepDur * 1.6;

  for (let i = 1; i < selectedCuts.length; i++) {
    const prev = refined[refined.length - 1];
    const curr = selectedCuts[i];
    if (curr.time - prev.time > fillThreshold) {
      let cursor = prev.time + stepDur;
      while (curr.time - cursor >= minSlotFloor) {
        refined.push({ time: Math.round(cursor * 100) / 100, isDrop: false });
        cursor += stepDur;
      }
    }
    refined.push(curr);
  }

  const lastCut = refined[refined.length - 1];
  if (targetDurationSec - lastCut.time > fillThreshold) {
    let cursor = lastCut.time + stepDur;
    while (targetDurationSec - cursor >= minSlotFloor) {
      refined.push({ time: Math.round(cursor * 100) / 100, isDrop: false });
      cursor += stepDur;
    }
  }

  if (targetDurationSec - refined[refined.length - 1].time < minSlotFloor && refined.length > 1) {
    refined.pop();
  }

  const slots: BeatSlot[] = [];
  for (let i = 0; i < refined.length; i++) {
    const outStartSec = refined[i].time;
    const outEndSec = i === refined.length - 1 ? targetDurationSec : refined[i + 1].time;
    const durationSec = Math.round((outEndSec - outStartSec) * 100) / 100;
    if (durationSec >= 0.36) {
      slots.push({
        index: slots.length,
        outStartSec,
        outEndSec: Math.round(outEndSec * 100) / 100,
        durationSec,
        isDrop: refined[i].isDrop,
      });
    }
  }

  return slots;
}

const RawMontageCompileSchema = z.object({
  hookTitle: z.string().optional(),
  directorSummary: z.string().optional(),
  researchInsights: z.array(z.string()).optional().default([]),
  colorPreset: z.string().optional(),
  filmLook: z.string().optional(),
  captionFont: z.string().optional(),
  segments: z
    .array(
      z.object({
        slotIndex: z.coerce.number().optional(),
        sourceClipId: z.string(),
        srcStartSec: z.coerce.number().optional(),
        reason: z.string().optional(),
        velocityCurve: z.enum(['steady', 'ramp_in', 'ramp_out', 'beat_pulse']).optional(),
        flashIn: z.boolean().optional(),
        cameraMotion: z.string().optional(),
        transitionIn: z.string().optional(),
      }),
    )
    .optional()
    .default([]),
  motionGraphics: z
    .array(
      z.object({
        type: z.string().optional(),
        startSec: z.coerce.number(),
        endSec: z.coerce.number(),
        title: z.string(),
        subtitle: z.string().optional(),
        accentColor: z.string().optional(),
      }),
    )
    .optional()
    .default([]),
  socialCopy: z
    .object({
      title: z.string().optional(),
      description: z.string().optional(),
      hashtags: z.array(z.string()).optional(),
    })
    .optional(),
});

export async function compileMusicMontageEditScript(params: {
  audioAnalysis: AudioAnalysisSummary;
  selectedClips: MontageClipCandidate[];
  config: JobConfig;
  onPhase?: (phase: 'directing' | 'waiting', detail?: string) => void;
}): Promise<EditScript> {
  const { audioAnalysis, selectedClips, config, onPhase } = params;
  const preferredModel = config.aiModel || MODEL_DIRECTOR;
  const ai = getAiClient();

  if (selectedClips.length === 0) {
    throw new Error('Select at least one stock clip to build the montage.');
  }

  const audioStartSec = Math.max(
    0,
    Math.min(
      Math.max(0, audioAnalysis.durationSec - 10),
      config.audioStartSec ?? audioAnalysis.bestAudioStartSec ?? 0,
    ),
  );
  const availableAudioDur = Math.max(10, audioAnalysis.durationSec - audioStartSec);
  const effectiveTargetDur = Math.round(
    Math.min(Math.max(10, config.targetDurationSec || 30), availableAudioDur, 90) * 10,
  ) / 10;

  const beatSyncPace: BeatSyncPace = config.beatSyncPace || 'every_2_beats';
  const beatSlots = buildBeatAlignedSlots(
    audioAnalysis.beatMarkers || [],
    audioStartSec,
    effectiveTargetDur,
    audioAnalysis.bpm || 120,
    beatSyncPace,
  );

  onPhase?.(
    'directing',
    `Syncing ${beatSlots.length} cuts to ${audioAnalysis.bpm} BPM (${beatSyncPace === 'every_beat' ? 'every beat' : beatSyncPace === 'drops_only' ? 'drops & bars' : 'every 2 beats'})`,
  );

  let aiPlan: z.infer<typeof RawMontageCompileSchema> | null = null;
  try {
    const clipsJson = selectedClips.map((c) => ({
      id: c.id,
      durationSec: c.durationSec,
      niche: c.matchedNiche,
      tags: c.tags,
      query: c.query,
    }));

    // When every_beat creates 30-100 slots, sample up to 24 anchor slots for Gemini so JSON stays compact & fast
    const promptSlots =
      beatSlots.length <= 24
        ? beatSlots
        : beatSlots.filter(
            (s, idx) => s.isDrop || idx % Math.ceil(beatSlots.length / 22) === 0,
          ).slice(0, 24);

    const prompt = `You are a master CapCut / short-form music montage director.
Assign the user's selected stock video clips to beat-aligned timeline slots and direct velocity speed ramps, beat flashes, transitions, and motion cards.

Track Profile:
- BPM: ${audioAnalysis.bpm}
- Beat Sync Pace: ${beatSyncPace} (${beatSlots.length} total cuts across ${effectiveTargetDur}s)
- Genre: ${audioAnalysis.genre}
- Mood: ${audioAnalysis.mood}
- Output Aspect: ${getTargetAspectRatio(config.platform)} (${config.platform})
- Total Output Duration: ${effectiveTargetDur}s
- User Pre-Generation Options: Motion Graphics=${config.motionGraphicsEnabled === false ? 'OFF (return motionGraphics: [])' : 'ON'}, Pacing=${config.editIntensity || 'auto'}, Color=${config.colorPreset || 'auto'}, FilmLook=${config.filmLook || 'auto'}
- User Creative Direction: ${config.customPrompt || 'None'}

Noisy.la Compliance Rules (STRICT):
1. Opening hookTitle & any early intro overlay card MUST finish before ${Math.min(11, effectiveTargetDur * 0.30).toFixed(1)}s (under 15s and under 1/3 of total video).
2. ${config.motionGraphicsEnabled === false ? 'Motion Graphics are turned OFF by the user: return motionGraphics: [] cleanly.' : 'Keep overlays crisp, minimal, and high-impact (never clutter the entire video; 1 to 2 cards max).'}
3. No emojis and NO em dashes anywhere in hookTitle, motionGraphics, or socialCopy.

Selected Stock Clips Available:
${JSON.stringify(clipsJson)}

Beat-Aligned Anchor Slots (${promptSlots.length} of ${beatSlots.length} total beat cuts):
${JSON.stringify(promptSlots)}

For each listed slotIndex, pick:
- sourceClipId: one of the provided clip IDs (rotate across clips, avoid putting the exact same clip + same timestamp back-to-back)
- srcStartSec: start offset inside that stock clip (leaving enough room for slot duration)
- velocityCurve: "ramp_in" (fast burst -> slow lock, great on beat drops), "ramp_out" (smooth -> whip speed out), or "steady"
- flashIn: true ONLY on strong isDrop slots for a 2-frame beat flash hit
- cameraMotion: "push_in" | "pull_out" | "pan_left" | "pan_right" | "static"
- transitionIn: slot 0 must be "cut"; drops can use "fadewhite" or "cut"; beats can use "smoothleft", "slideup", "wipeleft", "dissolve", or "cut"

Return valid JSON matching:
{
  "hookTitle": "3 to 6 word clean hook title",
  "directorSummary": "2 concise sentences explaining beat pacing and visual pairing",
  "researchInsights": ["3 short bullet tips on why these cuts and velocity ramps fit the BPM"],
  "colorPreset": "high_contrast",
  "filmLook": "cinematic_vignette",
  "captionFont": "liberation_sans",
  "segments": [
    {
      "slotIndex": 0,
      "sourceClipId": "px_...",
      "srcStartSec": 0.5,
      "reason": "Opening visual hook",
      "velocityCurve": "ramp_in",
      "flashIn": false,
      "cameraMotion": "push_in",
      "transitionIn": "cut"
    }
  ],
  "motionGraphics": [
    {
      "type": "headline_punch" | "keyword_badge" | "stat_callout",
      "startSec": 0.4,
      "endSec": 2.4,
      "title": "Short kinetic callout",
      "subtitle": "Optional subtitle",
      "accentColor": "amber" | "cyan" | "white"
    }
  ],
  "socialCopy": {
    "title": "Short post title",
    "description": "1-2 sentence caption",
    "hashtags": ["#edit", "#musicedit", "#shorts"]
  }
}`;

    const res = await generateWithModelFallback({
      preferredModel,
      runWithModel: (model) =>
        ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
          },
        }),
      onWaiting: (waitSec, reason) =>
        onPhase?.(
          'waiting',
          reason === 'overload'
            ? `AI servers busy. Auto-retrying in ${waitSec}s`
            : `Gemini rate limit reached. Auto-retrying in ${waitSec}s`,
        ),
      onFallbackModel: (fb) =>
        onPhase?.('directing', `Primary AI busy. Compiling montage with ${modelDisplayName(fb)}`),
    });

    aiPlan = RawMontageCompileSchema.parse(JSON.parse(extractJsonText(res.text ?? '{}')));
  } catch (err) {
    if (isFatalApiError(err)) throw err;
    console.warn(
      '[compileMusicMontageEditScript] Using deterministic beat-grid fallback:',
      err instanceof Error ? err.message : err,
    );
  }

  const clipMap = new Map(selectedClips.map((c) => [c.id, c]));
  const clipUsageOffsets = new Map<string, number>();

  const aiSegBySlot = new Map<number, z.infer<typeof RawMontageCompileSchema>['segments'][number]>();
  for (let i = 0; i < (aiPlan?.segments.length || 0); i++) {
    const s = aiPlan!.segments[i];
    const idx = typeof s.slotIndex === 'number' && Number.isFinite(s.slotIndex) ? s.slotIndex : i;
    if (!aiSegBySlot.has(idx)) {
      aiSegBySlot.set(idx, s);
    }
  }

  const motions: CameraMotion[] = ['push_in', 'pull_out', 'pan_left', 'pan_right'];
  const nonDropTransitions: TransitionType[] =
    beatSyncPace === 'every_beat'
      ? ['smoothleft', 'wipeleft', 'slideup', 'fadewhite', 'dissolve', 'smoothright']
      : ['cut', 'smoothleft', 'slideup', 'dissolve', 'cut'];

  const resolvedIntensity: EditIntensity =
    config.editIntensity && config.editIntensity !== 'auto'
      ? config.editIntensity
      : beatSyncPace === 'every_beat'
        ? 'high_energy'
        : 'high_energy';

  const builtSegments: CutSegment[] = [];
  let flashBudget =
    beatSyncPace === 'every_beat'
      ? 10
      : resolvedIntensity === 'minimal'
        ? 2
        : resolvedIntensity === 'balanced'
          ? 3
          : 5;

  let lastChosenClipId = '';
  for (let i = 0; i < beatSlots.length; i++) {
    const slot = beatSlots[i];
    const aiSeg = aiSegBySlot.get(i);
    let chosenClip =
      (aiSeg && clipMap.get(aiSeg.sourceClipId)) ||
      selectedClips[i % selectedClips.length];
    if (selectedClips.length > 1 && chosenClip.id === lastChosenClipId) {
      const nextIdx = (selectedClips.findIndex((c) => c.id === chosenClip.id) + 1) % selectedClips.length;
      chosenClip = selectedClips[nextIdx];
    }
    lastChosenClipId = chosenClip.id;

    const clipDur = Math.max(0.8, chosenClip.durationSec || 6);
    const baseTrans: TransitionType =
      i === 0
        ? 'cut'
        : aiSeg?.transitionIn
          ? normalizeTransition(aiSeg.transitionIn)
          : slot.isDrop
            ? 'fadewhite'
            : nonDropTransitions[i % nonDropTransitions.length];

    const prevRawDur =
      builtSegments.length > 0
        ? Math.max(0.36, builtSegments[builtSegments.length - 1].endSec - builtSegments[builtSegments.length - 1].startSec)
        : 0;
    const rawOverlap =
      i > 0 && baseTrans !== 'cut' && prevRawDur >= 0.36 && slot.durationSec >= 0.36
        ? Math.min(0.10, prevRawDur * 0.15, slot.durationSec * 0.176)
        : 0;
    const overlapFrames = Math.round(rawOverlap * 30);
    const overlapIn = overlapFrames >= 2 ? overlapFrames / 30 : 0;

    const desiredOutDur = Math.max(0.36, slot.durationSec + overlapIn);

    const velocityCurve: VelocityCurve =
      slot.durationSec < 0.78
        ? 'steady'
        : aiSeg?.velocityCurve ||
          (slot.isDrop ? 'ramp_in' : i % 3 === 2 ? 'ramp_out' : 'steady');

    const curveFactor =
      velocityCurve === 'ramp_in' ? 1.0147 : velocityCurve === 'ramp_out' ? 0.9758 : 1.0;

    let srcDurNeeded = Math.min(clipDur - 0.08, desiredOutDur * curveFactor);
    srcDurNeeded = Math.max(0.36, srcDurNeeded);
    const speed =
      velocityCurve === 'steady' || velocityCurve === 'beat_pulse'
        ? Math.min(1.45, Math.max(0.65, Math.round((srcDurNeeded / desiredOutDur) * 100) / 100))
        : 1.0;

    const prevCursor = clipUsageOffsets.get(chosenClip.id) ?? 0;
    const maxStart = Math.max(0, clipDur - srcDurNeeded - 0.05);
    let srcStart =
      aiSeg?.srcStartSec !== undefined && Number.isFinite(aiSeg.srcStartSec)
        ? Math.max(0, Math.min(maxStart, aiSeg.srcStartSec))
        : Math.min(maxStart, prevCursor);
    if (srcStart + srcDurNeeded > clipDur) {
      srcStart = Math.max(0, clipDur - srcDurNeeded);
    }
    const nextCursor = srcStart + srcDurNeeded + 0.45 >= clipDur ? 0 : srcStart + srcDurNeeded * 0.9;
    clipUsageOffsets.set(chosenClip.id, nextCursor);

    const srcEnd = Math.min(clipDur, Math.round((srcStart + srcDurNeeded) * 100) / 100);
    const useFlash =
      i > 0 &&
      flashBudget > 0 &&
      (Boolean(aiSeg?.flashIn) || slot.isDrop);
    if (useFlash) flashBudget -= 1;

    builtSegments.push({
      id: `seg_${i + 1}`,
      startSec: Math.round(srcStart * 100) / 100,
      endSec: srcEnd,
      reason: (aiSeg?.reason || (slot.isDrop ? `Beat drop cut (${chosenClip.matchedNiche})` : `${chosenClip.matchedNiche} beat transition`)).slice(0, 120),
      zoomPunch: slot.isDrop ? 1.12 : 1.06,
      cameraMotion: aiSeg?.cameraMotion
        ? normalizeCameraMotion(aiSeg.cameraMotion)
        : motions[i % motions.length],
      cropX: 0.5,
      cropXEnd: 0.5,
      speed,
      transitionIn: i === 0 ? 'cut' : baseTrans,
      stageLayout: 'full',
      sourceClipId: chosenClip.id,
      velocityCurve,
      flashIn: useFlash,
    });
  }

  const motionGraphicsEnabled =
    typeof config.motionGraphicsEnabled === 'boolean' ? config.motionGraphicsEnabled : true;
  const maxIntroEnd = Math.min(11, Math.max(1.6, Math.round(effectiveTargetDur * 0.30 * 10) / 10));
  const rawGraphics = motionGraphicsEnabled ? aiPlan?.motionGraphics || [] : [];
  const motionGraphics: MotionGraphicItem[] = rawGraphics
    .map((mg, idx) => {
      const mgType = normalizeMotionGraphicType(mg.type);
      const startSec = Math.max(0.25, Math.min(effectiveTargetDur - 1.2, Number(mg.startSec) || 0.4));
      let endSec = Math.min(
        effectiveTargetDur - 0.15,
        Math.max(startSec + 1.0, Number(mg.endSec) || startSec + 2.0),
      );
      if (startSec < 2.0) {
        endSec = Math.min(endSec, maxIntroEnd);
      }
      return {
        id: `mg_${idx + 1}`,
        type: mgType,
        startSec: Math.round(startSec * 100) / 100,
        endSec: Math.round(endSec * 100) / 100,
        title: String(mg.title || '').replace(/[\u2014\u2013]/g, '-').trim().slice(0, 46),
        subtitle: mg.subtitle ? String(mg.subtitle).replace(/[\u2014\u2013]/g, '-').trim().slice(0, 90) : undefined,
        accentColor: normalizeAccentColor(mg.accentColor),
      };
    })
    .filter((mg) => mg.title.length > 0 && mg.endSec > mg.startSec + 0.7)
    .slice(0, 3);

  const hookTitle = (aiPlan?.hookTitle || audioAnalysis.suggestedHookTitle || 'Synced to the beat')
    .replace(/[\u2014\u2013]/g, '-')
    .trim()
    .slice(0, 52);

  return {
    detectedCategory: 'vlog_cinematic',
    hookTitle,
    directorSummary: (
      aiPlan?.directorSummary ||
      `Compiled ${builtSegments.length} beat-synced cuts at ${audioAnalysis.bpm} BPM using ${selectedClips.length} royalty-free clips with velocity ramps and beat transitions.`
    )
      .replace(/[\u2014\u2013]/g, '-')
      .trim(),
    researchInsights:
      aiPlan?.researchInsights && aiPlan.researchInsights.length > 0
        ? aiPlan.researchInsights.slice(0, 4).map((x) => x.replace(/[\u2014\u2013]/g, '-'))
        : [
            `Timed ${builtSegments.length} cuts directly to ${audioAnalysis.bpm} BPM transient peaks.`,
            `Paired ${audioAnalysis.recommendedNiches.slice(0, 2).map((n) => n.niche).join(' & ')} stock visuals with continuous velocity ramps.`,
            `Kept intro overlays under ${maxIntroEnd.toFixed(1)}s and normalized primary audio to -14 LUFS.`,
          ],
    researchSources: [],
    targetDurationSec: effectiveTargetDur,
    aspectRatio: getTargetAspectRatio(config.platform),
    cropFocus: 'center',
    captionStyle: 'none',
    captionFont: normalizeCaptionFont(aiPlan?.captionFont || 'liberation_sans'),
    colorPreset:
      config.colorPreset && config.colorPreset !== 'auto'
        ? config.colorPreset
        : normalizeColorPreset(aiPlan?.colorPreset || audioAnalysis.suggestedColorPreset),
    filmLook:
      config.filmLook && config.filmLook !== 'auto'
        ? config.filmLook
        : normalizeFilmLook(aiPlan?.filmLook || audioAnalysis.suggestedFilmLook),
    editIntensity: resolvedIntensity,
    showProgressBar: typeof config.showProgressBar === 'boolean' ? config.showProgressBar : true,
    motionGraphicsEnabled,
    audioNormalize: true,
    sfxEnabled: typeof config.sfxEnabled === 'boolean' ? config.sfxEnabled : false,
    segments: builtSegments,
    captions: [],
    motionGraphics,
    socialCopy: {
      title: (aiPlan?.socialCopy?.title || hookTitle).replace(/[\u2014\u2013]/g, '-').trim(),
      description: (
        aiPlan?.socialCopy?.description ||
        `${audioAnalysis.mood} montage synced to ${audioAnalysis.bpm} BPM.`
      )
        .replace(/[\u2014\u2013]/g, '-')
        .trim(),
      hashtags:
        aiPlan?.socialCopy?.hashtags && aiPlan.socialCopy.hashtags.length > 0
          ? aiPlan.socialCopy.hashtags.slice(0, 8)
          : ['#edit', '#musicmontage', '#shorts'],
    },
  };
}


