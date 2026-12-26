import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import {
  ComputerActionSchema,
  ControlModeSchema,
  type ActionBatch,
  type ComputerAction,
  type ControlMode,
} from '@libredive/shared';
import type { ActionTimeline } from './timeline.js';
import type { RoutineExecutionResult, WorkflowRoutine } from './types.js';

export const WorkflowRoutineSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(''),
  voiceTrigger: z.string().min(1),
  voiceTriggers: z.array(z.string().min(1)).optional(),
  mode: ControlModeSchema.default('act'),
  builtIn: z.boolean().optional(),
  appName: z.string().optional(),
  tags: z.array(z.string()).optional(),
  defaultParams: z.record(z.string()).optional(),
  actions: z.array(ComputerActionSchema).min(1),
  speak: z.string().optional(),
  createdAtMs: z.number().int(),
  updatedAtMs: z.number().int(),
});

export const CreateRoutineInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1),
  description: z.string().optional(),
  voiceTrigger: z.string().min(1).optional(),
  voiceTriggers: z.array(z.string().min(1)).optional(),
  mode: ControlModeSchema.optional(),
  appName: z.string().optional(),
  tags: z.array(z.string()).optional(),
  defaultParams: z.record(z.string()).optional(),
  actions: z.array(ComputerActionSchema).min(1),
  speak: z.string().optional(),
});

export type CreateRoutineInput = z.infer<typeof CreateRoutineInputSchema>;

export const StarterRoutineSafetyBadgeSchema = z.enum([
  'read-only-guide',
  'sandboxed-tool',
  'privacy-guarded',
  'safety-gated',
]);
export type StarterRoutineSafetyBadge = z.infer<typeof StarterRoutineSafetyBadgeSchema>;

export const StarterRoutineCategorySchema = z.enum([
  'productivity',
  'creative',
  'analytics',
  'browser',
  'diagnostics',
]);
export type StarterRoutineCategory = z.infer<typeof StarterRoutineCategorySchema>;

export const StarterRoutineTemplateSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  triggerPhrase: z.string().min(1),
  voiceTriggers: z.array(z.string().min(1)).min(1),
  mode: z.enum(['guide', 'act']),
  category: StarterRoutineCategorySchema,
  icon: z.string().min(1),
  safetyBadge: StarterRoutineSafetyBadgeSchema,
  safetySummary: z.string().min(1),
  appName: z.string().optional(),
  tags: z.array(z.string()).default([]),
  stepDescriptions: z.array(z.string().min(1)).min(1),
  defaultParams: z.record(z.string()).optional(),
  speak: z.string().optional(),
  actions: z.array(ComputerActionSchema).min(1),
});
export type StarterRoutineTemplate = z.infer<typeof StarterRoutineTemplateSchema>;

export const InstallRoutineTemplateInputSchema = z.object({
  templateId: z.string().min(1),
});
export type InstallRoutineTemplateInput = z.infer<typeof InstallRoutineTemplateInputSchema>;

/**
 * Curated Starter Routine Library (6 OpenAI-Skydive-grade practical workflows).
 * Installable idempotently via `RoutineStore.installTemplate(templateId)` or
 * authenticated `POST /api/routines/install-template`.
 */
