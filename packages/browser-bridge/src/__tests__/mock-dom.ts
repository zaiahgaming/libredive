/**
 * Lightweight, zero-dependency DOM harness for Vitest Node tests.
 * Provides realistic Element/Document/Window semantics including CSS selector
 * matching, bounding rects, Shadow DOM, computed styles, scrolling, and typed
 * PointerEvent / MouseEvent / InputEvent / KeyboardEvent dispatch.
 */

export interface MockRectInit {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class MockEvent {
  public readonly type: string;
  public readonly bubbles: boolean;
  public readonly cancelable: boolean;
  public readonly composed: boolean;
  public target: MockElement | MockDocument | null = null;
  public defaultPrevented = false;
  public readonly init: Record<string, unknown>;

  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles ?? false);
    this.cancelable = Boolean(init.cancelable ?? false);
    this.composed = Boolean(init.composed ?? false);
    this.init = init;
  }

  public preventDefault(): void {
    if (this.cancelable) this.defaultPrevented = true;
  }
}

export class MockMouseEvent extends MockEvent {
  public readonly clientX: number;
  public readonly clientY: number;
  public readonly button: number;
  public readonly buttons: number;
  public readonly detail: number;
  public readonly shiftKey: boolean;
  public readonly ctrlKey: boolean;
  public readonly altKey: boolean;
  public readonly metaKey: boolean;

  constructor(type: string, init: MouseEventInit = {}) {
    super(type, init as Record<string, unknown>);
    this.clientX = init.clientX ?? 0;
    this.clientY = init.clientY ?? 0;
    this.button = init.button ?? 0;
    this.buttons = init.buttons ?? 0;
    this.detail = init.detail ?? 0;
    this.shiftKey = Boolean(init.shiftKey);
    this.ctrlKey = Boolean(init.ctrlKey);
    this.altKey = Boolean(init.altKey);
    this.metaKey = Boolean(init.metaKey);
  }
}

export class MockPointerEvent extends MockMouseEvent {
  public readonly pointerId: number;
  public readonly pointerType: string;
  public readonly isPrimary: boolean;

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? 'mouse';
    this.isPrimary = init.isPrimary ?? true;
  }
}

export class MockInputEvent extends MockEvent {
  public readonly data: string | null;
  public readonly inputType: string;

  constructor(type: string, init: InputEventInit = {}) {
    super(type, init as Record<string, unknown>);
    this.data = init.data ?? null;
    this.inputType = init.inputType ?? '';
  }
}

export class MockKeyboardEvent extends MockEvent {
  public readonly key: string;
  public readonly code: string;
  public readonly shiftKey: boolean;
  public readonly ctrlKey: boolean;
  public readonly altKey: boolean;
  public readonly metaKey: boolean;

  constructor(type: string, init: KeyboardEventInit = {}) {
    super(type, init as Record<string, unknown>);
    this.key = init.key ?? '';
    this.code = init.code ?? '';
    this.shiftKey = Boolean(init.shiftKey);
    this.ctrlKey = Boolean(init.ctrlKey);
    this.altKey = Boolean(init.altKey);
    this.metaKey = Boolean(init.metaKey);
  }
}

export class MockShadowRoot {
  public readonly children: MockElement[] = [];
  constructor(public readonly host: MockElement, public readonly ownerDocument: MockDocument) {}

  public appendChild(child: MockElement): MockElement {
    child.parentElement = null;
    child.ownerDocument = this.ownerDocument;
    this.children.push(child);
    return child;
  }

  public querySelectorAll(selector: string): MockElement[] {
    return queryInSubtree(this.children, selector);
  }

  public querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

export class MockElement {
  public readonly tagName: string;
  public parentElement: MockElement | null = null;
  public readonly children: MockElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly style: Record<string, string> = { cssText: '' };
  public computedStyle: Partial<CSSStyleDeclaration> = {
    display: 'block',
    visibility: 'visible',
    opacity: '1',
  };
  public value = '';
  public checked = false;
  public selected = false;
  public selectedIndex = -1;
  public disabled = false;
  public scrollLeft = 0;
  public scrollTop = 0;
  public scrollIntoViewCalls: unknown[] = [];
  public shadowRoot: MockShadowRoot | null = null;
  public readonly dispatchedEvents: MockEvent[] = [];

  private _textContent = '';
  private rect: MockRectInit;
  private listeners = new Map<string, Array<(e: MockEvent) => void>>();

  constructor(
    tagName: string,
    public ownerDocument: MockDocument,
    rect: MockRectInit = { x: 20, y: 20, width: 120, height: 36 },
  ) {
    this.tagName = tagName.toUpperCase();
    this.rect = rect;
  }

  get id(): string {
    return this.attributes.get('id') ?? '';
  }

  set id(val: string) {
    this.attributes.set('id', val);
  }

  get textContent(): string {
    if (this._textContent) return this._textContent;
    return this.children.map((c) => c.textContent).join(' ').trim();
  }

  set textContent(val: string) {
    this._textContent = val;
  }

