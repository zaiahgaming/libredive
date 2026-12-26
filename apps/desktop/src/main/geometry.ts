import type {
  HudAnchorPosition,
  HudVisualState,
  OverlayState,
  PlatformKind,
  Rect,
} from '@libredive/shared';
import { SKYDIVE_DIMENSIONS } from '@libredive/shared';

export interface DisplayLike {
  bounds: Rect;
  workArea: Rect;
  scaleFactor?: number;
}

export interface WindowSize {
  width: number;
  height: number;
}

/**
 * Outer transparent window margins around visual chrome so Liquid Glass drop shadows
 * and glow halos are never clipped by the BrowserWindow viewport.
 */
export const PILL_SHADOW_PADDING = {
  horizontalPx: 24,
  topPx: 14,
  bottomPx: 22,
} as const;

/**
 * Canonical PillWindow viewport sizes (including shadow padding) matching
 * exact Skydive UI proportions:
 * - Compact Orb + Status Pill: 48px orb overlapping 32px pill (up to 280px) + full drop shadow
 * - Expanded Idle Bar: 320x48px bar
 * - Expanded Typing / Voice / Sub-Pill: up to 600x120px bar + hanging sub-pill / reply bubble
 * - Expanded Acting / Reply Bubble: up to 600x148px bar + hanging sub-pill + 19px reply bubble
 * - Settings Modal: 740x580px Liquid Glass Settings sheet
 */
export const PILL_WINDOW_PRESETS = {
  compact: {
    width: 328,
    height: 112,
  },
  idle: {
    width: SKYDIVE_DIMENSIONS.expandedBar.defaultWidthPx + PILL_SHADOW_PADDING.horizontalPx * 2,
    height: SKYDIVE_DIMENSIONS.expandedBar.heightPx + PILL_SHADOW_PADDING.topPx + PILL_SHADOW_PADDING.bottomPx,
  },
  typing: {
    width: SKYDIVE_DIMENSIONS.expandedBar.maxWidthPx + PILL_SHADOW_PADDING.horizontalPx * 2,
    height: 120 + PILL_SHADOW_PADDING.topPx + PILL_SHADOW_PADDING.bottomPx,
  },
  acting: {
    width: SKYDIVE_DIMENSIONS.expandedBar.maxWidthPx + PILL_SHADOW_PADDING.horizontalPx * 2,
    height: 148 + PILL_SHADOW_PADDING.topPx + PILL_SHADOW_PADDING.bottomPx,
  },
  settings: {
    width: 740 + PILL_SHADOW_PADDING.horizontalPx * 2,
    height: 580 + PILL_SHADOW_PADDING.topPx + PILL_SHADOW_PADDING.bottomPx,
  },
  onboarding: {
    width: 700 + PILL_SHADOW_PADDING.horizontalPx * 2,
    height: 600 + PILL_SHADOW_PADDING.topPx + PILL_SHADOW_PADDING.bottomPx,
  },
  timeline: {
    width: 480 + PILL_SHADOW_PADDING.horizontalPx * 2,
    height: 600 + PILL_SHADOW_PADDING.topPx + PILL_SHADOW_PADDING.bottomPx,
  },
  shortcuts: {
    width: 600 + PILL_SHADOW_PADDING.horizontalPx * 2,
    height: 540 + PILL_SHADOW_PADDING.topPx + PILL_SHADOW_PADDING.bottomPx,
  },
} as const satisfies Record<string, WindowSize>;

export const PILL_SIZE_LIMITS = {
  minWidth: 180,
  minHeight: 56,
  maxWidth: 920,
  maxHeight: 740,
  edgeMarginPx: 16,
  defaultTopOffsetPx: 14,
} as const;

export const CONFIRM_WINDOW_SHADOW_PADDING_PX = 20;

export function getTopEdgeOffsetPx(platform: PlatformKind | NodeJS.Platform = process.platform): number {
  if (platform === 'darwin') {
    return SKYDIVE_DIMENSIONS.expandedBar.topOffsetMacPx;
  }
  if (platform === 'win32' || platform === 'linux') {
    return SKYDIVE_DIMENSIONS.expandedBar.topOffsetWinLinuxPx;
  }
  return PILL_SIZE_LIMITS.defaultTopOffsetPx;
}

/**
 * Computes the exact full-screen display-spanning rectangle for OverlayWindow.
 */
export function computeOverlayBounds(displayBounds: Rect): Rect {
  return {
    x: Math.round(displayBounds.x),
    y: Math.round(displayBounds.y),
    width: Math.max(1, Math.round(displayBounds.width)),
    height: Math.max(1, Math.round(displayBounds.height)),
  };
}

/**
 * Computes the union bounding box across all connected displays when spanning multi-monitor desktops.
 */
