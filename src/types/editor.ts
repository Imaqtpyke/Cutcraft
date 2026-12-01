export type PlatformTarget = 'tiktok' | 'shorts' | 'reels' | 'square' | 'landscape';

export type ContentStyleMode = 'auto' | 'talking_head' | 'gaming' | 'vlog_cinematic';

export type CaptionStyle = 'karaoke_bold' | 'pop_clean' | 'minimal_bottom' | 'none';

export type CaptionFont = 'liberation_sans' | 'jetbrains_mono' | 'dejavu_sans';

export type CropFocusMode = 'auto' | 'center' | 'left' | 'right' | 'gaming_split';

export type EditIntensity = 'minimal' | 'balanced' | 'high_energy';

export type ColorGradePreset = 'natural' | 'studio_crisp' | 'cinematic_warm' | 'high_contrast';

export type FilmLook = 'clean' | 'cinematic_vignette' | 'film_16mm';

export type CameraMotion = 'static' | 'push_in' | 'pull_out' | 'pan_left' | 'pan_right';

export type TransitionType =
  | 'cut'
  | 'smoothleft'
  | 'smoothright'
  | 'wipeleft'
  | 'slideup'
  | 'fadewhite'
  | 'dissolve'
  | 'circleopen'
  | 'flash';

export type StageLayout = 'full' | 'split_stage';

export type MotionGraphicType =
  | 'hook_card'
  | 'lower_third'
  | 'stat_callout'
  | 'keyword_badge'
  | 'selection_box'
  | 'polarity_invert'
  | 'stacked_rows'
  | 'list_cascade'
  | 'step_grid'
  | 'flow_pipeline'
  | 'terminal_meter'
  | 'headline_punch';

export interface MotionGraphicItem {
  id: string;
  type: MotionGraphicType;
  startSec: number;
  endSec: number;
  title: string;
  subtitle?: string;
  items?: string[];
  accentColor?: 'amber' | 'cyan' | 'white';
}

export type AiDirectorModel = 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite';

export type JobStage =
  | 'queued'
  | 'ingesting'
  | 'transcribing'
  | 'researching'
  | 'selecting_clips'
  | 'directing'
  | 'rendering_draft'
  | 'ready'
  | 'exporting_hd'
  | 'completed'
  | 'error';

export interface DiscoveryCandidate {
  id: string;
  startSec: number;
  endSec: number;
  hookTitle: string;
  viralityScore: number;
  viralityReason: string;
  transcriptSnippet: string;
}

export type JobMode = 'video_edit' | 'music_montage';

export type VelocityCurve = 'steady' | 'ramp_in' | 'ramp_out' | 'beat_pulse';

export type BeatSyncPace = 'every_beat' | 'every_2_beats' | 'drops_only';

export interface BeatMarker {
  timeSec: number;
  strength: number;
  isDrop?: boolean;
}

export interface AudioAnalysisSummary {
  durationSec: number;
  bpm: number;
  beatPhaseSec?: number;
  mood: string;
  genre: string;
  bestAudioStartSec: number;
  recommendedNiches: Array<{ niche: string; score: number; reason: string }>;
  searchQueries: Array<{ query: string; videoType: 'all' | 'film' | 'animation' }>;
  beatMarkers: BeatMarker[];
  suggestedHookTitle: string;
  suggestedColorPreset: ColorGradePreset;
  suggestedFilmLook: FilmLook;
}

export type StockProvider =
  | 'pixabay'
  | 'coverr'
  | 'nasa'
  | 'internet_archive'
  | 'user_pack';

export type MontageSourceMode = 'stock_only' | 'pack_plus_stock' | 'pack_only';

export type SceneSensitivity = 'off' | 'subtle' | 'standard' | 'strict';

export interface MontageClipCandidate {
  id: string;
  provider?: StockProvider;
  pixabayId?: number;
  externalId?: string;
  query: string;
  tags: string;
  pageUrl: string;
  durationSec: number;
  width: number;
  height: number;
  previewUrl: string;
  localFilename: string;
  matchedNiche: string;
}

