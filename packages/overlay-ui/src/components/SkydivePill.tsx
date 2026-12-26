import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { Eye, Play, Settings, ShieldAlert, X } from 'lucide-react';
import type {
  ControlMode,
  HudAnchorPosition,
  HudVisualState,
  KeepFocusMode,
} from '@libredive/shared';
import { SKYDIVE_DIMENSIONS, SKYDIVE_SVG } from '@libredive/shared';
import { SkydiveMorphLens, SkydiveOrb } from './SkydiveOrb.js';
import { useResolvedTheme, type SkydiveThemeInput } from '../utils/theme.js';

export interface SkydivePillProps {
  /** Current HUD state machine value. */
  hudState?: HudVisualState;
  /** Horizontal snap anchor along top edge. */
  anchor?: HudAnchorPosition;
  /** Controlled text input value. */
  inputText?: string;
  /** Placeholder override (defaults to "Control computer" or "Talk or type" in voice mode). */
  placeholder?: string;
  /** Live 2-4 word task summary shown in compact pill or hanging sub-pill. */
  liveTaskTitle?: string;
  /** Optional hanging status text when expanded bar is acting (e.g. "Export sequence"). */
  hangingStatus?: string | null;
  /** Optional short reply bubble shown beneath expanded bar (e.g. "Yes, I can hear you."). */
  lastReplyText?: string | null;
  /** Whether voice session is active (shows blue/glowing glass + 4-bar waveform). */
  voiceConnected?: boolean;
  /** Whether microphone is muted while voice session is open. */
  micMuted?: boolean;
  /** Live 4-bar RMS/FFT levels [0..1]. Accepts either voiceLevels or audioLevels alias. */
  voiceLevels?: readonly [number, number, number, number];
  /** Alias for voiceLevels. */
  audioLevels?: readonly [number, number, number, number];
  /** Active control mode badge shown subtly on hover. */
  controlMode?: ControlMode;
  /** Keep focus policy indicator ('automatic' | 'always' | 'never'). */
  keepFocus?: KeepFocusMode;
  /** Theme mode: 'light' | 'dark' | 'auto' | 'system'. */
  theme?: SkydiveThemeInput;
  /** Force cloud-bud submit animation on (useful for frame-fidelity studio previews). */
  showCloudBud?: boolean;
  /** Force motion-blur submit clear text preview (for frame-fidelity studio). */
  submittingText?: string | null;
  /** Show subtle drag handle / allow horizontal dragging to snap left/center/right. */
  draggable?: boolean;
  /** Position CSS mode: 'fixed' for full-screen desktop/sandbox, 'relative' for isolated cards. */
  positioning?: 'fixed' | 'relative';
  /** Top offset in px when positioning === 'fixed' (default 12px macOS / 16px Win/Linux). */
  topOffsetPx?: number;

  // Callbacks
  onInputChange?: (value: string) => void;
  onSubmit?: (text: string) => void;
  onToggleVoice?: () => void;
  onStop?: () => void;
  onExpand?: () => void;
  onCollapse?: () => void;
  onDismiss?: () => void;
  onDismissReply?: () => void;
  onOpenSettings?: () => void;
  onAnchorChange?: (anchor: HudAnchorPosition) => void;
  onControlModeChange?: (mode: ControlMode) => void;
  onResumeTakeover?: () => void;

  className?: string;
  style?: React.CSSProperties;
}

const CONTROL_MODE_LABELS: Record<ControlMode, string> = {
  auto: 'Auto',
  act: 'Act',
  guide: 'Guide',
  background: 'Bg',
  'dry-run': 'Dry-Run',
};

const CONTROL_MODE_CYCLE: readonly ControlMode[] = ['auto', 'act', 'guide', 'dry-run'];

/** Exact official Skydive Microphone SVG glyph (`SKYDIVE_SVG.microphone`). */
const SkydiveMicGlyph: React.FC<{ color: string; muted?: boolean }> = ({ color, muted }) => (
  <svg
    viewBox={SKYDIVE_SVG.microphone.viewBox}
    width={20}
    height={22}
    fill="none"
    stroke={color}
    strokeWidth={2.05}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect
      x={SKYDIVE_SVG.microphone.capsule.x}
      y={SKYDIVE_SVG.microphone.capsule.y}
      width={SKYDIVE_SVG.microphone.capsule.width}
      height={SKYDIVE_SVG.microphone.capsule.height}
      rx={SKYDIVE_SVG.microphone.capsule.rx}
    />
    <path d={SKYDIVE_SVG.microphone.cradlePath} />
    {muted && <line x1="-10" y1="-11" x2="10" y2="11" strokeWidth="2.1" />}
  </svg>
);

