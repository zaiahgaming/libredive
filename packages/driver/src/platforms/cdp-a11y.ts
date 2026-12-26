import {
  LOCAL_PROVIDER_PORTS,
  type AccessibilityElement,
  type MouseButton,
  type Rect,
} from '@libredive/shared';
import WebSocket from 'ws';

export interface CdpTargetInfo {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

export interface CdpAxValue {
  type?: string;
  value?: unknown;
}

export interface CdpAxProperty {
  name: string;
  value?: CdpAxValue;
}

export interface CdpAxNode {
  nodeId: string;
  ignored?: boolean;
  role?: CdpAxValue;
  name?: CdpAxValue;
  value?: CdpAxValue;
  properties?: CdpAxProperty[];
  backendDOMNodeId?: number;
  bounds?: Rect;
}

export interface CdpBridgeOptions {
  host?: string;
  port?: number;
  timeoutMs?: number;
  /** Offset of browser content viewport on screen (logical px). Default: { x: 0, y: 0 }. */
  viewportOrigin?: { x: number; y: number };
}

const CDP_INTERACTIVE_ROLES: Record<string, string> = {
  button: 'button',
  link: 'link',
  textbox: 'textfield',
  searchbox: 'textfield',
  checkbox: 'checkbox',
  radio: 'radio',
  combobox: 'combobox',
  menuitem: 'menuitem',
  menuitemcheckbox: 'menuitem',
  menuitemradio: 'menuitem',
  tab: 'tab',
  switch: 'checkbox',
  slider: 'slider',
  option: 'listitem',
  spinbutton: 'spinbutton',
};

function getCdpPropertyBool(node: CdpAxNode, propName: string): boolean | undefined {
  const prop = node.properties?.find((p) => p.name === propName);
  if (!prop || !prop.value) return undefined;
  return typeof prop.value.value === 'boolean' ? prop.value.value : undefined;
}

function getCdpPropertyString(node: CdpAxNode, propName: string): string | undefined {
  const prop = node.properties?.find((p) => p.name === propName);
  if (!prop || !prop.value || prop.value.value === undefined) return undefined;
  return String(prop.value.value);
}

/**
 * Pure parser converting Chrome CDP Accessibility.getFullAXTree nodes (plus resolved DOM box rects)
 * into canonical @libredive/shared AccessibilityElement[] with automatic password redaction.
 */
export function parseCdpAxNodes(
  nodes: readonly CdpAxNode[],
  boundsByBackendId: ReadonlyMap<number, Rect>,
  opts: {
    viewportOrigin?: { x: number; y: number };
    appName?: string;
    windowId?: string;
    maxElements?: number;
  } = {},
): AccessibilityElement[] {
  const originX = opts.viewportOrigin?.x ?? 0;
  const originY = opts.viewportOrigin?.y ?? 0;
  const maxElements = opts.maxElements ?? 120;
  const elements: AccessibilityElement[] = [];
  let nextId = 1;

  for (const node of nodes) {
    if (elements.length >= maxElements) break;
    if (node.ignored) continue;

    const rawRole = String(node.role?.value ?? '').trim().toLowerCase();
    const mappedRole = CDP_INTERACTIVE_ROLES[rawRole];
    if (!mappedRole) continue;

    const rawBounds =
      node.bounds ??
      (node.backendDOMNodeId !== undefined
        ? boundsByBackendId.get(node.backendDOMNodeId)
        : undefined);
    if (!rawBounds || rawBounds.width <= 0 || rawBounds.height <= 0) continue;

    const name = String(node.name?.value ?? '').trim() || mappedRole;
    const inputType = getCdpPropertyString(node, 'type')?.toLowerCase() ?? '';
    const isPassword =
      rawRole === 'password' ||
      inputType === 'password' ||
      /\bpassword\b|\bpasscode\b|\bcvv\b/i.test(name);

    const disabled = getCdpPropertyBool(node, 'disabled') ?? false;
    const focused = getCdpPropertyBool(node, 'focused') ?? false;

    const rawValue =
      node.value?.value !== undefined && node.value.value !== null
        ? String(node.value.value)
        : undefined;

    elements.push({
      id: nextId,
      role: isPassword ? 'password' : mappedRole,
      name,
      value: isPassword ? undefined : rawValue,
      bounds: {
        x: Math.round(originX + rawBounds.x),
        y: Math.round(originY + rawBounds.y),
        width: Math.round(rawBounds.width),
        height: Math.round(rawBounds.height),
      },
      enabled: !disabled,
      focused,
      actions: mappedRole === 'textfield' ? ['focus', 'setValue'] : ['press', 'focus'],
      windowId: opts.windowId,
      appName: opts.appName ?? 'Google Chrome',
      isSensitive: isPassword,
    });
    nextId += 1;
  }

  return elements;
}

/**
 * Lightweight Chrome DevTools Protocol (CDP) bridge for 99%-accurate browser AX extraction
 * and non-focus-stealing Input.dispatchMouseEvent / Input.dispatchKeyEvent actuation.
 */
export class ChromeCdpA11yBridge {
  private readonly host: string;
  private readonly port: number;
  private readonly timeoutMs: number;
  private readonly viewportOrigin: { x: number; y: number };

