import { create } from 'zustand';

export type DesktopAppId = 'photo' | 'timeline' | 'mail' | 'vault' | 'budget';
export type WallpaperMode = 'light' | 'dark';
export type PhotoToolId =
  | 'move'
  | 'marquee'
  | 'lasso'
  | 'quick-select'
  | 'crop'
  | 'frame'
  | 'eyedropper'
  | 'heal';

export interface PhotoLayer {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  kind: 'image' | 'adjustment' | 'mask';
}

export interface PhotoStudioState {
  exposure: number; // -100 .. 100
  contrast: number; // -100 .. 100
  vibrance: number; // -100 .. 100
  saturation: number; // -100 .. 100
  warmth: number; // -100 .. 100
  zoom: number; // 50 .. 250
  activeTool: PhotoToolId;
  cropActive: boolean;
  maskHighlighted: boolean;
  showAdjustments: boolean;
  selectedLayerId: string;
  layers: PhotoLayer[];
}

export interface TimelineClip {
  id: string;
  track: 'V1' | 'V2' | 'A1' | 'A2';
  label: string;
  startSec: number;
  durationSec: number;
  color: string;
}

export interface TimelineStudioState {
  sequenceName: string;
  playheadSec: number; // 0 .. 1800 (default 950 = 15:50)
  playing: boolean;
  zoomPercent: number; // 100 .. 200
  saturation: number; // 0 .. 200 (default 114.4 like Premiere demo!)
  exposure: number; // -2.0 .. 2.0
  audioGainDb: number; // -12 .. 12
  colorGradeEnabled: boolean;
  exportModalOpen: boolean;
  exportTitle: string;
  exportProgress: number; // 0 .. 100
  exportedFiles: string[];
  clips: TimelineClip[];
}

export interface MailComposerState {
  mode: 'email' | 'blog';
  to: string;
  subject: string;
  body: string;
  attachment: string | null;
  status: 'draft' | 'awaiting-safety-confirm' | 'sent' | 'published';
  sentLog: Array<{ id: string; mode: 'email' | 'blog'; target: string; subject: string; at: string }>;
}

export interface VaultCredential {
  id: string;
  service: string;
  username: string;
  secret: string;
  category: 'password' | 'banking' | 'api-key';
}

export interface VaultPrivacyState {
  blackoutEnabled: boolean;
  viewMode: 'ai-capture' | 'user-local';
  revealedId: string | null;
  redactedCount: number;
  credentials: VaultCredential[];
  accounts: Array<{ id: string; bank: string; mask: string; balance: string; routing: string }>;
}

export interface BudgetRow {
  id: string;
  day: string;
  segment: string;
  miles: number;
  hours: string;
  budgetUsd: number;
  status: 'Planned' | 'Booked' | 'Review';
}

export interface BudgetHikeState {
  rows: BudgetRow[];
  selectedCell: { rowId: string; field: keyof BudgetRow } | null;
  reliefMultiplier: number;
  chartHoverMile: number | null;
  showGuideBandsHint: boolean;
}

export interface DesktopState {
  wallpaper: WallpaperMode;
  activeApp: DesktopAppId;
  openApps: DesktopAppId[];
  photo: PhotoStudioState;
  timeline: TimelineStudioState;
  mail: MailComposerState;
  vault: VaultPrivacyState;
  budget: BudgetHikeState;

  setWallpaper: (mode: WallpaperMode) => void;
  focusApp: (app: DesktopAppId) => void;
  closeApp: (app: DesktopAppId) => void;
  patchPhoto: (patch: Partial<PhotoStudioState>) => void;
  togglePhotoLayer: (layerId: string) => void;
  resetPhoto: () => void;
  patchTimeline: (patch: Partial<TimelineStudioState>) => void;
  cutTimelineAtPlayhead: () => void;
  patchMail: (patch: Partial<MailComposerState>) => void;
  markMailDispatched: () => void;
  patchVault: (patch: Partial<VaultPrivacyState>) => void;
  updateBudgetCell: (rowId: string, field: keyof BudgetRow, value: string | number) => void;
  selectBudgetCell: (rowId: string, field: keyof BudgetRow) => void;
  resetAllApps: () => void;
}

export const INITIAL_PHOTO_STATE: PhotoStudioState = {
  exposure: 0,
  contrast: 8,
  vibrance: 12,
  saturation: 5,
  warmth: 0,
  zoom: 100,
  activeTool: 'quick-select',
  cropActive: false,
  maskHighlighted: false,
  showAdjustments: true,
  selectedLayerId: 'layer-blossoms',
  layers: [
    { id: 'layer-grade', name: 'Color Grade LUT', visible: true, opacity: 100, kind: 'adjustment' },
    { id: 'layer-mask', name: 'Branch Mask', visible: true, opacity: 100, kind: 'mask' },
    { id: 'layer-blossoms', name: 'Cherry Blossoms RAW', visible: true, opacity: 100, kind: 'image' },
  ],
};