export interface CutSegment {
  id: string;
  startSec: number;
  endSec: number;
  reason: string;
  zoomPunch: number;
  cameraMotion: CameraMotion;
  cropX: number;
  cropXEnd?: number;
  speed: number;
  transitionIn: TransitionType;
  stageLayout?: StageLayout;
  sourceClipId?: string;
  velocityCurve?: VelocityCurve;
  flashIn?: boolean;
}

export interface WordTiming {
  word: string;
  startSec: number;
  endSec: number;
}

export interface CaptionPhrase {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  emphasisWord?: string;
  words?: WordTiming[];
}

export interface ResearchSource {
  title: string;
  uri: string;
}

export interface EditScript {
  detectedCategory: 'talking_head' | 'gaming' | 'vlog_cinematic';
  hookTitle: string;
  directorSummary: string;
  researchInsights: string[];
  researchSources: ResearchSource[];
  targetDurationSec: number;
  aspectRatio: '9:16' | '1:1' | '16:9';
  cropFocus: CropFocusMode;
  captionStyle: CaptionStyle;
  captionFont: CaptionFont;
  colorPreset: ColorGradePreset;
  filmLook: FilmLook;
  editIntensity: EditIntensity;
  showProgressBar: boolean;
  motionGraphicsEnabled: boolean;
  audioNormalize: boolean;
  sfxEnabled: boolean;
  segments: CutSegment[];
  captions: CaptionPhrase[];
  motionGraphics: MotionGraphicItem[];
  socialCopy: {
    title: string;
    description: string;
    hashtags: string[];
  };
}

export interface ClipCandidate {
  id: string;
  title: string;
  viralityScore: number;
  viralityReason: string;
  durationSec: number;
  editScript: EditScript;
  draftVideoUrl?: string;
  hdVideoUrl?: string;
}

export interface MediaInfo {
  width: number;
  height: number;
  durationSec: number;
  fps: number;
  hasAudio: boolean;
  rotation: number;
}

export interface SilenceInterval {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface TranscriptPhrase {
  startSec: number;
  endSec: number;
  text: string;
  words?: WordTiming[];
}

export type PreGenCaptionStyle = 'auto' | CaptionStyle;
export type PreGenIntensity = 'auto' | EditIntensity;
export type PreGenColorPreset = 'auto' | ColorGradePreset;
export type PreGenFilmLook = 'auto' | FilmLook;

export interface EditPreGenOptions {
  motionGraphicsEnabled: boolean;
  showProgressBar: boolean;
  sfxEnabled: boolean;
  captionStyle: PreGenCaptionStyle;
  editIntensity: PreGenIntensity;
  colorPreset: PreGenColorPreset;
  filmLook: PreGenFilmLook;
  beatSyncPace?: BeatSyncPace;
}

export interface JobConfig {
  mode?: JobMode;
  platform: PlatformTarget;
  targetDurationSec: number;
  styleMode: ContentStyleMode;
  customPrompt?: string;
  clipCount?: number;
  aiModel?: AiDirectorModel;
  allowedNiches?: string[];
  audioStartSec?: number;
  motionGraphicsEnabled?: boolean;
  showProgressBar?: boolean;
  sfxEnabled?: boolean;
  captionStyle?: PreGenCaptionStyle;
  editIntensity?: PreGenIntensity;
  colorPreset?: PreGenColorPreset;
  filmLook?: PreGenFilmLook;
  beatSyncPace?: BeatSyncPace;
  montageSourceMode?: MontageSourceMode;
  sceneSensitivity?: SceneSensitivity;
  packTotalFiles?: number;
}

export interface VideoJob {
  id: string;
  originalFilename: string;
  createdAt: string;
  updatedAt: string;
  stage: JobStage;
  progress: number;
  stageLabel: string;
  errorMessage?: string;
  config: JobConfig;
  mediaInfo?: MediaInfo;
  transcript?: TranscriptPhrase[];
  discoveredCandidates?: DiscoveryCandidate[];
  audioAnalysis?: AudioAnalysisSummary;
  montageCandidates?: MontageClipCandidate[];
  editScript?: EditScript;
  clips?: ClipCandidate[];
  activeClipId?: string;
  sourceVideoUrl?: string;
  draftVideoUrl?: string;
  hdVideoUrl?: string;
}
