import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { analyzeAudioBeats } from './server/beatAnalyzer.ts';
import {
  analyzeMusicForMontage,
  compileMusicMontageEditScript,
  compileSelectedCandidates,
  discoverViralCandidates,
  runAiDirectorBatch,
  tweakEditScriptWithAi,
} from './server/geminiDirector.ts';
import {
  deleteJob,
  getJobDir,
  listJobs,
  loadJob,
  saveJob,
  subscribeToJob,
  updateJob,
} from './server/jobStore.ts';
import {
  inspectMedia,
  prepareAnalysisAssets,
  renderEditScript,
  renderMontageEditScript,
} from './server/mediaPipeline.ts';
import { isPixabayConfigured } from './server/pixabayClient.ts';
import {
  fetchAndCacheMultiSourceMontageClips,
  isCoverrConfigured,
} from './server/stockProviders.ts';
import { processUploadedPackVideos, type RawPackUploadItem } from './server/sceneDetector.ts';
import type {
  AiDirectorModel,
  BeatSyncPace,
  CaptionPhrase,
  ClipCandidate,
  ContentStyleMode,
  DiscoveryCandidate,
  EditScript,
  JobMode,
  MediaInfo,
  MontageClipCandidate,
  MontageSourceMode,
  PlatformTarget,
  PreGenCaptionStyle,
  PreGenColorPreset,
  PreGenFilmLook,
  PreGenIntensity,
  SceneSensitivity,
  SilenceInterval,
  StockProvider,
  VideoJob,
} from './src/types/editor.ts';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
const MAX_DURATION_SEC = 1200; // 20 minutes

const VIDEO_UPLOAD_EXTS = ['.mp4', '.mov', '.m4v', '.webm', '.mkv'];
const AUDIO_UPLOAD_EXTS = ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.mp4', '.mov', '.webm'];

function getSafeUploadExt(filename: string, mode: JobMode = 'video_edit'): string {
  const ext = path.extname(filename || '').toLowerCase();
  if (mode === 'music_montage') {
    return AUDIO_UPLOAD_EXTS.includes(ext) ? ext : '.mp3';
  }
  return VIDEO_UPLOAD_EXTS.includes(ext) ? ext : '.mp4';
}

const uploadStorage = multer.diskStorage({
  destination: (req, _file, cb) => {
    const jobId = (req as express.Request & { jobId?: string }).jobId!;
    const dir = getJobDir(jobId);
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const mode: JobMode = req.body?.mode === 'music_montage' ? 'music_montage' : 'video_edit';
    const ext = path.extname(file.originalname || '').toLowerCase();
    const inferredMode: JobMode =
      mode === 'music_montage' || ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac'].includes(ext)
        ? 'music_montage'
        : 'video_edit';
    cb(null, `source${getSafeUploadExt(file.originalname, inferredMode)}`);
  },
});

const upload = multer({
  storage: uploadStorage,
  limits: { fileSize: MAX_UPLOAD_BYTES },
});

