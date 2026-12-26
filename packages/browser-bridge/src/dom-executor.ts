import {
  getRectCenter,
  type ActionResult,
  type ComputerAction,
  type ModifierKey,
  type MouseButton,
  type Point,
} from '@libredive/shared';
import {
  DomActionSchema,
  evaluateOriginPrivacy,
  type DomAction,
  type OriginPolicy,
} from './bridge-protocol.js';
import {
  computeAccessibleName,
  detectSensitiveField,
  findElementByTarget,
} from './dom-extractor.js';

// ============================================================================
// Types
// ============================================================================

export interface DomExecutionOptions {
  /** Override page URL for origin privacy enforcement. */
  url?: string;
  /** Origin allowlist/blocklist policy (defaults to built-in banking/vault protection). */
  originPolicy?: OriginPolicy;
  /** Show visual Skydive Liquid-Glass click ripple overlay (default: true). */
  showRipple?: boolean;
  /** Click ripple auto-cleanup duration in ms (default: 480). */
  rippleDurationMs?: number;
  /** Smoothly scroll target element into view before acting (default: true). */
  scrollIntoView?: boolean;
  /** Block typing/clicking/focusing sensitive password/credit-card/secret fields (default: true). */
  blockSensitiveFieldActions?: boolean;
}

export interface DomActionResult extends ActionResult {
  targetSelector?: string;
  targetTagName?: string;
  rippleShown?: boolean;
}

// ============================================================================
// Event Construction Helpers
// ============================================================================

function getNowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function mouseButtonToCode(button: MouseButton): number {
  switch (button) {
    case 'middle':
      return 1;
    case 'right':
      return 2;
    default:
      return 0;
  }
}

function buildModifierInit(modifiers?: ModifierKey[]): {
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
} {
  const set = new Set(modifiers ?? []);
  return {
    shiftKey: set.has('shift'),
    ctrlKey: set.has('ctrl'),
    altKey: set.has('alt'),
    metaKey: set.has('super'),
  };
}

function createPointerEvent(
  doc: Document,
  type: string,
  init: PointerEventInit,
): Event {
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  const PointerCtor = win?.PointerEvent ?? (typeof PointerEvent !== 'undefined' ? PointerEvent : undefined);
  if (typeof PointerCtor === 'function') {
    try {
      return new PointerCtor(type, init);
    } catch {
      // Fallback below
    }
  }
  return createMouseEvent(doc, type, init);
}

function createMouseEvent(
  doc: Document,
  type: string,
  init: MouseEventInit,
): Event {
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  const MouseCtor = win?.MouseEvent ?? (typeof MouseEvent !== 'undefined' ? MouseEvent : undefined);
  if (typeof MouseCtor === 'function') {
    try {
      return new MouseCtor(type, init);
    } catch {
      // Fallback below
    }
  }
  const EventCtor = win?.Event ?? Event;
  return new EventCtor(type, { bubbles: init.bubbles ?? true, cancelable: init.cancelable ?? true });
}

function createInputEvent(
  doc: Document,
  type: string,
  init: InputEventInit,
): Event {
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  const InputCtor = win?.InputEvent ?? (typeof InputEvent !== 'undefined' ? InputEvent : undefined);
  if (typeof InputCtor === 'function') {
    try {
      return new InputCtor(type, init);
    } catch {
      // Fallback below
    }
  }
  const EventCtor = win?.Event ?? Event;
  return new EventCtor(type, { bubbles: init.bubbles ?? true, cancelable: init.cancelable ?? true });
}

function createKeyboardEvent(
  doc: Document,
  type: string,
  init: KeyboardEventInit,
): Event {
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  const KeyCtor = win?.KeyboardEvent ?? (typeof KeyboardEvent !== 'undefined' ? KeyboardEvent : undefined);
  if (typeof KeyCtor === 'function') {
    try {
      return new KeyCtor(type, init);
    } catch {
      // Fallback below
    }
  }
  const EventCtor = win?.Event ?? Event;
  return new EventCtor(type, { bubbles: init.bubbles ?? true, cancelable: init.cancelable ?? true });
}