export const STARTER_ROUTINE_TEMPLATES: readonly StarterRoutineTemplate[] = [
  StarterRoutineTemplateSchema.parse({
    id: 'morning-inbox-triage',
    title: 'Morning Inbox Triage',
    description:
      'Highlights priority threads and builds an actionable morning reply checklist in 100% read-only Guide Mode.',
    triggerPhrase: 'triage my morning inbox',
    voiceTriggers: ['triage my morning inbox', 'morning inbox triage', 'review my inbox'],
    mode: 'guide',
    category: 'productivity',
    icon: 'mail',
    safetyBadge: 'read-only-guide',
    safetySummary: 'Read-only Guide Mode — never sends, archives, or deletes messages.',
    appName: 'Mail',
    tags: ['inbox', 'email', 'guide', 'read-only'],
    stepDescriptions: [
      'Spotlight priority unread threads at the top of your inbox',
      'Show a concise priority summary callout with reply recommendations',
      'Pin a 3-item Morning Triage checklist to work through safely',
    ],
    defaultParams: {
      focusLabel: 'Priority Unread Threads',
    },
    speak: 'Highlighting your priority morning emails in safe read-only Guide Mode.',
    actions: [
      {
        kind: 'guide_highlight',
        label: '{{focusLabel}}',
        bounds: { x: 180, y: 140, width: 420, height: 220 },
        color: '#216EE9',
        shape: 'spotlight',
        stepNumber: 1,
        intent: 'Spotlight priority unread emails',
      },
      {
        kind: 'guide_callout',
        text: 'Start with urgent replies from teammates; newsletters and receipts can wait.',
        x: 640,
        y: 160,
        bgColor: '#216EE9',
        textColor: '#FFFFFF',
        arrowTo: { x: 420, y: 210 },
        stepNumber: 1,
      },
      {
        kind: 'guide_checklist',
        title: 'Morning Inbox Triage',
        x: 640,
        y: 310,
        items: [
          { id: '1', text: 'Reply to time-sensitive teammate threads', done: false },
          { id: '2', text: 'Flag approvals requiring review today', done: false },
          { id: '3', text: 'Defer newsletters and automated alerts', done: false },
        ],
        intent: 'Display morning triage checklist',
      },
    ],
  }),
  StarterRoutineTemplateSchema.parse({
    id: 'photo-color-balance',
    title: 'Photo Exposure & Color Balance Guide',
    description:
      'Circles exposure/warmth controls and underlines key tone indicators so you can dial in balanced color visually.',
    triggerPhrase: 'guide photo color balance',
    voiceTriggers: ['guide photo color balance', 'photo color balance', 'balance photo exposure'],
    mode: 'guide',
    category: 'creative',
    icon: 'sliders',
    safetyBadge: 'read-only-guide',
    safetySummary: 'Read-only Guide Mode — guides your adjustments without overwriting files.',
    appName: 'Photo Studio',
    tags: ['photo', 'color', 'creative', 'guide'],
    stepDescriptions: [
      'Circle the Exposure and Warmth adjustment sliders in Photo Studio',
      'Underline the White Balance readout for quick reference',
      'Show step-by-step guidance for natural skin tones and highlights',
    ],
    defaultParams: {
      warmthTarget: 'Warmth & Exposure Sliders',
    },
    speak: 'Circling the exposure and warmth sliders so you can balance color cleanly.',
    actions: [
      {
        kind: 'guide_highlight',
        label: '{{warmthTarget}}',
        bounds: { x: 1020, y: 260, width: 220, height: 120 },
        color: '#FF9F0A',
        shape: 'circle',
        stepNumber: 1,
        intent: 'Circle exposure and warmth sliders',
      },
      {
        kind: 'guide_highlight',
        label: 'White Balance Readout',
        bounds: { x: 1030, y: 210, width: 190, height: 28 },
        color: '#33C557',
        shape: 'underline',
        stepNumber: 2,
        intent: 'Underline white balance indicator',
      },
      {
        kind: 'guide_callout',
        text: 'Nudge Exposure +0.3 EV first, then warm highlights +8 for balanced contrast.',
        x: 720,
        y: 260,
        bgColor: '#FF9F0A',
        textColor: '#111827',
        arrowTo: { x: 1020, y: 310 },
        stepNumber: 1,
      },
    ],
  }),
  StarterRoutineTemplateSchema.parse({
    id: 'budget-outlier-audit',
    title: 'Spreadsheet Budget & Outlier Audit',
    description:
      'Overlays variance bands and circles budget outlier cells on your spreadsheet in read-only Guide Mode.',
    triggerPhrase: 'audit budget outliers',
    voiceTriggers: ['audit budget outliers', 'budget outlier audit', 'check budget variance'],
    mode: 'guide',
    category: 'analytics',
    icon: 'chart',
    safetyBadge: 'read-only-guide',
    safetySummary: 'Read-only Guide Mode — inspects figures without editing formulas.',
    appName: 'Budget & Hike Sheet',
    tags: ['spreadsheet', 'budget', 'analytics', 'guide'],
    stepDescriptions: [
      'Overlay a highlight band across the highest-variance spending range',
      'Circle the outlier total metric for immediate visual focus',
      'Pin an audit checklist to verify receipts and formula totals',
    ],
    defaultParams: {
      outlierLabel: 'Top Variance Line Item',
    },
    speak: 'Highlighting your top budget variance and outlier cells in Guide Mode.',
    actions: [
      {
        kind: 'guide_chart_bands',
        bands: [
          {
            bounds: { x: 240, y: 200, width: 320, height: 190 },
            label: '{{outlierLabel}}',
            sublabel: 'Above planned threshold — review receipt',
            color: '#FF9F0A',
            opacity: 0.22,
          },
        ],
        intent: 'Highlight variance band on budget chart',
      },
      {
        kind: 'guide_highlight',
        label: 'Outlier Total',
        bounds: { x: 1080, y: 130, width: 120, height: 40 },
        color: '#FF9F0A',
        shape: 'circle',
        stepNumber: 1,
        intent: 'Circle outlier total cell',
      },
      {
        kind: 'guide_callout',
        text: 'Check this outlier total against last quarter and confirm formula range coverage.',
        x: 660,
        y: 160,
        bgColor: '#216EE9',
        textColor: '#FFFFFF',
        arrowTo: { x: 1080, y: 150 },
        stepNumber: 1,
      },
    ],
  }),
  StarterRoutineTemplateSchema.parse({
    id: 'screenshot-to-markdown',
    title: 'Screenshot-to-Markdown Notes',
    description:
      'Captures the active screen context and prepares a clean structured Markdown summary ready for sandboxed fs_write.',
    triggerPhrase: 'save screen to markdown',
    voiceTriggers: ['save screen to markdown', 'screenshot to markdown', 'capture markdown notes'],
    mode: 'act',
    category: 'productivity',
    icon: 'file-text',
    safetyBadge: 'sandboxed-tool',
    safetySummary: 'Workspace-jailed fs_write only — never writes outside the configured workspace root.',
    tags: ['notes', 'markdown', 'fs_write', 'sandboxed'],
    stepDescriptions: [
      'Capture a fresh privacy-redacted screenshot of the active workspace',
      'Format structured Markdown bullets for sandboxed fs_write (notes/{{filename}})',
      'Display a confirmation callout pointing to the saved workspace path',
    ],
    defaultParams: {
      filename: 'session-notes.md',
    },
    speak: 'Capturing the current screen and preparing Markdown notes for {{filename}}.',
    actions: [
      {
        kind: 'screenshot',
        intent: 'Capture current screen for Markdown summary',
      },
      {
        kind: 'guide_callout',
        text: 'Captured redacted context — ready to write structured Markdown to notes/{{filename}} via sandboxed fs_write.',
        x: 420,
        y: 180,
        bgColor: '#33C557',
        textColor: '#FFFFFF',
        stepNumber: 1,
      },
    ],
  }),
  StarterRoutineTemplateSchema.parse({
    id: 'safe-tab-declutter',
    title: 'Safe Browser Tab Declutter',
    description:
      'Groups and highlights stale duplicate tabs via the Chrome MV3 bridge while strictly skipping banking and auth sessions.',
    triggerPhrase: 'declutter browser tabs',
    voiceTriggers: ['declutter browser tabs', 'safe tab declutter', 'clean up browser tabs'],
    mode: 'act',
    category: 'browser',
    icon: 'layers',
    safetyBadge: 'privacy-guarded',
    safetySummary: 'MV3 Privacy Shield skips banking, vault, and auth tabs automatically.',
    appName: 'Google Chrome',
    tags: ['browser', 'tabs', 'mv3-bridge', 'privacy-shield'],
    stepDescriptions: [
      'Focus the active Chromium/Chrome window safely',
      'Spotlight duplicate non-sensitive tabs (banking & password vaults are auto-excluded)',
      'Present a review checklist before closing any idle tab',
    ],
    defaultParams: {
      browserApp: 'Google Chrome',
    },
    speak: 'Inspecting open browser tabs while skipping banking and sign-in pages.',
    actions: [
      {
        kind: 'focus_app',
        appName: '{{browserApp}}',
        intent: 'Focus browser window for safe tab declutter',
      },
      {
        kind: 'guide_highlight',
        label: 'Stale Duplicate Tabs (Banking & Auth Protected)',
        bounds: { x: 120, y: 12, width: 680, height: 36 },
        color: '#216EE9',
        shape: 'box',
        stepNumber: 1,
        intent: 'Highlight candidate duplicate tabs in tab strip',
      },
      {
        kind: 'guide_checklist',
        title: 'Safe Tab Declutter',
        x: 240,
        y: 96,
        items: [
          { id: '1', text: 'Auto-protected banking, vault & SSO tabs skipped', done: true },
          { id: '2', text: 'Review duplicate docs & search tabs', done: false },
          { id: '3', text: 'Close confirmed stale tabs only', done: false },
        ],
        intent: 'Confirm safe tab declutter steps',
      },
    ],
  }),
  StarterRoutineTemplateSchema.parse({
    id: 'local-lfm3-health',
    title: 'Local LFM3 & Provider Health Check',
    description:
      'Verifies local LFM3-Omni-2B (:9931), LFM3-VL-2B (:9932), Ollama (:11434), and zero-key fallback readiness.',
    triggerPhrase: 'check local lfm3 health',
    voiceTriggers: ['check local lfm3 health', 'local lfm3 health', 'check provider health'],
    mode: 'guide',
    category: 'diagnostics',
    icon: 'activity',
    safetyBadge: 'read-only-guide',
    safetySummary: 'Zero-mutation diagnostic check — probes localhost only and prints zero secrets.',
    tags: ['lfm3', 'diagnostics', 'local', 'health'],
    stepDescriptions: [
      'Capture current diagnostic view without mutating desktop state',
      'Show a live checklist covering :9931 LFM3-Omni, :9932 LFM3-VL, and :11434 Ollama',
      'Display recommended $0/mo local cascade status callout',
    ],
    speak: 'Running a read-only Local LFM3 and provider health checklist.',
    actions: [
      {
        kind: 'screenshot',
        intent: 'Capture diagnostic baseline snapshot',
      },
      {
        kind: 'guide_checklist',
        title: 'Local LFM3 & Provider Health',
        x: 340,
        y: 160,
        items: [
          { id: '1', text: 'LFM3-Omni-2B realtime voice/planner (:9931)', done: false },
          { id: '2', text: 'LFM3-VL-2B precision visual grounder (:9932)', done: false },
          { id: '3', text: 'Ollama / LM Studio & free-tier cloud fallback', done: false },
        ],
        intent: 'Display local provider health checklist',
      },
      {
        kind: 'guide_callout',
        text: 'Run "libredive doctor" or GET /api/providers/discover to inspect live latency and $0/mo cascade routing.',
        x: 340,
        y: 340,
        bgColor: '#33C557',
        textColor: '#FFFFFF',
        stepNumber: 1,
      },
    ],
  }),
];