function generateJobId(): string {
  return `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function toFriendlyErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/PIXABAY_API_KEY|Pixabay API key|Pixabay rejected/i.test(msg)) {
    return 'Pixabay API key is missing or invalid. Please add PIXABAY_API_KEY in Settings > Secrets.';
  }
  if (/COVERR_API_KEY|Coverr API key/i.test(msg)) {
    return 'Coverr API key is missing or invalid. Please add COVERR_API_KEY in Settings > Secrets.';
  }
  if (/Coverr rate limit/i.test(msg)) {
    return 'Coverr rate limit reached. Please retry in a few moments.';
  }
  if (/No stock clips|Select at least one stock clip/i.test(msg)) {
    return 'No matching stock clips were found. Try searching different keywords or switching sources.';
  }
  if (/Could not read audio duration|audio track/i.test(msg)) {
    return 'Could not read this audio track. Try a standard MP3, WAV, or M4A file.';
  }
  if (/API_KEY_INVALID|PERMISSION_DENIED|GEMINI_API_KEY|\b401\b|\b403\b/i.test(msg)) {
    return 'Gemini API key is missing or invalid. Please check your key in Settings > Secrets.';
  }
  if (/RESOURCE_EXHAUSTED|\b429\b/i.test(msg)) {
    return 'Gemini free-tier rate limit reached. Wait ~60s and click Retry, or use a billing-enabled API key.';
  }
  if (/NOT_FOUND|\b404\b/i.test(msg)) {
    return 'Requested Gemini model endpoint was unavailable. Please retry in a moment.';
  }
  if (/INVALID_ARGUMENT|\b400\b/i.test(msg)) {
    return 'This clip could not be analyzed in its current encoding. Try a shorter segment or MP4 clip.';
  }
  if (/\b503\b|UNAVAILABLE|high demand|overloaded|Service Unavailable/i.test(msg)) {
    return 'AI servers are experiencing temporary high demand. Please click Retry in a few moments.';
  }
  if (/ETIMEDOUT|ECONNRESET|fetch failed|timeout/i.test(msg)) {
    return 'Connection to the AI director timed out. Please retry in a moment.';
  }
  if (/ffmpeg exited/i.test(msg)) {
    return 'The video encoder hit an unexpected frame format. Try a shorter clip or standard MP4.';
  }
  if (/Clip exceeds 20-minute/i.test(msg)) {
    return 'This clip is longer than 20 minutes. Please trim it under 20 minutes.';
  }
  if (/No video stream/i.test(msg)) {
    return 'The uploaded file does not contain a readable video track. Try an MP4 or MOV clip.';
  }
  return 'Something interrupted processing. Please retry with this file or a shorter segment.';
}

function findSourcePath(jobDir: string): string | null {
  if (!fs.existsSync(jobDir)) return null;
  const match = fs.readdirSync(jobDir).find((f) => f.startsWith('source.'));
  return match ? path.join(jobDir, match) : null;
}

function getStockDir(jobId: string): string {
  return path.join(getJobDir(jobId), 'stock');
}

function getClipFilename(quality: 'draft' | 'hd', clipId?: string): string {
  const safeId = clipId ? clipId.replace(/[^a-zA-Z0-9_-]/g, '') : '';
  if (!safeId || safeId === 'clip_1') {
    return quality === 'hd' ? 'export_hd.mp4' : 'draft.mp4';
  }
  return quality === 'hd' ? `export_hd_${safeId}.mp4` : `draft_${safeId}.mp4`;
}

function buildClipVideoUrl(jobId: string, quality: 'draft' | 'hd', clipId?: string): string {
  const q = clipId ? `&clipId=${encodeURIComponent(clipId)}` : '';
  return `/api/jobs/${jobId}/video/${quality}?t=${Date.now()}${q}`;
}

function normalizeAiModel(val: unknown): AiDirectorModel {
  return val === 'gemini-3.1-flash-lite' ? 'gemini-3.1-flash-lite' : 'gemini-4-hydrogen';
}

function normalizeJobMode(val: unknown): JobMode {
  return val === 'music_montage' ? 'music_montage' : 'video_edit';
}

function normalizeMontageSourceMode(val: unknown): MontageSourceMode {
  if (val === 'pack_only' || val === 'pack_plus_stock') return val;
  return 'stock_only';
}

function normalizeSceneSensitivity(val: unknown): SceneSensitivity {
  if (val === 'off' || val === 'subtle' || val === 'strict') return val;
  return 'standard';
}

function normalizeAllowedNiches(val: unknown): string[] | undefined {
  if (!Array.isArray(val)) return undefined;
  const cleaned = val
    .map((x) => (typeof x === 'string' ? x.trim().slice(0, 32) : ''))
    .filter(Boolean)
    .slice(0, 8);
  return cleaned.length > 0 ? cleaned : undefined;
}

function normalizePreGenEditOptions(
  body: Record<string, unknown> | undefined,
  mode: JobMode,
  fallback?: VideoJob['config'],
) {
  const rawCap = body?.captionStyle;
  const validCaptions: PreGenCaptionStyle[] = [
    'auto',
    'karaoke_bold',
    'pop_clean',
    'minimal_bottom',
    'none',
  ];
  const captionStyle: PreGenCaptionStyle =
    mode === 'music_montage'
      ? 'none'
      : typeof rawCap === 'string' && validCaptions.includes(rawCap as PreGenCaptionStyle)
        ? (rawCap as PreGenCaptionStyle)
        : fallback?.captionStyle ?? 'auto';

  const rawInt = body?.editIntensity;
  const validInt: PreGenIntensity[] = ['auto', 'minimal', 'balanced', 'high_energy'];
  const editIntensity: PreGenIntensity =
    typeof rawInt === 'string' && validInt.includes(rawInt as PreGenIntensity)
      ? (rawInt as PreGenIntensity)
      : fallback?.editIntensity ?? 'auto';

  const rawColor = body?.colorPreset;
  const validColor: PreGenColorPreset[] = [
    'auto',
    'natural',
    'studio_crisp',
    'cinematic_warm',
    'high_contrast',
  ];
  const colorPreset: PreGenColorPreset =
    typeof rawColor === 'string' && validColor.includes(rawColor as PreGenColorPreset)
      ? (rawColor as PreGenColorPreset)
      : fallback?.colorPreset ?? 'auto';

  const rawFilm = body?.filmLook;
  const validFilm: PreGenFilmLook[] = ['auto', 'clean', 'cinematic_vignette', 'film_16mm'];
  const filmLook: PreGenFilmLook =
    typeof rawFilm === 'string' && validFilm.includes(rawFilm as PreGenFilmLook)
      ? (rawFilm as PreGenFilmLook)
      : fallback?.filmLook ?? 'auto';

  const motionGraphicsEnabled =
    typeof body?.motionGraphicsEnabled === 'boolean'
      ? body.motionGraphicsEnabled
      : fallback?.motionGraphicsEnabled ?? true;

  const showProgressBar =
    typeof body?.showProgressBar === 'boolean'
      ? body.showProgressBar
      : fallback?.showProgressBar ?? true;

  const sfxEnabled =
    typeof body?.sfxEnabled === 'boolean'
      ? body.sfxEnabled
      : fallback?.sfxEnabled ?? (mode === 'video_edit');

  const rawBeatPace = body?.beatSyncPace;
  const validBeatPaces: BeatSyncPace[] = ['every_beat', 'every_2_beats', 'drops_only'];
  const beatSyncPace: BeatSyncPace | undefined =
    mode === 'music_montage'
      ? typeof rawBeatPace === 'string' && validBeatPaces.includes(rawBeatPace as BeatSyncPace)
        ? (rawBeatPace as BeatSyncPace)
        : fallback?.beatSyncPace ?? 'every_2_beats'
      : undefined;

  return {
    motionGraphicsEnabled,
    showProgressBar,
    sfxEnabled,
    captionStyle,
    editIntensity,
    colorPreset,
    filmLook,
    ...(beatSyncPace ? { beatSyncPace } : {}),
  };
}

async function runMusicMontageDiscoveryPipeline(jobId: string, sourcePath: string): Promise<void> {
  const job = loadJob(jobId);
  if (!job) return;
  const workDir = getJobDir(jobId);

  try {
    updateJob(jobId, {
      stage: 'ingesting',
      progress: 16,
      stageLabel: 'Analyzing song tempo, beat markers, and energy drops',
    });

    const beatData = await analyzeAudioBeats(sourcePath, job.config.targetDurationSec);
    if (beatData.durationSec > MAX_DURATION_SEC) {
      throw new Error('Clip exceeds 20-minute limit.');
    }

    const mediaInfo: MediaInfo = {
      durationSec: beatData.durationSec,
      width: 1080,
      height: 1920,
      fps: 30,
      hasAudio: true,
      rotation: 0,
    };

    updateJob(jobId, {
      mediaInfo,
      stage: 'researching',
      progress: 34,
      stageLabel: `Detected ${beatData.bpm} BPM. Listening to song vibe and matching niches`,
    });

    const audioAnalysis = await analyzeMusicForMontage({
      audioPath: sourcePath,
      beatData,
      config: job.config,
      onPhase: (phase, detail) => {
        updateJob(jobId, {
          stage: 'researching',
          progress: phase === 'waiting' ? 32 : 38,
          stageLabel: detail || 'Matching music mood to visual niches',
        });
      },
    });

    const stockDir = getStockDir(jobId);
    let userPackCandidates: MontageClipCandidate[] = [];
    const packRawDir = path.join(workDir, 'pack_raw');
    const packManifestPath = path.join(packRawDir, 'manifest.json');
    if (fs.existsSync(packManifestPath)) {
      try {
        const manifest = JSON.parse(fs.readFileSync(packManifestPath, 'utf8')) as Array<{
          packFileId: string;
          originalFilename: string;
          rawFilename: string;
        }>;
        const rawItems: RawPackUploadItem[] = manifest
          .map((m) => ({
            packFileId: m.packFileId,
            originalFilename: m.originalFilename,
            rawPath: path.join(packRawDir, m.rawFilename),
          }))
          .filter((item) => fs.existsSync(item.rawPath) && fs.statSync(item.rawPath).size > 0);

        if (rawItems.length > 0) {
          const sensitivity = normalizeSceneSensitivity(job.config.sceneSensitivity);
          updateJob(jobId, {
            progress: 42,
            stageLabel: `Scanning scenes across ${rawItems.length} uploaded video(s)`,
          });
          userPackCandidates = await processUploadedPackVideos({
            jobId,
            stockDir,
            uploadedFiles: rawItems,
            sensitivity,
            onProgress: (done, total, detail) => {
              const pct = 42 + Math.round((done / Math.max(1, total)) * 5);
              updateJob(jobId, {
                progress: Math.min(47, pct),
                stageLabel: detail,
              });
            },
          });
        }
        fs.rmSync(packRawDir, { recursive: true, force: true });
      } catch (err) {
        console.warn(`[job ${jobId}] pack scene extraction note:`, err instanceof Error ? err.message : err);
      }
    }

    const sourceMode = job.config.montageSourceMode || 'stock_only';
    const shouldFetchStock =
      sourceMode !== 'pack_only' || userPackCandidates.length === 0;

    let stockCandidates: MontageClipCandidate[] = [];
    if (shouldFetchStock) {
      updateJob(jobId, {
        audioAnalysis,
        progress: 47,
        stageLabel: `Detected ${audioAnalysis.bpm} BPM (${audioAnalysis.mood}). Fetching royalty-free clips`,
      });

      const preferredOrientation: 'vertical' | 'horizontal' | 'all' =
        job.config.platform === 'landscape'
          ? 'horizontal'
          : job.config.platform === 'square'
            ? 'all'
            : 'vertical';

      stockCandidates = await fetchAndCacheMultiSourceMontageClips({
        jobId,
        stockDir,
        queries: audioAnalysis.searchQueries.map((q, idx) => ({
          ...q,
          niche: audioAnalysis.recommendedNiches[idx]?.niche || audioAnalysis.recommendedNiches[0]?.niche || 'Aesthetic',
        })),
        preferredOrientation,
        sourceFilter: 'all',
        useExactQueriesOnly: false,
        maxClips: 10,
      });

      if (stockCandidates.length === 0 && userPackCandidates.length === 0) {
        stockCandidates = await fetchAndCacheMultiSourceMontageClips({
          jobId,
          stockDir,
          queries: [{ query: 'abstract neon light', videoType: 'all', niche: 'Aesthetic' }],
          preferredOrientation,
          sourceFilter: 'all',
          useExactQueriesOnly: false,
          maxClips: 6,
        });
      }
    }

    const montageCandidates = [...userPackCandidates, ...stockCandidates];

    updateJob(jobId, {
      stage: 'selecting_clips',
      progress: 50,
      stageLabel:
        montageCandidates.length > 0
          ? userPackCandidates.length > 0
            ? `Ready with ${userPackCandidates.length} pack scene(s)${stockCandidates.length > 0 ? ` + ${stockCandidates.length} stock clip(s)` : ''} for ${audioAnalysis.bpm} BPM track`
            : `Found ${montageCandidates.length} stock clips for ${audioAnalysis.bpm} BPM track`
          : 'No initial clips matched. Upload your clips or search keywords to add clips',
      audioAnalysis,
      montageCandidates,
      clips: undefined,
      activeClipId: undefined,
      editScript: undefined,
      draftVideoUrl: undefined,
      hdVideoUrl: undefined,
    });
  } catch (err) {
    console.error(`[job ${jobId}] montage discovery failure:`, err);
    try {
      const detail = err instanceof Error ? `${err.name}: ${err.message}\n${err.stack || ''}` : String(err);
      fs.writeFileSync(path.join(workDir, 'error.log'), `[${new Date().toISOString()}] (montage_discovery) ${detail}\n`, 'utf8');
    } catch {
      // Ignore error log write failure
    }
    updateJob(jobId, {
      stage: 'error',
      progress: 0,
      stageLabel: 'Music analysis failed',
      errorMessage: toFriendlyErrorMessage(err),
    });
  }
}

async function runSelectedMontageCompile(
  jobId: string,
  selectedClips: MontageClipCandidate[],
): Promise<void> {
  const job = loadJob(jobId);
  if (!job || !job.audioAnalysis) return;

  const workDir = getJobDir(jobId);
  const sourcePath = findSourcePath(workDir);
  if (!sourcePath) {
    updateJob(jobId, {
      stage: 'error',
      progress: 0,
      stageLabel: 'Source audio missing',
      errorMessage: 'The uploaded audio track could not be found on disk.',
    });
    return;
  }

  try {
    const editScript = await compileMusicMontageEditScript({
      audioAnalysis: job.audioAnalysis,
      selectedClips,
      config: job.config,
      onPhase: (phase, detail) => {
        updateJob(jobId, {
          stage: 'directing',
          progress: phase === 'waiting' ? 62 : 70,
          stageLabel: detail || 'Syncing clips to beat drops',
        });
      },
    });

    const primaryClip: ClipCandidate = {
      id: 'clip_1',
      title: editScript.hookTitle,
      viralityScore: 95,
      viralityReason: editScript.directorSummary,
      durationSec: editScript.targetDurationSec,
      editScript,
    };

    updateJob(jobId, {
      clips: [primaryClip],
      activeClipId: primaryClip.id,
      editScript,
      stage: 'rendering_draft',
      progress: 82,
      stageLabel: 'Compiling beat-synced montage draft MP4',
    });

    const draftFilename = getClipFilename('draft', primaryClip.id);
    const draftPath = path.join(workDir, draftFilename);
    await renderMontageEditScript({
      audioPath: sourcePath,
      audioStartSec: job.config.audioStartSec ?? job.audioAnalysis.bestAudioStartSec ?? 0,
      stockDir: getStockDir(jobId),
      montageCandidates: job.montageCandidates || selectedClips,
      workDir,
      editScript,
      outputPath: draftPath,
      quality: 'draft',
    });

    const draftUrl = buildClipVideoUrl(jobId, 'draft', primaryClip.id);
    updateJob(jobId, {
      stage: 'ready',
      progress: 100,
      stageLabel: 'Music montage ready for preview',
      clips: [{ ...primaryClip, draftVideoUrl: draftUrl }],
      activeClipId: primaryClip.id,
      editScript,
      draftVideoUrl: draftUrl,
    });
  } catch (err) {
    console.error(`[job ${jobId}] montage compile failure:`, err);
    try {
      const detail = err instanceof Error ? `${err.name}: ${err.message}\n${err.stack || ''}` : String(err);
      fs.writeFileSync(path.join(workDir, 'error.log'), `[${new Date().toISOString()}] (montage_compile) ${detail}\n`, 'utf8');
    } catch {
      // Ignore error log write failure
    }
    updateJob(jobId, {
      stage: 'error',
      progress: 0,
      stageLabel: 'Montage compilation failed',
      errorMessage: toFriendlyErrorMessage(err),
    });
  }
}

async function runFullJobPipeline(jobId: string): Promise<void> {
  const job = loadJob(jobId);
  if (!job) return;

  const workDir = getJobDir(jobId);
  const sourcePath = findSourcePath(workDir);
  if (!sourcePath) {
    updateJob(jobId, {
      stage: 'error',
      progress: 0,
      stageLabel: 'Source media missing',
      errorMessage: 'The uploaded media file could not be found on disk.',
    });
    return;
  }

  if (job.config.mode === 'music_montage') {
    await runMusicMontageDiscoveryPipeline(jobId, sourcePath);
    return;
  }

  try {
    updateJob(jobId, {
      stage: 'ingesting',
      progress: 12,
      stageLabel: 'Inspecting clip and preparing audio',
    });

    const mediaInfo = await inspectMedia(sourcePath);
    if (mediaInfo.durationSec > MAX_DURATION_SEC) {
      throw new Error('Clip exceeds 20-minute limit.');
    }

    const { proxyPath, audioPath, silenceIntervals } = await prepareAnalysisAssets(
      sourcePath,
      workDir,
      mediaInfo,
    );

    updateJob(jobId, {
      mediaInfo,
      sourceVideoUrl: `/api/jobs/${jobId}/video/source`,
      stage: 'transcribing',
      progress: 26,
      stageLabel: 'Transcribing spoken words with exact timestamps',
    });

    const requestedClips = Math.max(1, Math.min(5, Number(job.config.clipCount) || 1));

    // Multi-clip discovery-first mode: pause at selecting_clips before spending directing/rendering tokens
    if (requestedClips > 1) {
      try {
        fs.writeFileSync(
          path.join(workDir, 'silences.json'),
          JSON.stringify(silenceIntervals),
          'utf8',
        );
      } catch {
        // Non-fatal if silence cache write fails
      }

      const { candidates, transcriptPhrases } = await discoverViralCandidates({
        proxyPath,
        audioPath,
        mediaInfo,
        silenceIntervals,
        config: job.config,
        onPhase: (phase, detail) => {
          if (phase === 'transcribing') {
            updateJob(jobId, {
              stage: 'transcribing',
              progress: 30,
              stageLabel: detail || 'Transcribing every spoken word with exact timestamps',
            });
          } else if (phase === 'researching') {
            updateJob(jobId, {
              stage: 'researching',
              progress: 44,
              stageLabel: detail || `Finding top ${requestedClips} viral clips`,
            });
          } else if (phase === 'waiting') {
            updateJob(jobId, {
              stage: 'researching',
              progress: 38,
              stageLabel: detail || 'AI servers are busy. Auto-retrying shortly',
            });
          }
        },
      });

      // Keep proxyPath and audioPath on disk so compile-clips can direct chosen clips quickly
      updateJob(jobId, {
        stage: 'selecting_clips',
        progress: 50,
        stageLabel: `Found ${candidates.length} clips. Choose which to edit`,
        transcript: transcriptPhrases,
        discoveredCandidates: candidates,
        clips: undefined,
        activeClipId: undefined,
        editScript: undefined,
        draftVideoUrl: undefined,
        hdVideoUrl: undefined,
      });
      return;
    }

    const { clips, editScript, transcriptPhrases } = await runAiDirectorBatch({
      proxyPath,
      audioPath,
      mediaInfo,
      silenceIntervals,
      config: job.config,
      onPhase: (phase, detail) => {
        if (phase === 'transcribing') {
          updateJob(jobId, {
            stage: 'transcribing',
            progress: 28,
            stageLabel: detail || 'Transcribing every spoken word with exact timestamps',
          });
        } else if (phase === 'researching') {
          updateJob(jobId, {
            stage: 'researching',
            progress: 42,
            stageLabel: detail || 'Analyzing visuals and ranking top moments',
          });
        } else if (phase === 'directing') {
          updateJob(jobId, {
            stage: 'directing',
            progress: 62,
            stageLabel: detail || 'Directing transitions, camera motion, and overlays',
          });
        } else if (phase === 'waiting') {
          updateJob(jobId, {
            stage: 'directing',
            progress: 35,
            stageLabel: detail || 'AI servers are busy. Auto-retrying shortly',
          });
        }
      },
    });

    const primaryClip = clips[0];
    updateJob(jobId, {
      transcript: transcriptPhrases,
      clips,
      activeClipId: primaryClip.id,
      editScript,
      stage: 'rendering_draft',
      progress: 82,
      stageLabel: 'Compiling draft preview with transitions and motion graphics',
    });

    const draftFilename = getClipFilename('draft', primaryClip.id);
    const draftPath = path.join(workDir, draftFilename);
    await renderEditScript({
      sourcePath,
      workDir,
      mediaInfo,
      editScript: primaryClip.editScript,
      outputPath: draftPath,
      quality: 'draft',
      clipIdSuffix: primaryClip.id,
    });

    const draftUrl = buildClipVideoUrl(jobId, 'draft', primaryClip.id);
    const updatedClips = clips.map((c) =>
      c.id === primaryClip.id ? { ...c, draftVideoUrl: draftUrl } : c,
    );

    if (fs.existsSync(proxyPath)) fs.rmSync(proxyPath, { force: true });
    if (audioPath && fs.existsSync(audioPath)) fs.rmSync(audioPath, { force: true });

    updateJob(jobId, {
      stage: 'ready',
      progress: 100,
      stageLabel: 'Draft ready for preview',
      clips: updatedClips,
      activeClipId: primaryClip.id,
      editScript: primaryClip.editScript,
      draftVideoUrl: draftUrl,
    });
  } catch (err) {
    console.error(`[job ${jobId}] pipeline failure:`, err);
    try {
      const detail = err instanceof Error ? `${err.name}: ${err.message}\n${err.stack || ''}` : String(err);
      fs.writeFileSync(path.join(workDir, 'error.log'), `[${new Date().toISOString()}] ${detail}\n`, 'utf8');
    } catch {
      // Ignore error log write failure
    }
    updateJob(jobId, {
      stage: 'error',
      progress: 0,
      stageLabel: 'Processing failed',
      errorMessage: toFriendlyErrorMessage(err),
    });
  }
}

async function runSelectedClipsCompile(
  jobId: string,
  selectedCandidates: DiscoveryCandidate[],
): Promise<void> {
  const job = loadJob(jobId);
  if (!job) return;

  const workDir = getJobDir(jobId);
  const sourcePath = findSourcePath(workDir);
  if (!sourcePath) {
    updateJob(jobId, {
      stage: 'error',
      progress: 0,
      stageLabel: 'Source video missing',
      errorMessage: 'The uploaded video file could not be found on disk.',
    });
    return;
  }

  try {
    const mediaInfo = job.mediaInfo || (await inspectMedia(sourcePath));
    let proxyPath = path.join(workDir, 'analysis_proxy.mp4');
    let audioPath: string | null = mediaInfo.hasAudio
      ? path.join(workDir, 'analysis_audio.mp3')
      : null;
    let silenceIntervals: SilenceInterval[] = [];

    const silencesFile = path.join(workDir, 'silences.json');
    if (fs.existsSync(silencesFile)) {
      try {
        silenceIntervals = JSON.parse(fs.readFileSync(silencesFile, 'utf8')) as SilenceInterval[];
      } catch {
        silenceIntervals = [];
      }
    }

    if (!fs.existsSync(proxyPath) || (audioPath && !fs.existsSync(audioPath))) {
      updateJob(jobId, {
        stage: 'ingesting',
        progress: 54,
        stageLabel: 'Re-preparing analysis assets for selected clips',
      });
      const prepared = await prepareAnalysisAssets(sourcePath, workDir, mediaInfo);
      proxyPath = prepared.proxyPath;
      audioPath = prepared.audioPath;
      silenceIntervals = prepared.silenceIntervals;
    }

    const cachedCaptions: CaptionPhrase[] | undefined =
      job.transcript && job.transcript.length > 0
        ? job.transcript.map((t, idx) => ({
            id: `cap_${idx + 1}`,
            startSec: t.startSec,
            endSec: t.endSec,
            text: t.text,
            words: t.words,
          }))
        : undefined;

    const { clips, editScript, transcriptPhrases } = await compileSelectedCandidates({
      proxyPath,
      audioPath,
      mediaInfo,
      silenceIntervals,
      config: job.config,
      selectedCandidates,
      cachedCaptions,
      onPhase: (phase, detail) => {
        if (phase === 'transcribing') {
          updateJob(jobId, {
            stage: 'transcribing',
            progress: 64,
            stageLabel: detail || 'Recovering word-level captions',
          });
        } else if (phase === 'directing') {
          updateJob(jobId, {
            stage: 'directing',
            progress: 70,
            stageLabel: detail || 'Directing selected clips with AI Editor',
          });
        } else if (phase === 'waiting') {
          updateJob(jobId, {
            stage: 'directing',
            progress: 65,
            stageLabel: detail || 'AI servers are busy. Auto-retrying shortly',
          });
        }
      },
    });

    const primaryClip = clips[0];
    updateJob(jobId, {
      mediaInfo,
      transcript: transcriptPhrases,
      clips,
      activeClipId: primaryClip.id,
      editScript,
      stage: 'rendering_draft',
      progress: 85,
      stageLabel:
        clips.length > 1
          ? `Compiling #1 of ${clips.length} selected clips`
          : 'Compiling draft preview with transitions and motion graphics',
    });

    const draftFilename = getClipFilename('draft', primaryClip.id);
    const draftPath = path.join(workDir, draftFilename);
    await renderEditScript({
      sourcePath,
      workDir,
      mediaInfo,
      editScript: primaryClip.editScript,
      outputPath: draftPath,
      quality: 'draft',
      clipIdSuffix: primaryClip.id,
    });

    const draftUrl = buildClipVideoUrl(jobId, 'draft', primaryClip.id);
    const updatedClips = clips.map((c) =>
      c.id === primaryClip.id ? { ...c, draftVideoUrl: draftUrl } : c,
    );

    if (fs.existsSync(proxyPath)) fs.rmSync(proxyPath, { force: true });
    if (audioPath && fs.existsSync(audioPath)) fs.rmSync(audioPath, { force: true });
    if (fs.existsSync(silencesFile)) fs.rmSync(silencesFile, { force: true });

    updateJob(jobId, {
      stage: 'ready',
      progress: 100,
      stageLabel:
        clips.length > 1 ? `${clips.length} clips ready for review` : 'Draft ready for preview',
      clips: updatedClips,
      activeClipId: primaryClip.id,
      editScript: primaryClip.editScript,
      draftVideoUrl: draftUrl,
    });
  } catch (err) {
    console.error(`[job ${jobId}] compile-clips failure:`, err);
    try {
      const detail = err instanceof Error ? `${err.name}: ${err.message}\n${err.stack || ''}` : String(err);
      fs.writeFileSync(path.join(workDir, 'error.log'), `[${new Date().toISOString()}] (compile) ${detail}\n`, 'utf8');
    } catch {
      // Ignore error log write failure
    }
    updateJob(jobId, {
      stage: 'error',
      progress: 0,
      stageLabel: 'Clip editing failed',
      errorMessage: toFriendlyErrorMessage(err),
    });
  }
}

