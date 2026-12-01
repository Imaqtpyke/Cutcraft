import { ChevronDown, ChevronUp, Radio, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  AudioAnalysisSummary,
  BeatMarker,
  BeatSyncPace,
  CutSegment,
  MontageClipCandidate,
  TransitionType,
} from '../types/editor';

interface BeatTimelineStripProps {
  mode: 'preview' | 'compiled';
  audioAnalysis: AudioAnalysisSummary;
  audioStartSec: number;
  targetDurationSec: number;
  beatSyncPace?: BeatSyncPace;
  segments?: CutSegment[];
  candidates?: MontageClipCandidate[];
  onInspectInScript?: () => void;
}

interface ComputedBeatCut {
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  isDrop: boolean;
  transitionIn: TransitionType;
  flashIn: boolean;
  clipLabel: string;
  velocityLabel: string;
}

function formatTransitionLabel(t: TransitionType): string {
  switch (t) {
    case 'cut':
      return 'Hard Cut';
    case 'fadewhite':
      return 'Flash White';
    case 'smoothleft':
      return 'Smooth Left';
    case 'smoothright':
      return 'Smooth Right';
    case 'wipeleft':
      return 'Wipe Left';
    case 'slideup':
      return 'Slide Up';
    case 'dissolve':
      return 'Dissolve';
    case 'circleopen':
      return 'Circle Open';
    case 'flash':
      return 'Flash';
    default:
      return t;
  }
}

