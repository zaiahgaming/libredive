import React, { useId } from 'react';
import clsx from 'clsx';
import {
  SKYDIVE_COLORS,
  SKYDIVE_DIMENSIONS,
  SKYDIVE_MORPH_SHAPES,
  SKYDIVE_SVG,
} from '@libredive/shared';

/** Exact inner rounded-pointer path inside the 107 108 809 809 cloud coordinate space. */
const ORB_INNER_POINTER_PATH =
  'M376.9266 449.1719A61.7136 61.7136 0 0 1 456.2294 372.9819L628.8486 432.9067A61.7136 61.7136 0 0 1 628.9554 549.4705L581.6157 566.0018Q568.2635 570.6644 564.6983 584.3506L552.0582 632.8744A61.7136 61.7136 0 0 1 433.2738 635.2071Z';

export type SkydiveOrbVariant = 'glow' | 'frosted' | 'monochrome';
export type SkydiveOrbActivity = 'idle' | 'listening' | 'thinking' | 'acting';

export interface SkydiveOrbProps {
  /** Logical diameter in px. Official compact orb is 48px. */
  size?: number;
  /** Visual material: glowing cyan/cobalt orb, frosted pearl cloud bud, or monochrome mark. */
  variant?: SkydiveOrbVariant;
  /** Current activity state controlling internal fluid drift speed & subtle breathing. */
  activity?: SkydiveOrbActivity;
  /** Live normalized audio energy [0..1] for subtle scale/glow responsiveness. */
  audioLevel?: number;
  /** Show center rounded pointer cutout (true for compact orb, false for plain budding cloud). */
  showPointer?: boolean;
  /** Optional click handler (e.g. clicking orb expands compact pill). */
  onClick?: () => void;
  /** Accessible label when interactive or standalone image. */
  ariaLabel?: string;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Signature 48px 6-Lobed Glowing Skydive Cloud Orb (`viewBox="107 108 809 809"`).
 * Matches official 4K frames (`tr_01_notch_listening.png`, `pr_02_dark_compact_status.png`,
 * `ps_03_acting_cloud_bar.png`) with incandescent cyan->cobalt gradients, animated internal
 * `#C9F3FF` & `#527CCA` fluid pools, specular rim, and exact rounded pointer cutout.
 */
export const SkydiveOrb: React.FC<SkydiveOrbProps> = ({
  size = SKYDIVE_DIMENSIONS.compactOrb.diameterPx,
  variant = 'glow',
  activity = 'listening',
  audioLevel = 0,
  showPointer = true,
  onClick,
  ariaLabel = 'LibreDive Skydive orb',
  className,
  style,
}) => {
  const uid = useId().replace(/:/g, '');
  const clipId = `skydive-orb-clip-${uid}`;
  const bodyGradId = `skydive-orb-body-${uid}`;
  const coreGradId = `skydive-orb-core-${uid}`;
  const rimGradId = `skydive-orb-rim-${uid}`;
  const ptrGradId = `skydive-orb-ptr-${uid}`;
  const pool0GradId = `skydive-orb-pool0-${uid}`;
  const pool1GradId = `skydive-orb-pool1-${uid}`;
  const blurFilterId = `skydive-orb-blur-${uid}`;
  const rimHaloFilterId = `skydive-orb-rimhalo-${uid}`;

  const clampedAudio = Math.max(0, Math.min(1, audioLevel));
  const reactiveScale = 1 + clampedAudio * 0.065;
  const isAnimating = activity !== 'idle';
  const poolDurationFactor = activity === 'acting' || activity === 'thinking' ? 0.72 : 1;

  const svgContent = (
    <svg
      viewBox={SKYDIVE_SVG.cloudOutline.viewBox}
      width={size}
      height={size}
      role={onClick ? undefined : 'img'}
      aria-label={onClick ? undefined : ariaLabel}
      aria-hidden={onClick ? true : undefined}
      className={clsx(
        'skydive-orb-svg',
        isAnimating && variant !== 'monochrome' && 'skydive-orb-breathe',
      )}
      style={{
        display: 'block',
        overflow: 'visible',
        transform: clampedAudio > 0.04 ? `scale(${reactiveScale.toFixed(3)})` : undefined,
        transition: 'transform 110ms ease-out',
        filter:
          variant === 'glow'
            ? 'drop-shadow(0 3px 10px rgba(24, 54, 88, 0.24)) drop-shadow(0 0 12px rgba(110, 218, 255, 0.34))'
            : variant === 'frosted'
              ? 'drop-shadow(0 3px 8px rgba(18, 62, 128, 0.24))'
              : undefined,
      }}
    >
      <defs>
        <clipPath id={clipId}>
          <path d={SKYDIVE_SVG.cloudOutline.path} />
        </clipPath>

        {/* Primary glowing cyan -> sky -> deep cobalt cloud body */}
        {variant === 'glow' ? (
          <>
            <radialGradient id={bodyGradId} cx="62%" cy="24%" r="76%" fx="64%" fy="20%">
              <stop offset="0%" stopColor={SKYDIVE_COLORS.cloudOrb.glowBody.topCyan} />
              <stop offset="34%" stopColor={SKYDIVE_COLORS.cloudOrb.glowBody.midSky} />
              <stop offset="66%" stopColor={SKYDIVE_COLORS.cloudOrb.glowBody.coreBlue} />
              <stop offset="88%" stopColor={SKYDIVE_COLORS.cloudOrb.glowBody.deepCobalt} />
              <stop offset="100%" stopColor={SKYDIVE_COLORS.cloudOrb.glowBody.midnightCore} />
            </radialGradient>
            <radialGradient id={coreGradId} cx="46%" cy="82%" r="58%">
              <stop offset="0%" stopColor={SKYDIVE_COLORS.cloudOrb.glowBody.midnightCore} stopOpacity="0.65" />
              <stop offset="52%" stopColor={SKYDIVE_COLORS.cloudOrb.glowBody.deepCobalt} stopOpacity="0.32" />
              <stop offset="100%" stopColor={SKYDIVE_COLORS.cloudOrb.glowBody.topCyan} stopOpacity="0" />
            </radialGradient>
            <linearGradient id={rimGradId} x1="18%" y1="10%" x2="82%" y2="92%">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.86" />
              <stop offset="38%" stopColor={SKYDIVE_COLORS.cloudOrb.outerFringe[1]} stopOpacity="0.72" />
              <stop offset="72%" stopColor={SKYDIVE_COLORS.cloudOrb.outerFringe[0]} stopOpacity="0.66" />
              <stop offset="100%" stopColor="#E6F7FF" stopOpacity="0.78" />
            </linearGradient>
            <linearGradient id={ptrGradId} x1="20%" y1="15%" x2="85%" y2="85%">
              <stop offset="0%" stopColor={SKYDIVE_COLORS.cloudOrb.pointerDark[0]} />
              <stop offset="100%" stopColor={SKYDIVE_COLORS.cloudOrb.pointerDark[1]} />
            </linearGradient>
          </>
        ) : (
          <>
            {/* Frosted translucent pearl cloud (crisp 6-lobed cloud bud matching ps_03) */}
            <linearGradient id={bodyGradId} x1="50%" y1="8%" x2="50%" y2="96%">
              <stop offset="0%" stopColor="#E4F7FF" stopOpacity="0.92" />
              <stop offset="46%" stopColor="#AEDDFB" stopOpacity="0.88" />
              <stop offset="84%" stopColor="#8CC6F4" stopOpacity="0.9" />
              <stop offset="100%" stopColor="#7BB4EA" stopOpacity="0.94" />
            </linearGradient>
            <radialGradient id={coreGradId} cx="50%" cy="22%" r="62%">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.58" />
              <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
            </radialGradient>
            <linearGradient id={rimGradId} x1="20%" y1="6%" x2="80%" y2="94%">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.96" />
              <stop offset="52%" stopColor="#B8E2FF" stopOpacity="0.86" />
              <stop offset="100%" stopColor="#3B82D8" stopOpacity="0.85" />
            </linearGradient>
            <linearGradient id={ptrGradId} x1="20%" y1="15%" x2="85%" y2="85%">
              <stop offset="0%" stopColor={SKYDIVE_COLORS.cloudOrb.pointerFrosted[0]} />
              <stop offset="100%" stopColor={SKYDIVE_COLORS.cloudOrb.pointerFrosted[1]} />
            </linearGradient>
          </>
        )}

        {/* Internal drifting fluid pool gradients (#C9F3FF & #527CCA) */}
        <radialGradient id={pool0GradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={SKYDIVE_COLORS.cloudOrb.coolPool} stopOpacity="0.92" />
          <stop offset="55%" stopColor={SKYDIVE_COLORS.cloudOrb.coolPool} stopOpacity="0.42" />
          <stop offset="100%" stopColor={SKYDIVE_COLORS.cloudOrb.coolPool} stopOpacity="0" />
        </radialGradient>

        <radialGradient id={pool1GradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={SKYDIVE_COLORS.cloudOrb.deepPool} stopOpacity="0.88" />
          <stop offset="58%" stopColor={SKYDIVE_COLORS.cloudOrb.deepPool} stopOpacity="0.34" />
          <stop offset="100%" stopColor={SKYDIVE_COLORS.cloudOrb.deepPool} stopOpacity="0" />
        </radialGradient>

        <filter id={blurFilterId} x="-25%" y="-25%" width="150%" height="150%">
          <feGaussianBlur stdDeviation="24" />
        </filter>

        {/* Feathered translucent glass bezel for authentic 4K ms_01 orb glow */}
        <filter id={rimHaloFilterId} x="-24%" y="-24%" width="148%" height="148%">
          <feGaussianBlur stdDeviation="9" />
        </filter>
      </defs>

      {variant === 'monochrome' ? (
        <path
          d={showPointer ? SKYDIVE_SVG.cloudCursorMonochrome.path : SKYDIVE_SVG.cloudOutline.path}
          fill="currentColor"
          fillRule="evenodd"
        />
      ) : (
        <>
          {/* Wide feathered translucent ice-white outer glass bezel */}
          <path
            d={SKYDIVE_SVG.cloudOutline.path}
            fill="none"
            stroke={variant === 'glow' ? '#E8F6FF' : '#2E79D6'}
            strokeWidth={variant === 'glow' ? 48 : 22}
            strokeOpacity={variant === 'glow' ? 0.56 : 0.45}
            filter={variant === 'glow' ? `url(#${rimHaloFilterId})` : undefined}
          />

          {/* Main 6-lobed cloud body + clipped internal fluid pools */}
          <g clipPath={`url(#${clipId})`}>
            <path d={SKYDIVE_SVG.cloudOutline.path} fill={`url(#${bodyGradId})`} />
            <path d={SKYDIVE_SVG.cloudOutline.path} fill={`url(#${coreGradId})`} />

            {/* Drifting internal cool cyan light pool (#C9F3FF) */}
            <ellipse
              cx="455"
              cy="345"
              rx="235"
              ry="195"
              fill={`url(#${pool0GradId})`}
              filter={`url(#${blurFilterId})`}
              className="skydive-orb-pool-0"
              style={{
                animationDuration: `${Math.round(4500 * poolDurationFactor)}ms`,
              }}
            />

            {/* Counter-drifting deep cobalt light pool (#527CCA) */}
            <ellipse
              cx="565"
              cy="655"
              rx="245"
              ry="205"
              fill={`url(#${pool1GradId})`}
              filter={`url(#${blurFilterId})`}
              className="skydive-orb-pool-1"
              style={{
                animationDuration: `${Math.round(5100 * poolDurationFactor)}ms`,
              }}
            />

            {/* Broad diffused top specular sheen (no sharp white glare dot) */}
            <ellipse
              cx="485"
              cy="260"
              rx="270"
              ry="140"
              fill="#FFFFFF"
              fillOpacity={variant === 'glow' ? 0.1 : 0.52}
              filter={`url(#${blurFilterId})`}
            />
          </g>

          {/* Subtle luminous inner-edge rim highlight (refractive, not sticker-outlined) */}
          <path
            d={SKYDIVE_SVG.cloudOutline.path}
            fill="none"
            stroke={`url(#${rimGradId})`}
            strokeWidth={variant === 'glow' ? 8 : 16}
            strokeOpacity={variant === 'glow' ? 0.42 : 0.92}
          />

          {/* Center rounded triangular pointer cutout */}
          {showPointer && (
            <path
              d={ORB_INNER_POINTER_PATH}
              fill={`url(#${ptrGradId})`}
              stroke="rgba(255,255,255,0.22)"
              strokeWidth="8"
            />
          )}
        </>
      )}
    </svg>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={ariaLabel}
        className={clsx('skydive-orb-button', className)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: size,
          height: size,
          padding: 0,
          border: 0,
          background: 'transparent',
          cursor: 'pointer',
          borderRadius: '50%',
          ...style,
        }}
      >
        {svgContent}
      </button>
    );
  }

  return (
    <span
      className={clsx('skydive-orb-wrap', className)}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: size,
        height: size,
        ...style,
      }}
    >
      {svgContent}
    </span>
  );
};

