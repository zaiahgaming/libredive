import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { STARTER_ROUTINE_TEMPLATES } from '@libredive/core';
import {
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  DEFAULT_SKYDIVE_SETTINGS,
  SkydiveSettingsSchema,
  type BlackoutZone,
  type ComputerAction,
  type ControlMode,
  type RouterPresetId,
  type SafetyPreset,
  type SkydiveSettings,
} from '@libredive/shared';
import {
  DaemonApiError,
  type DaemonRoutine,
  type DaemonRoutineTemplate,
} from './client.js';
import { redactSecrets, renderTable } from './format.js';
import type { PowerCommandContext, StarterConfig } from './power-commands.js';

// ============================================================================
// Secret Detection & Deep Scrubbing (Strictly Secret-Free Config Export/Import)
// ============================================================================

export interface EmbeddedSecretViolation {
  path: string;
  reason: string;
}

const FORBIDDEN_SECRET_KEY_RE =
  /^(?:api[-_]?key|auth[-_]?token|daemon[-_]?token|access[-_]?token|refresh[-_]?token|bearer[-_]?token|id[-_]?token|token|secret|client[-_]?secret|password|passwd|pwd|private[-_]?key|access[-_]?key|secret[-_]?access[-_]?key|authorization|x[-_]?api[-_]?key|x[-_]?libredive[-_]?token|cookie|set[-_]?cookie)$/i;