async function runRenderOnly(
  jobId: string,
  quality: 'draft' | 'hd',
  targetClipId?: string,
): Promise<void> {
  const job = loadJob(jobId);
  if (!job || !job.editScript || !job.mediaInfo) return;
  const workDir = getJobDir(jobId);
  const sourcePath = findSourcePath(workDir);
  if (!sourcePath) {
    updateJob(jobId, {
      stage: 'error',
      stageLabel: 'Source video missing',
      errorMessage: 'Original uploaded assets expired. Please upload again.',
    });
    return;
  }

  const clipId = targetClipId || job.activeClipId || 'clip_1';
  const targetClip = job.clips?.find((c) => c.id === clipId);
  const scriptToRender = targetClip?.editScript || job.editScript;

  try {
    updateJob(jobId, {
      stage: quality === 'hd' ? 'exporting_hd' : 'rendering_draft',
      progress: quality === 'hd' ? 40 : 65,
      stageLabel:
        quality === 'hd'
          ? 'Mastering 1080p HD export with normalized audio'
          : 'Rendering clip preview with your updated controls',
      errorMessage: undefined,
    });

    const outFilename = getClipFilename(quality, clipId);
    const outPath = path.join(workDir, outFilename);
    if (job.config.mode === 'music_montage') {
      await renderMontageEditScript({
        audioPath: sourcePath,
        audioStartSec: job.config.audioStartSec ?? job.audioAnalysis?.bestAudioStartSec ?? 0,
        stockDir: getStockDir(jobId),
        montageCandidates: job.montageCandidates || [],
        workDir,
        editScript: scriptToRender,
        outputPath: outPath,
        quality,
      });
    } else {
      await renderEditScript({
        sourcePath,
        workDir,
        mediaInfo: job.mediaInfo,
        editScript: scriptToRender,
        outputPath: outPath,
        quality,
        clipIdSuffix: clipId,
      });
    }

    const freshJob = loadJob(jobId);
    const videoUrl = buildClipVideoUrl(jobId, quality, clipId);

    const updatedClips: ClipCandidate[] | undefined = freshJob?.clips?.map((c) => {
      if (c.id !== clipId) return c;
      return quality === 'hd'
        ? { ...c, hdVideoUrl: videoUrl }
        : { ...c, draftVideoUrl: videoUrl, hdVideoUrl: undefined };
    });

    const isStillActive = (freshJob?.activeClipId || 'clip_1') === clipId;

    if (quality === 'hd') {
      updateJob(jobId, {
        stage: 'completed',
        progress: 100,
        stageLabel: 'HD export ready to save',
        clips: updatedClips,
        ...(isStillActive ? { hdVideoUrl: videoUrl } : {}),
      });
    } else {
      updateJob(jobId, {
        stage: 'ready',
        progress: 100,
        stageLabel: 'Updated preview ready',
        clips: updatedClips,
        ...(isStillActive ? { draftVideoUrl: videoUrl, hdVideoUrl: undefined } : {}),
      });
    }
  } catch (err) {
    console.error(`[job ${jobId}] render failure (${quality}):`, err);
    try {
      const detail = err instanceof Error ? `${err.name}: ${err.message}\n${err.stack || ''}` : String(err);
      fs.writeFileSync(path.join(workDir, 'error.log'), `[${new Date().toISOString()}] (${quality}) ${detail}\n`, 'utf8');
    } catch {
      // Ignore error log write failure
    }
    updateJob(jobId, {
      stage: 'error',
      progress: 0,
      stageLabel: quality === 'hd' ? '1080p HD export failed' : 'Preview render failed',
      errorMessage: toFriendlyErrorMessage(err),
    });
  }
}