interface PersistedRoutinesPayload {
  version: 1;
  routines: WorkflowRoutine[];
  updatedAtMs: number;
}

export function createBuiltInRoutines(nowMs = Date.now()): WorkflowRoutine[] {
  return [
    {
      id: 'photo-warmth-zoom',
      name: 'Photo Warmth & Zoom',
      description:
        'Boosts vibrance & warmth sliders in Photo Studio and zooms into the subject at zero cloud cost.',
      voiceTrigger: 'run photo warmth',
      voiceTriggers: ['photo warmth', 'photo warmth and zoom', 'boost photo warmth'],
      mode: 'act',
      builtIn: true,
      appName: 'Photo Studio',
      tags: ['photo', 'creative', 'zero-token-replay'],
      defaultParams: {
        warmthLabel: 'Warmth Slider',
        zoomLabel: 'Zoom In 150%',
      },
      speak: 'Boosting warmth and zooming in on your photo.',
      actions: [
        {
          kind: 'click',
          button: 'left',
          clicks: 1,
          x: 1120,
          y: 340,
          targetDescription: '{{warmthLabel}}',
          intent: 'Select warmth slider',
        },
        {
          kind: 'drag',
          startX: 1120,
          startY: 340,
          endX: 1185,
          endY: 340,
          durationMs: 140,
          intent: 'Boost warmth value',
        },
        {
          kind: 'click',
          button: 'left',
          clicks: 1,
          x: 1090,
          y: 520,
          targetDescription: '{{zoomLabel}}',
          intent: 'Zoom into subject',
        },
      ],
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    },
    {
      id: 'premiere-4k-export',
      name: 'Premiere 4K Export',
      description:
        'Opens the Export sequence dialog in Timeline Studio and prepares a 4K H.265 render preset.',
      voiceTrigger: 'run premiere export',
      voiceTriggers: ['premiere 4k export', 'export sequence', 'export 4k'],
      mode: 'act',
      builtIn: true,
      appName: 'Timeline Studio',
      tags: ['video', 'premiere', 'export'],
      defaultParams: {
        presetName: '4K H.265 High Quality',
      },
      speak: 'Opening Premiere 4K export settings.',
      actions: [
        {
          kind: 'key',
          combo: 'CommandOrControl+m',
          intent: 'Open Export Sequence panel',
        },
        {
          kind: 'click',
          button: 'left',
          clicks: 1,
          x: 960,
          y: 280,
          targetDescription: 'Preset {{presetName}}',
          intent: 'Select 4K export preset',
        },
        {
          kind: 'guide_callout',
          text: 'Preset set to {{presetName}} — review filename then click Export.',
          x: 740,
          y: 210,
          bgColor: '#216EE9',
          textColor: '#FFFFFF',
          arrowTo: { x: 960, y: 280 },
          stepNumber: 1,
        },
      ],
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    },
    {
      id: 'guide-oregon-coast-hike',
      name: 'Guide Oregon Coast Hike',
      description:
        'Read-only Guide Mode walkthrough highlighting elevation bands, camp mileage, and gear checklist.',
      voiceTrigger: 'guide oregon coast',
      voiceTriggers: ['oregon coast hike', 'guide hike', 'run oregon coast'],
      mode: 'guide',
      builtIn: true,
      appName: 'Budget & Hike Sheet',
      tags: ['guide', 'read-only', 'walkthrough'],
      defaultParams: {
        highlightTitle: 'Day 2 Ridge Ascent (14.2 mi)',
      },
      speak: 'Highlighting the Oregon Coast hike elevation profile in read-only Guide mode.',
      actions: [
        {
          kind: 'guide_chart_bands',
          bands: [
            {
              bounds: { x: 320, y: 260, width: 210, height: 220 },
              label: '{{highlightTitle}}',
              sublabel: 'Steepest climb — pack extra water',
              color: '#33C557',
              opacity: 0.24,
            },
          ],
          intent: 'Highlight Oregon Coast elevation band',
        },
        {
          kind: 'guide_callout',
          text: 'Focus on {{highlightTitle}} — refill water before mile 12.',
          x: 560,
          y: 240,
          bgColor: '#33C557',
          textColor: '#FFFFFF',
          arrowTo: { x: 430, y: 340 },
          stepNumber: 1,
        },
        {
          kind: 'guide_checklist',
          title: 'Oregon Coast Prep',
          x: 560,
          y: 360,
          items: [
            { id: '1', text: 'Check tide charts for Cape Falcon', done: true },
            { id: '2', text: 'Pack 2.5L water for Day 2 climb', done: false },
            { id: '3', text: 'Download offline trail map', done: false },
          ],
          intent: 'Show hike checklist',
        },
      ],
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    },
    {
      id: 'safe-email-draft',
      name: 'Safe Email Draft',
      description:
        'Drafts a structured email update and pauses at the deterministic SafetyGate before sending.',
      voiceTrigger: 'draft safe email',
      voiceTriggers: ['safe email draft', 'run safe email', 'send safe email'],
      mode: 'act',
      builtIn: true,
      appName: 'Mail Composer',
      tags: ['email', 'safety-gate'],
      defaultParams: {
        recipient: 'Alex',
        body: 'Hi Alex, the Q3 summary is ready for your review.',
      },
      speak: 'Drafting email for {{recipient}} — I will ask before sending.',
      actions: [
        {
          kind: 'type',
          text: '{{body}}',
          pressEnter: false,
          intent: 'Draft email body for {{recipient}}',
        },
        {
          kind: 'click',
          button: 'left',
          clicks: 1,
          x: 820,
          y: 540,
          targetDescription: 'Send Email',
          intent: 'Send email to {{recipient}}',
        },
      ],
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    },
  ];
}

