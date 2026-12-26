import {
  mapToLogicalScreen,
  type AccessibilityElement,
  type ChatMessage,
  type ComputerAction,
  type CoordinateSpace,
  type ModifierKey,
  type SafetyDecisionVerdict,
  type ToolDefinition,
} from '@libredive/shared';

export interface ScreenContext {
  width: number;
  height: number;
  screenshotWidth: number;
  screenshotHeight: number;
}

// ============================================================================
// Canonical Universal Desktop Tools (For Non-Native-CUA & Local Models)
// ============================================================================

export const UNIVERSAL_DESKTOP_TOOLS: ToolDefinition[] = [
  {
    name: 'desktop_click',
    description:
      'Click a UI element by Set-of-Mark/A11y element_id, target_description, or (x, y) coordinates.',
    parameters: {
      type: 'object',
      properties: {
        element_id: { type: 'integer', description: 'Numbered Set-of-Mark / A11y element ID' },
        target_description: { type: 'string', description: 'Semantic label of target element' },
        x: { type: 'number', description: 'X coordinate (if no element_id)' },
        y: { type: 'number', description: 'Y coordinate (if no element_id)' },
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        clicks: { type: 'integer', enum: [1, 2, 3] },
        intent: { type: 'string', description: 'Short status description for user pill' },
      },
    },
  },
  {
    name: 'desktop_type',
    description: 'Type text into the currently focused input field.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        press_enter: { type: 'boolean' },
        intent: { type: 'string' },
      },
      required: ['text'],
    },
  },
  {
    name: 'desktop_key',
    description: 'Press a keyboard shortcut or key combination (e.g. "ctrl+s", "Return", "cmd+c").',
    parameters: {
      type: 'object',
      properties: {
        combo: { type: 'string' },
        repeat: { type: 'integer' },
        intent: { type: 'string' },
      },
      required: ['combo'],
    },
  },
  {
    name: 'desktop_scroll',
    description: 'Scroll at the current cursor or target element.',
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        amount: { type: 'number' },
        element_id: { type: 'integer' },
        x: { type: 'number' },
        y: { type: 'number' },
        intent: { type: 'string' },
      },
      required: ['direction'],
    },
  },
  {
    name: 'desktop_drag',
    description: 'Drag from start coordinates to end coordinates.',
    parameters: {
      type: 'object',
      properties: {
        start_x: { type: 'number' },
        start_y: { type: 'number' },
        end_x: { type: 'number' },
        end_y: { type: 'number' },
        intent: { type: 'string' },
      },
      required: ['start_x', 'start_y', 'end_x', 'end_y'],
    },
  },
  {
    name: 'desktop_wait',
    description: 'Pause execution briefly while UI updates.',
    parameters: {
      type: 'object',
      properties: {
        seconds: { type: 'number' },
        intent: { type: 'string' },
      },
      required: ['seconds'],
    },
  },
  {
    name: 'guide_highlight',
    description: 'Highlight an on-screen element in Guide Mode without clicking it.',
    parameters: {
      type: 'object',
      properties: {
        element_id: { type: 'integer' },
        target_description: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        label: { type: 'string' },
        step_number: { type: 'integer' },
      },
      required: ['label'],
    },
  },
  {
    name: 'guide_callout',
    description: 'Place a floating instructional callout pill with optional arrow in Guide Mode.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        arrow_x: { type: 'number' },
        arrow_y: { type: 'number' },
        step_number: { type: 'integer' },
      },
      required: ['text', 'x', 'y'],
    },
  },
  {
    name: 'computer_act',
    description: 'Execute an optimistic batch of sequential desktop actions.',
    parameters: {
      type: 'object',
      properties: {
        actions: {
          type: 'array',
          items: { type: 'object' },
        },
        speak: { type: 'string' },
        task_title: { type: 'string' },
      },
      required: ['actions'],
    },
  },
];

// ============================================================================
// Coordinate & Modifier Helpers
// ============================================================================

