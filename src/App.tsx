import { useCallback, useEffect, useState } from 'react';
import { ClipSelectionView } from './components/ClipSelectionView';
import { CreateEditSheet } from './components/CreateEditSheet';
import { MontageSelectionView } from './components/MontageSelectionView';
import { RecentJobsDrawer } from './components/RecentJobsDrawer';
import { ReviewWorkspace } from './components/ReviewWorkspace';
import { StationScene } from './components/station/StationScene';
import { StudioDock } from './components/StudioDock';
import type { AiDirectorModel, VideoJob } from './types/editor';

const MODEL_STORAGE_KEY = 'cutcraft_ai_model';

function readStoredAiModel(): AiDirectorModel {
  try {
    const val = window.localStorage.getItem(MODEL_STORAGE_KEY);
    return val === 'gemini-3.1-flash-lite' ? 'gemini-3.1-flash-lite' : 'gemini-4-hydrogen';
  } catch {
    return 'gemini-4-hydrogen';
  }
}

export default function App() {
  const [jobs, setJobs] = useState<VideoJob[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [activeJob, setActiveJob] = useState<VideoJob | null>(null);
  const [selectionJob, setSelectionJob] = useState<VideoJob | null>(null);
  const [reviewJob, setReviewJob] = useState<VideoJob | null>(null);
  const [showCreateSheet, setShowCreateSheet] = useState(false);
  const [showRecentDrawer, setShowRecentDrawer] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [aiModel, setAiModel] = useState<AiDirectorModel>(readStoredAiModel);

  const notify = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  const handleChangeAiModel = useCallback((nextModel: AiDirectorModel) => {
    setAiModel(nextModel);
    try {
      window.localStorage.setItem(MODEL_STORAGE_KEY, nextModel);
    } catch {
      // Ignore storage failures in private browsing
    }
    notify(
      nextModel === 'gemini-3.1-flash-lite'
        ? 'AI model set to Gemini 3.1 Flash Lite.'
        : 'AI model set to Gemini 4 Hydrogen.',
    );
  }, [notify]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  const fetchJobs = useCallback(async () => {
    try {
      const res = await fetch('/api/jobs');
      if (!res.ok) return;
      const data = (await res.json()) as { jobs: VideoJob[] };
      setJobs(data.jobs || []);
    } catch {
      // Quietly handle initial list load error
    } finally {
      setLoadingJobs(false);
    }
  }, []);

  useEffect(() => {
    void fetchJobs();
  }, [fetchJobs]);

  // Subscribe to SSE progress while a job is actively processing + reliable 2.5s polling fallback
  useEffect(() => {
    const trackedJob = reviewJob || activeJob;
    if (!trackedJob) return;
    const isPausedOrTerminal =
      trackedJob.stage === 'ready' ||
      trackedJob.stage === 'completed' ||
      trackedJob.stage === 'error' ||
      trackedJob.stage === 'selecting_clips';
    if (isPausedOrTerminal) return;

    const targetId = trackedJob.id;
    let disposed = false;
    let es: EventSource | null = new EventSource(`/api/jobs/${targetId}/events`);

    const applyUpdate = (updated: VideoJob) => {
      if (disposed) return;
      setJobs((prev) => {
        const exists = prev.some((j) => j.id === updated.id);
        return exists ? prev.map((j) => (j.id === updated.id ? updated : j)) : [updated, ...prev];
      });
      setActiveJob((curr) => (curr && curr.id === updated.id ? updated : curr));
      setReviewJob((curr) => (curr && curr.id === updated.id ? updated : curr));
      if (updated.stage === 'selecting_clips') {
        setSelectionJob((curr) => (curr && curr.id === updated.id ? updated : updated));
      }
    };

    es.onmessage = (ev) => {
      try {
        const updated = JSON.parse(ev.data) as VideoJob;
        applyUpdate(updated);
      } catch {
        // Ignore malformed SSE keepalive frames
      }
    };

    es.onerror = () => {
      es?.close();
      es = null;
    };

    const syncNow = async () => {
      if (disposed) return;
      try {
        const res = await fetch(`/api/jobs/${targetId}`, { cache: 'no-store' });
        if (res.status === 404) {
          applyUpdate({
            ...trackedJob,
            stage: 'error',
            progress: 0,
            stageLabel: 'Session expired',
            errorMessage: 'Session storage expired after a server restart. Please re-upload your clip.',
          });
          return;
        }
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
          const data = (await res.json()) as { job?: VideoJob };
          if (data.job) {
            applyUpdate(data.job);
          }
        }
      } catch {
        // Ignore transient offline errors; next interval retries
      }
    };

    const pollTimer = setInterval(() => {
      void syncNow();
    }, 2500);

    const handleVisibility = () => {
      if (!document.hidden) {
        void syncNow();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      disposed = true;
      es?.close();
      es = null;
      clearInterval(pollTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [activeJob?.id, activeJob?.stage, reviewJob?.id, reviewJob?.stage]);

  const handleJobCreated = (job: VideoJob) => {
    setShowCreateSheet(false);
    setSelectionJob(null);
    setActiveJob(job);
    setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
    notify('Footage sent to the editing desk.');
  };

  const handleRetryJob = async (jobId: string) => {
    try {
      const res = await fetch(`/api/jobs/${jobId}/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ aiModel }),
      });
      const data = (await res.json()) as { job?: VideoJob; error?: string };
      if (!res.ok || !data.job) {
        notify(data.error || 'Could not retry clip. Try uploading again.');
        return;
      }
      setActiveJob(data.job);
      setJobs((prev) => prev.map((j) => (j.id === jobId ? data.job! : j)));
      notify('Retrying video analysis at the editing desk.');
    } catch {
      notify('Could not reach server to retry.');
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    try {
      const res = await fetch(`/api/jobs/${jobId}`, { method: 'DELETE' });
      if (!res.ok) {
        notify('Could not delete that clip. Try again.');
        return;
      }
      setJobs((prev) => prev.filter((j) => j.id !== jobId));
      if (activeJob?.id === jobId) setActiveJob(null);
      if (selectionJob?.id === jobId) setSelectionJob(null);
      if (reviewJob?.id === jobId) setReviewJob(null);
      notify('Clip removed.');
    } catch {
      notify('Could not delete clip. Check connection.');
    }
  };

  if (reviewJob) {
    return (
      <>
        <ReviewWorkspace
          job={reviewJob}
          aiModel={aiModel}
          onBackToStation={() => {
            setReviewJob(null);
            void fetchJobs();
          }}
          onNotify={notify}
          onJobUpdated={(updated) => {
            setReviewJob(updated);
            setActiveJob(updated);
          }}
        />
        {toast && (
          <div className="fixed right-4 bottom-4 z-50 rounded-lg border border-white/15 bg-[#141821] px-4 py-2.5 text-xs font-medium text-white shadow-xl">
            {toast}
          </div>
        )}
      </>
    );
  }

  return (
    <div className="relative h-dvh w-screen overflow-hidden bg-[#0D1015]">
      {/* Minimal Top Bar */}
      <header className="pointer-events-none fixed inset-x-0 top-0 z-20 flex items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <a
          href="/"
          className="pointer-events-auto font-display text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0 sm:text-lg"
        >
          CutCraft Studio
        </a>

        <div className="pointer-events-auto shrink-0">
          <button
            type="button"
            onClick={() => setShowCreateSheet(true)}
            className="min-h-[40px] rounded-lg bg-[#141821]/95 border border-white/15 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:border-amber-400/60 whitespace-nowrap shrink-0"
          >
            New Edit
          </button>
        </div>
      </header>

      {/* Unobstructed Central 2.5D Station Viewport */}
      <main className="h-full w-full">
        <StationScene
          activeStage={activeJob?.stage || null}
          activeStageLabel={activeJob?.stageLabel}
        />
      </main>

      {/* Collapsible Bottom Control Dock */}
      <StudioDock
        activeJob={activeJob}
        jobCount={jobs.length}
        onNewEdit={() => setShowCreateSheet(true)}
        onOpenRecent={() => {
          void fetchJobs();
          setShowRecentDrawer(true);
        }}
        onOpenReview={(job) => setReviewJob(job)}
        onOpenClipSelection={(job) => setSelectionJob(job)}
        onRetryJob={handleRetryJob}
        onDismissError={() => setActiveJob(null)}
      />

      {showCreateSheet && (
        <CreateEditSheet
          aiModel={aiModel}
          onChangeAiModel={handleChangeAiModel}
          onClose={() => setShowCreateSheet(false)}
          onJobCreated={handleJobCreated}
        />
      )}

      {selectionJob && selectionJob.config.mode === 'music_montage' && (
        <MontageSelectionView
          job={selectionJob}
          aiModel={aiModel}
          onChangeAiModel={handleChangeAiModel}
          onClose={() => setSelectionJob(null)}
          onJobUpdated={(updated) => {
            setSelectionJob(updated);
            setActiveJob((curr) => (curr && curr.id === updated.id ? updated : curr));
            setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
          }}
          onCompileStarted={(updated) => {
            setSelectionJob(null);
            setActiveJob(updated);
            setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
          }}
          onNotify={notify}
        />
      )}

      {selectionJob && selectionJob.config.mode !== 'music_montage' && (
        <ClipSelectionView
          job={selectionJob}
          aiModel={aiModel}
          onChangeAiModel={handleChangeAiModel}
          onClose={() => setSelectionJob(null)}
          onCompileStarted={(updated) => {
            setSelectionJob(null);
            setActiveJob(updated);
            setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
          }}
          onNotify={notify}
        />
      )}

      {showRecentDrawer && (
        <RecentJobsDrawer
          jobs={jobs}
          loading={loadingJobs}
          onClose={() => setShowRecentDrawer(false)}
          onSelectJob={(job) => {
            setShowRecentDrawer(false);
            if (job.stage === 'ready' || job.stage === 'completed') {
              setReviewJob(job);
            } else if (job.stage === 'selecting_clips') {
              setActiveJob(job);
              setSelectionJob(job);
            } else {
              setActiveJob(job);
            }
          }}
          onDeleteJob={handleDeleteJob}
        />
      )}

      {toast && (
        <div className="fixed top-16 right-4 z-50 rounded-lg border border-white/15 bg-[#141821] px-4 py-2.5 text-xs font-medium text-white shadow-xl">
          {toast}
        </div>
      )}
    </div>
  );
}
