import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronLeft,
  ChevronRight,
  Compass,
  Pause,
  Play,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { StudioSceneId } from './scenes.js';

export interface GuidedTourStep {
  id: string;
  title: string;
  summary: string;
  sceneId: StudioSceneId;
  altSceneId?: StudioSceneId;
  altLabel?: string;
}

export const GUIDED_TOUR_STEPS: readonly GuidedTourStep[] = [
  {
    id: 'voice-orb',
    title: 'Voice Listening Orb',
    summary:
      'Hands-free 6-lobed Liquid Glass Cloud Orb with zero-silent-burn VAD and <5 ms barge-in.',
    sceneId: 'orb_listening',
  },
  {
    id: 'guide-sketch',
    title: 'Guide Mode Visual Sketching',
    summary:
      '100% read-only Guide Mode with spotlight focus cutouts, hand-drawn circles, brush underlines, and callouts.',
    sceneId: 'guide_spotlight',
  },
  {
    id: 'act-safety',
    title: 'Autonomous Act Cursor & Safety Gate',
    summary:
      'Rounded-triangle Bezier cursor + #216EE9 ripples paired with deterministic Safety Gate confirmation.',
    sceneId: 'orb_acting',
    altSceneId: 'safety_confirm',
    altLabel: 'Safety Gate',
  },
  {
    id: 'providers-router',
    title: '29-Provider Router & Zero-Cost Auto-Discover',
    summary:
      '5 one-click presets, 29 local & cloud providers, live local LFM3-Omni discovery, and $0/mo savings.',
    sceneId: 'settings_providers',
  },
];

export function shouldRenderGuidedTour(open: boolean, cleanMode: boolean): boolean {
  return open && !cleanMode;
}

export function stepTourIndex(
  currentIndex: number,
  delta: number,
  total: number = GUIDED_TOUR_STEPS.length,
  wrap = false,
): number {
  if (total <= 0) return 0;
  const next = currentIndex + delta;
  if (wrap) {
    return ((next % total) + total) % total;
  }
  return Math.max(0, Math.min(total - 1, next));
}

export interface GuidedTourBarProps {
  open: boolean;
  cleanMode: boolean;
  stepIndex: number;
  showingAltScene: boolean;
  autoPlay: boolean;
  onSelectStep: (index: number) => void;
  onPrev: () => void;
  onNext: () => void;
  onToggleAltScene: () => void;
  onToggleAutoPlay: () => void;
  onExit: () => void;
}

/**
 * Sleek, WCAG 2.2 AA-compliant 4-step Interactive Guided Demo Tour bar.
 * Strictly hidden when `?clean=1` is active so all 16 clean scenes stay 100% untouched.
 * When a native Top-Layer `<dialog open>` (`showModal()`) is active during the tour
 * (e.g., Step 3 alt Safety Gate or Step 4 Settings Providers), portals cleanly inside
 * that open `<dialog>` so the tour bar stays unblurred, above `::backdrop`, and 100% interactive.
 */