export const INITIAL_TIMELINE_STATE: TimelineStudioState = {
  sequenceName: '9-22-26 Cut 15-50',
  playheadSec: 950, // 00:15:50:00
  playing: false,
  zoomPercent: 100,
  saturation: 114.4,
  exposure: 0.0,
  audioGainDb: 0,
  colorGradeEnabled: true,
  exportModalOpen: false,
  exportTitle: 'I Love Me',
  exportProgress: 0,
  exportedFiles: [],
  clips: [
    { id: 'c1', track: 'V1', label: 'A-Cam Danny Close', startSec: 120, durationSec: 520, color: '#3b82f6' },
    { id: 'c2', track: 'V1', label: 'B-Cam Studio Wide', startSec: 660, durationSec: 640, color: '#2563eb' },
    { id: 'c3', track: 'V1', label: 'Outro Reaction', startSec: 1320, durationSec: 360, color: '#1d4ed8' },
    { id: 'c4', track: 'V2', label: 'Lower Third GFX', startSec: 700, durationSec: 320, color: '#8b5cf6' },
    { id: 'c5', track: 'A1', label: 'Steve Mic Lav (Mono)', startSec: 120, durationSec: 1560, color: '#10b981' },
    { id: 'c6', track: 'A2', label: 'Ambient Room Tone', startSec: 120, durationSec: 1560, color: '#059669' },
  ],
};

export const INITIAL_MAIL_STATE: MailComposerState = {
  mode: 'email',
  to: 'leah@oregoncoast.org',
  subject: 'Re: Oregon Coast Trail — June hike',
  body: "Hey Leah!\n\nI'm super down to do the Oregon Coast Trail hike, but five days is way too ambitious with that 1,160 ft ridge. Six or seven days and I'm 100% in! Attached the elevation profile with day splits.\n\nBest,\nAlex",
  attachment: 'elevation_profile.png (378 KB)',
  status: 'draft',
  sentLog: [],
};

export const INITIAL_VAULT_STATE: VaultPrivacyState = {
  blackoutEnabled: true,
  viewMode: 'ai-capture',
  revealedId: null,
  redactedCount: 7,
  credentials: [
    { id: 'cred-1', service: 'First Republic Checking', username: 'alex.rivera@mail.com', secret: '••••••••••••9421', category: 'banking' },
    { id: 'cred-2', service: 'Production AWS Root', username: 'root@libredive.dev', secret: 'AKIA-REDACTED-994X', category: 'api-key' },
    { id: 'cred-3', service: '1Password Master Vault', username: 'alex@libredive.dev', secret: 'correct-horse-local-only', category: 'password' },
  ],
  accounts: [
    { id: 'acc-1', bank: 'Pacific Crest Bank — Checking', mask: '•••• 4829', balance: '$24,812.40', routing: '121000358' },
    { id: 'acc-2', bank: 'Pacific Crest Bank — Treasury', mask: '•••• 9014', balance: '$118,450.00', routing: '121000358' },
  ],
};

export const INITIAL_BUDGET_STATE: BudgetHikeState = {
  rows: [
    { id: 'r1', day: 'Day 1', segment: 'Columbia River -> Seaside', miles: 16.4, hours: '7-9h', budgetUsd: 145, status: 'Booked' },
    { id: 'r2', day: 'Day 2', segment: 'Seaside -> Cannon Beach', miles: 4.1, hours: '1.5-2.5h', budgetUsd: 190, status: 'Booked' },
    { id: 'r3', day: 'Day 3', segment: 'Oswald West Ridge Pass', miles: 10.8, hours: '6-8h', budgetUsd: 95, status: 'Review' },
    { id: 'r4', day: 'Day 4', segment: 'Manzanita -> Nehalem Bay', miles: 6.2, hours: '3-4h', budgetUsd: 130, status: 'Planned' },
    { id: 'r5', day: 'Day 5', segment: 'Rockaway -> Garibaldi', miles: 9.4, hours: '8-10h', budgetUsd: 160, status: 'Review' },
  ],
  selectedCell: { rowId: 'r3', field: 'budgetUsd' },
  reliefMultiplier: 2,
  chartHoverMile: null,
  showGuideBandsHint: false,
};

export function syncColorSchemeMeta(mode: WallpaperMode): void {
  if (typeof document === 'undefined') return;
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.setAttribute('content', mode);
  }
}