export function computeAllDisplaysUnionBounds(displays: DisplayLike[]): Rect {
  if (displays.length === 0) {
    return { x: 0, y: 0, width: 1280, height: 800 };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const display of displays) {
    minX = Math.min(minX, display.bounds.x);
    minY = Math.min(minY, display.bounds.y);
    maxX = Math.max(maxX, display.bounds.x + display.bounds.width);
    maxY = Math.max(maxY, display.bounds.y + display.bounds.height);
  }

  return {
    x: Math.round(minX),
    y: Math.round(minY),
    width: Math.max(1, Math.round(maxX - minX)),
    height: Math.max(1, Math.round(maxY - minY)),
  };
}

/**
 * Clamps a requested PillWindow size safely to the target display work area.
 */
export function clampPillSize(requested: WindowSize, workArea: Rect): WindowSize {
  const maxWidth = Math.max(
    PILL_SIZE_LIMITS.minWidth,
    Math.min(PILL_SIZE_LIMITS.maxWidth, Math.floor(workArea.width - PILL_SIZE_LIMITS.edgeMarginPx * 2)),
  );
  const maxHeight = Math.max(
    PILL_SIZE_LIMITS.minHeight,
    Math.min(PILL_SIZE_LIMITS.maxHeight, Math.floor(workArea.height - PILL_SIZE_LIMITS.edgeMarginPx * 2)),
  );

  return {
    width: Math.max(PILL_SIZE_LIMITS.minWidth, Math.min(maxWidth, Math.round(requested.width))),
    height: Math.max(PILL_SIZE_LIMITS.minHeight, Math.min(maxHeight, Math.round(requested.height))),
  };
}

/**
 * Selects the canonical PillWindow dimensions for a given HUD visual state.
 */
export function getPillPresetSizeForState(
  hudState: HudVisualState,
  settingsOpen: boolean,
  hasSubPillOrReply = false,
): WindowSize {
  if (settingsOpen) {
    return { ...PILL_WINDOW_PRESETS.settings };
  }

  switch (hudState) {
    case 'compact-listening':
    case 'compact-acting':
    case 'morphing-to-compact':
      return { ...PILL_WINDOW_PRESETS.compact };
    case 'expanded-typing':
    case 'expanded-submitting':
    case 'expanded-voice':
      return { ...PILL_WINDOW_PRESETS.typing };
    case 'expanded-acting':
    case 'paused-takeover':
    case 'confirming':
      return { ...PILL_WINDOW_PRESETS.acting };
    case 'expanded-idle':
    case 'morphing-to-expanded':
    case 'hidden':
    default:
      return hasSubPillOrReply
        ? { ...PILL_WINDOW_PRESETS.typing }
        : { ...PILL_WINDOW_PRESETS.idle };
  }
}

/**
 * Computes exact screen bounds for PillWindow anchored to top-left, top-center, or top-right.
 * Always floats along the top edge (NEVER bottom-center) per verified Skydive layout spec.
 */
export function computePillBounds(
  workArea: Rect,
  requestedSize: WindowSize,
  anchor: HudAnchorPosition = 'top-center',
  options?: {
    platform?: PlatformKind | NodeJS.Platform;
    topOffsetPx?: number;
    edgeMarginPx?: number;
  },
): Rect {
  const size = clampPillSize(requestedSize, workArea);
  const topOffset =
    options?.topOffsetPx ??
    (options?.platform !== undefined
      ? getTopEdgeOffsetPx(options.platform)
      : PILL_SIZE_LIMITS.defaultTopOffsetPx);
  const edgeMargin = options?.edgeMarginPx ?? PILL_SIZE_LIMITS.edgeMarginPx;

  // Offset window Y slightly upward by shadow top padding so the visible pill glass edge sits cleanly at topOffset.
  const visualTopY = workArea.y + Math.max(0, topOffset - PILL_SHADOW_PADDING.topPx);

  let rawX: number;
  switch (anchor) {
    case 'top-left':
      rawX = workArea.x + edgeMargin;
      break;
    case 'top-right':
      rawX = workArea.x + workArea.width - size.width - edgeMargin;
      break;
    case 'top-center':
    default:
      rawX = workArea.x + (workArea.width - size.width) / 2;
      break;
  }

  const minX = workArea.x;
  const maxX = Math.max(minX, workArea.x + workArea.width - size.width);
  const minY = workArea.y;
  const maxY = Math.max(minY, workArea.y + workArea.height - size.height);

  return {
    x: Math.round(Math.max(minX, Math.min(maxX, rawX))),
    y: Math.round(Math.max(minY, Math.min(maxY, visualTopY))),
    width: size.width,
    height: size.height,
  };
}

/**
 * Determines which top-edge anchor (`top-left`, `top-center`, `top-right`) a dragged PillWindow
 * should snap to based on its horizontal center position inside `workArea`.
 */