function previewBeatCuts(
  beatMarkers: BeatMarker[],
  audioStartSec: number,
  targetDurationSec: number,
  bpm: number,
  beatSyncPace: BeatSyncPace,
): ComputedBeatCut[] {
  const safeBpm = Math.max(60, Math.min(200, bpm || 120));
  const beatPeriod = 60 / safeBpm;
  const minSlotFloor = Math.max(0.38, Math.min(0.65, beatPeriod * 0.72));

  const localBeats = beatMarkers
    .filter((b) => b.timeSec >= audioStartSec && b.timeSec < audioStartSec + targetDurationSec - 0.35)
    .map((b) => ({
      relSec: Math.round((b.timeSec - audioStartSec) * 100) / 100,
      strength: b.strength,
      isDrop: Boolean(b.isDrop || b.strength >= 0.68),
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

  const rapidTransitions: TransitionType[] = [
    'smoothleft',
    'wipeleft',
    'slideup',
    'fadewhite',
    'dissolve',
    'smoothright',
  ];

  const out: ComputedBeatCut[] = [];
  for (let i = 0; i < refined.length; i++) {
    const startSec = refined[i].time;
    const endSec = i === refined.length - 1 ? targetDurationSec : refined[i + 1].time;
    const durationSec = Math.round((endSec - startSec) * 100) / 100;
    if (durationSec < 0.36) continue;
    const isDrop = refined[i].isDrop;
    const transitionIn: TransitionType =
      out.length === 0
        ? 'cut'
        : isDrop
          ? 'fadewhite'
          : beatSyncPace === 'every_beat'
            ? rapidTransitions[out.length % rapidTransitions.length]
            : out.length % 2 === 0
              ? 'smoothleft'
              : 'slideup';

    out.push({
      index: out.length + 1,
      startSec,
      endSec: Math.round(endSec * 100) / 100,
      durationSec,
      isDrop,
      transitionIn,
      flashIn: out.length > 0 && isDrop,
      clipLabel: 'Auto-Rotated Stock Clip',
      velocityLabel: durationSec < 0.78 ? 'steady' : isDrop ? 'ramp in' : 'beat pulse',
    });
  }

  return out;
}

function buildCompiledBeatCuts(
  segments: CutSegment[],
  beatsInWindow: Array<{ relSec: number; isDrop: boolean }>,
  candidates: MontageClipCandidate[],
): ComputedBeatCut[] {
  const clipById = new Map(candidates.map((c) => [c.id, c]));
  const out: ComputedBeatCut[] = [];
  let acc = 0;
  let prevRawDur = 0;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const speed = Math.min(1.5, Math.max(0.65, seg.speed || 1));
    const rawDur = Math.max(0.34, (seg.endSec - seg.startSec) / speed);
    const hasXfade = i > 0 && seg.transitionIn !== 'cut' && prevRawDur >= 0.36 && rawDur >= 0.36;
    const overlapIn = hasXfade
      ? Math.round(Math.min(0.10, prevRawDur * 0.15, rawDur * 0.15) * 30) / 30
      : 0;
    const startSec = Math.max(0, Math.round((acc - overlapIn) * 100) / 100);
    const endSec = Math.round((startSec + rawDur) * 100) / 100;
    acc = endSec;
    prevRawDur = rawDur;

    const nearestBeat = beatsInWindow.find((b) => Math.abs(b.relSec - startSec) <= 0.16);
    const isDrop = Boolean(seg.flashIn || nearestBeat?.isDrop || /drop/i.test(seg.reason || ''));
    const clip = seg.sourceClipId ? clipById.get(seg.sourceClipId) : undefined;
    const clipLabel = clip
      ? `${clip.matchedNiche}: ${clip.tags.split(',')[0]?.trim() || clip.query}`
      : seg.sourceClipId || `Segment ${i + 1}`;

    out.push({
      index: i + 1,
      startSec,
      endSec,
      durationSec: Math.round(rawDur * 100) / 100,
      isDrop,
      transitionIn: i === 0 ? 'cut' : seg.transitionIn,
      flashIn: Boolean(seg.flashIn),
      clipLabel,
      velocityLabel: (seg.velocityCurve || 'steady').replace('_', ' '),
    });
  }

  return out;
}

export function BeatTimelineStrip({
  mode,
  audioAnalysis,
  audioStartSec,
  targetDurationSec,
  beatSyncPace = 'every_2_beats',
  segments,
  candidates = [],
  onInspectInScript,
}: BeatTimelineStripProps) {
  const [listExpanded, setListExpanded] = useState(false);

  const effectiveTargetDur = useMemo(() => {
    const available = Math.max(10, (audioAnalysis.durationSec || targetDurationSec) - audioStartSec);
    return Math.round(Math.min(Math.max(10, targetDurationSec || 30), available, 90) * 10) / 10;
  }, [audioAnalysis.durationSec, audioStartSec, targetDurationSec]);

  const beatsInWindow = useMemo(() => {
    return (audioAnalysis.beatMarkers || [])
      .filter((b) => b.timeSec >= audioStartSec && b.timeSec <= audioStartSec + effectiveTargetDur)
      .map((b) => ({
        relSec: Math.round((b.timeSec - audioStartSec) * 100) / 100,
        strength: b.strength,
        isDrop: Boolean(b.isDrop || b.strength >= 0.68),
      }))
      .sort((a, b) => a.relSec - b.relSec);
  }, [audioAnalysis.beatMarkers, audioStartSec, effectiveTargetDur]);

  const dropCount = useMemo(
    () => beatsInWindow.filter((b) => b.isDrop).length,
    [beatsInWindow],
  );

  const cuts = useMemo(() => {
    if (mode === 'compiled' && segments && segments.length > 0) {
      return buildCompiledBeatCuts(segments, beatsInWindow, candidates);
    }
    return previewBeatCuts(
      audioAnalysis.beatMarkers || [],
      audioStartSec,
      effectiveTargetDur,
      audioAnalysis.bpm || 120,
      beatSyncPace,
    );
  }, [
    mode,
    segments,
    beatsInWindow,
    candidates,
    audioAnalysis.beatMarkers,
    audioAnalysis.bpm,
    audioStartSec,
    effectiveTargetDur,
    beatSyncPace,
  ]);

  const transitionCount = useMemo(
    () => cuts.filter((c, idx) => idx > 0 && c.transitionIn !== 'cut').length,
    [cuts],
  );

  return (
    <div className="rounded-lg border border-white/10 bg-[#0D1015] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Radio className="h-4 w-4 text-amber-400" />
          <span className="text-xs font-semibold text-white">
            Beat &amp; Transition Map
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
          <span className="rounded bg-[#141821] px-2 py-0.5 text-amber-300">
            {audioAnalysis.bpm} BPM
          </span>
          {typeof audioAnalysis.beatPhaseSec === 'number' && (
            <span className="rounded bg-[#141821] px-2 py-0.5 text-slate-300">
              Phase {audioAnalysis.beatPhaseSec.toFixed(2)}s
            </span>
          )}
          <span className="rounded bg-[#141821] px-2 py-0.5 text-cyan-300">
            {beatsInWindow.length} Beats ({dropCount} Drops)
          </span>
          <span className="rounded bg-[#141821] px-2 py-0.5 text-emerald-300">
            {cuts.length} Cuts · {transitionCount} Transitions
          </span>
        </div>
      </div>

      {/* Visual Beat Waveform / Cut Timeline */}
      <div className="mt-3">
        <div
          className="relative h-12 w-full overflow-hidden rounded-md border border-white/10 bg-[#141821]"
          aria-label={`Beat timeline showing ${beatsInWindow.length} beats and ${cuts.length} planned cuts over ${effectiveTargetDur} seconds`}
        >
          {/* Beat Markers */}
          {beatsInWindow.map((beat, idx) => {
            const leftPct = Math.min(99.4, Math.max(0.4, (beat.relSec / Math.max(1, effectiveTargetDur)) * 100));
            const heightPct = beat.isDrop ? 82 : Math.max(28, Math.round(beat.strength * 68));
            return (
              <span
                key={`b_${idx}_${beat.relSec}`}
                title={`Beat at ${beat.relSec.toFixed(2)}s${beat.isDrop ? ' (Drop)' : ''}`}
                style={{ left: `${leftPct}%`, height: `${heightPct}%` }}
                className={`absolute bottom-0 w-[2px] -translate-x-1/2 rounded-t-sm ${
                  beat.isDrop ? 'bg-amber-400/90' : 'bg-cyan-400/45'
                }`}
              />
            );
          })}

          {/* Video Cut & Transition Markers along top edge */}
          {cuts.map((cut) => {
            const leftPct = Math.min(99.2, Math.max(0.5, (cut.startSec / Math.max(1, effectiveTargetDur)) * 100));
            const hasTransition = cut.index > 1 && cut.transitionIn !== 'cut';
            return (
              <span
                key={`c_${cut.index}`}
                title={`Cut ${cut.index} @ ${cut.startSec.toFixed(2)}s: ${formatTransitionLabel(cut.transitionIn)}`}
                style={{ left: `${leftPct}%` }}
                className={`absolute top-0 h-3.5 w-[3px] -translate-x-1/2 rounded-b-sm ${
                  cut.flashIn
                    ? 'bg-white'
                    : hasTransition
                      ? 'bg-emerald-400'
                      : 'bg-slate-400'
                }`}
              />
            );
          })}
        </div>

        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-1.5 rounded-sm bg-amber-400" />
              <span>Drop Beat</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-1.5 rounded-sm bg-cyan-400/60" />
              <span>Grid Beat</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-sm bg-emerald-400" />
              <span>Beat Transition Cut</span>
            </span>
          </div>
          <span className="font-mono tabular-nums">
            0.0s to {effectiveTargetDur.toFixed(1)}s
          </span>
        </div>
      </div>

      {/* Expandable Beat-by-Beat Transition Inspection Drawer */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5">
        <button
          type="button"
          onClick={() => setListExpanded((prev) => !prev)}
          aria-expanded={listExpanded}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-md border border-white/12 bg-[#141821] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-amber-400/50 hover:text-amber-300"
        >
          {listExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          <span>
            {listExpanded
              ? 'Hide Beat Transitions'
              : `Inspect All ${cuts.length} Beat Transitions`}
          </span>
        </button>

        {mode === 'compiled' && onInspectInScript && (
          <button
            type="button"
            onClick={onInspectInScript}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-md border border-white/12 bg-[#141821] px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-white/30 hover:text-white"
          >
            <Sparkles className="h-3.5 w-3.5 text-amber-400" />
            <span>Edit Transitions in Script</span>
          </button>
        )}
      </div>

      {listExpanded && (
        <div className="mt-2.5 max-h-[240px] space-y-1.5 overflow-y-auto pr-1">
          {cuts.map((cut) => (
            <div
              key={`row_${cut.index}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/8 bg-[#141821] px-2.5 py-2 text-xs"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="w-12 shrink-0 font-mono font-semibold tabular-nums text-amber-300">
                  Cut {cut.index}
                </span>
                <span className="shrink-0 font-mono tabular-nums text-slate-300">
                  {cut.startSec.toFixed(2)}s - {cut.endSec.toFixed(2)}s
                </span>
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-500">
                  ({cut.durationSec.toFixed(2)}s)
                </span>
                {cut.isDrop && (
                  <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                    Drop
                  </span>
                )}
                {cut.flashIn && (
                  <span className="shrink-0 rounded bg-white/15 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                    Flash
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="rounded bg-[#0D1015] px-2 py-0.5 font-medium text-emerald-300">
                  {formatTransitionLabel(cut.transitionIn)}
                </span>
                <span className="rounded bg-[#0D1015] px-2 py-0.5 text-slate-300">
                  {cut.velocityLabel}
                </span>
                {mode === 'compiled' && (
                  <span className="max-w-[160px] truncate text-slate-400" title={cut.clipLabel}>
                    {cut.clipLabel}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
