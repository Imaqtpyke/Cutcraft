import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import type {
  CaptionFont,
  CaptionPhrase,
  ColorGradePreset,
  CropFocusMode,
  CutSegment,
  EditScript,
  FilmLook,
  MediaInfo,
  MontageClipCandidate,
  MotionGraphicItem,
  SilenceInterval,
  TransitionType,
  WordTiming,
} from '../src/types/editor.ts';

export function runProcess(bin: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        const tail = stderr.slice(-1500);
        reject(new Error(`${bin} exited with code ${code}: ${tail}`));
      }
    });
  });
}

function parseFrameRate(rateStr?: string): number {
  if (!rateStr) return 30;
  const parts = rateStr.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (den > 0 && Number.isFinite(num / den) && num / den > 0) {
      return Math.min(120, Math.max(10, Math.round((num / den) * 100) / 100));
    }
  }
  const direct = Number(rateStr);
  return Number.isFinite(direct) && direct > 0 ? direct : 30;
}

export async function inspectMedia(inputPath: string): Promise<MediaInfo> {
  const { stdout } = await runProcess('ffprobe', [
    '-v',
    'quiet',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    inputPath,
  ]);

  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      r_frame_rate?: string;
      duration?: string;
      tags?: { rotate?: string };
      side_data_list?: Array<{ rotation?: number }>;
    }>;
  };

  const videoStream = parsed.streams?.find((s) => s.codec_type === 'video');
  if (!videoStream) {
    throw new Error('No video stream found in the uploaded file.');
  }
  const audioStream = parsed.streams?.find((s) => s.codec_type === 'audio');

  let rotation = 0;
  if (videoStream.tags?.rotate) {
    rotation = Number(videoStream.tags.rotate) || 0;
  } else if (videoStream.side_data_list) {
    const rotData = videoStream.side_data_list.find((sd) => typeof sd.rotation === 'number');
    if (rotData && typeof rotData.rotation === 'number') {
      rotation = rotData.rotation;
    }
  }

  const rawWidth = videoStream.width || 1080;
  const rawHeight = videoStream.height || 1920;
  const normalizedRot = ((rotation % 360) + 360) % 360;
  const swapped = normalizedRot === 90 || normalizedRot === 270;

  const durationSec = Math.max(
    0.5,
    Number(parsed.format?.duration || videoStream.duration || 10) || 10,
  );

  return {
    width: swapped ? rawHeight : rawWidth,
    height: swapped ? rawWidth : rawHeight,
    durationSec: Math.round(durationSec * 100) / 100,
    fps: parseFrameRate(videoStream.avg_frame_rate || videoStream.r_frame_rate),
    hasAudio: Boolean(audioStream),
    rotation: normalizedRot,
  };
}

export async function prepareAnalysisAssets(
  inputPath: string,
  workDir: string,
  mediaInfo: MediaInfo,
): Promise<{
  proxyPath: string;
  audioPath: string | null;
  silenceIntervals: SilenceInterval[];
}> {
  const proxyPath = path.join(workDir, 'analysis_proxy.mp4');
  const audioPath = mediaInfo.hasAudio ? path.join(workDir, 'analysis_audio.mp3') : null;

  // Build token-efficient proxy (keeps compact file size even on 10-20 minute videos)
  const scaleExpr =
    mediaInfo.width >= mediaInfo.height ? 'scale=426:-2' : 'scale=-2:426';
  const proxyFps =
    mediaInfo.durationSec > 180 ? 1 : mediaInfo.durationSec > 25 ? 2 : 3;

  const proxyPromise = runProcess('ffmpeg', [
    '-y',
    '-threads',
    '1',
    '-i',
    inputPath,
    '-vf',
    `${scaleExpr},fps=${proxyFps},format=yuv420p`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    mediaInfo.durationSec > 180 ? '33' : '30',
    ...(mediaInfo.hasAudio ? ['-c:a', 'aac', '-b:a', '40k', '-ac', '1'] : ['-an']),
    '-movflags',
    '+faststart',
    proxyPath,
  ]);

  const audioPromise = audioPath
    ? runProcess('ffmpeg', [
        '-y',
        '-threads',
        '1',
        '-i',
        inputPath,
        '-vn',
        '-ar',
        '16000',
        '-ac',
        '1',
        '-b:a',
        '48k',
        audioPath,
      ])
    : Promise.resolve(null);

  await Promise.all([proxyPromise, audioPromise]);

  let silenceIntervals: SilenceInterval[] = [];
  if (audioPath) {
    try {
      const { stderr } = await runProcess('ffmpeg', [
        '-i',
        audioPath,
        '-af',
        'silencedetect=noise=-32dB:d=0.35',
        '-f',
        'null',
        '-',
      ]);
      silenceIntervals = parseSilenceDetect(stderr);
    } catch {
      silenceIntervals = [];
    }
  }

  return { proxyPath, audioPath, silenceIntervals };
}

export async function extractKeyframesForFallback(
  proxyPath: string,
  workDir: string,
  durationSec: number,
  frameCount = 6,
): Promise<string[]> {
  const framesDir = path.join(workDir, 'fallback_frames');
  fs.mkdirSync(framesDir, { recursive: true });
  const fpsVal = Math.max(0.08, Math.min(2, frameCount / Math.max(1, durationSec)));
  await runProcess('ffmpeg', [
    '-y',
    '-i',
    proxyPath,
    '-vf',
    `fps=${fpsVal.toFixed(4)},scale=360:-2`,
    '-frames:v',
    String(frameCount),
    '-q:v',
    '5',
    path.join(framesDir, 'frame_%02d.jpg'),
  ]);
  return fs
    .readdirSync(framesDir)
    .filter((f) => f.endsWith('.jpg'))
    .sort()
    .map((f) => path.join(framesDir, f));
}

export function parseSilenceDetect(stderr: string): SilenceInterval[] {
  const intervals: SilenceInterval[] = [];
  let currentStart: number | null = null;
  for (const line of stderr.split('\n')) {
    const startMatch = line.match(/silence_start:\s*([0-9.]+)/);
    if (startMatch) {
      currentStart = Number(startMatch[1]);
    }
    const endMatch = line.match(/silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/);
    if (endMatch && currentStart !== null) {
      intervals.push({
        startSec: Math.round(currentStart * 100) / 100,
        endSec: Math.round(Number(endMatch[1]) * 100) / 100,
        durationSec: Math.round(Number(endMatch[2]) * 100) / 100,
      });
      currentStart = null;
    }
  }
  return intervals;
}

interface TimelineSegmentEntry {
  seg: CutSegment;
  srcStart: number;
  srcEnd: number;
  speed: number;
  rawDur: number;
  overlapIn: number;
  transitionType: TransitionType;
  timelineStartSec: number;
  timelineEndSec: number;
}

function computeTimeline(
  segments: CutSegment[],
  mediaInfo: MediaInfo,
): { entries: TimelineSegmentEntry[]; totalOutDuration: number } {
  const entries: TimelineSegmentEntry[] = [];
  let accDuration = 0;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const srcStart = Math.max(0, Math.min(mediaInfo.durationSec - 0.3, seg.startSec));
    const srcEnd = Math.max(srcStart + 0.3, Math.min(mediaInfo.durationSec, seg.endSec));
    // Clamp slow-mo safely for low-fps sources
    const minSpeed = mediaInfo.fps >= 24 ? 0.65 : 0.85;
    const speed = Math.min(1.5, Math.max(minSpeed, seg.speed || 1));
    const rawDurFloat = Math.max(0.5, (srcEnd - srcStart) / speed);
    const rawFrames = Math.max(15, Math.round(rawDurFloat * 30));
    const rawDur = rawFrames / 30;

    let overlapIn = 0;
    let transitionType: TransitionType = seg.transitionIn || 'cut';
    if (i > 0 && transitionType !== 'cut') {
      const prevDur = entries[i - 1].rawDur;
      if (prevDur >= 1.1 && rawDur >= 1.1) {
        const rawOverlap = Math.min(0.16, prevDur * 0.14, rawDur * 0.14);
        const overlapFrames = Math.round(rawOverlap * 30);
        overlapIn = overlapFrames / 30;
        if (overlapFrames < 3) {
          overlapIn = 0;
          transitionType = 'cut';
        }
      } else {
        transitionType = 'cut';
      }
    } else {
      transitionType = 'cut';
    }

    const timelineStartSec = Math.max(0, accDuration - overlapIn);
    const timelineEndSec = timelineStartSec + rawDur;
    accDuration = timelineEndSec;

    entries.push({
      seg,
      srcStart,
      srcEnd,
      speed,
      rawDur,
      overlapIn,
      transitionType,
      timelineStartSec,
      timelineEndSec,
    });
  }

  return { entries, totalOutDuration: Math.max(0.5, accDuration) };
}

function mapSourceTimeToTimeline(srcTime: number, entries: TimelineSegmentEntry[]): number | null {
  for (const entry of entries) {
    if (srcTime >= entry.srcStart - 0.05 && srcTime <= entry.srcEnd + 0.05) {
      const clamped = Math.max(entry.srcStart, Math.min(entry.srcEnd, srcTime));
      return entry.timelineStartSec + (clamped - entry.srcStart) / entry.speed;
    }
  }
  return null;
}

function remapCaptionsToEditedTimeline(
  editScript: EditScript,
  entries: TimelineSegmentEntry[],
): CaptionPhrase[] {
  const remapped: CaptionPhrase[] = [];
  for (const entry of entries) {
    for (const cap of editScript.captions) {
      const overlapStart = Math.max(entry.srcStart, cap.startSec);
      const overlapEnd = Math.min(entry.srcEnd, cap.endSec);
      if (overlapEnd - overlapStart > 0.04) {
        const phraseStart =
          Math.round((entry.timelineStartSec + (overlapStart - entry.srcStart) / entry.speed) * 100) /
          100;
        const phraseEnd =
          Math.round((entry.timelineStartSec + (overlapEnd - entry.srcStart) / entry.speed) * 100) /
          100;

        let remappedWords: WordTiming[] | undefined;
        if (cap.words && cap.words.length > 0) {
          const textMatchesWords =
            cap.words.map((w) => w.word).join(' ').trim().toLowerCase() ===
            cap.text.trim().toLowerCase();
          if (textMatchesWords) {
            const visibleWords: WordTiming[] = [];
            for (const w of cap.words) {
              const wStart = Math.max(entry.srcStart, w.startSec);
              const wEnd = Math.min(entry.srcEnd, w.endSec);
              if (wEnd - wStart > 0.03) {
                visibleWords.push({
                  word: w.word,
                  startSec:
                    Math.round(
                      (entry.timelineStartSec + (wStart - entry.srcStart) / entry.speed) * 100,
                    ) / 100,
                  endSec:
                    Math.round(
                      (entry.timelineStartSec + (wEnd - entry.srcStart) / entry.speed) * 100,
                    ) / 100,
                });
              }
            }
            if (visibleWords.length > 0) {
              remappedWords = visibleWords;
            }
          }
        }

        const displayText =
          remappedWords && remappedWords.length > 0
            ? remappedWords.map((w) => w.word).join(' ')
            : cap.text;

        remapped.push({
          id: `${cap.id}_${entry.seg.id}`,
          startSec: remappedWords ? remappedWords[0].startSec : phraseStart,
          endSec: remappedWords ? remappedWords[remappedWords.length - 1].endSec : phraseEnd,
          text: displayText,
          emphasisWord: cap.emphasisWord,
          words: remappedWords,
        });
      }
    }
  }
  return remapped;
}

export function scheduleNonOverlappingMotionGraphics(
  items: MotionGraphicItem[],
  hookTitle: string,
  motionGraphicsEnabled: boolean,
  totalOutDuration: number,
  maxItems = 5,
): MotionGraphicItem[] {
  if (!motionGraphicsEnabled) return [];
  const mapped = items
    .filter((mg) => mg.type !== 'hook_card' && mg.title.trim().length > 0)
    .map((mg) => {
      const minDur = mg.type === 'polarity_invert' ? 0.75 : 1.1;
      return {
        ...mg,
        startSec: Math.max(0.1, mg.startSec),
        endSec: Math.min(totalOutDuration - 0.1, Math.max(mg.startSec + minDur, mg.endSec)),
      };
    })
    .filter((mg) => mg.endSec - mg.startSec >= 0.7)
    .sort((a, b) => a.startSec - b.startSec);

  const scheduled: MotionGraphicItem[] = [];
  let busyUntil = hookTitle ? Math.min(2.75, totalOutDuration * 0.48) : 0;

  for (const item of mapped) {
    let startSec = item.startSec;
    let endSec = item.endSec;
    const minAllowedStart = busyUntil > 0 ? busyUntil + 0.15 : 0.1;
    if (startSec < minAllowedStart) {
      const dur = endSec - startSec;
      startSec = Math.round(minAllowedStart * 100) / 100;
      endSec = Math.min(totalOutDuration - 0.1, Math.round((startSec + dur) * 100) / 100);
    }
    const minVisible = item.type === 'polarity_invert' ? 0.7 : 0.9;
    if (endSec - startSec < minVisible) continue;
    if (scheduled.length >= maxItems) break;
    scheduled.push({ ...item, startSec, endSec });
    busyUntil = endSec;
  }
  return scheduled;
}

function remapMotionGraphicsToTimeline(
  editScript: EditScript,
  entries: TimelineSegmentEntry[],
  totalOutDuration: number,
): MotionGraphicItem[] {
  if (!editScript.motionGraphicsEnabled) return [];

  const mapped: MotionGraphicItem[] = [];
  for (const mg of editScript.motionGraphics || []) {
    const startT = mapSourceTimeToTimeline(mg.startSec, entries);
    const endT = mapSourceTimeToTimeline(mg.endSec, entries);
    if (startT === null && endT === null) continue;
    const s = Math.max(0.1, startT ?? 0.2);
    const defaultDur = mg.type === 'polarity_invert' ? 1.3 : 2.3;
    const e = Math.min(totalOutDuration - 0.1, Math.max(s + 1.0, endT ?? s + defaultDur));
    if (e - s >= 0.7) {
      mapped.push({
        ...mg,
        startSec: Math.round(s * 100) / 100,
        endSec: Math.round(e * 100) / 100,
      });
    }
  }

  return scheduleNonOverlappingMotionGraphics(
    mapped,
    editScript.hookTitle,
    editScript.motionGraphicsEnabled,
    totalOutDuration,
    5,
  );
}

function formatAssTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const totalCs = Math.round(clamped * 100);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function escapeAssText(text?: string | null): string {
  return String(text ?? '')
    .replace(/\\/g, '')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function resolveFontName(font: CaptionFont): string {
  if (font === 'jetbrains_mono') return 'JetBrains Mono';
  if (font === 'dejavu_sans') return 'DejaVu Sans';
  return 'Liberation Sans';
}

function assAccentBgr(accent?: 'amber' | 'cyan' | 'white'): string {
  if (accent === 'cyan') return '&H00D4B606&'; // #06B6D4 in BGR
  if (accent === 'white') return '&H00F8FAFC&';
  return '&H000B9EF5&'; // #F59E0B Amber in BGR
}

function roundedRectAssDraw(w: number, h: number, r: number): string {
  const rad = Math.min(r, Math.floor(w / 3), Math.floor(h / 3));
  return (
    `m ${rad} 0 ` +
    `l ${w - rad} 0 ` +
    `b ${w} 0 ${w} 0 ${w} ${rad} ` +
    `l ${w} ${h - rad} ` +
    `b ${w} ${h} ${w} ${h} ${w - rad} ${h} ` +
    `l ${rad} ${h} ` +
    `b 0 ${h} 0 ${h} 0 ${h - rad} ` +
    `l 0 ${rad} ` +
    `b 0 0 0 0 ${rad} 0`
  );
}

function chamferRectAssDraw(w: number, h: number, cut: number): string {
  const c = Math.min(cut, Math.floor(w / 4), Math.floor(h / 3));
  return `m ${c} 0 l ${w} 0 l ${w} ${h - c} l ${w - c} ${h} l 0 ${h} l 0 ${c}`;
}

function playTriangleAssDraw(size: number): string {
  const s = Math.max(10, size);
  const padX = Math.round(s * 0.22);
  const padY = Math.round(s * 0.16);
  return `m ${padX} ${padY} l ${s - padX} ${Math.round(s / 2)} l ${padX} ${s - padY}`;
}

function sparkStarAssDraw(size: number): string {
  const r = Math.max(8, Math.round(size / 2));
  const inner = Math.max(2, Math.round(r * 0.28));
  return (
    `m ${r} 0 ` +
    `b ${r} ${r - inner} ${r + inner} ${r} ${r * 2} ${r} ` +
    `b ${r + inner} ${r} ${r} ${r + inner} ${r} ${r * 2} ` +
    `b ${r} ${r + inner} ${r - inner} ${r} 0 ${r} ` +
    `b ${r - inner} ${r} ${r} ${r - inner} ${r} 0`
  );
}

function trendArrowAssDraw(size: number): string {
  const s = Math.max(14, size);
  const sw = Math.max(3, Math.round(s * 0.16));
  return (
    `m 0 ${Math.round(s * 0.78)} ` +
    `l ${Math.round(s * 0.36)} ${Math.round(s * 0.42)} ` +
    `l ${Math.round(s * 0.56)} ${Math.round(s * 0.6)} ` +
    `l ${Math.round(s * 0.85)} ${Math.round(s * 0.24)} ` +
    `l ${Math.round(s * 0.68)} ${Math.round(s * 0.18)} ` +
    `l ${s} ${Math.round(s * 0.08)} ` +
    `l ${Math.round(s * 0.94)} ${Math.round(s * 0.42)} ` +
    `l ${Math.round(s * 0.88)} ${Math.round(s * 0.32)} ` +
    `l ${Math.round(s * 0.56)} ${Math.round(s * 0.74)} ` +
    `l ${Math.round(s * 0.36)} ${Math.round(s * 0.56)} ` +
    `l ${sw} ${Math.round(s * 0.88)}`
  );
}

function cornerBracketAssDraw(len: number, thick: number, flipX: boolean, flipY: boolean): string {
  if (!flipX && !flipY) {
    return `m 0 0 l ${len} 0 l ${len} ${thick} l ${thick} ${thick} l ${thick} ${len} l 0 ${len}`;
  }
  if (flipX && !flipY) {
    return `m 0 0 l ${len} 0 l ${len} ${len} l ${len - thick} ${len} l ${len - thick} ${thick} l 0 ${thick}`;
  }
  if (!flipX && flipY) {
    return `m 0 0 l ${thick} 0 l ${thick} ${len - thick} l ${len} ${len - thick} l ${len} ${len} l 0 ${len}`;
  }
  return `m ${len - thick} 0 l ${len} 0 l ${len} ${len} l 0 ${len} l 0 ${len - thick} l ${len - thick} ${len - thick}`;
}

function circleAssDraw(d: number): string {
  const r = Math.max(4, Math.round(d / 2));
  const k = Math.round(r * 0.5523);
  return (
    `m ${r} 0 ` +
    `b ${r + k} 0 ${2 * r} ${r - k} ${2 * r} ${r} ` +
    `b ${2 * r} ${r + k} ${r + k} ${2 * r} ${r} ${2 * r} ` +
    `b ${r - k} ${2 * r} 0 ${r + k} 0 ${r} ` +
    `b 0 ${r - k} ${r - k} 0 ${r} 0`
  );
}

function dashedRectAssDraw(w: number, h: number, dash: number, gap: number, thick: number): string {
  const segs: string[] = [];
  const step = Math.max(4, dash + gap);
  for (let x = 0; x < w; x += step) {
    const x2 = Math.min(w, x + dash);
    segs.push(`m ${x} 0 l ${x2} 0 l ${x2} ${thick} l ${x} ${thick}`);
    segs.push(`m ${x} ${h - thick} l ${x2} ${h - thick} l ${x2} ${h} l ${x} ${h}`);
  }
  for (let y = step; y < h - thick; y += step) {
    const y2 = Math.min(h - thick, y + dash);
    segs.push(`m 0 ${y} l ${thick} ${y} l ${thick} ${y2} l 0 ${y2}`);
    segs.push(`m ${w - thick} ${y} l ${w} ${y} l ${w} ${y2} l ${w - thick} ${y2}`);
  }
  return segs.join(' ');
}

function cursorArrowAssDraw(size: number): string {
  const s = Math.max(16, size);
  const w1 = Math.round(s * 0.34);
  const w2 = Math.round(s * 0.78);
  const h1 = Math.round(s * 0.66);
  const tailX = Math.round(s * 0.56);
  const tailY = Math.round(s * 0.96);
  const notchX = Math.round(s * 0.42);
  const notchY = Math.round(s * 0.68);
  return (
    `m 0 0 ` +
    `l ${w2} ${h1} ` +
    `l ${notchX} ${notchY} ` +
    `l ${tailX} ${tailY} ` +
    `l ${w1} ${s} ` +
    `l ${Math.round(s * 0.24)} ${Math.round(s * 0.74)} ` +
    `l 0 ${Math.round(s * 0.86)}`
  );
}

function checkMarkAssDraw(size: number): string {
  const s = Math.max(12, size);
  return (
    `m ${Math.round(s * 0.14)} ${Math.round(s * 0.52)} ` +
    `l ${Math.round(s * 0.26)} ${Math.round(s * 0.40)} ` +
    `l ${Math.round(s * 0.42)} ${Math.round(s * 0.58)} ` +
    `l ${Math.round(s * 0.78)} ${Math.round(s * 0.20)} ` +
    `l ${Math.round(s * 0.90)} ${Math.round(s * 0.32)} ` +
    `l ${Math.round(s * 0.42)} ${Math.round(s * 0.82)}`
  );
}

function parseMgItems(mg: MotionGraphicItem, maxItems = 5): string[] {
  if (Array.isArray(mg.items) && mg.items.length > 0) {
    const cleaned = mg.items.map((x) => String(x || '').trim()).filter(Boolean);
    if (cleaned.length > 0) return cleaned.slice(0, maxItems);
  }
  const sub = String(mg.subtitle || '').trim();
  if (!sub) return [];
  const delim = sub.includes('|') ? '|' : ',';
  return sub
    .split(delim)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, maxItems);
}

function buildWeightedWordTimings(text: string, startSec: number, endSec: number): WordTiming[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const totalDur = Math.max(0.12, endSec - startSec);
  const weights = tokens.map((w) => Math.max(2, w.replace(/[^a-zA-Z0-9]/g, '').length + 1));
  const weightSum = weights.reduce((a, b) => a + b, 0);

  let cursor = startSec;
  return tokens.map((word, idx) => {
    const share = (weights[idx] / weightSum) * totalDur;
    const wStart = cursor;
    const wEnd = idx === tokens.length - 1 ? endSec : Math.min(endSec, cursor + share);
    cursor += share;
    return { word, startSec: wStart, endSec: Math.max(wStart + 0.04, wEnd) };
  });
}

