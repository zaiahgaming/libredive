import { randomUUID } from 'node:crypto';
import {
  DEFAULT_SKYDIVE_SETTINGS,
  type ComputerAction,
  type ControlMode,
  type SafetyRiskLevel,
  type SkydiveSettings,
} from '@libredive/shared';
import { SafetyGate } from './safety-gate.js';
import { WorkflowRoutineSchema } from './routines.js';
import type { SafetyGateVerdict, WorkflowRoutine } from './types.js';

export interface CompileRoutineOptions {
  id?: string;
  name?: string;
  voiceTrigger?: string;
  mode?: ControlMode;
  appName?: string;
  defaultParams?: Record<string, string>;
  settings?: SkydiveSettings;
  safetyGate?: SafetyGate;
}

export interface RoutineSafetyStepPreview {
  stepIndex: number;
  action: ComputerAction;
  verdict: SafetyGateVerdict;
  riskLevel: SafetyRiskLevel;
  matchedRule: string;
  title: string;
  description: string;
}

export interface RoutineSafetyPreview {
  overallVerdict: 'safe' | 'requires-confirmation' | 'blocked';
  safeCount: number;
  confirmCount: number;
  blockedCount: number;
  stepChecks: RoutineSafetyStepPreview[];
}

export interface CompiledRoutineResult {
  routine: WorkflowRoutine;
  extractedVariables: string[];
  safetyPreview: RoutineSafetyPreview;
  warnings: string[];
}

const VARIABLE_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

/**
 * Extracts unique `{{variable}}` placeholder names in order of appearance.
 */
export function extractTemplateVariables(text: string): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const match of text.matchAll(VARIABLE_RE)) {
    const key = match[1];
    if (key && !seen.has(key)) {
      seen.add(key);
      ordered.push(key);
    }
  }
  return ordered;
}

/**
 * Splits a natural-language workflow description into ordered atomic clauses while
 * keeping quoted strings and `{{variable}}` placeholders intact.
 */
function splitInstructionClauses(description: string): string[] {
  const normalized = description
    .replace(/\r\n/g, '\n')
    .replace(/(?:^|\n)\s*\d+[.)]\s+/g, '\n')
    .trim();

  if (!normalized) return [];

  const clauses: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;

  const flush = () => {
    const trimmed = current.trim();
    if (trimmed) {
      // Split unquoted "and then" / "then" boundaries inside clause
      const subParts = splitOnTemporalConnectors(trimmed);
      for (const part of subParts) {
        const cleaned = part.replace(/^(?:and\s+then|then|next|finally)\s+/i, '').trim();
        if (cleaned) clauses.push(cleaned);
      }
    }
    current = '';
  };

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]!;
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
    } else if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
    } else if (!inSingle && !inDouble && (ch === ',' || ch === ';' || ch === '\n')) {
      flush();
    } else {
      current += ch;
    }
  }
  flush();

  return clauses;
}

function splitOnTemporalConnectors(clause: string): string[] {
  // Avoid splitting inside quotes
  const parts: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < clause.length; i++) {
    const ch = clause[i]!;
    if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "'" && !inDouble) inSingle = !inSingle;

    if (!inSingle && !inDouble) {
      const slice = clause.slice(i);
      const match = slice.match(/^\s+(?:and\s+then|then)\s+/i);
      if (match) {
        if (current.trim()) parts.push(current.trim());
        current = '';
        i += match[0].length - 1;
        continue;
      }
    }
    current += ch;
  }

  if (current.trim()) parts.push(current.trim());
  return parts;
}

function stripWrappingQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function compileClause(
  clause: string,
  warnings: string[],
): ComputerAction[] {
  const trimmed = clause.trim();
  if (!trimmed) return [];

  // 1. Wait / Pause: "wait 500ms", "wait 1.5s", "pause 2 seconds"
  const waitMatch = trimmed.match(/^(?:wait|pause|sleep)(?:\s+for)?\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|seconds?)?$/i);
  if (waitMatch?.[1]) {
    const amount = Number(waitMatch[1]);
    const unit = (waitMatch[2] ?? 's').toLowerCase();
    const seconds = unit.startsWith('ms') || unit.startsWith('milli') ? amount / 1000 : amount;
    return [{ kind: 'wait', seconds: Number(seconds.toFixed(3)), intent: trimmed }];
  }

  // 2. Clear annotations / guides
  if (/^clear\s+(?:all\s+)?(?:annotations?|guides?|highlights?|callouts?)$/i.test(trimmed)) {
    return [{ kind: 'guide_clear', intent: trimmed }];
  }

  // 3. Guide highlight / callout
  const guideHighlightMatch = trimmed.match(/^(?:highlight|point\s+to|outline)\s+(.+)$/i);
  if (guideHighlightMatch?.[1]) {
    const target = stripWrappingQuotes(guideHighlightMatch[1]);
    return [
      {
        kind: 'guide_highlight',
        label: target,
        targetDescription: target,
        x: 640,
        y: 360,
        intent: trimmed,
      },
    ];
  }

  const guideCalloutMatch = trimmed.match(/^(?:guide|callout|annotate|explain|show\s+note)\s+(.+)$/i);
  if (guideCalloutMatch?.[1]) {
    const text = stripWrappingQuotes(guideCalloutMatch[1]);
    return [
      {
        kind: 'guide_callout',
        text,
        x: 520,
        y: 260,
        intent: trimmed,
      },
    ];
  }

  // 4. Boost/adjust sliders on an app (e.g. "Boost vibrance and warmth on Photo Studio")
  const boostMatch = trimmed.match(
    /^(?:boost|increase|adjust|raise|lower)\s+(.+?)(?:\s+(?:on|in)\s+(.+))?$/i,
  );
  if (boostMatch?.[1]) {
    const actions: ComputerAction[] = [];
    const appTarget = boostMatch[2]?.trim();
    if (appTarget) {
      actions.push({ kind: 'focus_app', appName: stripWrappingQuotes(appTarget), intent: `Focus ${appTarget}` });
    }
    const targets = boostMatch[1]
      .split(/\s+and\s+/i)
      .map((t) => stripWrappingQuotes(t.replace(/^(?:the\s+)/i, '').trim()))
      .filter(Boolean);
    targets.forEach((sliderName, idx) => {
      const y = 300 + idx * 52;
      actions.push({
        kind: 'drag',
        startX: 1110,
        startY: y,
        endX: 1175,
        endY: y,
        durationMs: 120,
        intent: `Adjust ${sliderName} slider`,
      });
    });
    return actions;
  }

  // 5. Open / Launch / Focus app or URL
  const openMatch = trimmed.match(/^(?:open|launch|go\s+to|navigate\s+to|focus|switch\s+to)\s+(.+)$/i);
  if (openMatch?.[1]) {
    const target = stripWrappingQuotes(openMatch[1]);
    if (/^https?:\/\//i.test(target) || /\.[a-z]{2,}(?:\/|$)/i.test(target)) {
      const url = /^https?:\/\//i.test(target) ? target : `https://${target}`;
      return [{ kind: 'open_url', url, intent: trimmed }];
    }
    return [{ kind: 'focus_app', appName: target, intent: trimmed }];
  }

  // 6. Click / Double-click / Right-click
  const clickMatch = trimmed.match(
    /^(double[\s-]?click|right[\s-]?click|click)(?:\s+on)?\s+(.+)$/i,
  );
  if (clickMatch?.[1] && clickMatch[2]) {
    const verb = clickMatch[1].toLowerCase();
    const target = stripWrappingQuotes(clickMatch[2]);
    return [
      {
        kind: 'click',
        button: verb.startsWith('right') ? 'right' : 'left',
        clicks: verb.startsWith('double') ? 2 : 1,
        targetDescription: target,
        intent: trimmed,
      },
    ];
  }

  // 7. Type / Write / Enter text
  const typeMatch = trimmed.match(
    /^(?:type|write|enter|input|fill(?:\s+in)?)\s+(.+?)(?:\s+and\s+press\s+enter)?$/i,
  );
  if (typeMatch?.[1]) {
    const pressEnter = /\band\s+press\s+enter$/i.test(trimmed);
    const text = stripWrappingQuotes(typeMatch[1]);
    return [{ kind: 'type', text, pressEnter, intent: trimmed }];
  }

  // 8. Press / Hotkey
  const keyMatch = trimmed.match(/^(?:press|hotkey|shortcut|hit)\s+(.+)$/i);
  if (keyMatch?.[1]) {
    const combo = stripWrappingQuotes(keyMatch[1])
      .replace(/\s*\+\s*/g, '+')
      .replace(/\bcmd\b/gi, 'CommandOrControl')
      .replace(/\bctrl\b/gi, 'Control');
    return [{ kind: 'key', combo, intent: trimmed }];
  }

  // 9. Scroll
  const scrollMatch = trimmed.match(/^scroll\s+(up|down|left|right)(?:\s+(\d+))?$/i);
  if (scrollMatch?.[1]) {
    const dir = scrollMatch[1].toLowerCase() as 'up' | 'down' | 'left' | 'right';
    const amount = scrollMatch[2] ? Math.max(1, Number(scrollMatch[2])) : 3;
    return [{ kind: 'scroll', direction: dir, amount, intent: trimmed }];
  }

  // 10. Zoom in / out
  const zoomMatch = trimmed.match(/^zoom\s+(in|out)(?:\s+on\s+(.+))?$/i);
  if (zoomMatch?.[1]) {
    const dir = zoomMatch[1].toLowerCase();
    return [
      {
        kind: 'key',
        combo: dir === 'in' ? 'CommandOrControl+=' : 'CommandOrControl+-',
        intent: trimmed,
      },
    ];
  }

  // 11. Screenshot
  if (/^(?:take\s+(?:a\s+)?)?screenshot$/i.test(trimmed)) {
    return [{ kind: 'screenshot', intent: trimmed }];
  }

  // Fallback: emit a semantic click target or warning so compilation remains deterministic
  warnings.push(`Interpreted unrecognized clause "${trimmed}" as semantic click target.`);
  return [
    {
      kind: 'click',
      button: 'left',
      clicks: 1,
      targetDescription: trimmed,
      intent: trimmed,
    },
  ];
}

