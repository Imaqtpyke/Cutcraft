import { Eye, Film, Pause, Play, RotateCcw, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CaptionPhrase,
  CropFocusMode,
  EditScript,
  MotionGraphicItem,
  StageLayout,
} from '../types/editor';

export type SafeZoneMode = 'off' | 'tiktok' | 'shorts' | 'reels';

interface InteractivePreviewPlayerProps {
  sourceVideoUrl?: string;
  renderedVideoUrl?: string;
  editScript: EditScript;
  safeZone: SafeZoneMode;
  hasUnrenderedChanges: boolean;
  isRendering: boolean;
  stageLabel: string;
  progress: number;
}

interface TimelineEntry {
  index: number;
  srcStart: number;
  srcEnd: number;
  speed: number;
  rawDur: number;
  timelineStart: number;
  timelineEnd: number;
  cropXStart: number;
  cropXEnd: number;
  stageLayout: StageLayout;
}

function buildClientTimeline(editScript: EditScript): {
  entries: TimelineEntry[];
  totalDuration: number;
} {
  const entries: TimelineEntry[] = [];
  let acc = 0;

  for (let i = 0; i < editScript.segments.length; i++) {
    const seg = editScript.segments[i];
    const srcStart = Math.max(0, seg.startSec);
    const srcEnd = Math.max(srcStart + 0.3, seg.endSec);
    const speed = Math.min(1.5, Math.max(0.65, seg.speed || 1));
    const rawDur = Math.max(0.4, (srcEnd - srcStart) / speed);

    let overlapIn = 0;
    if (i > 0 && seg.transitionIn !== 'cut' && entries[i - 1].rawDur >= 0.36 && rawDur >= 0.36) {
      overlapIn = Math.round(Math.min(0.10, entries[i - 1].rawDur * 0.15, rawDur * 0.15) * 30) / 30;
    }

    const timelineStart = Math.max(0, acc - overlapIn);
    const timelineEnd = timelineStart + rawDur;
    acc = timelineEnd;

    entries.push({
      index: i,
      srcStart,
      srcEnd,
      speed,
      rawDur,
      timelineStart,
      timelineEnd,
      cropXStart: seg.cropX ?? 0.5,
      cropXEnd: seg.cropXEnd ?? seg.cropX ?? 0.5,
      stageLayout: seg.stageLayout === 'split_stage' ? 'split_stage' : 'full',
    });
  }

  return { entries, totalDuration: Math.max(0.5, acc) };
}

function mapClientCaptions(
  editScript: EditScript,
  entries: TimelineEntry[],
): CaptionPhrase[] {
  const out: CaptionPhrase[] = [];
  for (const entry of entries) {
    for (const cap of editScript.captions) {
      const ovStart = Math.max(entry.srcStart, cap.startSec);
      const ovEnd = Math.min(entry.srcEnd, cap.endSec);
      if (ovEnd - ovStart > 0.04) {
        const phraseStart = entry.timelineStart + (ovStart - entry.srcStart) / entry.speed;
        const phraseEnd = entry.timelineStart + (ovEnd - entry.srcStart) / entry.speed;
        const remappedWords = cap.words
          ?.filter((w) => Math.min(entry.srcEnd, w.endSec) - Math.max(entry.srcStart, w.startSec) > 0.03)
          .map((w) => ({
            word: w.word,
            startSec:
              entry.timelineStart + (Math.max(entry.srcStart, w.startSec) - entry.srcStart) / entry.speed,
            endSec:
              entry.timelineStart + (Math.min(entry.srcEnd, w.endSec) - entry.srcStart) / entry.speed,
          }));
        out.push({
          ...cap,
          id: `${cap.id}_${entry.index}`,
          startSec: remappedWords?.length ? remappedWords[0].startSec : phraseStart,
          endSec: remappedWords?.length
            ? remappedWords[remappedWords.length - 1].endSec
            : phraseEnd,
          words: remappedWords?.length ? remappedWords : undefined,
        });
      }
    }
  }
  return out;
}