function toLogicalCoord(
  x: number,
  y: number,
  space: CoordinateSpace,
  screen?: ScreenContext,
): { x: number; y: number } {
  if (!screen || space === 'som-element-id' || space === 'none') {
    return { x: Math.round(x), y: Math.round(y) };
  }
  return mapToLogicalScreen(
    x,
    y,
    space,
    screen.screenshotWidth,
    screen.screenshotHeight,
    screen.width,
    screen.height,
  );
}

function parseModifiers(raw: unknown): ModifierKey[] | undefined {
  if (!raw) return undefined;
  const list = Array.isArray(raw)
    ? raw.map((v) => String(v).toLowerCase())
    : String(raw)
        .toLowerCase()
        .split(/[+\s,]+/)
        .filter(Boolean);
  const out: ModifierKey[] = [];
  for (const item of list) {
    if (item === 'shift') out.push('shift');
    else if (item === 'ctrl' || item === 'control') out.push('ctrl');
    else if (item === 'alt' || item === 'option') out.push('alt');
    else if (item === 'super' || item === 'meta' || item === 'cmd' || item === 'command') {
      out.push('super');
    }
  }
  return out.length > 0 ? out : undefined;
}

function asNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function asPositiveInt(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined;
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

// ============================================================================
// 1. Anthropic computer_toolset_20260801 Translator
// ============================================================================

export function translateAnthropicComputerToolUse(
  name: string,
  input: Record<string, unknown>,
  screen?: ScreenContext,
): ComputerAction | null {
  const coord = Array.isArray(input.coordinate) ? input.coordinate : undefined;
  const rawX = asNumber(coord?.[0] ?? input.x);
  const rawY = asNumber(coord?.[1] ?? input.y);
  const mapped =
    rawX !== undefined && rawY !== undefined
      ? toLogicalCoord(rawX, rawY, 'screenshot-pixels', screen)
      : undefined;

  switch (name) {
    case 'screenshot':
      return { kind: 'screenshot' };

    case 'cursor_position':
      return { kind: 'cursor_position' };

    case 'zoom': {
      const region = Array.isArray(input.region) ? input.region : [];
      if (region.length === 4 && region.every((n) => typeof n === 'number')) {
        const p0 = toLogicalCoord(region[0] as number, region[1] as number, 'screenshot-pixels', screen);
        const p1 = toLogicalCoord(region[2] as number, region[3] as number, 'screenshot-pixels', screen);
        return { kind: 'zoom', region: [p0.x, p0.y, p1.x, p1.y], intent: asString(input.intent) };
      }
      return null;
    }

    case 'left_click':
    case 'right_click':
    case 'middle_click':
    case 'double_click':
    case 'triple_click': {
      const button: 'left' | 'right' | 'middle' =
        name === 'right_click' ? 'right' : name === 'middle_click' ? 'middle' : 'left';
      const clicks: 1 | 2 | 3 =
        name === 'double_click' ? 2 : name === 'triple_click' ? 3 : 1;
      return {
        kind: 'click',
        button,
        clicks,
        x: mapped?.x,
        y: mapped?.y,
        modifiers: parseModifiers(input.text ?? input.modifiers),
        intent: asString(input.intent),
      };
    }

    case 'mouse_move':
      if (!mapped) return null;
      return { kind: 'move', x: mapped.x, y: mapped.y, intent: asString(input.intent) };

    case 'left_click_drag': {
      const startCoord = Array.isArray(input.start_coordinate) ? input.start_coordinate : [];
      const sx = asNumber(startCoord[0]);
      const sy = asNumber(startCoord[1]);
      if (sx === undefined || sy === undefined || !mapped) return null;
      const start = toLogicalCoord(sx, sy, 'screenshot-pixels', screen);
      return {
        kind: 'drag',
        startX: start.x,
        startY: start.y,
        endX: mapped.x,
        endY: mapped.y,
        modifiers: parseModifiers(input.modifiers),
        intent: asString(input.intent),
      };
    }

    case 'left_mouse_down':
      return { kind: 'mouse_down', button: 'left' };

    case 'left_mouse_up':
      return { kind: 'mouse_up', button: 'left' };

    case 'scroll': {
      const dir = String(input.scroll_direction ?? input.direction ?? 'down').toLowerCase();
      const direction: 'up' | 'down' | 'left' | 'right' =
        dir === 'up' || dir === 'down' || dir === 'left' || dir === 'right' ? dir : 'down';
      const amount = Math.max(1, asNumber(input.scroll_amount ?? input.amount) ?? 3);
      return {
        kind: 'scroll',
        direction,
        amount,
        x: mapped?.x,
        y: mapped?.y,
        intent: asString(input.intent),
      };
    }

    case 'type': {
      const text = typeof input.text === 'string' ? input.text : '';
      return { kind: 'type', text, intent: asString(input.intent) };
    }

    case 'key': {
      const combo = asString(input.text ?? input.combo);
      if (!combo) return null;
      return {
        kind: 'key',
        combo,
        repeat: asPositiveInt(input.repeat),
        intent: asString(input.intent),
      };
    }

    case 'hold_key': {
      const combo = asString(input.text ?? input.combo);
      if (!combo) return null;
      return {
        kind: 'key',
        combo,
        holdSeconds: Math.max(0, asNumber(input.duration) ?? 0.5),
        intent: asString(input.intent),
      };
    }

    case 'wait':
      return {
        kind: 'wait',
        seconds: Math.max(0, asNumber(input.duration ?? input.seconds) ?? 1),
        intent: asString(input.intent),
      };

    default:
      return null;
  }
}

// ============================================================================
// 2. Google Gemini Computer Use (0..1000 Normalized Coords) Translator
// ============================================================================

export function translateGeminiComputerUseAction(
  name: string,
  args: Record<string, unknown>,
  screen?: ScreenContext,
): { action: ComputerAction; safetyDecision?: SafetyDecisionVerdict } | null {
  const rawSafety = args.safety_decision ?? args.safetyDecision;
  const safetyDecision: SafetyDecisionVerdict | undefined =
    rawSafety === 'allowed' || rawSafety === 'require_confirmation' || rawSafety === 'blocked'
      ? rawSafety
      : typeof rawSafety === 'object' && rawSafety !== null && 'decision' in rawSafety
        ? ((rawSafety as { decision?: unknown }).decision === 'require_confirmation'
            ? 'require_confirmation'
            : (rawSafety as { decision?: unknown }).decision === 'blocked'
              ? 'blocked'
              : 'allowed')
        : undefined;

  const rawX = asNumber(args.x);
  const rawY = asNumber(args.y);
  const mapped =
    rawX !== undefined && rawY !== undefined
      ? toLogicalCoord(rawX, rawY, 'normalized-1000', screen)
      : undefined;
  const intent = asString(args.intent);

  let action: ComputerAction | null = null;

  switch (name) {
    case 'click':
    case 'click_at':
    case 'double_click':
    case 'right_click':
    case 'triple_click': {
      const button: 'left' | 'right' | 'middle' =
        name === 'right_click' || args.button === 'right'
          ? 'right'
          : args.button === 'middle'
            ? 'middle'
            : 'left';
      const clicks: 1 | 2 | 3 =
        name === 'double_click' || args.clicks === 2
          ? 2
          : name === 'triple_click' || args.clicks === 3
            ? 3
            : 1;
      action = {
        kind: 'click',
        button,
        clicks,
        x: mapped?.x,
        y: mapped?.y,
        elementId: asPositiveInt(args.element_id),
        targetDescription: asString(args.target_description),
        intent,
      };
      break;
    }

    case 'hover_at':
    case 'move':
      if (mapped) {
        action = { kind: 'move', x: mapped.x, y: mapped.y, intent };
      }
      break;

    case 'type_text':
    case 'type_text_at': {
      const text = typeof args.text === 'string' ? args.text : '';
      action = {
        kind: 'type',
        text,
        pressEnter: Boolean(args.press_enter ?? args.pressEnter),
        intent,
      };
      break;
    }

    case 'key_combination':
    case 'key': {
      const rawKeys = args.keys ?? args.combo;
      const combo = Array.isArray(rawKeys) ? rawKeys.join('+') : asString(rawKeys);
      if (combo) {
        action = { kind: 'key', combo, intent };
      }
      break;
    }

    case 'scroll':
    case 'scroll_at':
    case 'scroll_document': {
      const dir = String(args.direction ?? 'down').toLowerCase();
      const direction: 'up' | 'down' | 'left' | 'right' =
        dir === 'up' || dir === 'down' || dir === 'left' || dir === 'right' ? dir : 'down';
      const amount = Math.max(1, asNumber(args.magnitude ?? args.amount) ?? 3);
      action = { kind: 'scroll', direction, amount, x: mapped?.x, y: mapped?.y, intent };
      break;
    }

    case 'drag_and_drop': {
      const sx = asNumber(args.start_x ?? args.x);
      const sy = asNumber(args.start_y ?? args.y);
      const ex = asNumber(args.end_x ?? args.destination_x);
      const ey = asNumber(args.end_y ?? args.destination_y);
      if (sx !== undefined && sy !== undefined && ex !== undefined && ey !== undefined) {
        const start = toLogicalCoord(sx, sy, 'normalized-1000', screen);
        const end = toLogicalCoord(ex, ey, 'normalized-1000', screen);
        action = {
          kind: 'drag',
          startX: start.x,
          startY: start.y,
          endX: end.x,
          endY: end.y,
          intent,
        };
      }
      break;
    }

    case 'navigate':
    case 'open_url': {
      const url = asString(args.url);
      if (url) action = { kind: 'open_url', url, intent };
      break;
    }

    case 'wait_5_seconds':
    case 'wait':
      action = { kind: 'wait', seconds: Math.max(0, asNumber(args.seconds) ?? 2), intent };
      break;

    case 'screenshot':
      action = { kind: 'screenshot', intent };
      break;

    default:
      break;
  }

  return action ? { action, safetyDecision } : null;
}

// ============================================================================
// 3. Generic Universal Tool Call -> ComputerAction Translator
// ============================================================================

export function translateToolCallToComputerActions(
  name: string,
  args: Record<string, unknown>,
  screen?: ScreenContext,
  coordSpace: CoordinateSpace = 'screenshot-pixels',
): ComputerAction[] {
  const intent = asString(args.intent);

  if (name === 'computer_act' && Array.isArray(args.actions)) {
    const batch: ComputerAction[] = [];
    for (const item of args.actions) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const actionKind = asString(rec.kind ?? rec.action ?? rec.type);
        if (actionKind) {
          batch.push(
            ...translateToolCallToComputerActions(actionKind, rec, screen, coordSpace),
          );
        }
      }
    }
    return batch;
  }

  const rawX = asNumber(args.x);
  const rawY = asNumber(args.y);
  const mapped =
    rawX !== undefined && rawY !== undefined
      ? toLogicalCoord(rawX, rawY, coordSpace, screen)
      : undefined;

  switch (name) {
    case 'desktop_click':
    case 'click_element':
    case 'click': {
      const btn = asString(args.button);
      const button: 'left' | 'right' | 'middle' =
        btn === 'right' || btn === 'middle' ? btn : 'left';
      const clicks: 1 | 2 | 3 = args.clicks === 2 ? 2 : args.clicks === 3 ? 3 : 1;
      return [
        {
          kind: 'click',
          button,
          clicks,
          x: mapped?.x,
          y: mapped?.y,
          elementId: asPositiveInt(args.element_id ?? args.elementId ?? args.ref_id),
          targetDescription: asString(args.target_description ?? args.targetDescription),
          modifiers: parseModifiers(args.modifiers),
          intent,
        },
      ];
    }

    case 'desktop_type':
    case 'type':
      return [
        {
          kind: 'type',
          text: typeof args.text === 'string' ? args.text : '',
          pressEnter: Boolean(args.press_enter ?? args.pressEnter),
          intent,
        },
      ];

    case 'desktop_key':
    case 'key': {
      const combo = asString(args.combo ?? args.keys ?? args.key);
      if (!combo) return [];
      return [
        {
          kind: 'key',
          combo,
          repeat: asPositiveInt(args.repeat),
          holdSeconds: asNumber(args.hold_seconds ?? args.holdSeconds),
          intent,
        },
      ];
    }

    case 'desktop_scroll':
    case 'scroll': {
      const dir = String(args.direction ?? 'down').toLowerCase();
      const direction: 'up' | 'down' | 'left' | 'right' =
        dir === 'up' || dir === 'down' || dir === 'left' || dir === 'right' ? dir : 'down';
      return [
        {
          kind: 'scroll',
          direction,
          amount: Math.max(1, asNumber(args.amount) ?? 3),
          x: mapped?.x,
          y: mapped?.y,
          elementId: asPositiveInt(args.element_id ?? args.elementId),
          intent,
        },
      ];
    }

    case 'desktop_drag':
    case 'drag': {
      const fromObj = args.from && typeof args.from === 'object' ? (args.from as Record<string, unknown>) : undefined;
      const toObj = args.to && typeof args.to === 'object' ? (args.to as Record<string, unknown>) : undefined;
      const sx = asNumber(args.start_x ?? args.startX ?? fromObj?.x);
      const sy = asNumber(args.start_y ?? args.startY ?? fromObj?.y);
      const ex = asNumber(args.end_x ?? args.endX ?? toObj?.x);
      const ey = asNumber(args.end_y ?? args.endY ?? toObj?.y);
      if (sx === undefined || sy === undefined || ex === undefined || ey === undefined) return [];
      const start = toLogicalCoord(sx, sy, coordSpace, screen);
      const end = toLogicalCoord(ex, ey, coordSpace, screen);
      return [
        {
          kind: 'drag',
          startX: start.x,
          startY: start.y,
          endX: end.x,
          endY: end.y,
          intent,
        },
      ];
    }

    case 'desktop_wait':
    case 'wait':
      return [{ kind: 'wait', seconds: Math.max(0, asNumber(args.seconds) ?? 1), intent }];

    case 'desktop_observe':
    case 'screenshot':
      return [{ kind: 'screenshot', intent }];

    case 'open_url': {
      const url = asString(args.url);
      return url ? [{ kind: 'open_url', url, intent }] : [];
    }

    case 'focus_app': {
      const appName = asString(args.app_name ?? args.appName);
      return appName ? [{ kind: 'focus_app', appName, intent }] : [];
    }

    case 'guide_highlight':
      return [
        {
          kind: 'guide_highlight',
          x: mapped?.x,
          y: mapped?.y,
          elementId: asPositiveInt(args.element_id ?? args.elementId),
          targetDescription: asString(args.target_description ?? args.targetDescription),
          label: asString(args.label) ?? 'Look here',
          stepNumber: asPositiveInt(args.step_number ?? args.stepNumber),
          color: asString(args.color),
          intent,
        },
      ];

    case 'guide_callout': {
      const text = asString(args.text);
      if (!text || !mapped) return [];
      const ax = asNumber(args.arrow_x ?? args.arrowX);
      const ay = asNumber(args.arrow_y ?? args.arrowY);
      const arrowTo =
        ax !== undefined && ay !== undefined
          ? toLogicalCoord(ax, ay, coordSpace, screen)
          : undefined;
      return [
        {
          kind: 'guide_callout',
          text,
          x: mapped.x,
          y: mapped.y,
          arrowTo,
          bgColor: asString(args.bg_color ?? args.bgColor),
          textColor: asString(args.text_color ?? args.textColor),
          stepNumber: asPositiveInt(args.step_number ?? args.stepNumber),
          intent,
        },
      ];
    }

    case 'guide_clear':
      return [{ kind: 'guide_clear', annotationId: asString(args.annotation_id ?? args.annotationId) }];

    default: {
      // Also check Anthropic or Gemini native tool names if passed generically
      const anthropic = translateAnthropicComputerToolUse(name, args, screen);
      if (anthropic) return [anthropic];
      const gemini = translateGeminiComputerUseAction(name, args, screen);
      if (gemini) return [gemini.action];
      return [];
    }
  }
}