export function snapPillAnchorFromX(centerX: number, workArea: Rect): HudAnchorPosition {
  if (workArea.width <= 0) {
    return 'top-center';
  }
  const normalized = (centerX - workArea.x) / workArea.width;
  if (normalized < 0.28) {
    return 'top-left';
  }
  if (normalized > 0.72) {
    return 'top-right';
  }
  return 'top-center';
}

/**
 * Computes clamped in-flight bounds while the user drags the PillWindow along the top edge.
 */
export function computeDraggedPillBounds(
  startBounds: Rect,
  deltaX: number,
  deltaY: number,
  workArea: Rect,
): Rect {
  const minX = workArea.x + 4;
  const maxX = Math.max(minX, workArea.x + workArea.width - startBounds.width - 4);
  // Keep dragging tethered gracefully near the top edge band so the pill stays a Skydive top HUD.
  const minY = workArea.y;
  const maxY = Math.min(workArea.y + 44, Math.max(minY, workArea.y + workArea.height - startBounds.height));

  return {
    x: Math.round(Math.max(minX, Math.min(maxX, startBounds.x + deltaX))),
    y: Math.round(Math.max(minY, Math.min(maxY, startBounds.y + deltaY * 0.25))),
    width: startBounds.width,
    height: startBounds.height,
  };
}

/**
 * Computes centered screen bounds for the on-demand ConfirmWindow safety modal.
 */
export function computeConfirmWindowBounds(
  workArea: Rect,
  contentWidth: number = Math.max(SKYDIVE_DIMENSIONS.confirmWindow.widthPx, 420),
  contentHeight: number = Math.max(SKYDIVE_DIMENSIONS.confirmWindow.heightPx, 280),
): Rect {
  const width = Math.min(
    Math.max(300, Math.round(contentWidth + CONFIRM_WINDOW_SHADOW_PADDING_PX * 2)),
    Math.max(300, Math.floor(workArea.width - 32)),
  );
  const height = Math.min(
    Math.max(180, Math.round(contentHeight + CONFIRM_WINDOW_SHADOW_PADDING_PX * 2)),
    Math.max(180, Math.floor(workArea.height - 32)),
  );

  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
    width,
    height,
  };
}

export interface WhitelistRectInput {
  pillBounds?: Rect | null;
  pillVisible: boolean;
  confirmBounds?: Rect | null;
  confirmVisible: boolean;
  /** Slight tolerance padding (px) around interactive windows for pointer entry. */
  paddingPx?: number;
}

/**
 * Expands a rectangle outward by `paddingPx` while keeping coordinates non-negative.
 */
export function padRect(rect: Rect, paddingPx: number): Rect {
  const pad = Math.max(0, Math.round(paddingPx));
  const nextX = Math.max(0, Math.round(rect.x - pad));
  const nextY = Math.max(0, Math.round(rect.y - pad));
  const right = Math.round(rect.x + rect.width + pad);
  const bottom = Math.round(rect.y + rect.height + pad);
  return {
    x: nextX,
    y: nextY,
    width: Math.max(0, right - nextX),
    height: Math.max(0, bottom - nextY),
  };
}

/**
 * Builds the active takeover whitelist rect list sent to `@libredive/core` / `DesktopDriver`
 * so moving the mouse into ConfirmWindow (to click Approve/Deny) or PillWindow NEVER triggers
 * physical human takeover (prevents DeskDive #299).
 */
export function computeTakeoverWhitelistRects(input: WhitelistRectInput): Rect[] {
  const paddingPx = input.paddingPx ?? 8;
  const rects: Rect[] = [];

  if (input.pillVisible && input.pillBounds && input.pillBounds.width > 0 && input.pillBounds.height > 0) {
    rects.push(padRect(input.pillBounds, paddingPx));
  }

  if (
    input.confirmVisible &&
    input.confirmBounds &&
    input.confirmBounds.width > 0 &&
    input.confirmBounds.height > 0
  ) {
    rects.push(padRect(input.confirmBounds, paddingPx));
  }

  return rects;
}

/**
 * Determines whether the full-screen click-through OverlayWindow actually has
 * visual elements to render. Keeping OverlayWindow hidden while idle protects
 * non-composited Linux X11 desktops (e.g. Xvfb/minimal WMs without picom) from
 * an opaque white full-screen layer and saves compositor overhead on all OSes.
 */
export function shouldShowOverlayWindow(
  state: Pick<OverlayState, 'annotations' | 'cursor' | 'ripples' | 'hudState' | 'settings'>,
): boolean {
  if (state.annotations.length > 0) return true;
  if (state.cursor.visible) return true;
  if (state.ripples.length > 0) return true;
  if (state.settings.showPerimeterAura && state.hudState !== 'hidden') return true;
  return false;
}