export function buildAssSubtitles(
  editScript: EditScript,
  remappedCaptions: CaptionPhrase[],
  scheduledGraphics: MotionGraphicItem[],
  outW: number,
  outH: number,
  totalOutDuration: number,
): string {
  const scaleFactor = outH / 1920;
  const fontName = resolveFontName(editScript.captionFont || 'liberation_sans');
  const captionFontSize = Math.max(32, Math.round(74 * scaleFactor));
  const minimalFontSize = Math.max(24, Math.round(50 * scaleFactor));
  const hookFontSize = Math.max(18, Math.round(35 * scaleFactor));
  const mgTitleSize = Math.max(19, Math.round(38 * scaleFactor));
  const mgSubSize = Math.max(14, Math.round(26 * scaleFactor));
  const mgBigHeadlineSize = Math.max(28, Math.round(62 * scaleFactor));
  const mgSerifSize = Math.max(17, Math.round(34 * scaleFactor));
  const mgMonoSize = Math.max(15, Math.round(30 * scaleFactor));

  const isPortrait = outH >= outW;
  const marginBottom = isPortrait ? Math.round(outH * 0.185) : Math.round(outH * 0.1);
  const marginLR = Math.round(outW * 0.08);

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${outW}
PlayResY: ${outH}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: KaraokeBold,${fontName},${captionFontSize},&H00FFFFFF,&H00FFFFFF,&H000A0D12,&HB0000000,-1,0,0,0,100,100,0,0,1,${Math.max(4, Math.round(8 * scaleFactor))},${Math.max(2, Math.round(4 * scaleFactor))},2,${marginLR},${marginLR},${marginBottom},1
Style: PopClean,${fontName},${captionFontSize},&H00FFFFFF,&H00FFFFFF,&H000A0D12,&HB0000000,-1,0,0,0,100,100,0,0,1,${Math.max(4, Math.round(7 * scaleFactor))},${Math.max(2, Math.round(4 * scaleFactor))},2,${marginLR},${marginLR},${marginBottom},1
Style: MinimalBox,${fontName},${minimalFontSize},&H00F8FAFC,&H00F8FAFC,&H000D1015,&HC80D1015,-1,0,0,0,100,100,0,0,3,${Math.max(6, Math.round(14 * scaleFactor))},0,2,${marginLR},${marginLR},${Math.round(marginBottom * 0.9)},1
Style: VectorGfx,${fontName},${mgTitleSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: HookText,${fontName},${hookFontSize},&H00FFFFFF,&H00FFFFFF,&H000D1015,&H00000000,-1,0,0,0,100,100,-1,0,1,0,0,4,0,0,0,1
Style: MgTitle,${fontName},${mgTitleSize},&H00FFFFFF,&H00FFFFFF,&H000D1015,&H00000000,-1,0,0,0,100,100,-1,0,1,0,0,4,0,0,0,1
Style: MgSub,${fontName},${mgSubSize},&H00E2D4C4,&H00E2D4C4,&H000D1015,&H00000000,0,0,0,0,100,100,0,0,1,0,0,4,0,0,0,1
Style: MgEditorialSerif,Liberation Serif,${mgSerifSize},&H00E2D4C4,&H00E2D4C4,&H000D1015,&H00000000,0,-1,0,0,100,100,0,0,1,0,0,5,0,0,0,1
Style: MgHeadlineBig,Liberation Sans,${mgBigHeadlineSize},&H00F8FAFC,&H00F8FAFC,&H000D1015,&H00000000,-1,0,0,0,100,100,-2,0,1,0,0,5,0,0,0,1
Style: MgMonoCode,JetBrains Mono,${mgMonoSize},&H00F8FAFC,&H00F8FAFC,&H000D1015,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,4,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const events: string[] = [];

  // 0. Animated Top Retention Progress Bar
  if (editScript.showProgressBar && totalOutDuration >= 0.5) {
    const endAll = formatAssTime(totalOutDuration);
    const totalMs = Math.max(100, Math.round(totalOutDuration * 1000));
    const barH = Math.max(6, Math.round(outH * 0.0055));
    const barShape = `m 0 0 l ${outW} 0 l ${outW} ${barH} l 0 ${barH}`;
    events.push(
      `Dialogue: 8,0:00:00.00,${endAll},VectorGfx,,0,0,0,,{\\an7\\pos(0,0)\\1c&H0D1015&\\1a&H70&\\p1}${barShape}{\\p0}`,
    );
    events.push(
      `Dialogue: 9,0:00:00.00,${endAll},VectorGfx,,0,0,0,,{\\an7\\pos(0,0)\\1c&H0B9EF5&\\1a&H04&\\fscx0\\t(0,${totalMs},\\fscx100)\\p1}${barShape}{\\p0}`,
    );
  }

  // 1. Multi-Layer Kinetic Opening Hook Composition (Ease-out curve + velocity blur)
  const cleanHook = escapeAssText(editScript.hookTitle);
  if (cleanHook && totalOutDuration >= 1.5 && editScript.motionGraphicsEnabled) {
    const hookEnd = Math.min(2.75, totalOutDuration * 0.48);
    const startT = formatAssTime(0.05);
    const endT = formatAssTime(hookEnd);

    const cardW = Math.round(outW * 0.80);
    const cardH = Math.round(outH * 0.054);
    const cardX = Math.round((outW - cardW) / 2);
    const cardY = Math.round(outH * (isPortrait ? 0.042 : 0.05));
    const midX = Math.round(cardX + cardW / 2);
    const rad = Math.min(8, Math.max(6, Math.round(8 * scaleFactor)));
    const badgeSize = Math.round(cardH * 0.56);
    const badgeX = cardX + Math.round(20 * scaleFactor);
    const badgeY = cardY + Math.round((cardH - badgeSize) / 2);
    const badgeCx = badgeX + Math.round(badgeSize / 2);
    const badgeCy = badgeY + Math.round(badgeSize / 2);
    const topLineH = Math.max(3, Math.round(4 * scaleFactor));

    events.push(
      `Dialogue: 1,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${cardX + 6},${cardY + 10})\\1c&H000000&\\1a&H76&\\blur2\\clip(${midX},${cardY},${midX},${cardY + cardH + 22})\\t(0,220,0.36,\\clip(${cardX},${cardY},${cardX + cardW + 22},${cardY + cardH + 22}))\\fad(50,180)\\p1}${roundedRectAssDraw(cardW, cardH, rad)}{\\p0}`,
    );
    events.push(
      `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${cardX},${cardY})\\1c&H1A1410&\\1a&H10&\\bord2\\3c&H4C3D31&\\3a&H28&\\clip(${midX},${cardY},${midX},${cardY + cardH})\\t(0,220,0.36,\\clip(${cardX},${cardY},${cardX + cardW},${cardY + cardH}))\\fad(50,180)\\p1}${roundedRectAssDraw(cardW, cardH, rad)}{\\p0}`,
    );
    events.push(
      `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${cardX + rad},${cardY})\\1c&H0B9EF5&\\1a&H00&\\fscx0\\t(40,260,0.34,\\fscx100)\\fad(50,180)\\p1}m 0 0 l ${cardW - rad * 2} 0 l ${cardW - rad * 2} ${topLineH} l 0 ${topLineH}{\\p0}`,
    );
    events.push(
      `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an5\\pos(${badgeCx},${badgeCy})\\1c&H0B9EF5&\\1a&H00&\\fscx30\\fscy30\\t(60,180,0.32,\\fscx114\\fscy114)\\t(180,280,0.45,\\fscx100\\fscy100)\\fad(50,180)\\p1}${roundedRectAssDraw(badgeSize, badgeSize, Math.min(6, Math.round(badgeSize * 0.22)))}{\\p0}`,
    );
    events.push(
      `Dialogue: 4,${startT},${endT},VectorGfx,,0,0,0,,{\\an5\\pos(${badgeCx},${badgeCy})\\1c&H14100D&\\1a&H00&\\fscx30\\fscy30\\t(60,180,0.32,\\fscx114\\fscy114)\\t(180,280,0.45,\\fscx100\\fscy100)\\fad(50,180)\\p1}${playTriangleAssDraw(badgeSize)}{\\p0}`,
    );
    const textX = badgeX + badgeSize + Math.round(20 * scaleFactor);
    const textY = Math.round(cardY + cardH / 2);
    events.push(
      `Dialogue: 5,${startT},${endT},HookText,,0,0,0,,{\\an4\\move(${textX - 28},${textY},${textX},${textY},60,240)\\blur5\\t(60,210,0.35,\\blur0)\\fad(60,180)}${cleanHook}`,
    );

    const bracketLen = Math.round(32 * scaleFactor);
    const bracketThick = Math.max(3, Math.round(4 * scaleFactor));
    const padX = Math.round(outW * 0.055);
    const padTop = Math.round(outH * (isPortrait ? 0.042 : 0.05));
    events.push(
      `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${padX},${padTop})\\1c&HD4B606&\\1a&H50&\\fad(100,180)\\p1}${cornerBracketAssDraw(bracketLen, bracketThick, false, false)}{\\p0}`,
    );
    events.push(
      `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${outW - padX - bracketLen},${padTop})\\1c&HD4B606&\\1a&H50&\\fad(100,180)\\p1}${cornerBracketAssDraw(bracketLen, bracketThick, true, false)}{\\p0}`,
    );
  }

  // 2. Layered Vector Motion Graphic Overlays (11 templates)
  for (const mg of scheduledGraphics) {
    const startT = formatAssTime(mg.startSec);
    const endT = formatAssTime(mg.endSec);
    const title = escapeAssText(mg.title);
    const subtitle = mg.subtitle ? escapeAssText(mg.subtitle) : '';
    const accentBgr = assAccentBgr(mg.accentColor);
    const mgDurMs = Math.max(400, Math.round((mg.endSec - mg.startSec) * 1000));
    const rad8 = Math.min(8, Math.max(5, Math.round(8 * scaleFactor)));
    if (!title) continue;

    if (mg.type === 'polarity_invert') {
      // High-contrast full-frame dark matte reset with subtle scanlines + glowing tight-tracked headline
      const panelShape = `m 0 0 l ${outW} 0 l ${outW} ${outH} l 0 ${outH}`;
      events.push(
        `Dialogue: 1,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(0,0)\\1c&H0D0B09&\\1a&H12&\\fad(40,90)\\p1}${panelShape}{\\p0}`,
      );
      const scanStep = Math.max(12, Math.round(16 * scaleFactor));
      const scanBars: string[] = [];
      for (let sy = 0; sy < outH; sy += scanStep) {
        scanBars.push(`m 0 ${sy} l ${outW} ${sy} l ${outW} ${sy + 2} l 0 ${sy + 2}`);
      }
      events.push(
        `Dialogue: 1,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(0,0)\\1c&H221F1B&\\1a&H55&\\fad(40,90)\\p1}${scanBars.join(' ')}{\\p0}`,
      );
      const cx = Math.round(outW / 2);
      const cy = Math.round(outH * (isPortrait ? 0.44 : 0.48));
      const ruleW = Math.round(outW * 0.24);
      const ruleH = Math.max(3, Math.round(4 * scaleFactor));
      events.push(
        `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an5\\pos(${cx},${cy + Math.round(62 * scaleFactor)})\\1c${accentBgr}\\1a&H10&\\fscx0\\t(40,220,0.34,\\fscx100)\\fad(40,90)\\p1}m 0 0 l ${ruleW} 0 l ${ruleW} ${ruleH} l 0 ${ruleH}{\\p0}`,
      );
      if (subtitle) {
        events.push(
          `Dialogue: 4,${startT},${endT},MgEditorialSerif,,0,0,0,,{\\an5\\pos(${cx},${cy - Math.round(58 * scaleFactor)})\\c${accentBgr}\\fad(50,90)}${subtitle}`,
        );
      }
      // Subtle soft halo behind crisp white headline
      events.push(
        `Dialogue: 3,${startT},${endT},MgHeadlineBig,,0,0,0,,{\\an5\\pos(${cx},${cy})\\c&HFFFFFF&\\3c&HFFFFFF&\\bord4\\3a&HB0&\\blur5\\fscx90\\fscy90\\t(0,150,0.32,\\fscx104\\fscy104\\blur3)\\t(150,240,0.45,\\fscx100\\fscy100\\blur2)\\fad(35,90)}${title}`,
      );
      events.push(
        `Dialogue: 4,${startT},${endT},MgHeadlineBig,,0,0,0,,{\\an5\\pos(${cx},${cy})\\c&HFFFFFF&\\bord0\\fscx90\\fscy90\\t(0,150,0.32,\\fscx104\\fscy104)\\t(150,240,0.45,\\fscx100\\fscy100)\\fad(35,90)}${title}`,
      );
    } else if (mg.type === 'selection_box') {
      // Dashed bounding marquee + 4 square corner anchor handles + animated vector cursor
      const charFactor = Math.min(1.0, Math.max(0.48, title.length / 22));
      const boxW = Math.round(outW * Math.max(0.50, Math.min(0.76, 0.34 + charFactor * 0.40)));
      const boxH = Math.round(outH * (subtitle ? 0.115 : 0.088));
      const boxX = Math.round((outW - boxW) / 2);
      const boxY = Math.round(outH * (isPortrait ? 0.25 : 0.20));
      const handleSz = Math.max(10, Math.round(14 * scaleFactor));
      const dashLen = Math.max(10, Math.round(14 * scaleFactor));
      const gapLen = Math.max(7, Math.round(10 * scaleFactor));
      const lineThick = Math.max(3, Math.round(3.5 * scaleFactor));

      // Subtle card backing
      events.push(
        `Dialogue: 1,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${boxX + 6},${boxY + 8})\\1c&H000000&\\1a&H78&\\blur2\\fad(50,150)\\p1}${roundedRectAssDraw(boxW, boxH, rad8)}{\\p0}`,
      );
      events.push(
        `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${boxX},${boxY})\\1c&H141821&\\1a&H12&\\fscx88\\fscy88\\t(0,170,0.34,\\fscx100\\fscy100)\\fad(40,150)\\p1}${roundedRectAssDraw(boxW, boxH, rad8)}{\\p0}`,
      );
      // Dashed marquee border
      events.push(
        `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${boxX},${boxY})\\1c${accentBgr}\\1a&H08&\\clip(${boxX},${boxY},${boxX},${boxY + boxH})\\t(50,280,0.36,\\clip(${boxX},${boxY},${boxX + boxW},${boxY + boxH}))\\fad(40,150)\\p1}${dashedRectAssDraw(boxW, boxH, dashLen, gapLen, lineThick)}{\\p0}`,
      );
      // 4 square anchor handles popping in
      const handleShape = `m 0 0 l ${handleSz} 0 l ${handleSz} ${handleSz} l 0 ${handleSz}`;
      const corners: Array<[number, number]> = [
        [boxX, boxY],
        [boxX + boxW, boxY],
        [boxX, boxY + boxH],
        [boxX + boxW, boxY + boxH],
      ];
      corners.forEach(([hx, hy], cIdx) => {
        const d0 = 70 + cIdx * 30;
        events.push(
          `Dialogue: 4,${startT},${endT},VectorGfx,,0,0,0,,{\\an5\\pos(${hx},${hy})\\1c${accentBgr}\\1a&H00&\\bord2\\3c&H0D1015&\\fscx0\\fscy0\\t(${d0},${d0 + 130},0.34,\\fscx115\\fscy115)\\t(${d0 + 130},${d0 + 210},0.45,\\fscx100\\fscy100)\\fad(40,150)\\p1}${handleShape}{\\p0}`,
        );
      });

      const cx = Math.round(outW / 2);
      if (subtitle) {
        events.push(
          `Dialogue: 4,${startT},${endT},MgEditorialSerif,,0,0,0,,{\\an5\\pos(${cx},${boxY + Math.round(boxH * 0.28)})\\c&HE2D4C4&\\fad(90,150)}${subtitle}`,
        );
      }
      const titleY = boxY + Math.round(boxH * (subtitle ? 0.65 : 0.50));
      const selFs = Math.max(24, Math.round(48 * scaleFactor));
      events.push(
        `Dialogue: 4,${startT},${endT},MgHeadlineBig,,0,0,0,,{\\an5\\pos(${cx},${titleY})\\fs${selFs}\\c&HF8FAFC&\\blur5\\t(60,210,0.34,\\blur0)\\fad(60,150)}${title}`,
      );

      // Animated vector pointer cursor sliding in to bottom-right anchor handle
      const curSize = Math.max(24, Math.round(34 * scaleFactor));
      const curStartX = boxX + boxW + Math.round(70 * scaleFactor);
      const curStartY = boxY + boxH + Math.round(65 * scaleFactor);
      const curEndX = boxX + boxW - Math.round(4 * scaleFactor);
      const curEndY = boxY + boxH - Math.round(4 * scaleFactor);
      events.push(
        `Dialogue: 5,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\move(${curStartX + 4},${curStartY + 5},${curEndX + 4},${curEndY + 5},60,310)\\1c&H000000&\\1a&H68&\\blur1.5\\fad(60,150)\\p1}${cursorArrowAssDraw(curSize)}{\\p0}`,
      );
      events.push(
        `Dialogue: 6,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\move(${curStartX},${curStartY},${curEndX},${curEndY},60,310)\\1c&HF8FAFC&\\bord2\\3c&H0D1015&\\t(310,370,0.4,\\fscx84\\fscy84)\\t(370,450,0.4,\\fscx100\\fscy100)\\fad(60,150)\\p1}${cursorArrowAssDraw(curSize)}{\\p0}`,
      );
    } else if (mg.type === 'headline_punch') {
      // Two-tier kinetic typography: light/serif kicker over bold tight-tracked headline + optional [BADGE]
      const cx = Math.round(outW / 2);
      const baseY = Math.round(outH * (isPortrait ? 0.25 : 0.20));
      const boxW = Math.round(outW * 0.78);
      const boxH = Math.round(outH * (subtitle ? 0.125 : 0.092));
      const boxX = Math.round((outW - boxW) / 2);

      // Subtle card anchor backing + thin horizontal ground shadow bar
      events.push(
        `Dialogue: 1,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${boxX + 6},${baseY + 9})\\1c&H000000&\\1a&H78&\\blur2.5\\fscx86\\fscy86\\t(0,180,0.34,\\fscx100\\fscy100)\\fad(40,160)\\p1}${roundedRectAssDraw(boxW, boxH, rad8)}{\\p0}`,
      );
      events.push(
        `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${boxX},${baseY})\\1c&H14100D&\\1a&H14&\\bord2\\3c${accentBgr}\\3a&H45&\\fscx86\\fscy86\\t(0,180,0.34,\\fscx100\\fscy100)\\fad(40,160)\\p1}${roundedRectAssDraw(boxW, boxH, rad8)}{\\p0}`,
      );
      // Thin accent underline bar below headline
      const barW = Math.round(boxW * 0.44);
      const barH = Math.max(4, Math.round(5 * scaleFactor));
      events.push(
        `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an5\\pos(${cx},${baseY + boxH - Math.round(14 * scaleFactor)})\\1c${accentBgr}\\1a&H00&\\fscx0\\t(80,300,0.34,\\fscx100)\\fad(60,160)\\p1}m 0 0 l ${barW} 0 l ${barW} ${barH} l 0 ${barH}{\\p0}`,
      );

      if (subtitle) {
        events.push(
          `Dialogue: 4,${startT},${endT},MgEditorialSerif,,0,0,0,,{\\an5\\pos(${cx},${baseY + Math.round(boxH * 0.27)})\\c${accentBgr}\\blur4\\t(40,180,0.36,\\blur0)\\fad(40,160)}${subtitle}`,
        );
      }
      const headY = baseY + Math.round(boxH * (subtitle ? 0.62 : 0.47));
      const headFs = Math.max(24, Math.round((title.length > 22 ? 42 : 52) * scaleFactor));
      // Support optional [HIGHLIGHT] syntax inside title
      const bracketMatch = title.match(/^\[([^\]]+)\]\s*(.+)$/);
      if (bracketMatch) {
        const badgeWord = bracketMatch[1];
        const restWords = bracketMatch[2];
        const formattedTitle = `{\\c${accentBgr}\\u1}${badgeWord}{\\u0\\c&HF8FAFC&} ${restWords}`;
        events.push(
          `Dialogue: 4,${startT},${endT},MgHeadlineBig,,0,0,0,,{\\an5\\move(${cx - 34},${headY},${cx},${headY},40,210)\\fs${headFs}\\blur6\\t(40,200,0.34,\\blur0)\\fad(50,160)}${formattedTitle}`,
        );
      } else {
        events.push(
          `Dialogue: 4,${startT},${endT},MgHeadlineBig,,0,0,0,,{\\an5\\move(${cx - 34},${headY},${cx},${headY},40,210)\\fs${headFs}\\blur6\\t(40,200,0.34,\\blur0)\\fad(50,160)}${title}`,
        );
      }
    } else if (mg.type === 'list_cascade') {
      // Vertical connected node tree hanging cleanly beneath a rounded header card
      const items = parseMgItems(mg, 5);
      const listItems = items.length > 0 ? items : [subtitle || title];
      const cardW = Math.round(outW * 0.78);
      const headerH = Math.round(outH * 0.056);
      const cardX = Math.round((outW - cardW) / 2);
      const headerY = Math.round(outH * (isPortrait ? 0.145 : 0.12));
      const rowStep = Math.round(outH * (listItems.length >= 4 ? 0.044 : 0.050));
      const stemX = cardX + Math.round(34 * scaleFactor);
      const stemStartY = headerY + headerH;
      const stemTotalH = rowStep * listItems.length - Math.round(rowStep * 0.35);
      const stemW = Math.max(3, Math.round(4 * scaleFactor));

      // Header card
      events.push(
        `Dialogue: 1,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${cardX + 5},${headerY + 8})\\1c&H000000&\\1a&H72&\\blur2\\fscx86\\fscy86\\t(0,160,0.34,\\fscx100\\fscy100)\\fad(40,160)\\p1}${roundedRectAssDraw(cardW, headerH, rad8)}{\\p0}`,
      );
      events.push(
        `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${cardX},${headerY})\\1c&H1A1410&\\1a&H0E&\\bord2\\3c${accentBgr}\\3a&H30&\\fscx86\\fscy86\\t(0,160,0.34,\\fscx100\\fscy100)\\fad(40,160)\\p1}${roundedRectAssDraw(cardW, headerH, rad8)}{\\p0}`,
      );
      events.push(
        `Dialogue: 4,${startT},${endT},MgTitle,,0,0,0,,{\\an4\\pos(${cardX + Math.round(24 * scaleFactor)},${headerY + Math.round(headerH / 2)})\\c${accentBgr}\\fad(60,160)}${title}`,
      );

      // Growing vertical stem revealed smoothly across item cascade
      const stemGrowMs = Math.min(mgDurMs - 180, Math.max(380, Math.round(mgDurMs * 0.72)));
      events.push(
        `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${stemX},${stemStartY})\\1c${accentBgr}\\1a&H20&\\clip(${stemX - 4},${stemStartY},${stemX + stemW + 4},${stemStartY})\\t(100,${100 + stemGrowMs},0.48,\\clip(${stemX - 4},${stemStartY},${stemX + stemW + 4},${stemStartY + stemTotalH}))\\fad(40,160)\\p1}m 0 0 l ${stemW} 0 l ${stemW} ${stemTotalH} l 0 ${stemTotalH}{\\p0}`,
      );

      const dotSize = Math.max(14, Math.round(20 * scaleFactor));
      const tickW = Math.round(22 * scaleFactor);
      const itemInterval = Math.round((stemGrowMs * 0.92) / Math.max(1, listItems.length));
      const itemBgW = cardW - Math.round(64 * scaleFactor);
      const itemBgH = Math.round(rowStep * 0.76);

      listItems.forEach((label, idx) => {
        const d0 = 120 + idx * itemInterval;
        const nodeY = stemStartY + Math.round(rowStep * (idx + 0.56));
        const dotCx = stemX + Math.round(stemW / 2);
        const labelX = stemX + Math.round(dotSize / 2) + tickW + Math.round(14 * scaleFactor);

        // Horizontal connector tick
        events.push(
          `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${dotCx},${nodeY - 1})\\1c${accentBgr}\\1a&H35&\\fscx0\\t(${d0},${d0 + 130},0.34,\\fscx100)\\fad(40,160)\\p1}m 0 0 l ${tickW + 8} 0 l ${tickW + 8} 3 l 0 3{\\p0}`,
        );
        // Dot node popping in
        events.push(
          `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an5\\pos(${dotCx},${nodeY})\\1c${accentBgr}\\1a&H00&\\bord2\\3c&H0D1015&\\fscx0\\fscy0\\t(${d0},${d0 + 130},0.32,\\fscx118\\fscy118)\\t(${d0 + 130},${d0 + 210},0.45,\\fscx100\\fscy100)\\fad(40,160)\\p1}${circleAssDraw(dotSize)}{\\p0}`,
        );
        // Clean dark pill-free label backing
        events.push(
          `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${labelX - Math.round(12 * scaleFactor)},${nodeY - Math.round(itemBgH / 2)})\\1c&H141821&\\1a&H18&\\bord1\\3c&H2A3241&\\3a&H30&\\clip(${labelX - 16},${nodeY - itemBgH},${labelX - 16},${nodeY + itemBgH})\\t(${d0 + 30},${d0 + 210},0.35,\\clip(${labelX - 16},${nodeY - itemBgH},${labelX + itemBgW},${nodeY + itemBgH}))\\fad(40,160)\\p1}${roundedRectAssDraw(itemBgW, itemBgH, Math.min(6, rad8))}{\\p0}`,
        );
        events.push(
          `Dialogue: 4,${startT},${endT},MgTitle,,0,0,0,,{\\an4\\move(${labelX - 16},${nodeY},${labelX},${nodeY},${d0 + 20},${d0 + 190})\\alpha&HFF&\\t(${d0 + 20},${d0 + 140},0.35,\\alpha&H00&)\\blur4\\t(${d0 + 20},${d0 + 170},0.35,\\blur0)\\fad(0,160)}${escapeAssText(label.slice(0, 34))}`,
        );
      });
    } else if (mg.type === 'stacked_rows') {
      // Stacked horizontal rounded row cards sliding in sequentially under a tight header
      const items = parseMgItems(mg, 4);
      const rows = items.length > 0 ? items : [subtitle || title];
      const rowW = Math.round(outW * 0.78);
      const rowH = Math.round(outH * (rows.length >= 4 ? 0.052 : 0.058));
      const rowX = Math.round((outW - rowW) / 2);
      const startY = Math.round(outH * (isPortrait ? 0.155 : 0.12));
      const gapY = Math.round(12 * scaleFactor);

      events.push(
        `Dialogue: 4,${startT},${endT},MgHeadlineBig,,0,0,0,,{\\an5\\pos(${Math.round(outW / 2)},${startY})\\fs${Math.max(22, Math.round(42 * scaleFactor))}\\c&HF8FAFC&\\blur4\\t(0,160,0.35,\\blur0)\\fad(40,160)}${title}`,
      );

      const staggerMs = Math.min(340, Math.max(150, Math.round((mgDurMs * 0.58) / Math.max(1, rows.length))));
      const rowTopBase = startY + Math.round(34 * scaleFactor);
      const barW = Math.max(8, Math.round(10 * scaleFactor));
      const rowAccents = ['&H000B9EF5&', '&H00D4B606&', '&H00F8FAFC&', '&H000B9EF5&'];

      rows.forEach((rowText, idx) => {
        const d0 = 90 + idx * staggerMs;
        const ry = rowTopBase + idx * (rowH + gapY);
        const rAccent = mg.accentColor ? accentBgr : rowAccents[idx % rowAccents.length];

        // Shadow + row surface
        events.push(
          `Dialogue: 1,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\move(${rowX + 5},${ry + 24},${rowX + 5},${ry + 7},${d0},${d0 + 200})\\1c&H000000&\\1a&H74&\\blur2\\alpha&HFF&\\t(${d0},${d0 + 110},0.35,\\alpha&H74&)\\fad(0,160)\\p1}${roundedRectAssDraw(rowW, rowH, rad8)}{\\p0}`,
        );
        events.push(
          `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\move(${rowX},${ry + 18},${rowX},${ry},${d0},${d0 + 200})\\1c&H141821&\\1a&H0E&\\bord2\\3c&H2A3241&\\3a&H28&\\alpha&HFF&\\t(${d0},${d0 + 110},0.35,\\alpha&H0E&)\\fad(0,160)\\p1}${roundedRectAssDraw(rowW, rowH, rad8)}{\\p0}`,
        );
        // Left accent strip
        events.push(
          `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\move(${rowX},${ry + 18},${rowX},${ry},${d0},${d0 + 200})\\1c${rAccent}\\1a&H00&\\alpha&HFF&\\t(${d0},${d0 + 110},0.35,\\alpha&H00&)\\fad(0,160)\\p1}${roundedRectAssDraw(barW, rowH, 4)}{\\p0}`,
        );
        const tx = rowX + barW + Math.round(20 * scaleFactor);
        const ty = ry + Math.round(rowH / 2);
        events.push(
          `Dialogue: 4,${startT},${endT},MgTitle,,0,0,0,,{\\an4\\move(${tx},${ty + 18},${tx},${ty},${d0},${d0 + 200})\\alpha&HFF&\\t(${d0},${d0 + 120},0.35,\\alpha&H00&)\\fad(0,160)}${escapeAssText(rowText.slice(0, 38))}`,
        );
      });
    } else if (mg.type === 'step_grid') {
      // 2 to 4 numbered tiles lighting up sequentially as spoken
      const items = parseMgItems(mg, 4);
      const tiles = items.length >= 2 ? items : ['Step 1', 'Step 2', ...(subtitle ? [subtitle] : [])].slice(0, 3);
      const is2x2 = tiles.length === 4;
      const cols = is2x2 ? 2 : tiles.length;
      const containerW = Math.round(outW * 0.84);
      const gap = Math.round(14 * scaleFactor);
      const tileW = Math.round((containerW - gap * (cols - 1)) / cols);
      const tileH = Math.round(outH * (is2x2 ? 0.088 : 0.11));
      const startX = Math.round((outW - containerW) / 2);
      const headerY = Math.round(outH * (isPortrait ? 0.155 : 0.13));
      const gridTop = headerY + Math.round(38 * scaleFactor);

      events.push(
        `Dialogue: 4,${startT},${endT},MgTitle,,0,0,0,,{\\an5\\pos(${Math.round(outW / 2)},${headerY})\\c&HF8FAFC&\\blur4\\t(0,160,0.35,\\blur0)\\fad(40,160)}${title}`,
      );

      const stepMs = Math.max(240, Math.round((mgDurMs * 0.72) / tiles.length));
      const numBadgeSz = Math.round(34 * scaleFactor);

      tiles.forEach((label, idx) => {
        const col = is2x2 ? idx % 2 : idx;
        const row = is2x2 ? Math.floor(idx / 2) : 0;
        const tx = startX + col * (tileW + gap);
        const ty = gridTop + row * (tileH + gap);
        const lightAt = 120 + idx * stepMs;

        // Shadow + neutral base tile
        events.push(
          `Dialogue: 1,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${tx + 4},${ty + 7})\\1c&H000000&\\1a&H72&\\blur1.5\\fad(40,160)\\p1}${roundedRectAssDraw(tileW, tileH, rad8)}{\\p0}`,
        );
        events.push(
          `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${tx},${ty})\\1c&H141821&\\1a&H12&\\bord2\\3c&H2A3241&\\t(${lightAt},${lightAt + 140},0.34,\\1c&H261F18&\\3c${accentBgr})\\fad(40,160)\\p1}${roundedRectAssDraw(tileW, tileH, rad8)}{\\p0}`,
        );
        // Number square top-left inside tile
        const nbx = tx + Math.round(14 * scaleFactor);
        const nby = ty + Math.round(14 * scaleFactor);
        events.push(
          `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${nbx},${nby})\\1c&H2A3241&\\t(${lightAt},${lightAt + 130},0.34,\\1c${accentBgr})\\fad(40,160)\\p1}${roundedRectAssDraw(numBadgeSz, numBadgeSz, 5)}{\\p0}`,
        );
        events.push(
          `Dialogue: 4,${startT},${endT},MgMonoCode,,0,0,0,,{\\an5\\pos(${nbx + Math.round(numBadgeSz / 2)},${nby + Math.round(numBadgeSz / 2)})\\c&HE2D4C4&\\t(${lightAt},${lightAt + 120},0.34,\\c&H0D1015&)\\fad(40,160)}${idx + 1}`,
        );
        const labelX = tx + Math.round(tileW / 2);
        const labelY = ty + Math.round(tileH * 0.68);
        const itemFs = Math.max(16, Math.round((is2x2 ? 28 : 26) * scaleFactor));
        events.push(
          `Dialogue: 4,${startT},${endT},MgTitle,,0,0,0,,{\\an5\\pos(${labelX},${labelY})\\fs${itemFs}\\c&H94A3B8&\\t(${lightAt},${lightAt + 140},0.34,\\c&HF8FAFC&)\\fad(40,160)}${escapeAssText(label.slice(0, 18))}`,
        );
      });
    } else if (mg.type === 'flow_pipeline') {
      // 2 to 3 connected horizontal workflow nodes linked by dashed connectors
      const items = parseMgItems(mg, 3);
      const nodes = items.length >= 2 ? items : ['Input', 'Process', 'Output'];
      const count = nodes.length;
      const totalW = Math.round(outW * 0.86);
      const connW = Math.round(36 * scaleFactor);
      const nodeW = Math.round((totalW - connW * (count - 1)) / count);
      const nodeH = Math.round(outH * 0.105);
      const startX = Math.round((outW - totalW) / 2);
      const headerY = Math.round(outH * (isPortrait ? 0.17 : 0.14));
      const nodeY = headerY + Math.round(44 * scaleFactor);
      const stepMs = Math.max(280, Math.round((mgDurMs * 0.68) / count));
      const dotSz = Math.round(32 * scaleFactor);

      events.push(
        `Dialogue: 4,${startT},${endT},MgTitle,,0,0,0,,{\\an5\\pos(${Math.round(outW / 2)},${headerY})\\c&HF8FAFC&\\fad(40,160)}${title}`,
      );

      nodes.forEach((label, idx) => {
        const nx = startX + idx * (nodeW + connW);
        const lightAt = 100 + idx * stepMs;

        events.push(
          `Dialogue: 1,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${nx + 4},${nodeY + 7})\\1c&H000000&\\1a&H72&\\blur1.5\\fad(40,160)\\p1}${roundedRectAssDraw(nodeW, nodeH, rad8)}{\\p0}`,
        );
        events.push(
          `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${nx},${nodeY})\\1c&H141821&\\1a&H10&\\bord2\\3c&H2A3241&\\t(${lightAt},${lightAt + 140},0.34,\\3c${accentBgr}\\1c&H201A14&) \\fad(40,160)\\p1}${roundedRectAssDraw(nodeW, nodeH, rad8)}{\\p0}`,
        );
        const dotCx = nx + Math.round(nodeW / 2);
        const dotCy = nodeY + Math.round(nodeH * 0.34);
        events.push(
          `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an5\\pos(${dotCx},${dotCy})\\1c&H2A3241&\\t(${lightAt},${lightAt + 140},0.34,\\1c${accentBgr})\\fad(40,160)\\p1}${circleAssDraw(dotSz)}{\\p0}`,
        );
        events.push(
          `Dialogue: 4,${startT},${endT},MgMonoCode,,0,0,0,,{\\an5\\pos(${dotCx},${dotCy})\\fs${Math.max(14, Math.round(22 * scaleFactor))}\\c&HE2D4C4&\\t(${lightAt},${lightAt + 120},0.34,\\c&H0D1015&)\\fad(40,160)}${idx + 1}`,
        );
        events.push(
          `Dialogue: 4,${startT},${endT},MgTitle,,0,0,0,,{\\an5\\pos(${dotCx},${nodeY + Math.round(nodeH * 0.74)})\\fs${Math.max(15, Math.round(24 * scaleFactor))}\\c&H94A3B8&\\t(${lightAt},${lightAt + 140},0.34,\\c&HF8FAFC&)\\fad(40,160)}${escapeAssText(label.slice(0, 15))}`,
        );

        // Dashed connector line to next node
        if (idx < count - 1) {
          const cx0 = nx + nodeW + 4;
          const cy0 = nodeY + Math.round(nodeH / 2) - 2;
          const cw = Math.max(8, connW - 8);
          const dashSegs = `m 0 0 l ${Math.round(cw * 0.35)} 0 l ${Math.round(cw * 0.35)} 4 l 0 4 m ${Math.round(cw * 0.55)} 0 l ${cw} 0 l ${cw} 4 l ${Math.round(cw * 0.55)} 4`;
          events.push(
            `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${cx0},${cy0})\\1c&H475569&\\t(${lightAt + 80},${lightAt + 220},0.34,\\1c${accentBgr})\\fad(40,160)\\p1}${dashSegs}{\\p0}`,
          );
        }
      });
    } else if (mg.type === 'terminal_meter') {
      // Dark charcoal monospace command bar + smoothly filling meter + stepped % + checkmark badge
      const barW = Math.round(outW * 0.80);
      const barH = Math.round(outH * 0.088);
      const barX = Math.round((outW - barW) / 2);
      const barY = Math.round(outH * (isPortrait ? 0.23 : 0.19));
      const pad = Math.round(20 * scaleFactor);
      const meterW = barW - pad * 2;
      const meterH = Math.max(8, Math.round(11 * scaleFactor));
      const meterY = barY + barH - pad - meterH;
      const fillDur = Math.min(Math.max(450, Math.round(mgDurMs * 0.65)), mgDurMs - 250);

      events.push(
        `Dialogue: 1,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${barX + 6},${barY + 9})\\1c&H000000&\\1a&H76&\\blur2\\fscx88\\fscy88\\t(0,160,0.34,\\fscx100\\fscy100)\\fad(40,160)\\p1}${roundedRectAssDraw(barW, barH, rad8)}{\\p0}`,
      );
      events.push(
        `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${barX},${barY})\\1c&H0D1015&\\1a&H0C&\\bord2\\3c${accentBgr}\\3a&H35&\\fscx88\\fscy88\\t(0,160,0.34,\\fscx100\\fscy100)\\fad(40,160)\\p1}${roundedRectAssDraw(barW, barH, rad8)}{\\p0}`,
      );
      // Command prompt text in JetBrains Mono
      events.push(
        `Dialogue: 4,${startT},${endT},MgMonoCode,,0,0,0,,{\\an4\\pos(${barX + pad},${barY + Math.round(barH * 0.34)})\\c&HF8FAFC&\\fad(60,160)}{\\c${accentBgr}}$ {\\c&HF8FAFC&}${title.slice(0, 26)}`,
      );
      // Stepped percentage readout synced to fill bar
      const pctSteps = ['0%', '48%', '86%', '100%'];
      const pctX = barX + barW - pad;
      const pctY = barY + Math.round(barH * 0.34);
      pctSteps.forEach((pct, pIdx) => {
        const t0 = mg.startSec + (pIdx * fillDur) / 1000 / pctSteps.length;
        const t1 =
          pIdx === pctSteps.length - 1
            ? mg.endSec
            : mg.startSec + ((pIdx + 1) * fillDur) / 1000 / pctSteps.length;
        if (t1 > t0 + 0.04) {
          events.push(
            `Dialogue: 4,${formatAssTime(t0)},${formatAssTime(t1)},MgMonoCode,,0,0,0,,{\\an6\\pos(${pctX},${pctY})\\c${pIdx === pctSteps.length - 1 ? accentBgr : '&HE2D4C4&'}}${pct}`,
          );
        }
      });
      // Progress meter track + animated fill
      events.push(
        `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${barX + pad},${meterY})\\1c&H1E293B&\\1a&H20&\\fad(60,160)\\p1}${roundedRectAssDraw(meterW, meterH, 4)}{\\p0}`,
      );
      events.push(
        `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${barX + pad},${meterY})\\1c${accentBgr}\\1a&H00&\\fscx0\\t(80,${80 + fillDur},0.42,\\fscx100)\\fad(60,160)\\p1}${roundedRectAssDraw(meterW, meterH, 4)}{\\p0}`,
      );

      // Optional completion badge beneath terminal bar
      if (subtitle) {
        const badgeStart = Math.min(mg.endSec - 0.35, mg.startSec + fillDur / 1000 * 0.72);
        const subW = Math.round(outW * 0.64);
        const subH = Math.round(outH * 0.046);
        const subX = Math.round((outW - subW) / 2);
        const subY = barY + barH + Math.round(14 * scaleFactor);
        const chkSz = Math.round(subH * 0.56);
        events.push(
          `Dialogue: 2,${formatAssTime(badgeStart)},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${subX},${subY})\\1c&H141821&\\1a&H10&\\bord2\\3c${accentBgr}\\3a&H30&\\fscx84\\fscy84\\t(0,140,0.34,\\fscx100\\fscy100)\\fad(30,150)\\p1}${roundedRectAssDraw(subW, subH, rad8)}{\\p0}`,
        );
        events.push(
          `Dialogue: 3,${formatAssTime(badgeStart)},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${subX + Math.round(16 * scaleFactor)},${subY + Math.round((subH - chkSz) / 2)})\\1c${accentBgr}\\fad(30,150)\\p1}${checkMarkAssDraw(chkSz)}{\\p0}`,
        );
        events.push(
          `Dialogue: 4,${formatAssTime(badgeStart)},${endT},MgSub,,0,0,0,,{\\an4\\pos(${subX + Math.round(24 * scaleFactor) + chkSz},${subY + Math.round(subH / 2)})\\c&HF8FAFC&\\fad(30,150)}${subtitle.slice(0, 36)}`,
        );
      }
    } else if (mg.type === 'lower_third') {
      const boxW = Math.round(outW * 0.72);
      const boxH = Math.round(outH * (subtitle ? 0.070 : 0.052));
      const targetX = Math.round(outW * 0.075);
      const targetY = Math.round(outH * (isPortrait ? 0.665 : 0.76));
      const barW = Math.max(10, Math.round(12 * scaleFactor));
      const cut = Math.max(10, Math.round(16 * scaleFactor));

      events.push(
        `Dialogue: 1,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${targetX + 5},${targetY + 8})\\1c&H000000&\\1a&H72&\\blur2\\clip(${targetX},${targetY},${targetX},${targetY + boxH + 16})\\t(40,260,0.36,\\clip(${targetX},${targetY},${targetX + boxW + 16},${targetY + boxH + 16}))\\fad(40,180)\\p1}${chamferRectAssDraw(boxW, boxH, cut)}{\\p0}`,
      );
      events.push(
        `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${targetX},${targetY})\\1c&H1A1410&\\1a&H10&\\bord2\\3c&H4C3D31&\\3a&H35&\\clip(${targetX},${targetY},${targetX},${targetY + boxH})\\t(40,260,0.36,\\clip(${targetX},${targetY},${targetX + boxW},${targetY + boxH}))\\fad(40,180)\\p1}${chamferRectAssDraw(boxW, boxH, cut)}{\\p0}`,
      );
      events.push(
        `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${targetX},${targetY})\\1c${accentBgr}\\1a&H00&\\fscy0\\t(0,150,0.32,\\fscy100)\\fad(30,180)\\p1}m 0 0 l ${barW} 0 l ${barW} ${boxH} l 0 ${boxH}{\\p0}`,
      );
      const tx = targetX + barW + Math.round(20 * scaleFactor);
      const lineW = Math.round(boxW * 0.42);
      const lineY = targetY + Math.round(boxH * (subtitle ? 0.54 : 0.78));
      events.push(
        `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${tx},${lineY})\\1c${accentBgr}\\1a&H30&\\fscx0\\t(120,380,0.36,\\fscx100)\\fad(70,180)\\p1}m 0 0 l ${lineW} 0 l ${lineW} 3 l 0 3{\\p0}`,
      );
      const tyTitle = targetY + Math.round(boxH * (subtitle ? 0.31 : 0.48));
      events.push(
        `Dialogue: 4,${startT},${endT},MgTitle,,0,0,0,,{\\an4\\move(${tx - 24},${tyTitle},${tx},${tyTitle},60,240)\\blur4\\t(60,200,0.36,\\blur0)\\fad(60,180)}${title}`,
      );
      if (subtitle) {
        const tySub = targetY + Math.round(boxH * 0.74);
        events.push(
          `Dialogue: 4,${startT},${endT},MgSub,,0,0,0,,{\\an4\\move(${tx - 18},${tySub},${tx},${tySub},110,290)\\fad(100,180)}${subtitle}`,
        );
      }
    } else if (mg.type === 'stat_callout') {
      const badgeW = Math.round(outW * 0.70);
      const badgeH = Math.round(outH * (subtitle ? 0.074 : 0.056));
      const badgeX = Math.round((outW - badgeW) / 2);
      const badgeY = Math.round(outH * (isPortrait ? 0.665 : 0.13));
      const cut = Math.max(10, Math.round(16 * scaleFactor));
      const iconSize = Math.round(badgeH * 0.48);
      const iconPad = Math.round(20 * scaleFactor);
      const iconX = badgeX + iconPad;
      const iconY = badgeY + Math.round((badgeH - iconSize) / 2);
      const meterH = Math.max(5, Math.round(7 * scaleFactor));
      const fillMs = Math.min(760, Math.round(mgDurMs * 0.58));

      events.push(
        `Dialogue: 1,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${badgeX + 6},${badgeY + 9})\\1c&H000000&\\1a&H72&\\blur2\\fscx82\\fscy82\\t(0,130,0.32,\\fscx104\\fscy104)\\t(130,220,0.45,\\fscx100\\fscy100)\\fad(50,160)\\p1}${chamferRectAssDraw(badgeW, badgeH, cut)}{\\p0}`,
      );
      events.push(
        `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${badgeX},${badgeY})\\1c&H19130F&\\1a&H10&\\bord2\\3c${accentBgr}\\3a&H40&\\fscx82\\fscy82\\t(0,130,0.32,\\fscx104\\fscy104)\\t(130,220,0.45,\\fscx100\\fscy100)\\fad(50,160)\\p1}${chamferRectAssDraw(badgeW, badgeH, cut)}{\\p0}`,
      );
      events.push(
        `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${badgeX},${badgeY + badgeH - meterH})\\1c&H0D1015&\\1a&H30&\\fad(50,160)\\p1}m 0 0 l ${badgeW - cut} 0 l ${badgeW - cut} ${meterH} l 0 ${meterH}{\\p0}`,
      );
      events.push(
        `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${badgeX},${badgeY + badgeH - meterH})\\1c${accentBgr}\\1a&H00&\\fscx0\\t(120,${120 + fillMs},0.38,\\fscx100)\\fad(60,160)\\p1}m 0 0 l ${badgeW - cut} 0 l ${badgeW - cut} ${meterH} l 0 ${meterH}{\\p0}`,
      );
      events.push(
        `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an5\\pos(${iconX + Math.round(iconSize / 2)},${iconY + Math.round(iconSize / 2)})\\1c${accentBgr}\\1a&H00&\\fscx40\\fscy40\\t(60,190,0.32,\\fscx114\\fscy114)\\t(190,280,0.45,\\fscx100\\fscy100)\\fad(60,160)\\p1}${trendArrowAssDraw(iconSize)}{\\p0}`,
      );
      const tx = iconX + iconSize + Math.round(18 * scaleFactor);
      const cyTitle = badgeY + Math.round(badgeH * (subtitle ? 0.34 : 0.47));
      events.push(
        `Dialogue: 4,${startT},${endT},HookText,,0,0,0,,{\\an4\\pos(${tx},${cyTitle})\\c${accentBgr}\\blur4\\t(0,160,0.36,\\blur0)\\fad(60,160)}${title}`,
      );
      if (subtitle) {
        const cySub = badgeY + Math.round(badgeH * 0.69);
        events.push(
          `Dialogue: 4,${startT},${endT},MgSub,,0,0,0,,{\\an4\\pos(${tx},${cySub})\\fad(100,160)}${subtitle}`,
        );
      }
    } else {
      // keyword_badge
      const badgeW = Math.round(outW * 0.66);
      const badgeH = Math.round(outH * (subtitle ? 0.068 : 0.050));
      const badgeX = Math.round((outW - badgeW) / 2);
      const badgeY = Math.round(outH * (isPortrait ? 0.665 : 0.135));
      const starSize = Math.round(badgeH * 0.44);
      const starX = badgeX + Math.round(22 * scaleFactor);
      const starY = badgeY + Math.round((badgeH - starSize) / 2);
      const topBarH = Math.max(4, Math.round(5 * scaleFactor));

      events.push(
        `Dialogue: 1,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${badgeX + 6},${badgeY + 9})\\1c&H000000&\\1a&H72&\\blur2\\fscx80\\fscy80\\t(0,130,0.32,\\fscx104\\fscy104)\\t(130,220,0.45,\\fscx100\\fscy100)\\fad(50,160)\\p1}${roundedRectAssDraw(badgeW, badgeH, rad8)}{\\p0}`,
      );
      events.push(
        `Dialogue: 2,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${badgeX},${badgeY})\\1c&H1B140F&\\1a&H10&\\bord2\\3c${accentBgr}\\3a&H35&\\fscx80\\fscy80\\t(0,130,0.32,\\fscx104\\fscy104)\\t(130,220,0.45,\\fscx100\\fscy100)\\fad(50,160)\\p1}${roundedRectAssDraw(badgeW, badgeH, rad8)}{\\p0}`,
      );
      events.push(
        `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an7\\pos(${badgeX + rad8},${badgeY})\\1c${accentBgr}\\1a&H00&\\fscx0\\t(50,280,0.34,\\fscx100)\\fad(50,160)\\p1}m 0 0 l ${badgeW - rad8 * 2} 0 l ${badgeW - rad8 * 2} ${topBarH} l 0 ${topBarH}{\\p0}`,
      );
      events.push(
        `Dialogue: 3,${startT},${endT},VectorGfx,,0,0,0,,{\\an5\\pos(${starX + Math.round(starSize / 2)},${starY + Math.round(starSize / 2)})\\1c${accentBgr}\\1a&H00&\\frz-45\\fscx30\\fscy30\\t(0,180,0.32,\\frz0\\fscx114\\fscy114)\\t(180,270,0.45,\\fscx100\\fscy100)\\fad(50,160)\\p1}${sparkStarAssDraw(starSize)}{\\p0}`,
      );
      const tx = starX + starSize + Math.round(16 * scaleFactor);
      const cyTitle = badgeY + Math.round(badgeH * (subtitle ? 0.36 : 0.5));
      events.push(
        `Dialogue: 4,${startT},${endT},HookText,,0,0,0,,{\\an4\\pos(${tx},${cyTitle})\\c${accentBgr}\\blur4\\t(0,160,0.36,\\blur0)\\fad(60,160)}${title}`,
      );
      if (subtitle) {
        const cySub = badgeY + Math.round(badgeH * 0.72);
        events.push(
          `Dialogue: 4,${startT},${endT},MgSub,,0,0,0,,{\\an4\\pos(${tx},${cySub})\\fad(90,160)}${subtitle}`,
        );
      }
    }
  }

  // 3. Zero-Lag Word-by-Word Kinetic Captions with Ease-Out Pop & Contrast Emphasis
  if (editScript.captionStyle !== 'none') {
    for (const phrase of remappedCaptions) {
      const clean = escapeAssText(phrase.text);
      if (!clean) continue;

      if (editScript.captionStyle === 'karaoke_bold') {
        const hasMatchingWords =
          phrase.words &&
          phrase.words.length > 0 &&
          phrase.words.map((w) => escapeAssText(w.word)).join(' ') === clean;
        const wordList = hasMatchingWords
          ? phrase.words!
          : buildWeightedWordTimings(clean, phrase.startSec, phrase.endSec);

        if (wordList.length > 0 && wordList[0].startSec > phrase.startSec + 0.04) {
          const preText = wordList.map((w) => escapeAssText(w.word)).join(' ');
          events.push(
            `Dialogue: 5,${formatAssTime(phrase.startSec)},${formatAssTime(wordList[0].startSec)},KaraokeBold,,0,0,0,,{\\fscx93\\fscy93\\t(0,65,0.35,\\fscx100\\fscy100)}${preText}`,
          );
        }

        for (let activeIdx = 0; activeIdx < wordList.length; activeIdx++) {
          const w = wordList[activeIdx];
          const sliceStart = Math.max(0, w.startSec);
          const nextStart =
            activeIdx < wordList.length - 1
              ? wordList[activeIdx + 1].startSec
              : Math.max(phrase.endSec, w.endSec);
          const sliceEnd = Math.max(sliceStart + 0.04, nextStart);

          const renderedTokens = wordList.map((tok, tIdx) => {
            const safeTok = escapeAssText(tok.word);
            if (tIdx === activeIdx) {
              return `{\\c&H000BB5F5&\\fscx110\\fscy110}${safeTok}{\\fscx100\\fscy100}`;
            }
            if (tIdx < activeIdx) {
              return `{\\c&H00FFFFFF&}${safeTok}`;
            }
            return `{\\c&H00D8E0EB&}${safeTok}`;
          });

          const entryPop =
            activeIdx === 0 ? `{\\fscx91\\fscy91\\t(0,65,0.34,\\fscx100\\fscy100)}` : '';
          events.push(
            `Dialogue: 5,${formatAssTime(sliceStart)},${formatAssTime(sliceEnd)},KaraokeBold,,0,0,0,,${entryPop}${renderedTokens.join(' ')}`,
          );
        }
      } else if (editScript.captionStyle === 'pop_clean') {
        const start = formatAssTime(phrase.startSec);
        const end = formatAssTime(phrase.endSec);
        const words = clean.split(/\s+/).filter(Boolean);
        const emp = phrase.emphasisWord?.toLowerCase().replace(/[^a-z0-9]/g, '');
        const styled = words
          .map((w) => {
            const norm = w.toLowerCase().replace(/[^a-z0-9]/g, '');
            if (emp && norm === emp) {
              return `{\\fnLiberation Serif\\i1\\c&H000BB5F5&\\fscx110\\fscy110}${w}{\\fn${fontName}\\i0\\c&H00FFFFFF&\\fscx100\\fscy100}`;
            }
            return w;
          })
          .join(' ');
        events.push(
          `Dialogue: 5,${start},${end},PopClean,,0,0,0,,{\\fscx86\\fscy86\\t(0,75,0.34,\\fscx104\\fscy104)\\t(75,140,0.45,\\fscx100\\fscy100)}${styled}`,
        );
      } else {
        const start = formatAssTime(phrase.startSec);
        const end = formatAssTime(phrase.endSec);
        events.push(`Dialogue: 5,${start},${end},MinimalBox,,0,0,0,,{\\fad(50,50)}${clean}`);
      }
    }
  }

  return header + events.join('\n') + '\n';
}