/**
 * Monochrome Skydive 6-lobed cloud + pointer launcher glyph (`viewBox="107 108 809 809"`).
 */
export const SkydiveGlyph: React.FC<{
  size?: number;
  className?: string;
  ariaLabel?: string;
}> = ({ size = 20, className, ariaLabel }) => (
  <svg
    viewBox={SKYDIVE_SVG.cloudCursorMonochrome.viewBox}
    width={size}
    height={size}
    className={className}
    role={ariaLabel ? 'img' : undefined}
    aria-label={ariaLabel}
    aria-hidden={ariaLabel ? undefined : true}
  >
    <path fill="currentColor" fillRule="evenodd" d={SKYDIVE_SVG.cloudCursorMonochrome.path} />
  </svg>
);

/**
 * macOS Dock Squircle App Icon matching official 4K `official_macos_dock_hover.png`.
 */
export const SkydiveDockIcon: React.FC<{ size?: number; className?: string }> = ({
  size = 48,
  className,
}) => (
  <span
    className={className}
    style={{
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: size,
      height: size,
      borderRadius: `${Math.round(size * 0.225)}px`,
      background: `linear-gradient(180deg, ${SKYDIVE_COLORS.cloudOrb.squircleBackdrop[0]} 0%, ${SKYDIVE_COLORS.cloudOrb.squircleBackdrop[1]} 100%)`,
      boxShadow: '0 4px 12px rgba(15, 25, 45, 0.22), inset 0 1px 0 rgba(255,255,255,0.9)',
    }}
  >
    <SkydiveOrb size={Math.round(size * 0.78)} variant="glow" activity="idle" />
  </span>
);

