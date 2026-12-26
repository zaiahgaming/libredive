import {
  DEFAULT_SKYDIVE_SETTINGS,
  SKYDIVE_COLORS,
  createInitialOverlayState,
  type OverlayState,
} from '@libredive/shared';
import type { DesktopAppId, WallpaperMode } from '../desktop/desktopStore.js';

export type StudioSceneId =
  | 'ps_idle_light'
  | 'ps_voice_light'
  | 'ps_bud_submit'
  | 'orb_listening'
  | 'orb_acting'
  | 'pr_dark_voice'
  | 'pr_dark_subpill'
  | 'guide_callouts'
  | 'safety_confirm'
  | 'settings_general'
  | 'settings_providers'
  | 'settings_privacy'
  | 'settings_tools'
  | 'onboarding'
  | 'timeline_drawer'
  | 'guide_spotlight';

export type SettingsTabId = 'general' | 'providers' | 'privacy' | 'usage' | 'tools';

export interface StudioSceneDefinition {
  id: StudioSceneId;
  label: string;
  category: 'Light Bar' | 'Compact Orb' | 'Dark Premiere' | 'Guide & Safety' | 'Settings' | 'Wave 5';
  description: string;
  wallpaper: WallpaperMode;
  activeApp: DesktopAppId;
  settingsTab?: SettingsTabId;
  showCloudBud?: boolean;
  hangingStatus?: string | null;
  onboardingOpen?: boolean;
  timelineDrawerOpen?: boolean;
  buildOverlayState: () => OverlayState;
  applyDesktopState?: (mutator: {
    patchPhoto: (p: Record<string, unknown>) => void;
    patchTimeline: (p: Record<string, unknown>) => void;
    patchMail: (p: Record<string, unknown>) => void;
    patchVault: (p: Record<string, unknown>) => void;
  }) => void;
}

const SCANNABLE_NEVER_LIST_PATTERNS = [
  '\\bsend( email| message)?\\b',
  '\\b(publish|post)\\b',
  '\\b(buy now|pay now|checkout)\\b',
  '\\b(wire transfer|transfer funds)\\b',
  '\\b(delete permanently|empty trash)\\b',
  '\\b(erase disk|factory reset)\\b',
];

const baseSettings = (overrides?: Partial<typeof DEFAULT_SKYDIVE_SETTINGS>) => ({
  ...DEFAULT_SKYDIVE_SETTINGS,
  showPerimeterAura: false,
  neverListUiPatterns: SCANNABLE_NEVER_LIST_PATTERNS,
  ...overrides,
});

