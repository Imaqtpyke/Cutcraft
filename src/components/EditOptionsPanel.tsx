import { ChevronDown, ChevronUp, Sliders } from 'lucide-react';
import { useState } from 'react';
import type {
  BeatSyncPace,
  EditPreGenOptions,
  JobMode,
  PreGenCaptionStyle,
  PreGenColorPreset,
  PreGenFilmLook,
  PreGenIntensity,
} from '../types/editor';

interface EditOptionsPanelProps {
  mode: JobMode;
  value: EditPreGenOptions;
  onChange: (next: EditPreGenOptions, meta?: { field: keyof EditPreGenOptions }) => void;
  collapsible?: boolean;
  defaultOpen?: boolean;
}

interface ToggleRowProps {
  label: string;
  description: string;
  checked: boolean;
  onToggle: () => void;
}

function ToggleRow({ label, description, checked, onToggle }: ToggleRowProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={onToggle}
      className={`flex min-h-[54px] w-full items-center justify-between gap-4 rounded-lg border px-3.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-amber-400 ${
        checked
          ? 'border-amber-400/50 bg-amber-500/10'
          : 'border-white/10 bg-[#0D1015] hover:border-white/25'
      }`}
    >
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-white">{label}</p>
        <p className="mt-0.5 text-xs text-slate-400">{description}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span
          className={`text-xs font-semibold ${checked ? 'text-amber-300' : 'text-slate-400'}`}
        >
          {checked ? 'On' : 'Off'}
        </span>
        <span
          aria-hidden="true"
          className={`relative inline-flex h-6 w-11 items-center rounded-md border transition-colors ${
            checked
              ? 'border-amber-400 bg-amber-500'
              : 'border-white/15 bg-[#1B212E]'
          }`}
        >
          <span
            className={`inline-block h-4 w-4 rounded-sm transition-transform ${
              checked ? 'translate-x-6 bg-slate-950' : 'translate-x-1 bg-slate-300'
            }`}
          />
        </span>
      </div>
    </button>
  );
}