// ============================================================================
// 4. Constrained JSON-Action Fallback (For Non-Tool-Calling / Small Models)
// ============================================================================

export function parseJsonActionFallback(
  text: string,
  screen?: ScreenContext,
  coordSpace: CoordinateSpace = 'screenshot-pixels',
): ComputerAction[] {
  const candidates: string[] = [];

  // 1. Fenced JSON code blocks
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(text)) !== null) {
    if (match[1]) candidates.push(match[1].trim());
  }

  // 2. Raw JSON object / array if no fenced blocks matched
  if (candidates.length === 0) {
    const trimmed = text.trim();
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
    }
  }

  const actions: ComputerAction[] = [];
  for (const raw of candidates) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          actions.push(...extractActionsFromObject(item, screen, coordSpace));
        }
      } else {
        actions.push(...extractActionsFromObject(parsed, screen, coordSpace));
      }
    } catch {
      // Ignore malformed non-JSON snippets
    }
  }
  return actions;
}

function extractActionsFromObject(
  obj: unknown,
  screen?: ScreenContext,
  coordSpace: CoordinateSpace = 'screenshot-pixels',
): ComputerAction[] {
  if (!obj || typeof obj !== 'object') return [];
  const rec = obj as Record<string, unknown>;

  if (Array.isArray(rec.actions)) {
    return translateToolCallToComputerActions('computer_act', rec, screen, coordSpace);
  }
  const actionName = asString(rec.action ?? rec.kind ?? rec.tool ?? rec.name);
  if (!actionName) return [];

  const innerArgs =
    rec.arguments && typeof rec.arguments === 'object'
      ? (rec.arguments as Record<string, unknown>)
      : rec;
  return translateToolCallToComputerActions(actionName, innerArgs, screen, coordSpace);
}

