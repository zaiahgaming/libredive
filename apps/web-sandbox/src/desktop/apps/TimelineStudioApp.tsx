import React, { useEffect } from 'react';
import {
  CheckCircle2,
  Download,
  Film,
  Pause,
  Play,
  Scissors,
  Sliders,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import { useDesktopStore } from '../desktopStore.js';
import { WindowFrame } from '../WindowFrame.js';
import { useTargetRef } from '../useTargetRef.js';

function formatTimecode(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `00:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:00`;
}

export function TimelineStudioApp() {
  const timeline = useDesktopStore((s) => s.timeline);
  const patchTimeline = useDesktopStore((s) => s.patchTimeline);
  const cutTimelineAtPlayhead = useDesktopStore((s) => s.cutTimelineAtPlayhead);
  const closeApp = useDesktopStore((s) => s.closeApp);

  const playBtnRef = useTargetRef<HTMLButtonElement>('timeline.play', {
    role: 'button',
    name: timeline.playing ? 'Pause Playback' : 'Play Sequence',
    appName: 'Timeline Studio',
  });
  const cutBtnRef = useTargetRef<HTMLButtonElement>('timeline.cut', {
    role: 'button',
    name: 'Razor Cut at Playhead',
    appName: 'Timeline Studio',
  });
  const gradeBtnRef = useTargetRef<HTMLButtonElement>('timeline.grade', {
    role: 'button',
    name: 'Toggle Color Grade',
    appName: 'Timeline Studio',
    getValue: () => (timeline.colorGradeEnabled ? 'On' : 'Off'),
  });
  const exportBtnRef = useTargetRef<HTMLButtonElement>('timeline.export', {
    role: 'button',
    name: 'Export Sequence',
    appName: 'Timeline Studio',
  });
  const satSliderRef = useTargetRef<HTMLInputElement>('timeline.slider.saturation', {
    role: 'slider',
    name: 'Lumetri Saturation',
    appName: 'Timeline Studio',
    getValue: () => `${timeline.saturation.toFixed(1)}%`,
  });
  const playheadTrackRef = useTargetRef<HTMLDivElement>('timeline.scrubber', {
    role: 'slider',
    name: 'Timeline Playhead',
    appName: 'Timeline Studio',
    getValue: () => formatTimecode(timeline.playheadSec),
  });

  useEffect(() => {
    if (!timeline.playing) return;
    const id = window.setInterval(() => {
      useDesktopStore.setState((state) => ({
        timeline: {
          ...state.timeline,
          playheadSec: (state.timeline.playheadSec + 2) % 1800,
        },
      }));
    }, 120);
    return () => window.clearInterval(id);
  }, [timeline.playing]);

  const playheadPercent = (timeline.playheadSec / 1800) * 100;
  const tracks: Array<'V2' | 'V1' | 'A1' | 'A2'> = ['V2', 'V1', 'A1', 'A2'];

  const handleScrub = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    patchTimeline({ playheadSec: Math.round(ratio * 1800) });
  };

  return (
    <WindowFrame
      title={`Program: ${timeline.sequenceName}`}
      subtitle="Timeline Studio NLE"
      darkChrome
      onClose={() => closeApp('timeline')}
      className="w-full h-full"
      rightControls={
        <div className="flex items-center gap-2 text-[11.5px]">
          <button
            ref={gradeBtnRef}
            type="button"
            onClick={() => patchTimeline({ colorGradeEnabled: !timeline.colorGradeEnabled })}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-[7px] font-medium cursor-pointer transition-colors ${
              timeline.colorGradeEnabled
                ? 'bg-[#4aa8ff]/22 text-[#80caff] ring-1 ring-[#4aa8ff]/45'
                : 'bg-white/6 text-white/65 hover:bg-white/10'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            Lumetri {timeline.colorGradeEnabled ? 'ON' : 'OFF'}
          </button>
          <button
            ref={exportBtnRef}
            type="button"
            onClick={() => patchTimeline({ exportModalOpen: true, exportProgress: 100 })}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-[7px] bg-[#216ee9] hover:bg-[#1b5fd1] text-white font-medium cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export
          </button>
        </div>
      }
    >
      <div className="flex-1 min-h-0 flex flex-col bg-[#16181c] text-white relative">
        {/* Top Monitors + Lumetri Inspector */}
        <div className="flex-1 min-h-0 grid grid-cols-[1fr_256px] border-b border-white/8">
          {/* Program Video Monitor */}
          <div className="flex flex-col p-3.5 bg-[#121418] min-h-0">
            <div className="flex items-center justify-between text-[11px] text-white/55 mb-2">
              <span className="flex items-center gap-1.5">
                <Film className="w-3.5 h-3.5 text-[#4aa8ff]" />
                Program Monitor • 1920×1080 • 23.976 fps
              </span>
              <span className="font-mono text-[#4aa8ff] font-semibold">
                {formatTimecode(timeline.playheadSec)}
              </span>
            </div>

            {/* Live Graded Program Frame */}
            <div className="flex-1 min-h-[155px] relative rounded-[8px] overflow-hidden border border-white/10 bg-[#0b0d10] flex items-center justify-center">
              <div
                className="w-full h-full relative transition-transform duration-300"
                style={{
                  transform: `scale(${timeline.zoomPercent / 100})`,
                  filter: timeline.colorGradeEnabled
                    ? `saturate(${timeline.saturation}%) brightness(${1 + timeline.exposure * 0.25})`
                    : 'saturate(82%) contrast(94%)',
                }}
              >
                {/* Cinematic Studio Interview Scene (mirrors Steve Way & Danny Premiere demo) */}
                <div
                  className="absolute inset-0"
                  style={{
                    background:
                      'radial-gradient(50% 60% at 32% 40%, rgba(255, 168, 92, 0.34) 0%, rgba(18, 28, 42, 0) 70%), radial-gradient(45% 55% at 72% 45%, rgba(74, 168, 255, 0.32) 0%, rgba(12, 16, 24, 0) 68%), linear-gradient(135deg, #1b2230 0%, #0f131b 55%, #1c1926 100%)',
                  }}
                />
                {/* Studio subject silhouette / composition */}
                <svg viewBox="0 0 640 320" className="w-full h-full relative z-10">
                  {/* Soft bokeh studio lamps */}
                  <circle cx="115" cy="82" r="34" fill="#ffb86c" opacity="0.22" />
                  <circle cx="525" cy="96" r="42" fill="#4aa8ff" opacity="0.24" />
                  {/* Desk & Microphone */}
                  <rect x="0" y="255" width="640" height="65" fill="#181b22" />
                  <line x1="0" y1="255" x2="640" y2="255" stroke="rgba(255,255,255,0.12)" />
                  {/* Subject (Danny) */}
                  <ellipse cx="320" cy="134" rx="44" ry="52" fill="#d9a585" />
                  <path d="M276 122 C282 76, 358 76, 364 122 C352 100, 288 100, 276 122 Z" fill="#2c221e" />
                  <path d="M210 265 C222 198, 265 186, 320 186 C375 186, 418 198, 430 265 Z" fill="#233754" />
                  {/* Subtle Lower Third overlay when playhead in V2 range */}
                  {timeline.playheadSec >= 700 && timeline.playheadSec <= 1020 && (
                    <g>
                      <rect x="44" y="206" width="214" height="40" rx="8" fill="rgba(14,18,26,0.78)" stroke="rgba(74,168,255,0.55)" />
                      <text x="58" y="224" fill="#ffffff" fontSize="13" fontWeight="600">
                        Danny Kurtzman
                      </text>
                      <text x="58" y="239" fill="#82c9ff" fontSize="10.5">
                        {timeline.exportTitle} • Cut 15:50
                      </text>
                    </g>
                  )}
                </svg>
              </div>
              <div className="absolute top-2.5 right-3 rounded-md bg-black/55 backdrop-blur-md px-2 py-0.5 text-[10.5px] font-mono text-white/80">
                Scale {timeline.zoomPercent}% • Sat {timeline.saturation.toFixed(1)}
              </div>
            </div>

            {/* Transport bar */}
            <div className="flex items-center justify-between pt-2.5">
              <div className="flex items-center gap-2">
                <button
                  ref={playBtnRef}
                  type="button"
                  onClick={() => patchTimeline({ playing: !timeline.playing })}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-[7px] bg-white/10 hover:bg-white/15 text-[12px] font-medium cursor-pointer"
                >
                  {timeline.playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  {timeline.playing ? 'Pause' : 'Play'}
                </button>
                <button
                  ref={cutBtnRef}
                  type="button"
                  onClick={cutTimelineAtPlayhead}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[7px] bg-white/8 hover:bg-white/14 text-[12px] text-white/85 cursor-pointer"
                  title="Cut V1 clip at playhead"
                >
                  <Scissors className="w-3.5 h-3.5 text-[#4aa8ff]" />
                  Cut at Playhead
                </button>
              </div>
              <div className="flex items-center gap-2 text-[11px] text-white/55">
                <Volume2 className="w-3.5 h-3.5 text-[#10b981]" />
                <span>Steve Audio: {timeline.audioGainDb >= 0 ? `+${timeline.audioGainDb}` : timeline.audioGainDb} dB</span>
              </div>
            </div>
          </div>

          {/* Right Lumetri Color & Audio Panel */}
          <aside className="bg-[#1d2026] border-l border-white/8 p-3.5 flex flex-col gap-3.5 overflow-y-auto">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-wider text-white/70">
                <Sliders className="w-3.5 h-3.5 text-[#4aa8ff]" />
                Lumetri Color
              </span>
              <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-white/8 text-white/60">Rec.709</span>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11.5px]">
                <label htmlFor="tl-sat" className="text-white/78">Saturation</label>
                <span className="font-mono text-[#4aa8ff]">{timeline.saturation.toFixed(1)}</span>
              </div>
              <input
                ref={satSliderRef}
                id="tl-sat"
                type="range"
                min={0}
                max={200}
                step={0.2}
                value={timeline.saturation}
                onChange={(e) => patchTimeline({ saturation: Number(e.target.value) })}
                className="studio-slider"
                style={
                  {
                    '--attr-min': '0',
                    '--attr-max': '200',
                    '--control-value': String(timeline.saturation),
                  } as React.CSSProperties
                }
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11.5px]">
                <label htmlFor="tl-exp" className="text-white/78">Exposure</label>
                <span className="font-mono text-white/65">{timeline.exposure.toFixed(1)} EV</span>
              </div>
              <input
                id="tl-exp"
                type="range"
                min={-2}
                max={2}
                step={0.1}
                value={timeline.exposure}
                onChange={(e) => patchTimeline({ exposure: Number(e.target.value) })}
                className="studio-slider"
                style={
                  {
                    '--attr-min': '-2',
                    '--attr-max': '2',
                    '--control-value': String(timeline.exposure),
                    '--slider-fill-color': '#38bdf8',
                  } as React.CSSProperties
                }
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11.5px]">
                <label htmlFor="tl-zoom" className="text-white/78">Motion Scale</label>
                <span className="font-mono text-white/65">{timeline.zoomPercent}%</span>
              </div>
              <input
                id="tl-zoom"
                type="range"
                min={100}
                max={200}
                step={1}
                value={timeline.zoomPercent}
                onChange={(e) => patchTimeline({ zoomPercent: Number(e.target.value) })}
                className="studio-slider"
                style={
                  {
                    '--attr-min': '100',
                    '--attr-max': '200',
                    '--control-value': String(timeline.zoomPercent),
                    '--slider-fill-color': '#a78bfa',
                  } as React.CSSProperties
                }
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11.5px]">
                <label htmlFor="tl-audio" className="text-white/78">Steve Audio Gain</label>
                <span className="font-mono text-[#10b981]">{timeline.audioGainDb >= 0 ? `+${timeline.audioGainDb}` : timeline.audioGainDb} dB</span>
              </div>
              <input
                id="tl-audio"
                type="range"
                min={-12}
                max={12}
                step={1}
                value={timeline.audioGainDb}
                onChange={(e) => patchTimeline({ audioGainDb: Number(e.target.value) })}
                className="studio-slider"
                style={
                  {
                    '--attr-min': '-12',
                    '--attr-max': '12',
                    '--control-value': String(timeline.audioGainDb),
                    '--slider-fill-color': '#10b981',
                  } as React.CSSProperties
                }
              />
            </div>

            {timeline.exportedFiles.length > 0 && (
              <div className="mt-auto rounded-[8px] bg-[#10b981]/14 border border-[#10b981]/30 px-2.5 py-2 text-[11px] text-[#6ee7b7]">
                <div className="flex items-center gap-1.5 font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Exported {timeline.exportedFiles[0]}
                </div>
              </div>
            )}
          </aside>
        </div>

        {/* Bottom Multi-Track Timeline */}
        <div className="h-[188px] shrink-0 bg-[#181a1f] flex flex-col">
          {/* Time Ruler */}
          <div className="h-[24px] flex border-b border-white/8 text-[10px] font-mono text-white/45">
            <div className="w-[54px] shrink-0 border-r border-white/8 flex items-center justify-center">
              Track
            </div>
            <div
              ref={playheadTrackRef}
              onClick={handleScrub}
              className="flex-1 relative cursor-ew-resize flex items-center justify-between px-3"
              title="Click to scrub playhead"
            >
              <span>00:00</span>
              <span>05:00</span>
              <span>10:00</span>
              <span>15:00</span>
              <span>20:00</span>
              <span>25:00</span>
              <span>30:00</span>
              {/* Playhead Diamond */}
              <div
                className="absolute top-0 bottom-0 w-[2px] bg-[#4aa8ff] pointer-events-none"
                style={{ left: `${playheadPercent}%` }}
              >
                <div className="w-2.5 h-2.5 bg-[#4aa8ff] -translate-x-[4px] rotate-45 -translate-y-0.5" />
              </div>
            </div>
          </div>

          {/* Tracks */}
          <div className="flex-1 relative flex flex-col divide-y divide-white/6">
            {tracks.map((track) => {
              const trackClips = timeline.clips.filter((c) => c.track === track);
              return (
                <div key={track} className="flex-1 flex items-center relative">
                  <div className="w-[54px] shrink-0 h-full border-r border-white/8 flex items-center justify-center text-[11px] font-mono font-semibold text-white/65 bg-[#1e2127]">
                    {track}
                  </div>
                  <div className="flex-1 h-full relative cursor-ew-resize" onClick={handleScrub}>
                    {trackClips.map((clip) => {
                      const left = (clip.startSec / 1800) * 100;
                      const width = (clip.durationSec / 1800) * 100;
                      return (
                        <div
                          key={clip.id}
                          style={{
                            left: `${left}%`,
                            width: `${width}%`,
                            backgroundColor: `${clip.color}cc`,
                            borderColor: clip.color,
                          }}
                          className="absolute top-1 bottom-1 rounded-[5px] border px-2 flex items-center text-[10.5px] font-medium text-white truncate shadow-sm"
                        >
                          {clip.label}
                        </div>
                      );
                    })}
                    {/* Playhead vertical cursor line */}
                    <div
                      className="absolute top-0 bottom-0 w-[2px] bg-[#4aa8ff]/90 pointer-events-none z-10"
                      style={{ left: `${playheadPercent}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Export Sequence Modal */}
        {timeline.exportModalOpen && (
          <div
            role="dialog"
            aria-label="Export Sequence"
            className="absolute inset-0 z-20 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <div className="w-full max-w-[390px] rounded-[14px] bg-[#22252c] border border-white/15 shadow-2xl p-4 space-y-3.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[14px] font-semibold">Export Sequence</h3>
                <button
                  type="button"
                  onClick={() => patchTimeline({ exportModalOpen: false })}
                  className="p-1 rounded-full hover:bg-white/10 text-white/70 cursor-pointer"
                  aria-label="Close export modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="space-y-1">
                <label htmlFor="export-title" className="text-[11.5px] text-white/65">
                  Output Title
                </label>
                <input
                  id="export-title"
                  type="text"
                  value={timeline.exportTitle}
                  onChange={(e) => patchTimeline({ exportTitle: e.target.value })}
                  className="w-full rounded-[8px] bg-black/35 border border-white/15 px-3 py-2 text-[13px] text-white focus:outline-none focus:border-[#4aa8ff]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11.5px] text-white/70">
                <div className="rounded-[8px] bg-white/5 px-2.5 py-2">Preset: H.264 1080p</div>
                <div className="rounded-[8px] bg-white/5 px-2.5 py-2">Audio: 48 kHz AAC</div>
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-white/65">
                  <span>Encoding Progress</span>
                  <span className="font-mono text-[#4aa8ff]">{timeline.exportProgress}%</span>
                </div>
                <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="h-full bg-[#4aa8ff] transition-all duration-300"
                    style={{ width: `${timeline.exportProgress}%` }}
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => patchTimeline({ exportModalOpen: false })}
                  className="px-3 py-1.5 rounded-[8px] bg-white/10 hover:bg-white/15 text-[12px] cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() =>
                    patchTimeline({
                      exportProgress: 100,
                      exportedFiles: [`${timeline.exportTitle}.mp4`, ...timeline.exportedFiles],
                      exportModalOpen: false,
                    })
                  }
                  className="px-3.5 py-1.5 rounded-[8px] bg-[#216ee9] hover:bg-[#1a5fd0] text-[12px] font-medium text-white cursor-pointer"
                >
                  Save MP4
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </WindowFrame>
  );
}
