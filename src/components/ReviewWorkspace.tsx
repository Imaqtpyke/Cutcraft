import {
  ArrowLeft,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Film,
  RefreshCw,
  Sliders,
  Trash2,
  Wand2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AiDirectorModel,
  CameraMotion,
  CaptionFont,
  CaptionPhrase,
  CaptionStyle,
  ColorGradePreset,
  CropFocusMode,
  EditIntensity,
  EditScript,
  FilmLook,
  MotionGraphicItem,
  MotionGraphicType,
  StageLayout,
  TransitionType,
  VideoJob,
} from '../types/editor';
import { BeatTimelineStrip } from './BeatTimelineStrip';
import { InteractivePreviewPlayer, type SafeZoneMode } from './InteractivePreviewPlayer';

interface ReviewWorkspaceProps {
  job: VideoJob;
  aiModel?: AiDirectorModel;
  onBackToStation: () => void;
  onNotify: (msg: string) => void;
  onJobUpdated: (job: VideoJob) => void;
}

interface PreparedBlob {
  blobUrl: string;
  filename: string;
  sizeMb: string;
}

export function ReviewWorkspace({
  job,
  aiModel,
  onBackToStation,
  onNotify,
  onJobUpdated,
}: ReviewWorkspaceProps) {
  const [safeZone, setSafeZone] = useState<SafeZoneMode>('tiktok');
  const [activeTab, setActiveTab] = useState<'controls' | 'captions' | 'script' | 'copy'>('controls');
  const [tweakText, setTweakText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [selectingClipId, setSelectingClipId] = useState<string | null>(null);
  const [downloadingKind, setDownloadingKind] = useState<'draft' | 'hd' | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [preparedBlobs, setPreparedBlobs] = useState<Partial<Record<'draft' | 'hd', PreparedBlob>>>({});
  const [localError, setLocalError] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [visibleCaptionsCount, setVisibleCaptionsCount] = useState(30);
  const [visibleSegmentsCount, setVisibleSegmentsCount] = useState(25);

  const [draftScript, setDraftScript] = useState<EditScript | null>(job.editScript || null);
  const preparedBlobsRef = useRef(preparedBlobs);
  preparedBlobsRef.current = preparedBlobs;

  useEffect(() => {
    setVisibleCaptionsCount(30);
    setVisibleSegmentsCount(25);
  }, [job.id, job.activeClipId]);

  useEffect(() => {
    if (job.editScript) {
      setDraftScript(job.editScript);
    }
  }, [job.editScript, job.activeClipId]);

  useEffect(() => {
    setPreparedBlobs((prev) => {
      if (prev.draft) URL.revokeObjectURL(prev.draft.blobUrl);
      if (prev.hd) URL.revokeObjectURL(prev.hd.blobUrl);
      return {};
    });
  }, [job.draftVideoUrl, job.activeClipId]);

  useEffect(() => {
    setPreparedBlobs((prev) => {
      if (!prev.hd) return prev;
      URL.revokeObjectURL(prev.hd.blobUrl);
      const next = { ...prev };
      delete next.hd;
      return next;
    });
  }, [job.hdVideoUrl]);

  useEffect(() => {
    return () => {
      const current = preparedBlobsRef.current;
      if (current.draft) URL.revokeObjectURL(current.draft.blobUrl);
      if (current.hd) URL.revokeObjectURL(current.hd.blobUrl);
    };
  }, []);

  const hasUnrenderedChanges = useMemo(() => {
    if (!draftScript || !job.editScript) return false;
    return JSON.stringify(draftScript) !== JSON.stringify(job.editScript);
  }, [draftScript, job.editScript]);

  const isRendering =
    job.stage === 'rendering_draft' ||
    job.stage === 'exporting_hd' ||
    job.stage === 'directing';

  const isMusicMontage = job.config.mode === 'music_montage';
  const activeClipId = job.activeClipId || job.clips?.[0]?.id || 'clip_1';
  const activeVideoSrc = job.hdVideoUrl || job.draftVideoUrl || '';
  const sourceVideoUrl = isMusicMontage
    ? undefined
    : job.sourceVideoUrl || `/api/jobs/${job.id}/video/source`;

  const handleSelectClip = async (clipId: string) => {
    if (clipId === activeClipId || selectingClipId || isRendering) return;
    setLocalError(null);
    setSelectingClipId(clipId);
    try {
      const res = await fetch(`/api/jobs/${job.id}/select-clip`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clipId }),
      });
      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json')
        ? ((await res.json()) as { job?: VideoJob; error?: string })
        : {};
      if (!res.ok || !data.job) {
        const msg = data.error || 'Could not switch clip. Try again.';
        setLocalError(msg);
        onNotify(msg);
      } else {
        onJobUpdated(data.job);
      }
    } catch {
      setLocalError('Network error while switching clip.');
    } finally {
      setSelectingClipId(null);
    }
  };

  const handleDownloadVideo = async (url: string, label: string, suffix: 'draft' | 'hd') => {
    if (downloadingKind) return;
    setLocalError(null);
    setDownloadingKind(suffix);
    setDownloadProgress(0);
    try {
      const downloadUrl = `${url}${url.includes('?') ? '&' : '?'}download=1`;
      let totalBytes = 0;
      try {
        const headRes = await fetch(downloadUrl, { method: 'HEAD', cache: 'no-store' });
        if (headRes.ok) {
          totalBytes = Number(headRes.headers.get('content-length')) || 0;
        }
      } catch {
        // Ignore HEAD failure and proceed with standard GET
      }

      let blob: Blob;
      const RANGE_CHUNK_SIZE = 8 * 1024 * 1024;
      const RANGE_THRESHOLD = 16 * 1024 * 1024;

      if (totalBytes > RANGE_THRESHOLD) {
        const chunks: BlobPart[] = [];
        let offset = 0;
        while (offset < totalBytes) {
          const end = Math.min(totalBytes - 1, offset + RANGE_CHUNK_SIZE - 1);
          const partRes = await fetch(downloadUrl, {
            cache: 'no-store',
            headers: { Range: `bytes=${offset}-${end}` },
          });
          const ct = partRes.headers.get('content-type') || '';
          if ((!partRes.ok && partRes.status !== 206) || ct.includes('text/html')) {
            throw new Error(`HTTP ${partRes.status}`);
          }
          const buf = await partRes.arrayBuffer();
          if (buf.byteLength === 0) break;
          chunks.push(buf);
          offset += buf.byteLength;
          setDownloadProgress(Math.min(100, Math.round((offset / totalBytes) * 100)));
        }
        blob = new Blob(chunks, { type: 'video/mp4' });
      } else {
        const res = await fetch(downloadUrl, { cache: 'no-store' });
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || contentType.includes('text/html')) {
          let serverMsg = '';
          if (contentType.includes('application/json')) {
            try {
              const errJson = (await res.json()) as { error?: string };
              serverMsg = errJson.error || '';
            } catch {
              // Ignore parse error
            }
          }
          throw new Error(serverMsg || `HTTP ${res.status}`);
        }

        const contentLength = Number(res.headers.get('content-length')) || 0;
        if (res.body && typeof res.body.getReader === 'function') {
          const reader = res.body.getReader();
          const chunks: BlobPart[] = [];
          let loaded = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              chunks.push(new Uint8Array(value));
              loaded += value.byteLength;
              if (contentLength > 0) {
                setDownloadProgress(Math.min(100, Math.round((loaded / contentLength) * 100)));
              }
            }
          }
          blob = new Blob(chunks, { type: 'video/mp4' });
        } else {
          blob = await res.blob();
        }
      }

      if (blob.size === 0) {
        throw new Error('Rendered video file was empty.');
      }

      const blobUrl = URL.createObjectURL(blob);
      const base =
        job.originalFilename.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_') ||
        'cutcraft_edit';
      const filename = `${base}_${activeClipId}_${job.config.platform}_${suffix}.mp4`;
      const sizeMb = (blob.size / (1024 * 1024)).toFixed(1);

      setPreparedBlobs((prev) => {
        if (prev[suffix]) {
          URL.revokeObjectURL(prev[suffix]!.blobUrl);
        }
        return {
          ...prev,
          [suffix]: { blobUrl, filename, sizeMb },
        };
      });

      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = filename;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();

      onNotify(
        `${label} ready (${sizeMb} MB). Click Save Ready File if the download did not start.`,
      );
    } catch (err) {
      const detail =
        err instanceof Error && !/^HTTP \d+$/.test(err.message)
          ? err.message
          : `Could not download ${label}. Try opening the video in a new tab or exporting again.`;
      setLocalError(detail);
      onNotify(`Could not download ${label}.`);
    } finally {
      setDownloadingKind(null);
      setDownloadProgress(null);
    }
  };

  const handleRerender = async () => {
    if (!draftScript) return;
    setLocalError(null);
    setSubmitting(true);
    try {
      const res = await fetch(`/api/jobs/${job.id}/rerender`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...draftScript, clipId: activeClipId }),
      });
      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json')
        ? ((await res.json()) as { job?: VideoJob; error?: string })
        : {};
      if (!res.ok || !data.job) {
        const msg =
          res.status === 404
            ? 'Session expired after a server restart. Return to Station and upload the clip again.'
            : data.error || 'Could not re-render preview. Try again.';
        setLocalError(msg);
        onNotify(msg);
      } else {
        onJobUpdated(data.job);
        onNotify('Rendering MP4 preview with your updated controls.');
      }
    } catch {
      const msg = 'Network error while starting render. Try again.';
      setLocalError(msg);
      onNotify(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleAiTweak = async () => {
    const trimmed = tweakText.trim();
    if (!trimmed) return;
    setLocalError(null);
    setSubmitting(true);
    try {
      const res = await fetch(`/api/jobs/${job.id}/tweak`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instruction: trimmed, clipId: activeClipId, aiModel }),
      });
      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json')
        ? ((await res.json()) as { job?: VideoJob; error?: string })
        : {};
      if (!res.ok || !data.job) {
        const msg =
          res.status === 404
            ? 'Session expired after a server restart. Return to Station and upload the clip again.'
            : data.error || 'Could not apply AI tweak. Try again.';
        setLocalError(msg);
        onNotify(msg);
      } else {
        setTweakText('');
        onJobUpdated(data.job);
        onNotify('AI Editor is updating your Edit Script.');
      }
    } catch {
      const msg = 'Network error while sending tweak. Try again.';
      setLocalError(msg);
      onNotify(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportHd = async () => {
    setLocalError(null);
    setSubmitting(true);
    try {
      // Save any pending live tweaks first if unrendered changes exist
      if (hasUnrenderedChanges && draftScript) {
        await fetch(`/api/jobs/${job.id}/rerender`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...draftScript, clipId: activeClipId }),
        });
      }
      const res = await fetch(`/api/jobs/${job.id}/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clipId: activeClipId }),
      });
      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json')
        ? ((await res.json()) as { job?: VideoJob; error?: string })
        : {};
      if (!res.ok || !data.job) {
        const msg =
          res.status === 404
            ? 'Session expired after a server restart. Return to Station and upload the clip again.'
            : data.error || 'Could not start 1080p HD export.';
        setLocalError(msg);
        onNotify(msg);
      } else {
        onJobUpdated(data.job);
        onNotify('Mastering 1080p HD export.');
      }
    } catch {
      const msg = 'Network error starting HD export. Try again.';
      setLocalError(msg);
      onNotify(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(label);
      onNotify(`${label} copied.`);
      setTimeout(() => setCopiedField(null), 1800);
    } catch {
      onNotify('Could not copy to clipboard on this browser.');
    }
  };

  const updateCaptionText = (capId: string, newText: string) => {
    if (!draftScript) return;
    setDraftScript({
      ...draftScript,
      captions: draftScript.captions.map((c: CaptionPhrase) =>
        c.id === capId ? { ...c, text: newText, words: undefined } : c,
      ),
    });
  };

  const MULTI_ITEM_MG_TYPES = new Set<MotionGraphicType>([
    'list_cascade',
    'stacked_rows',
    'step_grid',
    'flow_pipeline',
  ]);

  const updateMotionGraphic = (
    mgId: string,
    patch: Partial<Pick<MotionGraphicItem, 'title' | 'subtitle' | 'type' | 'items'>>,
  ) => {
    if (!draftScript) return;
    setDraftScript({
      ...draftScript,
      motionGraphics: (draftScript.motionGraphics || []).map((mg) => {
        if (mg.id !== mgId) return mg;
        const nextType = patch.type ?? mg.type;
        const nextSub = patch.subtitle !== undefined ? patch.subtitle : mg.subtitle;
        let nextItems = patch.items !== undefined ? patch.items : mg.items;
        if (patch.subtitle !== undefined && MULTI_ITEM_MG_TYPES.has(nextType)) {
          const delim = patch.subtitle.includes('|') ? '|' : ',';
          nextItems = patch.subtitle
            .split(delim)
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 5);
        }
        return {
          ...mg,
          ...patch,
          type: nextType,
          subtitle: nextSub,
          items: nextItems,
        };
      }),
    });
  };

  const removeMotionGraphic = (mgId: string) => {
    if (!draftScript) return;
    setDraftScript({
      ...draftScript,
      motionGraphics: (draftScript.motionGraphics || []).filter((mg) => mg.id !== mgId),
    });
  };

  const updateSegmentMotion = (
    segId: string,
    patch: {
      cameraMotion?: CameraMotion;
      transitionIn?: TransitionType;
      stageLayout?: StageLayout;
      cropX?: number;
      cropXEnd?: number;
    },
  ) => {
    if (!draftScript) return;
    setDraftScript({
      ...draftScript,
      segments: draftScript.segments.map((s) => (s.id === segId ? { ...s, ...patch } : s)),
    });
  };

  if (!draftScript) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#0D1015] p-6 text-center">
        <p className="text-sm text-slate-300">Edit Script is still being prepared.</p>
        <button
          type="button"
          onClick={onBackToStation}
          className="mt-4 min-h-[44px] rounded-lg border border-white/15 bg-[#141821] px-4 py-2 text-sm font-medium text-white"
        >
          Back to Station
        </button>
      </div>
    );
  }

  const errorHeadline =
    job.stage === 'error' ? job.stageLabel || 'Export failed' : 'Action could not complete';
  const errorDetail =
    localError || job.errorMessage || 'Video rendering was interrupted. Try again.';

  const clipCandidates = job.clips || [];

  return (
    <div className="min-h-screen bg-[#0D1015] text-slate-100">
      {/* Sticky Top Action Bar */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#141821]">
        <div className="flex items-center justify-between gap-4 px-4 py-2.5 sm:px-6">
          <button
            type="button"
            onClick={onBackToStation}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg px-2 text-sm font-medium text-slate-300 hover:text-white whitespace-nowrap"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back to Station</span>
          </button>

          <div className="hidden min-w-0 flex-1 text-center sm:block">
            <p className="truncate text-sm font-medium text-white">{job.originalFilename}</p>
            <p className="text-xs text-slate-400">
              <span>{draftScript.aspectRatio}</span>
              <span className="mx-1.5" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{draftScript.targetDurationSec}s</span>
              <span className="mx-1.5" aria-hidden="true">·</span>
              <span>
                {isMusicMontage && job.audioAnalysis
                  ? `${job.audioAnalysis.bpm} BPM · ${job.audioAnalysis.mood}`
                  : draftScript.detectedCategory.replace('_', ' ')}
              </span>
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {job.hdVideoUrl && !hasUnrenderedChanges ? (
              <>
                {preparedBlobs.hd ? (
                  <a
                    href={preparedBlobs.hd.blobUrl}
                    download={preparedBlobs.hd.filename}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 whitespace-nowrap"
                  >
                    <Download className="h-4 w-4" />
                    <span>Save Ready File ({preparedBlobs.hd.sizeMb} MB)</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleDownloadVideo(job.hdVideoUrl!, '1080p HD MP4', 'hd')}
                    disabled={downloadingKind !== null}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-60 whitespace-nowrap"
                  >
                    <Download className="h-4 w-4" />
                    <span>
                      {downloadingKind === 'hd'
                        ? downloadProgress !== null
                          ? `Preparing HD ${downloadProgress}%`
                          : 'Preparing HD...'
                        : 'Save 1080p MP4'}
                    </span>
                  </button>
                )}
                <a
                  href={job.hdVideoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open 1080p MP4 in New Tab"
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-white/15 bg-[#0D1015] px-3 py-2 text-xs font-medium text-slate-200 hover:border-white/30 whitespace-nowrap"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Open Video</span>
                </a>
              </>
            ) : (
              <button
                type="button"
                onClick={handleExportHd}
                disabled={isRendering || submitting}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50 whitespace-nowrap"
              >
                <Film className="h-4 w-4" />
                <span>
                  {job.stage === 'exporting_hd'
                    ? `Exporting HD ${job.progress}%`
                    : 'Export 1080p HD'}
                </span>
              </button>
            )}
          </div>
        </div>

        {job.stage === 'exporting_hd' && (
          <div className="border-t border-white/10 bg-[#0D1015] px-4 py-2 sm:px-6">
            <div className="mx-auto flex max-w-6xl items-center gap-3">
              <span className="text-xs font-medium text-amber-300">
                {job.stageLabel || 'Mastering 1080p HD export'}
              </span>
              <div className="h-1.5 flex-1 overflow-hidden rounded bg-white/10">
                <div
                  className="h-full bg-amber-500 transition-all duration-300"
                  style={{ width: `${Math.max(8, Math.min(100, job.progress || 25))}%` }}
                />
              </div>
              <span className="font-mono text-xs tabular-nums text-slate-300">
                {job.progress}%
              </span>
            </div>
          </div>
        )}
      </header>

      {/* Multi-Clip Extracted Candidates Strip */}
      {clipCandidates.length > 1 && (
        <div className="border-b border-white/10 bg-[#10141C]">
          <div className="mx-auto max-w-6xl px-4 py-3 lg:px-6">
            <p className="mb-2 text-xs font-medium text-slate-400">
              Extracted Viral Clips ({clipCandidates.length})
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              {clipCandidates.map((clip, idx) => {
                const selected = clip.id === activeClipId;
                return (
                  <button
                    key={clip.id}
                    type="button"
                    onClick={() => handleSelectClip(clip.id)}
                    disabled={isRendering || Boolean(selectingClipId)}
                    className={`flex min-h-[44px] flex-col justify-between rounded-lg border p-2.5 text-left transition-colors ${
                      selected
                        ? 'border-amber-400 bg-amber-500/12'
                        : 'border-white/10 bg-[#141821] hover:border-white/25'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-semibold text-amber-400">
                        #{idx + 1} · {clip.durationSec}s
                      </span>
                      <span className="rounded bg-[#0D1015] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-emerald-300">
                        Score {clip.viralityScore}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-xs font-semibold text-white">{clip.title}</p>
                    <p className="mt-0.5 truncate text-[11px] text-slate-400">
                      {clip.viralityReason}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {(job.stage === 'error' || localError) && (
        <div className="mx-auto mt-4 max-w-6xl px-4 lg:px-6">
          <div className="flex flex-col justify-between gap-3 rounded-lg border border-red-500/40 bg-red-950/35 px-4 py-3 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-semibold text-red-200">{errorHeadline}</p>
              <p className="mt-0.5 text-xs text-red-200/80">{errorDetail}</p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportHd}
                disabled={submitting || isRendering}
                className="min-h-[40px] rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
              >
                Retry HD Export
              </button>
              <button
                type="button"
                onClick={handleRerender}
                disabled={submitting || isRendering}
                className="min-h-[40px] rounded-lg border border-white/20 bg-[#141821] px-3.5 py-1.5 text-xs font-medium text-white hover:border-white/35 disabled:opacity-50"
              >
                Render Draft MP4
              </button>
              <button
                type="button"
                onClick={onBackToStation}
                className="min-h-[40px] rounded-lg border border-white/20 bg-[#141821] px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:border-white/35"
              >
                Back to Station
              </button>
            </div>
          </div>
        </div>
      )}

      <main className="mx-auto grid max-w-6xl grid-cols-1 gap-6 p-4 lg:grid-cols-12 lg:p-6">
        {/* Left Column: Instant Live Preview + Rendered MP4 Player + Safe-Zone Guides */}
        <section className="flex flex-col items-center lg:col-span-5">
          <div className="w-full max-w-[360px]">
            {/* Safe Zone Overlay Switcher */}
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300">
                <Eye className="h-3.5 w-3.5 text-amber-400" />
                <span>Safe Zones</span>
              </span>
              <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-[#141821] p-1">
                {(['off', 'tiktok', 'shorts', 'reels'] as SafeZoneMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setSafeZone(mode)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
                      safeZone === mode
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {mode === 'shorts' ? 'Shorts' : mode}
                  </button>
                ))}
              </div>
            </div>

            <InteractivePreviewPlayer
              sourceVideoUrl={sourceVideoUrl}
              renderedVideoUrl={activeVideoSrc}
              editScript={draftScript}
              safeZone={safeZone}
              hasUnrenderedChanges={hasUnrenderedChanges}
              isRendering={isRendering}
              stageLabel={job.stageLabel}
              progress={job.progress}
            />

            {/* Render Draft CTA when switching to an unrendered clip or editing */}
            {(!job.draftVideoUrl || hasUnrenderedChanges) && (
              <button
                type="button"
                onClick={handleRerender}
                disabled={submitting || isRendering}
                className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-amber-400/50 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>
                  {job.draftVideoUrl ? 'Render Updated Draft MP4' : 'Render Draft MP4'}
                </span>
              </button>
            )}

            {job.draftVideoUrl && (
              <div className="mt-3 space-y-2">
                <div className="flex items-center gap-2">
                  {preparedBlobs.draft ? (
                    <a
                      href={preparedBlobs.draft.blobUrl}
                      download={preparedBlobs.draft.filename}
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                    >
                      <Download className="h-4 w-4" />
                      <span>Save Ready Draft ({preparedBlobs.draft.sizeMb} MB)</span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleDownloadVideo(job.draftVideoUrl!, 'Draft MP4', 'draft')}
                      disabled={downloadingKind !== null}
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg border border-white/15 bg-[#141821] px-3 py-2 text-xs font-medium text-slate-200 hover:border-white/30 disabled:opacity-60"
                    >
                      <Download className="h-4 w-4 text-slate-400" />
                      <span>
                        {downloadingKind === 'draft'
                          ? downloadProgress !== null
                            ? `Preparing ${downloadProgress}%`
                            : 'Preparing Draft...'
                          : 'Save Draft MP4'}
                      </span>
                    </button>
                  )}
                  <a
                    href={job.draftVideoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open Draft MP4 in New Tab"
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-[#141821] px-3 py-2 text-xs font-medium text-slate-200 hover:border-white/30"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Open</span>
                  </a>
                </div>

                {job.hdVideoUrl && (
                  <div className="flex items-center gap-2">
                    {preparedBlobs.hd ? (
                      <a
                        href={preparedBlobs.hd.blobUrl}
                        download={preparedBlobs.hd.filename}
                        className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                      >
                        <Download className="h-4 w-4" />
                        <span>Save Ready HD ({preparedBlobs.hd.sizeMb} MB)</span>
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleDownloadVideo(job.hdVideoUrl!, '1080p HD MP4', 'hd')}
                        disabled={downloadingKind !== null}
                        className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg bg-amber-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-60"
                      >
                        <Download className="h-4 w-4" />
                        <span>
                          {downloadingKind === 'hd'
                            ? downloadProgress !== null
                              ? `Preparing HD ${downloadProgress}%`
                              : 'Preparing HD...'
                            : 'Save HD MP4'}
                        </span>
                      </button>
                    )}
                    <a
                      href={job.hdVideoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open 1080p MP4 in New Tab"
                      className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-[#141821] px-3 py-2 text-xs font-medium text-slate-200 hover:border-white/30"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>Open</span>
                    </a>
                  </div>
                )}

                <p className="text-[11px] leading-snug text-slate-400">
                  If your browser blocks in-frame downloads, click Open to save from a new tab.
                </p>
              </div>
            )}
          </div>
        </section>

        {/* Right Column: AI Director Notes + Controls + Captions + Edit Script */}
        <section className="space-y-5 lg:col-span-7">
          {/* AI Director Summary */}
          <div className="rounded-lg border border-white/10 bg-[#141821] p-4 sm:p-5">
            <h3 className="font-display text-base font-semibold text-white">
              AI Director Strategy
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-300">
              {draftScript.directorSummary}
            </p>
            {draftScript.researchInsights.length > 0 && (
              <ul className="mt-3 space-y-1.5 border-t border-white/10 pt-3 text-xs text-slate-300">
                {draftScript.researchInsights.map((tip, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="font-mono text-amber-400">{i + 1}.</span>
                    <span>{tip}</span>
                  </li>
                ))}
              </ul>
            )}
            {draftScript.researchSources.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-white/10 pt-3 text-xs">
                <span className="text-slate-400">Research Sources:</span>
                {draftScript.researchSources.map((src, i) => (
                  <a
                    key={i}
                    href={src.uri}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-cyan-400 hover:underline"
                  >
                    <span className="max-w-[180px] truncate">{src.title}</span>
                    <ExternalLink className="h-3 w-3 shrink-0" />
                  </a>
                ))}
              </div>
            )}
            {isMusicMontage && (
              <div className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                Campaign Reminder: Link the official TikTok sound manually when publishing, keep the song as primary audio, and submit within 3 hours of posting.
              </div>
            )}
            {isMusicMontage &&
              (job.montageCandidates || []).some((c) => c.provider === 'coverr') && (
                <p className="mt-2.5 text-xs text-slate-400">
                  Stock clips include footage from{' '}
                  <a
                    href="https://coverr.co"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-cyan-400 underline hover:text-cyan-300"
                  >
                    Coverr.co
                  </a>
                  .
                </p>
              )}
          </div>

          {isMusicMontage && job.audioAnalysis && (
            <BeatTimelineStrip
              mode="compiled"
              audioAnalysis={job.audioAnalysis}
              audioStartSec={job.config.audioStartSec ?? job.audioAnalysis.bestAudioStartSec ?? 0}
              targetDurationSec={draftScript.targetDurationSec}
              beatSyncPace={job.config.beatSyncPace || 'every_2_beats'}
              segments={draftScript.segments}
              candidates={job.montageCandidates || []}
              onInspectInScript={() => setActiveTab('script')}
            />
          )}

          {/* Ask AI to Tweak in Plain English */}
          <div className="rounded-lg border border-white/10 bg-[#141821] p-4">
            <label htmlFor="ai-tweak-input" className="block text-sm font-medium text-white">
              Ask AI Editor to Adjust Clip
            </label>
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <input
                id="ai-tweak-input"
                type="text"
                value={tweakText}
                onChange={(e) => setTweakText(e.target.value)}
                placeholder="e.g., Make the intro tighter and use clean pop captions..."
                className="min-h-[44px] flex-1 rounded-lg border border-white/15 bg-[#0D1015] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleAiTweak}
                disabled={submitting || isRendering || !tweakText.trim()}
                className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-lg bg-[#1E293B] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#293548] disabled:opacity-50"
              >
                <Wand2 className="h-4 w-4 text-amber-400" />
                <span>Apply AI Tweak</span>
              </button>
            </div>
          </div>

          {/* Workspace Tabs */}
          <div className="rounded-lg border border-white/10 bg-[#141821]">
            <div className="flex overflow-x-auto border-b border-white/10 px-2 pt-2">
              {[
                { id: 'controls', label: 'Controls', icon: Sliders },
                { id: 'captions', label: `Captions (${draftScript.captions.length})`, icon: Film },
                { id: 'script', label: 'Edit Script', icon: Code2 },
                { id: 'copy', label: 'Post Copy', icon: Copy },
              ].map((t) => {
                const Icon = t.icon;
                const active = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveTab(t.id as typeof activeTab)}
                    className={`inline-flex min-h-[44px] items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'border-amber-400 text-amber-300'
                        : 'border-transparent text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="p-4 sm:p-5">
              {activeTab === 'controls' && (
                <div className="space-y-4">
                  <div>
                    <label htmlFor="hook-title" className="block text-xs font-medium text-slate-300">
                      Opening Hook Title
                    </label>
                    <input
                      id="hook-title"
                      type="text"
                      value={draftScript.hookTitle}
                      onChange={(e) =>
                        setDraftScript({ ...draftScript, hookTitle: e.target.value })
                      }
                      className="mt-1.5 min-h-[44px] w-full rounded-lg border border-white/15 bg-[#0D1015] px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="caption-style" className="block text-xs font-medium text-slate-300">
                        Caption Style
                      </label>
                      <select
                        id="caption-style"
                        value={draftScript.captionStyle}
                        onChange={(e) =>
                          setDraftScript({
                            ...draftScript,
                            captionStyle: e.target.value as CaptionStyle,
                          })
                        }
                        className="mt-1.5 min-h-[44px] w-full rounded-lg border border-white/15 bg-[#0D1015] px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
                      >
                        <option value="karaoke_bold">Karaoke Word Highlight</option>
                        <option value="pop_clean">Pop Clean Emphasis</option>
                        <option value="minimal_bottom">Minimal Dark Box</option>
                        <option value="none">No Captions</option>
                      </select>
                    </div>

                    <div>
                      <label htmlFor="caption-font" className="block text-xs font-medium text-slate-300">
                        Typography Font
                      </label>
                      <select
                        id="caption-font"
                        value={draftScript.captionFont || 'liberation_sans'}
                        onChange={(e) =>
                          setDraftScript({
                            ...draftScript,
                            captionFont: e.target.value as CaptionFont,
                          })
                        }
                        className="mt-1.5 min-h-[44px] w-full rounded-lg border border-white/15 bg-[#0D1015] px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
                      >
                        <option value="liberation_sans">Clean Sans (Liberation)</option>
                        <option value="jetbrains_mono">Tech Mono (JetBrains Mono)</option>
                        <option value="dejavu_sans">Bold Geometric (DejaVu Sans)</option>
                      </select>
                    </div>

                    <div>
                      <label htmlFor="crop-focus" className="block text-xs font-medium text-slate-300">
                        Framing & Crop Focus
                      </label>
                      <select
                        id="crop-focus"
                        value={draftScript.cropFocus}
                        onChange={(e) =>
                          setDraftScript({
                            ...draftScript,
                            cropFocus: e.target.value as CropFocusMode,
                          })
                        }
                        className="mt-1.5 min-h-[44px] w-full rounded-lg border border-white/15 bg-[#0D1015] px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
                      >
                        <option value="auto">Auto Subject Tracking</option>
                        <option value="center">Center Lock</option>
                        <option value="left">Left Side Focus</option>
                        <option value="right">Right Side Focus</option>
                        <option value="gaming_split">Gaming Split-Screen (9:16)</option>
                      </select>
                    </div>

                    <div>
                      <label htmlFor="color-preset" className="block text-xs font-medium text-slate-300">
                        Color Grade
                      </label>
                      <select
                        id="color-preset"
                        value={draftScript.colorPreset}
                        onChange={(e) =>
                          setDraftScript({
                            ...draftScript,
                            colorPreset: e.target.value as ColorGradePreset,
                          })
                        }
                        className="mt-1.5 min-h-[44px] w-full rounded-lg border border-white/15 bg-[#0D1015] px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
                      >
                        <option value="natural">Natural</option>
                        <option value="studio_crisp">Studio Crisp</option>
                        <option value="cinematic_warm">Cinematic Warm</option>
                        <option value="high_contrast">High Contrast</option>
                      </select>
                    </div>

                    <div>
                      <label htmlFor="film-look" className="block text-xs font-medium text-slate-300">
                        Film Look & Texture
                      </label>
                      <select
                        id="film-look"
                        value={draftScript.filmLook || 'clean'}
                        onChange={(e) =>
                          setDraftScript({
                            ...draftScript,
                            filmLook: e.target.value as FilmLook,
                          })
                        }
                        className="mt-1.5 min-h-[44px] w-full rounded-lg border border-white/15 bg-[#0D1015] px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
                      >
                        <option value="clean">Clean Sharp</option>
                        <option value="cinematic_vignette">Cinematic Vignette</option>
                        <option value="film_16mm">16mm Film Grain</option>
                      </select>
                    </div>

                    <div>
                      <label htmlFor="edit-intensity" className="block text-xs font-medium text-slate-300">
                        Pacing Intensity
                      </label>
                      <select
                        id="edit-intensity"
                        value={draftScript.editIntensity}
                        onChange={(e) =>
                          setDraftScript({
                            ...draftScript,
                            editIntensity: e.target.value as EditIntensity,
                          })
                        }
                        className="mt-1.5 min-h-[44px] w-full rounded-lg border border-white/15 bg-[#0D1015] px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
                      >
                        <option value="minimal">Minimal</option>
                        <option value="balanced">Balanced</option>
                        <option value="high_energy">High Energy</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2">
                    <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-slate-200">
                      <input
                        type="checkbox"
                        checked={draftScript.motionGraphicsEnabled ?? true}
                        onChange={(e) =>
                          setDraftScript({ ...draftScript, motionGraphicsEnabled: e.target.checked })
                        }
                        className="h-4 w-4 accent-amber-500"
                      />
                      <span>Motion Graphic Cards</span>
                    </label>

                    <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-slate-200">
                      <input
                        type="checkbox"
                        checked={draftScript.showProgressBar ?? true}
                        onChange={(e) =>
                          setDraftScript({ ...draftScript, showProgressBar: e.target.checked })
                        }
                        className="h-4 w-4 accent-amber-500"
                      />
                      <span>Top Retention Progress Bar</span>
                    </label>

                    <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-slate-200">
                      <input
                        type="checkbox"
                        checked={draftScript.audioNormalize}
                        onChange={(e) =>
                          setDraftScript({ ...draftScript, audioNormalize: e.target.checked })
                        }
                        className="h-4 w-4 accent-amber-500"
                      />
                      <span>Normalize Audio (-14 LUFS)</span>
                    </label>

                    <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-slate-200">
                      <input
                        type="checkbox"
                        checked={draftScript.sfxEnabled}
                        onChange={(e) =>
                          setDraftScript({ ...draftScript, sfxEnabled: e.target.checked })
                        }
                        className="h-4 w-4 accent-amber-500"
                      />
                      <span>Transition & Card SFX</span>
                    </label>
                  </div>

                  {(draftScript.motionGraphics || []).length > 0 && (
                    <div className="space-y-2.5 border-t border-white/10 pt-3">
                      <p className="text-xs font-medium text-slate-300">
                        Motion Graphic Overlays ({draftScript.motionGraphics.length})
                      </p>
                      <div className="space-y-2">
                        {draftScript.motionGraphics.map((mg) => {
                          const isMultiItem = MULTI_ITEM_MG_TYPES.has(mg.type);
                          const subDisplayValue =
                            isMultiItem && (!mg.subtitle || mg.subtitle.trim() === '') && mg.items?.length
                              ? mg.items.join(' | ')
                              : mg.subtitle || '';
                          return (
                            <div
                              key={mg.id}
                              className="flex flex-col gap-2 rounded-lg border border-white/10 bg-[#0D1015] p-3 sm:flex-row sm:items-center"
                            >
                              <div className="w-36 shrink-0">
                                <select
                                  value={mg.type}
                                  aria-label="Overlay template type"
                                  onChange={(e) =>
                                    updateMotionGraphic(mg.id, {
                                      type: e.target.value as MotionGraphicType,
                                    })
                                  }
                                  className="w-full rounded border border-amber-400/30 bg-amber-500/10 px-1.5 py-1 font-mono text-[11px] text-amber-300 focus:border-amber-400 focus:outline-none"
                                >
                                  <option value="selection_box" className="bg-[#0D1015] text-slate-200">
                                    selection box
                                  </option>
                                  <option value="headline_punch" className="bg-[#0D1015] text-slate-200">
                                    headline punch
                                  </option>
                                  <option value="list_cascade" className="bg-[#0D1015] text-slate-200">
                                    list cascade
                                  </option>
                                  <option value="stacked_rows" className="bg-[#0D1015] text-slate-200">
                                    stacked rows
                                  </option>
                                  <option value="step_grid" className="bg-[#0D1015] text-slate-200">
                                    step grid
                                  </option>
                                  <option value="flow_pipeline" className="bg-[#0D1015] text-slate-200">
                                    flow pipeline
                                  </option>
                                  <option value="terminal_meter" className="bg-[#0D1015] text-slate-200">
                                    terminal meter
                                  </option>
                                  <option value="polarity_invert" className="bg-[#0D1015] text-slate-200">
                                    polarity invert
                                  </option>
                                  <option value="lower_third" className="bg-[#0D1015] text-slate-200">
                                    lower third
                                  </option>
                                  <option value="stat_callout" className="bg-[#0D1015] text-slate-200">
                                    stat callout
                                  </option>
                                  <option value="keyword_badge" className="bg-[#0D1015] text-slate-200">
                                    keyword badge
                                  </option>
                                </select>
                                <p className="mt-1 font-mono text-[11px] tabular-nums text-slate-400">
                                  {mg.startSec.toFixed(1)}s - {mg.endSec.toFixed(1)}s
                                </p>
                              </div>
                              <div className="grid flex-1 grid-cols-1 gap-2 sm:grid-cols-2">
                                <input
                                  type="text"
                                  value={mg.title}
                                  aria-label="Overlay title"
                                  onChange={(e) =>
                                    updateMotionGraphic(mg.id, { title: e.target.value })
                                  }
                                  placeholder="Overlay title"
                                  className="min-h-[38px] rounded-md border border-white/10 bg-[#141821] px-2.5 py-1.5 text-xs text-white focus:border-amber-400 focus:outline-none"
                                />
                                <input
                                  type="text"
                                  value={subDisplayValue}
                                  aria-label={isMultiItem ? 'Items separated by |' : 'Overlay subtitle (Optional)'}
                                  onChange={(e) =>
                                    updateMotionGraphic(mg.id, { subtitle: e.target.value })
                                  }
                                  placeholder={isMultiItem ? 'Item 1 | Item 2 | Item 3' : 'Subtitle (Optional)'}
                                  className="min-h-[38px] rounded-md border border-white/10 bg-[#141821] px-2.5 py-1.5 text-xs text-slate-200 focus:border-amber-400 focus:outline-none"
                                />
                              </div>
                              <button
                                type="button"
                                onClick={() => removeMotionGraphic(mg.id)}
                                aria-label="Remove motion graphic"
                                className="inline-flex min-h-[38px] min-w-[38px] shrink-0 items-center justify-center rounded-md border border-white/10 text-slate-400 hover:border-red-500/40 hover:text-red-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={handleRerender}
                    disabled={submitting || isRendering}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-amber-400/50 bg-amber-500/15 px-4 py-2.5 text-sm font-semibold text-amber-300 transition-colors hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    <RefreshCw className="h-4 w-4" />
                    <span>Render Draft MP4</span>
                  </button>
                </div>
              )}

              {activeTab === 'captions' && (
                <div className="space-y-3">
                  {draftScript.captions.length === 0 ? (
                    <p className="text-sm text-slate-400">
                      No spoken captions detected in this clip.
                    </p>
                  ) : (
                    <>
                      <div className="max-h-[340px] space-y-2.5 overflow-y-auto pr-1">
                        {draftScript.captions.slice(0, visibleCaptionsCount).map((cap) => (
                          <div
                            key={cap.id}
                            className="flex items-center gap-3 rounded-lg border border-white/10 bg-[#0D1015] p-2.5"
                          >
                            <span className="w-20 shrink-0 font-mono text-xs tabular-nums text-slate-400">
                              {cap.startSec.toFixed(1)}s-{cap.endSec.toFixed(1)}s
                            </span>
                            <input
                              type="text"
                              value={cap.text}
                              onChange={(e) => updateCaptionText(cap.id, e.target.value)}
                              className="min-h-[38px] flex-1 rounded-md border border-white/10 bg-[#141821] px-2.5 py-1.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                            />
                          </div>
                        ))}
                      </div>
                      {draftScript.captions.length > visibleCaptionsCount && (
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                          <span>
                            Showing {visibleCaptionsCount} of {draftScript.captions.length} captions
                          </span>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => setVisibleCaptionsCount((c) => c + 30)}
                              className="rounded-md border border-white/15 bg-[#0D1015] px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-white/30"
                            >
                              Show 30 More
                            </button>
                            <button
                              type="button"
                              onClick={() => setVisibleCaptionsCount(draftScript.captions.length)}
                              className="rounded-md border border-white/15 bg-[#0D1015] px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-white/30"
                            >
                              Show All
                            </button>
                          </div>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={handleRerender}
                        disabled={submitting || isRendering}
                        className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-amber-400/50 bg-amber-500/15 px-4 py-2.5 text-sm font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
                      >
                        <RefreshCw className="h-4 w-4" />
                        <span>Render Caption Edits to MP4</span>
                      </button>
                    </>
                  )}
                </div>
              )}

              {activeTab === 'script' && (
                <div className="space-y-3">
                  <p className="text-xs text-slate-400">
                    Programmatic timeline cuts, subject framing, camera motion, and transitions:
                  </p>
                  <div className="space-y-2">
                    {(() => {
                      const clipById = new Map((job.montageCandidates || []).map((c) => [c.id, c]));
                      const beatStarts: number[] = [];
                      let acc = 0;
                      let prevDur = 0;
                      for (let k = 0; k < draftScript.segments.length; k++) {
                        const segItem = draftScript.segments[k];
                        const spd = Math.min(1.5, Math.max(0.65, segItem.speed || 1));
                        const rawD = Math.max(0.34, (segItem.endSec - segItem.startSec) / spd);
                        const ov =
                          k > 0 && segItem.transitionIn !== 'cut' && prevDur >= 0.36 && rawD >= 0.36
                            ? Math.round(Math.min(0.10, prevDur * 0.15, rawD * 0.15) * 30) / 30
                            : 0;
                        const st = Math.max(0, Math.round((acc - ov) * 100) / 100);
                        beatStarts.push(st);
                        acc = st + rawD;
                        prevDur = rawD;
                      }
                      return draftScript.segments.slice(0, visibleSegmentsCount).map((seg, i) => {
                        const linkedClip = seg.sourceClipId ? clipById.get(seg.sourceClipId) : undefined;
                        return (
                          <div
                            key={seg.id}
                            className="rounded-lg border border-white/10 bg-[#0D1015] p-3 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 font-mono tabular-nums text-amber-300">
                              <span className="flex flex-wrap items-center gap-2">
                                <span>
                                  {isMusicMontage
                                    ? `Cut ${i + 1} · Beat @ ${(beatStarts[i] ?? 0).toFixed(2)}s`
                                    : `Cut ${i + 1}: ${seg.startSec.toFixed(2)}s - ${seg.endSec.toFixed(2)}s`}
                                </span>
                                {isMusicMontage && (
                                  <span className="text-[11px] text-slate-400">
                                    (Src {seg.startSec.toFixed(1)}s-{seg.endSec.toFixed(1)}s)
                                  </span>
                                )}
                                {seg.flashIn && (
                                  <span className="rounded bg-white/15 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                                    Flash
                                  </span>
                                )}
                              </span>
                              <span className="text-slate-400">
                                {seg.speed.toFixed(2)}x speed · zoom {seg.zoomPunch.toFixed(2)}x
                              </span>
                            </div>
                            <p className="mt-1 text-slate-300">
                              {seg.reason}
                              {linkedClip ? ` (${linkedClip.matchedNiche}: ${linkedClip.tags.split(',')[0]?.trim() || linkedClip.query})` : ''}
                            </p>
                        <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                          <label className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                            <span>Camera</span>
                            <select
                              value={seg.cameraMotion || 'static'}
                              onChange={(e) =>
                                updateSegmentMotion(seg.id, {
                                  cameraMotion: e.target.value as CameraMotion,
                                })
                              }
                              className="rounded border border-white/10 bg-[#141821] px-2 py-1 text-[11px] text-slate-200 focus:border-amber-400 focus:outline-none"
                            >
                              <option value="static">Static</option>
                              <option value="push_in">Push In</option>
                              <option value="pull_out">Pull Out</option>
                              <option value="pan_left">Pan Left</option>
                              <option value="pan_right">Pan Right</option>
                            </select>
                          </label>
                          <label className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                            <span>Transition In</span>
                            <select
                              value={i === 0 ? 'cut' : seg.transitionIn}
                              disabled={i === 0}
                              onChange={(e) =>
                                updateSegmentMotion(seg.id, {
                                  transitionIn: e.target.value as TransitionType,
                                })
                              }
                              className="rounded border border-white/10 bg-[#141821] px-2 py-1 text-[11px] text-slate-200 focus:border-amber-400 focus:outline-none disabled:opacity-50"
                            >
                              <option value="cut">Hard Cut</option>
                              <option value="smoothleft">Smooth Left</option>
                              <option value="smoothright">Smooth Right</option>
                              <option value="wipeleft">Wipe Left</option>
                              <option value="slideup">Slide Up</option>
                              <option value="fadewhite">Flash White</option>
                              <option value="dissolve">Dissolve</option>
                              <option value="circleopen">Circle Open</option>
                            </select>
                          </label>
                          {draftScript.aspectRatio === '9:16' && (
                            <label className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                              <span>Stage</span>
                              <select
                                value={seg.stageLayout || 'full'}
                                onChange={(e) =>
                                  updateSegmentMotion(seg.id, {
                                    stageLayout: e.target.value as StageLayout,
                                  })
                                }
                                className="rounded border border-white/10 bg-[#141821] px-2 py-1 text-[11px] text-slate-200 focus:border-amber-400 focus:outline-none"
                              >
                                <option value="full">Full Frame</option>
                                <option value="split_stage">Split Stage</option>
                              </select>
                            </label>
                          )}
                          <label className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                            <span>Crop Start</span>
                            <input
                              type="range"
                              min={0}
                              max={1}
                              step={0.05}
                              value={seg.cropX ?? 0.5}
                              onChange={(e) =>
                                updateSegmentMotion(seg.id, { cropX: Number(e.target.value) })
                              }
                              className="w-20 accent-amber-500"
                            />
                          </label>
                          <label className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                            <span>Crop End</span>
                            <input
                              type="range"
                              min={0}
                              max={1}
                              step={0.05}
                              value={seg.cropXEnd ?? seg.cropX ?? 0.5}
                              onChange={(e) =>
                                updateSegmentMotion(seg.id, { cropXEnd: Number(e.target.value) })
                              }
                              className="w-20 accent-amber-500"
                            />
                          </label>
                        </div>
                      </div>
                        );
                      });
                    })()}
                  </div>
                  {draftScript.segments.length > visibleSegmentsCount && (
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                      <span>
                        Showing {visibleSegmentsCount} of {draftScript.segments.length} segments
                      </span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setVisibleSegmentsCount((c) => c + 25)}
                          className="rounded-md border border-white/15 bg-[#0D1015] px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-white/30"
                        >
                          Show 25 More
                        </button>
                        <button
                          type="button"
                          onClick={() => setVisibleSegmentsCount(draftScript.segments.length)}
                          className="rounded-md border border-white/15 bg-[#0D1015] px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-white/30"
                        >
                          Show All
                        </button>
                      </div>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={handleRerender}
                    disabled={submitting || isRendering}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-amber-400/50 bg-amber-500/15 px-4 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Render Timeline Changes to MP4</span>
                  </button>
                  <pre className="max-h-[220px] overflow-auto rounded-lg border border-white/10 bg-[#090C11] p-3 font-mono text-[11px] text-slate-300">
                    {JSON.stringify(draftScript, null, 2)}
                  </pre>
                </div>
              )}

              {activeTab === 'copy' && (
                <div className="space-y-4">
                  {[
                    { key: 'Title', value: draftScript.socialCopy.title },
                    { key: 'Description', value: draftScript.socialCopy.description },
                    {
                      key: 'Hashtags',
                      value: draftScript.socialCopy.hashtags
                        .map((h) => (h.startsWith('#') ? h : `#${h}`))
                        .join(' '),
                    },
                  ].map((item) => (
                    <div key={item.key} className="rounded-lg border border-white/10 bg-[#0D1015] p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-400">{item.key}</span>
                        <button
                          type="button"
                          onClick={() => copyText(item.key, item.value)}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md border border-white/10 px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-white/25"
                        >
                          {copiedField === item.key ? (
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          <span>{copiedField === item.key ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                      <p className="mt-1.5 text-sm text-white">{item.value}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