// ============================================================================
// 5. Accessibility Prompt Formatter & LFM3-Omni 32K Distant Screenshot Folding
// ============================================================================

export function formatAccessibilityElementsForPrompt(
  elements: readonly AccessibilityElement[],
  maxElements = 80,
  opts?: { includeCoords?: boolean },
): string {
  const limited = elements.slice(0, maxElements);
  const lines = limited.map((el) => {
    const posPart = opts?.includeCoords
      ? ` pos=(${Math.round(el.bounds.x + el.bounds.width / 2)},${Math.round(el.bounds.y + el.bounds.height / 2)})`
      : '';
    const valPart =
      el.isSensitive
        ? ' value="[REDACTED]"'
        : el.value
          ? ` value="${el.value.slice(0, 48)}"`
          : '';
    const state = el.enabled ? '' : ' [disabled]';
    return `id=${el.id} role=${el.role} name="${el.name}"${posPart}${valPart}${state}`;
  });
  return `Visible UI elements (${limited.length}/${elements.length}) — pass the integer \`id\` as \`element_id\`:\n${lines.join('\n')}`;
}

/**
 * Keeps at most `maxScreenshots` (default 2) most recent screenshot image parts
 * in message history, folding older screenshots into 1-line text placeholders.
 * Essential for LFM3-Omni-2B's 32K context window!
 */