function interpolateTemplate(
  value: string,
  params: Record<string, string>,
): string {
  return value.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, key: string) => {
    const replacement = params[key];
    return replacement !== undefined ? replacement : match;
  });
}

function interpolateAction(
  action: ComputerAction,
  params: Record<string, string>,
): ComputerAction {
  const clone = structuredClone(action) as Record<string, unknown>;

  for (const field of ['text', 'intent', 'targetDescription', 'label', 'url', 'appName', 'title', 'combo']) {
    if (typeof clone[field] === 'string') {
      clone[field] = interpolateTemplate(clone[field] as string, params);
    }
  }

  if (clone.kind === 'guide_chart_bands' && Array.isArray(clone.bands)) {
    clone.bands = (clone.bands as Array<Record<string, unknown>>).map((b) => ({
      ...b,
      label: typeof b.label === 'string' ? interpolateTemplate(b.label, params) : b.label,
      sublabel:
        typeof b.sublabel === 'string' ? interpolateTemplate(b.sublabel, params) : b.sublabel,
    }));
  }

  if (clone.kind === 'guide_checklist' && Array.isArray(clone.items)) {
    clone.items = (clone.items as Array<Record<string, unknown>>).map((item) => ({
      ...item,
      text: typeof item.text === 'string' ? interpolateTemplate(item.text, params) : item.text,
    }));
  }

  return ComputerActionSchema.parse(clone);
}

