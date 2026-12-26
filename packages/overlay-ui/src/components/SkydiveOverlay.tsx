import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { Check, Lock, X } from 'lucide-react';
import type {
  AccessibilityElement,
  ClickRippleEvent,
  ControlMode,
  CursorState,
  GuideAnnotation,
  HudVisualState,
  MouseSpeed,
  Point,
  Rect,
} from '@libredive/shared';
import { SKYDIVE_COLORS, SKYDIVE_DIMENSIONS, SKYDIVE_MOTION, SKYDIVE_SVG } from '@libredive/shared';
import {
  pickContrastingTextColor,
  useResolvedTheme,
  type ResolvedTheme,
  type SkydiveThemeInput,
} from '../utils/theme.js';

// ============================================================================
// 1. Custom Rounded-Triangle AI Cursor
// ============================================================================

export interface AiCursorProps {
  cursor: CursorState;
  mouseSpeed?: MouseSpeed;
  className?: string;
}

/**
 * Exact OpenAI Skydive AI Pointer (`SKYDIVE_SVG.roundedPointer`, `viewBox="0 0 18 18"`, `22×22px`).
 * `#141518` fill + crisp `2px #FFFFFF` stroke + drop shadow, velocity tilt on glide, click press scale.
 */
export const AiCursor: React.FC<AiCursorProps> = ({
  cursor,
  mouseSpeed = 'balanced',
  className,
}) => {
  const prevPosRef = useRef<{ x: number; y: number }>({ x: cursor.x, y: cursor.y });
  const [tiltDeg, setTiltDeg] = useState(0);

  useEffect(() => {
    const dx = cursor.x - prevPosRef.current.x;
    prevPosRef.current = { x: cursor.x, y: cursor.y };
    if (Math.abs(dx) < 6) {
      setTiltDeg(0);
      return;
    }
    const clamped = Math.max(-14, Math.min(14, dx * 0.04));
    setTiltDeg(clamped);
    const timer = setTimeout(() => setTiltDeg(0), 220);
    return () => clearTimeout(timer);
  }, [cursor.x, cursor.y]);

  if (!cursor.visible) return null;

  const durationMs = cursor.durationMs ?? SKYDIVE_MOTION.cursorTravelMs[mouseSpeed];
  const isClicking = cursor.mode === 'clicking';
  const isTyping = cursor.mode === 'typing';

  return (
    <div
      data-testid="skydive-ai-cursor"
      data-cursor-mode={cursor.mode}
      aria-hidden="true"
      className={clsx('skydive-ai-cursor', className)}
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        transform: `translate3d(${cursor.x}px, ${cursor.y}px, 0)`,
        transition:
          durationMs > 0
            ? `transform ${durationMs}ms cubic-bezier(0.22, 0.88, 0.32, 1)`
            : undefined,
        pointerEvents: 'none',
        zIndex: 9970,
        willChange: 'transform',
      }}
    >
      <div
        style={{
          transformOrigin: '2px 2px',
          transform: `scale(${isClicking ? 0.84 : 1}) rotate(${tiltDeg.toFixed(1)}deg)`,
          transition: 'transform 120ms cubic-bezier(0.2, 0.9, 0.3, 1)',
        }}
      >
        <svg
          viewBox={SKYDIVE_SVG.roundedPointer.viewBox}
          width={SKYDIVE_DIMENSIONS.cursor.sizePx}
          height={SKYDIVE_DIMENSIONS.cursor.sizePx}
          style={{
            display: 'block',
            overflow: 'visible',
            filter: `drop-shadow(${SKYDIVE_COLORS.cursorAndRipple.pointerShadow})`,
          }}
        >
          <path
            d={SKYDIVE_SVG.roundedPointer.path}
            fill={SKYDIVE_COLORS.cursorAndRipple.pointerFill}
            stroke={SKYDIVE_COLORS.cursorAndRipple.pointerStroke}
            strokeWidth={SKYDIVE_DIMENSIONS.cursor.strokeWidthPx}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
      </div>

      {/* Subtle typing focus indicator */}
      {isTyping && (
        <span
          style={{
            position: 'absolute',
            left: '20px',
            top: '2px',
            width: '3px',
            height: '16px',
            borderRadius: '2px',
            background: SKYDIVE_COLORS.cursorAndRipple.typeFocusBracket,
            boxShadow: '0 0 8px rgba(52, 211, 153, 0.65)',
          }}
        />
      )}

      {/* Optional subtle action pill label */}
      {cursor.label && (
        <div
          style={{
            position: 'absolute',
            left: '22px',
            top: '16px',
            padding: '3px 9px',
            borderRadius: '999px',
            background: 'rgba(20, 21, 24, 0.92)',
            border: '1px solid rgba(255, 255, 255, 0.18)',
            color: '#FFFFFF',
            fontFamily: 'var(--skydive-font-sans)',
            fontSize: '11.5px',
            fontWeight: 540,
            whiteSpace: 'nowrap',
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.24)',
          }}
        >
          {cursor.label}
        </div>
      )}
    </div>
  );
};

// ============================================================================
// 2. Click Ripple Rings (#216EE9 / #83C7FF, 350ms, scale 0.33 -> 3.15)
// ============================================================================