export const STUDIO_SCENES: StudioSceneDefinition[] = [
  {
    id: 'ps_idle_light',
    label: 'PS Idle Light',
    category: 'Light Bar',
    description: 'OpenAI Photoshop demo frame_001: light sky wallpaper, 320×48 idle bar + dark #111820 mic.',
    wallpaper: 'light',
    activeApp: 'photo',
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'expanded-idle',
        voiceConnected: false,
        inputText: '',
        liveTaskTitle: 'Listening',
        settings: baseSettings({ theme: 'light' }),
      }),
    applyDesktopState: ({ patchPhoto }) => {
      patchPhoto({
        exposure: 0,
        contrast: 8,
        vibrance: 12,
        saturation: 5,
        warmth: 0,
        zoom: 100,
        activeTool: 'quick-select',
        maskHighlighted: false,
      });
    },
  },
  {
    id: 'ps_voice_light',
    label: 'PS Voice Light',
    category: 'Light Bar',
    description: 'Expanded blue/lavender Liquid Glass voice bar ("Talk or type") + 4-bar equalizer + white Stop.',
    wallpaper: 'light',
    activeApp: 'photo',
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'expanded-voice',
        voiceConnected: true,
        voiceLevels: [0.42, 0.84, 0.68, 0.36],
        liveTaskTitle: 'Listening',
        settings: baseSettings({ theme: 'light' }),
      }),
  },
  {
    id: 'ps_bud_submit',
    label: 'PS Cloud Bud Submit',
    category: 'Light Bar',
    description: 'Submit micro-interaction (ps_03): black circular Stop button + metaball frosted cloud budding out of pill bottom.',
    wallpaper: 'light',
    activeApp: 'photo',
    showCloudBud: true,
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'expanded-submitting',
        voiceConnected: false,
        inputText: '',
        liveTaskTitle: 'Mask blossoms',
        settings: baseSettings({ theme: 'light' }),
      }),
  },
  {
    id: 'orb_listening',
    label: 'Orb Listening',
    category: 'Compact Orb',
    description: 'Signature hands-free state (tr_01): 48px glowing 6-lobed Cloud Orb overlapping 32px frosted "Listening [■]" pill.',
    wallpaper: 'light',
    activeApp: 'photo',
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'compact-listening',
        voiceConnected: true,
        voiceLevels: [0.32, 0.62, 0.54, 0.28],
        liveTaskTitle: 'Listening',
        settings: baseSettings({ theme: 'light' }),
      }),
  },
  {
    id: 'orb_acting',
    label: 'Orb Acting + Cursor',
    category: 'Compact Orb',
    description: 'Compact Cloud Orb + "Add color [■]" pill + rounded-triangle AI cursor & #216EE9 click ripple over Vibrance slider.',
    wallpaper: 'light',
    activeApp: 'photo',
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'compact-acting',
        voiceConnected: true,
        voiceLevels: [0.55, 0.9, 0.72, 0.44],
        liveTaskTitle: 'Add color',
        cursor: {
          visible: true,
          x: 1236,
          y: 367,
          mode: 'clicking',
        },
        ripples: [
          {
            id: 'studio-ripple-1',
            x: 1236,
            y: 367,
            button: 'left',
            clicks: 1,
            timestampMs: Date.now(),
          },
        ],
        settings: baseSettings({ theme: 'light' }),
      }),
    applyDesktopState: ({ patchPhoto }) => {
      patchPhoto({ vibrance: 58, saturation: 34, warmth: 42, zoom: 115 });
    },
  },
  {
    id: 'pr_dark_voice',
    label: 'Premiere Dark Voice',
    category: 'Dark Premiere',
    description: 'OpenAI Premiere demo pr_01: dark studio theme, vivid #4AA8FF rim voice bar + dark reply bubble "Yes, I can hear you."',
    wallpaper: 'dark',
    activeApp: 'timeline',
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'expanded-voice',
        voiceConnected: true,
        voiceLevels: [0.48, 0.88, 0.76, 0.41],
        liveTaskTitle: 'Listening',
        lastReplyText: 'Yes, I can hear you.',
        settings: baseSettings({ theme: 'dark' }),
      }),
    applyDesktopState: ({ patchTimeline }) => {
      patchTimeline({ exportModalOpen: false, playheadSec: 950, saturation: 114.4 });
    },
  },
  {
    id: 'pr_dark_subpill',
    label: 'Premiere Sub-Pill',
    category: 'Dark Premiere',
    description: 'OpenAI Premiere demo pr_04: neutral dark expanded bar with hanging frosted "Export sequence" sub-pill + AI cursor on Export button.',
    wallpaper: 'dark',
    activeApp: 'timeline',
    hangingStatus: 'Export sequence',
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'expanded-acting',
        voiceConnected: false,
        voiceLevels: [0.22, 0.44, 0.38, 0.2],
        liveTaskTitle: 'Export sequence',
        cursor: {
          visible: true,
          x: 1246,
          y: 144,
          mode: 'moving',
        },
        settings: baseSettings({ theme: 'dark' }),
      }),
    applyDesktopState: ({ patchTimeline }) => {
      patchTimeline({ exportModalOpen: false, playheadSec: 950, saturation: 130 });
    },
  },
  {
    id: 'guide_callouts',
    label: 'Guide Callouts & Bands',
    category: 'Guide & Safety',
    description: 'Guide Mode (Read-Only Lock): streaming white & green (#33C557) callouts + trailing dots + open-chevron arrows + 5-day chart bands + checklist.',
    wallpaper: 'light',
    activeApp: 'budget',
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'compact-acting',
        controlMode: 'guide',
        voiceConnected: true,
        liveTaskTitle: 'Screenshot hike profile',
        annotations: [
          {
            kind: 'chart_band',
            id: 'scene-band-1',
            bounds: { x: 395, y: 230, width: 236, height: 144 },
            label: 'Day 1',
            sublabel: '7–9h',
            color: '#3b82f6',
            opacity: 0.22,
            dismissible: true,
          },
          {
            kind: 'chart_band',
            id: 'scene-band-2',
            bounds: { x: 631, y: 230, width: 59, height: 144 },
            label: 'Day 2',
            sublabel: '1½–2½h',
            color: '#8b5cf6',
            opacity: 0.24,
            dismissible: true,
          },
          {
            kind: 'chart_band',
            id: 'scene-band-3',
            bounds: { x: 690, y: 230, width: 155, height: 144 },
            label: 'Day 3',
            sublabel: '6–8h',
            color: '#f97316',
            opacity: 0.24,
            dismissible: true,
          },
          {
            kind: 'chart_band',
            id: 'scene-band-4',
            bounds: { x: 845, y: 230, width: 89, height: 144 },
            label: 'Day 4',
            sublabel: '3–4h',
            color: '#10b981',
            opacity: 0.24,
            dismissible: true,
          },
          {
            kind: 'chart_band',
            id: 'scene-band-5',
            bounds: { x: 934, y: 230, width: 136, height: 144 },
            label: 'Day 5',
            sublabel: '8–10h',
            color: '#ec4899',
            opacity: 0.22,
            dismissible: true,
          },
          {
            kind: 'callout',
            id: 'scene-callout-white',
            text: 'Day 3 crosses Oswald West Ridge (1,160 ft). Split this stage into 2 days.',
            isStreaming: false,
            x: 175,
            y: 492,
            showSeedDot: true,
            showTrailingDot: true,
            dismissible: true,
            arrowTo: { x: 742, y: 292 },
            stepNumber: 1,
            completed: false,
          },
          {
            kind: 'callout',
            id: 'scene-callout-green',
            text: 'Tip: Custom green callout (#33C557) highlights the Day 3 budget cell.',
            isStreaming: false,
            x: 195,
            y: 632,
            bgColor: SKYDIVE_COLORS.callout.customGreenBg,
            textColor: SKYDIVE_COLORS.callout.customGreenText,
            showSeedDot: true,
            showTrailingDot: true,
            dismissible: true,
            arrowTo: { x: 1068, y: 596 },
            stepNumber: 2,
            completed: false,
          },
          {
            kind: 'checklist',
            id: 'scene-checklist',
            title: 'Oregon Coast Prep',
            x: 920,
            y: 422,
            items: [
              { id: 'c1', text: 'Overlay 5-day elevation bands', done: true },
              { id: 'c2', text: 'Verify Oswald West campsite', done: false },
              { id: 'c3', text: 'Attach profile to Leah email', done: false },
            ],
            dismissible: true,
          },
        ],
        settings: baseSettings({ theme: 'light', controlMode: 'guide' }),
      }),
  },
  {
    id: 'safety_confirm',
    label: 'Safety Confirm Gate',
    category: 'Guide & Safety',
    description: 'Mail Composer with Deterministic Safety Confirmation Popover intercepting "Send Email" before clicking.',
    wallpaper: 'light',
    activeApp: 'mail',
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'confirming',
        liveTaskTitle: 'Awaiting approval',
        cursor: {
          visible: true,
          x: 1055,
          y: 122,
          mode: 'idle',
        },
        pendingConfirm: {
          id: 'studio-confirm-send',
          title: 'Confirm: Send Email',
          description:
            'Send email "Re: Oregon Coast Trail — June hike" with attachment elevation_profile.png (378 KB) to leah@oregoncoast.org',
          action: {
            kind: 'click',
            button: 'left',
            clicks: 1,
            targetDescription: 'Send Email',
          },
          riskLevel: 'high',
          matchedRule: '\\b(send|send email|publish)\\b',
          targetApp: 'Mail & Publish',
          targetElementLabel: 'Send Email',
          countdownSeconds: 3,
          createdAtMs: Date.now(),
        },
        settings: baseSettings({ theme: 'light' }),
      }),
    applyDesktopState: ({ patchMail }) => {
      patchMail({ mode: 'email', status: 'awaiting-safety-confirm' });
    },
  },
  {
    id: 'settings_general',
    label: 'Settings: General',
    category: 'Settings',
    description: 'Official OpenAI Skydive Settings sheet (exact 6 rows: Open Skydive, Custom instructions, Model speed, Mouse speed, Keep focus, Memory).',
    wallpaper: 'light',
    activeApp: 'photo',
    settingsTab: 'general',
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'expanded-idle',
        settingsOpen: true,
        settings: baseSettings({ theme: 'light' }),
      }),
  },
  {
    id: 'settings_providers',
    label: 'Settings: Providers',
    category: 'Settings',
    description: 'LibreDive Models & Providers tab: 5 one-click presets, live local servers, 29 providers, 3-role router, $0.00 FREE local LFM3-Omni.',
    wallpaper: 'light',
    activeApp: 'photo',
    settingsTab: 'providers',
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'expanded-idle',
        settingsOpen: true,
        settings: baseSettings({ theme: 'light' }),
      }),
  },
  {
    id: 'settings_privacy',
    label: 'Settings: Privacy',
    category: 'Settings',
    description: 'Safety & Privacy tab over Vault window showing live REDACTED LOCALLY on-device blackout zone masks.',
    wallpaper: 'dark',
    activeApp: 'vault',
    settingsTab: 'privacy',
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'expanded-idle',
        settingsOpen: true,
        settings: baseSettings({ theme: 'dark' }),
      }),
    applyDesktopState: ({ patchVault }) => {
      patchVault({ blackoutEnabled: true, viewMode: 'ai-capture' });
    },
  },
  {
    id: 'settings_tools',
    label: 'Settings: Tools & MCP',
    category: 'Wave 5',
    description: 'Settings Tab 5 (Tools & MCP): connected stdio/HTTP MCP servers, Sandboxed Shell Fast-Path toggle, and runtime server manager.',
    wallpaper: 'light',
    activeApp: 'photo',
    settingsTab: 'tools',
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'expanded-idle',
        settingsOpen: true,
        settings: baseSettings({ theme: 'light' }),
      }),
  },
  {
    id: 'onboarding',
    label: 'Setup Wizard',
    category: 'Wave 5',
    description: 'First-run 3-step Liquid Glass Quick-Setup Wizard (choose engine, privacy & blackout, starter prompts). Never auto-opens on ?clean=1.',
    wallpaper: 'light',
    activeApp: 'photo',
    onboardingOpen: true,
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'expanded-idle',
        settings: baseSettings({ theme: 'light' }),
      }),
  },
  {
    id: 'timeline_drawer',
    label: 'Timeline & Routines',
    category: 'Wave 5',
    description: 'Discreet frosted slide-over drawer with Reusable Routines, Action Timeline + Undo, and MCP Tools Inspector.',
    wallpaper: 'light',
    activeApp: 'photo',
    timelineDrawerOpen: true,
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'expanded-idle',
        settings: baseSettings({ theme: 'light' }),
      }),
  },
  {
    id: 'guide_spotlight',
    label: 'Guide Spotlight & Sketch',
    category: 'Guide & Safety',
    description: 'Guide Mode visual sketch shapes: full-screen spotlight focus dimmer cutout on Elevation Profile, hand-drawn circle around $720 Total, brush underline beneath Itinerary headline, and paired Guide callout.',
    wallpaper: 'light',
    activeApp: 'budget',
    buildOverlayState: () =>
      createInitialOverlayState({
        hudState: 'compact-acting',
        controlMode: 'guide',
        voiceConnected: true,
        liveTaskTitle: 'Highlight hike budget',
        annotations: [
          {
            kind: 'highlight',
            id: 'spotlight-elevation-card',
            bounds: { x: 156, y: 184, width: 1128, height: 224 },
            shape: 'spotlight',
            color: '#216EE9',
            pulse: true,
            label: 'Elevation Profile',
            dismissible: true,
            completed: false,
          },
          {
            kind: 'highlight',
            id: 'circle-total-metric',
            bounds: { x: 1188, y: 132, width: 96, height: 34 },
            shape: 'circle',
            color: '#FF9F0A',
            pulse: true,
            dismissible: true,
            completed: false,
          },
          {
            kind: 'highlight',
            id: 'underline-itinerary-heading',
            bounds: { x: 190, y: 412, width: 280, height: 24 },
            shape: 'underline',
            color: '#33C557',
            pulse: false,
            dismissible: true,
            completed: false,
          },
          {
            kind: 'callout',
            id: 'spotlight-guide-callout',
            text: 'Spotlight isolates the elevation profile while circle & underline call out your $720 total and itinerary.',
            isStreaming: false,
            x: 175,
            y: 515,
            showSeedDot: true,
            showTrailingDot: true,
            dismissible: true,
            arrowTo: { x: 728, y: 326 },
            stepNumber: 1,
            completed: false,
          },
        ],
        settings: baseSettings({ theme: 'light', controlMode: 'guide' }),
      }),
  },
];

export const STUDIO_SCENE_MAP = new Map<StudioSceneId, StudioSceneDefinition>(
  STUDIO_SCENES.map((scene) => [scene.id, scene]),
);

export function parseStudioQueryParams(search: string): {
  sceneId: StudioSceneId | null;
  studioOpen: boolean;
  cleanMode: boolean;
} {
  const params = new URLSearchParams(search);
  const rawScene = params.get('scene');
  const sceneId =
    rawScene && STUDIO_SCENE_MAP.has(rawScene as StudioSceneId)
      ? (rawScene as StudioSceneId)
      : null;
  const studioOpen = params.get('studio') === '1' || params.get('studio') === 'true';
  const cleanMode = params.get('clean') === '1';
  return { sceneId, studioOpen, cleanMode };
}