  get label(): string {
    return this.attributes.get('label') ?? this.textContent;
  }

  get options(): MockElement[] {
    return this.children.filter((c) => c.tagName === 'OPTION');
  }

  get selectedOptions(): MockElement[] {
    return this.options.filter((o) => o.selected);
  }

  get labels(): MockElement[] {
    const id = this.getAttribute('id');
    if (!id) return [];
    return this.ownerDocument.querySelectorAll(`label[for="${id}"]`);
  }

  public setRect(rect: MockRectInit): this {
    this.rect = rect;
    return this;
  }

  public getBoundingClientRect(): DOMRect {
    const { x, y, width, height } = this.rect;
    return {
      x,
      y,
      left: x,
      top: y,
      right: x + width,
      bottom: y + height,
      width,
      height,
      toJSON: () => ({ x, y, left: x, top: y, right: x + width, bottom: y + height, width, height }),
    };
  }

  public getAttribute(name: string): string | null {
    const val = this.attributes.get(name.toLowerCase());
    return val === undefined ? null : val;
  }

  public setAttribute(name: string, value: string): void {
    const key = name.toLowerCase();
    this.attributes.set(key, String(value));
    if (key === 'disabled') this.disabled = true;
    if (key === 'value') this.value = String(value);
  }

  public hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  public appendChild(child: MockElement): MockElement {
    child.parentElement = this;
    child.ownerDocument = this.ownerDocument;
    this.children.push(child);
    if (this.tagName === 'SELECT' && child.tagName === 'OPTION' && this.selectedIndex < 0) {
      this.selectedIndex = 0;
      child.selected = true;
      this.value = child.value;
    }
    return child;
  }

  public remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  public attachShadow(): MockShadowRoot {
    this.shadowRoot = new MockShadowRoot(this, this.ownerDocument);
    return this.shadowRoot;
  }

  public focus(): void {
    this.ownerDocument.activeElement = this;
  }

  public scrollIntoView(arg?: unknown): void {
    this.scrollIntoViewCalls.push(arg ?? true);
  }

  public scrollBy(optsOrX: ScrollToOptions | number, y?: number): void {
    if (typeof optsOrX === 'number') {
      this.scrollLeft += optsOrX;
      this.scrollTop += y ?? 0;
    } else {
      this.scrollLeft += optsOrX.left ?? 0;
      this.scrollTop += optsOrX.top ?? 0;
    }
  }

  public addEventListener(type: string, listener: (e: MockEvent) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(listener);
    this.listeners.set(type, arr);
  }

  public dispatchEvent(event: MockEvent): boolean {
    event.target = this;
    this.dispatchedEvents.push(event);
    const handlers = this.listeners.get(event.type) ?? [];
    for (const fn of handlers) {
      fn(event);
    }
    return !event.defaultPrevented;
  }

  public closest(selector: string): MockElement | null {
    let curr: MockElement | null = this;
    while (curr) {
      if (matchesSelectorList(curr, selector)) return curr;
      curr = curr.parentElement;
    }
    return null;
  }

  public querySelectorAll(selector: string): MockElement[] {
    return queryInSubtree(this.children, selector);
  }

  public querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

export class MockWindow {
  public innerWidth: number;
  public innerHeight: number;
  public scrollX = 0;
  public scrollY = 0;
  public devicePixelRatio = 1;
  public readonly Event = MockEvent;
  public readonly MouseEvent = MockMouseEvent;
  public readonly PointerEvent = MockPointerEvent;
  public readonly InputEvent = MockInputEvent;
  public readonly KeyboardEvent = MockKeyboardEvent;

  constructor(width = 1280, height = 800) {
    this.innerWidth = width;
    this.innerHeight = height;
  }

  public getComputedStyle(el: MockElement): Partial<CSSStyleDeclaration> {
    return el.computedStyle;
  }

  public scrollBy(optsOrX: ScrollToOptions | number, y?: number): void {
    if (typeof optsOrX === 'number') {
      this.scrollX += optsOrX;
      this.scrollY += y ?? 0;
    } else {
      this.scrollX += optsOrX.left ?? 0;
      this.scrollY += optsOrX.top ?? 0;
    }
  }
}

export class MockDocument {
  public location: { href: string };
  public URL: string;
  public title: string;
  public readonly defaultView: MockWindow;
  public readonly documentElement: MockElement;
  public readonly head: MockElement;
  public readonly body: MockElement;
  public activeElement: MockElement | null = null;
  public readonly dispatchedEvents: MockEvent[] = [];

  constructor(opts: { url?: string; title?: string; width?: number; height?: number } = {}) {
    const url = opts.url ?? 'https://app.example.com/dashboard';
    this.location = { href: url };
    this.URL = url;
    this.title = opts.title ?? 'Example App';
    this.defaultView = new MockWindow(opts.width ?? 1280, opts.height ?? 800);
    this.documentElement = new MockElement('html', this, {
      x: 0,
      y: 0,
      width: this.defaultView.innerWidth,
      height: this.defaultView.innerHeight,
    });
    this.head = new MockElement('head', this, { x: 0, y: 0, width: 0, height: 0 });
    this.body = new MockElement('body', this, {
      x: 0,
      y: 0,
      width: this.defaultView.innerWidth,
      height: this.defaultView.innerHeight,
    });
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }

  public createElement(tagName: string, rect?: MockRectInit): MockElement {
    return new MockElement(tagName, this, rect);
  }

  public getElementById(id: string): MockElement | null {
    return this.querySelector(`#${id}`);
  }

  public querySelectorAll(selector: string): MockElement[] {
    return queryInSubtree([this.documentElement], selector);
  }

  public querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public elementFromPoint(x: number, y: number): MockElement | null {
    const all = queryInSubtree([this.body], '*');
    for (let i = all.length - 1; i >= 0; i -= 1) {
      const el = all[i];
      if (!el || el === this.body) continue;
      const r = el.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        return el;
      }
    }
    return null;
  }

  public dispatchEvent(event: MockEvent): boolean {
    event.target = this;
    this.dispatchedEvents.push(event);
    return !event.defaultPrevented;
  }

  /** Cast helper for passing into DOM-typed production functions. */
  public asDocument(): Document {
    return this as unknown as Document;
  }
}

// ============================================================================
// Lightweight CSS Selector Matcher
// ============================================================================

function unescapeCss(val: string): string {
  return val.replace(/\\(.)/g, '$1');
}

function matchesSimpleSelector(el: MockElement, rawPart: string): boolean {
  let part = rawPart.trim();
  if (!part || part === '*') return true;

  // Handle :not(...)
  const notRegex = /:not\(([^)]+)\)/g;
  let notMatch: RegExpExecArray | null;
  while ((notMatch = notRegex.exec(part)) !== null) {
    const inner = notMatch[1];
    if (inner && matchesSimpleSelector(el, inner)) return false;
  }
  part = part.replace(notRegex, '');

  // Handle :nth-of-type(n)
  const nthMatch = /:nth-of-type\((\d+)\)/.exec(part);
  if (nthMatch) {
    const expectedIndex = Number(nthMatch[1]);
    const siblings = el.parentElement
      ? el.parentElement.children.filter((c) => c.tagName === el.tagName)
      : [el];
    if (siblings.indexOf(el) + 1 !== expectedIndex) return false;
    part = part.replace(nthMatch[0], '');
  }

  // Handle attribute selectors [attr] or [attr="value"]
  const attrRegex = /\[([^\]=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
  let attrMatch: RegExpExecArray | null;
  while ((attrMatch = attrRegex.exec(part)) !== null) {
    const attrName = (attrMatch[1] ?? '').trim().toLowerCase();
    const expectedVal = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4];
    const actualVal = el.getAttribute(attrName);
    if (actualVal === null) return false;
    if (expectedVal !== undefined && actualVal !== unescapeCss(expectedVal)) {
      return false;
    }
  }
  part = part.replace(attrRegex, '');

  // Handle #id
  const idMatch = /#((?:\\.|[\w-])+)/.exec(part);
  if (idMatch && idMatch[1]) {
    if (el.id !== unescapeCss(idMatch[1])) return false;
    part = part.replace(idMatch[0], '');
  }

  // Handle .class
  const classRegex = /\.((?:\\.|[\w-])+)/g;
  let clsMatch: RegExpExecArray | null;
  while ((clsMatch = classRegex.exec(part)) !== null) {
    const classes = (el.getAttribute('class') ?? '').split(/\s+/);
    if (!classes.includes(unescapeCss(clsMatch[1] ?? ''))) return false;
  }
  part = part.replace(classRegex, '');

  // Remaining tag name
  const tag = part.trim().toLowerCase();
  if (tag && tag !== '*' && el.tagName.toLowerCase() !== tag) {
    return false;
  }

  return true;
}

function matchesSingleSelector(el: MockElement, selector: string): boolean {
  const trimmed = selector.trim();
  if (!trimmed) return false;

  if (trimmed.includes('>')) {
    const parts = trimmed.split('>').map((s) => s.trim());
    let curr: MockElement | null = el;
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const part = parts[i];
      if (!curr || !part || !matchesSimpleSelector(curr, part)) return false;
      curr = curr.parentElement;
    }
    return true;
  }

  return matchesSimpleSelector(el, trimmed);
}

function matchesSelectorList(el: MockElement, selectorList: string): boolean {
  const selectors = selectorList.split(',');
  for (const sel of selectors) {
    if (matchesSingleSelector(el, sel)) return true;
  }
  return false;
}

function queryInSubtree(roots: MockElement[], selectorList: string): MockElement[] {
  const results: MockElement[] = [];
  const visit = (node: MockElement): void => {
    if (matchesSelectorList(node, selectorList)) {
      results.push(node);
    }
    for (const child of node.children) {
      visit(child);
    }
  };
  for (const root of roots) {
    visit(root);
  }
  return results;
}