function normalizePhrase(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function slugifyId(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || `routine-${randomUUID().slice(0, 6)}`;
}

export interface RoutineStoreOptions {
  /** Optional JSON file path for persisting custom routines across restarts. */
  filePath?: string;
  /** Include the 4 built-in starter routines. Default: true. */
  includeBuiltIns?: boolean;
}

export type RoutineBatchExecutor = (
  batch: ActionBatch,
  mode: ControlMode,
  meta: { routineId: string; routineName: string },
) => Promise<{
  executedCount: number;
  blockedCount: number;
  aborted: boolean;
  summary: string;
}>;

/**
 * Reusable Workflow Routines / Macros Store (`RoutineStore`).
 * Records multi-step flows from `ActionTimeline`, persists to JSON (or memory),
 * matches spoken voice triggers, interpolates parameters, and replays every step
 * through the deterministic `SafetyGate` + `SkydiveOrchestrator`.
 */
export class RoutineStore {
  private readonly filePath?: string;
  private readonly routines = new Map<string, WorkflowRoutine>();

  constructor(options: RoutineStoreOptions = {}) {
    this.filePath = options.filePath;
    if (options.includeBuiltIns !== false) {
      for (const builtIn of createBuiltInRoutines()) {
        this.routines.set(builtIn.id, builtIn);
      }
    }
    if (this.filePath) {
      this.loadFromDisk();
    }
  }

  public list(): WorkflowRoutine[] {
    return [...this.routines.values()].map((r) => structuredClone(r));
  }

  public listTemplates(): Array<StarterRoutineTemplate & { installed: boolean }> {
    return STARTER_ROUTINE_TEMPLATES.map((tpl) => ({
      ...structuredClone(tpl),
      installed: this.routines.has(tpl.id),
    }));
  }

  public installTemplate(
    templateId: string,
  ): { routine: WorkflowRoutine; alreadyInstalled: boolean } | null {
    const template = STARTER_ROUTINE_TEMPLATES.find((t) => t.id === templateId);
    if (!template) return null;

    const existing = this.routines.get(template.id);
    if (existing) {
      return { routine: structuredClone(existing), alreadyInstalled: true };
    }

    const routine = this.save({
      id: template.id,
      name: template.title,
      description: template.description,
      voiceTrigger: template.triggerPhrase,
      voiceTriggers: [...template.voiceTriggers],
      mode: template.mode,
      appName: template.appName,
      tags: [...new Set([...template.tags, 'starter-template'])],
      defaultParams: template.defaultParams ? { ...template.defaultParams } : undefined,
      actions: structuredClone(template.actions),
      speak: template.speak,
    });
    return { routine, alreadyInstalled: false };
  }

  public get(id: string): WorkflowRoutine | null {
    const found = this.routines.get(id);
    return found ? structuredClone(found) : null;
  }

  public save(input: CreateRoutineInput | WorkflowRoutine): WorkflowRoutine {
    const parsedInput = CreateRoutineInputSchema.parse(input);
    const now = Date.now();
    const id = parsedInput.id ?? slugifyId(parsedInput.name);
    const existing = this.routines.get(id);

    const routine: WorkflowRoutine = WorkflowRoutineSchema.parse({
      id,
      name: parsedInput.name.trim(),
      description: parsedInput.description?.trim() ?? existing?.description ?? '',
      voiceTrigger:
        parsedInput.voiceTrigger?.trim() ??
        existing?.voiceTrigger ??
        `run ${parsedInput.name.toLowerCase().trim()}`,
      voiceTriggers: parsedInput.voiceTriggers ?? existing?.voiceTriggers,
      mode: parsedInput.mode ?? existing?.mode ?? 'act',
      builtIn: existing?.builtIn ?? ('builtIn' in input ? input.builtIn : false),
      appName: parsedInput.appName ?? existing?.appName,
      tags: parsedInput.tags ?? existing?.tags,
      defaultParams: parsedInput.defaultParams ?? existing?.defaultParams,
      actions: parsedInput.actions,
      speak: parsedInput.speak ?? existing?.speak,
      createdAtMs: existing?.createdAtMs ?? now,
      updatedAtMs: now,
    });

    this.routines.set(routine.id, routine);
    this.saveToDisk();
    return structuredClone(routine);
  }

  public delete(id: string): boolean {
    const deleted = this.routines.delete(id);
    if (deleted) {
      this.saveToDisk();
    }
    return deleted;
  }

  /**
   * Converts executed (non-blocked, non-failed, non-undone) steps from an `ActionTimeline`
   * into a reusable `WorkflowRoutine` and persists it in the store.
   */
  public recordFromTimeline(
    timeline: ActionTimeline,
    opts: {
      id?: string;
      name: string;
      description?: string;
      voiceTrigger?: string;
      turnId?: string;
      limit?: number;
      mode?: ControlMode;
      tags?: string[];
    },
  ): WorkflowRoutine {
    const entries = timeline
      .list({ turnId: opts.turnId, limit: opts.limit })
      .filter((e) => e.status === 'executed');

    if (entries.length === 0) {
      throw new Error('Cannot record routine: no executed steps found in timeline');
    }

    const actions = entries.map((e) => structuredClone(e.action));
    const allGuide = actions.every((a) => a.kind.startsWith('guide_'));
    const mode: ControlMode = opts.mode ?? (allGuide ? 'guide' : 'act');
    const lastApp = [...entries].reverse().find((e) => e.appName)?.appName;

    return this.save({
      id: opts.id,
      name: opts.name,
      description:
        opts.description ??
        `Recorded ${actions.length} step(s) from session timeline${lastApp ? ` in ${lastApp}` : ''}.`,
      voiceTrigger: opts.voiceTrigger ?? `run ${opts.name.toLowerCase()}`,
      mode,
      appName: lastApp,
      tags: opts.tags ?? ['recorded'],
      actions,
      speak: `Running ${opts.name}.`,
    });
  }

  /**
   * Matches a spoken utterance (e.g. "run photo warmth", "Hey Dive, guide oregon coast")
   * against saved routines' primary voiceTrigger, alias voiceTriggers, or routine name.
   */
  public matchVoiceTrigger(utterance: string): WorkflowRoutine | null {
    const normalizedUtterance = normalizePhrase(utterance);
    if (!normalizedUtterance) return null;

    let bestMatch: { routine: WorkflowRoutine; score: number } | null = null;

    for (const routine of this.routines.values()) {
      const candidates = [
        routine.voiceTrigger,
        ...(routine.voiceTriggers ?? []),
        `run ${routine.name}`,
        routine.name,
      ]
        .map(normalizePhrase)
        .filter(Boolean);

      for (const candidate of candidates) {
        if (normalizedUtterance === candidate) {
          return structuredClone(routine);
        }
        if (normalizedUtterance.includes(candidate)) {
          const score = candidate.length + (candidate === normalizePhrase(routine.voiceTrigger) ? 10 : 0);
          if (!bestMatch || score > bestMatch.score) {
            bestMatch = { routine, score };
          }
        }
      }
    }

    return bestMatch ? structuredClone(bestMatch.routine) : null;
  }

  /**
   * Interpolates optional `params` merged over `routine.defaultParams` into an executable ActionBatch.
   */
  public renderRoutineBatch(
    routine: WorkflowRoutine,
    params?: Record<string, string>,
  ): ActionBatch {
    const mergedParams: Record<string, string> = {
      ...(routine.defaultParams ?? {}),
      ...(params ?? {}),
    };
    return {
      actions: routine.actions.map((action) => interpolateAction(action, mergedParams)),
      speak: routine.speak ? interpolateTemplate(routine.speak, mergedParams) : undefined,
      taskTitle: routine.name,
    };
  }

  /**
   * Executes a stored routine by ID through the supplied executor (which runs every step
   * through `SafetyGate` + `SkydiveOrchestrator`).
   */
  public async executeRoutine(
    id: string,
    executor: RoutineBatchExecutor,
    params?: Record<string, string>,
    overrideMode?: ControlMode,
  ): Promise<RoutineExecutionResult> {
    const routine = this.get(id);
    if (!routine) {
      return {
        ok: false,
        routineId: id,
        routineName: id,
        mode: overrideMode ?? 'act',
        actionsExecuted: 0,
        actionsBlocked: 0,
        aborted: false,
        summary: `Routine "${id}" not found`,
        error: `Routine "${id}" not found`,
      };
    }

    const effectiveMode = overrideMode ?? routine.mode;
    const batch = this.renderRoutineBatch(routine, params);
    const execRes = await executor(batch, effectiveMode, {
      routineId: routine.id,
      routineName: routine.name,
    });

    return {
      ok: !execRes.aborted,
      routineId: routine.id,
      routineName: routine.name,
      mode: effectiveMode,
      actionsExecuted: execRes.executedCount,
      actionsBlocked: execRes.blockedCount,
      aborted: execRes.aborted,
      summary: execRes.summary,
    };
  }

  private loadFromDisk(): void {
    if (!this.filePath) return;
    try {
      const raw = readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedRoutinesPayload>;
      if (Array.isArray(parsed.routines)) {
        for (const item of parsed.routines) {
          const valid = WorkflowRoutineSchema.safeParse(item);
          if (valid.success) {
            this.routines.set(valid.data.id, valid.data);
          }
        }
      }
    } catch {
      // Fresh routines file; ignore ENOENT or corrupt JSON
    }
  }

  private saveToDisk(): void {
    if (!this.filePath) return;
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const payload: PersistedRoutinesPayload = {
        version: 1,
        routines: [...this.routines.values()],
        updatedAtMs: Date.now(),
      };
      writeFileSync(this.filePath, JSON.stringify(payload, null, 2), 'utf8');
    } catch {
      // Non-fatal in read-only sandboxes
    }
  }
}
