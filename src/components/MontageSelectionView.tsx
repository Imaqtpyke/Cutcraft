import { ArrowLeft, Check, Cpu, Music, Play, Search, Sparkles, Upload } from 'lucide-react';
import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import type {
  AiDirectorModel,
  BeatSyncPace,
  EditPreGenOptions,
  MontageClipCandidate,
  SceneSensitivity,
  StockProvider,
  VideoJob,
} from '../types/editor';
import {
  postJsonWithProxyRetry,
  uploadFileChunksWithRetry,
} from '../utils/chunkUpload';
import { BeatTimelineStrip } from './BeatTimelineStrip';
import { EditOptionsPanel } from './EditOptionsPanel';

function formatStockProvider(provider?: StockProvider): string {
  switch (provider) {
    case 'user_pack':
      return 'My Pack';
    case 'coverr':
      return 'Coverr';
    case 'nasa':
      return 'NASA';
    case 'internet_archive':
      return 'Archive';
    case 'pixabay':
    default:
      return 'Pixabay';
  }
}

interface MontageSelectionViewProps {
  job: VideoJob;
  aiModel: AiDirectorModel;
  onChangeAiModel: (model: AiDirectorModel) => void;
  onClose: () => void;
  onCompileStarted: (updatedJob: VideoJob) => void;
  onJobUpdated: (updatedJob: VideoJob) => void;
  onNotify: (msg: string) => void;
}

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

