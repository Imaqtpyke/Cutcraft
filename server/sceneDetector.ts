import fs from 'fs';
import path from 'path';
import type { MontageClipCandidate, SceneSensitivity } from '../src/types/editor.ts';
import { inspectMedia, runProcess } from './mediaPipeline.ts';

export interface DetectedSceneInterval {
  startSec: number;
  endSec: number;
  durationSec: number;
}

const MAX_PACK_SCENES_BUDGET = 48;
const MIN_SCENE_DURATION_SEC = 0.85;
const PACK_CONCURRENCY = 2;

function getSceneThreshold(sensitivity: SceneSensitivity): number {
  switch (sensitivity) {
    case 'subtle':
      return 0.28;
    case 'strict':
      return 0.5;
    case 'standard':
    default:
      return 0.38;
  }
}

function sanitizeBaseName(filename: string): string {
  const base = path.basename(filename || 'clip', path.extname(filename || ''));
  const clean = base.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (clean || 'User Clip').slice(0, 42);
}

export async function detectVideoScenes(
  videoPath: string,
  durationSec: number,
  sensitivity: SceneSensitivity = 'standard',
): Promise<DetectedSceneInterval[]> {
  if (sensitivity === 'off' || durationSec < 1.8) {
    return [
      {
        startSec: 0,
        endSec: Math.round(durationSec * 100) / 100,
        durationSec: Math.round(durationSec * 100) / 100,
      },
    ];
  }

  const threshold = getSceneThreshold(sensitivity);
  let cutTimes: number[] = [];

  try {
    const { stderr } = await runProcess('ffmpeg', [
      '-threads',
      '1',
      '-i',
      videoPath,
      '-filter:v',
      `scale=320:-2,select='gt(scene,${threshold.toFixed(2)})',showinfo`,
      '-an',
      '-f',
      'null',
      '-',
    ]);

    const matches = stderr.matchAll(/pts_time:([0-9]+(?:\.[0-9]+)?)/g);
    const seen = new Set<number>();
    for (const m of matches) {
      const t = Number(m[1]);
      if (Number.isFinite(t) && t >= MIN_SCENE_DURATION_SEC && t <= durationSec - MIN_SCENE_DURATION_SEC) {
        const rounded = Math.round(t * 100) / 100;
        if (!seen.has(rounded)) {
          seen.add(rounded);
          cutTimes.push(rounded);
        }
      }
    }
    cutTimes.sort((a, b) => a - b);
  } catch (err) {
    console.warn('[sceneDetector] FFmpeg scene scan fallback to whole clip:', err instanceof Error ? err.message : err);
    cutTimes = [];
  }

  // Merge cut timestamps too close together (< MIN_SCENE_DURATION_SEC)
  const filteredCuts: number[] = [];
  let lastBoundary = 0;
  for (const t of cutTimes) {
    if (t - lastBoundary >= MIN_SCENE_DURATION_SEC && durationSec - t >= MIN_SCENE_DURATION_SEC) {
      filteredCuts.push(t);
      lastBoundary = t;
    }
  }

  const boundaries = [0, ...filteredCuts, Math.round(durationSec * 100) / 100];
  const intervals: DetectedSceneInterval[] = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const startSec = boundaries[i];
    const endSec = boundaries[i + 1];
    const dur = Math.round((endSec - startSec) * 100) / 100;
    if (dur >= MIN_SCENE_DURATION_SEC) {
      intervals.push({ startSec, endSec, durationSec: dur });
    }
  }

  if (intervals.length === 0) {
    return [
      {
        startSec: 0,
        endSec: Math.round(durationSec * 100) / 100,
        durationSec: Math.round(durationSec * 100) / 100,
      },
    ];
  }

  return intervals;
}

function selectRepresentativeScenes(
  scenes: DetectedSceneInterval[],
  maxScenes: number,
): DetectedSceneInterval[] {
  if (scenes.length <= maxScenes) return scenes;
  // Prefer scenes >= 1.2s when available, spaced evenly across the clip timeline
  const solid = scenes.filter((s) => s.durationSec >= 1.2);
  const pool = solid.length >= maxScenes ? solid : scenes;
  const picked: DetectedSceneInterval[] = [];
  const step = pool.length / maxScenes;
  for (let i = 0; i < maxScenes; i++) {
    const idx = Math.min(pool.length - 1, Math.floor(i * step));
    if (!picked.includes(pool[idx])) {
      picked.push(pool[idx]);
    }
  }
  return picked;
}