function createBasicEvent(doc: Document, type: string, bubbles = true): Event {
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  const EventCtor = win?.Event ?? Event;
  return new EventCtor(type, { bubbles, cancelable: true });
}

// ============================================================================
// Visual Click-Ripple Feedback
// ============================================================================

const RIPPLE_STYLE_ID = 'libredive-click-ripple-style';

/**
 * Displays a crisp, non-blocking Skydive sky-blue Liquid Glass click ripple at
 * viewport `(x, y)` and automatically removes it once the animation finishes.
 */
export function showClickRipple(
  doc: Document,
  x: number,
  y: number,
  opts: { durationMs?: number; color?: string; double?: boolean } = {},
): boolean {
  const host = doc.body ?? doc.documentElement;
  if (!host || typeof doc.createElement !== 'function') {
    return false;
  }

  const durationMs = opts.durationMs ?? 480;
  const color = opts.color ?? '#0088F0';

  // Ensure keyframes style is injected once
  if (typeof doc.getElementById === 'function' && !doc.getElementById(RIPPLE_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = RIPPLE_STYLE_ID;
    style.setAttribute('data-libredive-overlay', 'true');
    style.textContent = [
      '@keyframes libredive-ripple-expand {',
      '  0% { transform: translate(-50%, -50%) scale(0.35); opacity: 0.92; }',
      '  100% { transform: translate(-50%, -50%) scale(1.65); opacity: 0; }',
      '}',
    ].join('\n');
    (doc.head ?? host).appendChild(style);
  }

  const createRing = (delayMs: number): void => {
    const ring = doc.createElement('div');
    ring.setAttribute('data-libredive-overlay', 'true');
    ring.setAttribute('data-libredive-ripple', 'true');
    ring.setAttribute('aria-hidden', 'true');
    ring.style.cssText = [
      'position: fixed',
      `left: ${Math.round(x)}px`,
      `top: ${Math.round(y)}px`,
      'width: 34px',
      'height: 34px',
      'border-radius: 9999px',
      `border: 2.5px solid ${color}`,
      'background: radial-gradient(circle, rgba(88, 217, 251, 0.34) 0%, rgba(0, 136, 240, 0.06) 70%, transparent 100%)',
      'box-shadow: 0 0 14px rgba(0, 136, 240, 0.45)',
      'pointer-events: none',
      'z-index: 2147483647',
      'transform: translate(-50%, -50%) scale(0.35)',
      `animation: libredive-ripple-expand ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1) ${delayMs}ms forwards`,
    ].join('; ');
    host.appendChild(ring);

    const cleanupTimer = setTimeout(() => {
      try {
        ring.remove();
      } catch {
        // Already detached
      }
    }, durationMs + delayMs + 40);

    // Avoid keeping Node event loop alive in unit tests
    if (typeof cleanupTimer === 'object' && cleanupTimer !== null && 'unref' in cleanupTimer) {
      (cleanupTimer as NodeJS.Timeout).unref();
    }
  };

  createRing(0);
  if (opts.double) {
    createRing(95);
  }

  return true;
}

// ============================================================================
// Element Helpers
// ============================================================================

function scrollElementIfNeeded(el: Element, doc: Document): void {
  if (typeof el.getBoundingClientRect !== 'function' || typeof el.scrollIntoView !== 'function') {
    return;
  }
  const rect = el.getBoundingClientRect();
  const win = doc.defaultView;
  const viewW = win?.innerWidth || doc.documentElement?.clientWidth || 1280;
  const viewH = win?.innerHeight || doc.documentElement?.clientHeight || 800;

  const outOfView =
    rect.bottom < 0 || rect.top > viewH || rect.right < 0 || rect.left > viewW;
  if (outOfView) {
    try {
      el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
    } catch {
      el.scrollIntoView();
    }
  }
}

function resolveActionPoint(el: Element, fallbackX?: number, fallbackY?: number): Point {
  if (fallbackX !== undefined && fallbackY !== undefined) {
    return { x: Math.round(fallbackX), y: Math.round(fallbackY) };
  }
  if (typeof el.getBoundingClientRect === 'function') {
    const r = el.getBoundingClientRect();
    if (r.width > 0 || r.height > 0) {
      return getRectCenter({ x: r.left, y: r.top, width: r.width, height: r.height });
    }
  }
  return { x: Math.round(fallbackX ?? 0), y: Math.round(fallbackY ?? 0) };
}

function setNativeControlValue(el: Element, nextValue: string): void {
  const tag = el.tagName.toLowerCase();
  if (tag === 'input') {
    const input = el as HTMLInputElement;
    const proto = typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : undefined;
    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : undefined;
    if (descriptor?.set) {
      descriptor.set.call(input, nextValue);
    } else {
      input.value = nextValue;
    }
    return;
  }

  if (tag === 'textarea') {
    const textarea = el as HTMLTextAreaElement;
    const proto =
      typeof HTMLTextAreaElement !== 'undefined' ? HTMLTextAreaElement.prototype : undefined;
    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : undefined;
    if (descriptor?.set) {
      descriptor.set.call(textarea, nextValue);
    } else {
      textarea.value = nextValue;
    }
    return;
  }

  const ce = el.getAttribute('contenteditable');
  if (ce === 'true' || ce === '') {
    el.textContent = nextValue;
  }
}

function dispatchSingleClickSequence(
  doc: Document,
  el: Element,
  point: Point,
  button: MouseButton,
  detail: number,
  modifiers?: ModifierKey[],
): void {
  const buttonCode = mouseButtonToCode(button);
  const buttonsMask = buttonCode === 0 ? 1 : buttonCode === 2 ? 2 : 4;
  const modInit = buildModifierInit(modifiers);

  const baseMouseInit: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: point.x,
    clientY: point.y,
    screenX: point.x,
    screenY: point.y,
    button: buttonCode,
    buttons: buttonsMask,
    detail,
    ...modInit,
  };

  const basePointerInit: PointerEventInit = {
    ...baseMouseInit,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    pressure: 0.5,
  };

  el.dispatchEvent(createPointerEvent(doc, 'pointerover', basePointerInit));
  el.dispatchEvent(createPointerEvent(doc, 'pointerenter', { ...basePointerInit, bubbles: false }));
  el.dispatchEvent(createMouseEvent(doc, 'mouseover', baseMouseInit));
  el.dispatchEvent(createMouseEvent(doc, 'mouseenter', { ...baseMouseInit, bubbles: false }));
  el.dispatchEvent(createPointerEvent(doc, 'pointermove', basePointerInit));
  el.dispatchEvent(createMouseEvent(doc, 'mousemove', baseMouseInit));
  el.dispatchEvent(createPointerEvent(doc, 'pointerdown', basePointerInit));
  el.dispatchEvent(createMouseEvent(doc, 'mousedown', baseMouseInit));

  if (typeof (el as HTMLElement).focus === 'function') {
    try {
      (el as HTMLElement).focus({ preventScroll: true });
    } catch {
      (el as HTMLElement).focus();
    }
  }

  const releaseInit: PointerEventInit = { ...basePointerInit, buttons: 0, pressure: 0 };
  el.dispatchEvent(createPointerEvent(doc, 'pointerup', releaseInit));
  el.dispatchEvent(createMouseEvent(doc, 'mouseup', { ...baseMouseInit, buttons: 0 }));

  // Dispatch click event (handles checkbox/radio toggling naturally on real controls too)
  if (button === 'left') {
    const tag = el.tagName.toLowerCase();
    const inputType = tag === 'input' ? (el.getAttribute('type') ?? '').toLowerCase() : '';
    if (tag === 'input' && (inputType === 'checkbox' || inputType === 'radio')) {
      const inputEl = el as HTMLInputElement;
      if (inputType === 'checkbox') {
        inputEl.checked = !inputEl.checked;
      } else {
        inputEl.checked = true;
      }
      el.dispatchEvent(createMouseEvent(doc, 'click', { ...baseMouseInit, buttons: 0 }));
      el.dispatchEvent(createBasicEvent(doc, 'input', true));
      el.dispatchEvent(createBasicEvent(doc, 'change', true));
    } else {
      el.dispatchEvent(createMouseEvent(doc, 'click', { ...baseMouseInit, buttons: 0 }));
    }
  } else if (button === 'right') {
    el.dispatchEvent(createMouseEvent(doc, 'contextmenu', { ...baseMouseInit, buttons: 0 }));
  } else {
    el.dispatchEvent(createMouseEvent(doc, 'auxclick', { ...baseMouseInit, buttons: 0 }));
  }
}