export function MontageSelectionView({
  job,
  aiModel,
  onChangeAiModel,
  onClose,
  onCompileStarted,
  onJobUpdated,
  onNotify,
}: MontageSelectionViewProps) {
  const candidates = job.montageCandidates || [];
  const audio = job.audioAnalysis;

  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    const userClips = candidates.filter((c) => c.provider === 'user_pack');
    if (userClips.length > 0) {
      return userClips.slice(0, 36).map((c) => c.id);
    }
    return candidates.slice(0, 6).map((c) => c.id);
  });
  const [previewId, setPreviewId] = useState<string>(candidates[0]?.id || '');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchType, setSearchType] = useState<'all' | 'film' | 'animation'>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | StockProvider>('all');
  const [searching, setSearching] = useState(false);
  const [packUploadOpen, setPackUploadOpen] = useState(false);
  const [packSensitivity, setPackSensitivity] = useState<SceneSensitivity>(
    job.config.sceneSensitivity ?? 'standard',
  );
  const [packUploading, setPackUploading] = useState(false);
  const [packUploadPct, setPackUploadPct] = useState(0);
  const [packUploadLabel, setPackUploadLabel] = useState('');
  const [audioStartSec, setAudioStartSec] = useState<number>(
    job.config.audioStartSec ?? audio?.bestAudioStartSec ?? 0,
  );
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [editOptions, setEditOptions] = useState<EditPreGenOptions>(() => ({
    motionGraphicsEnabled: job.config.motionGraphicsEnabled ?? true,
    showProgressBar: job.config.showProgressBar ?? true,
    sfxEnabled: job.config.sfxEnabled ?? false,
    captionStyle: 'none',
    editIntensity: job.config.editIntensity ?? 'auto',
    colorPreset: job.config.colorPreset ?? 'auto',
    filmLook: job.config.filmLook ?? 'auto',
    beatSyncPace: job.config.beatSyncPace ?? 'every_2_beats',
  }));

  useEffect(() => {
    if (!previewId && candidates[0]?.id) {
      setPreviewId(candidates[0].id);
    }
  }, [candidates, previewId]);

  const activeClip: MontageClipCandidate | undefined = useMemo(
    () => candidates.find((c) => c.id === previewId) || candidates[0],
    [candidates, previewId],
  );

  const toggleClip = (id: string) => {
    setErrorMsg(null);
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const runStockSearch = async (
    queryText: string,
    typeValue: 'all' | 'film' | 'animation',
    sourceValue: 'all' | StockProvider = sourceFilter,
  ) => {
    const trimmed = queryText.trim();
    if (trimmed.length < 2) {
      setErrorMsg('Enter at least 2 characters to search stock clips.');
      return;
    }
    setErrorMsg(null);
    setSearching(true);
    try {
      const res = await fetch(`/api/jobs/${job.id}/search-stock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: trimmed, videoType: typeValue, source: sourceValue }),
      });
      const data = (await res.json()) as {
        job?: VideoJob;
        addedClips?: MontageClipCandidate[];
        error?: string;
      };
      if (!res.ok || !data.job) {
        setErrorMsg(data.error || 'Could not search stock clips right now.');
        return;
      }
      onJobUpdated(data.job);
      const added = data.addedClips || [];
      if (added.length > 0) {
        setSelectedIds((prev) => [...added.map((c) => c.id), ...prev.filter((id) => !added.some((c) => c.id === id))]);
        setPreviewId(added[0].id);
        onNotify(`Added ${added.length} stock clip(s) for "${trimmed}".`);
      } else {
        onNotify(`No new clips matched "${trimmed}". Try broader keywords or another source.`);
      }
    } catch {
      setErrorMsg('Network error while searching stock clips. Please try again.');
    } finally {
      setSearching(false);
    }
  };

  const handleSearchSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await runStockSearch(searchQuery, searchType, sourceFilter);
  };

  const handlePackBatchUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files || []).slice(0, 25);
    e.target.value = '';
    if (picked.length === 0) return;

    const oversized = picked.find((f) => f.size > 500 * 1024 * 1024);
    if (oversized) {
      setErrorMsg(`"${oversized.name}" exceeds the 500 MB per-file limit.`);
      return;
    }

    setErrorMsg(null);
    setPackUploading(true);
    setPackUploadPct(0);

    const totalBytes = picked.reduce((sum, f) => sum + f.size, 0);
    let doneBytes = 0;
    const uploadedPackIds: string[] = [];

    try {
      for (let i = 0; i < picked.length; i++) {
        const f = picked[i];
        setPackUploadLabel(`Uploading clip ${i + 1} of ${picked.length} (${f.name})...`);
        const initData = await postJsonWithProxyRetry<{ packFileId: string; chunkSize: number }>(
          `/api/uploads/${job.id}/pack/init`,
          { filename: f.name || `clip_${i + 1}.mp4`, fileSize: f.size },
        );
        await uploadFileChunksWithRetry({
          file: f,
          chunkSize: Math.min(4 * 1024 * 1024, initData.chunkSize || 4 * 1024 * 1024),
          buildChunkUrl: (offset) =>
            `/api/uploads/${job.id}/pack/${initData.packFileId}/chunk?offset=${offset}`,
          onBytesLoaded: (loaded) => {
            const pct = Math.min(
              92,
              Math.round(((doneBytes + loaded) / Math.max(1, totalBytes)) * 92),
            );
            setPackUploadPct(pct);
          },
        });
        doneBytes += f.size;
        uploadedPackIds.push(initData.packFileId);
      }

      setPackUploadPct(95);
      setPackUploadLabel(
        `Running FFmpeg scene detection on ${picked.length} clip(s)...`,
      );
      const data = await postJsonWithProxyRetry<{
        job?: VideoJob;
        addedClips?: MontageClipCandidate[];
      }>(`/api/jobs/${job.id}/pack/process`, {
        sensitivity: packSensitivity,
        packFileIds: uploadedPackIds,
      });

      if (data.job) {
        onJobUpdated(data.job);
      }
      const added = data.addedClips || [];
      if (added.length > 0) {
        setSelectedIds((prev) => [
          ...added.map((c) => c.id),
          ...prev.filter((id) => !added.some((c) => c.id === id)),
        ]);
        setPreviewId(added[0].id);
        onNotify(`Added ${added.length} scene clip(s) from ${picked.length} video(s).`);
        setPackUploadOpen(false);
      } else {
        setErrorMsg('No usable video scenes were detected in the uploaded clip(s).');
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Could not upload pack clips. Please try again.',
      );
    } finally {
      setPackUploading(false);
      setPackUploadPct(0);
      setPackUploadLabel('');
    }
  };

  const handleCompileMontage = async () => {
    if (selectedIds.length === 0) {
      setErrorMsg('Select at least one clip before compiling the montage.');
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
          audioStartSec,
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
            ? 'Session expired after a server restart. Please upload your track again.'
            : data.error || 'Could not start montage compilation. Try again.';
        setErrorMsg(msg);
        onNotify(msg);
        return;
      }
      onNotify(`Syncing ${selectedIds.length} clip(s) to ${audio?.bpm || 120} BPM.`);
      onCompileStarted(data.job);
    } catch {
      setErrorMsg('Network error while starting montage edit. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const bestDropStart = audio?.bestAudioStartSec ?? 0;

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/75 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="montage-selection-title"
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
            <h2 id="montage-selection-title" className="font-display truncate text-base font-semibold text-white">
              Choose Clips for Beat Montage
            </h2>
            <p className="truncate text-xs text-slate-400">
              {job.originalFilename} · {audio ? `${audio.bpm} BPM · ${audio.mood}` : 'Royalty-Free Stock Selection'}
            </p>
          </div>

          <div className="w-16 text-right font-mono text-xs tabular-nums text-slate-400">
            {selectedIds.length}/{candidates.length}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-4 sm:p-6">
          {/* Audio Analysis & Niche Research Card */}
          {audio && (
            <div className="rounded-lg border border-white/10 bg-[#0D1015] p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Music className="h-4 w-4 text-amber-400" />
                  <span className="text-xs font-semibold text-white">
                    {audio.genre} · {audio.mood}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums text-slate-300">
                  <span className="rounded bg-[#141821] px-2 py-1 text-amber-300">
                    {audio.bpm} BPM
                  </span>
                  <span className="rounded bg-[#141821] px-2 py-1 text-slate-300">
                    Track {formatClock(audio.durationSec)}
                  </span>
                </div>
              </div>

              {audio.recommendedNiches[0]?.reason && (
                <p className="mt-2 text-xs leading-relaxed text-slate-300">
                  {audio.recommendedNiches[0].reason}
                </p>
              )}

              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-xs text-slate-400">Recommended Niches:</span>
                  {audio.recommendedNiches.map((rec) => (
                    <button
                      key={rec.niche}
                      type="button"
                      disabled={searching}
                      onClick={() => {
                        const typeHint = /anime|animation|gaming/i.test(rec.niche) ? 'animation' : 'all';
                        setSearchQuery(rec.niche);
                        setSearchType(typeHint);
                        void runStockSearch(rec.niche, typeHint, sourceFilter);
                      }}
                      className="min-h-[32px] rounded-md border border-white/15 bg-[#141821] px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-amber-400/50 hover:text-amber-300 disabled:opacity-50"
                      title={rec.reason}
                    >
                      + {rec.niche}
                    </button>
                  ))}
                </div>

                {/* Song Start Window Toggle */}
                <div className="flex items-center gap-1.5 text-xs">
                  <span className="text-slate-400">Song Start:</span>
                  <button
                    type="button"
                    onClick={() => setAudioStartSec(bestDropStart)}
                    className={`min-h-[34px] rounded-md border px-2.5 py-1 font-mono text-xs transition-colors ${
                      Math.abs(audioStartSec - bestDropStart) < 0.5
                        ? 'border-amber-400 bg-amber-500/15 text-amber-300'
                        : 'border-white/12 bg-[#141821] text-slate-300'
                    }`}
                  >
                    Best Drop ({formatClock(bestDropStart)})
                  </button>
                  {bestDropStart >= 2 && (
                    <button
                      type="button"
                      onClick={() => setAudioStartSec(0)}
                      className={`min-h-[34px] rounded-md border px-2.5 py-1 font-mono text-xs transition-colors ${
                        audioStartSec < 0.5
                          ? 'border-amber-400 bg-amber-500/15 text-amber-300'
                          : 'border-white/12 bg-[#141821] text-slate-300'
                      }`}
                    >
                      Intro (0:00)
                    </button>
                  )}
                </div>
              </div>

              {/* Quick Beat Cut Pacing Row */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3">
                <span className="text-xs font-medium text-slate-300">Beat Cut Pacing:</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: 'every_beat', label: 'Every Beat' },
                      { id: 'every_2_beats', label: 'Every 2 Beats' },
                      { id: 'drops_only', label: 'Drops & Bars' },
                    ] as Array<{ id: BeatSyncPace; label: string }>
                  ).map((opt) => {
                    const active = (editOptions.beatSyncPace || 'every_2_beats') === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          setEditOptions((prev) => ({ ...prev, beatSyncPace: opt.id }))
                        }
                        aria-pressed={active}
                        className={`min-h-[34px] rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                          active
                            ? 'border-amber-400 bg-amber-500/15 text-amber-300'
                            : 'border-white/12 bg-[#141821] text-slate-300 hover:border-white/30'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {audio && (
            <BeatTimelineStrip
              mode="preview"
              audioAnalysis={audio}
              audioStartSec={audioStartSec}
              targetDurationSec={job.config.targetDurationSec || 30}
              beatSyncPace={editOptions.beatSyncPace || 'every_2_beats'}
              candidates={candidates}
            />
          )}

          {/* Upload Own Multi-Clip Pack & Search Stock Clips */}
          <div className="space-y-3">
            <div className="rounded-lg border border-white/10 bg-[#0D1015] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Upload className="h-4 w-4 text-amber-400" />
                  <span className="text-xs font-semibold text-white">
                    Add Your Own Clip Pack (Auto Scene Split)
                  </span>
                </div>
                <button
                  type="button"
                  disabled={packUploading || submitting}
                  onClick={() => setPackUploadOpen((prev) => !prev)}
                  className="min-h-[36px] rounded-md border border-white/15 bg-[#141821] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-amber-400/50 hover:text-amber-300 disabled:opacity-50"
                >
                  {packUploadOpen ? 'Hide Upload' : 'Upload Clips (1-25)'}
                </button>
              </div>

              {packUploadOpen && (
                <div className="mt-3 flex flex-col gap-2.5 border-t border-white/10 pt-3 sm:flex-row sm:items-center">
                  <select
                    value={packSensitivity}
                    onChange={(e) => setPackSensitivity(e.target.value as SceneSensitivity)}
                    disabled={packUploading}
                    aria-label="FFmpeg auto scene detection sensitivity"
                    className="min-h-[44px] flex-1 rounded-lg border border-white/15 bg-[#141821] px-3 py-2 text-xs font-medium text-slate-200 focus:border-amber-400 focus:outline-none disabled:opacity-50"
                  >
                    <option value="standard">Scene Split: Standard (0.38)</option>
                    <option value="subtle">Scene Split: Sensitive / Anime (0.28)</option>
                    <option value="strict">Scene Split: Strict / Action (0.50)</option>
                    <option value="off">Scene Split: Off (Keep Clips Whole)</option>
                  </select>

                  <label
                    className={`inline-flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-400 ${
                      packUploading ? 'pointer-events-none opacity-50' : ''
                    }`}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>{packUploading ? 'Processing Pack...' : 'Pick 1 to 25 Videos'}</span>
                    <input
                      type="file"
                      multiple
                      accept="video/*"
                      disabled={packUploading}
                      onChange={handlePackBatchUpload}
                      className="sr-only"
                    />
                  </label>
                </div>
              )}

              {packUploading && (
                <div className="mt-3 space-y-1.5 border-t border-white/10 pt-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate text-slate-300">{packUploadLabel}</span>
                    <span className="font-mono tabular-nums text-amber-300">{packUploadPct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-sm bg-slate-800">
                    <div
                      className="h-full bg-amber-500 transition-all duration-150"
                      style={{ width: `${packUploadPct}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            <form onSubmit={handleSearchSubmit} className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search stock clips (e.g. neon night, space orbit, vintage city)..."
                  aria-label="Search stock clips"
                  className="min-h-[44px] w-full rounded-lg border border-white/15 bg-[#0D1015] pr-3 pl-9 text-sm text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                />
              </div>
              <select
                value={sourceFilter}
                onChange={(e) =>
                  setSourceFilter(e.target.value as 'all' | StockProvider)
                }
                aria-label="Stock video source"
                className="min-h-[44px] rounded-lg border border-white/15 bg-[#0D1015] px-3 py-2 text-xs font-medium text-slate-200 focus:border-amber-400 focus:outline-none"
              >
                <option value="all">All Stock Sources</option>
                <option value="pixabay">Pixabay</option>
                <option value="coverr">Coverr</option>
                <option value="nasa">NASA</option>
                <option value="internet_archive">Internet Archive</option>
              </select>
              <select
                value={searchType}
                onChange={(e) => setSearchType(e.target.value as 'all' | 'film' | 'animation')}
                aria-label="Stock video type"
                className="min-h-[44px] rounded-lg border border-white/15 bg-[#0D1015] px-3 py-2 text-xs font-medium text-slate-200 focus:border-amber-400 focus:outline-none"
              >
                <option value="all">All Types</option>
                <option value="film">Live Film</option>
                <option value="animation">Animation / Stylized</option>
              </select>
              <button
                type="submit"
                disabled={searching || searchQuery.trim().length < 2}
                className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-lg border border-white/15 bg-[#1B212E] px-4 py-2 text-xs font-semibold text-white transition-colors hover:border-amber-400/50 disabled:opacity-50"
              >
                <Search className="h-3.5 w-3.5 text-amber-400" />
                <span>{searching ? 'Searching...' : 'Search Stock'}</span>
              </button>
            </form>
          </div>

          {/* Main Grid: Preview + Clip Checklist */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Left: Cached Clip Preview */}
            <div className="lg:col-span-5">
              <div className="rounded-lg border border-white/10 bg-[#0D1015] p-3">
                <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-medium text-amber-300">
                    {activeClip ? `${activeClip.matchedNiche}: ${activeClip.query}` : 'Clip Preview'}
                  </span>
                  {activeClip && (
                    <span className="shrink-0 font-mono tabular-nums text-slate-400">
                      {activeClip.durationSec.toFixed(1)}s · {activeClip.width}x{activeClip.height}
                    </span>
                  )}
                </div>

                <div className="relative aspect-[9/16] max-h-[380px] w-full overflow-hidden rounded-md bg-black">
                  {activeClip?.previewUrl ? (
                    <video
                      key={activeClip.id}
                      src={activeClip.previewUrl}
                      controls
                      autoPlay
                      muted
                      loop
                      playsInline
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-slate-500">
                      Select a clip to preview
                    </div>
                  )}
                </div>

                {activeClip && (
                  <p className="mt-2.5 truncate text-[11px] text-slate-400">
                    Tags: {activeClip.tags || activeClip.query} · {formatStockProvider(activeClip.provider)}{' '}
                    {activeClip.provider === 'user_pack'
                      ? 'Uploaded Footage'
                      : activeClip.provider === 'nasa' || activeClip.provider === 'internet_archive'
                        ? 'Public Domain'
                        : 'Royalty-Free'}
                  </p>
                )}
              </div>
            </div>

            {/* Right: Selectable Pixabay Clips */}
            <div className="flex flex-col lg:col-span-7">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-300">
                  Check the stock clips to include in your beat-synced montage:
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

              {candidates.length === 0 ? (
                <div className="rounded-lg border border-white/10 bg-[#0D1015] p-6 text-center text-xs text-slate-400">
                  No clips loaded yet. Upload your own clips above or search stock clips.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {candidates.map((cand, idx) => {
                    const isChecked = selectedIds.includes(cand.id);
                    const isPreviewing = activeClip?.id === cand.id;

                    return (
                      <div
                        key={cand.id}
                        className={`rounded-lg border p-3 transition-colors ${
                          isChecked
                            ? 'border-amber-400/60 bg-[#1B212E]'
                            : 'border-white/10 bg-[#0D1015]'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={isChecked}
                            aria-label={`Select stock clip ${idx + 1}: ${cand.tags || cand.query}`}
                            onClick={() => toggleClip(cand.id)}
                            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded border transition-colors ${
                              isChecked
                                ? 'border-amber-400 bg-amber-500 text-slate-950'
                                : 'border-white/25 bg-[#141821] text-transparent hover:border-white/50'
                            }`}
                          >
                            <Check className="h-4 w-4 stroke-[2.5]" />
                          </button>

                          <div
                            onClick={() => toggleClip(cand.id)}
                            className="min-w-0 flex-1 cursor-pointer"
                          >
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                              <span className="font-semibold text-amber-300">{cand.matchedNiche}</span>
                              <span className="rounded bg-[#141821] px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
                                {formatStockProvider(cand.provider)}
                              </span>
                              <span className="text-slate-500" aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums text-slate-300">
                                {cand.durationSec.toFixed(1)}s
                              </span>
                              <span className="text-slate-500" aria-hidden="true">·</span>
                              <span className="font-mono text-[11px] tabular-nums text-slate-400">
                                {cand.width}x{cand.height}
                              </span>
                            </div>
                            <p className="mt-0.5 truncate text-xs font-medium text-white">
                              {cand.tags || cand.query}
                            </p>
                          </div>

                          <button
                            type="button"
                            onClick={() => setPreviewId(cand.id)}
                            className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                              isPreviewing
                                ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                                : 'border-white/15 bg-[#141821] text-slate-200 hover:border-white/30'
                            }`}
                          >
                            <Play className="h-3.5 w-3.5" />
                            <span>{isPreviewing ? 'Previewing' : 'Preview'}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {candidates.some((c) => c.provider === 'coverr') && (
                    <p className="pt-1 text-[11px] text-slate-400">
                      Stock footage includes clips provided by{' '}
                      <a
                        href="https://coverr.co"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-cyan-400 underline hover:text-cyan-300"
                      >
                        Coverr
                      </a>
                      .
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          <EditOptionsPanel
            mode="music_montage"
            value={editOptions}
            onChange={(next) => setEditOptions(next)}
            collapsible
            defaultOpen={false}
          />

          {errorMsg && (
            <div className="rounded-lg border border-red-500/40 bg-red-950/40 p-3 text-xs text-red-200">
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
            onClick={handleCompileMontage}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-amber-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4" />
            <span>
              {submitting
                ? 'Starting Beat Sync...'
                : `Edit Selected Clips (${selectedIds.length})`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