export function getOutputDimensions(
  aspectRatio: EditScript['aspectRatio'],
  quality: 'draft' | 'hd',
): { outW: number; outH: number } {
  if (aspectRatio === '1:1') {
    return quality === 'draft' ? { outW: 540, outH: 540 } : { outW: 1080, outH: 1080 };
  }
  if (aspectRatio === '16:9') {
    return quality === 'draft' ? { outW: 960, outH: 540 } : { outW: 1920, outH: 1080 };
  }
  return quality === 'draft' ? { outW: 540, outH: 960 } : { outW: 1080, outH: 1920 };
}

export function getColorFilter(preset: ColorGradePreset): string {
  switch (preset) {
    case 'studio_crisp':
      return ',eq=contrast=1.06:saturation=1.08:brightness=0.02';
    case 'cinematic_warm':
      return ',eq=contrast=1.10:saturation=1.10:gamma=0.97,colorbalance=rs=0.04:gs=0.01:bs=-0.04';
    case 'high_contrast':
      return ',eq=contrast=1.14:saturation=1.18:brightness=-0.01';
    default:
      return '';
  }
}

export function getFilmLookFilter(filmLook: FilmLook): string {
  switch (filmLook) {
    case 'cinematic_vignette':
      return ',vignette=PI/5,unsharp=5:5:0.45:5:5:0.0';
    case 'film_16mm':
      return ',vignette=PI/4.5,noise=alls=6:allf=t+u,eq=contrast=1.04:saturation=0.94';
    default:
      return ',unsharp=3:3:0.3:3:3:0.0';
  }
}