/** Live 4-bar voice waveform equalizer (`SKYDIVE_SVG.waveform`). */
const SkydiveWaveformBars: React.FC<{
  levels: readonly [number, number, number, number];
  color: string;
  muted?: boolean;
}> = ({ levels, color, muted }) => {
  const hasLiveEnergy = levels.some((v) => v > 0.14);
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '3.5px',
        height: '18px',
        opacity: muted ? 0.4 : 0.92,
      }}
    >
      {levels.map((lvl, idx) => {
        const clamped = Math.max(0, Math.min(1, lvl));
        const scaleY = muted ? 0.65 : 1 + clamped * 1.25;
        return (
          <span
            key={idx}
            className={!muted && !hasLiveEnergy ? 'skydive-wave-bar-auto' : undefined}
            style={{
              display: 'block',
              width: '2.6px',
              height: '4.8px',
              borderRadius: '1.3px',
              backgroundColor: color,
              transformOrigin: 'center',
              transform: muted || hasLiveEnergy ? `scaleY(${scaleY.toFixed(3)})` : undefined,
              transition: hasLiveEnergy ? 'transform 75ms ease-out' : undefined,
              animationDelay: `${SKYDIVE_SVG.waveform.staggerDelaySec[idx]}s`,
            }}
          />
        );
      })}
    </span>
  );
};

/**
 * Pixel-Exact Top-Center Draggable Skydive Floating HUD Bar + Compact Orb Mode.
 * Supports every official OpenAI Skydive state:
 * - Expanded Idle / Auto-Widening Typing (320 -> 600px, 48px tall, rx=24px)
 * - Metaball Cloud-Bud Submit Transition + 200ms horizontal motion-blur clear
 * - Expanded Voice-Connected (blue/lavender light glass OR vivid #4AA8FF rim dark glass)
 * - 4-Stage 96-point Liquid-Glass Morph (long -> narrow -> bud -> flower)
 * - Compact Signature Mode (48px glowing Cloud Orb overlapping 32px frosted status pill)
 * - Hanging Task Sub-Pill ("Export sequence") & Short Reply Bubble ("Yes, I can hear you.")
 * - Physical Human Takeover Pause banner & Horizontal Drag-and-Snap (left / center / right)
 */
