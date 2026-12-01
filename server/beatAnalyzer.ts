import { spawn } from 'child_process';
import type { BeatMarker } from '../src/types/editor.ts';
import { runProcess } from './mediaPipeline.ts';

const SAMPLE_RATE = 22050;
const HOP_SAMPLES = 512; // ~23.22 ms per frame

export async function probeAudioDuration(audioPath: string): Promise<number> {
  const { stdout } = await runProcess('ffprobe', [
    '-v',
    'quiet',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    audioPath,
  ]);
  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; duration?: string }>;
  };
  const audioStream = parsed.streams?.find((s) => s.codec_type === 'audio');
  if (!audioStream) {
    throw new Error('The uploaded file does not contain a readable audio track.');
  }
  const dur = Number(parsed.format?.duration || audioStream.duration || 0);
  if (!Number.isFinite(dur) || dur < 3) {
    throw new Error('Audio track is too short (minimum 3 seconds).');
  }
  return Math.round(dur * 100) / 100;
}

function decodeAudioMonoPcm(audioPath: string, maxSec = 240): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'ffmpeg',
      [
        '-v',
        'error',
        '-t',
        String(maxSec),
        '-i',
        audioPath,
        '-vn',
        '-f',
        'f32le',
        '-ac',
        '1',
        '-ar',
        String(SAMPLE_RATE),
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    const chunks: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`FFmpeg audio decode failed (${code}): ${stderr.slice(-400)}`));
        return;
      }
      const buf = Buffer.concat(chunks);
      const alignedLen = buf.byteLength - (buf.byteLength % 4);
      const copy = new Uint8Array(alignedLen);
      copy.set(buf.subarray(0, alignedLen));
      resolve(new Float32Array(copy.buffer));
    });
  });
}

function estimateBpm(flux: Float32Array, hopSec: number): number {
  const minLag = Math.max(4, Math.round(60 / 172 / hopSec));
  const maxLag = Math.min(flux.length - 1, Math.round(60 / 72 / hopSec));
  if (maxLag <= minLag) return 120;

  let bestLag = Math.round((minLag + maxLag) / 2);
  let bestScore = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    const limit = flux.length - lag;
    for (let i = 0; i < limit; i++) {
      sum += flux[i] * flux[i + lag];
    }
    const norm = sum / Math.max(1, limit);
    if (norm > bestScore) {
      bestScore = norm;
      bestLag = lag;
    }
  }

  let bpm = 60 / (bestLag * hopSec);
  while (bpm < 80) bpm *= 2;
  while (bpm > 168) bpm /= 2;
  return Math.round(bpm);
}

function estimateBeatPhaseSec(
  flux: Float32Array,
  hopSec: number,
  bpm: number,
): number {
  const beatPeriod = 60 / Math.max(70, bpm);
  const numFrames = flux.length;
  const totalSec = numFrames * hopSec;
  const stepSec = 0.01;
  let bestPhase = 0;
  let bestScore = -1;

  for (let phi = 0; phi < beatPeriod; phi += stepSec) {
    let score = 0;
    let count = 0;
    for (let t = phi; t < totalSec - hopSec * 2; t += beatPeriod) {
      const idx = Math.round(t / hopSec);
      const lo = Math.max(0, idx - 1);
      const hi = Math.min(numFrames - 1, idx + 1);
      let peak = 0;
      for (let j = lo; j <= hi; j++) {
        if (flux[j] > peak) peak = flux[j];
      }
      score += peak;
      count++;
    }
    const avg = count > 0 ? score / count : 0;
    if (avg > bestScore) {
      bestScore = avg;
      bestPhase = phi;
    }
  }

  return Math.round(bestPhase * 1000) / 1000;
}