function resolveCropX(cropFocus: CropFocusMode, segCropX: number): number {
  if (cropFocus === 'left') return 0.15;
  if (cropFocus === 'center') return 0.5;
  if (cropFocus === 'right') return 0.85;
  return Math.min(1, Math.max(0, segCropX));
}

export function mapXfadeTransition(t: TransitionType): string {
  switch (t) {
    case 'smoothleft':
      return 'smoothleft';
    case 'smoothright':
      return 'smoothright';
    case 'wipeleft':
      return 'wipeleft';
    case 'slideup':
      return 'slideup';
    case 'fadewhite':
    case 'flash':
      return 'fadewhite';
    case 'circleopen':
      return 'circleopen';
    case 'dissolve':
      return 'dissolve';
    default:
      return 'fade';
  }
}

export function appendBeatMatchedSfx(params: {
  filterParts: string[];
  finalAudioPad: string;
  transitionTimestampsMs: number[];
  scheduledGraphics: MotionGraphicItem[];
  maxTotalSfx?: number;
}): string {
  const {
    filterParts,
    finalAudioPad,
    transitionTimestampsMs,
    scheduledGraphics,
    maxTotalSfx = 12,
  } = params;
  const sfxInputs: string[] = [];

  // 1. Tighter directional whooshes on transitions
  transitionTimestampsMs.slice(0, Math.min(6, maxTotalSfx)).forEach((ms, wIdx) => {
    const wLabel = `whoosh_${wIdx}`;
    filterParts.push(
      `anoisesrc=color=pink:amplitude=0.14:duration=0.18:sample_rate=44100,bandpass=f=1080:w=640,afade=t=in:ss=0:d=0.04,afade=t=out:st=0.06:d=0.12,aformat=sample_rates=44100:channel_layouts=stereo,adelay=${ms}|${ms}[${wLabel}]`,
    );
    sfxInputs.push(`[${wLabel}]`);
  });

  // 2. Card entrance pops + invert impacts + sequential step ticks
  for (let gIdx = 0; gIdx < scheduledGraphics.length; gIdx++) {
    if (sfxInputs.length >= maxTotalSfx) break;
    const mg = scheduledGraphics[gIdx];
    const startMs = Math.max(0, Math.round(mg.startSec * 1000));

    if (mg.type === 'polarity_invert') {
      const impLabel = `impact_${gIdx}`;
      filterParts.push(
        `sine=frequency=96:duration=0.15:sample_rate=44100,volume=0.14,afade=t=in:ss=0:d=0.008,afade=t=out:st=0.03:d=0.12,aformat=sample_rates=44100:channel_layouts=stereo,adelay=${startMs}|${startMs}[${impLabel}]`,
      );
      sfxInputs.push(`[${impLabel}]`);
      continue;
    }

    const popLabel = `pop_${gIdx}`;
    filterParts.push(
      `sine=frequency=780:duration=0.065:sample_rate=44100,volume=0.085,afade=t=in:ss=0:d=0.008,afade=t=out:st=0.015:d=0.05,aformat=sample_rates=44100:channel_layouts=stereo,adelay=${startMs}|${startMs}[${popLabel}]`,
    );
    sfxInputs.push(`[${popLabel}]`);

    // Subtle soft UI tick for sequential node/row/tile steps when under SFX cap
    if (
      mg.type === 'list_cascade' ||
      mg.type === 'stacked_rows' ||
      mg.type === 'step_grid' ||
      mg.type === 'flow_pipeline'
    ) {
      const items = parseMgItems(mg, 4);
      const count = Math.max(1, items.length);
      const durMs = Math.max(400, Math.round((mg.endSec - mg.startSec) * 1000));
      const stepMs = Math.round((durMs * 0.68) / count);
      for (let sIdx = 1; sIdx < Math.min(3, count); sIdx++) {
        if (sfxInputs.length >= maxTotalSfx) break;
        const tickMs = startMs + 110 + sIdx * stepMs;
        const tickLabel = `tick_${gIdx}_${sIdx}`;
        filterParts.push(
          `sine=frequency=1380:duration=0.032:sample_rate=44100,volume=0.045,afade=t=in:ss=0:d=0.004,afade=t=out:st=0.008:d=0.024,aformat=sample_rates=44100:channel_layouts=stereo,adelay=${tickMs}|${tickMs}[${tickLabel}]`,
        );
        sfxInputs.push(`[${tickLabel}]`);
      }
    }
  }

  if (sfxInputs.length === 0) return finalAudioPad;
  filterParts.push(
    `${finalAudioPad}${sfxInputs.join('')}amix=inputs=${1 + sfxInputs.length}:duration=first:normalize=0[aout]`,
  );
  return '[aout]';
}