export interface SkydiveMorphLensProps {
  /** Morph direction: expanded bar -> compact orb or orb -> expanded bar. */
  direction: 'to-orb' | 'to-bar';
  /** Theme surface tint. */
  theme?: 'light' | 'dark';
  /** Whether voice blue-glass tint is active. */
  voiceActive?: boolean;
  /** Logical width of the morph SVG container (default 360px, height scaled proportionally). */
  width?: number;
  className?: string;
}

/**
 * Exact 4-Stage 96-Point Liquid-Glass Path Morph (`long -> narrow -> bud -> flower`)
 * using the verbatim SVG geometry from `learn_skydive_official.css` & `SKYDIVE_MORPH_SHAPES`.
 */
export const SkydiveMorphLens: React.FC<SkydiveMorphLensProps> = ({
  direction,
  theme = 'light',
  voiceActive = true,
  width = 360,
  className,
}) => {
  const uid = useId().replace(/:/g, '');
  const fillGradId = `skydive-morph-fill-${uid}`;
  const rimGradId = `skydive-morph-rim-${uid}`;
  const height = Math.round((width * 252) / 600);

  const stops =
    theme === 'dark'
      ? voiceActive
        ? SKYDIVE_COLORS.liquidGlass.darkVoice.svgFallbackStops
        : SKYDIVE_COLORS.liquidGlass.darkIdle.svgFallbackStops
      : voiceActive
        ? SKYDIVE_COLORS.liquidGlass.lightVoice.svgFallbackStops
        : SKYDIVE_COLORS.liquidGlass.lightIdle.svgFallbackStops;

  const initialPath =
    direction === 'to-orb' ? SKYDIVE_MORPH_SHAPES.long : SKYDIVE_MORPH_SHAPES.flower;

  return (
    <svg
      viewBox={SKYDIVE_MORPH_SHAPES.viewBox}
      width={width}
      height={height}
      aria-hidden="true"
      className={clsx('skydive-morph-lens', className)}
      style={{
        display: 'block',
        overflow: 'visible',
        filter: 'drop-shadow(0 8px 24px rgba(32, 48, 72, 0.22))',
      }}
    >
      <defs>
        <linearGradient id={fillGradId} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor={stops[0]} stopOpacity="0.86" />
          <stop offset="35%" stopColor={stops[1]} stopOpacity="0.88" />
          <stop offset="78%" stopColor={stops[2]} stopOpacity="0.9" />
          <stop offset="100%" stopColor={stops[3]} stopOpacity="0.92" />
        </linearGradient>
        <linearGradient id={rimGradId} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop
            offset="0%"
            stopColor={theme === 'dark' && voiceActive ? '#4AA8FF' : '#EBFEFF'}
            stopOpacity="0.95"
          />
          <stop offset="50%" stopColor="#99B6D5" stopOpacity="0.6" />
          <stop offset="100%" stopColor="#D4DEEE" stopOpacity="0.88" />
        </linearGradient>
      </defs>
      <path
        d={initialPath}
        fill={`url(#${fillGradId})`}
        stroke={`url(#${rimGradId})`}
        strokeWidth="3.2"
        className={
          direction === 'to-orb' ? 'skydive-morph-path--to-orb' : 'skydive-morph-path--to-bar'
        }
      />
    </svg>
  );
};