export const ClickRippleLayer: React.FC<{
  ripples: readonly ClickRippleEvent[];
  theme: ResolvedTheme;
}> = ({ ripples, theme }) => {
  if (ripples.length === 0) return null;

  return (
    <div
      data-testid="skydive-ripple-layer"
      aria-hidden="true"
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 9965 }}
    >
      {ripples.map((ripple) => {
        const strokeColor =
          ripple.button === 'right'
            ? SKYDIVE_COLORS.cursorAndRipple.rippleRightClick
            : theme === 'dark'
              ? SKYDIVE_COLORS.cursorAndRipple.rippleDark
              : SKYDIVE_COLORS.cursorAndRipple.rippleLight;

        const ringCount = ripple.clicks ?? 1;
        return Array.from({ length: ringCount }).map((_, ringIdx) => (
          <span
            key={`${ripple.id}-${ringIdx}`}
            className="skydive-click-ripple"
            style={{
              position: 'absolute',
              left: `${ripple.x}px`,
              top: `${ripple.y}px`,
              width: '28px',
              height: '28px',
              borderRadius: '50%',
              border: `${SKYDIVE_DIMENSIONS.cursor.rippleStrokeWidthPx}px solid ${strokeColor}`,
              boxSizing: 'border-box',
              animationDelay: `${ringIdx * 85}ms`,
              pointerEvents: 'none',
            }}
          />
        ));
      })}
    </div>
  );
};

// ============================================================================
// 3. Vector Guidance Arrow (Rounded Open-Chevron, stroke-dashoffset draw-in)
// ============================================================================

export interface GuideArrowProps {
  id?: string;
  from: Point;
  to: Point;
  color?: string;
  strokeWidth?: number;
  className?: string;
}

/**
 * Smooth organic curved SVG vector arrow with ~40° open chevron arrowhead
 * matching `ps_06_white_callout_arrow.png` and `ps_07_green_callout_arrow.png`.
 */
export const GuideArrow: React.FC<GuideArrowProps> = ({
  id,
  from,
  to,
  color = SKYDIVE_COLORS.callout.arrowDefaultLight,
  strokeWidth = 4.5,
  className,
}) => {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 1;

  // Subtle organic quadratic curve bow perpendicular to arrow direction
  const bend = Math.min(26, dist * 0.14);
  const nx = -dy / dist;
  const ny = dx / dist;
  const ctrlX = (from.x + to.x) / 2 + nx * bend;
  const ctrlY = (from.y + to.y) / 2 + ny * bend;

  // Tangent vector at tip `to` for open chevron (~40 deg half angle)
  const tx = to.x - ctrlX;
  const ty = to.y - ctrlY;
  const angle = Math.atan2(ty, tx);
  const headLen = Math.max(13, Math.min(22, strokeWidth * 3.8));
  const spreadRad = (38 * Math.PI) / 180;

  const wing1X = to.x - headLen * Math.cos(angle - spreadRad);
  const wing1Y = to.y - headLen * Math.sin(angle - spreadRad);
  const wing2X = to.x - headLen * Math.cos(angle + spreadRad);
  const wing2Y = to.y - headLen * Math.sin(angle + spreadRad);

  const shaftPath = `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${to.x.toFixed(1)} ${to.y.toFixed(1)}`;
  const chevronPath = `M ${wing1X.toFixed(1)} ${wing1Y.toFixed(1)} L ${to.x.toFixed(1)} ${to.y.toFixed(1)} L ${wing2X.toFixed(1)} ${wing2Y.toFixed(1)}`;
  const approxLen = Math.ceil(dist * 1.2 + headLen * 2);

  return (
    <g
      data-testid={id ? `skydive-arrow-${id}` : 'skydive-guide-arrow'}
      className={className}
      style={{
        filter: `drop-shadow(${SKYDIVE_COLORS.callout.arrowShadow})`,
      }}
    >
      <path
        d={shaftPath}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="skydive-arrow-stroke"
        style={{ '--skydive-arrow-len': `${approxLen}` } as React.CSSProperties}
      />
      <path
        d={chevronPath}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="skydive-arrow-stroke"
        style={
          {
            '--skydive-arrow-len': `${Math.ceil(headLen * 2.4)}`,
            animationDelay: '160ms',
          } as React.CSSProperties
        }
      />
    </g>
  );
};

// ============================================================================
// 4. Streaming Visual-First Callout Card (ps_05, ps_06, ps_07, tr_03, pr_03)
// ============================================================================

export type CalloutAnnotation = Extract<GuideAnnotation, { kind: 'callout' }>;

export interface GuideCalloutCardProps {
  annotation: CalloutAnnotation;
  theme: ResolvedTheme;
  defaultCalloutColor?: string | null;
  onDismiss?: (id: string) => void;
}

