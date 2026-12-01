import { ArrowLeft, Film, Music, Trash2, Upload, Video } from 'lucide-react';
import { useState, type ChangeEvent, type FormEvent } from 'react';
import type {
  AiDirectorModel,
  ContentStyleMode,
  EditPreGenOptions,
  JobMode,
  MontageSourceMode,
  PlatformTarget,
  SceneSensitivity,
  VideoJob,
} from '../types/editor';
import {
  parseJsonPayload,
  postJsonWithProxyRetry,
  uploadFileChunksWithRetry,
} from '../utils/chunkUpload';
import { EditOptionsPanel } from './EditOptionsPanel';

interface CreateEditSheetProps {
  aiModel: AiDirectorModel;
  onChangeAiModel: (model: AiDirectorModel) => void;
  onClose: () => void;
  onJobCreated: (job: VideoJob) => void;
}

const PLATFORMS: Array<{ id: PlatformTarget; label: string; ratio: string }> = [
  { id: 'tiktok', label: 'TikTok', ratio: '9:16' },
  { id: 'shorts', label: 'YT Shorts', ratio: '9:16' },
  { id: 'reels', label: 'Reels', ratio: '9:16' },
  { id: 'square', label: 'Square', ratio: '1:1' },
  { id: 'landscape', label: 'Widescreen', ratio: '16:9' },
];

const DURATIONS = [15, 30, 45, 60];

const CLIP_COUNTS: Array<{ count: number; label: string }> = [
  { count: 1, label: '1 Best Clip' },
  { count: 3, label: 'Top 3 Clips' },
  { count: 5, label: 'Top 5 Clips' },
];

const STYLES: Array<{ id: ContentStyleMode; label: string }> = [
  { id: 'auto', label: 'Auto-Detect' },
  { id: 'talking_head', label: 'Talking-Head' },
  { id: 'gaming', label: 'Gaming' },
  { id: 'vlog_cinematic', label: 'Vlog / Cinematic' },
];

const ALLOWED_NICHES = [
  'Sports',
  'Aesthetic',
  'Fashion',
  'History',
  'Motivation',
  'Gaming',
  'Anime / Animation',
  'Film & TV',
];

const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

const MAX_PACK_FILES = 25;

