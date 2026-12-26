/**
 * @libredive/overlay-ui — Pixel-Exact OpenAI Skydive Liquid Glass Component Library
 *
 * Exports:
 * - SkydiveOrb, SkydiveGlyph, SkydiveDockIcon, SkydiveMorphLens (4-stage 96-point morph)
 * - SkydivePill (Top-center draggable floating bar + compact orb mode + crisp cloud-bud)
 * - SkydiveOverlay, AiCursor, ClickRippleLayer, GuideCalloutCard, GuideArrow, GuideHighlight,
 *   GuideChecklist, GuideChartBands
 * - SafetyConfirmPopover (Deterministic frosted Liquid Glass confirmation dialog)
 * - SkydiveSettingsPanel (Exact 6 official rows + 29-provider 3-role router + privacy + telemetry + Tools & MCP)
 * - UsageNoticeToast (20s auto-dismiss pill + 50% allowance pause card)
 * - SkydiveA11yAnnouncer (WCAG 2.2 AA polite & assertive screen-reader live regions)
 * - SkydiveOnboardingWizard (First-run 3-step Liquid Glass quick-setup wizard)
 * - SkydiveTimelineDrawer (Discreet frosted slide-over Routines, Action Timeline & MCP Inspector)
 */

// Core Components
export {
  SkydiveOrb,
  SkydiveGlyph,
  SkydiveDockIcon,
  SkydiveMorphLens,
  type SkydiveOrbProps,
  type SkydiveOrbVariant,
  type SkydiveOrbActivity,
  type SkydiveMorphLensProps,
} from './components/SkydiveOrb.js';

export { SkydivePill, type SkydivePillProps } from './components/SkydivePill.js';

export {
  SkydiveOverlay,
  AiCursor,
  ClickRippleLayer,
  GuideCalloutCard,
  GuideArrow,
  GuideHighlight,
  GuideChecklist,
  GuideChartBands,
  type SkydiveOverlayProps,
  type AiCursorProps,
  type GuideArrowProps,
  type GuideCalloutCardProps,
  type CalloutAnnotation,
  type HighlightAnnotation,
  type CircleAnnotation,
  type ChecklistAnnotation,
  type ChartBandAnnotation,
  type ArrowAnnotation,
} from './components/SkydiveOverlay.js';

export {
  SafetyConfirmPopover,
  formatActionPreview,
  type SafetyConfirmPopoverProps,
} from './components/SafetyConfirmPopover.js';

export {
  SkydiveSettingsPanel,
  CALLOUT_ACCENT_SWATCHES,
  formatShortcutDisplay,
  captureKeyboardShortcut,
  type SkydiveSettingsPanelProps,
  type SettingsTabId,
  type CalloutAccentSwatch,
  type AdvisorSummary,
  type DiscoveredLocalRuntimeSummary,
  type ProviderDiscoverySummary,
  type ShortcutKeyLikeEvent,
  type ShortcutCaptureResult,
  type AddMcpServerInput,
  type LatencyBreakdown,
  type ZeroBurnStats,
} from './components/SkydiveSettingsPanel.js';

export { UsageNoticeToast, type UsageNoticeToastProps } from './components/UsageNoticeToast.js';
export {
  ModelSelectorCombo,
  type ModelSelectorComboProps,
} from './components/ModelSelectorCombo.js';

// Wave 5 & 13 Accessibility, Onboarding, Cheatsheet & Inspector Components
export {
  SkydiveA11yAnnouncer,
  buildA11yAnnouncement,
  type SkydiveA11yAnnouncerProps,
  type A11yAnnouncementInput,
  type A11yAnnouncementOutput,
} from './components/SkydiveA11yAnnouncer.js';

export {
  SkydiveOnboardingWizard,
  type SkydiveOnboardingWizardProps,
  type OnboardingStep,
} from './components/SkydiveOnboardingWizard.js';

export {
  SkydiveShortcutCheatsheet,
  type SkydiveShortcutCheatsheetProps,
  type ShortcutCheatsheetItem,
} from './components/SkydiveShortcutCheatsheet.js';

export {
  SkydiveTimelineDrawer,
  type SkydiveTimelineDrawerProps,
  type DrawerTabId,
  type RoutineSummaryItem,
  type RoutineTemplateItem,
  type CompiledRoutinePreview,
  type CompiledRoutinePreviewStep,
  type TimelineStepLatency,
  type TimelineStepItem,
  type McpServerSummary,
  type McpToolSummary,
  type BrowserBridgeStatusSummary,
  type DisplayTopologySummary,
} from './components/SkydiveTimelineDrawer.js';

// Theme & Provider Catalog Helpers
export {
  resolveThemeStatic,
  useResolvedTheme,
  pickContrastingTextColor,
  getAccessibleAccentPalette,
  restorePreviousFocus,
  type AccessibleAccentPalette,
  type SkydiveThemeInput,
  type ResolvedTheme,
} from './utils/theme.js';

export {
  PROVIDER_CATALOG_METADATA,
  ROUTER_PRESET_CARDS,
  LOCAL_SERVER_KINDS,
  findProviderMeta,
  type ProviderCategory,
  type ProviderMetadata,
  type PresetCardInfo,
} from './utils/providerCatalog.js';

// Shared Token & Contract Re-exports
export type {
  ClickRippleEvent,
  CursorState,
  GuideAnnotation,
  GuideHighlightShape,
  HudAnchorPosition,
  HudVisualState,
  OverlayState,
  SafetyConfirmDecision,
  SafetyConfirmRequest,
  SkydiveSettings,
  UsageNotice,
} from '@libredive/shared';
export {
  OFFICIAL_SKYDIVE_SETTINGS_ROWS,
  SKYDIVE_COLORS,
  SKYDIVE_DIMENSIONS,
  SKYDIVE_MORPH_SHAPES,
  SKYDIVE_MOTION,
  SKYDIVE_SVG,
} from '@libredive/shared';

export const OVERLAY_UI_PACKAGE_VERSION = '0.1.0';