export const GuideCalloutCard: React.FC<GuideCalloutCardProps> = ({
  annotation,
  theme,
  defaultCalloutColor = null,
  onDismiss,
}) => {
  const effectiveCustomBg = annotation.bgColor ?? defaultCalloutColor ?? undefined;
  const hasCustomBg = Boolean(effectiveCustomBg);
  const bg = hasCustomBg
    ? effectiveCustomBg!
    : theme === 'dark'
      ? SKYDIVE_COLORS.callout.darkBg
      : SKYDIVE_COLORS.callout.lightBg;

  const fg =
    annotation.textColor ??
    (hasCustomBg
      ? pickContrastingTextColor(effectiveCustomBg!)
      : theme === 'dark'
        ? SKYDIVE_COLORS.callout.darkText
        : SKYDIVE_COLORS.callout.lightText);

  const isLongMultiLine = annotation.text.includes('\n') || annotation.text.length > 140;
  const radiusPx = isLongMultiLine
    ? SKYDIVE_DIMENSIONS.calloutCard.multiLineRadiusPx
    : 24;

  const showSeedOnly = annotation.showSeedDot && annotation.isStreaming && annotation.text.length === 0;
  const safeX =
    typeof window !== 'undefined' && window.innerWidth > 420
      ? Math.max(24, Math.min(annotation.x, window.innerWidth - 380))
      : annotation.x;
  const safeY =
    typeof window !== 'undefined' && window.innerHeight > 200
      ? Math.max(24, Math.min(annotation.y, window.innerHeight - 140))
      : annotation.y;

  return (
    <div
      data-testid={`skydive-callout-${annotation.id}`}
      className="skydive-callout-wrap"
      style={{
        position: 'absolute',
        left: `${safeX}px`,
        top: `${safeY}px`,
        display: 'inline-flex',
        alignItems: 'center',
        gap: `${SKYDIVE_DIMENSIONS.calloutCard.trailingDotGapPx}px`,
        pointerEvents: 'auto',
        zIndex: 9955,
      }}
    >
      {/* Seed-only initial 16px dot state before first token arrives */}
      {showSeedOnly ? (
        <span
          data-testid="skydive-callout-seed-dot"
          className="skydive-stream-dot"
          style={{
            width: `${SKYDIVE_DIMENSIONS.calloutCard.seedDotSizePx}px`,
            height: `${SKYDIVE_DIMENSIONS.calloutCard.seedDotSizePx}px`,
            borderRadius: '50%',
            background: bg,
            boxShadow: SKYDIVE_COLORS.callout.lightShadow,
            display: 'block',
          }}
        />
      ) : (
        <div
          className="skydive-callout-expand"
          style={{
            position: 'relative',
            padding: isLongMultiLine ? '14px 20px' : '13px 22px',
            borderRadius: `${radiusPx}px`,
            background: bg,
            backdropFilter: hasCustomBg ? undefined : 'blur(20px) saturate(165%)',
            WebkitBackdropFilter: hasCustomBg ? undefined : 'blur(20px) saturate(165%)',
            border: hasCustomBg
              ? 'none'
              : theme === 'dark'
                ? `1px solid ${SKYDIVE_COLORS.callout.darkBorder}`
                : '1px solid rgba(255, 255, 255, 0.45)',
            boxShadow:
              theme === 'dark'
                ? '0 10px 32px rgba(0, 0, 0, 0.42)'
                : SKYDIVE_COLORS.callout.lightShadow,
            color: fg,
            fontFamily: 'var(--skydive-font-sans)',
            fontSize: `${SKYDIVE_DIMENSIONS.calloutCard.fontSizePx}px`,
            lineHeight: SKYDIVE_DIMENSIONS.calloutCard.lineHeight,
            letterSpacing: '-0.015em',
            fontWeight: 450,
            maxWidth: '460px',
            whiteSpace: 'pre-wrap',
            transformOrigin: 'left center',
          }}
        >
          {/* Hover top-left circular X dismiss button (official Help Center spec) */}
          {annotation.dismissible && onDismiss && (
            <button
              type="button"
              onClick={() => onDismiss(annotation.id)}
              aria-label="Dismiss callout"
              className="skydive-dismiss-handle"
              style={{
                position: 'absolute',
                top: -9,
                left: -9,
                width: 24,
                height: 24,
                borderRadius: '50%',
                border: '1px solid rgba(255, 255, 255, 0.26)',
                background: theme === 'dark' ? 'rgba(30, 32, 36, 0.96)' : 'rgba(25, 28, 34, 0.88)',
                color: '#FFFFFF',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                boxShadow: '0 2px 8px rgba(0, 0, 0, 0.24)',
              }}
            >
              <X size={13} aria-hidden="true" />
            </button>
          )}

          {annotation.stepNumber !== undefined && (
            <span style={{ fontWeight: 450, marginRight: '5px' }}>
              {annotation.stepNumber}.
            </span>
          )}

          <span>{annotation.text}</span>

          {/* Inline solid circular streaming cursor ● riding behind text (ps_05 & tr_03) */}
          {annotation.isStreaming && (
            <span
              data-testid="skydive-callout-stream-cursor"
              aria-hidden="true"
              className="skydive-stream-dot"
              style={{
                display: 'inline-block',
                width: `${SKYDIVE_DIMENSIONS.calloutCard.inlineCursorDotPx}px`,
                height: `${SKYDIVE_DIMENSIONS.calloutCard.inlineCursorDotPx}px`,
                borderRadius: '50%',
                background: fg,
                verticalAlign: '-0.08em',
                marginLeft: '7px',
              }}
            />
          )}
        </div>
      )}

      {/* Detached matching-color trailing accent dot on completion (ps_06 & ps_07) */}
      {!annotation.isStreaming && annotation.showTrailingDot && annotation.text.length > 0 && (
        <span
          data-testid="skydive-callout-trailing-dot"
          aria-hidden="true"
          className="skydive-trailing-dot"
          style={{
            flex: 'none',
            width: `${SKYDIVE_DIMENSIONS.calloutCard.trailingDotSizePx}px`,
            height: `${SKYDIVE_DIMENSIONS.calloutCard.trailingDotSizePx}px`,
            borderRadius: '50%',
            background: bg,
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.16)',
            display: 'block',
          }}
        />
      )}
    </div>
  );
};

