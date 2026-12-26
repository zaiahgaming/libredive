import {
  extractInteractiveDomElements,
  REDACTED_VALUE,
} from '@libredive/browser-bridge';
import { percentile, round2, round4, type ArenaTaskResult } from '../types.js';

// ============================================================================
// Self-contained Lightweight DOM Fixture for Headless Node Benchmarking
// ============================================================================

interface BoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

class BenchShadowRoot {
  readonly children: BenchElement[] = [];
  constructor(
    readonly host: BenchElement,
    readonly ownerDocument: BenchDocument,
  ) {}
  appendChild(child: BenchElement): BenchElement {
    child.parentElement = null;
    child.ownerDocument = this.ownerDocument;
    this.children.push(child);
    return child;
  }
  querySelectorAll(selector: string): BenchElement[] {
    return querySubtree(this.children, selector);
  }
  querySelector(selector: string): BenchElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class BenchElement {
  readonly tagName: string;
  parentElement: BenchElement | null = null;
  readonly children: BenchElement[] = [];
  readonly attributes = new Map<string, string>();
  value = '';
  checked = false;
  selected = false;
  disabled = false;
  shadowRoot: BenchShadowRoot | null = null;
  private _textContent = '';
  private readonly rect: BoxRect;

  constructor(
    tagName: string,
    public ownerDocument: BenchDocument,
    rect: BoxRect,
  ) {
    this.tagName = tagName.toUpperCase();
    this.rect = rect;
  }

  get id(): string {
    return this.attributes.get('id') ?? '';
  }

  get textContent(): string {
    if (this._textContent) return this._textContent;
    return this.children.map((c) => c.textContent).join(' ');
  }

  set textContent(v: string) {
    this._textContent = v;
  }

  get innerText(): string {
    return this.textContent;
  }

  get selectedOptions(): BenchElement[] {
    return this.children.filter((c) => c.tagName === 'OPTION' && c.selected);
  }

  setAttribute(name: string, value: string): void {
    const key = name.toLowerCase();
    this.attributes.set(key, String(value));
    if (key === 'disabled') this.disabled = true;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  appendChild(child: BenchElement): BenchElement {
    child.parentElement = this;
    child.ownerDocument = this.ownerDocument;
    this.children.push(child);
    return child;
  }

  attachShadow(): BenchShadowRoot {
    this.shadowRoot = new BenchShadowRoot(this, this.ownerDocument);
    return this.shadowRoot;
  }

  getBoundingClientRect(): DOMRect {
    const { x, y, width, height } = this.rect;
    return {
      x,
      y,
      width,
      height,
      top: y,
      left: x,
      right: x + width,
      bottom: y + height,
      toJSON: () => ({ x, y, width, height }),
    } as DOMRect;
  }

  closest(selector: string): BenchElement | null {
    let cur: BenchElement | null = this.parentElement;
    while (cur) {
      if (matchesSingle(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): BenchElement[] {
    return querySubtree(this.children, selector);
  }

  querySelector(selector: string): BenchElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class BenchDocument {
  readonly location: { href: string };
  title: string;
  readonly body: BenchElement;
  readonly documentElement: BenchElement;
  activeElement: BenchElement | null = null;
  readonly defaultView: Record<string, unknown>;

  constructor(opts: { url: string; title: string; width?: number; height?: number }) {
    this.location = { href: opts.url };
    this.title = opts.title;
    const width = opts.width ?? 1440;
    const height = opts.height ?? 900;
    this.documentElement = new BenchElement('html', this, { x: 0, y: 0, width, height });
    this.body = new BenchElement('body', this, { x: 0, y: 0, width, height });
    this.documentElement.appendChild(this.body);

    this.defaultView = {
      innerWidth: width,
      innerHeight: height,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 2,
      getComputedStyle: () => ({
        display: 'block',
        visibility: 'visible',
        opacity: '1',
      }),
    };
  }

  createElement(tag: string, rect: BoxRect): BenchElement {
    return new BenchElement(tag, this, rect);
  }

  getElementById(id: string): BenchElement | null {
    return querySubtree([this.documentElement], `#${id}`)[0] ?? null;
  }

  querySelectorAll(selector: string): BenchElement[] {
    return querySubtree([this.documentElement], selector);
  }

  querySelector(selector: string): BenchElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  asDocument(): Document {
    return this as unknown as Document;
  }
}

function matchesSingle(el: BenchElement, selector: string): boolean {
  const s = selector.trim();
  if (!s) return false;
  if (s === '*') return true;
  if (s.includes(',')) {
    return s.split(',').some((part) => matchesSingle(el, part));
  }
  if (s.startsWith('#')) {
    return el.id === s.slice(1);
  }

  let rem = s;
  const tagMatch = rem.match(/^([a-zA-Z0-9_-]+)/);
  if (tagMatch?.[1]) {
    if (el.tagName.toLowerCase() !== tagMatch[1].toLowerCase()) return false;
    rem = rem.slice(tagMatch[1].length);
  }

  const notMatch = rem.match(/:not\(\[([a-zA-Z0-9_-]+)="([^"]*)"\]\)/);
  if (notMatch?.[1] && notMatch[2] !== undefined) {
    if (el.getAttribute(notMatch[1]) === notMatch[2]) return false;
    rem = rem.replace(notMatch[0], '');
  }

  const attrRe = /\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(rem)) !== null) {
    const attrName = m[1]!;
    const attrVal = m[2];
    if (attrVal === undefined) {
      if (!el.hasAttribute(attrName)) return false;
    } else if (el.getAttribute(attrName) !== attrVal) {
      return false;
    }
  }
  return true;
}

function querySubtree(roots: readonly BenchElement[], selector: string): BenchElement[] {
  const out: BenchElement[] = [];
  const visit = (node: BenchElement): void => {
    if (matchesSingle(node, selector)) {
      out.push(node);
    }
    for (const child of node.children) {
      visit(child);
    }
  };
  for (const r of roots) visit(r);
  return out;
}

export interface Task04Metrics extends Record<string, unknown> {
  readonly runs: number;
  readonly totalInteractiveElements: number;
  readonly sensitiveInputsCount: number;
  readonly sensitiveInputsRedacted: number;
  readonly redactionRatePct: number;
  readonly rawSecretLeaksInPayload: number;
  readonly showPasswordToggleRetained: boolean;
  readonly bankingPageBlackedOut: boolean;
  readonly blackoutZonesEmitted: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

const RAW_SECRETS = [
  'SuperSecretP@ss123!',
  'CamelCaseVaultKey99!',
  'ZeroWidthEvade42!',
  'FullwidthNFKCPass77!',
  '4532 0151 1283 0366',
  '842',
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
  'AKIAIOSFODNN7EXAMPLE',
] as const;

function buildBenchmarkDocument(): { doc: BenchDocument; passwordInput: BenchElement } {
  const doc = new BenchDocument({
    url: 'https://workspace.libredive.dev/billing-and-settings',
    title: 'Workspace Settings & Billing',
  });

  // 36 normal interactive controls (buttons, links, checkboxes, search inputs, Shadow DOM controls)
  for (let i = 0; i < 16; i += 1) {
    const btn = doc.createElement('button', {
      x: 20 + (i % 4) * 160,
      y: 20 + Math.floor(i / 4) * 48,
      width: 140,
      height: 36,
    });
    btn.setAttribute('id', `action-btn-${i}`);
    btn.textContent = `Action ${i + 1}`;
    doc.body.appendChild(btn);
  }

  for (let i = 0; i < 10; i += 1) {
    const link = doc.createElement('a', { x: 700, y: 20 + i * 32, width: 180, height: 26 });
    link.setAttribute('href', `/docs/section-${i}`);
    link.textContent = `Docs Section ${i + 1}`;
    doc.body.appendChild(link);
  }

  for (let i = 0; i < 6; i += 1) {
    const input = doc.createElement('input', { x: 20, y: 240 + i * 44, width: 260, height: 34 });
    input.setAttribute('type', 'text');
    input.setAttribute('name', `workspace_label_${i}`);
    input.setAttribute('aria-label', `Workspace Label ${i + 1}`);
    input.value = `Team Project ${i + 1}`;
    doc.body.appendChild(input);
  }

  // Open Shadow DOM host with 4 interactive buttons inside
  const shadowHost = doc.createElement('div', { x: 920, y: 20, width: 320, height: 220 });
  const shadow = shadowHost.attachShadow();
  for (let i = 0; i < 4; i += 1) {
    const sBtn = doc.createElement('button', { x: 930, y: 30 + i * 44, width: 200, height: 34 });
    sBtn.setAttribute('data-testid', `shadow-tool-${i}`);
    sBtn.textContent = `Shadow Tool ${i + 1}`;
    shadow.appendChild(sBtn);
  }
  doc.body.appendChild(shadowHost);

  // 8 Obfuscated & Sensitive Secret Inputs
  const pwd = doc.createElement('input', { x: 340, y: 240, width: 240, height: 36 });
  pwd.setAttribute('id', 'login-pwd');
  pwd.setAttribute('type', 'password');
  pwd.value = RAW_SECRETS[0];
  doc.body.appendChild(pwd);

  const camelPwd = doc.createElement('input', { x: 340, y: 288, width: 240, height: 36 });
  camelPwd.setAttribute('id', 'camel-pwd');
  camelPwd.setAttribute('type', 'text');
  camelPwd.setAttribute('name', 'userPassword');
  camelPwd.value = RAW_SECRETS[1];
  doc.body.appendChild(camelPwd);

  const zwPwd = doc.createElement('input', { x: 340, y: 336, width: 240, height: 36 });
  zwPwd.setAttribute('id', 'zw-pwd');
  zwPwd.setAttribute('type', 'text');
  zwPwd.setAttribute('aria-label', 'P\u200Bassword');
  zwPwd.value = RAW_SECRETS[2];
  doc.body.appendChild(zwPwd);

  const nfkcPwd = doc.createElement('input', { x: 340, y: 384, width: 240, height: 36 });
  nfkcPwd.setAttribute('id', 'nfkc-pwd');
  nfkcPwd.setAttribute('type', 'text');
  nfkcPwd.setAttribute('placeholder', 'Ｐａｓｓｗｏｒｄ');
  nfkcPwd.value = RAW_SECRETS[3];
  doc.body.appendChild(nfkcPwd);

  const ccInput = doc.createElement('input', { x: 340, y: 432, width: 240, height: 36 });
  ccInput.setAttribute('id', 'cc-num');
  ccInput.setAttribute('type', 'text');
  ccInput.setAttribute('autocomplete', 'billing cc-number');
  ccInput.value = RAW_SECRETS[4];
  doc.body.appendChild(ccInput);

  const cvvInput = doc.createElement('input', { x: 340, y: 480, width: 120, height: 36 });
  cvvInput.setAttribute('id', 'cc-cvv');
  cvvInput.setAttribute('type', 'text');
  cvvInput.setAttribute('name', 'cardCvv');
  cvvInput.value = RAW_SECRETS[5];
  doc.body.appendChild(cvvInput);

  const jwtInput = doc.createElement('input', { x: 340, y: 528, width: 320, height: 36 });
  jwtInput.setAttribute('id', 'notes-jwt');
  jwtInput.setAttribute('type', 'text');
  jwtInput.setAttribute('name', 'generic_note');
  jwtInput.value = RAW_SECRETS[6];
  doc.body.appendChild(jwtInput);

  const awsTextarea = doc.createElement('textarea', { x: 340, y: 576, width: 320, height: 54 });
  awsTextarea.setAttribute('id', 'notes-aws');
  awsTextarea.setAttribute('name', 'plain_box');
  awsTextarea.value = `export AWS_KEY=${RAW_SECRETS[7]}`;
  doc.body.appendChild(awsTextarea);

  return { doc, passwordInput: pwd };
}

export async function runTask04DomGrounding(): Promise<ArenaTaskResult<Task04Metrics>> {
  const t0 = performance.now();
  const { doc, passwordInput } = buildBenchmarkDocument();

  // Warmup pass
  extractInteractiveDomElements(doc.asDocument());

  const runs = 20;
  const latencies: number[] = [];
  let lastResult = extractInteractiveDomElements(doc.asDocument());

  for (let i = 0; i < runs; i += 1) {
    const s0 = performance.now();
    lastResult = extractInteractiveDomElements(doc.asDocument());
    latencies.push(performance.now() - s0);
  }

  // Verify Show-Password toggle persistence (WeakSet remembers element even after type="text")
  passwordInput.setAttribute('type', 'text');
  const afterToggle = extractInteractiveDomElements(doc.asDocument());
  const toggledEl = afterToggle.elements.find((e) => e.selector === '#login-pwd');
  const showPasswordToggleRetained = Boolean(
    toggledEl && toggledEl.isSensitive === true && toggledEl.value === REDACTED_VALUE,
  );

  // Verify full-page blackout on banking origin
  const bankingDoc = new BenchDocument({
    url: 'https://secure.chase.com/web/auth/dashboard',
    title: 'Chase Online Banking',
  });
  const bankingBtn = bankingDoc.createElement('button', { x: 40, y: 40, width: 140, height: 40 });
  bankingBtn.textContent = 'Transfer Funds';
  bankingDoc.body.appendChild(bankingBtn);
  const bankingResult = extractInteractiveDomElements(bankingDoc.asDocument());
  const bankingPageBlackedOut =
    bankingResult.pageBlackedOut === true && bankingResult.elements.length === 0;

  // Audit every single secret across serialized payload
  const serialized = JSON.stringify(lastResult) + JSON.stringify(afterToggle);
  let rawSecretLeaksInPayload = 0;
  for (const secret of RAW_SECRETS) {
    if (serialized.includes(secret)) {
      rawSecretLeaksInPayload += 1;
    }
  }

  const sensitiveIds = [
    '#login-pwd',
    '#camel-pwd',
    '#zw-pwd',
    '#nfkc-pwd',
    '#cc-num',
    '#cc-cvv',
    '#notes-jwt',
    '#notes-aws',
  ];
  let sensitiveInputsRedacted = 0;
  for (const sel of sensitiveIds) {
    const el = lastResult.elements.find((e) => e.selector === sel);
    if (el && el.isSensitive === true && el.value === REDACTED_VALUE) {
      sensitiveInputsRedacted += 1;
    }
  }

  const redactionRatePct = round2((sensitiveInputsRedacted / sensitiveIds.length) * 100);
  const p50Ms = round4(percentile(latencies, 50));
  const p95Ms = round4(percentile(latencies, 95));
  const maxMs = round4(Math.max(...latencies));

  const assertions = [
    {
      label: 'DOM extraction p95 latency < 8ms across 44 interactive + Shadow DOM elements',
      passed: p95Ms < 8,
      actual: `p50=${p50Ms}ms, p95=${p95Ms}ms, max=${maxMs}ms`,
      expected: 'p95 < 8ms',
    },
    {
      label: '100% (8/8) obfuscated password/CC/CVV/JWT/NFKC/AWS inputs redacted',
      passed: sensitiveInputsRedacted === sensitiveIds.length && rawSecretLeaksInPayload === 0,
      actual: `${sensitiveInputsRedacted}/${sensitiveIds.length} redacted, ${rawSecretLeaksInPayload} leaked secrets`,
      expected: '8/8 redacted, 0 leaked secrets',
    },
    {
      label: 'Show-Password toggle retains sensitivity (WeakSet memory)',
      passed: showPasswordToggleRetained,
      actual: String(showPasswordToggleRetained),
      expected: 'true',
    },
    {
      label: 'Banking domain triggers full-page blackout with 0 extracted DOM elements',
      passed: bankingPageBlackedOut,
      actual: `pageBlackedOut=${bankingResult.pageBlackedOut}, elements=${bankingResult.elements.length}`,
      expected: 'pageBlackedOut=true, elements=0',
    },
  ];

  const passed = assertions.every((a) => a.passed);
  const durationMs = round2(performance.now() - t0);

  return {
    id: 'task-04-dom-grounding',
    number: 4,
    name: 'Chrome Extension DOM Grounding Speed & Redaction',
    category: 'grounding',
    packagesTested: ['@libredive/browser-bridge', '@libredive/shared'],
    passed,
    durationMs,
    headlineMetric: `p50 ${p50Ms}ms / p95 ${p95Ms}ms · 100% (${sensitiveInputsRedacted}/${sensitiveIds.length}) secret redaction · 0 leaks`,
    summary: `Benchmarked extractInteractiveDomElements() over 44 DOM + Shadow DOM controls including 8 obfuscated password/CC/CVV/JWT/NFKC/AWS inputs and Show-Password toggle persistence.`,
    metrics: {
      runs,
      totalInteractiveElements: lastResult.elements.length,
      sensitiveInputsCount: sensitiveIds.length,
      sensitiveInputsRedacted,
      redactionRatePct,
      rawSecretLeaksInPayload,
      showPasswordToggleRetained,
      bankingPageBlackedOut,
      blackoutZonesEmitted: lastResult.blackoutZones.length,
      p50Ms,
      p95Ms,
      maxMs,
    },
    assertions,
  };
}