export function foldDistantScreenshots(
  messages: readonly ChatMessage[],
  maxScreenshots = 2,
): ChatMessage[] {
  // Locate all image parts chronologically
  const imagePositions: Array<{ msgIdx: number; partIdx: number }> = [];
  for (let m = 0; m < messages.length; m++) {
    const msg = messages[m];
    if (!msg) continue;
    for (let p = 0; p < msg.content.length; p++) {
      if (msg.content[p]?.type === 'image') {
        imagePositions.push({ msgIdx: m, partIdx: p });
      }
    }
  }

  if (imagePositions.length <= maxScreenshots) {
    return messages.map((m) => ({ ...m, content: [...m.content] }));
  }

  const keepSet = new Set(
    imagePositions
      .slice(-Math.max(0, maxScreenshots))
      .map((pos) => `${pos.msgIdx}:${pos.partIdx}`),
  );

  return messages.map((msg, mIdx) => ({
    ...msg,
    content: msg.content.map((part, pIdx) => {
      if (part.type === 'image' && !keepSet.has(`${mIdx}:${pIdx}`)) {
        return {
          type: 'text' as const,
          text: `[Earlier screenshot ${part.width}x${part.height} folded to preserve context window]`,
        };
      }
      return part;
    }),
  }));
}

/**
 * Strips raw `<tool_call>...</tool_call>` XML leaked by some local omni models from spoken text
 * WITHOUT trimming leading/trailing spaces (critical for BPE token deltas!).
 */