// ============================================================================
// 5. GuideHighlight, GuideCircle, GuideChecklist, GuideChartBands
// ============================================================================

export type HighlightAnnotation = Extract<GuideAnnotation, { kind: 'highlight' }>;
export type CircleAnnotation = Extract<GuideAnnotation, { kind: 'circle' }>;
export type ChecklistAnnotation = Extract<GuideAnnotation, { kind: 'checklist' }>;
export type ChartBandAnnotation = Extract<GuideAnnotation, { kind: 'chart_band' }>;
export type ArrowAnnotation = Extract<GuideAnnotation, { kind: 'arrow' }>;

export const GuideHighlight: React.FC<{
  annotation: HighlightAnnotation;
  onDismiss?: (id: string) => void;
}> = ({ annotation, onDismiss }) => {
  const maskUid = useId().replace(/:/g, '');
  const color = annotation.completed ? '#10B981' : annotation.color ?? '#216EE9';
  const shape = annotation.shape ?? 'box';
  const { x, y, width, height } = annotation.bounds;
  const shouldPulse = Boolean(annotation.pulse && !annotation.completed);

  const labelBadge =
    annotation.label || annotation.stepNumber !== undefined ? (
      <div
        style={{
          position: 'absolute',
          top: shape === 'circle' ? -34 : -28,
          left: 0,
          display: 'inline-flex',
          alignItems: 'center',
          gap: '5px',
          padding: '3px 10px',
          borderRadius: '999px',
          background: color,
          color: '#FFFFFF',
          fontFamily: 'var(--skydive-font-sans)',
          fontSize: '12px',
          fontWeight: 600,
          whiteSpace: 'nowrap',
          boxShadow: '0 4px 12px rgba(0, 0, 0, 0.2)',
          pointerEvents: 'auto',
        }}
      >
        {annotation.completed ? (
          <Check size={12} strokeWidth={3} aria-hidden="true" />
        ) : annotation.stepNumber !== undefined ? (
          <span>{annotation.stepNumber}.</span>
        ) : null}
        {annotation.label && <span>{annotation.label}</span>}
        {annotation.dismissible && onDismiss && (
          <button
            type="button"
            onClick={() => onDismiss(annotation.id)}
            aria-label="Dismiss highlight"
            style={{
              border: 0,
              background: 'transparent',
              color: 'inherit',
              cursor: 'pointer',
              padding: 0,
              marginLeft: '2px',
              display: 'inline-flex',
            }}
          >
            <X size={12} aria-hidden="true" />
          </button>
        )}
      </div>
    ) : null;

  // 1. Organic hand-drawn SVG circle/ellipse sketch around target with stroke-dashoffset draw-in
  if (shape === 'circle') {
    const padX = Math.max(12, Math.round(width * 0.14));
    const padY = Math.max(10, Math.round(height * 0.18));
    const svgW = width + padX * 2;
    const svgH = height + padY * 2;
    const cx = svgW / 2;
    const cy = svgH / 2;
    const rx = Math.max(10, width / 2 + padX - 4);
    const ry = Math.max(10, height / 2 + padY - 4);
    // Organic slightly-overdrawn hand-sketched ellipse loop
    const k = 0.56;
    const ox = rx * k;
    const oy = ry * k;
    const sketchPath = [
      `M ${(cx - rx * 0.12).toFixed(1)} ${(cy - ry + 1.5).toFixed(1)}`,
      `C ${(cx + ox * 1.05).toFixed(1)} ${(cy - ry - 1.5).toFixed(1)} ${(cx + rx + 1.5).toFixed(1)} ${(cy - oy).toFixed(1)} ${(cx + rx - 0.5).toFixed(1)} ${(cy + 1).toFixed(1)}`,
      `C ${(cx + rx - 1.5).toFixed(1)} ${(cy + oy * 1.04).toFixed(1)} ${(cx + ox * 0.96).toFixed(1)} ${(cy + ry + 1.2).toFixed(1)} ${(cx - 1).toFixed(1)} ${(cy + ry - 0.5).toFixed(1)}`,
      `C ${(cx - ox * 1.06).toFixed(1)} ${(cy + ry - 1.2).toFixed(1)} ${(cx - rx - 1.2).toFixed(1)} ${(cy + oy * 0.96).toFixed(1)} ${(cx - rx + 0.8).toFixed(1)} ${(cy - 1.2).toFixed(1)}`,
      `C ${(cx - rx + 1.5).toFixed(1)} ${(cy - oy * 1.05).toFixed(1)} ${(cx - ox * 0.9).toFixed(1)} ${(cy - ry - 0.8).toFixed(1)} ${(cx + rx * 0.18).toFixed(1)} ${(cy - ry + 2.4).toFixed(1)}`,
    ].join(' ');
    const approxLen = Math.ceil(Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry))) * 1.15);

    return (
      <div
        data-testid={`skydive-highlight-${annotation.id}`}
        data-highlight-shape="circle"
        className="skydive-callout-wrap"
        style={
          {
            position: 'absolute',
            left: `${x}px`,
            top: `${y}px`,
            width: `${width}px`,
            height: `${height}px`,
            '--skydive-hl-color': color,
            pointerEvents: 'none',
            zIndex: 9945,
          } as React.CSSProperties
        }
      >
        <svg
          data-testid="skydive-highlight-circle-svg"
          width={svgW}
          height={svgH}
          viewBox={`0 0 ${svgW} ${svgH}`}
          aria-hidden="true"
          className={clsx(shouldPulse && 'skydive-sketch-pulse')}
          style={{
            position: 'absolute',
            left: `-${padX}px`,
            top: `-${padY}px`,
            overflow: 'visible',
            pointerEvents: 'none',
          }}
        >
          <path
            d={sketchPath}
            fill="none"
            stroke={color}
            strokeWidth={3.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="skydive-sketch-stroke"
            style={{ '--skydive-sketch-len': approxLen } as React.CSSProperties}
          />
        </svg>
        {labelBadge}
      </div>
    );
  }

  // 2. Organic hand-drawn SVG brush underline beneath target rect
  if (shape === 'underline') {
    const svgW = Math.max(24, width + 12);
    const svgH = 16;
    const primaryBrush = `M 3 10.5 Q ${(svgW * 0.28).toFixed(1)} 5.2 ${(svgW * 0.56).toFixed(1)} 8.6 T ${(svgW - 3).toFixed(1)} 6.8`;
    const accentBrush = `M 8 13.2 Q ${(svgW * 0.44).toFixed(1)} 9.8 ${(svgW - 10).toFixed(1)} 11.4`;
    const approxLen = Math.ceil(svgW * 1.25);

    return (
      <div
        data-testid={`skydive-highlight-${annotation.id}`}
        data-highlight-shape="underline"
        className="skydive-callout-wrap"
        style={
          {
            position: 'absolute',
            left: `${x}px`,
            top: `${y}px`,
            width: `${width}px`,
            height: `${height}px`,
            '--skydive-hl-color': color,
            pointerEvents: 'none',
            zIndex: 9945,
          } as React.CSSProperties
        }
      >
        <svg
          data-testid="skydive-highlight-underline-svg"
          width={svgW}
          height={svgH}
          viewBox={`0 0 ${svgW} ${svgH}`}
          aria-hidden="true"
          className={clsx(shouldPulse && 'skydive-sketch-pulse')}
          style={{
            position: 'absolute',
            left: '-6px',
            top: `${height + 1}px`,
            overflow: 'visible',
            pointerEvents: 'none',
          }}
        >
          <path
            d={primaryBrush}
            fill="none"
            stroke={color}
            strokeWidth={4}
            strokeLinecap="round"
            className="skydive-sketch-stroke"
            style={{ '--skydive-sketch-len': approxLen } as React.CSSProperties}
          />
          <path
            d={accentBrush}
            fill="none"
            stroke={color}
            strokeWidth={2}
            strokeOpacity={0.55}
            strokeLinecap="round"
            className="skydive-sketch-stroke"
            style={{ '--skydive-sketch-len': approxLen } as React.CSSProperties}
          />
        </svg>
        {labelBadge}
      </div>
    );
  }

  // 3. Soft translucent vignette spotlight focus mask with Liquid Glass target cutout
  if (shape === 'spotlight') {
    const pad = 6;
    const cutX = Math.max(0, x - pad);
    const cutY = Math.max(0, y - pad);
    const cutW = width + pad * 2;
    const cutH = height + pad * 2;
    const maskId = `skydive-spotlight-cutout-${maskUid}`;

    return (
      <>
        <svg
          data-testid="skydive-highlight-spotlight-mask"
          aria-hidden="true"
          className="skydive-spotlight-mask"
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            pointerEvents: 'none',
            zIndex: 9942,
          }}
        >
          <defs>
            <mask id={maskId}>
              <rect x="0" y="0" width="100%" height="100%" fill="#FFFFFF" />
              <rect x={cutX} y={cutY} width={cutW} height={cutH} rx="12" ry="12" fill="#000000" />
            </mask>
          </defs>
          <rect
            x="0"
            y="0"
            width="100%"
            height="100%"
            fill="rgba(10, 14, 24, 0.44)"
            mask={`url(#${maskId})`}
          />
        </svg>

        <div
          data-testid={`skydive-highlight-${annotation.id}`}
          data-highlight-shape="spotlight"
          className={clsx('skydive-callout-wrap', shouldPulse && 'skydive-highlight-pulse')}
          style={
            {
              position: 'absolute',
              left: `${cutX}px`,
              top: `${cutY}px`,
              width: `${cutW}px`,
              height: `${cutH}px`,
              borderRadius: '12px',
              border: `2px solid ${color}`,
              boxShadow: `0 0 0 1px rgba(255, 255, 255, 0.45) inset, 0 0 24px ${color}66`,
              background: 'transparent',
              '--skydive-hl-color': color,
              pointerEvents: 'none',
              zIndex: 9945,
            } as React.CSSProperties
          }
        >
          {labelBadge}
        </div>
      </>
    );
  }

  // 4. Default 'box' highlight (100% pixel-identical to existing Studio scenes)
  return (
    <div
      data-testid={`skydive-highlight-${annotation.id}`}
      data-highlight-shape="box"
      className={clsx(
        'skydive-callout-wrap',
        shouldPulse && 'skydive-highlight-pulse',
      )}
      style={
        {
          position: 'absolute',
          left: `${x}px`,
          top: `${y}px`,
          width: `${width}px`,
          height: `${height}px`,
          borderRadius: '10px',
          border: `2.5px solid ${color}`,
          background: `${color}1A`,
          '--skydive-hl-color': color,
          pointerEvents: 'none',
          zIndex: 9945,
        } as React.CSSProperties
      }
    >
      {labelBadge}
    </div>
  );
};