function buildCropXExpr(
  cropFocus: CropFocusMode,
  segCropX: number,
  segCropXEnd: number | undefined,
  rawDur: number,
): string {
  const startX = resolveCropX(cropFocus, segCropX);
  const endX =
    cropFocus === 'auto' && typeof segCropXEnd === 'number'
      ? resolveCropX(cropFocus, segCropXEnd)
      : startX;
  const delta = endX - startX;
  if (Math.abs(delta) < 0.04 || rawDur < 0.6) {
    return `(iw-ow)*${startX.toFixed(3)}`;
  }
  return `(iw-ow)*(${startX.toFixed(3)}+(${delta.toFixed(3)})*min(1,max(0,t/${rawDur.toFixed(3)})))`;
}

export async function renderEditScript(params: {
  sourcePath: string;
  workDir: string;
  mediaInfo: MediaInfo;
  editScript: EditScript;
  outputPath: string;
  quality: 'draft' | 'hd';
  clipIdSuffix?: string;
}): Promise<void> {
  const { sourcePath, workDir, mediaInfo, editScript, outputPath, quality, clipIdSuffix } = params;
  const { outW, outH } = getOutputDimensions(editScript.aspectRatio, quality);
  const targetAspect = outW / outH;
  const colorFilter = getColorFilter(editScript.colorPreset);
  const filmLookFilter = getFilmLookFilter(editScript.filmLook || 'clean');

  const { entries, totalOutDuration } = computeTimeline(editScript.segments, mediaInfo);
  const remappedCaptions = remapCaptionsToEditedTimeline(editScript, entries);
  const scheduledGraphics = remapMotionGraphicsToTimeline(editScript, entries, totalOutDuration);

  const fileTag = clipIdSuffix ? `${quality}_${clipIdSuffix}` : quality;
  const assPath = path.join(workDir, `captions_${fileTag}.ass`);
  const assContent = buildAssSubtitles(
    editScript,
    remappedCaptions,
    scheduledGraphics,
    outW,
    outH,
    totalOutDuration,
  );
  fs.writeFileSync(assPath, assContent, 'utf8');

  const filterParts: string[] = [];
  const inputArgs: string[] = [];
  const hasRealAudio = mediaInfo.hasAudio;
  const ssScale = quality === 'hd' ? 1.0 : 1.25;

  // 1. Input-seek each cut segment cleanly (-ss before -i skips decoding earlier video!)
  entries.forEach((entry, idx) => {
    const { seg, srcStart, srcEnd, speed, rawDur } = entry;
    const seekOffset = Math.max(0, Math.round((srcStart - 0.15) * 1000) / 1000);
    const localStart = Math.max(0, srcStart - seekOffset);
    const localEnd = Math.max(localStart + 0.3, srcEnd - seekOffset);
    const readDur = Math.max(0.5, localEnd + 0.35);

    inputArgs.push(
      '-ss',
      seekOffset.toFixed(3),
      '-t',
      readDur.toFixed(3),
      '-i',
      sourcePath,
    );

    const isPortraitTalkingHead =
      mediaInfo.width / Math.max(1, mediaInfo.height) < 0.78 &&
      editScript.detectedCategory === 'talking_head';
    const zoom = Math.min(isPortraitTalkingHead ? 1.05 : 1.3, Math.max(1.0, seg.zoomPunch || 1));
    const cropXExpr = buildCropXExpr(
      editScript.cropFocus,
      seg.cropX ?? 0.5,
      seg.cropXEnd,
      rawDur,
    );
    const vLabel = `v${idx}`;
    const aLabel = `a${idx}`;

    let geometryFilter = '';
    if (editScript.cropFocus === 'gaming_split' && editScript.aspectRatio === '9:16') {
      const topH = Math.round(outH * 0.38);
      const botH = outH - topH;
      geometryFilter =
        `split=2[gcam_${idx}][gplay_${idx}];` +
        `[gcam_${idx}]crop=iw*0.32:ih*0.38:iw*0.02:ih*0.04,scale=${outW}:${topH}:force_original_aspect_ratio=increase,crop=${outW}:${topH}[top_${idx}];` +
        `[gplay_${idx}]scale=${outW}:${botH}:force_original_aspect_ratio=increase,crop=${outW}:${botH}[bot_${idx}];` +
        `[top_${idx}][bot_${idx}]vstack=inputs=2`;
    } else if (seg.stageLayout === 'split_stage' && editScript.aspectRatio === '9:16') {
      const pipW = Math.round((outW * 0.80) / 2) * 2;
      const pipH = Math.round((outH * 0.31) / 2) * 2;
      const innerW = pipW - 6;
      const innerH = pipH - 6;
      const pipX = Math.round((outW - pipW) / 2);
      const pipY = Math.round(outH * 0.49);
      const pipAspect = innerW / innerH;
      const pipCrop =
        `crop='if(gt(iw/ih,${pipAspect.toFixed(4)}),ih*${pipAspect.toFixed(4)},iw)'` +
        `:'if(gt(iw/ih,${pipAspect.toFixed(4)}),ih,iw/${pipAspect.toFixed(4)})'` +
        `:'${cropXExpr}'` +
        `:'(ih-oh)*0.24'`;
      const gridCell = Math.max(24, Math.round(outW * 0.045));
      filterParts.push(
        `color=c=#11151E:s=${outW}x${outH}:r=30:d=${(rawDur + 0.35).toFixed(4)},drawgrid=w=${gridCell}:h=${gridCell}:t=1:c=0x1E2636@0.55[stage_${idx}]`,
      );
      filterParts.push(
        `[${idx}:v]trim=start=${localStart.toFixed(4)}:end=${localEnd.toFixed(4)},setpts=(PTS-STARTPTS)/${speed.toFixed(4)},fps=30,${pipCrop},scale=${innerW}:${innerH}:flags=lanczos,pad=${pipW}:${pipH}:3:3:color=#334155,tpad=stop_mode=clone:stop_duration=0.25,trim=duration=${rawDur.toFixed(4)},setpts=PTS-STARTPTS[pip_${idx}]`,
      );
      filterParts.push(
        `[stage_${idx}][pip_${idx}]overlay=${pipX}:${pipY}:shortest=1,trim=duration=${rawDur.toFixed(4)},setpts=PTS-STARTPTS,settb=AVTB,setsar=1,format=yuv420p[${vLabel}]`,
      );
      geometryFilter = '';
    } else if (seg.cameraMotion && seg.cameraMotion !== 'static' && rawDur >= 1.0) {
      const totalFrames = Math.max(15, Math.round(rawDur * 30));
      const baseCrop =
        `crop='if(gt(iw/ih,${targetAspect.toFixed(4)}),ih*${targetAspect.toFixed(4)},iw)'` +
        `:'if(gt(iw/ih,${targetAspect.toFixed(4)}),ih,iw/${targetAspect.toFixed(4)})'` +
        `:'${cropXExpr}'` +
        `:'(ih-oh)*0.36'`;
      const ssW = Math.round((outW * ssScale) / 2) * 2;
      const ssH = Math.round((outH * ssScale) / 2) * 2;
      const maxAmp = isPortraitTalkingHead ? 0.045 : 0.12;
      const panZoom = isPortraitTalkingHead ? 1.04 : 1.11;
      let zpExpr = '';
      if (seg.cameraMotion === 'push_in' || (isPortraitTalkingHead && (seg.cameraMotion === 'pan_left' || seg.cameraMotion === 'pan_right'))) {
        zpExpr = `zoompan=z='1+${maxAmp}*(on/${totalFrames})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${outW}x${outH}:fps=30`;
      } else if (seg.cameraMotion === 'pull_out') {
        zpExpr = `zoompan=z='${(1 + maxAmp).toFixed(3)}-${maxAmp}*(on/${totalFrames})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${outW}x${outH}:fps=30`;
      } else if (seg.cameraMotion === 'pan_left') {
        zpExpr = `zoompan=z='${panZoom}':x='(iw-iw/zoom)*(1-on/${totalFrames})':y='ih/2-(ih/zoom/2)':d=1:s=${outW}x${outH}:fps=30`;
      } else {
        zpExpr = `zoompan=z='${panZoom}':x='(iw-iw/zoom)*(on/${totalFrames})':y='ih/2-(ih/zoom/2)':d=1:s=${outW}x${outH}:fps=30`;
      }
      geometryFilter = `${baseCrop},scale=${ssW}:${ssH}:flags=bilinear,${zpExpr}`;
    } else {
      const cropFilter =
        `crop='if(gt(iw/ih,${targetAspect.toFixed(4)}),ih*${targetAspect.toFixed(4)}/${zoom.toFixed(3)},iw/${zoom.toFixed(3)})'` +
        `:'if(gt(iw/ih,${targetAspect.toFixed(4)}),ih/${zoom.toFixed(3)},iw/${targetAspect.toFixed(4)}/${zoom.toFixed(3)})'` +
        `:'${cropXExpr}'` +
        `:'(ih-oh)*0.36'`;
      geometryFilter = `${cropFilter},scale=${outW}:${outH}:flags=lanczos`;
    }

    if (geometryFilter) {
      filterParts.push(
        `[${idx}:v]trim=start=${localStart.toFixed(4)}:end=${localEnd.toFixed(4)},setpts=(PTS-STARTPTS)/${speed.toFixed(4)},fps=30,${geometryFilter},tpad=stop_mode=clone:stop_duration=0.25,trim=duration=${rawDur.toFixed(4)},setpts=PTS-STARTPTS,settb=AVTB,setsar=1,format=yuv420p[${vLabel}]`,
      );
    }

    if (hasRealAudio) {
      const microFade =
        entry.overlapIn === 0
          ? `,afade=t=in:st=0:d=0.012,afade=t=out:st=${Math.max(0, rawDur - 0.012).toFixed(4)}:d=0.012`
          : '';
      filterParts.push(
        `[${idx}:a]atrim=start=${localStart.toFixed(4)}:end=${localEnd.toFixed(4)},asetpts=PTS-STARTPTS,atempo=${speed.toFixed(4)},aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,apad,atrim=duration=${rawDur.toFixed(4)},asetpts=PTS-STARTPTS${microFade}[${aLabel}]`,
      );
    } else {
      filterParts.push(
        `anullsrc=channel_layout=stereo:sample_rate=44100,atrim=duration=${rawDur.toFixed(4)}[${aLabel}]`,
      );
    }
  });

  // 2. Chain segments using tight xfade + acrossfade transitions (or hard concat when overlapIn === 0)
  let currentV = '[v0]';
  let currentA = '[a0]';
  const transitionTimestampsMs: number[] = [];

  for (let i = 1; i < entries.length; i++) {
    const entry = entries[i];
    const nextV = `[v_${i}_acc]`;
    const nextA = `[a_${i}_acc]`;

    if (entry.overlapIn > 0 && entry.transitionType !== 'cut') {
      const xfadeName = mapXfadeTransition(entry.transitionType);
      const offsetSec = Math.max(0.05, entry.timelineStartSec);
      transitionTimestampsMs.push(Math.max(0, Math.round(offsetSec * 1000)));
      filterParts.push(
        `${currentV}[v${i}]xfade=transition=${xfadeName}:duration=${entry.overlapIn.toFixed(3)}:offset=${offsetSec.toFixed(3)}${nextV}`,
      );
      filterParts.push(
        `${currentA}[a${i}]acrossfade=d=${entry.overlapIn.toFixed(3)}:c1=tri:c2=tri${nextA}`,
      );
    } else {
      filterParts.push(`${currentV}[v${i}]concat=n=2:v=1:a=0${nextV}`);
      filterParts.push(`${currentA}[a${i}]concat=n=2:v=0:a=1${nextA}`);
    }

    currentV = nextV;
    currentA = nextA;
  }

  // 3. Apply color grading, film look, and ASS vector motion graphics, progress bar + captions
  const escapedAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');

  filterParts.push(
    `${currentV}null${colorFilter}${filmLookFilter},ass='${escapedAss}'[vout]`,
  );

  // 4. Audio loudness normalization (resampled back to 44.1kHz stereo) + event-matched SFX
  let finalAudioPad = currentA;
  if (hasRealAudio && editScript.audioNormalize) {
    filterParts.push(
      `${finalAudioPad}loudnorm=I=-14:TP=-1.5:LRA=11,aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo[anorm]`,
    );
    finalAudioPad = '[anorm]';
  }

  if (editScript.sfxEnabled) {
    finalAudioPad = appendBeatMatchedSfx({
      filterParts,
      finalAudioPad,
      transitionTimestampsMs,
      scheduledGraphics,
      maxTotalSfx: 12,
    });
  }

  const filterScriptPath = path.join(workDir, `filter_${fileTag}.txt`);
  fs.writeFileSync(filterScriptPath, filterParts.join(';\n'), 'utf8');

  const preset = quality === 'draft' ? 'ultrafast' : 'superfast';
  const crf = quality === 'draft' ? '26' : '21';
  const rateControlArgs =
    quality === 'hd' ? ['-maxrate', '6M', '-bufsize', '12M'] : [];

  const tmpOutputPath = `${outputPath}.tmp.mp4`;
  await runProcess('ffmpeg', [
    '-y',
    '-threads',
    '2',
    '-filter_complex_threads',
    '1',
    ...inputArgs,
    '-filter_complex_script',
    filterScriptPath,
    '-map',
    '[vout]',
    '-map',
    finalAudioPad,
    '-c:v',
    'libx264',
    '-preset',
    preset,
    '-crf',
    crf,
    ...rateControlArgs,
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    quality === 'draft' ? '128k' : '192k',
    '-max_muxing_queue_size',
    '1024',
    '-movflags',
    '+faststart',
    tmpOutputPath,
  ]);
  fs.renameSync(tmpOutputPath, outputPath);
}