export async function analyzeAudioBeats(
  audioPath: string,
  targetDurationSec: number,
): Promise<{
  durationSec: number;
  bpm: number;
  beatPhaseSec: number;
  beatMarkers: BeatMarker[];
  bestWindowStartSec: number;
}> {
  const durationSec = await probeAudioDuration(audioPath);
  const samples = await decodeAudioMonoPcm(audioPath, Math.min(240, Math.ceil(durationSec) + 2));

  const hopSec = HOP_SAMPLES / SAMPLE_RATE;
  const numFrames = Math.floor(samples.length / HOP_SAMPLES);
  if (numFrames < 16) {
    return {
      durationSec,
      bpm: 120,
      beatPhaseSec: 0,
      beatMarkers: [{ timeSec: 0, strength: 1, isDrop: true }],
      bestWindowStartSec: 0,
    };
  }

  const energies = new Float32Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    const start = f * HOP_SAMPLES;
    let sumSq = 0;
    for (let k = 0; k < HOP_SAMPLES; k++) {
      const v = samples[start + k];
      sumSq += v * v;
    }
    energies[f] = Math.sqrt(sumSq / HOP_SAMPLES);
  }

  // Positive energy flux (onset curve)
  const flux = new Float32Array(numFrames);
  let maxFlux = 1e-6;
  for (let f = 1; f < numFrames; f++) {
    const diff = Math.max(0, energies[f] - energies[f - 1] * 0.92);
    flux[f] = diff;
    if (diff > maxFlux) maxFlux = diff;
  }

  const bpm = estimateBpm(flux, hopSec);
  const beatPeriod = 60 / Math.max(70, bpm);
  const beatPhaseSec = estimateBeatPhaseSec(flux, hopSec, bpm);

  // Build phase-locked grid covering EVERY beat across the analyzed audio
  const snapWinSec = Math.min(0.075, beatPeriod * 0.16);
  const snapHops = Math.max(1, Math.round(snapWinSec / hopSec));
  const rawBeats: Array<{ timeSec: number; strength: number; energyJump: number }> = [];

  for (let gridT = beatPhaseSec; gridT < durationSec - 0.12; gridT += beatPeriod) {
    const centerIdx = Math.min(numFrames - 1, Math.max(0, Math.round(gridT / hopSec)));
    const lo = Math.max(1, centerIdx - snapHops);
    const hi = Math.min(numFrames - 1, centerIdx + snapHops);
    let bestIdx = centerIdx;
    let bestVal = flux[centerIdx] || 0;
    for (let j = lo; j <= hi; j++) {
      if (flux[j] > bestVal) {
        bestVal = flux[j];
        bestIdx = j;
      }
    }

    const peakT = bestIdx * hopSec;
    const alignedT = bestVal > maxFlux * 0.08 ? 0.65 * gridT + 0.35 * peakT : gridT;
    const prevLo = Math.max(0, bestIdx - Math.round((beatPeriod * 1.5) / hopSec));
    let prevEnergySum = 0;
    let prevCount = 0;
    for (let j = prevLo; j < bestIdx; j++) {
      prevEnergySum += energies[j];
      prevCount++;
    }
    const prevMeanEnergy = prevCount > 0 ? prevEnergySum / prevCount : energies[bestIdx];
    const energyJump = energies[bestIdx] / Math.max(1e-5, prevMeanEnergy);

    const normStrength = bestVal / maxFlux;
    rawBeats.push({
      timeSec: Math.max(0, Math.round(alignedT * 100) / 100),
      strength: Math.round(Math.min(1, Math.max(0.24, normStrength)) * 100) / 100,
      energyJump,
    });
  }

  // Capture strong off-grid drop hits (e.g. syncopated 808s) without crowding grid beats
  const minOffGridDist = Math.min(0.26, beatPeriod * 0.42);
  for (let f = 2; f < numFrames - 2; f++) {
    const cur = flux[f];
    if (cur < maxFlux * 0.58) continue;
    if (cur < flux[f - 1] || cur < flux[f + 1]) continue;
    const t = Math.round(f * hopSec * 100) / 100;
    if (t >= durationSec - 0.15) continue;
    const tooClose = rawBeats.some((b) => Math.abs(b.timeSec - t) < minOffGridDist);
    if (!tooClose) {
      rawBeats.push({
        timeSec: t,
        strength: Math.round(Math.min(1, cur / maxFlux) * 100) / 100,
        energyJump: 1.45,
      });
    }
  }

  rawBeats.sort((a, b) => a.timeSec - b.timeSec);

  // Classify strong drops (~top 25% strongest beats or sharp energy surges)
  const sortedStrengths = rawBeats.map((p) => p.strength).sort((a, b) => a - b);
  const dropCutoff = Math.max(
    0.46,
    sortedStrengths.length > 4
      ? sortedStrengths[Math.floor(sortedStrengths.length * 0.74)]
      : 0.58,
  );

  let beatMarkers: BeatMarker[] = rawBeats.map((p) => ({
    timeSec: p.timeSec,
    strength: p.strength,
    isDrop: p.strength >= dropCutoff || (p.energyJump >= 1.38 && p.strength >= 0.4),
  }));

  if (beatMarkers.length < 6) {
    beatMarkers = [];
    const step = Math.max(0.4, Math.min(1.2, beatPeriod));
    for (let t = 0; t < durationSec - 0.25; t += step) {
      beatMarkers.push({
        timeSec: Math.round(t * 100) / 100,
        strength: beatMarkers.length % 2 === 0 ? 0.82 : 0.45,
        isDrop: beatMarkers.length % 4 === 0,
      });
    }
  }

  // Find highest-energy window of targetDurationSec (skipping quiet intro if track is longer)
  let bestWindowStartSec = 0;
  const effTarget = Math.min(durationSec, Math.max(10, targetDurationSec));
  if (durationSec > effTarget + 4) {
    const winFrames = Math.max(1, Math.round(effTarget / hopSec));
    const prefix = new Float64Array(numFrames + 1);
    for (let f = 0; f < numFrames; f++) {
      prefix[f + 1] = prefix[f] + energies[f] + flux[f] * 2.5;
    }
    let bestScore = -1;
    let bestStartFrame = 0;
    const stepFrames = Math.max(1, Math.round(0.4 / hopSec));
    for (let sf = 0; sf + winFrames < numFrames; sf += stepFrames) {
      const sc = prefix[sf + winFrames] - prefix[sf];
      if (sc > bestScore) {
        bestScore = sc;
        bestStartFrame = sf;
      }
    }
    bestWindowStartSec = Math.round(bestStartFrame * hopSec * 10) / 10;
    const nearStartBeat = beatMarkers
      .filter((b) => Math.abs(b.timeSec - bestWindowStartSec) <= 0.65)
      .sort((a, b) => (b.isDrop ? 1 : 0) - (a.isDrop ? 1 : 0) || b.strength - a.strength)[0];
    if (nearStartBeat) {
      bestWindowStartSec = Math.max(0, Math.round(nearStartBeat.timeSec * 100) / 100);
    }
  }

  return {
    durationSec,
    bpm,
    beatPhaseSec,
    beatMarkers,
    bestWindowStartSec,
  };
}