export const GuideChecklist: React.FC<{
  annotation: ChecklistAnnotation;
  theme: ResolvedTheme;
  onToggleItem?: (annotationId: string, itemId: string, done: boolean) => void;
  onDismiss?: (id: string) => void;
}> = ({ annotation, theme, onToggleItem, onDismiss }) => {
  const completedCount = annotation.items.filter((i) => i.done).length;
  return (
    <div
      data-testid={`skydive-checklist-${annotation.id}`}
      className="skydive-callout-wrap skydive-animate-enter"
      style={{
        position: 'absolute',
        left: `${annotation.x}px`,
        top: `${annotation.y}px`,
        minWidth: '250px',
        maxWidth: '340px',
        padding: '14px 16px',
        borderRadius: '16px',
        background:
          theme === 'dark' ? SKYDIVE_COLORS.callout.darkBg : SKYDIVE_COLORS.callout.lightBg,
        backdropFilter: 'blur(20px) saturate(170%)',
        WebkitBackdropFilter: 'blur(20px) saturate(170%)',
        border:
          theme === 'dark'
            ? `1px solid ${SKYDIVE_COLORS.callout.darkBorder}`
            : '1px solid rgba(255, 255, 255, 0.72)',
        boxShadow:
          theme === 'dark'
            ? '0 10px 32px rgba(0, 0, 0, 0.44)'
            : SKYDIVE_COLORS.callout.lightShadow,
        color:
          theme === 'dark' ? SKYDIVE_COLORS.callout.darkText : SKYDIVE_COLORS.callout.lightText,
        fontFamily: 'var(--skydive-font-sans)',
        pointerEvents: 'auto',
        zIndex: 9956,
      }}
    >
      {annotation.dismissible && onDismiss && (
        <button
          type="button"
          onClick={() => onDismiss(annotation.id)}
          aria-label="Dismiss checklist"
          className="skydive-dismiss-handle"
          style={{
            position: 'absolute',
            top: -9,
            left: -9,
            width: 24,
            height: 24,
            borderRadius: '50%',
            border: '1px solid rgba(255, 255, 255, 0.24)',
            background: 'rgba(24, 26, 32, 0.9)',
            color: '#FFFFFF',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
          }}
        >
          <X size={13} aria-hidden="true" />
        </button>
      )}

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          marginBottom: '10px',
        }}
      >
        <div style={{ fontSize: '15px', fontWeight: 620, letterSpacing: '-0.015em' }}>
          {annotation.title}
        </div>
        <span
          style={{
            fontSize: '11.5px',
            fontWeight: 600,
            opacity: 0.68,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {completedCount}/{annotation.items.length}
        </span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
        {annotation.items.map((item) => (
          <label
            key={item.id}
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '9px',
              cursor: onToggleItem ? 'pointer' : 'default',
              fontSize: '14px',
              lineHeight: 1.35,
            }}
          >
            <input
              type="checkbox"
              checked={item.done}
              onChange={(e) => onToggleItem?.(annotation.id, item.id, e.target.checked)}
              style={{
                width: '16px',
                height: '16px',
                marginTop: '2px',
                accentColor: '#10B981',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            />
            <span
              style={{
                textDecoration: item.done ? 'line-through' : 'none',
                opacity: item.done ? 0.56 : 1,
              }}
            >
              {item.text}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
};

export const GuideChartBands: React.FC<{
  bands: readonly ChartBandAnnotation[];
  onDismiss?: (id: string) => void;
}> = ({ bands, onDismiss }) => {
  if (bands.length === 0) return null;
  return (
    <>
      {bands.map((band) => (
        <div
          key={band.id}
          data-testid={`skydive-chart-band-${band.id}`}
          className="skydive-callout-wrap"
          style={{
            position: 'absolute',
            left: `${band.bounds.x}px`,
            top: `${band.bounds.y}px`,
            width: `${band.bounds.width}px`,
            height: `${band.bounds.height}px`,
            pointerEvents: 'none',
            zIndex: 9942,
          }}
        >
          {/* Shaded translucent vertical chart band (tr_05_elevation_bands.png) */}
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: band.color,
              opacity: band.opacity,
              borderLeft: `1px solid ${band.color}`,
              borderRight: `1px solid ${band.color}`,
            }}
          />
          {/* Color-matched label cleanly below the band */}
          <div
            className="skydive-chart-band-label"
            style={{
              position: 'absolute',
              left: '50%',
              top: 'calc(100% + 8px)',
              transform: 'translateX(-50%)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              color: band.color,
              fontFamily: 'var(--skydive-font-sans)',
              fontSize: '14.5px',
              fontWeight: 560,
              letterSpacing: '-0.012em',
              whiteSpace: 'nowrap',
              pointerEvents: 'auto',
            }}
          >
            <span>{band.label}</span>
            {band.sublabel && <span style={{ opacity: 0.78 }}>{band.sublabel}</span>}
            {band.dismissible && onDismiss && (
              <button
                type="button"
                onClick={() => onDismiss(band.id)}
                aria-label={`Dismiss ${band.label}`}
                className="skydive-dismiss-handle"
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: '50%',
                  border: 0,
                  background: 'rgba(20, 22, 26, 0.78)',
                  color: '#FFFFFF',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                <X size={10} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      ))}
    </>
  );
};

// ============================================================================
// 6. Full-Screen Click-Through SkydiveOverlay Layer
// ============================================================================

export interface SkydiveOverlayProps {
  /** Spatial annotations (callouts, arrows, highlights, circles, chart bands, checklists). */
  annotations?: readonly GuideAnnotation[];
  /** Custom AI pointer state. */
  cursor?: CursorState;
  /** Mouse speed preset for cursor glide timing. */
  mouseSpeed?: MouseSpeed;
  /** Active click ripples. */
  ripples?: readonly ClickRippleEvent[];
  /** Theme ('light' | 'dark' | 'auto' | 'system'). */
  theme?: SkydiveThemeInput;
  /** Optional perimeter screen-edge aura — OFF by default for authentic Skydive fidelity. */
  showPerimeterAura?: boolean;
  /** HUD state for coloring optional perimeter aura when enabled. */
  hudState?: HudVisualState;
  /** Control mode for coloring optional perimeter aura when enabled. */
  controlMode?: ControlMode;
  /** Optional Set-of-Mark debug accessibility badges. */
  debugElements?: readonly AccessibilityElement[];
  /** Optional on-device privacy blackout zones currently masked locally. */
  redactedZones?: readonly Rect[];
  /** Optional default accent color for Guide Mode callout cards (`null` = Default Glass). */
  defaultCalloutColor?: string | null;
  /** Position container mode: 'fixed' (viewport overlay) or 'absolute' (sandbox frame). */
  positioning?: 'fixed' | 'absolute';
  /** Dismiss annotation callback (triggered by hover X handle). */
  onDismissAnnotation?: (id: string) => void;
  /** Interactive checklist item toggle callback. */
  onToggleChecklistItem?: (annotationId: string, itemId: string, done: boolean) => void;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Full-Screen Click-Through Spatial Overlay (`pointer-events: none` root).
 * Renders custom AI Cursor, #216EE9/#83C7FF Click Ripples, Streaming Visual-First Guide Callouts,
 * Rounded Open-Chevron Vector Arrows, Highlights, Circles, Chart Bands, Interactive Checklists,
 * optional Set-of-Mark debug tags, Blackout Zone lock shields, and opt-in Perimeter Aura.
 */
export const SkydiveOverlay: React.FC<SkydiveOverlayProps> = ({
  annotations = [],
  cursor,
  mouseSpeed = 'balanced',
  ripples = [],
  theme = 'system',
  showPerimeterAura = false,
  hudState = 'expanded-idle',
  controlMode = 'auto',
  debugElements = [],
  redactedZones = [],
  defaultCalloutColor = null,
  positioning = 'fixed',
  onDismissAnnotation,
  onToggleChecklistItem,
  className,
  style,
}) => {
  const resolvedTheme = useResolvedTheme(theme);
  const svgUid = useId().replace(/:/g, '');

  const callouts = useMemo(
    () => annotations.filter((a): a is CalloutAnnotation => a.kind === 'callout'),
    [annotations],
  );
  const arrows = useMemo(
    () => annotations.filter((a): a is ArrowAnnotation => a.kind === 'arrow'),
    [annotations],
  );
  const highlights = useMemo(
    () => annotations.filter((a): a is HighlightAnnotation => a.kind === 'highlight'),
    [annotations],
  );
  const circles = useMemo(
    () => annotations.filter((a): a is CircleAnnotation => a.kind === 'circle'),
    [annotations],
  );
  const chartBands = useMemo(
    () => annotations.filter((a): a is ChartBandAnnotation => a.kind === 'chart_band'),
    [annotations],
  );
  const checklists = useMemo(
    () => annotations.filter((a): a is ChecklistAnnotation => a.kind === 'checklist'),
    [annotations],
  );

  // Compute subtle perimeter aura color only when user explicitly enabled it
  const auraColor = useMemo(() => {
    if (hudState === 'paused-takeover' || hudState === 'confirming') {
      return SKYDIVE_COLORS.perimeterAura.pausedOrConfirm;
    }
    if (controlMode === 'guide') {
      return SKYDIVE_COLORS.perimeterAura.guiding;
    }
    if (hudState === 'expanded-acting' || hudState === 'compact-acting') {
      return SKYDIVE_COLORS.perimeterAura.actingStart;
    }
    return SKYDIVE_COLORS.perimeterAura.listening;
  }, [controlMode, hudState]);

  return (
    <div
      data-skydive-theme={resolvedTheme}
      data-testid="skydive-overlay-root"
      className={clsx('skydive-root skydive-overlay-layer', className)}
      style={{
        position: positioning,
        inset: 0,
        pointerEvents: 'none',
        overflow: 'hidden',
        zIndex: 9940,
        ...style,
      }}
    >
      {/* Optional Perimeter Screen-Edge Aura (OFF by default per #13) */}
      {showPerimeterAura && (
        <div
          data-testid="skydive-perimeter-aura"
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            boxShadow: `inset 0 0 0 2px ${auraColor}99, inset 0 0 28px ${auraColor}44`,
            transition: 'box-shadow 280ms ease',
            zIndex: 9941,
          }}
        />
      )}

      {/* On-Device Blackout Zone Redaction Indicators */}
      {redactedZones.map((zone, idx) => (
        <div
          key={`blackout-${idx}`}
          data-testid={`skydive-blackout-zone-${idx}`}
          style={{
            position: 'absolute',
            left: `${zone.x}px`,
            top: `${zone.y}px`,
            width: `${zone.width}px`,
            height: `${zone.height}px`,
            borderRadius: '10px',
            border: '1.5px dashed rgba(245, 158, 11, 0.72)',
            background: 'rgba(12, 14, 18, 0.24)',
            pointerEvents: 'none',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'flex-end',
            padding: '8px',
            zIndex: 9943,
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: '3px 9px',
              borderRadius: '999px',
              background: 'rgba(18, 20, 26, 0.92)',
              color: '#FBBF24',
              border: '1px solid rgba(245, 158, 11, 0.45)',
              fontFamily: 'var(--skydive-font-sans)',
              fontSize: '11px',
              fontWeight: 650,
              letterSpacing: '0.04em',
            }}
          >
            <Lock size={11} aria-hidden="true" />
            REDACTED LOCALLY
          </span>
        </div>
      ))}

      {/* Optional Set-of-Mark Debug Badges */}
      {debugElements.map((el) => (
        <div
          key={`som-${el.id}`}
          data-testid={`skydive-som-badge-${el.id}`}
          style={{
            position: 'absolute',
            left: `${el.bounds.x}px`,
            top: `${el.bounds.y}px`,
            width: `${el.bounds.width}px`,
            height: `${el.bounds.height}px`,
            border: '1px solid rgba(56, 189, 248, 0.65)',
            borderRadius: '4px',
            pointerEvents: 'none',
            zIndex: 9944,
          }}
        >
          <span
            style={{
              position: 'absolute',
              top: -14,
              left: -2,
              padding: '1px 5px',
              borderRadius: '4px',
              background: '#0284C7',
              color: '#FFFFFF',
              fontFamily: 'var(--skydive-font-mono)',
              fontSize: '10px',
              fontWeight: 700,
              lineHeight: 1.2,
            }}
          >
            #{el.id}
          </span>
        </div>
      ))}

      {/* Chart Bands (tr_05_elevation_bands.png) */}
      <GuideChartBands bands={chartBands} onDismiss={onDismissAnnotation} />

      {/* Region Highlights */}
      {highlights.map((hl) => (
        <GuideHighlight key={hl.id} annotation={hl} onDismiss={onDismissAnnotation} />
      ))}

      {/* Full-Screen Vector SVG Layer: Standalone Arrows + Callout Paired Arrows + Circles */}
      {(arrows.length > 0 || circles.length > 0 || callouts.some((c) => c.arrowTo)) && (
        <svg
          id={`skydive-vector-layer-${svgUid}`}
          width="100%"
          height="100%"
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            overflow: 'visible',
            pointerEvents: 'none',
            zIndex: 9950,
          }}
        >
          {/* Standalone Vector Arrows */}
          {arrows.map((arr) => (
            <GuideArrow
              key={arr.id}
              id={arr.id}
              from={arr.from}
              to={arr.to}
              color={arr.color ?? SKYDIVE_COLORS.callout.arrowDefaultLight}
              strokeWidth={arr.strokeWidth}
            />
          ))}

          {/* Callout-attached Arrows (compute clean origin point near callout edge toward arrowTo) */}
          {callouts.map((c) => {
            if (!c.arrowTo) return null;
            const target = c.arrowTo;
            const origin: Point = {
              x: target.x < c.x ? c.x - 10 : c.x + 140,
              y: c.y + 30,
            };
            return (
              <GuideArrow
                key={`callout-arrow-${c.id}`}
                id={`callout-${c.id}`}
                from={origin}
                to={target}
                color={c.bgColor ?? defaultCalloutColor ?? SKYDIVE_COLORS.callout.arrowDefaultLight}
                strokeWidth={4.5}
              />
            );
          })}

          {/* Hand-drawn-feel Elliptical Circles */}
          {circles.map((circle) => (
            <ellipse
              key={circle.id}
              data-testid={`skydive-circle-${circle.id}`}
              cx={circle.cx}
              cy={circle.cy}
              rx={circle.rx}
              ry={circle.ry}
              fill="none"
              stroke={circle.color ?? '#33C557'}
              strokeWidth={4}
              strokeLinecap="round"
              style={{ filter: `drop-shadow(${SKYDIVE_COLORS.callout.arrowShadow})` }}
            />
          ))}
        </svg>
      )}

      {/* Streaming Callout Cards */}
      {callouts.map((callout) => (
        <GuideCalloutCard
          key={callout.id}
          annotation={callout}
          theme={resolvedTheme}
          defaultCalloutColor={defaultCalloutColor}
          onDismiss={onDismissAnnotation}
        />
      ))}

      {/* Interactive Checklists */}
      {checklists.map((list) => (
        <GuideChecklist
          key={list.id}
          annotation={list}
          theme={resolvedTheme}
          onToggleItem={onToggleChecklistItem}
          onDismiss={onDismissAnnotation}
        />
      ))}

      {/* Click Ripples */}
      <ClickRippleLayer ripples={ripples} theme={resolvedTheme} />

      {/* Custom Rounded-Triangle AI Cursor */}
      {cursor && <AiCursor cursor={cursor} mouseSpeed={mouseSpeed} />}
    </div>
  );
};