export function stripToolCallXml(text: string): string {
  return text.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '');
}

export interface StreamingXmlStripper {
  push(delta: string): string;
  flush(): string;
  reset(): void;
}

const TOOL_CALL_OPEN = '<tool_call>';
const TOOL_CALL_CLOSE = '</tool_call>';

/**
 * Stateful streaming filter that removes `<tool_call>...</tool_call>` blocks across
 * arbitrary BPE token boundaries while preserving every single whitespace character
 * outside tool-call XML tags (fixes P0-1 from live LFM3-Omni verification).
 */
export function createToolCallXmlStripper(): StreamingXmlStripper {
  let pending = '';
  let insideToolCall = false;

  function longestPartialSuffix(text: string, tag: string): number {
    const lowerText = text.toLowerCase();
    const maxLen = Math.min(text.length, tag.length - 1);
    for (let len = maxLen; len > 0; len--) {
      if (lowerText.endsWith(tag.slice(0, len))) {
        return len;
      }
    }
    return 0;
  }

  return {
    push(delta: string): string {
      if (!delta) return '';
      pending += delta;
      let output = '';

      while (pending.length > 0) {
        const lower = pending.toLowerCase();
        if (!insideToolCall) {
          const openIdx = lower.indexOf(TOOL_CALL_OPEN);
          if (openIdx >= 0) {
            output += pending.slice(0, openIdx);
            pending = pending.slice(openIdx + TOOL_CALL_OPEN.length);
            insideToolCall = true;
            continue;
          }
          const keepSuffix = longestPartialSuffix(pending, TOOL_CALL_OPEN);
          if (keepSuffix > 0) {
            output += pending.slice(0, pending.length - keepSuffix);
            pending = pending.slice(pending.length - keepSuffix);
          } else {
            output += pending;
            pending = '';
          }
          break;
        } else {
          const closeIdx = lower.indexOf(TOOL_CALL_CLOSE);
          if (closeIdx >= 0) {
            pending = pending.slice(closeIdx + TOOL_CALL_CLOSE.length);
            insideToolCall = false;
            continue;
          }
          // Discard everything inside <tool_call> except a possible partial </tool_call prefix
          const keepSuffix = longestPartialSuffix(pending, TOOL_CALL_CLOSE);
          pending = keepSuffix > 0 ? pending.slice(pending.length - keepSuffix) : '';
          break;
        }
      }

      return output;
    },

    flush(): string {
      if (insideToolCall) {
        pending = '';
        insideToolCall = false;
        return '';
      }
      const tail = pending;
      pending = '';
      return tail;
    },

    reset(): void {
      pending = '';
      insideToolCall = false;
    },
  };
}
