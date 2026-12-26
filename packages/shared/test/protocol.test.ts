import { describe, expect, it } from 'vitest';
import {
  AGENT_EVENT_MAGIC,
  AUDIO_SAMPLE_RATES,
  createInitialOverlayState,
  DEFAULT_HOTKEYS,
  DEFAULT_SKYDIVE_SETTINGS,
  OverlayStateSchema,
  parseClientMessage,
  parseDaemonMessage,
  ProviderKindSchema,
  SkydiveSettingsSchema,
  TAKEOVER_THRESHOLDS,
} from '../src/index.js';

describe('@libredive/shared protocol, settings & constants', () => {
  it('enforces critical wire constants (magic tag, takeover thresholds & 16kHz LFM3 input rate)', () => {
    expect(AGENT_EVENT_MAGIC).toBe(0x534b5944);
    expect(AUDIO_SAMPLE_RATES.lfm3OmniInputHz).toBe(16_000);
    expect(AUDIO_SAMPLE_RATES.lfm3OmniOutputHz).toBe(24_000);
    expect(DEFAULT_HOTKEYS.emergencyDoubleEscWindowMs).toBe(1000);
    expect(TAKEOVER_THRESHOLDS.mouseDisplacementPx).toBe(24);
    expect(TAKEOVER_THRESHOLDS.linuxSyntheticGraceMs).toBe(80);
  });

  it('supports all 29 provider kinds from UNIFIED_ROUTER_SPEC', () => {
    expect(ProviderKindSchema.options.length).toBe(32);
    expect(ProviderKindSchema.options).toContain('codex-cli');
    expect(ProviderKindSchema.options).toContain('agy-acp');
    expect(ProviderKindSchema.options).toContain('chrome-ai');
    expect(ProviderKindSchema.options).toContain('llama-cpp');
    expect(ProviderKindSchema.options).toContain('webgpu-browser');
    expect(ProviderKindSchema.options).toContain('openrouter');
  });

  it('produces valid default settings and initial overlay state', () => {
    const parsedSettings = SkydiveSettingsSchema.parse(DEFAULT_SKYDIVE_SETTINGS);
    expect(parsedSettings.modelSpeed).toBe('default');
    expect(parsedSettings.mouseSpeed).toBe('balanced');
    expect(parsedSettings.keepFocus).toBe('automatic');
    expect(parsedSettings.controlMode).toBe('auto');
    expect(parsedSettings.showPerimeterAura).toBe(false);
    expect(parsedSettings.voiceReplies).toBe('off');
    expect(parsedSettings.blackoutZones.length).toBeGreaterThan(5);

    const initial = createInitialOverlayState();
    expect(OverlayStateSchema.parse(initial).hudState).toBe('expanded-idle');
  });

  it('parses bidirectional WebSocket/IPC protocol messages from JSON strings and objects', () => {
    const clientMsg = parseClientMessage(
      JSON.stringify({
        type: 'submit_prompt',
        prompt: 'Export timeline as H.264',
        mode: 'act',
        source: 'text',
      }),
    );
    expect(clientMsg.type).toBe('submit_prompt');

    const daemonMsg = parseDaemonMessage({
      type: 'safety_confirm_request',
      request: {
        id: 'req-1',
        title: 'Ready to send email to Andrew?',
        description: 'Action matched send email safety rule.',
        action: { kind: 'click', elementId: 12, button: 'left', clicks: 1 },
        riskLevel: 'high',
        matchedRule: 'ui-label:send',
        createdAtMs: Date.now(),
      },
    });
    expect(daemonMsg.type).toBe('safety_confirm_request');
  });
});