function patchActiveClipScript(
  job: VideoJob,
  clipId: string,
  updatedScript: EditScript,
): { clips?: ClipCandidate[]; editScript: EditScript } {
  const updatedClips = job.clips?.map((c) =>
    c.id === clipId
      ? {
          ...c,
          title: updatedScript.hookTitle,
          durationSec: updatedScript.targetDurationSec,
          editScript: updatedScript,
        }
      : c,
  );
  return { clips: updatedClips, editScript: updatedScript };
}

async function main() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/favicon.ico', (_req, res) => {
    res.status(204).end();
  });

  app.get('/api/jobs', (_req, res) => {
    const jobs = listJobs().slice(0, 12);
    res.json({ jobs });
  });

  app.get('/api/jobs/:jobId', (req, res) => {
    const job = loadJob(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Edit job not found.' });
      return;
    }
    res.json({ job });
  });

  app.get('/api/jobs/:jobId/events', (req, res) => {
    const { jobId } = req.params;
    const current = loadJob(jobId);
    if (!current) {
      res.status(404).end();
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const safeWrite = (chunk: string) => {
      if (res.writableEnded || res.destroyed) return;
      try {
        res.write(chunk);
      } catch {
        cleanup();
      }
    };

    const unsubscribe = subscribeToJob(jobId, (updated) => {
      safeWrite(`data: ${JSON.stringify(updated)}\n\n`);
    });

    const heartbeat = setInterval(() => {
      safeWrite(': keepalive\n\n');
    }, 15000);

    const cleanup = () => {
      clearInterval(heartbeat);
      unsubscribe();
    };

    safeWrite(': connected\n\n');
    safeWrite(`data: ${JSON.stringify(current)}\n\n`);
    req.on('close', cleanup);
    res.on('error', cleanup);
  });

  app.post('/api/uploads/init', (req, res) => {
    const jobId = generateJobId();
    const dir = getJobDir(jobId);
    fs.mkdirSync(dir, { recursive: true });

    const mode = normalizeJobMode(req.body?.mode);
    const allowedNiches = normalizeAllowedNiches(req.body?.allowedNiches);
    const platform = (req.body?.platform || 'tiktok') as PlatformTarget;
    const styleMode = (req.body?.styleMode || 'auto') as ContentStyleMode;
    const targetDurationSec = Math.min(
      90,
      Math.max(10, Number(req.body?.targetDurationSec) || 30),
    );
    const clipCount =
      mode === 'music_montage' ? 1 : Math.max(1, Math.min(5, Number(req.body?.clipCount) || 1));
    const aiModel = normalizeAiModel(req.body?.aiModel);
    const customPrompt =
      typeof req.body?.customPrompt === 'string' ? req.body.customPrompt.trim().slice(0, 400) : '';
    const preGenOptions = normalizePreGenEditOptions(req.body, mode);

    const filename =
      typeof req.body?.filename === 'string'
        ? req.body.filename
        : mode === 'music_montage'
          ? 'track.mp3'
          : 'clip.mp4';
    const fileSize = Number(req.body?.fileSize) || 0;
    if (!Number.isFinite(fileSize) || fileSize <= 0) {
      res.status(400).json({ error: 'Selected file appears empty.' });
      return;
    }
    if (fileSize > MAX_UPLOAD_BYTES) {
      res.status(413).json({ error: 'File exceeds the 500 MB limit. Try trimming or compressing first.' });
      return;
    }

    const safeExt = getSafeUploadExt(filename, mode);
    const montageSourceMode =
      mode === 'music_montage' ? normalizeMontageSourceMode(req.body?.montageSourceMode) : undefined;
    const sceneSensitivity =
      mode === 'music_montage' ? normalizeSceneSensitivity(req.body?.sceneSensitivity) : undefined;
    const packTotalFiles =
      mode === 'music_montage' && Number.isFinite(Number(req.body?.packTotalFiles))
        ? Math.min(25, Math.max(0, Number(req.body.packTotalFiles)))
        : undefined;

    fs.writeFileSync(
      path.join(dir, 'upload.meta.json'),
      JSON.stringify({
        originalFilename: filename,
        sourceFilename: `source${safeExt}`,
        fileSize,
        config: {
          mode,
          platform,
          targetDurationSec,
          styleMode,
          customPrompt,
          clipCount,
          aiModel,
          ...preGenOptions,
          ...(allowedNiches ? { allowedNiches } : {}),
          ...(montageSourceMode ? { montageSourceMode } : {}),
          ...(sceneSensitivity ? { sceneSensitivity } : {}),
          ...(packTotalFiles !== undefined ? { packTotalFiles } : {}),
        },
      }),
      'utf8',
    );

    res.status(201).json({ uploadId: jobId, chunkSize: 4 * 1024 * 1024 });
  });

  app.post('/api/uploads/:jobId/pack/init', (req, res) => {
    const { jobId } = req.params;
    if (!/^[a-zA-Z0-9_-]{6,64}$/.test(jobId)) {
      res.status(400).json({ error: 'Invalid upload session.' });
      return;
    }
    const dir = getJobDir(jobId);
    const hasMeta = fs.existsSync(path.join(dir, 'upload.meta.json'));
    const hasJob = Boolean(loadJob(jobId));
    if (!hasMeta && !hasJob) {
      res.status(404).json({ error: 'Montage session not found. Please start again.' });
      return;
    }

    const filename = typeof req.body?.filename === 'string' ? req.body.filename : 'clip.mp4';
    const fileSize = Number(req.body?.fileSize) || 0;
    if (!Number.isFinite(fileSize) || fileSize <= 0) {
      res.status(400).json({ error: `Clip "${filename}" appears empty.` });
      return;
    }
    if (fileSize > MAX_UPLOAD_BYTES) {
      res.status(413).json({ error: `Clip "${filename}" exceeds the 500 MB per-file limit.` });
      return;
    }

    const packRawDir = path.join(dir, 'pack_raw');
    fs.mkdirSync(packRawDir, { recursive: true });
    const manifestPath = path.join(packRawDir, 'manifest.json');
    const manifest: Array<{ packFileId: string; originalFilename: string; rawFilename: string }> =
      fs.existsSync(manifestPath)
        ? (JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Array<{
            packFileId: string;
            originalFilename: string;
            rawFilename: string;
          }>)
        : [];

    if (manifest.length >= 25) {
      res.status(400).json({ error: 'You can upload up to 25 videos per pack batch.' });
      return;
    }

    const safeExt = getSafeUploadExt(filename, 'video_edit');
    const packFileId = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    manifest.push({
      packFileId,
      originalFilename: filename,
      rawFilename: `${packFileId}${safeExt}`,
    });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');

    res.status(201).json({ packFileId, chunkSize: 4 * 1024 * 1024 });
  });

  app.put(
    '/api/uploads/:jobId/pack/:packFileId/chunk',
    express.raw({ type: 'application/octet-stream', limit: '8mb' }),
    (req, res) => {
      const { jobId, packFileId } = req.params;
      if (
        !/^[a-zA-Z0-9_-]{6,64}$/.test(jobId) ||
        !/^[a-zA-Z0-9_-]{4,48}$/.test(packFileId)
      ) {
        res.status(400).json({ error: 'Invalid pack upload session.' });
        return;
      }
      const packRawDir = path.join(getJobDir(jobId), 'pack_raw');
      const manifestPath = path.join(packRawDir, 'manifest.json');
      if (!fs.existsSync(manifestPath)) {
        res.status(404).json({ error: 'Pack upload manifest missing. Please try again.' });
        return;
      }
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Array<{
        packFileId: string;
        rawFilename: string;
      }>;
      const entry = manifest.find((m) => m.packFileId === packFileId);
      if (!entry) {
        res.status(404).json({ error: 'Pack clip session not found.' });
        return;
      }

      const buf = req.body;
      if (!Buffer.isBuffer(buf) || buf.length === 0) {
        res.status(400).json({ error: 'Empty chunk received.' });
        return;
      }
      const offset = Number(req.query.offset ?? req.headers['x-chunk-offset'] ?? 0);
      if (!Number.isFinite(offset) || offset < 0 || offset + buf.length > MAX_UPLOAD_BYTES) {
        res.status(400).json({ error: 'Invalid upload chunk offset or file too large.' });
        return;
      }

      const targetPath = path.join(packRawDir, entry.rawFilename);
      const fd = fs.openSync(targetPath, fs.existsSync(targetPath) ? 'r+' : 'w');
      try {
        fs.writeSync(fd, buf, 0, buf.length, offset);
      } finally {
        fs.closeSync(fd);
      }

      res.json({ ok: true, receivedBytes: offset + buf.length });
    },
  );

  app.post('/api/jobs/:jobId/pack/process', async (req, res) => {
    const job = loadJob(req.params.jobId);
    if (!job || job.config.mode !== 'music_montage') {
      res.status(404).json({ error: 'Music montage job not found.' });
      return;
    }

    const workDir = getJobDir(job.id);
    const packRawDir = path.join(workDir, 'pack_raw');
    const manifestPath = path.join(packRawDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      res.status(400).json({ error: 'No uploaded pack videos waiting to be scanned.' });
      return;
    }

    const sensitivity = normalizeSceneSensitivity(
      req.body?.sensitivity ?? job.config.sceneSensitivity,
    );
    const requestedIds = Array.isArray(req.body?.packFileIds)
      ? new Set(req.body.packFileIds.filter((x: unknown): x is string => typeof x === 'string'))
      : null;

    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Array<{
        packFileId: string;
        originalFilename: string;
        rawFilename: string;
      }>;
      const toProcess = requestedIds
        ? manifest.filter((m) => requestedIds.has(m.packFileId))
        : manifest;

      const rawItems: RawPackUploadItem[] = toProcess
        .map((m) => ({
          packFileId: m.packFileId,
          originalFilename: m.originalFilename,
          rawPath: path.join(packRawDir, m.rawFilename),
        }))
        .filter((item) => fs.existsSync(item.rawPath) && fs.statSync(item.rawPath).size > 0);

      if (rawItems.length === 0) {
        res.status(400).json({ error: 'Uploaded clips were empty or missing.' });
        return;
      }

      const existing = job.montageCandidates || [];
      const addedClips = await processUploadedPackVideos({
        jobId: job.id,
        stockDir: getStockDir(job.id),
        uploadedFiles: rawItems,
        sensitivity,
        existingCandidates: existing,
      });

      const remainingManifest = requestedIds
        ? manifest.filter((m) => !requestedIds.has(m.packFileId))
        : [];
      if (remainingManifest.length === 0) {
        fs.rmSync(packRawDir, { recursive: true, force: true });
      } else {
        fs.writeFileSync(manifestPath, JSON.stringify(remainingManifest), 'utf8');
      }

      const nextList = [...addedClips, ...existing];
      const updated = updateJob(job.id, {
        config: { ...job.config, sceneSensitivity: sensitivity },
        montageCandidates: nextList,
        stageLabel:
          addedClips.length > 0
            ? `Added ${addedClips.length} clip(s) from your uploaded pack`
            : 'No usable video scenes extracted from uploaded pack',
      });
      res.json({ job: updated, addedClips });
    } catch (err) {
      res.status(500).json({ error: toFriendlyErrorMessage(err) });
    }
  });

  app.put(
    '/api/uploads/:uploadId/chunk',
    express.raw({ type: 'application/octet-stream', limit: '8mb' }),
    (req, res) => {
      const { uploadId } = req.params;
      if (!/^[a-zA-Z0-9_-]{6,64}$/.test(uploadId)) {
        res.status(400).json({ error: 'Invalid upload session.' });
        return;
      }
      const dir = getJobDir(uploadId);
      const metaPath = path.join(dir, 'upload.meta.json');
      if (!fs.existsSync(metaPath)) {
        res.status(404).json({ error: 'Upload session expired. Please try uploading again.' });
        return;
      }

      const buf = req.body;
      if (!Buffer.isBuffer(buf) || buf.length === 0) {
        res.status(400).json({ error: 'Empty chunk received.' });
        return;
      }

      const offset = Number(req.query.offset ?? req.headers['x-chunk-offset'] ?? 0);
      if (!Number.isFinite(offset) || offset < 0 || offset + buf.length > MAX_UPLOAD_BYTES) {
        res.status(400).json({ error: 'Invalid upload chunk offset or file too large.' });
        return;
      }

      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
        sourceFilename: string;
      };

      const targetPath = path.join(dir, meta.sourceFilename);
      const fd = fs.openSync(targetPath, fs.existsSync(targetPath) ? 'r+' : 'w');
      try {
        fs.writeSync(fd, buf, 0, buf.length, offset);
      } finally {
        fs.closeSync(fd);
      }

      res.json({ ok: true, receivedBytes: offset + buf.length });
    },
  );

  app.post('/api/uploads/:uploadId/complete', (req, res) => {
    const { uploadId } = req.params;
    if (!/^[a-zA-Z0-9_-]{6,64}$/.test(uploadId)) {
      res.status(400).json({ error: 'Invalid upload session.' });
      return;
    }
    const dir = getJobDir(uploadId);
    const metaPath = path.join(dir, 'upload.meta.json');
    if (!fs.existsSync(metaPath)) {
      res.status(404).json({ error: 'Upload session not found. Please upload again.' });
      return;
    }

    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
      originalFilename: string;
      sourceFilename: string;
      config: VideoJob['config'];
    };

    const sourcePath = path.join(dir, meta.sourceFilename);
    if (!fs.existsSync(sourcePath) || fs.statSync(sourcePath).size === 0) {
      res.status(400).json({ error: 'Uploaded video file is empty. Please try again.' });
      return;
    }

    fs.rmSync(metaPath, { force: true });

    const newJob: VideoJob = {
      id: uploadId,
      originalFilename: meta.originalFilename || 'clip.mp4',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      stage: 'queued',
      progress: 5,
      stageLabel:
        meta.config.mode === 'music_montage'
          ? 'Audio track uploaded. Starting beat analyzer'
          : 'Video uploaded. Starting studio pipeline',
      config: meta.config,
      sourceVideoUrl: `/api/jobs/${uploadId}/video/source`,
    };

    saveJob(newJob);
    res.status(202).json({ job: newJob });
    void runFullJobPipeline(uploadId);
  });

  app.post(
    '/api/jobs',
    (req, _res, next) => {
      (req as express.Request & { jobId?: string }).jobId = generateJobId();
      next();
    },
    upload.single('video'),
    (req, res) => {
      const jobId = (req as express.Request & { jobId?: string }).jobId!;
      if (!req.file) {
        res.status(400).json({ error: 'Please select a media file to edit.' });
        return;
      }

      const mode = normalizeJobMode(req.body?.mode);
      const allowedNiches = normalizeAllowedNiches(req.body?.allowedNiches);
      const platform = (req.body?.platform || 'tiktok') as PlatformTarget;
      const styleMode = (req.body?.styleMode || 'auto') as ContentStyleMode;
      const targetDurationSec = Math.min(
        90,
        Math.max(10, Number(req.body?.targetDurationSec) || 30),
      );
      const clipCount =
        mode === 'music_montage' ? 1 : Math.max(1, Math.min(5, Number(req.body?.clipCount) || 1));
      const aiModel = normalizeAiModel(req.body?.aiModel);
      const customPrompt =
        typeof req.body?.customPrompt === 'string' ? req.body.customPrompt.trim().slice(0, 400) : '';
      const preGenOptions = normalizePreGenEditOptions(req.body, mode);

      const newJob: VideoJob = {
        id: jobId,
        originalFilename: req.file.originalname || 'clip.mp4',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        stage: 'queued',
        progress: 5,
        stageLabel:
          mode === 'music_montage'
            ? 'Audio track uploaded. Starting beat analyzer'
            : 'Video uploaded. Starting studio pipeline',
        sourceVideoUrl: `/api/jobs/${jobId}/video/source`,
        config: {
          mode,
          platform,
          targetDurationSec,
          styleMode,
          customPrompt,
          clipCount,
          aiModel,
          ...preGenOptions,
          ...(allowedNiches ? { allowedNiches } : {}),
        },
      };

      saveJob(newJob);
      res.status(202).json({ job: newJob });

      void runFullJobPipeline(jobId);
    },
  );

  app.post('/api/jobs/:jobId/retry', (req, res) => {
    const job = loadJob(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Edit job not found.' });
      return;
    }
    const jobDir = getJobDir(job.id);
    if (!findSourcePath(jobDir)) {
      res.status(404).json({ error: 'Original uploaded media is no longer on disk.' });
      return;
    }
    const nextConfig = req.body?.aiModel
      ? { ...job.config, aiModel: normalizeAiModel(req.body.aiModel) }
      : job.config;
    const reset = updateJob(job.id, {
      config: nextConfig,
      stage: 'queued',
      progress: 5,
      stageLabel: 'Retrying studio pipeline',
      errorMessage: undefined,
    });
    res.status(202).json({ job: reset });
    void runFullJobPipeline(job.id);
  });

  app.post('/api/jobs/:jobId/search-stock', async (req, res) => {
    const job = loadJob(req.params.jobId);
    if (!job || job.config.mode !== 'music_montage') {
      res.status(404).json({ error: 'Music montage job not found.' });
      return;
    }

    const rawSource = req.body?.source;
    const sourceFilter: 'all' | StockProvider =
      rawSource === 'pixabay' ||
      rawSource === 'coverr' ||
      rawSource === 'nasa' ||
      rawSource === 'internet_archive'
        ? rawSource
        : 'all';

    if (sourceFilter === 'pixabay' && !isPixabayConfigured()) {
      res.status(400).json({
        error: 'Pixabay API key is missing. Add PIXABAY_API_KEY in Settings > Secrets.',
      });
      return;
    }
    if (sourceFilter === 'coverr' && !isCoverrConfigured()) {
      res.status(400).json({
        error: 'Coverr API key is missing. Add COVERR_API_KEY in Settings > Secrets.',
      });
      return;
    }

    const query = typeof req.body?.query === 'string' ? req.body.query.trim().slice(0, 60) : '';
    if (query.length < 2) {
      res.status(400).json({ error: 'Enter at least 2 characters to search stock clips.' });
      return;
    }
    const rawType = req.body?.videoType;
    const videoType: 'all' | 'film' | 'animation' =
      rawType === 'film' || rawType === 'animation' ? rawType : 'all';

    try {
      const existing = job.montageCandidates || [];
      const preferredOrientation: 'vertical' | 'horizontal' | 'all' =
        job.config.platform === 'landscape'
          ? 'horizontal'
          : job.config.platform === 'square'
            ? 'all'
            : 'vertical';

      const addedClips = await fetchAndCacheMultiSourceMontageClips({
        jobId: job.id,
        stockDir: getStockDir(job.id),
        queries: [{ query, videoType, niche: query }],
        preferredOrientation,
        sourceFilter,
        useExactQueriesOnly: true,
        maxClips: 8,
        existingClips: existing,
      });

      const nextList = [...addedClips, ...existing];
      const updated = updateJob(job.id, {
        montageCandidates: nextList,
        stageLabel:
          addedClips.length > 0
            ? `Added ${addedClips.length} clips for "${query}"`
            : `No new clips found for "${query}"`,
      });
      res.json({ job: updated, addedClips });
    } catch (err) {
      res.status(502).json({ error: toFriendlyErrorMessage(err) });
    }
  });

  app.get('/api/jobs/:jobId/stock/:clipId', (req, res) => {
    const { jobId, clipId } = req.params;
    const safeClipId = clipId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeClipId) {
      res.status(400).json({ error: 'Invalid stock clip ID.' });
      return;
    }
    const filePath = path.join(getStockDir(jobId), `${safeClipId}.mp4`);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Stock clip not found on disk.' });
      return;
    }
    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');

    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      if (Number.isNaN(start) || start >= fileSize || end >= fileSize || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      res.setHeader('Content-Length', end - start + 1);
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', fileSize);
    fs.createReadStream(filePath).pipe(res);
  });

  app.post('/api/jobs/:jobId/compile-clips', (req, res) => {
    const job = loadJob(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Edit job not found.' });
      return;
    }
    const jobDir = getJobDir(job.id);
    if (!findSourcePath(jobDir)) {
      res.status(404).json({ error: 'Original uploaded media is no longer on disk.' });
      return;
    }

    const candidateIds = Array.isArray(req.body?.candidateIds)
      ? req.body.candidateIds.filter((id: unknown): id is string => typeof id === 'string')
      : [];

    if (job.config.mode === 'music_montage') {
      const available = job.montageCandidates || [];
      const selectedClips = available.filter((c) => candidateIds.includes(c.id));
      if (selectedClips.length === 0) {
        res.status(400).json({ error: 'Select at least one stock clip to compile the montage.' });
        return;
      }
      const nextAudioStart =
        typeof req.body?.audioStartSec === 'number' && Number.isFinite(req.body.audioStartSec)
          ? Math.max(0, req.body.audioStartSec)
          : job.config.audioStartSec;
      const preGenOptions = normalizePreGenEditOptions(req.body, 'music_montage', job.config);
      const nextConfig = {
        ...job.config,
        ...preGenOptions,
        ...(req.body?.aiModel ? { aiModel: normalizeAiModel(req.body.aiModel) } : {}),
        ...(nextAudioStart !== undefined ? { audioStartSec: nextAudioStart } : {}),
      };
      const updated = updateJob(job.id, {
        config: nextConfig,
        stage: 'directing',
        progress: 60,
        stageLabel:
          nextConfig.beatSyncPace === 'every_beat'
            ? `Syncing ${selectedClips.length} clips to every beat`
            : nextConfig.beatSyncPace === 'drops_only'
              ? `Syncing ${selectedClips.length} clips to drops and bars`
              : `Syncing ${selectedClips.length} clips to beat drops`,
        errorMessage: undefined,
      });
      res.status(202).json({ job: updated });
      void runSelectedMontageCompile(job.id, selectedClips);
      return;
    }

    if (!job.discoveredCandidates || job.discoveredCandidates.length === 0) {
      res.status(400).json({ error: 'No discovered clip candidates found for this job.' });
      return;
    }

    const selectedCandidates = job.discoveredCandidates.filter((c) => candidateIds.includes(c.id));
    if (selectedCandidates.length === 0) {
      res.status(400).json({ error: 'Select at least one clip to edit.' });
      return;
    }

    const preGenOptions = normalizePreGenEditOptions(req.body, 'video_edit', job.config);
    const nextConfig = {
      ...job.config,
      ...preGenOptions,
      ...(req.body?.aiModel ? { aiModel: normalizeAiModel(req.body.aiModel) } : {}),
    };

    const updated = updateJob(job.id, {
      config: nextConfig,
      stage: 'directing',
      progress: 60,
      stageLabel:
        selectedCandidates.length > 1
          ? `Directing ${selectedCandidates.length} selected clips`
          : 'Directing selected clip',
      errorMessage: undefined,
    });

    res.status(202).json({ job: updated });
    void runSelectedClipsCompile(job.id, selectedCandidates);
  });

  app.post('/api/jobs/:jobId/select-clip', (req, res) => {
    const job = loadJob(req.params.jobId);
    if (!job || !job.clips) {
      res.status(404).json({ error: 'Edit job or clips not found.' });
      return;
    }
    const clipId = typeof req.body?.clipId === 'string' ? req.body.clipId : '';
    const chosen = job.clips.find((c) => c.id === clipId);
    if (!chosen) {
      res.status(404).json({ error: 'Selected clip candidate not found.' });
      return;
    }
    const updated = updateJob(job.id, {
      activeClipId: chosen.id,
      editScript: chosen.editScript,
      draftVideoUrl: chosen.draftVideoUrl,
      hdVideoUrl: chosen.hdVideoUrl,
    });
    res.json({ job: updated });
  });

  app.post('/api/jobs/:jobId/rerender', (req, res) => {
    const job = loadJob(req.params.jobId);
    if (!job || !job.editScript) {
      res.status(404).json({ error: 'Edit job or script not found.' });
      return;
    }

    const patch = req.body as Partial<EditScript> & { clipId?: string };
    const clipId = patch.clipId || job.activeClipId || 'clip_1';
    const baseScript = job.clips?.find((c) => c.id === clipId)?.editScript || job.editScript;

    const updatedScript: EditScript = {
      ...baseScript,
      hookTitle: typeof patch.hookTitle === 'string' ? patch.hookTitle.slice(0, 70) : baseScript.hookTitle,
      captionStyle: patch.captionStyle || baseScript.captionStyle,
      captionFont: patch.captionFont || baseScript.captionFont || 'liberation_sans',
      cropFocus: patch.cropFocus || baseScript.cropFocus,
      colorPreset: patch.colorPreset || baseScript.colorPreset,
      filmLook: patch.filmLook || baseScript.filmLook || 'clean',
      editIntensity: patch.editIntensity || baseScript.editIntensity,
      showProgressBar:
        typeof patch.showProgressBar === 'boolean'
          ? patch.showProgressBar
          : baseScript.showProgressBar ?? true,
      motionGraphicsEnabled:
        typeof patch.motionGraphicsEnabled === 'boolean'
          ? patch.motionGraphicsEnabled
          : baseScript.motionGraphicsEnabled ?? true,
      audioNormalize:
        typeof patch.audioNormalize === 'boolean' ? patch.audioNormalize : baseScript.audioNormalize,
      sfxEnabled: typeof patch.sfxEnabled === 'boolean' ? patch.sfxEnabled : baseScript.sfxEnabled,
      segments:
        Array.isArray(patch.segments) && patch.segments.length > 0
          ? patch.segments.map((seg, idx) => {
              const orig = baseScript.segments[idx];
              return {
                ...seg,
                sourceClipId: seg.sourceClipId || orig?.sourceClipId,
                velocityCurve: seg.velocityCurve || orig?.velocityCurve,
                flashIn: typeof seg.flashIn === 'boolean' ? seg.flashIn : orig?.flashIn,
              };
            })
          : baseScript.segments,
      captions: Array.isArray(patch.captions) ? patch.captions : baseScript.captions,
      motionGraphics: Array.isArray(patch.motionGraphics)
        ? patch.motionGraphics.slice(0, 6)
        : baseScript.motionGraphics || [],
    };

    const patched = patchActiveClipScript(job, clipId, updatedScript);
    const saved = updateJob(job.id, {
      activeClipId: clipId,
      clips: patched.clips,
      editScript: patched.editScript,
    });
    res.status(202).json({ job: saved });
    void runRenderOnly(job.id, 'draft', clipId);
  });

  app.post('/api/jobs/:jobId/tweak', async (req, res) => {
    const job = loadJob(req.params.jobId);
    if (!job || !job.editScript || !job.mediaInfo) {
      res.status(404).json({ error: 'Edit job not found.' });
      return;
    }

    const instruction =
      typeof req.body?.instruction === 'string' ? req.body.instruction.trim().slice(0, 300) : '';
    if (!instruction) {
      res.status(400).json({ error: 'Enter a short instruction describing the change you want.' });
      return;
    }

    const clipId =
      typeof req.body?.clipId === 'string' && req.body.clipId
        ? req.body.clipId
        : job.activeClipId || 'clip_1';
    const currentScript =
      job.clips?.find((c) => c.id === clipId)?.editScript || job.editScript;

    res.status(202).json({
      job: updateJob(job.id, {
        stage: 'directing',
        progress: 40,
        stageLabel: 'Updating Edit Script with AI Editor',
      }),
    });

    const requestedModel = req.body?.aiModel ? normalizeAiModel(req.body.aiModel) : undefined;
    const effectiveConfig = requestedModel ? { ...job.config, aiModel: requestedModel } : job.config;

    try {
      const updatedScript = await tweakEditScriptWithAi({
        currentScript,
        mediaInfo: job.mediaInfo,
        transcript: job.transcript || [],
        config: effectiveConfig,
        instruction,
        onWaiting: (waitSec) => {
          updateJob(job.id, {
            stage: 'directing',
            progress: 40,
            stageLabel: `Rate limit reached. Auto-retrying in ${waitSec}s`,
          });
        },
      });
      const freshJob = loadJob(job.id) || job;
      const patched = patchActiveClipScript(freshJob, clipId, updatedScript);
      updateJob(job.id, {
        activeClipId: clipId,
        clips: patched.clips,
        editScript: patched.editScript,
      });
      await runRenderOnly(job.id, 'draft', clipId);
    } catch (err) {
      console.error(`[job ${job.id}] tweak error:`, err);
      updateJob(job.id, {
        stage: 'error',
        progress: 0,
        stageLabel: 'Unable to apply tweak',
        errorMessage: toFriendlyErrorMessage(err),
      });
    }
  });

  app.post('/api/jobs/:jobId/export', (req, res) => {
    const job = loadJob(req.params.jobId);
    if (!job || !job.editScript) {
      res.status(404).json({ error: 'Edit job not found.' });
      return;
    }
    const clipId =
      typeof req.body?.clipId === 'string' && req.body.clipId
        ? req.body.clipId
        : job.activeClipId || 'clip_1';

    res.status(202).json({
      job: updateJob(job.id, {
        stage: 'exporting_hd',
        progress: 25,
        stageLabel: 'Starting 1080p HD export',
      }),
    });
    void runRenderOnly(job.id, 'hd', clipId);
  });

  app.delete('/api/jobs/:jobId', (req, res) => {
    deleteJob(req.params.jobId);
    res.json({ ok: true });
  });

  app.get('/api/jobs/:jobId/video/:kind', (req, res) => {
    const { jobId, kind } = req.params;
    const job = loadJob(jobId);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }

    const jobDir = getJobDir(jobId);
    let filePath: string | null = null;
    if (kind === 'source') {
      filePath = findSourcePath(jobDir);
    } else {
      const clipId = typeof req.query.clipId === 'string' ? req.query.clipId : undefined;
      const quality = kind === 'hd' ? 'hd' : 'draft';
      const candidatePath = path.join(jobDir, getClipFilename(quality, clipId));
      const fallbackPath = path.join(jobDir, quality === 'hd' ? 'export_hd.mp4' : 'draft.mp4');
      filePath = fs.existsSync(candidatePath) ? candidatePath : fallbackPath;
    }

    if (!filePath || !fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Video file is not ready yet.' });
      return;
    }

    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    const isDownload = req.query.download === '1';

    const ext = path.extname(filePath).toLowerCase();
    const mimeType =
      ext === '.webm'
        ? 'video/webm'
        : ext === '.mov'
          ? 'video/quicktime'
          : 'video/mp4';

    res.setHeader('Content-Type', mimeType);
    res.setHeader('Accept-Ranges', 'bytes');

    if (isDownload) {
      const base = path.parse(job.originalFilename || 'edit').name.replace(/[^a-zA-Z0-9_-]/g, '_');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${base}_${job.config.platform}_${kind}.mp4"`,
      );
    }

    if (req.method === 'HEAD') {
      res.setHeader('Content-Length', fileSize);
      res.status(200).end();
      return;
    }

    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      if (Number.isNaN(start) || start >= fileSize || end >= fileSize || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
        return;
      }
      const chunkSize = end - start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      res.setHeader('Content-Length', chunkSize);
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', fileSize);
    fs.createReadStream(filePath).pipe(res);
  });

  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'Video exceeds the 500 MB limit. Try trimming or compressing first.' });
        return;
      }
      res.status(400).json({ error: 'Video upload failed. Please try selecting the file again.' });
      return;
    }
    next(err);
  });

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (IS_PROD) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.use(vite.middlewares);
    app.use('*', async (req, res, next) => {
      try {
        const template = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
        const html = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
      } catch (e) {
        next(e);
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CutCraft Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

void main();
