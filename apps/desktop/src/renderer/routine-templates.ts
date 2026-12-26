import type { RoutineTemplateItem } from '@libredive/overlay-ui';
import type { DaemonApiCaller } from './provider-discovery.js';

export interface RawDaemonRoutineTemplate {
  id: string;
  title?: string;
  name?: string;
  description?: string;
  mode?: string;
  category?: string;
  triggerPhrase?: string;
  voiceTrigger?: string;
  safetyBadge?: string;
  safetyLabel?: string;
  stepDescriptions?: unknown[];
  actions?: unknown[];
  stepCount?: number;
  installed?: boolean;
}

export interface InstallRoutineTemplateResult {
  ok: boolean;
  alreadyInstalled: boolean;
  status: number;
}

/**
 * Maps a raw daemon Starter Routine Library template payload into the canonical
 * `@libredive/overlay-ui` `RoutineTemplateItem` shape.
 */
export function mapDaemonRoutineTemplate(raw: RawDaemonRoutineTemplate): RoutineTemplateItem {
  const stepCount = Array.isArray(raw.stepDescriptions)
    ? raw.stepDescriptions.length
    : Array.isArray(raw.actions)
      ? raw.actions.length
      : typeof raw.stepCount === 'number'
        ? raw.stepCount
        : 1;

  return {
    id: String(raw.id),
    name: raw.title ?? raw.name ?? String(raw.id),
    description: raw.description ?? 'Starter LibreDive routine template',
    mode: raw.mode === 'act' ? 'act' : 'guide',
    ...(raw.category ? { category: raw.category } : {}),
    ...(raw.triggerPhrase ?? raw.voiceTrigger
      ? { voiceTrigger: raw.triggerPhrase ?? raw.voiceTrigger }
      : {}),
    ...(raw.safetyBadge ?? raw.safetyLabel
      ? { safetyLabel: raw.safetyBadge ?? raw.safetyLabel }
      : {}),
    stepCount,
    installed: Boolean(raw.installed),
  };
}

/**
 * Fetches curated starter routine templates via authenticated `GET /api/routines/templates`
 * routed through Electron's `daemonFetch()` IPC proxy.
 */
export async function fetchDesktopRoutineTemplates(
  daemonApi: DaemonApiCaller,
): Promise<RoutineTemplateItem[]> {
  try {
    const res = await daemonApi({ path: '/api/routines/templates', method: 'GET' });
    if (res.ok && res.data && typeof res.data === 'object') {
      const data = res.data as { templates?: RawDaemonRoutineTemplate[] };
      if (Array.isArray(data.templates)) {
        return data.templates.map(mapDaemonRoutineTemplate);
      }
    }
  } catch {
    // Daemon offline / standalone mode.
  }
  return [];
}

/**
 * Installs a curated starter routine template idempotently via authenticated
 * `POST /api/routines/install-template` routed through Electron's `daemonFetch()` IPC proxy.
 */
export async function installDesktopRoutineTemplate(
  templateId: string,
  daemonApi: DaemonApiCaller,
): Promise<InstallRoutineTemplateResult> {
  const trimmed = templateId.trim();
  if (!trimmed) {
    return { ok: false, alreadyInstalled: false, status: 400 };
  }

  try {
    const res = await daemonApi({
      path: '/api/routines/install-template',
      method: 'POST',
      body: { templateId: trimmed },
    });
    if (res.ok) {
      const payload = (res.data && typeof res.data === 'object' ? res.data : {}) as {
        alreadyInstalled?: boolean;
      };
      return {
        ok: true,
        alreadyInstalled: Boolean(payload.alreadyInstalled),
        status: res.status,
      };
    }
    return { ok: false, alreadyInstalled: false, status: res.status };
  } catch {
    return { ok: false, alreadyInstalled: false, status: 0 };
  }
}