function parseKeyCombo(combo: string): {
  key: string;
  code: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
} {
  const parts = combo.split('+').map((p) => p.trim()).filter(Boolean);
  let shiftKey = false;
  let ctrlKey = false;
  let altKey = false;
  let metaKey = false;
  let key = parts[parts.length - 1] ?? combo;

  for (let i = 0; i < parts.length - 1; i += 1) {
    const mod = parts[i]?.toLowerCase();
    if (mod === 'shift') shiftKey = true;
    else if (mod === 'ctrl' || mod === 'control') ctrlKey = true;
    else if (mod === 'alt' || mod === 'option') altKey = true;
    else if (mod === 'meta' || mod === 'cmd' || mod === 'command' || mod === 'super') metaKey = true;
  }

  const normalizedKey =
    key.toLowerCase() === 'enter' || key.toLowerCase() === 'return'
      ? 'Enter'
      : key.toLowerCase() === 'esc' || key.toLowerCase() === 'escape'
        ? 'Escape'
        : key.toLowerCase() === 'tab'
          ? 'Tab'
          : key.toLowerCase() === 'space'
            ? ' '
            : key;

  const code =
    normalizedKey === 'Enter'
      ? 'Enter'
      : normalizedKey === 'Escape'
        ? 'Escape'
        : normalizedKey === 'Tab'
          ? 'Tab'
          : normalizedKey === ' '
            ? 'Space'
            : normalizedKey.length === 1 && /[a-z]/i.test(normalizedKey)
              ? `Key${normalizedKey.toUpperCase()}`
              : normalizedKey;

  return { key: normalizedKey, code, shiftKey, ctrlKey, altKey, metaKey };
}