export function CreateEditSheet({
  aiModel,
  onChangeAiModel,
  onClose,
  onJobCreated,
}: CreateEditSheetProps) {
  const [mode, setMode] = useState<JobMode>('video_edit');
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const [montageSourceMode, setMontageSourceMode] = useState<MontageSourceMode>('stock_only');
  const [sceneSensitivity, setSceneSensitivity] = useState<SceneSensitivity>('standard');
  const [packFiles, setPackFiles] = useState<File[]>([]);
  const [packError, setPackError] = useState<string | null>(null);

  const [platform, setPlatform] = useState<PlatformTarget>('tiktok');
  const [targetDurationSec, setTargetDurationSec] = useState<number>(30);
  const [customDuration, setCustomDuration] = useState<string>('30');
  const [useCustomDuration, setUseCustomDuration] = useState<boolean>(false);
  const [clipCount, setClipCount] = useState<number>(3);
  const [styleMode, setStyleMode] = useState<ContentStyleMode>('auto');
  const [allowedNiches, setAllowedNiches] = useState<string[]>([]);
  const [customPrompt, setCustomPrompt] = useState<string>('');
  const [sfxTouched, setSfxTouched] = useState(false);
  const [editOptions, setEditOptions] = useState<EditPreGenOptions>({
    motionGraphicsEnabled: true,
    showProgressBar: true,
    sfxEnabled: true,
    captionStyle: 'auto',
    editIntensity: 'auto',
    colorPreset: 'auto',
    filmLook: 'auto',
    beatSyncPace: 'every_2_beats',
  });

  const [submitError, setSubmitError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadStatusLabel, setUploadStatusLabel] = useState('Uploading media to station...');

  const handleModeSwitch = (nextMode: JobMode) => {
    if (nextMode === mode || uploading) return;
    setMode(nextMode);
    setFile(null);
    setFileError(null);
    setPackError(null);
    setSubmitError(null);
    if (!sfxTouched) {
      setEditOptions((prev) => ({
        ...prev,
        sfxEnabled: nextMode === 'video_edit',
      }));
    }
  };

  const handleEditOptionsChange = (
    next: EditPreGenOptions,
    meta?: { field: keyof EditPreGenOptions },
  ) => {
    if (meta?.field === 'sfxEnabled') {
      setSfxTouched(true);
    }
    setEditOptions(next);
  };

  const toggleNiche = (niche: string) => {
    setAllowedNiches((prev) =>
      prev.includes(niche) ? prev.filter((x) => x !== niche) : [...prev, niche],
    );
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    setFileError(null);
    setSubmitError(null);
    const chosen = e.target.files?.[0];
    if (!chosen) return;
    if (chosen.size > MAX_UPLOAD_BYTES) {
      setFileError('This file is over 500 MB. Please choose a smaller file.');
      return;
    }
    setFile(chosen);
  };

  const handlePackFilesChange = (e: ChangeEvent<HTMLInputElement>) => {
    setPackError(null);
    setSubmitError(null);
    const chosen = Array.from(e.target.files || []);
    e.target.value = '';
    if (chosen.length === 0) return;

    const oversized = chosen.find((f) => f.size > MAX_UPLOAD_BYTES);
    if (oversized) {
      setPackError(`"${oversized.name}" exceeds the 500 MB per-file limit.`);
      return;
    }

    setPackFiles((prev) => {
      const merged = [...prev];
      for (const f of chosen) {
        if (merged.length >= MAX_PACK_FILES) break;
        const dup = merged.some((x) => x.name === f.name && x.size === f.size);
        if (!dup) merged.push(f);
      }
      if (prev.length + chosen.length > MAX_PACK_FILES) {
        setPackError(`Pack limit is ${MAX_PACK_FILES} videos. Extra files were skipped.`);
      }
      return merged;
    });
  };

  const removePackFile = (idx: number) => {
    setPackFiles((prev) => prev.filter((_, i) => i !== idx));
    setPackError(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFileError(null);
    setPackError(null);
    setSubmitError(null);

    if (!file) {
      setFileError(
        mode === 'music_montage'
          ? 'Please select an MP3, WAV, or M4A music track.'
          : 'Please select a video file from your phone or computer.',
      );
      return;
    }

    const activePackFiles =
      mode === 'music_montage' && montageSourceMode !== 'stock_only' ? packFiles : [];

    if (mode === 'music_montage' && montageSourceMode === 'pack_only' && activePackFiles.length === 0) {
      setPackError('Select at least 1 video clip for your pack, or switch to My Clips + Stock.');
      return;
    }

    const finalDuration = useCustomDuration
      ? Math.min(90, Math.max(10, Number(customDuration) || 30))
      : targetDurationSec;

    const totalUploadBytes =
      file.size + activePackFiles.reduce((acc, f) => acc + f.size, 0);
    let completedBytes = 0;

    setUploading(true);
    setUploadProgress(0);
    setUploadStatusLabel(
      mode === 'music_montage'
        ? 'Uploading audio track to station...'
        : 'Uploading footage to station...',
    );

    try {
      const initData = await postJsonWithProxyRetry<{ uploadId: string; chunkSize: number }>(
        '/api/uploads/init',
        {
          mode,
          filename: file.name || (mode === 'music_montage' ? 'track.mp3' : 'clip.mp4'),
          fileSize: file.size,
          platform,
          targetDurationSec: finalDuration,
          clipCount: mode === 'music_montage' ? 1 : clipCount,
          styleMode,
          aiModel,
          allowedNiches:
            mode === 'music_montage' &&
            montageSourceMode !== 'pack_only' &&
            allowedNiches.length > 0
              ? allowedNiches
              : undefined,
          customPrompt: customPrompt.trim(),
          motionGraphicsEnabled: editOptions.motionGraphicsEnabled,
          showProgressBar: editOptions.showProgressBar,
          sfxEnabled: editOptions.sfxEnabled,
          captionStyle: mode === 'video_edit' ? editOptions.captionStyle : 'none',
          editIntensity: editOptions.editIntensity,
          colorPreset: editOptions.colorPreset,
          filmLook: editOptions.filmLook,
          ...(mode === 'music_montage'
            ? {
                beatSyncPace: editOptions.beatSyncPace || 'every_2_beats',
                montageSourceMode,
                sceneSensitivity,
                packTotalFiles: activePackFiles.length,
              }
            : {}),
        },
      );

      const chunkSize = Math.min(4 * 1024 * 1024, initData.chunkSize || 4 * 1024 * 1024);
      await uploadFileChunksWithRetry({
        file,
        chunkSize,
        buildChunkUrl: (offset) => `/api/uploads/${initData.uploadId}/chunk?offset=${offset}`,
        onBytesLoaded: (loaded) => {
          const pct = Math.min(
            99,
            Math.round(((completedBytes + loaded) / Math.max(1, totalUploadBytes)) * 100),
          );
          setUploadProgress(pct);
        },
      });
      completedBytes += file.size;

      for (let i = 0; i < activePackFiles.length; i++) {
        const pFile = activePackFiles[i];
        setUploadStatusLabel(
          `Uploading pack clip ${i + 1} of ${activePackFiles.length} (${pFile.name})...`,
        );
        const packInit = await postJsonWithProxyRetry<{ packFileId: string; chunkSize: number }>(
          `/api/uploads/${initData.uploadId}/pack/init`,
          { filename: pFile.name || `clip_${i + 1}.mp4`, fileSize: pFile.size },
        );
        await uploadFileChunksWithRetry({
          file: pFile,
          chunkSize: Math.min(4 * 1024 * 1024, packInit.chunkSize || 4 * 1024 * 1024),
          buildChunkUrl: (offset) =>
            `/api/uploads/${initData.uploadId}/pack/${packInit.packFileId}/chunk?offset=${offset}`,
          onBytesLoaded: (loaded) => {
            const pct = Math.min(
              99,
              Math.round(((completedBytes + loaded) / Math.max(1, totalUploadBytes)) * 100),
            );
            setUploadProgress(pct);
          },
        });
        completedBytes += pFile.size;
      }

      setUploadStatusLabel(
        activePackFiles.length > 0
          ? 'Starting beat analyzer & scene detection...'
          : 'Finalizing upload...',
      );

      const completeData = await postJsonWithProxyRetry<{ job: VideoJob }>(
        `/api/uploads/${initData.uploadId}/complete`,
        {},
      );
      setUploadProgress(100);
      setUploading(false);
      onJobCreated(completeData.job);
    } catch (err) {
      setUploading(false);
      if (err instanceof Error && err.message === 'HTML_PROXY_RESPONSE') {
        setSubmitError(
          'The studio server is still warming up or your browser session needs a refresh. Reload the page and try again.',
        );
      } else {
        setSubmitError(
          err instanceof Error ? err.message : 'Upload failed. Please check your connection and try again.',
        );
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/70 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-edit-title"
    >
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col rounded-t-xl border border-white/12 bg-[#141821] shadow-2xl sm:rounded-xl">
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3.5 sm:px-5">
          <button
            type="button"
            onClick={onClose}
            disabled={uploading}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md px-2 text-sm font-medium text-slate-300 hover:text-white disabled:opacity-50"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back</span>
          </button>
          <h2 id="create-edit-title" className="font-display text-base font-semibold text-white">
            {mode === 'music_montage' ? 'New Music Montage' : 'New Video Edit'}
          </h2>
          <div className="w-16" aria-hidden="true" />
        </div>

        <form onSubmit={handleSubmit} className="flex-1 space-y-5 overflow-y-auto p-4 sm:p-6">
          {/* Mode Switcher */}
          <div>
            <span className="block text-sm font-medium text-slate-200">Studio Mode</span>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleModeSwitch('video_edit')}
                className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                  mode === 'video_edit'
                    ? 'border-amber-400 bg-amber-500/15 text-amber-300'
                    : 'border-white/10 bg-[#0D1015] text-slate-300 hover:border-white/25'
                }`}
              >
                <Video className="h-4 w-4" />
                <span>Video Edit</span>
              </button>
              <button
                type="button"
                onClick={() => handleModeSwitch('music_montage')}
                className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                  mode === 'music_montage'
                    ? 'border-amber-400 bg-amber-500/15 text-amber-300'
                    : 'border-white/10 bg-[#0D1015] text-slate-300 hover:border-white/25'
                }`}
              >
                <Music className="h-4 w-4" />
                <span>Music Montage</span>
              </button>
            </div>
            <p className="mt-1.5 text-xs text-slate-400">
              {mode === 'music_montage'
                ? 'Upload an MP3/audio track. AI analyzes every beat and drop, finds matching stock clips, and syncs transitions to your chosen beat pace.'
                : 'Upload your raw video clip. AI finds top moments, adds captions, motion graphics, and transitions.'}
            </p>
          </div>

          {/* Source Upload */}
          <div>
            <label htmlFor="media-upload" className="block text-sm font-medium text-slate-200">
              {mode === 'music_montage' ? 'Music / Audio Track' : 'Source Video Clip'}
            </label>
            <label
              htmlFor="media-upload"
              className={`mt-2 flex min-h-[112px] cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed p-4 text-center transition-colors ${
                fileError
                  ? 'border-red-500/70 bg-red-950/20'
                  : 'border-white/20 bg-[#0D1015] hover:border-amber-400/60'
              }`}
            >
              {file ? (
                <div className="flex items-center gap-3 text-left">
                  {mode === 'music_montage' ? (
                    <Music className="h-6 w-6 shrink-0 text-amber-400" />
                  ) : (
                    <Video className="h-6 w-6 shrink-0 text-amber-400" />
                  )}
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-white">{file.name}</p>
                    <p className="mt-0.5 font-mono text-xs tabular-nums text-slate-400">
                      {(file.size / (1024 * 1024)).toFixed(1)} MB · Tap to change
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  <Upload className="h-6 w-6 text-amber-400" />
                  <span className="mt-2 text-sm font-medium text-slate-200">
                    {mode === 'music_montage'
                      ? 'Tap to pick MP3, WAV, or M4A track'
                      : 'Tap to pick video from phone or computer'}
                  </span>
                  <span className="mt-1 text-xs text-slate-400">
                    {mode === 'music_montage'
                      ? 'MP3, WAV, M4A, AAC, or OGG · Up to 20 min'
                      : 'MP4, MOV, or WebM · Up to 500 MB / 20 min'}
                  </span>
                </>
              )}
              <input
                id="media-upload"
                type="file"
                accept={
                  mode === 'music_montage'
                    ? 'audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac'
                    : 'video/*'
                }
                onChange={handleFileChange}
                className="sr-only"
              />
            </label>
            {fileError && <p className="mt-1.5 text-xs text-red-400">{fileError}</p>}
          </div>

          {/* Target Platform */}
          <div>
            <span className="block text-sm font-medium text-slate-200">Target Platform</span>
            <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-5">
              {PLATFORMS.map((p) => {
                const active = platform === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPlatform(p.id)}
                    className={`min-h-[44px] rounded-lg border px-2.5 py-2 text-center transition-colors ${
                      active
                        ? 'border-amber-400 bg-amber-500/15 text-amber-300'
                        : 'border-white/10 bg-[#0D1015] text-slate-300 hover:border-white/25'
                    }`}
                  >
                    <span className="block text-xs font-semibold whitespace-nowrap">{p.label}</span>
                    <span className="block font-mono text-[11px] text-slate-400">{p.ratio}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Music Montage Clip Sources & Multi-Clip Pack */}
          {mode === 'music_montage' && (
            <div className="space-y-4">
              <div>
                <span className="block text-sm font-medium text-slate-200">Clip Sources</span>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'stock_only', label: 'Stock Clips Only' },
                      { id: 'pack_plus_stock', label: 'My Clips + Stock' },
                      { id: 'pack_only', label: 'My Clips Only' },
                    ] as Array<{ id: MontageSourceMode; label: string }>
                  ).map((opt) => {
                    const active = montageSourceMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setMontageSourceMode(opt.id);
                          setPackError(null);
                        }}
                        className={`min-h-[44px] rounded-lg border px-2.5 py-2 text-center text-xs font-semibold transition-colors ${
                          active
                            ? 'border-amber-400 bg-amber-500/15 text-amber-300'
                            : 'border-white/10 bg-[#0D1015] text-slate-300 hover:border-white/25'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {montageSourceMode !== 'stock_only' && (
                <div className="space-y-3 rounded-lg border border-white/10 bg-[#0D1015] p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white">
                      Your Multi-Clip Pack (Up to {MAX_PACK_FILES} Videos)
                    </span>
                    {packFiles.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setPackFiles([])}
                        className="text-xs font-medium text-slate-400 hover:text-white"
                      >
                        Clear All
                      </button>
                    )}
                  </div>

                  <label
                    htmlFor="pack-videos-upload"
                    className={`flex min-h-[84px] cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed p-3 text-center transition-colors ${
                      packError
                        ? 'border-red-500/70 bg-red-950/20'
                        : 'border-white/20 bg-[#141821] hover:border-amber-400/60'
                    }`}
                  >
                    <Film className="h-5 w-5 text-amber-400" />
                    <span className="mt-1.5 text-xs font-medium text-slate-200">
                      {packFiles.length > 0
                        ? `Add more clips (${packFiles.length}/${MAX_PACK_FILES} selected)`
                        : 'Tap to pick 1 to 25 MP4, MOV, or WebM clips'}
                    </span>
                    <span className="mt-0.5 text-[11px] text-slate-400">
                      Max 500 MB per file · Short clips stay intact, long videos auto-split by scene
                    </span>
                    <input
                      id="pack-videos-upload"
                      type="file"
                      multiple
                      accept="video/*"
                      onChange={handlePackFilesChange}
                      className="sr-only"
                    />
                  </label>

                  {packError && <p className="text-xs text-red-400">{packError}</p>}

                  {packFiles.length > 0 && (
                    <div className="max-h-[140px] space-y-1.5 overflow-y-auto pr-1">
                      {packFiles.map((pf, idx) => (
                        <div
                          key={`${pf.name}_${pf.size}_${idx}`}
                          className="flex items-center justify-between gap-2 rounded-md border border-white/10 bg-[#141821] px-2.5 py-1.5 text-xs"
                        >
                          <span className="min-w-0 flex-1 truncate text-slate-200">
                            {idx + 1}. {pf.name}
                          </span>
                          <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-400">
                            {(pf.size / (1024 * 1024)).toFixed(1)} MB
                          </span>
                          <button
                            type="button"
                            onClick={() => removePackFile(idx)}
                            aria-label={`Remove ${pf.name}`}
                            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-slate-400 hover:text-red-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="scene-sensitivity"
                      className="block text-xs font-medium text-slate-300"
                    >
                      FFmpeg Auto Scene Detection
                    </label>
                    <select
                      id="scene-sensitivity"
                      value={sceneSensitivity}
                      onChange={(e) => setSceneSensitivity(e.target.value as SceneSensitivity)}
                      className="mt-1.5 min-h-[44px] w-full rounded-lg border border-white/15 bg-[#141821] px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
                    >
                      <option value="standard">Standard Auto-Split (0.38 Threshold)</option>
                      <option value="subtle">Sensitive / Anime &amp; Lighting Cuts (0.28)</option>
                      <option value="strict">Strict / Fast Action &amp; Gaming (0.50)</option>
                      <option value="off">Off (Keep Every Uploaded Clip Whole)</option>
                    </select>
                  </div>
                </div>
              )}

              {montageSourceMode !== 'pack_only' && (
                <div>
                  <span className="block text-sm font-medium text-slate-200">
                    Allowed Niches (Optional)
                  </span>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setAllowedNiches([])}
                      className={`min-h-[40px] rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                        allowedNiches.length === 0
                          ? 'border-amber-400 bg-amber-500/15 text-amber-300'
                          : 'border-white/10 bg-[#0D1015] text-slate-300 hover:border-white/25'
                      }`}
                    >
                      Auto-Detect
                    </button>
                    {ALLOWED_NICHES.map((niche) => {
                      const active = allowedNiches.includes(niche);
                      return (
                        <button
                          key={niche}
                          type="button"
                          onClick={() => toggleNiche(niche)}
                          className={`min-h-[40px] rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                            active
                              ? 'border-amber-400 bg-amber-500/15 text-amber-300'
                              : 'border-white/10 bg-[#0D1015] text-slate-300 hover:border-white/25'
                          }`}
                        >
                          {niche}
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-1.5 text-xs text-slate-400">
                    Match your campaign rules (for example Sports, Anime / Animation, or Aesthetic).
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Clips to Extract (Video Edit only) */}
          {mode === 'video_edit' && (
            <div>
              <span className="block text-sm font-medium text-slate-200">Clips to Extract</span>
              <div className="mt-2 grid grid-cols-3 gap-2">
                {CLIP_COUNTS.map((opt) => {
                  const active = clipCount === opt.count;
                  return (
                    <button
                      key={opt.count}
                      type="button"
                      onClick={() => setClipCount(opt.count)}
                      className={`min-h-[44px] rounded-lg border px-3 py-2 text-center text-xs font-semibold transition-colors ${
                        active
                          ? 'border-amber-400 bg-amber-500/15 text-amber-300'
                          : 'border-white/10 bg-[#0D1015] text-slate-300 hover:border-white/25'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1.5 text-xs text-slate-400">
                {clipCount > 1
                  ? 'Finds top candidates first so you can preview and choose before editing.'
                  : 'Automatically finds, edits, and renders your best clip.'}
              </p>
            </div>
          )}

          {/* AI Director Model */}
          <div>
            <span className="block text-sm font-medium text-slate-200">AI Model</span>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
                  { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite' },
                ] as const
              ).map((m) => {
                const active = aiModel === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onChangeAiModel(m.id)}
                    className={`min-h-[44px] rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${
                      active
                        ? 'border-amber-400 bg-amber-500/15 text-amber-300'
                        : 'border-white/10 bg-[#0D1015] text-slate-300 hover:border-white/25'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Target Duration */}
          <div>
            <span className="block text-sm font-medium text-slate-200">
              {mode === 'music_montage' ? 'Target Montage Duration' : 'Target Duration per Clip'}
            </span>
            <div className="mt-2 flex flex-wrap gap-2">
              {DURATIONS.map((sec) => {
                const active = !useCustomDuration && targetDurationSec === sec;
                return (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => {
                      setUseCustomDuration(false);
                      setTargetDurationSec(sec);
                    }}
                    className={`min-h-[44px] min-w-[64px] flex-1 rounded-lg border px-3 py-2 font-mono text-xs font-medium tabular-nums transition-colors ${
                      active
                        ? 'border-amber-400 bg-amber-500/15 text-amber-300'
                        : 'border-white/10 bg-[#0D1015] text-slate-300 hover:border-white/25'
                    }`}
                  >
                    {sec}s
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setUseCustomDuration(true)}
                className={`min-h-[44px] flex-1 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                  useCustomDuration
                    ? 'border-amber-400 bg-amber-500/15 text-amber-300'
                    : 'border-white/10 bg-[#0D1015] text-slate-300 hover:border-white/25'
                }`}
              >
                Custom
              </button>
            </div>
            {useCustomDuration && (
              <div className="mt-2.5">
                <label htmlFor="custom-duration" className="block text-xs text-slate-400">
                  Custom seconds (10 to 90)
                </label>
                <input
                  id="custom-duration"
                  type="number"
                  min={10}
                  max={90}
                  value={customDuration}
                  onChange={(e) => setCustomDuration(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-white/15 bg-[#0D1015] px-3 py-2.5 font-mono text-sm text-white focus:border-amber-400 focus:outline-none"
                />
              </div>
            )}
          </div>

          {/* Editing Style (Video Edit only) */}
          {mode === 'video_edit' && (
            <div>
              <span className="block text-sm font-medium text-slate-200">Editing Style</span>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {STYLES.map((s) => {
                  const active = styleMode === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setStyleMode(s.id)}
                      className={`min-h-[44px] rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${
                        active
                          ? 'border-amber-400 bg-amber-500/15 text-amber-300'
                          : 'border-white/10 bg-[#0D1015] text-slate-300 hover:border-white/25'
                      }`}
                    >
                      {s.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Pre-Generation Edit Options */}
          <EditOptionsPanel
            mode={mode}
            value={editOptions}
            onChange={handleEditOptionsChange}
          />

          {/* Creative Direction */}
          <div>
            <label htmlFor="creative-note" className="block text-sm font-medium text-slate-200">
              Creative Direction (Optional)
            </label>
            <textarea
              id="creative-note"
              rows={2}
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              placeholder={
                mode === 'music_montage'
                  ? 'Fast beat drops, neon anime city aesthetic, punchy opening hook...'
                  : 'Focus on the punchline at the end, keep captions bold and clean...'
              }
              className="mt-1.5 w-full rounded-lg border border-white/15 bg-[#0D1015] px-3 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
            />
          </div>

          {uploading && (
            <div className="rounded-lg border border-white/10 bg-[#0D1015] p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300">{uploadStatusLabel}</span>
                <span className="font-mono tabular-nums text-amber-400">{uploadProgress}%</span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-sm bg-slate-800">
                <div
                  className="h-full bg-amber-500 transition-all duration-150"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}

          {submitError && (
            <div className="rounded-lg border border-red-500/40 bg-red-950/40 p-3 text-xs text-red-200">
              {submitError}
            </div>
          )}

          <div className="pt-1">
            <button
              type="submit"
              disabled={uploading}
              className="min-h-[48px] w-full rounded-lg bg-amber-500 px-4 py-3 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {uploading
                ? mode === 'music_montage'
                  ? 'Uploading Track...'
                  : 'Uploading Video...'
                : mode === 'music_montage'
                  ? 'Analyze Song & Find Clips'
                  : 'Send to AI Editor'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