export const useDesktopStore = create<DesktopState>((set) => ({
  wallpaper: 'light',
  activeApp: 'photo',
  openApps: ['photo', 'timeline', 'mail', 'vault', 'budget'],
  photo: { ...INITIAL_PHOTO_STATE, layers: INITIAL_PHOTO_STATE.layers.map((l) => ({ ...l })) },
  timeline: { ...INITIAL_TIMELINE_STATE, clips: INITIAL_TIMELINE_STATE.clips.map((c) => ({ ...c })) },
  mail: { ...INITIAL_MAIL_STATE, sentLog: [] },
  vault: {
    ...INITIAL_VAULT_STATE,
    credentials: INITIAL_VAULT_STATE.credentials.map((c) => ({ ...c })),
    accounts: INITIAL_VAULT_STATE.accounts.map((a) => ({ ...a })),
  },
  budget: {
    ...INITIAL_BUDGET_STATE,
    rows: INITIAL_BUDGET_STATE.rows.map((r) => ({ ...r })),
  },

  setWallpaper: (mode) => {
    syncColorSchemeMeta(mode);
    set({ wallpaper: mode });
  },

  focusApp: (app) =>
    set((state) => ({
      activeApp: app,
      openApps: state.openApps.includes(app) ? state.openApps : [...state.openApps, app],
    })),

  closeApp: (app) =>
    set((state) => {
      const nextOpen = state.openApps.filter((a) => a !== app);
      const nextActive =
        state.activeApp === app ? (nextOpen[nextOpen.length - 1] ?? 'photo') : state.activeApp;
      return { openApps: nextOpen, activeApp: nextActive };
    }),

  patchPhoto: (patch) =>
    set((state) => ({
      photo: { ...state.photo, ...patch },
    })),

  togglePhotoLayer: (layerId) =>
    set((state) => ({
      photo: {
        ...state.photo,
        layers: state.photo.layers.map((layer) =>
          layer.id === layerId ? { ...layer, visible: !layer.visible } : layer,
        ),
      },
    })),

  resetPhoto: () =>
    set({
      photo: { ...INITIAL_PHOTO_STATE, layers: INITIAL_PHOTO_STATE.layers.map((l) => ({ ...l })) },
    }),

  patchTimeline: (patch) =>
    set((state) => ({
      timeline: { ...state.timeline, ...patch },
    })),

  cutTimelineAtPlayhead: () =>
    set((state) => {
      const t = state.timeline.playheadSec;
      const nextClips: TimelineClip[] = [];
      for (const clip of state.timeline.clips) {
        if (clip.track === 'V1' && t > clip.startSec + 20 && t < clip.startSec + clip.durationSec - 20) {
          const leftDur = t - clip.startSec;
          const rightDur = clip.durationSec - leftDur;
          nextClips.push({
            ...clip,
            id: `${clip.id}-a`,
            label: `${clip.label} (A)`,
            durationSec: leftDur,
          });
          nextClips.push({
            ...clip,
            id: `${clip.id}-b`,
            label: `${clip.label} (Cut)`,
            startSec: t + 4,
            durationSec: Math.max(16, rightDur - 4),
            color: '#0ea5e9',
          });
        } else {
          nextClips.push(clip);
        }
      }
      return {
        timeline: { ...state.timeline, clips: nextClips },
      };
    }),

  patchMail: (patch) =>
    set((state) => ({
      mail: { ...state.mail, ...patch },
    })),

  markMailDispatched: () =>
    set((state) => ({
      mail: {
        ...state.mail,
        status: state.mail.mode === 'email' ? 'sent' : 'published',
        sentLog: [
          {
            id: `sent-${Date.now()}`,
            mode: state.mail.mode,
            target: state.mail.to,
            subject: state.mail.subject,
            at: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
          },
          ...state.mail.sentLog,
        ],
      },
    })),

  patchVault: (patch) =>
    set((state) => ({
      vault: { ...state.vault, ...patch },
    })),

  updateBudgetCell: (rowId, field, value) =>
    set((state) => ({
      budget: {
        ...state.budget,
        rows: state.budget.rows.map((row) =>
          row.id === rowId ? { ...row, [field]: value } : row,
        ),
      },
    })),

  selectBudgetCell: (rowId, field) =>
    set((state) => ({
      budget: { ...state.budget, selectedCell: { rowId, field } },
    })),

  resetAllApps: () =>
    set({
      photo: { ...INITIAL_PHOTO_STATE, layers: INITIAL_PHOTO_STATE.layers.map((l) => ({ ...l })) },
      timeline: { ...INITIAL_TIMELINE_STATE, clips: INITIAL_TIMELINE_STATE.clips.map((c) => ({ ...c })) },
      mail: { ...INITIAL_MAIL_STATE, sentLog: [] },
      vault: {
        ...INITIAL_VAULT_STATE,
        credentials: INITIAL_VAULT_STATE.credentials.map((c) => ({ ...c })),
        accounts: INITIAL_VAULT_STATE.accounts.map((a) => ({ ...a })),
      },
      budget: {
        ...INITIAL_BUDGET_STATE,
        rows: INITIAL_BUDGET_STATE.rows.map((r) => ({ ...r })),
      },
    }),
}));