// ============================================================================
// Main Public API: executeDomAction
// ============================================================================

/**
 * Deterministically executes a DOM action (`click`, `double_click`, `type`,
 * `scroll`, `focus`, `select_option`, `key`) on the given Document with full
 * `PointerEvent`/`MouseEvent`/`InputEvent` dispatch, smooth scroll-into-view,
 * and visual click-ripple feedback.
 */
export async function executeDomAction(
  doc: Document,
  rawAction: DomAction,
  options: DomExecutionOptions = {},
): Promise<DomActionResult> {
  const startMs = getNowMs();
  const parsed = DomActionSchema.safeParse(rawAction);
  if (!parsed.success) {
    return {
      ok: false,
      actionKind: String((rawAction as { kind?: unknown })?.kind ?? 'unknown'),
      latencyMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
      delivery: 'a11y',
      error: `Invalid DOM action: ${parsed.error.message}`,
    };
  }

  const action = parsed.data;
  const url = options.url ?? doc.location?.href ?? doc.URL ?? '';
  const originDecision = evaluateOriginPrivacy(url, options.originPolicy);
  if (originDecision.blackedOut) {
    return {
      ok: false,
      actionKind: action.kind,
      latencyMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
      delivery: 'a11y',
      error: `Blocked by Privacy Blackout Shield: ${originDecision.reason ?? 'protected domain'}`,
    };
  }

  const shouldScroll = options.scrollIntoView ?? true;
  const shouldRipple = options.showRipple ?? true;
  const rippleDurationMs = options.rippleDurationMs ?? 480;

  // Scroll can operate on viewport even without a specific target element
  if (action.kind === 'scroll') {
    const targetEl = findElementByTarget(doc, {
      elementId: action.elementId,
      selector: action.selector,
      x: action.x,
      y: action.y,
    });

    const dx =
      action.direction === 'left'
        ? -action.amount
        : action.direction === 'right'
          ? action.amount
          : 0;
    const dy =
      action.direction === 'up'
        ? -action.amount
        : action.direction === 'down'
          ? action.amount
          : 0;

    if (targetEl && typeof (targetEl as HTMLElement).scrollBy === 'function') {
      try {
        (targetEl as HTMLElement).scrollBy({ left: dx, top: dy, behavior: 'smooth' });
      } catch {
        (targetEl as HTMLElement).scrollLeft += dx;
        (targetEl as HTMLElement).scrollTop += dy;
      }
      targetEl.dispatchEvent(createBasicEvent(doc, 'scroll', false));
    } else if (doc.defaultView && typeof doc.defaultView.scrollBy === 'function') {
      try {
        doc.defaultView.scrollBy({ left: dx, top: dy, behavior: 'smooth' });
      } catch {
        doc.defaultView.scrollBy(dx, dy);
      }
      doc.dispatchEvent(createBasicEvent(doc, 'scroll', false));
    } else if (doc.documentElement) {
      doc.documentElement.scrollLeft += dx;
      doc.documentElement.scrollTop += dy;
      doc.dispatchEvent(createBasicEvent(doc, 'scroll', false));
    }

    return {
      ok: true,
      actionKind: action.kind,
      latencyMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
      delivery: 'a11y',
      targetSelector: action.selector,
      targetTagName: targetEl?.tagName.toLowerCase(),
      cursorPosition:
        action.x !== undefined && action.y !== undefined ? { x: action.x, y: action.y } : undefined,
    };
  }

  // Locate target element for all element-targeted actions
  const targetEl =
    findElementByTarget(doc, {
      elementId: action.elementId,
      selector: action.selector,
      x: 'x' in action ? action.x : undefined,
      y: 'y' in action ? action.y : undefined,
    }) ??
    (action.kind === 'type' || action.kind === 'key' ? doc.activeElement : null);

  if (!targetEl) {
    return {
      ok: false,
      actionKind: action.kind,
      latencyMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
      delivery: 'a11y',
      error: `Target element not found (elementId=${action.elementId ?? 'none'}, selector=${action.selector ?? 'none'})`,
    };
  }

  if (
    targetEl.hasAttribute('disabled') ||
    targetEl.getAttribute('aria-disabled') === 'true' ||
    Boolean((targetEl as HTMLButtonElement).disabled)
  ) {
    return {
      ok: false,
      actionKind: action.kind,
      latencyMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
      delivery: 'a11y',
      targetSelector: action.selector,
      targetTagName: targetEl.tagName.toLowerCase(),
      error: `Target element <${targetEl.tagName.toLowerCase()}> is disabled`,
    };
  }

  const blockSensitive = options.blockSensitiveFieldActions ?? true;
  if (blockSensitive) {
    const accessibleName = computeAccessibleName(targetEl, doc);
    const sensitiveReason = detectSensitiveField(targetEl, accessibleName);
    if (sensitiveReason) {
      return {
        ok: false,
        actionKind: action.kind,
        latencyMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
        delivery: 'a11y',
        targetSelector: action.selector,
        targetTagName: targetEl.tagName.toLowerCase(),
        error: `Blocked action on sensitive field (${sensitiveReason})`,
      };
    }
  }

  if (shouldScroll) {
    scrollElementIfNeeded(targetEl, doc);
  }

  const targetTagName = targetEl.tagName.toLowerCase();

  switch (action.kind) {
    case 'click': {
      const point = resolveActionPoint(targetEl, action.x, action.y);
      dispatchSingleClickSequence(doc, targetEl, point, action.button, 1, action.modifiers);
      const rippleShown = shouldRipple
        ? showClickRipple(doc, point.x, point.y, { durationMs: rippleDurationMs })
        : false;
      return {
        ok: true,
        actionKind: action.kind,
        latencyMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
        delivery: 'a11y',
        cursorPosition: point,
        targetSelector: action.selector,
        targetTagName,
        rippleShown,
      };
    }

    case 'double_click': {
      const point = resolveActionPoint(targetEl, action.x, action.y);
      dispatchSingleClickSequence(doc, targetEl, point, action.button, 1, action.modifiers);
      dispatchSingleClickSequence(doc, targetEl, point, action.button, 2, action.modifiers);
      targetEl.dispatchEvent(
        createMouseEvent(doc, 'dblclick', {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: point.x,
          clientY: point.y,
          button: mouseButtonToCode(action.button),
          detail: 2,
          ...buildModifierInit(action.modifiers),
        }),
      );
      const rippleShown = shouldRipple
        ? showClickRipple(doc, point.x, point.y, { durationMs: rippleDurationMs, double: true })
        : false;
      return {
        ok: true,
        actionKind: action.kind,
        latencyMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
        delivery: 'a11y',
        cursorPosition: point,
        targetSelector: action.selector,
        targetTagName,
        rippleShown,
      };
    }

    case 'focus': {
      if (typeof (targetEl as HTMLElement).focus === 'function') {
        (targetEl as HTMLElement).focus();
      }
      targetEl.dispatchEvent(createBasicEvent(doc, 'focus', false));
      targetEl.dispatchEvent(createBasicEvent(doc, 'focusin', true));
      return {
        ok: true,
        actionKind: action.kind,
        latencyMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
        delivery: 'a11y',
        cursorPosition: resolveActionPoint(targetEl, action.x, action.y),
        targetSelector: action.selector,
        targetTagName,
      };
    }

    case 'type': {
      if (typeof (targetEl as HTMLElement).focus === 'function') {
        (targetEl as HTMLElement).focus();
      }
      targetEl.dispatchEvent(createBasicEvent(doc, 'focus', false));
      targetEl.dispatchEvent(createBasicEvent(doc, 'focusin', true));

      const currentVal =
        targetTagName === 'input' || targetTagName === 'textarea'
          ? (targetEl as HTMLInputElement | HTMLTextAreaElement).value ?? ''
          : targetEl.textContent ?? '';
      const nextValue = action.clearFirst ? action.text : `${currentVal}${action.text}`;

      targetEl.dispatchEvent(
        createInputEvent(doc, 'beforeinput', {
          bubbles: true,
          cancelable: true,
          data: action.text,
          inputType: action.clearFirst ? 'insertReplacementText' : 'insertText',
        }),
      );

      setNativeControlValue(targetEl, nextValue);

      targetEl.dispatchEvent(
        createInputEvent(doc, 'input', {
          bubbles: true,
          cancelable: false,
          data: action.text,
          inputType: 'insertText',
        }),
      );
      targetEl.dispatchEvent(createBasicEvent(doc, 'change', true));

      if (action.pressEnter) {
        const enterInit: KeyboardEventInit = {
          bubbles: true,
          cancelable: true,
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
        };
        targetEl.dispatchEvent(createKeyboardEvent(doc, 'keydown', enterInit));
        targetEl.dispatchEvent(createKeyboardEvent(doc, 'keypress', enterInit));
        targetEl.dispatchEvent(createKeyboardEvent(doc, 'keyup', enterInit));
      }

      return {
        ok: true,
        actionKind: action.kind,
        latencyMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
        delivery: 'a11y',
        cursorPosition: resolveActionPoint(targetEl, action.x, action.y),
        targetSelector: action.selector,
        targetTagName,
      };
    }

    case 'select_option': {
      if (targetTagName !== 'select') {
        return {
          ok: false,
          actionKind: action.kind,
          latencyMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
          delivery: 'a11y',
          targetSelector: action.selector,
          targetTagName,
          error: `select_option requires a <select> element, got <${targetTagName}>`,
        };
      }

      const selectEl = targetEl as HTMLSelectElement;
      const optionsList = Array.from(selectEl.options ?? selectEl.querySelectorAll('option'));
      let matchedIndex = -1;

      if (action.value !== undefined) {
        matchedIndex = optionsList.findIndex((opt) => opt.value === action.value);
      } else if (action.label !== undefined) {
        const targetLabel = action.label.trim().toLowerCase();
        matchedIndex = optionsList.findIndex(
          (opt) => (opt.label || opt.textContent || '').trim().toLowerCase() === targetLabel,
        );
      } else if (action.index !== undefined) {
        if (action.index >= 0 && action.index < optionsList.length) {
          matchedIndex = action.index;
        }
      }

      const chosen = matchedIndex >= 0 ? optionsList[matchedIndex] : undefined;
      if (!chosen) {
        return {
          ok: false,
          actionKind: action.kind,
          latencyMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
          delivery: 'a11y',
          targetSelector: action.selector,
          targetTagName,
          error: `No matching <option> found (value=${action.value ?? 'none'}, label=${action.label ?? 'none'}, index=${action.index ?? 'none'})`,
        };
      }

      if (typeof selectEl.focus === 'function') {
        selectEl.focus();
      }
      for (let i = 0; i < optionsList.length; i += 1) {
        const opt = optionsList[i];
        if (opt) opt.selected = i === matchedIndex;
      }
      selectEl.selectedIndex = matchedIndex;
      selectEl.value = chosen.value;

      selectEl.dispatchEvent(createBasicEvent(doc, 'input', true));
      selectEl.dispatchEvent(createBasicEvent(doc, 'change', true));

      return {
        ok: true,
        actionKind: action.kind,
        latencyMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
        delivery: 'a11y',
        cursorPosition: resolveActionPoint(selectEl),
        targetSelector: action.selector,
        targetTagName,
      };
    }

    case 'key': {
      const keyInit = parseKeyCombo(action.combo);
      const init: KeyboardEventInit = {
        bubbles: true,
        cancelable: true,
        ...keyInit,
      };
      targetEl.dispatchEvent(createKeyboardEvent(doc, 'keydown', init));
      targetEl.dispatchEvent(createKeyboardEvent(doc, 'keyup', init));
      return {
        ok: true,
        actionKind: action.kind,
        latencyMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
        delivery: 'a11y',
        targetSelector: action.selector,
        targetTagName,
      };
    }
  }
}

/**
 * Converts a canonical `@libredive/shared` `ComputerAction` into a `DomAction`
 * when applicable (returns `null` for OS-level or guide-only actions).
 */
export function computerActionToDomAction(action: ComputerAction): DomAction | null {
  switch (action.kind) {
    case 'click':
      if (action.clicks === 2) {
        return {
          kind: 'double_click',
          elementId: action.elementId,
          x: action.x,
          y: action.y,
          button: action.button,
          modifiers: action.modifiers,
          intent: action.intent,
        };
      }
      return {
        kind: 'click',
        elementId: action.elementId,
        x: action.x,
        y: action.y,
        button: action.button,
        modifiers: action.modifiers,
        intent: action.intent,
      };

    case 'type':
      return {
        kind: 'type',
        text: action.text,
        clearFirst: false,
        pressEnter: action.pressEnter ?? false,
        intent: action.intent,
      };

    case 'scroll':
      return {
        kind: 'scroll',
        elementId: action.elementId,
        x: action.x,
        y: action.y,
        direction: action.direction,
        amount: action.amount,
        intent: action.intent,
      };

    case 'key':
      return {
        kind: 'key',
        combo: action.combo,
        intent: action.intent,
      };

    default:
      return null;
  }
}