export function EditOptionsPanel({
  mode,
  value,
  onChange,
  collapsible = false,
  defaultOpen = true,
}: EditOptionsPanelProps) {
  const [panelOpen, setPanelOpen] = useState(defaultOpen);
  const [lookOpen, setLookOpen] = useState(false);

  const beatPaceLabel =
    value.beatSyncPace === 'every_beat'
      ? 'Every Beat'
      : value.beatSyncPace === 'drops_only'
        ? 'Drops & Bars'
        : 'Every 2 Beats';

  const summaryParts = [
    ...(mode === 'music_montage' ? [`Beats: ${beatPaceLabel}`] : []),
    `Motion Graphics: ${value.motionGraphicsEnabled ? 'On' : 'Off'}`,
    `Progress Bar: ${value.showProgressBar ? 'On' : 'Off'}`,
    `SFX: ${value.sfxEnabled ? 'On' : 'Off'}`,
    ...(mode === 'video_edit' && value.captionStyle !== 'auto'
      ? [`Captions: ${value.captionStyle === 'none' ? 'Off' : value.captionStyle.replace('_', ' ')}`]
      : []),
  ];

  const updateField = <K extends keyof EditPreGenOptions>(
    field: K,
    nextVal: EditPreGenOptions[K],
  ) => {
    onChange({ ...value, [field]: nextVal }, { field });
  };

  const innerContent = (
    <div className="space-y-3.5">
      <div className="space-y-2.5">
        <ToggleRow
          label="Motion Graphics"
          description="Opening hook card, keyword badges, and callout overlays"
          checked={value.motionGraphicsEnabled}
          onToggle={() => updateField('motionGraphicsEnabled', !value.motionGraphicsEnabled)}
        />
        <ToggleRow
          label="Top Progress Bar"
          description="Thin retention bar across the top edge of the video"
          checked={value.showProgressBar}
          onToggle={() => updateField('showProgressBar', !value.showProgressBar)}
        />
        <ToggleRow
          label="Transition SFX"
          description={
            mode === 'music_montage'
              ? 'Subtle beat whooshes (off by default to keep campaign audio clean)'
              : 'Subtle whooshes and chimes on transitions and cards'
          }
          checked={value.sfxEnabled}
          onToggle={() => updateField('sfxEnabled', !value.sfxEnabled)}
        />
      </div>

      {mode === 'music_montage' && (
        <div>
          <label htmlFor="pregen-beat-pace" className="block text-xs font-medium text-slate-300">
            Beat Cut Pacing
          </label>
          <select
            id="pregen-beat-pace"
            value={value.beatSyncPace || 'every_2_beats'}
            onChange={(e) => updateField('beatSyncPace', e.target.value as BeatSyncPace)}
            className="mt-1.5 min-h-[44px] w-full rounded-lg border border-white/15 bg-[#0D1015] px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
          >
            <option value="every_beat">Every Beat (Rapid Beat Transitions)</option>
            <option value="every_2_beats">Every 2 Beats (Balanced Velocity)</option>
            <option value="drops_only">Drops &amp; Bars (Cleaner Long Shots)</option>
          </select>
        </div>
      )}

      {mode === 'video_edit' && (
        <div>
          <label htmlFor="pregen-caption-style" className="block text-xs font-medium text-slate-300">
            Captions
          </label>
          <select
            id="pregen-caption-style"
            value={value.captionStyle}
            onChange={(e) => updateField('captionStyle', e.target.value as PreGenCaptionStyle)}
            className="mt-1.5 min-h-[44px] w-full rounded-lg border border-white/15 bg-[#0D1015] px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
          >
            <option value="auto">Auto (AI Chooses Best for Clip)</option>
            <option value="karaoke_bold">Karaoke Bold</option>
            <option value="pop_clean">Pop Clean</option>
            <option value="minimal_bottom">Minimal Bottom Box</option>
            <option value="none">Off (No Captions)</option>
          </select>
        </div>
      )}

      <div className="rounded-lg border border-white/10 bg-[#0D1015]">
        <button
          type="button"
          onClick={() => setLookOpen((prev) => !prev)}
          aria-expanded={lookOpen}
          className="flex min-h-[44px] w-full items-center justify-between px-3.5 py-2 text-left text-xs font-medium text-slate-200 hover:text-white"
        >
          <span>Look &amp; Pacing (Optional)</span>
          {lookOpen ? (
            <ChevronUp className="h-4 w-4 text-slate-400" />
          ) : (
            <ChevronDown className="h-4 w-4 text-slate-400" />
          )}
        </button>

        {lookOpen && (
          <div className="space-y-3.5 border-t border-white/10 px-3.5 py-3.5">
            <div>
              <label htmlFor="pregen-intensity" className="block text-xs font-medium text-slate-300">
                Pacing Intensity
              </label>
              <select
                id="pregen-intensity"
                value={value.editIntensity}
                onChange={(e) => updateField('editIntensity', e.target.value as PreGenIntensity)}
                className="mt-1.5 min-h-[44px] w-full rounded-lg border border-white/15 bg-[#141821] px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
              >
                <option value="auto">Auto (Match Audio &amp; Style)</option>
                <option value="minimal">Minimal</option>
                <option value="balanced">Balanced</option>
                <option value="high_energy">High Energy</option>
              </select>
            </div>

            <div>
              <label htmlFor="pregen-color" className="block text-xs font-medium text-slate-300">
                Color Grade
              </label>
              <select
                id="pregen-color"
                value={value.colorPreset}
                onChange={(e) => updateField('colorPreset', e.target.value as PreGenColorPreset)}
                className="mt-1.5 min-h-[44px] w-full rounded-lg border border-white/15 bg-[#141821] px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
              >
                <option value="auto">Auto (AI Picks Best)</option>
                <option value="natural">Natural</option>
                <option value="studio_crisp">Studio Crisp</option>
                <option value="cinematic_warm">Cinematic Warm</option>
                <option value="high_contrast">High Contrast</option>
              </select>
            </div>

            <div>
              <label htmlFor="pregen-film-look" className="block text-xs font-medium text-slate-300">
                Film Look
              </label>
              <select
                id="pregen-film-look"
                value={value.filmLook}
                onChange={(e) => updateField('filmLook', e.target.value as PreGenFilmLook)}
                className="mt-1.5 min-h-[44px] w-full rounded-lg border border-white/15 bg-[#141821] px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
              >
                <option value="auto">Auto (AI Picks Best)</option>
                <option value="clean">Clean Sharp</option>
                <option value="cinematic_vignette">Cinematic Vignette</option>
                <option value="film_16mm">16mm Film Grain</option>
              </select>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  if (!collapsible) {
    return (
      <div className="space-y-2.5">
        <span className="block text-sm font-medium text-slate-200">Edit Options</span>
        {innerContent}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-white/10 bg-[#0D1015]">
      <button
        type="button"
        onClick={() => setPanelOpen((prev) => !prev)}
        aria-expanded={panelOpen}
        className="flex min-h-[48px] w-full items-center justify-between gap-3 px-4 py-2.5 text-left"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <Sliders className="h-4 w-4 shrink-0 text-amber-400" />
          <div className="min-w-0">
            <span className="block text-xs font-semibold text-white">Edit Options</span>
            <span className="block truncate text-[11px] text-slate-400">
              {summaryParts.join(' · ')}
            </span>
          </div>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-slate-300">
          <span>{panelOpen ? 'Hide' : 'Adjust'}</span>
          {panelOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </span>
      </button>

      {panelOpen && (
        <div className="border-t border-white/10 p-4">
          {innerContent}
        </div>
      )}
    </div>
  );
}