function mapClientGraphics(
  editScript: EditScript,
  entries: TimelineEntry[],
  totalDuration: number,
): MotionGraphicItem[] {
  if (!editScript.motionGraphicsEnabled) return [];
  const mapped: MotionGraphicItem[] = [];
  for (const mg of editScript.motionGraphics || []) {
    if (mg.type === 'hook_card') continue;
    const hitStart = entries.find(
      (e) => mg.startSec >= e.srcStart - 0.1 && mg.startSec <= e.srcEnd + 0.1,
    );
    if (!hitStart) continue;
    const s =
      hitStart.timelineStart +
      (Math.max(hitStart.srcStart, Math.min(hitStart.srcEnd, mg.startSec)) - hitStart.srcStart) /
        hitStart.speed;
    const dur = Math.max(1.0, mg.endSec - mg.startSec);
    mapped.push({
      ...mg,
      startSec: Math.max(0.1, s),
      endSec: Math.min(totalDuration - 0.1, s + dur),
    });
  }
  return mapped.sort((a, b) => a.startSec - b.startSec);
}

function resolvePreviewCropX(
  cropFocus: CropFocusMode,
  entry: TimelineEntry,
  timelineTime: number,
): number {
  if (cropFocus === 'left') return 0.15;
  if (cropFocus === 'center') return 0.5;
  if (cropFocus === 'right') return 0.85;
  const frac = Math.min(1, Math.max(0, (timelineTime - entry.timelineStart) / Math.max(0.1, entry.rawDur)));
  return entry.cropXStart + (entry.cropXEnd - entry.cropXStart) * frac;
}

function getCssFilter(editScript: EditScript): string {
  const parts: string[] = [];
  switch (editScript.colorPreset) {
    case 'studio_crisp':
      parts.push('contrast(1.06)', 'saturate(1.08)', 'brightness(1.02)');
      break;
    case 'cinematic_warm':
      parts.push('contrast(1.10)', 'saturate(1.10)', 'sepia(0.10)');
      break;
    case 'high_contrast':
      parts.push('contrast(1.16)', 'saturate(1.18)');
      break;
    default:
      break;
  }
  if (editScript.filmLook === 'film_16mm') {
    parts.push('contrast(1.05)', 'saturate(0.92)');
  }
  return parts.join(' ') || 'none';
}