const EMBEDDED_SECRET_VALUE_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'Bearer token value', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i },
  { label: 'OpenAI/Anthropic/OpenRouter secret key', pattern: /\bsk-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_-]{12,}\b/ },
  { label: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { label: 'Groq API key', pattern: /\bgsk_[A-Za-z0-9]{16,}\b/ },
  { label: 'GitHub personal access token', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { label: 'AWS access key ID', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'Slack token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/ },
  { label: 'PEM private key material', pattern: /-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY-----/ },
  { label: 'URL query token parameter', pattern: /[?&]token=[^&\s"'`]{6,}/i },
];

/**
 * Recursively inspects any parsed JSON structure for embedded secrets
 * (forbidden secret keys OR raw secret value patterns).
 * NEVER includes any raw secret values in returned violation descriptions!
 */
export function detectEmbeddedSecrets(
  value: unknown,
  currentPath = '$',
): EmbeddedSecretViolation[] {
  const violations: EmbeddedSecretViolation[] = [];

  const visit = (node: unknown, path: string) => {
    if (node === null || node === undefined) return;

    if (typeof node === 'string') {
      const trimmed = node.trim();
      if (!trimmed) return;
      for (const rule of EMBEDDED_SECRET_VALUE_PATTERNS) {
        if (rule.pattern.test(trimmed)) {
          violations.push({
            path,
            reason: `Contains embedded ${rule.label}`,
          });
          break;
        }
      }
      return;
    }

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        visit(node[i], `${path}[${i}]`);
      }
      return;
    }

    if (typeof node === 'object') {
      for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
        const childPath = path === '$' ? key : `${path}.${key}`;
        if (FORBIDDEN_SECRET_KEY_RE.test(key)) {
          const isNonEmpty =
            (typeof child === 'string' && child.trim().length > 0) ||
            (typeof child === 'number') ||
            (typeof child === 'boolean') ||
            (typeof child === 'object' && child !== null);
          if (isNonEmpty) {
            violations.push({
              path: childPath,
              reason: `Forbidden secret field "${key}" is not allowed in portable configs`,
            });
            continue;
          }
        }
        visit(child, childPath);
      }
    }
  };

  visit(value, currentPath);
  return violations;
}

/**
 * Deeply strips any forbidden secret keys (`apiKey`, `token`, `secret`, `password`,
 * `Authorization`, `x-api-key`, etc.) and redacts inline secret value patterns.
 */
export function scrubConfigSecretsDeep<T>(value: T): T {
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    let out = redactSecrets(value);
    for (const rule of EMBEDDED_SECRET_VALUE_PATTERNS) {
      out = out.replace(new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`), '[REDACTED]');
    }
    return out as unknown as T;
  }

  if (Array.isArray(value)) {
    return value.map((item) => scrubConfigSecretsDeep(item)) as unknown as T;
  }

  if (typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_SECRET_KEY_RE.test(key)) {
        continue;
      }
      clean[key] = scrubConfigSecretsDeep(child);
    }
    return clean as T;
  }

  return value;
}

// ============================================================================
// Portable Secret-Free Config Bundle Types & Helpers
// ============================================================================

export interface PortableCustomRoutine {
  id: string;
  name: string;
  description: string;
  voiceTrigger: string;
  mode: ControlMode;
  appName?: string;
  tags?: string[];
  defaultParams?: Record<string, string>;
  actions: ComputerAction[];
}

export interface PortableConfigBundle {
  schemaVersion: 1;
  kind: 'libredive-config';
  secretFree: true;
  exportedAt: string;
  source: 'daemon' | 'local';
  routing: {
    activePresetId: RouterPresetId;
    roleAssignments: SkydiveSettings['roleAssignments'];
  };
  hotkeys: {
    openShortcut: string;
    voiceToggleShortcut: string;
    pushToTalkShortcut: string;
  };
  safety: {
    safetyPreset: SafetyPreset;
    neverListUiPatterns: string[];
    neverListShellPatterns: string[];
    yubikeySafeLoginMode: boolean;
    hardTakeoverLock: boolean;
  };
  privacy: {
    memoryEnabled: boolean;
    blackoutZones: BlackoutZone[];
    perAppInstructions: Record<string, string>;
    customInstructions: string;
    sessionBudgetUsd: number;
  };
  behavior: {
    controlMode: ControlMode;
    theme: SkydiveSettings['theme'];
    hudAnchor: SkydiveSettings['hudAnchor'];
    modelSpeed: SkydiveSettings['modelSpeed'];
    mouseSpeed: SkydiveSettings['mouseSpeed'];
    keepFocus: SkydiveSettings['keepFocus'];
    voiceActivationMode: SkydiveSettings['voiceActivationMode'];
    voiceReplies: SkydiveSettings['voiceReplies'];
    ttsVoice: string;
  };
  customRoutines: PortableCustomRoutine[];
}

interface LocalStarterConfigFile extends StarterConfig {
  hotkeys?: PortableConfigBundle['hotkeys'];
  privacy?: Partial<PortableConfigBundle['privacy']>;
  customRoutines?: PortableCustomRoutine[];
  installedTemplates?: string[];
}

function resolveLocalConfigPath(
  env: NodeJS.ProcessEnv,
  cwd: string,
  explicitPath?: string,
): string {
  if (explicitPath?.trim()) {
    return resolve(cwd, explicitPath.trim());
  }
  const fromEnv = env.LIBREDIVE_CONFIG_FILE?.trim();
  if (fromEnv) return resolve(cwd, fromEnv);
  const home = env.HOME || env.USERPROFILE || homedir();
  return join(home, '.libredive', 'config.json');
}

function readLocalConfigSafe(configPath: string): LocalStarterConfigFile | null {
  if (!existsSync(configPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as LocalStarterConfigFile;
    }
    return null;
  } catch {
    return null;
  }
}

function writeSecureJsonFile(filePath: string, payload: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Non-fatal on filesystems without POSIX chmod
  }
}

function buildPortableBundleFromSettings(
  settings: SkydiveSettings,
  routines: readonly DaemonRoutine[],
  source: 'daemon' | 'local',
): PortableConfigBundle {
  const customRoutines: PortableCustomRoutine[] = routines
    .filter((r) => !r.builtIn)
    .map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      voiceTrigger: r.voiceTrigger,
      mode: r.mode,
      ...(r.appName ? { appName: r.appName } : {}),
      ...(r.tags ? { tags: r.tags } : {}),
      ...(r.defaultParams ? { defaultParams: r.defaultParams } : {}),
      actions: r.actions,
    }));

  const rawBundle: PortableConfigBundle = {
    schemaVersion: 1,
    kind: 'libredive-config',
    secretFree: true,
    exportedAt: new Date().toISOString(),
    source,
    routing: {
      activePresetId: settings.activePresetId,
      roleAssignments: settings.roleAssignments,
    },
    hotkeys: {
      openShortcut: settings.openShortcut,
      voiceToggleShortcut: settings.voiceToggleShortcut,
      pushToTalkShortcut: settings.pushToTalkShortcut,
    },
    safety: {
      safetyPreset: settings.safetyPreset,
      neverListUiPatterns: [...settings.neverListUiPatterns],
      neverListShellPatterns: [...settings.neverListShellPatterns],
      yubikeySafeLoginMode: settings.yubikeySafeLoginMode,
      hardTakeoverLock: settings.hardTakeoverLock,
    },
    privacy: {
      memoryEnabled: settings.memoryEnabled,
      blackoutZones: settings.blackoutZones,
      perAppInstructions: { ...settings.perAppInstructions },
      customInstructions: settings.customInstructions,
      sessionBudgetUsd: settings.sessionBudgetUsd,
    },
    behavior: {
      controlMode: settings.controlMode,
      theme: settings.theme,
      hudAnchor: settings.hudAnchor,
      modelSpeed: settings.modelSpeed,
      mouseSpeed: settings.mouseSpeed,
      keepFocus: settings.keepFocus,
      voiceActivationMode: settings.voiceActivationMode,
      voiceReplies: settings.voiceReplies,
      ttsVoice: settings.ttsVoice,
    },
    customRoutines,
  };

  return scrubConfigSecretsDeep(rawBundle);
}

// ============================================================================
// Command: `libredive config export [--out <file>] [--json]`
// ============================================================================

export interface ConfigExportOptions {
  outFile?: string;
  configFile?: string;
}

export async function runConfigExportCommand(
  ctx: PowerCommandContext,
  opts: ConfigExportOptions,
): Promise<number> {
  const { client, json, env, cwd, styler, writeOut } = ctx;

  let bundle: PortableConfigBundle;
  try {
    const [settings, routinesRes] = await Promise.all([
      client.getSettings(),
      client.getRoutines(),
    ]);
    bundle = buildPortableBundleFromSettings(settings, routinesRes.routines, 'daemon');
  } catch (err) {
    if (err instanceof DaemonApiError && err.statusCode === 401) {
      throw err;
    }
    // Offline fallback: export from local ~/.libredive/config.json merged with defaults
    const localPath = resolveLocalConfigPath(env, cwd, opts.configFile);
    const local = readLocalConfigSafe(localPath);
    const mergedSettings = SkydiveSettingsSchema.parse({
      ...DEFAULT_SKYDIVE_SETTINGS,
      ...(local?.preset ? { activePresetId: local.preset } : {}),
      ...(local?.mode ? { controlMode: local.mode } : {}),
      ...(local?.hotkeys ?? {}),
      ...(local?.safety
        ? {
            safetyPreset: local.safety.preset,
            yubikeySafeLoginMode: local.safety.yubikeySafeLoginMode,
            hardTakeoverLock: local.safety.hardTakeoverLock,
          }
        : {}),
      ...(local?.privacy ?? {}),
    });
    const localRoutines: DaemonRoutine[] = (local?.customRoutines ?? []).map((r) => ({
      ...r,
      builtIn: false,
    }));
    bundle = buildPortableBundleFromSettings(mergedSettings, localRoutines, 'local');
  }

  // Final defense-in-depth scrub + assertion
  const cleanBundle = scrubConfigSecretsDeep(bundle);
  const violations = detectEmbeddedSecrets(cleanBundle);
  if (violations.length > 0) {
    throw new Error(
      `Refusing to export config containing embedded secrets at: ${violations.map((v) => v.path).join(', ')}`,
    );
  }

  if (opts.outFile?.trim()) {
    const outPath = resolve(cwd, opts.outFile.trim());
    writeSecureJsonFile(outPath, cleanBundle);

    if (json) {
      writeOut(
        `${JSON.stringify(
          {
            ok: true,
            outPath,
            secretFree: true,
            source: cleanBundle.source,
            preset: cleanBundle.routing.activePresetId,
            customRoutinesCount: cleanBundle.customRoutines.length,
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }

    writeOut(
      [
        `${styler.green('✓')} Exported secret-free LibreDive config (${styler.dim(`0600`)}) → ${styler.bold(outPath)}`,
        `  Source: ${styler.cyan(cleanBundle.source)}  Preset: ${styler.bold(cleanBundle.routing.activePresetId)}  Safety: ${cleanBundle.safety.safetyPreset}  Custom Routines: ${cleanBundle.customRoutines.length}`,
        `  ${styler.dim('Verified 100% secret-free (no API keys, tokens, passwords, or Authorization headers).')}`,
        '',
      ].join('\n'),
    );
    return 0;
  }

  // No --out file: print portable JSON bundle to stdout (ideal for piping / `--json`)
  writeOut(`${JSON.stringify(cleanBundle, null, 2)}\n`);
  return 0;
}

// ============================================================================
// Command: `libredive config import <file> [--json]`
// ============================================================================

export interface ConfigImportOptions {
  filePath?: string;
  configFile?: string;
}

export async function runConfigImportCommand(
  ctx: PowerCommandContext,
  opts: ConfigImportOptions,
): Promise<number> {
  const { client, json, env, cwd, styler, writeOut, writeErr } = ctx;

  if (!opts.filePath?.trim()) {
    writeErr('Usage: libredive config import <file> [--config-file <path>] [--json]\n');
    return 1;
  }

  const inputPath = resolve(cwd, opts.filePath.trim());
  if (!existsSync(inputPath)) {
    writeErr(`Config file not found: ${inputPath}\n`);
    return 1;
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(readFileSync(inputPath, 'utf8')) as unknown;
  } catch (err) {
    writeErr(`Invalid JSON in config file ${inputPath}: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
    writeErr(`Invalid config file ${inputPath}: top-level value must be a JSON object.\n`);
    return 1;
  }

  // HARD SECURITY GATE: Refuse ANY config file containing embedded secrets/tokens/passwords/headers!
  const violations = detectEmbeddedSecrets(parsedRaw);
  if (violations.length > 0) {
    const errorMsg = `Security refusal: config file contains embedded secret(s) (${violations.map((v) => `${v.path}: ${v.reason}`).join('; ')}). Remove all API keys, tokens, passwords, and Authorization headers before importing.`;
    if (json) {
      writeOut(
        `${JSON.stringify(
          {
            ok: false,
            refused: true,
            reason: 'EMBEDDED_SECRETS_DETECTED',
            violations,
            error: errorMsg,
          },
          null,
          2,
        )}\n`,
      );
    } else {
      writeErr(`${styler.red(styler.bold('✗ Security Refusal:'))} Embedded secret(s) detected in ${inputPath}\n`);
      for (const v of violations) {
        writeErr(`  • ${styler.bold(v.path)}: ${v.reason}\n`);
      }
      writeErr('  Strip all raw API keys, tokens, passwords, and Authorization headers and retry.\n');
    }
    return 1;
  }

  const obj = parsedRaw as Partial<PortableConfigBundle> & Partial<StarterConfig>;
  const isPortableBundle = obj.kind === 'libredive-config' || Boolean(obj.routing);
  const isStarterConfig = obj.version === 1 && typeof obj.preset === 'string';

  if (!isPortableBundle && !isStarterConfig) {
    writeErr(
      `Unsupported config format in ${inputPath}. Expected a LibreDive config bundle (kind: "libredive-config") or starter config.\n`,
    );
    return 1;
  }

  // Build validated SkydiveSettings patch
  const rawPatch: Record<string, unknown> = {};
  if (obj.routing?.activePresetId) rawPatch.activePresetId = obj.routing.activePresetId;
  else if (typeof obj.preset === 'string') rawPatch.activePresetId = obj.preset;

  if (obj.routing?.roleAssignments) rawPatch.roleAssignments = obj.routing.roleAssignments;
  if (obj.hotkeys) {
    if (obj.hotkeys.openShortcut) rawPatch.openShortcut = obj.hotkeys.openShortcut;
    if (obj.hotkeys.voiceToggleShortcut) rawPatch.voiceToggleShortcut = obj.hotkeys.voiceToggleShortcut;
    if (obj.hotkeys.pushToTalkShortcut) rawPatch.pushToTalkShortcut = obj.hotkeys.pushToTalkShortcut;
  }
  if (obj.safety) {
    const safety = obj.safety as Partial<PortableConfigBundle['safety']> & { preset?: SafetyPreset };
    if (safety.safetyPreset) rawPatch.safetyPreset = safety.safetyPreset;
    else if (safety.preset) rawPatch.safetyPreset = safety.preset;
    if (Array.isArray(safety.neverListUiPatterns)) rawPatch.neverListUiPatterns = safety.neverListUiPatterns;
    if (Array.isArray(safety.neverListShellPatterns)) rawPatch.neverListShellPatterns = safety.neverListShellPatterns;
    if (typeof safety.yubikeySafeLoginMode === 'boolean') rawPatch.yubikeySafeLoginMode = safety.yubikeySafeLoginMode;
    if (typeof safety.hardTakeoverLock === 'boolean') rawPatch.hardTakeoverLock = safety.hardTakeoverLock;
  }
  if (obj.privacy) {
    if (typeof obj.privacy.memoryEnabled === 'boolean') rawPatch.memoryEnabled = obj.privacy.memoryEnabled;
    if (Array.isArray(obj.privacy.blackoutZones)) rawPatch.blackoutZones = obj.privacy.blackoutZones;
    if (obj.privacy.perAppInstructions) rawPatch.perAppInstructions = obj.privacy.perAppInstructions;
    if (typeof obj.privacy.customInstructions === 'string') rawPatch.customInstructions = obj.privacy.customInstructions;
    if (typeof obj.privacy.sessionBudgetUsd === 'number') rawPatch.sessionBudgetUsd = obj.privacy.sessionBudgetUsd;
  }
  if (obj.behavior) {
    if (obj.behavior.controlMode) rawPatch.controlMode = obj.behavior.controlMode;
    if (obj.behavior.theme) rawPatch.theme = obj.behavior.theme;
    if (obj.behavior.hudAnchor) rawPatch.hudAnchor = obj.behavior.hudAnchor;
    if (obj.behavior.modelSpeed) rawPatch.modelSpeed = obj.behavior.modelSpeed;
    if (obj.behavior.mouseSpeed) rawPatch.mouseSpeed = obj.behavior.mouseSpeed;
    if (obj.behavior.keepFocus) rawPatch.keepFocus = obj.behavior.keepFocus;
    if (obj.behavior.voiceActivationMode) rawPatch.voiceActivationMode = obj.behavior.voiceActivationMode;
    if (obj.behavior.voiceReplies) rawPatch.voiceReplies = obj.behavior.voiceReplies;
    if (obj.behavior.ttsVoice) rawPatch.ttsVoice = obj.behavior.ttsVoice;
  } else if (obj.mode) {
    rawPatch.controlMode = obj.mode;
  }

  const parsedPatch = SkydiveSettingsSchema.partial().safeParse(rawPatch);
  if (!parsedPatch.success) {
    writeErr(`Invalid settings inside config file: ${parsedPatch.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}\n`);
    return 1;
  }

  const customRoutines = Array.isArray(obj.customRoutines) ? obj.customRoutines : [];

  // 1. Apply to live daemon if reachable (enforcing 401 if daemon rejects auth!)
  let appliedToDaemon = false;
  let importedRoutinesCount = 0;
  try {
    await client.updateSettings(parsedPatch.data);
    appliedToDaemon = true;
    for (const r of customRoutines) {
      try {
        await client.createRoutine({
          id: r.id,
          name: r.name,
          description: r.description,
          voiceTrigger: r.voiceTrigger,
          mode: r.mode,
          appName: r.appName,
          tags: r.tags,
          defaultParams: r.defaultParams,
          actions: r.actions,
        });
        importedRoutinesCount++;
      } catch {
        // Non-fatal if individual routine already invalid
      }
    }
  } catch (err) {
    if (err instanceof DaemonApiError && err.statusCode === 401) {
      throw err;
    }
    appliedToDaemon = false;
  }

  // 2. Persist cleanly to local ~/.libredive/config.json (0600 permissions)
  const localConfigPath = resolveLocalConfigPath(env, cwd, opts.configFile);
  const existingLocal = readLocalConfigSafe(localConfigPath);
  const home = env.HOME || env.USERPROFILE || homedir();
  const nextLocalConfig: LocalStarterConfigFile = {
    version: 1,
    preset: parsedPatch.data.activePresetId ?? existingLocal?.preset ?? 'free-local-lfm3-omni',
    mode: parsedPatch.data.controlMode ?? existingLocal?.mode ?? 'auto',
    daemon: existingLocal?.daemon ?? {
      host: env.LIBREDIVE_HOST?.trim() || DEFAULT_DAEMON_HOST,
      port:
        env.LIBREDIVE_PORT && Number.isFinite(Number(env.LIBREDIVE_PORT))
          ? Number(env.LIBREDIVE_PORT)
          : DEFAULT_DAEMON_PORT,
      tokenFile: join(home, '.libredive', 'daemon-token'),
    },
    voice: existingLocal?.voice ?? {
      wakePhrase: 'hey skydive',
      echoGate: true,
      noiseFloorCalibration: true,
    },
    safety: {
      preset: parsedPatch.data.safetyPreset ?? existingLocal?.safety?.preset ?? 'balanced',
      yubikeySafeLoginMode:
        parsedPatch.data.yubikeySafeLoginMode ?? existingLocal?.safety?.yubikeySafeLoginMode ?? true,
      hardTakeoverLock:
        parsedPatch.data.hardTakeoverLock ?? existingLocal?.safety?.hardTakeoverLock ?? true,
    },
    ...(obj.hotkeys ? { hotkeys: obj.hotkeys } : existingLocal?.hotkeys ? { hotkeys: existingLocal.hotkeys } : {}),
    ...(obj.privacy ? { privacy: obj.privacy } : existingLocal?.privacy ? { privacy: existingLocal.privacy } : {}),
    ...(customRoutines.length > 0
      ? { customRoutines }
      : existingLocal?.customRoutines
        ? { customRoutines: existingLocal.customRoutines }
        : {}),
    ...(existingLocal?.installedTemplates ? { installedTemplates: existingLocal.installedTemplates } : {}),
    createdAt: existingLocal?.createdAt ?? new Date().toISOString(),
  };

  writeSecureJsonFile(localConfigPath, nextLocalConfig);

  if (json) {
    writeOut(
      `${JSON.stringify(
        {
          ok: true,
          secretFree: true,
          importedFrom: inputPath,
          configPath: localConfigPath,
          appliedToDaemon,
          preset: nextLocalConfig.preset,
          mode: nextLocalConfig.mode,
          customRoutinesImported: appliedToDaemon ? importedRoutinesCount : customRoutines.length,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  writeOut(
    [
      `${styler.green('✓')} Imported secret-free config from ${styler.bold(inputPath)}`,
      `  Local config (0600): ${localConfigPath}`,
      `  Preset: ${styler.cyan(nextLocalConfig.preset)}  Mode: ${styler.bold(nextLocalConfig.mode)}  Daemon synced: ${appliedToDaemon ? styler.green('yes') : styler.dim('offline (saved locally)')}`,
      `  Custom routines: ${appliedToDaemon ? importedRoutinesCount : customRoutines.length}`,
      '',
    ].join('\n'),
  );
  return 0;
}

// ============================================================================
// Commands: `libredive routines templates [--json]` & `libredive routines install <id>`
// ============================================================================

export interface RoutinesTemplatesOptions {
  configFile?: string;
}

export async function runRoutinesTemplatesCommand(
  ctx: PowerCommandContext,
  opts: RoutinesTemplatesOptions = {},
): Promise<number> {
  const { client, json, env, cwd, styler, writeOut } = ctx;

  let source: 'daemon' | 'offline' = 'daemon';
  let templates: DaemonRoutineTemplate[];

  try {
    const res = await client.getRoutineTemplates();
    templates = res.templates;
  } catch (err) {
    if (err instanceof DaemonApiError && err.statusCode === 401) {
      throw err;
    }
    // Offline fallback to STARTER_ROUTINE_TEMPLATES from @libredive/core
    source = 'offline';
    const localPath = resolveLocalConfigPath(env, cwd, opts.configFile);
    const local = readLocalConfigSafe(localPath);
    const installedSet = new Set(local?.installedTemplates ?? []);
    templates = STARTER_ROUTINE_TEMPLATES.map((tpl) => ({
      ...tpl,
      installed: installedSet.has(tpl.id),
    }));
  }

  if (json) {
    writeOut(
      `${JSON.stringify(
        {
          ok: true,
          source,
          count: templates.length,
          templates,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  const rows = templates.map((t) => [
    styler.bold(t.id),
    t.title,
    t.mode === 'guide' ? styler.cyan('guide') : styler.yellow('act'),
    styler.dim(t.safetyBadge),
    styler.dim(`"${t.triggerPhrase}"`),
    t.installed ? styler.green('installed') : styler.dim('available'),
  ]);

  const lines = [
    `${styler.bold(styler.cyan('Starter Routine Templates'))}  ${styler.dim(`(${templates.length} curated · via ${source})`)}`,
    '',
    renderTable(['Template ID', 'Title', 'Mode', 'Safety', 'Voice Trigger', 'Status'], rows, styler),
    '',
    styler.dim('Install any template with: libredive routines install <templateId>'),
    '',
  ];
  writeOut(`${lines.join('\n')}\n`);
  return 0;
}

export interface RoutinesInstallOptions {
  templateId?: string;
  configFile?: string;
}

export async function runRoutinesInstallCommand(
  ctx: PowerCommandContext,
  opts: RoutinesInstallOptions,
): Promise<number> {
  const { client, json, env, cwd, styler, writeOut, writeErr } = ctx;
  const templateId = opts.templateId?.trim();

  if (!templateId) {
    const ids = STARTER_ROUTINE_TEMPLATES.map((t) => t.id).join(', ');
    writeErr(`Usage: libredive routines install <templateId> [--json]\nAvailable templates: ${ids}\n`);
    return 1;
  }

  try {
    const { status, result } = await client.installRoutineTemplate(templateId);
    if (status === 404 || status === 400 || !result.ok) {
      const validIds = STARTER_ROUTINE_TEMPLATES.map((t) => t.id).join(', ');
      const errText = result.error ?? `Starter routine template "${templateId}" not found`;
      if (json) {
        writeOut(`${JSON.stringify({ ok: false, error: errText, statusCode: status }, null, 2)}\n`);
      } else {
        writeErr(`${styler.red('Error:')} ${errText}\nAvailable templates: ${validIds}\n`);
      }
      return 1;
    }

    if (json) {
      writeOut(
        `${JSON.stringify(
          {
            ok: true,
            source: 'daemon',
            alreadyInstalled: Boolean(result.alreadyInstalled),
            routine: result.routine,
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }

    const r = result.routine;
    const statusText = result.alreadyInstalled
      ? `${styler.cyan('✓')} Starter routine ${styler.bold(r?.name ?? templateId)} (${r?.id ?? templateId}) is already installed`
      : `${styler.green('✓')} Installed starter routine ${styler.bold(r?.name ?? templateId)} (${r?.id ?? templateId}) [${r?.mode ?? 'guide'}]`;
    writeOut(
      `${statusText}\n  Voice trigger: "${r?.voiceTrigger ?? ''}" · Steps: ${r?.actions?.length ?? 0}\n`,
    );
    return 0;
  } catch (err) {
    if (err instanceof DaemonApiError && err.statusCode === 401) {
      throw err;
    }

    // Offline fallback: validate against STARTER_ROUTINE_TEMPLATES from @libredive/core and persist locally
    const tpl = STARTER_ROUTINE_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) {
      const validIds = STARTER_ROUTINE_TEMPLATES.map((t) => t.id).join(', ');
      const errText = `Starter routine template "${templateId}" not found`;
      if (json) {
        writeOut(`${JSON.stringify({ ok: false, error: errText, statusCode: 404 }, null, 2)}\n`);
      } else {
        writeErr(`${styler.red('Error:')} ${errText}\nAvailable templates: ${validIds}\n`);
      }
      return 1;
    }

    const localPath = resolveLocalConfigPath(env, cwd, opts.configFile);
    const existing = readLocalConfigSafe(localPath);
    const home = env.HOME || env.USERPROFILE || homedir();
    const installedList = existing?.installedTemplates ?? [];
    const alreadyInstalled = installedList.includes(tpl.id);
    const nextInstalled = alreadyInstalled ? installedList : [...installedList, tpl.id];

    const customRoutines = existing?.customRoutines ?? [];
    const routineEntry: PortableCustomRoutine = {
      id: tpl.id,
      name: tpl.title,
      description: tpl.description,
      voiceTrigger: tpl.triggerPhrase,
      mode: tpl.mode,
      ...(tpl.appName ? { appName: tpl.appName } : {}),
      tags: tpl.tags,
      ...(tpl.defaultParams ? { defaultParams: tpl.defaultParams } : {}),
      actions: tpl.actions,
    };
    const nextRoutines = alreadyInstalled
      ? customRoutines
      : [...customRoutines.filter((r) => r.id !== tpl.id), routineEntry];

    const nextConfig: LocalStarterConfigFile = {
      version: 1,
      preset: existing?.preset ?? 'free-local-lfm3-omni',
      mode: existing?.mode ?? 'auto',
      daemon: existing?.daemon ?? {
        host: env.LIBREDIVE_HOST?.trim() || DEFAULT_DAEMON_HOST,
        port:
          env.LIBREDIVE_PORT && Number.isFinite(Number(env.LIBREDIVE_PORT))
            ? Number(env.LIBREDIVE_PORT)
            : DEFAULT_DAEMON_PORT,
        tokenFile: join(home, '.libredive', 'daemon-token'),
      },
      voice: existing?.voice ?? {
        wakePhrase: 'hey skydive',
        echoGate: true,
        noiseFloorCalibration: true,
      },
      safety: existing?.safety ?? {
        preset: 'balanced',
        yubikeySafeLoginMode: true,
        hardTakeoverLock: true,
      },
      ...(existing?.hotkeys ? { hotkeys: existing.hotkeys } : {}),
      ...(existing?.privacy ? { privacy: existing.privacy } : {}),
      customRoutines: nextRoutines,
      installedTemplates: nextInstalled,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    };

    writeSecureJsonFile(localPath, nextConfig);

    if (json) {
      writeOut(
        `${JSON.stringify(
          {
            ok: true,
            source: 'offline',
            alreadyInstalled,
            configPath: localPath,
            routine: routineEntry,
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }

    const msg = alreadyInstalled
      ? `${styler.cyan('✓')} Starter routine ${styler.bold(tpl.title)} (${tpl.id}) is already installed (offline)`
      : `${styler.green('✓')} Installed starter routine ${styler.bold(tpl.title)} (${tpl.id}) [${tpl.mode}] into ${localPath}`;
    writeOut(`${msg}\n  Voice trigger: "${tpl.triggerPhrase}" · Steps: ${tpl.actions.length}\n`);
    return 0;
  }
}