export function GuidedTourBar({
  open,
  cleanMode,
  stepIndex,
  showingAltScene,
  autoPlay,
  onSelectStep,
  onPrev,
  onNext,
  onToggleAltScene,
  onToggleAutoPlay,
  onExit,
}: GuidedTourBarProps) {
  const [portalTarget, setPortalTarget] = useState<HTMLDialogElement | null>(null);

  useEffect(() => {
    if (!shouldRenderGuidedTour(open, cleanMode) || typeof document === 'undefined') {
      setPortalTarget(null);
      return undefined;
    }

    const syncDialogTarget = () => {
      const openDialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]');
      const topDialog = openDialogs.length > 0 ? openDialogs[openDialogs.length - 1] ?? null : null;
      setPortalTarget((prev) => (prev === topDialog ? prev : topDialog));
    };

    syncDialogTarget();
    const raf1 = window.requestAnimationFrame(syncDialogTarget);
    const raf2 = window.requestAnimationFrame(() => window.requestAnimationFrame(syncDialogTarget));

    const observer = new MutationObserver(syncDialogTarget);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    });

    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
      observer.disconnect();
    };
  }, [open, cleanMode, stepIndex, showingAltScene]);

  if (!shouldRenderGuidedTour(open, cleanMode)) {
    return null;
  }

  const clamped = stepTourIndex(stepIndex, 0, GUIDED_TOUR_STEPS.length);
  const step = GUIDED_TOUR_STEPS[clamped]!;
  const isFirst = clamped === 0;
  const isLast = clamped === GUIDED_TOUR_STEPS.length - 1;

  const barNode = (
    <section
      data-testid="guided-tour-bar"
      role="region"
      aria-label="Interactive Guided Demo Tour"
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[10050] w-[min(740px,calc(100vw-24px))] rounded-[18px] bg-[#12161e]/95 text-white border border-white/18 shadow-[0_22px_58px_rgba(0,0,0,0.52)] backdrop-blur-2xl px-4 py-3 flex flex-col gap-2.5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="mt-0.5 w-7 h-7 rounded-full bg-[#0062CC] text-white flex items-center justify-center shrink-0">
            <Compass className="w-4 h-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full bg-white/12 text-[#8ED0FF]">
                Step {clamped + 1} / {GUIDED_TOUR_STEPS.length}
              </span>
              <h2 className="text-[13.5px] font-semibold tracking-tight text-white">
                {step.title}
              </h2>
            </div>
            <p className="text-[12px] text-white/80 leading-snug mt-0.5">{step.summary}</p>
          </div>
        </div>

        <button
          type="button"
          onClick={onExit}
          aria-label="Exit Guided Tour"
          title="Exit Guided Tour (Esc)"
          className="p-1.5 rounded-[8px] text-white/75 hover:text-white hover:bg-white/12 cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4AA8FF]"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex items-center justify-between gap-2 flex-wrap border-t border-white/10 pt-2">
        {/* Step jump indicators */}
        <div className="flex items-center gap-1.5" role="group" aria-label="Tour steps">
          {GUIDED_TOUR_STEPS.map((item, idx) => {
            const active = idx === clamped;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectStep(idx)}
                aria-label={`Go to step ${idx + 1}: ${item.title}`}
                aria-current={active ? 'step' : undefined}
                className={`h-2 rounded-full transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4AA8FF] ${
                  active ? 'w-6 bg-[#4AA8FF]' : 'w-2 bg-white/30 hover:bg-white/55'
                }`}
              />
            );
          })}
          {step.altSceneId && (
            <button
              type="button"
              onClick={onToggleAltScene}
              data-testid="guided-tour-alt-toggle"
              className={`ml-2 inline-flex items-center gap-1 px-2.5 py-1 rounded-[8px] text-[11.5px] font-semibold border cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4AA8FF] ${
                showingAltScene
                  ? 'bg-[#0062CC] border-[#4AA8FF] text-white'
                  : 'bg-white/10 border-white/18 text-white hover:bg-white/16'
              }`}
            >
              <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
              {showingAltScene ? 'Back to Act Cursor' : `Preview ${step.altLabel ?? 'Safety Gate'}`}
            </button>
          )}
        </div>

        {/* Navigation & Auto-Play Controls */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleAutoPlay}
            aria-pressed={autoPlay}
            data-testid="guided-tour-autoplay"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[8px] text-[11.5px] font-semibold border cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4AA8FF] ${
              autoPlay
                ? 'bg-[#047857] border-emerald-400/50 text-white'
                : 'bg-white/10 border-white/16 text-white hover:bg-white/16'
            }`}
          >
            {autoPlay ? (
              <>
                <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                Pause
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                Auto-Play
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onPrev}
            disabled={isFirst}
            aria-label="Previous tour step"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[8px] bg-white/10 hover:bg-white/16 disabled:opacity-40 disabled:cursor-not-allowed text-[11.5px] font-semibold text-white cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4AA8FF]"
          >
            <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
            Back
          </button>

          <button
            type="button"
            onClick={isLast ? onExit : onNext}
            aria-label={isLast ? 'Finish Guided Tour' : 'Next tour step'}
            className="inline-flex items-center gap-1 px-3 py-1 rounded-[8px] bg-[#0062CC] hover:bg-[#0052AD] text-[11.5px] font-semibold text-white cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4AA8FF]"
          >
            {isLast ? 'Finish' : 'Next'}
            {!isLast && <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />}
          </button>
        </div>
      </div>
    </section>
  );

  if (portalTarget && portalTarget.isConnected && portalTarget.open) {
    return createPortal(barNode, portalTarget);
  }
  return barNode;
}
