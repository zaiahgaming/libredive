/**
 * @libredive/driver — Cross-Platform OS DesktopDriver & Grounding Capture Package.
 *
 * Includes:
 * - Vision preprocessing (`src/vision/`): pure-TS RGBA/PNG codec, 64x36 perceptual diff & dHash,
 *   on-device `#0A0B0E` blackout zone redactor, Set-of-Mark (SoM) badge overlay, 2-stage 768x768
 *   ROI zoom cropper, and 48x48 pre-dispatch stale-pixel guard.
 * - Safety & motion (`src/safety/`): tagged physical takeover detector (AGENT_EVENT_MAGIC = 0x534B5944,
 *   24px threshold, 80ms Linux deadband, ConfirmWindow/PillWindow whitelist), <15ms double-Esc kill switch,
 *   and 5-speed cubic Bézier cursor trajectory generator.
 * - Cross-platform drivers (`src/platforms/`): Linux X11 (ffmpeg x11grab + xdotool + AT-SPI2 + Chrome CDP),
 *   macOS (screencapture + AXUIElement + CGEventPostToPid), Windows (UIAutomation + SendInput + WDA_EXCLUDEFROMCAPTURE),
 *   Simulated sandbox driver, and `createDesktopDriver` factory.
 */

export const DRIVER_PACKAGE_VERSION = '0.1.0';

// Re-export canonical driver contracts from @libredive/shared
export type {
  ActionDeliveryPath,
  ActionResult,
  BlackoutZone,
  CapturedFrame,
  CaptureFrameOptions,
  ControlMode,
  DesktopDriver,
  DirtyRect,
  FocusPolicy,
  ForegroundWindowInfo,
  KeepFocusMode,
  ModelSpeed,
  MouseSpeed,
  PermissionsReport,
  PlatformKind,
  TakeoverEvent,
  VoiceActivationMode,
} from '@libredive/shared';
export { AGENT_EVENT_MAGIC, TAKEOVER_THRESHOLDS } from '@libredive/shared';

// Vision preprocessing & grounding capture
export * from './vision/png.js';
export * from './vision/diff.js';
export * from './vision/blackout.js';
export * from './vision/som.js';
export * from './vision/ui-detector.js';

// Safety, takeover detection, kill switch & Bézier motion
export * from './safety/bezier.js';
export * from './safety/takeover.js';
export * from './safety/kill-switch.js';

// Cross-platform OS drivers, multi-monitor topology & factory
export * from './platforms/displays.js';
export * from './platforms/cdp-a11y.js';
export * from './platforms/linux.js';
export * from './platforms/macos.js';
export * from './platforms/windows.js';
export * from './platforms/simulated.js';
export * from './platforms/factory.js';