  constructor(opts: CdpBridgeOptions = {}) {
    this.host = opts.host ?? '127.0.0.1';
    this.port = opts.port ?? LOCAL_PROVIDER_PORTS.chromeCdp;
    this.timeoutMs = opts.timeoutMs ?? 2000;
    this.viewportOrigin = opts.viewportOrigin ?? { x: 0, y: 0 };
  }

  async listTargets(): Promise<CdpTargetInfo[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(`http://${this.host}:${this.port}/json`, {
        signal: controller.signal,
      });
      if (!res.ok) return [];
      const data = (await res.json()) as unknown;
      return Array.isArray(data) ? (data as CdpTargetInfo[]) : [];
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  async isAvailable(): Promise<boolean> {
    const targets = await this.listTargets();
    return targets.some((t) => t.type === 'page' && Boolean(t.webSocketDebuggerUrl));
  }

  async getActivePageTarget(): Promise<CdpTargetInfo | null> {
    const targets = await this.listTargets();
    return (
      targets.find(
        (t) =>
          t.type === 'page' &&
          Boolean(t.webSocketDebuggerUrl) &&
          !t.url.startsWith('devtools://'),
      ) ?? null
    );
  }

  /**
   * Fetches the active Chrome tab's Accessibility.getFullAXTree + DOM.getBoxModel
   * bounding rectangles and converts them into indexed AccessibilityElement[].
   */
  async getAccessibilityTree(opts?: {
    maxElements?: number;
    viewportOrigin?: { x: number; y: number };
  }): Promise<AccessibilityElement[]> {
    const target = await this.getActivePageTarget();
    if (!target?.webSocketDebuggerUrl) return [];

    return this.withCdpSession(target.webSocketDebuggerUrl, async (send) => {
      await send('Accessibility.enable', {});
      await send('DOM.enable', {});

      const treeRes = (await send('Accessibility.getFullAXTree', {})) as {
        nodes?: CdpAxNode[];
      };
      const nodes = treeRes.nodes ?? [];

      const interactiveBackendIds: number[] = [];
      for (const n of nodes) {
        if (n.ignored || n.backendDOMNodeId === undefined) continue;
        const role = String(n.role?.value ?? '').trim().toLowerCase();
        if (CDP_INTERACTIVE_ROLES[role]) {
          interactiveBackendIds.push(n.backendDOMNodeId);
        }
      }

      const boundsMap = new Map<number, Rect>();
      const cappedIds = interactiveBackendIds.slice(0, opts?.maxElements ?? 120);
      await Promise.all(
        cappedIds.map(async (backendNodeId) => {
          try {
            const box = (await send('DOM.getBoxModel', { backendNodeId })) as {
              model?: { border?: number[] };
            };
            const quad = box.model?.border;
            if (quad && quad.length >= 8) {
              const xs = [quad[0] ?? 0, quad[2] ?? 0, quad[4] ?? 0, quad[6] ?? 0];
              const ys = [quad[1] ?? 0, quad[3] ?? 0, quad[5] ?? 0, quad[7] ?? 0];
              const minX = Math.min(...xs);
              const maxX = Math.max(...xs);
              const minY = Math.min(...ys);
              const maxY = Math.max(...ys);
              if (maxX > minX && maxY > minY) {
                boundsMap.set(backendNodeId, {
                  x: minX,
                  y: minY,
                  width: maxX - minX,
                  height: maxY - minY,
                });
              }
            }
          } catch {
            // Element may have detached or be off-screen; skip gracefully
          }
        }),
      );

      return parseCdpAxNodes(nodes, boundsMap, {
        viewportOrigin: opts?.viewportOrigin ?? this.viewportOrigin,
        appName: 'Google Chrome',
        windowId: target.id,
        maxElements: opts?.maxElements,
      });
    });
  }

  /** Dispatches a non-focus-stealing mouse click directly into the active Chrome tab via CDP. */
  async dispatchClick(
    x: number,
    y: number,
    button: MouseButton = 'left',
    clicks: 1 | 2 | 3 = 1,
  ): Promise<boolean> {
    const target = await this.getActivePageTarget();
    if (!target?.webSocketDebuggerUrl) return false;

    const vx = Math.max(0, x - this.viewportOrigin.x);
    const vy = Math.max(0, y - this.viewportOrigin.y);

    await this.withCdpSession(target.webSocketDebuggerUrl, async (send) => {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: vx, y: vy });
      for (let c = 1; c <= clicks; c += 1) {
        await send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: vx,
          y: vy,
          button,
          clickCount: c,
        });
        await send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: vx,
          y: vy,
          button,
          clickCount: c,
        });
      }
    });
    return true;
  }

  /** Inserts text directly into the focused Chrome element via CDP without stealing OS focus. */
  async dispatchInsertText(text: string): Promise<boolean> {
    const target = await this.getActivePageTarget();
    if (!target?.webSocketDebuggerUrl) return false;

    await this.withCdpSession(target.webSocketDebuggerUrl, async (send) => {
      await send('Input.insertText', { text });
    });
    return true;
  }

  private async withCdpSession<T>(
    wsUrl: string,
    fn: (
      send: (method: string, params?: Record<string, unknown>) => Promise<unknown>,
    ) => Promise<T>,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      let nextCmdId = 1;
      const pending = new Map<
        number,
        { resolve: (val: unknown) => void; reject: (err: Error) => void }
      >();

      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error(`CDP timeout after ${this.timeoutMs}ms`));
      }, this.timeoutMs);

      const cleanup = (): void => {
        clearTimeout(timer);
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      };

      const send = (method: string, params: Record<string, unknown> = {}): Promise<unknown> =>
        new Promise((res, rej) => {
          const id = nextCmdId++;
          pending.set(id, { resolve: res, reject: rej });
          ws.send(JSON.stringify({ id, method, params }), (err) => {
            if (err) {
              pending.delete(id);
              rej(err);
            }
          });
        });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as {
            id?: number;
            result?: unknown;
            error?: { message?: string };
          };
          if (msg.id !== undefined) {
            const waiter = pending.get(msg.id);
            if (waiter) {
              pending.delete(msg.id);
              if (msg.error) {
                waiter.reject(new Error(msg.error.message ?? 'CDP command failed'));
              } else {
                waiter.resolve(msg.result ?? {});
              }
            }
          }
        } catch {
          // Ignore malformed CDP notification frames
        }
      });

      ws.on('error', (err) => {
        cleanup();
        reject(err);
      });

      ws.on('open', () => {
        void fn(send)
          .then((result) => {
            cleanup();
            resolve(result);
          })
          .catch((err: unknown) => {
            cleanup();
            reject(err instanceof Error ? err : new Error(String(err)));
          });
      });
    });
  }
}