export const SkydivePill: React.FC<SkydivePillProps> = ({
  hudState = 'expanded-idle',
  anchor = 'top-center',
  inputText,
  placeholder,
  liveTaskTitle = 'Listening',
  hangingStatus,
  lastReplyText = null,
  voiceConnected = false,
  micMuted = false,
  voiceLevels,
  audioLevels,
  controlMode = 'auto',
  keepFocus = 'automatic',
  theme = 'system',
  showCloudBud = false,
  submittingText = null,
  draggable = true,
  positioning = 'fixed',
  topOffsetPx = SKYDIVE_DIMENSIONS.expandedBar.topOffsetMacPx,
  onInputChange,
  onSubmit,
  onToggleVoice,
  onStop,
  onExpand,
  onCollapse,
  onDismiss,
  onDismissReply,
  onOpenSettings,
  onAnchorChange,
  onControlModeChange,
  onResumeTakeover,
  className,
  style,
}) => {
  const resolvedTheme = useResolvedTheme(theme);

  const [internalText, setInternalText] = useState('');
  const [localBudding, setLocalBudding] = useState(false);
  const [clearingGhostText, setClearingGhostText] = useState<string | null>(null);
  const [dismissedReply, setDismissedReply] = useState<string | null>(null);
  const [dragOffsetX, setDragOffsetX] = useState<number>(0);
  const [isDragging, setIsDragging] = useState(false);

  const dragStartRef = useRef<{ pointerX: number; moved: boolean } | null>(null);
  const budTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const currentText = inputText !== undefined ? inputText : internalText;
  const activeLevels: readonly [number, number, number, number] =
    voiceLevels ?? audioLevels ?? [0.08, 0.14, 0.11, 0.06];
  const avgAudioLevel = useMemo(
    () => (activeLevels[0] + activeLevels[1] + activeLevels[2] + activeLevels[3]) / 4,
    [activeLevels],
  );

  useEffect(() => {
    return () => {
      if (budTimerRef.current) clearTimeout(budTimerRef.current);
      if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    };
  }, []);

  // Compute dynamic auto-widen width (320px -> 600px) matching ps_01..ps_04
  const expandedWidthPx = useMemo(() => {
    const base = SKYDIVE_DIMENSIONS.expandedBar.defaultWidthPx;
    const max = SKYDIVE_DIMENSIONS.expandedBar.maxWidthPx;
    const textLen = Math.max(currentText.length, (submittingText ?? clearingGhostText ?? '').length);
    if (textLen <= 18) return base;
    return Math.min(max, Math.round(base + (textLen - 18) * 8.6));
  }, [currentText.length, submittingText, clearingGhostText]);

  const handleTextChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const val = e.target.value;
      if (inputText === undefined) {
        setInternalText(val);
      }
      onInputChange?.(val);
    },
    [inputText, onInputChange],
  );

  const triggerSubmit = useCallback(
    (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed) return;
      setClearingGhostText(trimmed);
      setLocalBudding(true);
      if (inputText === undefined) {
        setInternalText('');
      }
      onInputChange?.('');
      onSubmit?.(trimmed);

      if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
      clearTimerRef.current = setTimeout(() => setClearingGhostText(null), 240);

      if (budTimerRef.current) clearTimeout(budTimerRef.current);
      budTimerRef.current = setTimeout(() => setLocalBudding(false), 680);
    },
    [inputText, onInputChange, onSubmit],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        triggerSubmit(currentText);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (currentText.length > 0) {
          if (inputText === undefined) setInternalText('');
          onInputChange?.('');
        } else {
          onDismiss?.();
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        onToggleVoice?.();
      }
    },
    [currentText, inputText, onDismiss, onInputChange, onToggleVoice, triggerSubmit],
  );

  // Smooth horizontal drag & snap to top-left / top-center / top-right
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!draggable) return;
      const target = e.target as HTMLElement | null;
      if (target && target.closest('button, input, select, textarea, a')) return;
      dragStartRef.current = { pointerX: e.clientX, moved: false };
      setIsDragging(true);
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    [draggable],
  );

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.pointerX;
    if (Math.abs(dx) > 4) {
      dragStartRef.current.moved = true;
    }
    setDragOffsetX(dx);
  }, []);

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragStartRef.current) return;
      const wasMoved = dragStartRef.current.moved;
      dragStartRef.current = null;
      setIsDragging(false);
      setDragOffsetX(0);

      if (wasMoved && typeof window !== 'undefined') {
        const ratio = e.clientX / Math.max(1, window.innerWidth);
        const snapped: HudAnchorPosition =
          ratio < 0.33 ? 'top-left' : ratio > 0.67 ? 'top-right' : 'top-center';
        if (snapped !== anchor) {
          onAnchorChange?.(snapped);
        }
      }
    },
    [anchor, onAnchorChange],
  );

  if (hudState === 'hidden') {
    return null;
  }

  const isVoiceAppearance = voiceConnected || hudState === 'expanded-voice';
  const isActing =
    hudState === 'expanded-acting' ||
    hudState === 'expanded-submitting' ||
    hudState === 'compact-acting';
  const isCompact = hudState === 'compact-listening' || hudState === 'compact-acting';
  const isMorphing =
    hudState === 'morphing-to-compact' || hudState === 'morphing-to-expanded';
  const isPausedTakeover = hudState === 'paused-takeover';
  const isBuddingNow = showCloudBud || localBudding || hudState === 'expanded-submitting';
  const activeGhostText = submittingText ?? clearingGhostText;

  const showStopButton = isActing || isVoiceAppearance;
  const resolvedPlaceholder =
    placeholder ?? (isVoiceAppearance ? 'Talk or type' : 'Control computer');

  const resolvedHangingStatus =
    hangingStatus !== undefined
      ? hangingStatus
      : hudState === 'expanded-acting' && liveTaskTitle && liveTaskTitle !== 'Listening'
        ? liveTaskTitle
        : null;

  // Position styles based on anchor
  const anchorStyles: React.CSSProperties =
    positioning === 'fixed'
      ? {
          position: 'fixed',
          top: `${topOffsetPx}px`,
          left: anchor === 'top-left' ? '20px' : anchor === 'top-center' ? '50%' : undefined,
          right: anchor === 'top-right' ? '20px' : undefined,
          transform:
            anchor === 'top-center'
              ? `translateX(calc(-50% + ${dragOffsetX}px))`
              : dragOffsetX !== 0
                ? `translateX(${dragOffsetX}px)`
                : undefined,
          zIndex: 9990,
        }
      : {
          position: 'relative',
          transform: dragOffsetX !== 0 ? `translateX(${dragOffsetX}px)` : undefined,
        };

  const micStrokeColor = isVoiceAppearance
    ? '#FFFFFF'
    : resolvedTheme === 'dark'
      ? '#F4F4F4'
      : '#111820';

  const stopCircleBg = isVoiceAppearance
    ? 'var(--skydive-voice-stop-bg)'
    : 'var(--skydive-idle-stop-bg)';
  const stopSquareColor = isVoiceAppearance
    ? 'var(--skydive-voice-stop-fg)'
    : 'var(--skydive-idle-stop-fg)';

  const cycleMode = () => {
    const idx = CONTROL_MODE_CYCLE.indexOf(controlMode);
    const next = CONTROL_MODE_CYCLE[(idx + 1) % CONTROL_MODE_CYCLE.length] ?? 'auto';
    onControlModeChange?.(next);
  };

  return (
    <div
      data-skydive-theme={resolvedTheme}
      data-skydive-state={hudState}
      data-skydive-anchor={anchor}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      className={clsx('skydive-root skydive-pill-shell', className)}
      style={{
        display: 'inline-flex',
        flexDirection: 'column',
        alignItems: 'center',
        userSelect: isDragging ? 'none' : undefined,
        cursor: draggable ? (isDragging ? 'grabbing' : 'grab') : undefined,
        transition: isDragging
          ? undefined
          : 'left 260ms cubic-bezier(0.2, 0.9, 0.3, 1), right 260ms cubic-bezier(0.2, 0.9, 0.3, 1)',
        ...anchorStyles,
        ...style,
      }}
    >
      {/* Inner animation wrapper keeps translateX(-50%) on outer shell permanently intact */}
      <div
        className="skydive-animate-enter"
        style={{
          display: 'inline-flex',
          flexDirection: 'column',
          alignItems: 'center',
        }}
      >
        {/* 1. Morphing Transition Lens (4-Stage 96-Point SVG Path Morph) */}
        {isMorphing && (
          <div
            data-testid="skydive-morph-stage"
            style={{ display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}
          >
            <SkydiveMorphLens
              direction={hudState === 'morphing-to-compact' ? 'to-orb' : 'to-bar'}
              theme={resolvedTheme}
              voiceActive={isVoiceAppearance}
              width={340}
            />
          </div>
        )}

        {/* 2. Compact Signature Mode: Overlapping 48px Cloud Orb + 32px Frosted Status Pill */}
        {isCompact && (
          <div
            data-testid="skydive-compact-hud"
            style={{
              position: 'relative',
              display: 'inline-flex',
              flexDirection: 'column',
              alignItems: 'center',
            }}
          >
            {/* Hover dismiss X handle */}
            {onDismiss && (
              <button
                type="button"
                onClick={onDismiss}
                aria-label="Minimize Skydive"
                className="skydive-pill-hover-action"
                style={{
                  position: 'absolute',
                  top: -2,
                  left: -22,
                  width: 22,
                  height: 22,
                  borderRadius: '50%',
                  border: '1px solid var(--skydive-compact-rim)',
                  background: 'var(--skydive-compact-bg)',
                  color: 'var(--skydive-compact-text)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  zIndex: 4,
                }}
              >
                <X size={12} aria-hidden="true" />
              </button>
            )}

            {/* 52px Glowing 6-Lobed Cloud Orb deeply nestling ~7px visually over pill (ms_01) */}
            <div
              style={{
                position: 'relative',
                zIndex: 3,
                marginBottom: '-11px',
              }}
            >
              <SkydiveOrb
                size={52}
                variant="glow"
                activity={hudState === 'compact-acting' ? 'acting' : 'listening'}
                audioLevel={avgAudioLevel}
                onClick={onExpand}
                ariaLabel="Expand Skydive bar"
              />
            </div>

            {/* 32px Frosted Status Pill + 20px Mini Stop Button */}
            <div className="skydive-compact-pill" style={{ position: 'relative', zIndex: 2 }}>
              <button
                type="button"
                onClick={onExpand}
                aria-label={`Skydive status: ${liveTaskTitle}. Click to expand`}
                style={{
                  border: 0,
                  background: 'transparent',
                  color: 'inherit',
                  font: 'inherit',
                  padding: 0,
                  cursor: 'pointer',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  maxWidth: '226px',
                  textAlign: 'left',
                }}
              >
                {liveTaskTitle || 'Listening'}
              </button>

              <button
                type="button"
                onClick={onStop}
                aria-label="Stop Skydive"
                style={{
                  flex: 'none',
                  width: `${SKYDIVE_DIMENSIONS.compactOrb.miniStopDiameterPx}px`,
                  height: `${SKYDIVE_DIMENSIONS.compactOrb.miniStopDiameterPx}px`,
                  borderRadius: '50%',
                  border: 0,
                  background: 'var(--skydive-compact-stop-bg)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: '7px',
                    height: '7px',
                    borderRadius: '2px',
                    background: 'var(--skydive-compact-stop-fg)',
                    display: 'block',
                  }}
                />
              </button>
            </div>
          </div>
        )}

        {/* 3. Physical Human Takeover Pause Pill */}
        {isPausedTakeover && (
          <div
            data-testid="skydive-takeover-pill"
            role="status"
            className="skydive-glass-bar"
            style={{
              width: 'auto',
              minWidth: 320,
              padding: '0 10px 0 18px',
              gap: 10,
              borderColor: '#F59E0B',
              boxShadow: '0 0 0 1.5px rgba(245, 158, 11, 0.45), 0 10px 28px rgba(0, 0, 0, 0.22)',
            }}
          >
            <ShieldAlert size={18} color="#F59E0B" aria-hidden="true" />
            <span style={{ fontSize: 14, fontWeight: 550, flex: 1 }}>
              Paused — you&apos;re in control
            </span>
            <button
              type="button"
              onClick={onResumeTakeover}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                height: 30,
                padding: '0 12px',
                borderRadius: 999,
                border: 0,
                background: '#007AFF',
                color: '#FFFFFF',
                fontSize: 13,
                fontWeight: 550,
                cursor: 'pointer',
              }}
            >
              <Play size={12} fill="currentColor" aria-hidden="true" />
              Resume
            </button>
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop task"
              style={{
                width: 30,
                height: 30,
                borderRadius: '50%',
                border: 0,
                background: stopCircleBg,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 2.2,
                  background: stopSquareColor,
                  display: 'block',
                }}
              />
            </button>
          </div>
        )}

        {/* 4. Expanded Floating Bar (Idle / Typing / Submitting / Acting / Voice / Confirming) */}
        {!isCompact && !isMorphing && !isPausedTakeover && (
          <div
            data-testid="skydive-expanded-bar-wrap"
            style={{
              position: 'relative',
              display: 'inline-flex',
              flexDirection: 'column',
              alignItems: 'center',
            }}
          >
            {/* Main 48px Liquid Glass Capsule */}
            <div
              data-testid="skydive-expanded-bar"
              className={clsx(
                'skydive-glass-bar',
                isVoiceAppearance && 'skydive-glass-bar--voice',
                isBuddingNow && 'skydive-glass-bar--budding',
              )}
              style={{
                width: `${expandedWidthPx}px`,
                maxWidth: '70vw',
                paddingLeft: `${SKYDIVE_DIMENSIONS.expandedBar.leftPaddingPx}px`,
                paddingRight: `${SKYDIVE_DIMENSIONS.expandedBar.rightMarginPx}px`,
                gap: '4px',
              }}
            >
              {/* Subtle Hover Dismiss X (top-left exterior edge) */}
              {onDismiss && (
                <button
                  type="button"
                  onClick={onDismiss}
                  aria-label="Minimize Skydive"
                  className="skydive-pill-hover-action"
                  style={{
                    position: 'absolute',
                    top: '50%',
                    left: -28,
                    transform: 'translateY(-50%)',
                    width: 22,
                    height: 22,
                    borderRadius: '50%',
                    border: '1px solid var(--skydive-idle-rim)',
                    background: 'var(--skydive-compact-bg)',
                    color: 'var(--skydive-compact-text)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}

              {/* Text Input + 200ms Motion-Blur Submit Clear Overlay */}
              <div style={{ position: 'relative', flex: '1 1 auto', minWidth: 0, height: '100%' }}>
                <input
                  ref={inputRef}
                  type="text"
                  value={currentText}
                  onChange={handleTextChange}
                  onKeyDown={handleKeyDown}
                  placeholder={resolvedPlaceholder}
                  aria-label={resolvedPlaceholder}
                  className="skydive-bar-input"
                  style={{ width: '100%' }}
                />
                {activeGhostText && (
                  <span
                    data-testid="skydive-submit-blur-text"
                    aria-hidden="true"
                    className="skydive-animate-submit-clear"
                    style={{
                      position: 'absolute',
                      inset: 0,
                      display: 'flex',
                      alignItems: 'center',
                      fontSize: '15.5px',
                      fontWeight: 450,
                      letterSpacing: '-0.012em',
                      pointerEvents: 'none',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                    }}
                  >
                    {activeGhostText}
                  </span>
                )}
              </div>

              {/* Hover-only Inline Mode Pill + KeepFocus dot + Settings Gear (0px width when unhovered!) */}
              <div
                className="skydive-pill-inline-tools"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  flexShrink: 0,
                }}
              >
                {controlMode !== 'auto' || onControlModeChange ? (
                  <button
                    type="button"
                    onClick={cycleMode}
                    aria-label={`Control mode: ${CONTROL_MODE_LABELS[controlMode]}. Click to switch`}
                    style={{
                      height: 24,
                      padding: '0 8px',
                      borderRadius: 999,
                      border: '1px solid currentColor',
                      borderColor: isVoiceAppearance
                        ? 'rgba(255,255,255,0.32)'
                        : resolvedTheme === 'dark'
                          ? 'rgba(255,255,255,0.18)'
                          : 'rgba(17,24,32,0.18)',
                      background: isVoiceAppearance
                        ? 'rgba(255,255,255,0.14)'
                        : resolvedTheme === 'dark'
                          ? 'rgba(255,255,255,0.08)'
                          : 'rgba(17,24,32,0.06)',
                      color: 'inherit',
                      fontSize: '11px',
                      fontWeight: 560,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '3px',
                      cursor: 'pointer',
                    }}
                  >
                    {controlMode === 'guide' && <Eye size={11} aria-hidden="true" />}
                    {CONTROL_MODE_LABELS[controlMode]}
                  </button>
                ) : null}

                {keepFocus === 'always' && (
                  <span
                    title="Keep focus in Skydive: Always"
                    aria-label="Focus pinned in Skydive"
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: '#007AFF',
                      display: 'inline-block',
                    }}
                  />
                )}

                {onCollapse && (
                  <button
                    type="button"
                    onClick={onCollapse}
                    aria-label="Enter minimal Skydive mode"
                    title="Minimal Skydive mode"
                    data-testid="skydive-minimal-mode-button"
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: '50%',
                      border: 0,
                      background: 'transparent',
                      color: 'inherit',
                      opacity: 0.78,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  >
                    <SkydiveOrb size={18} variant="frosted" activity="idle" showPointer={false} />
                  </button>
                )}

                {onOpenSettings && (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    aria-label="Open Skydive settings"
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: '50%',
                      border: 0,
                      background: 'transparent',
                      color: 'inherit',
                      opacity: 0.72,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <Settings size={14} aria-hidden="true" />
                  </button>
                )}
              </div>

              {/* Right Control 1: Microphone OR Live 4-Bar Voice Waveform */}
              <button
                type="button"
                onClick={onToggleVoice}
                aria-label={
                  isVoiceAppearance
                    ? micMuted
                      ? 'Unmute voice session'
                      : 'Disconnect voice session'
                    : 'Start voice session'
                }
                aria-pressed={isVoiceAppearance}
                style={{
                  flex: 'none',
                  width: `${SKYDIVE_DIMENSIONS.expandedBar.controlButtonSizePx}px`,
                  height: `${SKYDIVE_DIMENSIONS.expandedBar.controlButtonSizePx}px`,
                  borderRadius: '50%',
                  border: 0,
                  background: 'transparent',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                {isVoiceAppearance ? (
                  <SkydiveWaveformBars
                    levels={activeLevels}
                    color="#FAFCFF"
                    muted={micMuted}
                  />
                ) : (
                  <SkydiveMicGlyph color={micStrokeColor} muted={micMuted} />
                )}
              </button>

              {/* Right Control 2: 32px Circular Stop Button (■) when Acting or Voice-Connected */}
              {showStopButton && (
                <button
                  type="button"
                  onClick={onStop}
                  aria-label="Stop Skydive action"
                  data-testid="skydive-stop-button"
                  style={{
                    flex: 'none',
                    width: `${SKYDIVE_DIMENSIONS.expandedBar.controlButtonSizePx}px`,
                    height: `${SKYDIVE_DIMENSIONS.expandedBar.controlButtonSizePx}px`,
                    borderRadius: '50%',
                    border: 0,
                    background: stopCircleBg,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    padding: 0,
                    marginLeft: '2px',
                    boxShadow: '0 1px 4px rgba(0, 0, 0, 0.16)',
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: `${SKYDIVE_DIMENSIONS.expandedBar.stopSquareSizePx}px`,
                      height: `${SKYDIVE_DIMENSIONS.expandedBar.stopSquareSizePx}px`,
                      borderRadius: `${SKYDIVE_DIMENSIONS.expandedBar.stopSquareRadiusPx}px`,
                      background: stopSquareColor,
                      display: 'block',
                    }}
                  />
                </button>
              )}

              {/* Collapse to Compact Orb trigger */}
              {onCollapse && (
                <button
                  type="button"
                  onClick={onCollapse}
                  aria-label="Collapse to compact orb"
                  className="skydive-pill-hover-action"
                  style={{
                    position: 'absolute',
                    top: '50%',
                    right: -28,
                    transform: 'translateY(-50%)',
                    width: 22,
                    height: 22,
                    borderRadius: '50%',
                    border: '1px solid var(--skydive-voice-rim)',
                    background: 'var(--skydive-compact-bg)',
                    color: 'var(--skydive-compact-text)',
                    fontSize: 10,
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  •
                </button>
              )}
            </div>

            {/* Crisp 6-Lobed Frosted Cloud-Bud Emerging Beneath Pill (ps_03_acting_cloud_bar.png) */}
            {isBuddingNow && (
              <div
                data-testid="skydive-cloud-bud"
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: '50%',
                  top: '43px',
                  width: '64px',
                  height: '52px',
                  transform: 'translateX(-50%)',
                  pointerEvents: 'none',
                  zIndex: 1,
                }}
              >
                <div
                  className="skydive-animate-cloud-bud"
                  style={{
                    position: 'absolute',
                    left: '50%',
                    top: '0px',
                  }}
                >
                  <SkydiveOrb size={38} variant="frosted" activity="acting" showPointer={false} />
                </div>
              </div>
            )}

            {/* Optional Hanging Task Sub-Pill (pr_04_dark_export_status.png: "Export sequence") */}
            {resolvedHangingStatus && (
              <div data-testid="skydive-hanging-subpill" className="skydive-hanging-subpill">
                <span>{resolvedHangingStatus}</span>
              </div>
            )}

            {/* Optional Short Reply Bubble beneath bar (pr_01_dark_bar_reply.png: "Yes, I can hear you.") */}
            {lastReplyText && dismissedReply !== lastReplyText && (
              <div
                data-testid="skydive-reply-bubble"
                role="status"
                className="skydive-callout-wrap"
                style={{
                  position: 'relative',
                  marginTop: '6px',
                  minWidth: '260px',
                  padding: '13px 22px',
                  borderRadius: '14px',
                  background:
                    resolvedTheme === 'dark' ? 'rgba(28, 30, 34, 0.86)' : 'var(--skydive-callout-bg)',
                  backdropFilter: 'blur(22px)',
                  WebkitBackdropFilter: 'blur(22px)',
                  border:
                    resolvedTheme === 'dark'
                      ? '1px solid rgba(255, 255, 255, 0.06)'
                      : '1px solid var(--skydive-callout-border)',
                  boxShadow: 'var(--skydive-callout-shadow)',
                  color: 'var(--skydive-callout-text)',
                  fontSize: '19.5px',
                  fontWeight: 500,
                  letterSpacing: '-0.018em',
                  maxWidth: '440px',
                  textAlign: 'center',
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setDismissedReply(lastReplyText);
                    onDismissReply?.();
                  }}
                  aria-label="Dismiss reply"
                  className="skydive-dismiss-handle"
                  style={{
                    position: 'absolute',
                    top: -8,
                    left: -8,
                    width: 22,
                    height: 22,
                    borderRadius: '50%',
                    border: '1px solid var(--skydive-callout-border)',
                    background: 'var(--skydive-compact-bg)',
                    color: 'var(--skydive-compact-text)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <X size={12} aria-hidden="true" />
                </button>
                {lastReplyText}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