export function InteractivePreviewPlayer({
  sourceVideoUrl,
  renderedVideoUrl,
  editScript,
  safeZone,
  hasUnrenderedChanges,
  isRendering,
  stageLabel,
  progress,
}: InteractivePreviewPlayerProps) {
  const [previewMode, setPreviewMode] = useState<'live' | 'rendered'>(
    renderedVideoUrl && !hasUnrenderedChanges ? 'rendered' : 'live',
  );
  const [playing, setPlaying] = useState(false);
  const [timelineTime, setTimelineTime] = useState(0);
  const [activeSegmentIdx, setActiveSegmentIdx] = useState(0);

  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const timelineTimeRef = useRef(0);
  const activeSegIdxRef = useRef(0);

  const { entries, totalDuration } = useMemo(() => buildClientTimeline(editScript), [editScript]);
  const remappedCaptions = useMemo(
    () => mapClientCaptions(editScript, entries),
    [editScript, entries],
  );
  const remappedGraphics = useMemo(
    () => mapClientGraphics(editScript, entries, totalDuration),
    [editScript, entries, totalDuration],
  );

  // Switch automatically to live preview when user edits controls or picks an unrendered clip
  useEffect(() => {
    if (!renderedVideoUrl || hasUnrenderedChanges) {
      if (sourceVideoUrl) setPreviewMode('live');
    } else {
      setPreviewMode('rendered');
    }
  }, [renderedVideoUrl, hasUnrenderedChanges, sourceVideoUrl]);

  // Reset playhead cleanly when clip segments change
  useEffect(() => {
    setPlaying(false);
    setTimelineTime(0);
    timelineTimeRef.current = 0;
    setActiveSegmentIdx(0);
    activeSegIdxRef.current = 0;
    const el = liveVideoRef.current;
    if (el && entries[0]) {
      el.pause();
      try {
        el.currentTime = entries[0].srcStart;
      } catch {
        // Ignore before metadata loads
      }
    }
  }, [entries]);

  const jumpToTimelineTime = (targetT: number, autoPlay?: boolean) => {
    const clamped = Math.max(0, Math.min(totalDuration - 0.02, targetT));
    const idx = Math.max(
      0,
      entries.findIndex((e) => clamped >= e.timelineStart && clamped <= e.timelineEnd + 0.02),
    );
    const entry = entries[idx] || entries[0];
    if (!entry) return;

    const localOffset = Math.max(0, (clamped - entry.timelineStart) * entry.speed);
    const srcTarget = Math.min(entry.srcEnd - 0.05, entry.srcStart + localOffset);

    activeSegIdxRef.current = idx;
    setActiveSegmentIdx(idx);
    timelineTimeRef.current = clamped;
    setTimelineTime(clamped);

    const el = liveVideoRef.current;
    if (el) {
      el.playbackRate = entry.speed;
      try {
        el.currentTime = srcTarget;
      } catch {
        // Ignore seek before readyState
      }
      if (autoPlay) {
        void el.play().catch(() => {});
        setPlaying(true);
      }
    }
  };

  const togglePlay = () => {
    const el = liveVideoRef.current;
    if (!el || entries.length === 0) return;

    if (playing) {
      el.pause();
      setPlaying(false);
      return;
    }

    if (timelineTimeRef.current >= totalDuration - 0.08) {
      jumpToTimelineTime(0, true);
      return;
    }

    const entry = entries[activeSegIdxRef.current] || entries[0];
    el.playbackRate = entry.speed;
    if (el.currentTime < entry.srcStart - 0.1 || el.currentTime >= entry.srcEnd - 0.05) {
      el.currentTime = entry.srcStart;
    }
    void el.play().catch(() => {});
    setPlaying(true);
  };

  // Seamless segment hopping during Live Instant Preview
  useEffect(() => {
    if (previewMode !== 'live' || !playing) return;
    let rafId = 0;

    const tick = () => {
      const el = liveVideoRef.current;
      const idx = activeSegIdxRef.current;
      const entry = entries[idx];
      if (el && entry) {
        if (el.playbackRate !== entry.speed) {
          el.playbackRate = entry.speed;
        }
        const srcNow = el.currentTime;
        if (srcNow >= entry.srcEnd - 0.04) {
          const nextIdx = idx + 1;
          if (nextIdx < entries.length) {
            const nextEntry = entries[nextIdx];
            activeSegIdxRef.current = nextIdx;
            setActiveSegmentIdx(nextIdx);
            el.playbackRate = nextEntry.speed;
            el.currentTime = nextEntry.srcStart;
            timelineTimeRef.current = nextEntry.timelineStart;
            setTimelineTime(nextEntry.timelineStart);
          } else {
            el.pause();
            setPlaying(false);
            timelineTimeRef.current = totalDuration;
            setTimelineTime(totalDuration);
            return;
          }
        } else {
          const tNow =
            entry.timelineStart + Math.max(0, (srcNow - entry.srcStart) / entry.speed);
          timelineTimeRef.current = Math.min(totalDuration, tNow);
          setTimelineTime(timelineTimeRef.current);
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [previewMode, playing, entries, totalDuration]);

  const isVertical = editScript.aspectRatio === '9:16';
  const currentEntry = entries[activeSegmentIdx] || entries[0];
  const isSplitStage = isVertical && currentEntry?.stageLayout === 'split_stage';
  const dynamicCropX = currentEntry
    ? resolvePreviewCropX(editScript.cropFocus, currentEntry, timelineTime)
    : 0.5;

  const activeCaption =
    editScript.captionStyle !== 'none'
      ? remappedCaptions.find(
          (c) => timelineTime >= c.startSec - 0.02 && timelineTime <= c.endSec + 0.04,
        )
      : undefined;

  const showHookCard =
    editScript.motionGraphicsEnabled &&
    Boolean(editScript.hookTitle?.trim()) &&
    timelineTime >= 0.05 &&
    timelineTime <= Math.min(2.75, totalDuration * 0.48);

  const activeGraphic = !showHookCard
    ? remappedGraphics.find((mg) => timelineTime >= mg.startSec && timelineTime <= mg.endSec)
    : undefined;

  const isCompactPortraitBadge =
    isVertical &&
    !isSplitStage &&
    Boolean(activeGraphic) &&
    (activeGraphic?.type === 'lower_third' ||
      activeGraphic?.type === 'stat_callout' ||
      activeGraphic?.type === 'keyword_badge');

  const fontClass =
    editScript.captionFont === 'jetbrains_mono'
      ? 'font-mono'
      : 'font-sans';

  const progressPct = Math.min(100, Math.max(0, (timelineTime / Math.max(0.1, totalDuration)) * 100));

  return (
    <div className="w-full max-w-[360px]">
      {/* Preview Mode Switcher */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#141821] p-1">
          {sourceVideoUrl && (
            <button
              type="button"
              onClick={() => setPreviewMode('live')}
              className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                previewMode === 'live'
                  ? 'bg-amber-500 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Sparkles className="h-3 w-3" />
              <span>Instant Preview</span>
            </button>
          )}
          {renderedVideoUrl && (
            <button
              type="button"
              onClick={() => {
                setPlaying(false);
                liveVideoRef.current?.pause();
                setPreviewMode('rendered');
              }}
              className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                previewMode === 'rendered'
                  ? 'bg-amber-500 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Film className="h-3 w-3" />
              <span>Rendered MP4</span>
            </button>
          )}
        </div>

        {hasUnrenderedChanges && (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-300">
            <Eye className="h-3 w-3" />
            <span>Live edits active</span>
          </span>
        )}
      </div>

      {/* Video Viewport */}
      <div
        className={`relative w-full overflow-hidden rounded-lg border border-white/12 bg-black ${
          isVertical
            ? 'aspect-[9/16]'
            : editScript.aspectRatio === '1:1'
              ? 'aspect-square'
              : 'aspect-video'
        }`}
      >
        {previewMode === 'rendered' && renderedVideoUrl ? (
          <video
            key={renderedVideoUrl}
            src={renderedVideoUrl}
            controls
            playsInline
            className="h-full w-full object-contain"
          />
        ) : sourceVideoUrl ? (
          <>
            {isSplitStage && (
              <div
                className="pointer-events-none absolute inset-0 bg-[#11151E]"
                style={{
                  backgroundImage:
                    'linear-gradient(to right, rgba(30, 38, 54, 0.55) 1px, transparent 1px), linear-gradient(to bottom, rgba(30, 38, 54, 0.55) 1px, transparent 1px)',
                  backgroundSize: '20px 20px',
                }}
              />
            )}

            <div
              className={
                isSplitStage
                  ? 'absolute inset-x-[10%] top-[49%] h-[31%] overflow-hidden rounded-md border border-slate-700 bg-black shadow-lg'
                  : 'h-full w-full'
              }
            >
              <video
                ref={liveVideoRef}
                src={sourceVideoUrl}
                playsInline
                preload="auto"
                onLoadedMetadata={() => {
                  if (liveVideoRef.current && entries[0]) {
                    liveVideoRef.current.currentTime = entries[0].srcStart;
                  }
                }}
                onClick={togglePlay}
                className="h-full w-full cursor-pointer object-cover"
                style={{
                  objectPosition: isSplitStage
                    ? `${(dynamicCropX * 100).toFixed(1)}% 24%`
                    : `${(dynamicCropX * 100).toFixed(1)}% 36%`,
                  filter: getCssFilter(editScript),
                }}
              />
            </div>

            {/* Optional Film Vignette */}
            {(editScript.filmLook === 'cinematic_vignette' ||
              editScript.filmLook === 'film_16mm') && (
              <div className="pointer-events-none absolute inset-0 shadow-[inset_0_0_70px_rgba(0,0,0,0.65)]" />
            )}

            {/* Top Retention Progress Bar */}
            {editScript.showProgressBar && (
              <div className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-black/50">
                <div
                  className="h-full bg-amber-500"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            )}

            {/* Opening Hook Card (raised to top edge to clear speaker forehead) */}
            {showHookCard && (
              <div className="pointer-events-none absolute inset-x-[8%] top-[4.2%] rounded-lg border border-amber-400/50 bg-[#14100D]/90 px-2.5 py-1.5 shadow-xl">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-amber-500 text-slate-950">
                    <Play className="h-2.5 w-2.5 fill-current" />
                  </span>
                  <p className={`truncate text-[11px] font-bold leading-tight text-white ${fontClass}`}>
                    {editScript.hookTitle}
                  </p>
                </div>
              </div>
            )}

            {/* Active Motion Graphic Preview */}
            {activeGraphic && (
              <div
                className={`pointer-events-none absolute inset-x-[10%] rounded-lg border px-3 py-2 shadow-xl ${
                  isCompactPortraitBadge
                    ? 'bottom-[27%]'
                    : isSplitStage
                      ? 'top-[13%]'
                      : 'top-[14%]'
                } ${
                  activeGraphic.type === 'polarity_invert'
                    ? 'border-amber-400 bg-[#0D0B09]/95 text-center'
                    : 'border-amber-400/45 bg-[#141821]/92'
                }`}
              >
                <p className={`text-xs font-bold text-white ${fontClass}`}>
                  {activeGraphic.title}
                </p>
                {activeGraphic.items && activeGraphic.items.length > 0 ? (
                  <ul className="mt-1.5 space-y-1 text-[11px] text-slate-200">
                    {activeGraphic.items.slice(0, 4).map((item, idx) => (
                      <li key={idx} className="flex items-center gap-1.5">
                        <span className="h-1.5 w-1.5 rounded-sm bg-amber-400" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                ) : activeGraphic.subtitle ? (
                  <p className="mt-1 text-[11px] text-amber-300">{activeGraphic.subtitle}</p>
                ) : null}
              </div>
            )}

            {/* Live Kinetic Subtitles */}
            {activeCaption && (
              <div
                className={`pointer-events-none absolute inset-x-[8%] text-center ${
                  isVertical ? 'bottom-[19%]' : 'bottom-[11%]'
                }`}
              >
                {editScript.captionStyle === 'minimal_bottom' ? (
                  <span
                    className={`inline-block rounded bg-[#0D1015]/85 px-3 py-1 text-sm font-semibold text-white shadow ${fontClass}`}
                  >
                    {activeCaption.text}
                  </span>
                ) : (
                  <p
                    className={`text-base font-extrabold leading-tight tracking-tight drop-shadow-[0_2px_4px_rgba(0,0,0,0.95)] ${fontClass}`}
                  >
                    {activeCaption.words && activeCaption.words.length > 0 ? (
                      activeCaption.words.map((w, wIdx) => {
                        const isActiveWord =
                          editScript.captionStyle === 'karaoke_bold' &&
                          timelineTime >= w.startSec - 0.03 &&
                          timelineTime <= w.endSec + 0.05;
                        const isEmphasis =
                          activeCaption.emphasisWord &&
                          w.word.toLowerCase().includes(activeCaption.emphasisWord.toLowerCase());
                        return (
                          <span
                            key={wIdx}
                            className={`mr-1.5 inline-block transition-transform ${
                              isActiveWord
                                ? 'scale-105 text-amber-400'
                                : isEmphasis
                                  ? 'text-cyan-300'
                                  : 'text-white'
                            }`}
                          >
                            {w.word}
                          </span>
                        );
                      })
                    ) : (
                      <span className="text-white">{activeCaption.text}</span>
                    )}
                  </p>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-center text-sm text-slate-400">
            Video preview not ready yet.
          </div>
        )}

        {/* Platform Safe-Zone Visual Overlay */}
        {isVertical && safeZone !== 'off' && (
          <div className="pointer-events-none absolute inset-0">
            <div className="absolute inset-x-0 top-0 h-[10%] border-b border-dashed border-cyan-400/50 bg-cyan-950/20 px-3 pt-2">
              <span className="text-[10px] font-medium text-cyan-300">
                {safeZone.toUpperCase()} Top UI Zone
              </span>
            </div>
            <div className="absolute right-0 bottom-[18%] flex h-[38%] w-[16%] flex-col items-center justify-around border-l border-dashed border-amber-400/50 bg-amber-950/20 py-2">
              <span className="h-5 w-5 rounded border border-amber-300/60" />
              <span className="h-5 w-5 rounded border border-amber-300/60" />
              <span className="h-5 w-5 rounded border border-amber-300/60" />
            </div>
            <div className="absolute inset-x-0 bottom-0 h-[23%] border-t border-dashed border-amber-400/50 bg-amber-950/25 px-3 pt-2">
              <span className="text-[10px] font-medium text-amber-200">
                {safeZone.toUpperCase()} Caption & UI Zone (kept clear)
              </span>
            </div>
          </div>
        )}

        {isRendering && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/75 p-6 text-center">
            <p className="text-sm font-semibold text-amber-300">{stageLabel}</p>
            <p className="mt-1 font-mono text-xs tabular-nums text-slate-300">{progress}%</p>
          </div>
        )}
      </div>

      {/* Live Preview Transport Controls */}
      {previewMode === 'live' && sourceVideoUrl && (
        <div className="mt-2.5 rounded-lg border border-white/10 bg-[#141821] p-2.5">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={playing ? 'Pause live preview' : 'Play live preview'}
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400"
            >
              {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 fill-current" />}
            </button>

            <div className="flex-1">
              <input
                type="range"
                aria-label="Timeline scrub"
                min={0}
                max={totalDuration}
                step={0.05}
                value={timelineTime}
                onChange={(e) => jumpToTimelineTime(Number(e.target.value), false)}
                className="w-full accent-amber-500"
              />
              <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-slate-400">
                <span>
                  {timelineTime.toFixed(1)}s / {totalDuration.toFixed(1)}s
                </span>
                <span>
                  Cut {activeSegmentIdx + 1}/{entries.length}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => jumpToTimelineTime(0, true)}
              aria-label="Restart live preview"
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-md border border-white/10 bg-[#0D1015] text-slate-300 hover:border-white/25 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
