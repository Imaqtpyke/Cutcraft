import { ArrowLeft, Check, Cpu, Pause, Play, RotateCcw, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AiDirectorModel,
  DiscoveryCandidate,
  EditPreGenOptions,
  VideoJob,
} from '../types/editor';
import { EditOptionsPanel } from './EditOptionsPanel';

interface ClipSelectionViewProps {
  job: VideoJob;
  aiModel: AiDirectorModel;
  onChangeAiModel: (model: AiDirectorModel) => void;
  onClose: () => void;
  onCompileStarted: (updatedJob: VideoJob) => void;
  onNotify: (msg: string) => void;
}

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

export function ClipSelectionView({
  job,
  aiModel,
  onChangeAiModel,
  onClose,
  onCompileStarted,
  onNotify,
}: ClipSelectionViewProps) {
  const candidates = job.discoveredCandidates || [];
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    candidates.length > 0 ? [candidates[0].id] : [],
  );
  const [previewId, setPreviewId] = useState<string>(candidates[0]?.id || '');
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState<number>(candidates[0]?.startSec || 0);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [editOptions, setEditOptions] = useState<EditPreGenOptions>(() => ({
    motionGraphicsEnabled: job.config.motionGraphicsEnabled ?? true,
    showProgressBar: job.config.showProgressBar ?? true,
    sfxEnabled: job.config.sfxEnabled ?? true,
    captionStyle: job.config.captionStyle ?? 'auto',
    editIntensity: job.config.editIntensity ?? 'auto',
    colorPreset: job.config.colorPreset ?? 'auto',
    filmLook: job.config.filmLook ?? 'auto',
  }));

  const videoRef = useRef<HTMLVideoElement | null>(null);

  const activeCandidate: DiscoveryCandidate | undefined = useMemo(
    () => candidates.find((c) => c.id === previewId) || candidates[0],
    [candidates, previewId],
  );

  const sourceVideoUrl = job.sourceVideoUrl || `/api/jobs/${job.id}/video/source`;

  // Sync video playhead whenever the user switches the previewed candidate
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !activeCandidate) return;
    setCurrentTime(activeCandidate.startSec);
    try {
      el.currentTime = activeCandidate.startSec;
    } catch {
      // Metadata might not be loaded yet; onLoadedMetadata handles initial seek
    }
  }, [activeCandidate?.id, activeCandidate?.startSec]);

  const toggleCandidateSelection = (id: string) => {
    setErrorMsg(null);
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handlePreviewCandidate = (cand: DiscoveryCandidate) => {
    setPreviewId(cand.id);
    const el = videoRef.current;
    if (!el) return;
    try {
      el.currentTime = cand.startSec;
      setCurrentTime(cand.startSec);
      void el.play().catch(() => {});
      setPlaying(true);
    } catch {
      setPlaying(false);
    }
  };

  const togglePlayPause = () => {
    const el = videoRef.current;
    if (!el || !activeCandidate) return;
    if (playing) {
      el.pause();
      setPlaying(false);
      return;
    }
    if (el.currentTime < activeCandidate.startSec - 0.15 || el.currentTime >= activeCandidate.endSec - 0.1) {
      el.currentTime = activeCandidate.startSec;
    }
    void el.play().catch(() => {});
    setPlaying(true);
  };

  const restartPreview = () => {
    const el = videoRef.current;
    if (!el || !activeCandidate) return;
    el.currentTime = activeCandidate.startSec;
    setCurrentTime(activeCandidate.startSec);
    void el.play().catch(() => {});
    setPlaying(true);
  };

  const handleTimeUpdate = () => {
    const el = videoRef.current;
    if (!el || !activeCandidate) return;
    setCurrentTime(el.currentTime);
    if (el.currentTime >= activeCandidate.endSec) {
      el.pause();
      el.currentTime = activeCandidate.startSec;
      setCurrentTime(activeCandidate.startSec);
      setPlaying(false);
    }
  };

  const handleStartEditing = async () => {
    if (selectedIds.length === 0) {
      setErrorMsg('Select at least one clip before starting the AI edit.');
      return;
    }
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await fetch(`/api/jobs/${job.id}/compile-clips`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidateIds: selectedIds,
          aiModel,
          ...editOptions,
        }),
      });
      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json')
        ? ((await res.json()) as { job?: VideoJob; error?: string })
        : {};
      if (!res.ok || !data.job) {
        const msg =
          res.status === 404
            ? 'Session expired after a server restart. Please upload your clip again.'
            : data.error || 'Could not start editing selected clips. Try again.';
        setErrorMsg(msg);
        onNotify(msg);
        return;
      }
      onNotify(
        selectedIds.length > 1
          ? `Editing ${selectedIds.length} selected clips.`
          : 'Editing selected clip.',
      );
      onCompileStarted(data.job);
    } catch {
      setErrorMsg('Network error while starting clip edit. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const windowDur = activeCandidate
    ? Math.max(0.5, activeCandidate.endSec - activeCandidate.startSec)
    : 1;
  const relativeTime = activeCandidate
    ? Math.max(0, Math.min(windowDur, currentTime - activeCandidate.startSec))
    : 0;

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/75 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="clip-selection-title"
    >
      <div className="flex max-h-[94vh] w-full max-w-5xl flex-col rounded-t-xl border border-white/12 bg-[#141821] shadow-2xl sm:rounded-xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3.5 sm:px-6">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md px-2 text-sm font-medium text-slate-300 hover:text-white disabled:opacity-50"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back</span>
          </button>

          <div className="min-w-0 text-center">
            <h2 id="clip-selection-title" className="font-display truncate text-base font-semibold text-white">
              Choose Clips to Edit
            </h2>
            <p className="truncate text-xs text-slate-400">
              {job.originalFilename} · Preview first so AI only edits what you want
            </p>
          </div>

          <div className="w-16 text-right font-mono text-xs tabular-nums text-slate-400">
            {selectedIds.length}/{candidates.length}
          </div>
        </div>

        {/* Main Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Left: Bounded Candidate Video Preview */}
            <div className="lg:col-span-5">
              <div className="rounded-lg border border-white/10 bg-[#0D1015] p-3">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="truncate font-medium text-amber-300">
                    {activeCandidate ? activeCandidate.hookTitle : 'Candidate Preview'}
                  </span>
                  {activeCandidate && (
                    <span className="shrink-0 font-mono tabular-nums text-slate-400">
                      {formatClock(activeCandidate.startSec)} - {formatClock(activeCandidate.endSec)}
                    </span>
                  )}
                </div>

                <div className="relative aspect-[9/16] max-h-[420px] w-full overflow-hidden rounded-md bg-black">
                  <video
                    ref={videoRef}
                    src={sourceVideoUrl}
                    playsInline
                    preload="metadata"
                    onLoadedMetadata={() => {
                      if (videoRef.current && activeCandidate) {
                        videoRef.current.currentTime = activeCandidate.startSec;
                      }
                    }}
                    onTimeUpdate={handleTimeUpdate}
                    onPause={() => setPlaying(false)}
                    onPlay={() => setPlaying(true)}
                    onClick={togglePlayPause}
                    className="h-full w-full cursor-pointer object-contain"
                  />
                </div>

                {/* Preview Controls */}
                <div className="mt-3 flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={togglePlayPause}
                    aria-label={playing ? 'Pause candidate preview' : 'Play candidate preview'}
                    className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400"
                  >
                    {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 fill-current" />}
                  </button>

                  <div className="flex-1">
                    <input
                      type="range"
                      aria-label="Preview clip scrub"
                      min={0}
                      max={windowDur}
                      step={0.1}
                      value={relativeTime}
                      onChange={(e) => {
                        if (!activeCandidate || !videoRef.current) return;
                        const nextAbs = activeCandidate.startSec + Number(e.target.value);
                        videoRef.current.currentTime = nextAbs;
                        setCurrentTime(nextAbs);
                      }}
                      className="w-full accent-amber-500"
                    />
                    <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-slate-400">
                      <span>
                        {relativeTime.toFixed(1)}s / {windowDur.toFixed(1)}s
                      </span>
                      <span>
                        Source {formatClock(currentTime)}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={restartPreview}
                    aria-label="Restart candidate preview"
                    className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-md border border-white/10 bg-[#141821] text-slate-300 hover:border-white/25 hover:text-white"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* Right: Selectable Candidates List */}
            <div className="flex flex-col lg:col-span-7">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-300">
                  Check the clips you want CutCraft to cut, grade, caption, and add graphics to:
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedIds(candidates.map((c) => c.id))}
                    className="min-h-[36px] rounded-md border border-white/12 bg-[#0D1015] px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-white/30"
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedIds([])}
                    className="min-h-[36px] rounded-md border border-white/12 bg-[#0D1015] px-2.5 py-1 text-xs font-medium text-slate-300 hover:border-white/30"
                  >
                    Clear
                  </button>
                </div>
              </div>

              <div className="space-y-3">
                {candidates.map((cand, idx) => {
                  const isChecked = selectedIds.includes(cand.id);
                  const isPreviewing = activeCandidate?.id === cand.id;
                  const durSec = Math.max(1, Math.round(cand.endSec - cand.startSec));

                  return (
                    <div
                      key={cand.id}
                      className={`rounded-lg border p-3.5 transition-colors ${
                        isChecked
                          ? 'border-amber-400/60 bg-[#1B212E]'
                          : 'border-white/10 bg-[#0D1015]'
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={isChecked}
                          aria-label={`Select clip ${idx + 1}: ${cand.hookTitle}`}
                          onClick={() => toggleCandidateSelection(cand.id)}
                          className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded border transition-colors ${
                            isChecked
                              ? 'border-amber-400 bg-amber-500 text-slate-950'
                              : 'border-white/25 bg-[#141821] text-transparent hover:border-white/50'
                          }`}
                        >
                          <Check className="h-4 w-4 stroke-[2.5]" />
                        </button>

                        <div
                          onClick={() => toggleCandidateSelection(cand.id)}
                          className="min-w-0 flex-1 cursor-pointer"
                        >
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                            <span className="font-mono font-semibold tabular-nums text-amber-400">
                              Score {cand.viralityScore}
                            </span>
                            <span className="text-slate-500" aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums text-slate-300">
                              {formatClock(cand.startSec)} - {formatClock(cand.endSec)}
                            </span>
                            <span className="text-slate-500" aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums text-slate-400">
                              {durSec}s
                            </span>
                          </div>

                          <p className="mt-1 text-sm font-semibold text-white">
                            {cand.hookTitle}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-300">
                            {cand.viralityReason}
                          </p>
                          {cand.transcriptSnippet && (
                            <p className="mt-2 line-clamp-2 rounded border border-white/8 bg-[#141821] px-2.5 py-1.5 text-xs italic text-slate-400">
                              "{cand.transcriptSnippet}"
                            </p>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => handlePreviewCandidate(cand)}
                          className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                            isPreviewing
                              ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                              : 'border-white/15 bg-[#141821] text-slate-200 hover:border-white/30'
                          }`}
                        >
                          <Play className="h-3.5 w-3.5" />
                          <span>{isPreviewing ? 'Previewing' : 'Preview Clip'}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="mt-5">
            <EditOptionsPanel
              mode="video_edit"
              value={editOptions}
              onChange={(next) => setEditOptions(next)}
              collapsible
              defaultOpen={false}
            />
          </div>

          {errorMsg && (
            <div className="mt-4 rounded-lg border border-red-500/40 bg-red-950/40 p-3 text-xs text-red-200">
              {errorMsg}
            </div>
          )}
        </div>

        {/* Footer Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 px-4 py-3.5 sm:px-6">
          <div
            role="group"
            aria-label="AI Director Model"
            className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-white/12 bg-[#0D1015] p-1"
          >
            <span className="hidden items-center gap-1.5 pl-2 pr-1 text-xs text-slate-400 sm:inline-flex">
              <Cpu className="h-3.5 w-3.5 text-amber-400" />
              <span>Model</span>
            </span>
            {(
              [
                { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
                { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite' },
              ] as const
            ).map((opt) => {
              const active = aiModel === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeAiModel(opt.id)}
                  aria-pressed={active}
                  className={`min-h-[36px] rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'border border-amber-400/50 bg-amber-500/20 text-amber-300'
                      : 'border border-transparent text-slate-300 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={submitting || selectedIds.length === 0}
            onClick={handleStartEditing}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-amber-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4" />
            <span>
              {submitting
                ? 'Starting AI Editor...'
                : `Edit Selected Clips (${selectedIds.length})`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
