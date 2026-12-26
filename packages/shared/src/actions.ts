import { z } from 'zod';

// ============================================================================
// Geometry & Coordinate Space Primitives
// ============================================================================

export const PointSchema = z.object({
  x: z.number(),
  y: z.number(),
});
export type Point = z.infer<typeof PointSchema>;

export const RectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});
export type Rect = z.infer<typeof RectSchema>;

export const ScreenDimensionsSchema = z.object({
  logicalWidth: z.number().positive(),
  logicalHeight: z.number().positive(),
  physicalWidth: z.number().positive().optional(),
  physicalHeight: z.number().positive().optional(),
  dpiScale: z.number().positive().default(1),
});
export type ScreenDimensions = z.infer<typeof ScreenDimensionsSchema>;

export const CoordinateSpaceSchema = z.enum([
  'screenshot-pixels',
  'normalized-1000',
  'normalized-1',
  'som-element-id',
  'none',
]);
export type CoordinateSpace = z.infer<typeof CoordinateSpaceSchema>;

export const ModifierKeySchema = z.enum(['shift', 'ctrl', 'alt', 'super']);
export type ModifierKey = z.infer<typeof ModifierKeySchema>;

export const MouseButtonSchema = z.enum(['left', 'right', 'middle']);
export type MouseButton = z.infer<typeof MouseButtonSchema>;

export const ScrollDirectionSchema = z.enum(['up', 'down', 'left', 'right']);
export type ScrollDirection = z.infer<typeof ScrollDirectionSchema>;

// ============================================================================
// Unified Accessibility / Set-of-Mark Element Representation
// ============================================================================

export const AccessibilityElementSchema = z.object({
  /** Sequential Set-of-Mark index [1..N]. */
  id: z.number().int().positive(),
  /** Semantic role: button, textfield, link, menuitem, checkbox, tab, password, etc. */
  role: z.string(),
  /** Accessible label or title. */
  name: z.string(),
  /** Current value (MUST be redacted if isSensitive === true). */
  value: z.string().optional(),
  /** Bounding rectangle in logical OS screen pixels. */
  bounds: RectSchema,
  enabled: z.boolean().default(true),
  focused: z.boolean().optional(),
  /** Supported direct AX/UIA/AT-SPI semantic actions (e.g., 'press', 'focus', 'setValue', 'scroll'). */
  actions: z.array(z.string()).optional(),
  pid: z.number().int().optional(),
  windowId: z.string().optional(),
  appName: z.string().optional(),
  /** True for password fields, secure inputs, or OS security prompts. */
  isSensitive: z.boolean().optional(),
});
export type AccessibilityElement = z.infer<typeof AccessibilityElementSchema>;

// ============================================================================
// Canonical Cross-Provider ComputerAction Discriminated Union
// ============================================================================

export const GuideHighlightShapeSchema = z.enum(['box', 'circle', 'underline', 'spotlight']);
export type GuideHighlightShape = z.infer<typeof GuideHighlightShapeSchema>;

