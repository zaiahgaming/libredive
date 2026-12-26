/**
 * Canonical constants shared across all LibreDive packages and apps.
 * Keep this module 100% isomorphic (zero Node-only imports).
 */

/**
 * Magic 32-bit tag ("SKYD" in ASCII) stamped on every synthetic OS input event
 * (macOS CGEventSourceUserData, Windows SendInput dwExtraInfo) so the physical
 * human-takeover detector ignores our own synthetic actions.
 */
export const AGENT_EVENT_MAGIC = 0x534b5944 as const;

export const DEFAULT_DAEMON_HOST = '127.0.0.1' as const;
export const DEFAULT_DAEMON_PORT = 43120 as const;
export const DEFAULT_DAEMON_HTTP_URL = `http://${DEFAULT_DAEMON_HOST}:${DEFAULT_DAEMON_PORT}` as const;
export const DEFAULT_DAEMON_WS_URL = `ws://${DEFAULT_DAEMON_HOST}:${DEFAULT_DAEMON_PORT}/ws` as const;

export const LOCAL_PROVIDER_PORTS = {
  llamaCppPrimary: 9931,
  llamaCppLegacy: 8080,
  ollama: 11434,
  lmStudio: 1234,
  mlxPrimary: 8000,
  mlxSecondary: 8080,
  vllm: 8000,
  sglang: 30000,
  localai: 8080,
  jan: 1337,
  litellm: 4000,
  chromeCdp: 9222,
} as const;

/**
 * Audio sample rates verified against wire specifications.
 * CRITICAL: llama.cpp /v1/realtime reads 16 kHz mono PCM16 input and outputs 24 kHz PCM16!
 */
export const AUDIO_SAMPLE_RATES = {
  lfm3OmniInputHz: 16_000,
  lfm3OmniOutputHz: 24_000,
  geminiLiveInputHz: 16_000,
  geminiLiveOutputHz: 24_000,
  openaiRealtimeInputHz: 24_000,
  openaiRealtimeOutputHz: 24_000,
  grokVoiceDefaultHz: 24_000,
  sileroVadHz: 16_000,
  moonshineSttHz: 16_000,
  kokoroTtsHz: 24_000,
} as const;

export const DEFAULT_HOTKEYS = {
  openMac: 'Control+Space',
  openWinLinux: 'Control+Shift+Space',
  toggleVoice: 'CommandOrControl+D',
  pushToTalk: 'Alt+Space',
  emergencyStopFallback: 'CommandOrControl+Shift+.',
  emergencyDoubleEscWindowMs: 1000,
} as const;

export const TAKEOVER_THRESHOLDS = {
  /** Minimum physical pointer movement (px) to trigger hard human takeover. */
  mouseDisplacementPx: 24,
  /** Linux X11 trajectory deadband (px) outside expected synthetic move window. */
  linuxExpectedDeadbandPx: 14,
  /** Grace window (ms) after dispatching a Linux X11 synthetic event. */
  linuxSyntheticGraceMs: 80,
  /** Speech duration (ms) above VAD threshold to trigger instant barge-in. */
  voiceBargeInMs: 180,
  /** Pre-click 48x48 grayscale patch L1 MAD abort threshold. */
  stalePatchMadThreshold: 18,
} as const;

export const DEFAULT_BLACKOUT_APPS = [
  '1Password',
  'Bitwarden',
  'KeePassXC',
  'Keychain Access',
  'Dashlane',
  'LastPass',
  'Proton Pass',
  'Passwords',
] as const;

export const DEFAULT_BLACKOUT_DOMAINS = [
  '*.bankofamerica.com',
  '*.chase.com',
  '*.wellsfargo.com',
  '*.citibank.com',
  '*.paypal.com',
  '*.stripe.com',
  'vault.bitwarden.com',
  'my.1password.com',
] as const;

export const DEFAULT_NEVER_LIST_PATTERNS = {
  uiLabels: [
    '\\b(send|send email|send message|post|publish|submit order|pay now|buy now|place order|checkout|wire transfer|transfer funds|delete|delete permanently|remove permanently|empty trash|erase disk|factory reset)\\b',
  ],
  shellCommands: [
    '\\brm\\s+-[a-zA-Z]*r[a-zA-Z]*f',
    '\\bsudo\\s+',
    '\\bmkfs\\b',
    '\\bdd\\s+if=',
    '\\bchmod\\s+-R\\s+777\\b',
    'curl\\s+[^|]+\\|\\s*(ba)?sh',
    '\\bDROP\\s+(TABLE|DATABASE)\\b',
    '\\bgit\\s+push\\s+.*--force\\b',
  ],
} as const;

/**
 * Typed Electron IPC channel names shared between apps/desktop main, preload,
 * and renderer windows (OverlayWindow, PillWindow, ConfirmWindow).
 */
export const IPC_CHANNELS = {
  // Renderer -> Main
  SEND_TO_DAEMON: 'libredive:daemon:send',
  GET_INITIAL_STATE: 'libredive:state:get',
  RESIZE_PILL_WINDOW: 'libredive:pill:resize',
  MOVE_PILL_ANCHOR: 'libredive:pill:anchor',
  MINIMIZE_HUD: 'libredive:hud:minimize',
  SHOW_HUD: 'libredive:hud:show',
  OPEN_SETTINGS: 'libredive:settings:open',
  CLOSE_SETTINGS: 'libredive:settings:close',
  SUBMIT_SAFETY_DECISION: 'libredive:safety:decision',
  QUIT_APP: 'libredive:app:quit',
  GET_PLATFORM_INFO: 'libredive:platform:info',

  // Main -> Renderer
  DAEMON_EVENT: 'libredive:daemon:event',
  HOTKEY_TRIGGERED: 'libredive:hotkey:triggered',
  WINDOW_BOUNDS_UPDATED: 'libredive:window:bounds',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];