/**
 * Runs a deterministic dry-run SafetyGate pre-check on every step of a compiled routine
 * WITHOUT dispatching any OS input.
 */
export function previewRoutineSafety(
  routine: WorkflowRoutine,
  options?: { settings?: SkydiveSettings; safetyGate?: SafetyGate; mode?: ControlMode },
): RoutineSafetyPreview {
  const gate = options?.safetyGate ?? new SafetyGate();
  const settings = options?.settings ?? DEFAULT_SKYDIVE_SETTINGS;
  const mode = options?.mode ?? routine.mode;

  const stepChecks: RoutineSafetyStepPreview[] = [];
  let safeCount = 0;
  let confirmCount = 0;
  let blockedCount = 0;

  routine.actions.forEach((action, stepIndex) => {
    const evaluation = gate.evaluateAction(action, {
      controlMode: mode,
      settings,
    });
    if (evaluation.verdict === 'block') blockedCount++;
    else if (evaluation.verdict === 'confirm') confirmCount++;
    else safeCount++;

    stepChecks.push({
      stepIndex,
      action,
      verdict: evaluation.verdict,
      riskLevel: evaluation.riskLevel,
      matchedRule: evaluation.matchedRule,
      title: evaluation.title,
      description: evaluation.description,
    });
  });

  const overallVerdict: RoutineSafetyPreview['overallVerdict'] =
    blockedCount > 0
      ? 'blocked'
      : confirmCount > 0
        ? 'requires-confirmation'
        : 'safe';

  return {
    overallVerdict,
    safeCount,
    confirmCount,
    blockedCount,
    stepChecks,
  };
}

/**
 * Compiles a plain-English multi-step workflow description (including `{{variable}}`
 * placeholders) into a validated `WorkflowRoutine` with deterministic dry-run safety preview.
 */
export function compileNaturalLanguageRoutine(
  description: string,
  options: CompileRoutineOptions = {},
): CompiledRoutineResult {
  const trimmed = description.trim();
  if (!trimmed) {
    throw new Error('Routine description cannot be empty');
  }

  const warnings: string[] = [];
  const extractedVariables = extractTemplateVariables(trimmed);
  const clauses = splitInstructionClauses(trimmed);
  const actions: ComputerAction[] = [];

  for (const clause of clauses) {
    actions.push(...compileClause(clause, warnings));
  }

  if (actions.length === 0) {
    throw new Error('Could not compile any executable actions from description');
  }

  const allGuide = actions.every((a) => a.kind.startsWith('guide_'));
  const inferredMode: ControlMode = options.mode ?? (allGuide ? 'guide' : 'act');

  const inferredApp =
    options.appName ??
    (() => {
      const focusAction = actions.find((a) => a.kind === 'focus_app');
      return focusAction && focusAction.kind === 'focus_app' && !focusAction.appName.includes('{{')
        ? focusAction.appName
        : undefined;
    })();

  const defaultName =
    options.name?.trim() ||
    trimmed
      .replace(VARIABLE_RE, '$1')
      .replace(/[^a-zA-Z0-9\s]+/g, ' ')
      .trim()
      .split(/\s+/)
      .slice(0, 5)
      .join(' ') ||
    'Compiled Routine';

  const slug = defaultName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

  const defaultParams: Record<string, string> = {};
  for (const v of extractedVariables) {
    defaultParams[v] = options.defaultParams?.[v] ?? `{{${v}}}`;
  }
  if (options.defaultParams) {
    for (const [k, val] of Object.entries(options.defaultParams)) {
      defaultParams[k] = val;
    }
  }

  const now = Date.now();
  const routine = WorkflowRoutineSchema.parse({
    id: options.id ?? (slug || `compiled-${randomUUID().slice(0, 6)}`),
    name: defaultName,
    description: trimmed,
    voiceTrigger: options.voiceTrigger?.trim() || `run ${defaultName.toLowerCase()}`,
    mode: inferredMode,
    builtIn: false,
    appName: inferredApp,
    tags: ['compiled', ...(extractedVariables.length > 0 ? ['parameterized'] : [])],
    defaultParams: Object.keys(defaultParams).length > 0 ? defaultParams : undefined,
    actions,
    speak: `Running ${defaultName}.`,
    createdAtMs: now,
    updatedAtMs: now,
  });

  const safetyPreview = previewRoutineSafety(routine, {
    settings: options.settings,
    safetyGate: options.safetyGate,
    mode: inferredMode,
  });

  return {
    routine,
    extractedVariables,
    safetyPreview,
    warnings,
  };
}