export const ComputerActionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('screenshot'),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('zoom'),
    region: z.tuple([z.number(), z.number(), z.number(), z.number()]),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('click'),
    button: MouseButtonSchema.default('left'),
    clicks: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
    x: z.number().optional(),
    y: z.number().optional(),
    elementId: z.number().int().positive().optional(),
    targetDescription: z.string().optional(),
    modifiers: z.array(ModifierKeySchema).optional(),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('move'),
    x: z.number(),
    y: z.number(),
    elementId: z.number().int().positive().optional(),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('drag'),
    startX: z.number(),
    startY: z.number(),
    endX: z.number(),
    endY: z.number(),
    durationMs: z.number().nonnegative().optional(),
    modifiers: z.array(ModifierKeySchema).optional(),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('mouse_down'),
    button: z.enum(['left', 'right']).default('left'),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('mouse_up'),
    button: z.enum(['left', 'right']).default('left'),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('scroll'),
    direction: ScrollDirectionSchema,
    amount: z.number().positive(),
    x: z.number().optional(),
    y: z.number().optional(),
    elementId: z.number().int().positive().optional(),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('type'),
    text: z.string(),
    pressEnter: z.boolean().optional(),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('key'),
    combo: z.string().min(1),
    repeat: z.number().int().positive().optional(),
    holdSeconds: z.number().nonnegative().optional(),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('wait'),
    seconds: z.number().nonnegative(),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('cursor_position'),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('open_url'),
    url: z.string().min(1),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('focus_app'),
    appName: z.string().min(1),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('guide_highlight'),
    x: z.number().optional(),
    y: z.number().optional(),
    bounds: RectSchema.optional(),
    elementId: z.number().int().positive().optional(),
    targetDescription: z.string().optional(),
    label: z.string().min(1),
    stepNumber: z.number().int().positive().optional(),
    color: z.string().optional(),
    shape: GuideHighlightShapeSchema.optional(),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('guide_callout'),
    text: z.string().min(1),
    x: z.number(),
    y: z.number(),
    bgColor: z.string().optional(),
    textColor: z.string().optional(),
    arrowTo: PointSchema.optional(),
    stepNumber: z.number().int().positive().optional(),
    autoDismissMs: z.number().int().positive().optional(),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('guide_chart_bands'),
    bands: z
      .array(
        z.object({
          bounds: RectSchema,
          label: z.string().min(1),
          sublabel: z.string().optional(),
          color: z.string(),
          opacity: z.number().min(0).max(1).optional(),
        }),
      )
      .min(1),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('guide_checklist'),
    title: z.string().min(1),
    x: z.number(),
    y: z.number(),
    items: z
      .array(
        z.object({
          id: z.string().min(1),
          text: z.string().min(1),
          done: z.boolean().default(false),
        }),
      )
      .min(1),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('guide_clear'),
    annotationId: z.string().optional(),
    intent: z.string().optional(),
  }),
]);
export type ComputerAction = z.infer<typeof ComputerActionSchema>;

export const ActionBatchSchema = z.object({
  actions: z.array(ComputerActionSchema).min(1),
  speak: z.string().optional(),
  taskTitle: z.string().optional(),
  continuePreviousTask: z.boolean().optional(),
});
export type ActionBatch = z.infer<typeof ActionBatchSchema>;

// ============================================================================
// Coordinate Math Helpers (DPI & Multi-Space Safe)
// ============================================================================

/**
 * Maps provider coordinates (screenshot pixel space, normalized 0..1000, or 0..1)
 * cleanly into clamped logical OS screen pixels.
 */
export function mapToLogicalScreen(
  rawX: number,
  rawY: number,
  space: CoordinateSpace,
  screenshotW: number,
  screenshotH: number,
  logicalScreenW: number,
  logicalScreenH: number,
): Point {
  if (logicalScreenW <= 0 || logicalScreenH <= 0) {
    throw new Error(`Invalid logical screen size: ${logicalScreenW}x${logicalScreenH}`);
  }

  let normX: number;
  let normY: number;

  switch (space) {
    case 'screenshot-pixels':
      if (screenshotW <= 0 || screenshotH <= 0) {
        throw new Error(`Invalid screenshot size: ${screenshotW}x${screenshotH}`);
      }
      normX = rawX / screenshotW;
      normY = rawY / screenshotH;
      break;
    case 'normalized-1000':
      normX = rawX / 1000;
      normY = rawY / 1000;
      break;
    case 'normalized-1':
      normX = rawX;
      normY = rawY;
      break;
    default:
      throw new Error(`Coordinate mapping not applicable for space: ${space}`);
  }

  return {
    x: Math.max(0, Math.min(logicalScreenW - 1, Math.round(normX * logicalScreenW))),
    y: Math.max(0, Math.min(logicalScreenH - 1, Math.round(normY * logicalScreenH))),
  };
}

export function getRectCenter(rect: Rect): Point {
  return {
    x: Math.round(rect.x + rect.width / 2),
    y: Math.round(rect.y + rect.height / 2),
  };
}

export function pointInRect(point: Point, rect: Rect): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}