async function extractCleanSceneMp4(params: {
  sourcePath: string;
  outPath: string;
  startSec: number;
  durationSec: number;
  isWholeClip: boolean;
  sourceWidth: number;
  sourceHeight: number;
}): Promise<{ width: number; height: number; durationSec: number }> {
  const { sourcePath, outPath, startSec, durationSec, isWholeClip, sourceWidth, sourceHeight } = params;
  const maxDim = 1280;
  const needsDownscale = Math.max(sourceWidth, sourceHeight) > maxDim;
  const scaleExpr = needsDownscale
    ? sourceWidth >= sourceHeight
      ? `scale=${maxDim}:-2`
      : `scale=-2:${maxDim}`
    : 'scale=trunc(iw/2)*2:trunc(ih/2)*2';

  const clippedDur = isWholeClip
    ? Math.min(60, durationSec)
    : Math.min(18, Math.max(0.85, durationSec));

  await runProcess('ffmpeg', [
    '-y',
    '-threads',
    '1',
    ...(startSec > 0.02 ? ['-ss', startSec.toFixed(3)] : []),
    '-t',
    clippedDur.toFixed(3),
    '-i',
    sourcePath,
    '-vf',
    `${scaleExpr},fps=30,format=yuv420p`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '21',
    '-an',
    '-movflags',
    '+faststart',
    outPath,
  ]);

  const info = await inspectMedia(outPath);
  return {
    width: info.width,
    height: info.height,
    durationSec: info.durationSec,
  };
}

export interface RawPackUploadItem {
  packFileId: string;
  rawPath: string;
  originalFilename: string;
}

export async function processUploadedPackVideos(params: {
  jobId: string;
  stockDir: string;
  uploadedFiles: RawPackUploadItem[];
  sensitivity: SceneSensitivity;
  existingCandidates?: MontageClipCandidate[];
  onProgress?: (completedFiles: number, totalFiles: number, detail: string) => void;
}): Promise<MontageClipCandidate[]> {
  const {
    jobId,
    stockDir,
    uploadedFiles,
    sensitivity,
    existingCandidates = [],
    onProgress,
  } = params;

  if (uploadedFiles.length === 0) return [];
  fs.mkdirSync(stockDir, { recursive: true });

  const existingPackCount = existingCandidates.filter((c) => c.provider === 'user_pack').length;
  const remainingBudget = Math.max(uploadedFiles.length, MAX_PACK_SCENES_BUDGET - existingPackCount);
  const perFileSceneCap =
    uploadedFiles.length <= 2
      ? Math.min(24, remainingBudget)
      : Math.max(1, Math.floor(remainingBudget / uploadedFiles.length));

  const perFileResults: MontageClipCandidate[][] = Array.from(
    { length: uploadedFiles.length },
    () => [],
  );

  let nextIdx = 0;
  let completedFiles = 0;

  const worker = async () => {
    while (nextIdx < uploadedFiles.length) {
      const idx = nextIdx++;
      const item = uploadedFiles[idx];
      const baseTitle = sanitizeBaseName(item.originalFilename);

      onProgress?.(
        completedFiles,
        uploadedFiles.length,
        `Scanning scenes in ${baseTitle} (${idx + 1}/${uploadedFiles.length})`,
      );

      try {
        if (!fs.existsSync(item.rawPath) || fs.statSync(item.rawPath).size === 0) {
          continue;
        }
        const media = await inspectMedia(item.rawPath);
        const rawScenes = await detectVideoScenes(item.rawPath, media.durationSec, sensitivity);
        const chosenScenes = selectRepresentativeScenes(rawScenes, perFileSceneCap);
        const isSplit = chosenScenes.length > 1;

        for (let sIdx = 0; sIdx < chosenScenes.length; sIdx++) {
          const sc = chosenScenes[sIdx];
          const clipId = `pack_${item.packFileId}_s${sIdx + 1}`.replace(/[^a-zA-Z0-9_-]/g, '');
          const localFilename = `${clipId}.mp4`;
          const outPath = path.join(stockDir, localFilename);

          try {
            const outInfo = await extractCleanSceneMp4({
              sourcePath: item.rawPath,
              outPath,
              startSec: sc.startSec,
              durationSec: sc.durationSec,
              isWholeClip: !isSplit,
              sourceWidth: media.width,
              sourceHeight: media.height,
            });

            perFileResults[idx].push({
              id: clipId,
              provider: 'user_pack',
              externalId: item.packFileId,
              query: baseTitle,
              tags: isSplit
                ? `${baseTitle}, scene ${sIdx + 1}/${chosenScenes.length}, ${sc.startSec.toFixed(1)}s-${sc.endSec.toFixed(1)}s`
                : `${baseTitle}, uploaded clip`,
              pageUrl: '',
              durationSec: outInfo.durationSec,
              width: outInfo.width,
              height: outInfo.height,
              previewUrl: `/api/jobs/${jobId}/stock/${clipId}`,
              localFilename,
              matchedNiche: isSplit ? 'Scene Split' : 'My Pack',
            });
          } catch (err) {
            console.warn(
              `[sceneDetector] Failed extracting scene ${sIdx + 1} from ${item.originalFilename}:`,
              err instanceof Error ? err.message : err,
            );
          }
        }
      } catch (err) {
        console.warn(
          `[sceneDetector] Failed inspecting pack video ${item.originalFilename}:`,
          err instanceof Error ? err.message : err,
        );
      } finally {
        try {
          fs.rmSync(item.rawPath, { force: true });
        } catch {
          // Ignore temp file cleanup failure
        }
        completedFiles += 1;
        onProgress?.(
          completedFiles,
          uploadedFiles.length,
          `Processed ${completedFiles}/${uploadedFiles.length} pack videos`,
        );
      }
    }
  };

  const workerCount = Math.min(PACK_CONCURRENCY, uploadedFiles.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return perFileResults.flat();
}