export async function renderMontageEditScript(params: {
  audioPath: string;
  audioStartSec: number;
  stockDir: string;
  montageCandidates: MontageClipCandidate[];
  workDir: string;
  editScript: EditScript;
  outputPath: string;
  quality: 'draft' | 'hd';
}): Promise<void> {
  const {
    audioPath,
    audioStartSec,
    stockDir,
    montageCandidates,
    workDir,
    editScript,
    outputPath,
    quality,
  } = params;

  const { outW, outH } = getOutputDimensions(editScript.aspectRatio, quality);
  const targetAspect = outW / outH;
  const colorFilter = getColorFilter(editScript.colorPreset);
  const filmLookFilter = getFilmLookFilter(editScript.filmLook || 'clean');

  const candidateMap = new Map<string, MontageClipCandidate>();
  for (const c of montageCandidates) {
    candidateMap.set(c.id, c);
  }
  const fallbackCandidate = montageCandidates[0];
  if (!fallbackCandidate) {
    throw new Error('No cached stock clips available for montage rendering.');
  }

  interface MontageTimelineEntry {
    seg: CutSegment;
    clipPath: string;
    srcStart: number;
    srcEnd: number;
    srcDur: number;
    rawDur: number;
    overlapIn: number;
    transitionType: TransitionType;
    timelineStartSec: number;
    timelineEndSec: number;
    setptsExpr: string;
  }

  const entries: MontageTimelineEntry[] = [];
  let accDuration = 0;

  for (let i = 0; i < editScript.segments.length; i++) {
    const seg = editScript.segments[i];
    const cand =
      (seg.sourceClipId ? candidateMap.get(seg.sourceClipId) : undefined) ||
      montageCandidates[i % montageCandidates.length] ||
      fallbackCandidate;
    const clipPath = path.join(stockDir, cand.localFilename);
    if (!fs.existsSync(clipPath)) continue;

    const maxClipDur = Math.max(0.6, cand.durationSec || 8);
    const srcStart = Math.max(0, Math.min(maxClipDur - 0.36, seg.startSec || 0));
    const srcEnd = Math.max(srcStart + 0.34, Math.min(maxClipDur, seg.endSec || maxClipDur));
    const srcDur = srcEnd - srcStart;

    const baseSpeed = Math.min(1.5, Math.max(0.65, seg.speed || 1.0));
    let rawDurFloat = srcDur / baseSpeed;
    let setptsExpr = `(PTS-STARTPTS)/${baseSpeed.toFixed(4)}`;

    // Continuous piecewise CapCut-style velocity curve (monotonic TB math)
    if (seg.velocityCurve === 'ramp_in' && srcDur >= 0.78) {
      const t0 = srcDur * 0.35;
      const s1 = 1.38;
      const s2 = 0.85;
      rawDurFloat = t0 / s1 + (srcDur - t0) / s2;
      setptsExpr = `'if(lt(T,${t0.toFixed(4)}),T/${s1.toFixed(3)},${(t0 / s1).toFixed(4)}+(T-${t0.toFixed(4)})/${s2.toFixed(3)})/TB'`;
    } else if (seg.velocityCurve === 'ramp_out' && srcDur >= 0.78) {
      const t0 = srcDur * 0.65;
      const s1 = 0.88;
      const s2 = 1.4;
      rawDurFloat = t0 / s1 + (srcDur - t0) / s2;
      setptsExpr = `'if(lt(T,${t0.toFixed(4)}),T/${s1.toFixed(3)},${(t0 / s1).toFixed(4)}+(T-${t0.toFixed(4)})/${s2.toFixed(3)})/TB'`;
    }

    const rawFrames = Math.max(10, Math.round(rawDurFloat * 30));
    const rawDur = rawFrames / 30;

    let overlapIn = 0;
    let transitionType: TransitionType = seg.transitionIn || 'cut';
    if (entries.length > 0 && transitionType !== 'cut') {
      const prevDur = entries[entries.length - 1].rawDur;
      if (prevDur >= 0.36 && rawDur >= 0.36) {
        const rawOverlap = Math.min(0.10, prevDur * 0.15, rawDur * 0.15);
        const overlapFrames = Math.round(rawOverlap * 30);
        overlapIn = overlapFrames / 30;
        if (overlapFrames < 2 || prevDur - overlapIn < 0.2 || rawDur - overlapIn < 0.2) {
          overlapIn = 0;
          transitionType = 'cut';
        }
      } else {
        transitionType = 'cut';
      }
    } else {
      transitionType = 'cut';
    }

    const timelineStartSec = Math.max(0, accDuration - overlapIn);
    const timelineEndSec = timelineStartSec + rawDur;
    accDuration = timelineEndSec;

    entries.push({
      seg,
      clipPath,
      srcStart,
      srcEnd,
      srcDur,
      rawDur,
      overlapIn,
      transitionType,
      timelineStartSec,
      timelineEndSec,
      setptsExpr,
    });
  }

  if (entries.length === 0) {
    throw new Error('No valid montage clip segments found to render.');
  }

  const totalOutDuration = Math.max(1.0, accDuration);

  // Montage motionGraphics already live directly on output timeline [0..totalOutDuration]
  const scheduledGraphics = (editScript.motionGraphicsEnabled ? editScript.motionGraphics || [] : [])
    .filter((mg) => mg.type !== 'hook_card' && mg.startSec < totalOutDuration - 0.4)
    .map((mg) => ({
      ...mg,
      startSec: Math.max(0.15, mg.startSec),
      endSec: Math.min(totalOutDuration - 0.1, Math.max(mg.startSec + 0.9, mg.endSec)),
    }));

  const assPath = path.join(workDir, `captions_montage_${quality}.ass`);
  const assContent = buildAssSubtitles(
    editScript,
    editScript.captions || [],
    scheduledGraphics,
    outW,
    outH,
    totalOutDuration,
  );
  fs.writeFileSync(assPath, assContent, 'utf8');

  const ssScale = quality === 'hd' ? 1.0 : 1.25;
  const buildEntryFilters = (
    subset: MontageTimelineEntry[],
    filterParts: string[],
    inputArgs: string[],
  ) => {
    subset.forEach((entry, idx) => {
      const { seg, clipPath, srcStart, srcEnd, rawDur, setptsExpr } = entry;
      const seekOffset = Math.max(0, Math.round((srcStart - 0.1) * 1000) / 1000);
      const localStart = Math.max(0, srcStart - seekOffset);
      const localEnd = Math.max(localStart + 0.3, srcEnd - seekOffset);
      const readDur = Math.max(0.5, localEnd + 0.3);

      inputArgs.push(
        '-ss',
        seekOffset.toFixed(3),
        '-t',
        readDur.toFixed(3),
        '-i',
        clipPath,
      );

      const cropXExpr = buildCropXExpr(
        editScript.cropFocus,
        seg.cropX ?? 0.5,
        seg.cropXEnd,
        rawDur,
      );
      const vLabel = `v${idx}`;
      const flashFilter = seg.flashIn
        ? `,eq=brightness=0.28:contrast=1.18:enable='between(t,0,0.08)'`
        : '';

      let geometryFilter = '';
      if (seg.cameraMotion && seg.cameraMotion !== 'static' && rawDur >= 0.8) {
        const totalFrames = Math.max(12, Math.round(rawDur * 30));
        const baseCrop =
          `crop='if(gt(iw/ih,${targetAspect.toFixed(4)}),ih*${targetAspect.toFixed(4)},iw)'` +
          `:'if(gt(iw/ih,${targetAspect.toFixed(4)}),ih,iw/${targetAspect.toFixed(4)})'` +
          `:'${cropXExpr}'` +
          `:'(ih-oh)*0.36'`;
        const ssW = Math.round((outW * ssScale) / 2) * 2;
        const ssH = Math.round((outH * ssScale) / 2) * 2;
        const maxAmp = 0.08;
        let zpExpr = '';
        if (seg.cameraMotion === 'pull_out') {
          zpExpr = `zoompan=z='${(1 + maxAmp).toFixed(3)}-${maxAmp}*(on/${totalFrames})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${outW}x${outH}:fps=30`;
        } else if (seg.cameraMotion === 'pan_left') {
          zpExpr = `zoompan=z='1.08':x='(iw-iw/zoom)*(1-on/${totalFrames})':y='ih/2-(ih/zoom/2)':d=1:s=${outW}x${outH}:fps=30`;
        } else if (seg.cameraMotion === 'pan_right') {
          zpExpr = `zoompan=z='1.08':x='(iw-iw/zoom)*(on/${totalFrames})':y='ih/2-(ih/zoom/2)':d=1:s=${outW}x${outH}:fps=30`;
        } else {
          zpExpr = `zoompan=z='1+${maxAmp}*(on/${totalFrames})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${outW}x${outH}:fps=30`;
        }
        geometryFilter = `${baseCrop},scale=${ssW}:${ssH}:flags=bilinear,${zpExpr}`;
      } else {
        const zoom = Math.min(1.18, Math.max(1.0, seg.zoomPunch || 1.04));
        const cropFilter =
          `crop='if(gt(iw/ih,${targetAspect.toFixed(4)}),ih*${targetAspect.toFixed(4)}/${zoom.toFixed(3)},iw/${zoom.toFixed(3)})'` +
          `:'if(gt(iw/ih,${targetAspect.toFixed(4)}),ih/${zoom.toFixed(3)},iw/${targetAspect.toFixed(4)}/${zoom.toFixed(3)})'` +
          `:'${cropXExpr}'` +
          `:'(ih-oh)*0.36'`;
        geometryFilter = `${cropFilter},scale=${outW}:${outH}:flags=lanczos`;
      }

      filterParts.push(
        `[${idx}:v]trim=start=${localStart.toFixed(4)}:end=${localEnd.toFixed(4)},setpts=${setptsExpr},fps=30,${geometryFilter}${flashFilter},tpad=stop_mode=clone:stop_duration=0.25,trim=duration=${rawDur.toFixed(4)},setpts=PTS-STARTPTS,settb=AVTB,setsar=1,format=yuv420p[${vLabel}]`,
      );
    });
  };

  const transitionTimestampsMs: number[] = [];
  for (let i = 1; i < entries.length; i++) {
    if (entries[i].overlapIn > 0 && entries[i].transitionType !== 'cut') {
      transitionTimestampsMs.push(Math.max(0, Math.round(entries[i].timelineStartSec * 1000)));
    }
  }

  const tempChunkFiles: string[] = [];
  const tempScriptFiles: string[] = [];

  try {
    const filterParts: string[] = [];
    const inputArgs: string[] = [];
    let currentV = '[v0]';

    if (entries.length <= 16) {
      buildEntryFilters(entries, filterParts, inputArgs);
      for (let i = 1; i < entries.length; i++) {
        const entry = entries[i];
        const nextV = `[v_${i}_acc]`;
        if (entry.overlapIn > 0 && entry.transitionType !== 'cut') {
          const xfadeName = mapXfadeTransition(entry.transitionType);
          const offsetSec = Math.max(0.05, entry.timelineStartSec);
          filterParts.push(
            `${currentV}[v${i}]xfade=transition=${xfadeName}:duration=${entry.overlapIn.toFixed(3)}:offset=${offsetSec.toFixed(3)}${nextV}`,
          );
        } else {
          filterParts.push(`${currentV}[v${i}]concat=n=2:v=1:a=0${nextV}`);
        }
        currentV = nextV;
      }
    } else {
      // Chunked two-stage FFmpeg compilation keeps peak RAM low for 40-100+ every-beat cuts
      const BATCH_SIZE = 12;
      interface ChunkInfo {
        path: string;
        firstEntry: MontageTimelineEntry;
      }
      const chunks: ChunkInfo[] = [];

      for (let start = 0; start < entries.length; start += BATCH_SIZE) {
        const subset = entries.slice(start, start + BATCH_SIZE);
        const chunkIdx = chunks.length;
        const chunkPath = path.join(workDir, `montage_chunk_${quality}_${chunkIdx}.mp4`);
        const chunkFilterPath = path.join(workDir, `filter_montage_chunk_${quality}_${chunkIdx}.txt`);
        tempChunkFiles.push(chunkPath);
        tempScriptFiles.push(chunkFilterPath);

        const cFilterParts: string[] = [];
        const cInputArgs: string[] = [];
        buildEntryFilters(subset, cFilterParts, cInputArgs);

        const baseTimelineStart = subset[0].timelineStartSec;
        let cCurrentV = '[v0]';
        for (let j = 1; j < subset.length; j++) {
          const entry = subset[j];
          const nextV = `[cv_${j}]`;
          if (entry.overlapIn > 0 && entry.transitionType !== 'cut') {
            const xfadeName = mapXfadeTransition(entry.transitionType);
            const localOffsetSec = Math.max(0.05, entry.timelineStartSec - baseTimelineStart);
            cFilterParts.push(
              `${cCurrentV}[v${j}]xfade=transition=${xfadeName}:duration=${entry.overlapIn.toFixed(3)}:offset=${localOffsetSec.toFixed(3)}${nextV}`,
            );
          } else {
            cFilterParts.push(`${cCurrentV}[v${j}]concat=n=2:v=1:a=0${nextV}`);
          }
          cCurrentV = nextV;
        }
        cFilterParts.push(`${cCurrentV}settb=AVTB,fps=30,format=yuv420p[chunkout]`);
        fs.writeFileSync(chunkFilterPath, cFilterParts.join(';\n'), 'utf8');

        await runProcess('ffmpeg', [
          '-y',
          '-threads',
          '2',
          '-filter_complex_threads',
          '1',
          ...cInputArgs,
          '-filter_complex_script',
          chunkFilterPath,
          '-map',
          '[chunkout]',
          '-an',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          quality === 'hd' ? '15' : '18',
          '-pix_fmt',
          'yuv420p',
          chunkPath,
        ]);

        chunks.push({ path: chunkPath, firstEntry: subset[0] });
      }

      chunks.forEach((ch, idx) => {
        inputArgs.push('-i', ch.path);
        filterParts.push(`[${idx}:v]fps=30,setpts=PTS-STARTPTS,settb=AVTB,setsar=1,format=yuv420p[v${idx}]`);
      });

      currentV = '[v0]';
      for (let idx = 1; idx < chunks.length; idx++) {
        const boundary = chunks[idx].firstEntry;
        const nextV = `[vc_${idx}]`;
        if (boundary.overlapIn > 0 && boundary.transitionType !== 'cut') {
          const xfadeName = mapXfadeTransition(boundary.transitionType);
          const offsetSec = Math.max(0.05, boundary.timelineStartSec);
          filterParts.push(
            `${currentV}[v${idx}]xfade=transition=${xfadeName}:duration=${boundary.overlapIn.toFixed(3)}:offset=${offsetSec.toFixed(3)}${nextV}`,
          );
        } else {
          filterParts.push(`${currentV}[v${idx}]concat=n=2:v=1:a=0${nextV}`);
        }
        currentV = nextV;
      }
    }

    // Add master music audio track as the final FFmpeg input
    const audioInputIdx = entries.length <= 16 ? entries.length : Math.ceil(entries.length / 12);
    inputArgs.push(
      '-ss',
      Math.max(0, audioStartSec).toFixed(3),
      '-t',
      (totalOutDuration + 0.5).toFixed(3),
      '-i',
      audioPath,
    );

    const escapedAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');
    filterParts.push(
      `${currentV}null${colorFilter}${filmLookFilter},ass='${escapedAss}'[vout]`,
    );

    // Master music track normalized at full volume with async sample clock sync
    const fadeOutSt = Math.max(0.2, totalOutDuration - 0.55);
    filterParts.push(
      `[${audioInputIdx}:a]atrim=duration=${totalOutDuration.toFixed(4)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.10,afade=t=out:st=${fadeOutSt.toFixed(4)}:d=0.55,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=44100:async=1,aformat=sample_rates=44100:channel_layouts=stereo[amaster]`,
    );

    let finalAudioPad = '[amaster]';
    if (editScript.sfxEnabled) {
      finalAudioPad = appendBeatMatchedSfx({
        filterParts,
        finalAudioPad,
        transitionTimestampsMs,
        scheduledGraphics,
        maxTotalSfx: 12,
      });
    }

    const filterScriptPath = path.join(workDir, `filter_montage_${quality}.txt`);
    fs.writeFileSync(filterScriptPath, filterParts.join(';\n'), 'utf8');

    const preset = quality === 'draft' ? 'ultrafast' : 'superfast';
    const crf = quality === 'draft' ? '26' : '21';
    const rateControlArgs =
      quality === 'hd' ? ['-maxrate', '6M', '-bufsize', '12M'] : [];

    const tmpOutputPath = `${outputPath}.tmp.mp4`;
    await runProcess('ffmpeg', [
      '-y',
      '-threads',
      '2',
      '-filter_complex_threads',
      '1',
      ...inputArgs,
      '-filter_complex_script',
      filterScriptPath,
      '-map',
      '[vout]',
      '-map',
      finalAudioPad,
      '-c:v',
      'libx264',
      '-preset',
      preset,
      '-crf',
      crf,
      ...rateControlArgs,
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      quality === 'draft' ? '160k' : '256k',
      '-max_muxing_queue_size',
      '1024',
      '-movflags',
      '+faststart',
      tmpOutputPath,
    ]);
    fs.renameSync(tmpOutputPath, outputPath);
  } finally {
    for (const p of [...tempChunkFiles, ...tempScriptFiles]) {
      if (fs.existsSync(p)) fs.rmSync(p, { force: true });
    }
  }
}
