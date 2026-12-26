import { describe, expect, it } from 'vitest';
import {
  ProviderCapabilitiesSchema,
  ProviderKindSchema,
  RouterProfileSchema,
} from '@libredive/shared';
import {
  ALL_PROVIDER_KINDS,
  PROVIDER_CATALOG,
  ROUTER_PRESETS,
  createDefaultProviderConfig,
  foldDistantScreenshots,
  formatAccessibilityElementsForPrompt,
  getAllCatalogModels,
  getFreeCatalogModels,
  inferModelCapabilities,
  listPresetProfiles,
  resolvePresetProfile,
} from '../index.js';

describe('Declarative 29-Provider Catalog & 5 Preset Profiles', () => {
  it('defines all 29 ProviderKinds with schema-valid capabilities and models', () => {
    expect(ALL_PROVIDER_KINDS).toHaveLength(29);
    for (const kind of ProviderKindSchema.options) {
      const entry = PROVIDER_CATALOG[kind];
      expect(entry, `Missing catalog entry for ${kind}`).toBeDefined();
      expect(entry.kind).toBe(kind);
      expect(() => ProviderCapabilitiesSchema.parse(entry.defaultCapabilities)).not.toThrow();

      for (const model of entry.defaultModels) {
        expect(model.providerKind).toBe(kind);
        expect(() => ProviderCapabilitiesSchema.parse(model.capabilities)).not.toThrow();
      }
    }
  });

  it('includes verified Dec 2026 models, endpoints, and free-tier badges', () => {
    expect(PROVIDER_CATALOG['llama-cpp'].defaultBaseUrl).toBe('http://127.0.0.1:9931/v1');
    expect(PROVIDER_CATALOG['llama-cpp'].defaultWsUrl).toBe('ws://127.0.0.1:9931/v1/realtime');
    expect(PROVIDER_CATALOG['llama-cpp'].freeBadge).toContain('Free');

    expect(PROVIDER_CATALOG.groq.defaultModels.map((m) => m.id)).toEqual(
      expect.arrayContaining([
        'qwen/qwen3.8-27b',
        'openai/gpt-oss-120b',
        'openai/gpt-oss-20b',
        'whisper-large-v3-turbo',
      ]),
    );

    expect(PROVIDER_CATALOG.openrouter.defaultModels.some((m) => m.id === 'openrouter/free')).toBe(true);
    expect(PROVIDER_CATALOG.openrouter.defaultModels.some((m) => m.id.endsWith(':free'))).toBe(true);

    expect(PROVIDER_CATALOG.anthropic.defaultCapabilities.nativeComputerUseSpec).toBe(
      'anthropic-toolset-20260801',
    );
    expect(PROVIDER_CATALOG.anthropic.defaultCapabilities.maxImageEdgePx).toBe(2576);

    expect(getAllCatalogModels().length).toBeGreaterThan(30);
    expect(getFreeCatalogModels().length).toBeGreaterThan(15);
  });

  it('enforces LFM3-Omni runtime speech-out limitations across local backends', () => {
    const llamaCaps = inferModelCapabilities('llama-cpp', 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M');
    expect(llamaCaps.supportsAudioIn).toBe(true);
    expect(llamaCaps.supportsAudioOut).toBe(true);
    expect(llamaCaps.supportsRealtimeWS).toBe(true);
    expect(llamaCaps.audioInputSampleRateHz).toBe(16_000);
    expect(llamaCaps.audioOutputSampleRateHz).toBe(24_000);
    expect(llamaCaps.supportsThinking).toBe(false);
    expect(llamaCaps.maxContextTokens).toBeLessThanOrEqual(32_768);

    for (const textOnlyBackend of ['ollama', 'lm-studio', 'sglang'] as const) {
      const caps = inferModelCapabilities(textOnlyBackend, 'lfm3-omni');
      expect(caps.supportsAudioOut, `${textOnlyBackend} lfm3-omni must be text-out only`).toBe(false);
      expect(caps.supportsRealtimeWS).toBe(false);
    }
  });

  it('validates all 5 built-in preset profiles and resolves shorthand aliases', () => {
    const profiles = listPresetProfiles();
    expect(profiles).toHaveLength(5);
    for (const profile of profiles) {
      expect(() => RouterProfileSchema.parse(profile)).not.toThrow();
    }

    expect(resolvePresetProfile('free-local-lfm3').id).toBe('free-local-lfm3-omni');
    expect(resolvePresetProfile('ultra-accuracy-hybrid').id).toBe('byok-frontier-hybrid');
    expect(resolvePresetProfile('byok-frontier').id).toBe('byok-frontier-hybrid');
    expect(resolvePresetProfile('openrouter-free').id).toBe('openrouter-free');
    expect(resolvePresetProfile('free-cloud-turbo').id).toBe('free-cloud-turbo');
    expect(ROUTER_PRESETS['free-local-lfm3-omni'].roles.roleA_voiceOmni.extraArgs).toContain(
      '--reasoning',
    );
  });

  it('creates default provider configs with Ollama maxConcurrency: 1', () => {
    const ollama = createDefaultProviderConfig('ollama');
    expect(ollama.maxConcurrency).toBe(1);
    expect(ollama.baseUrl).toBe('http://127.0.0.1:11434/v1');
  });

  it('folds distant screenshots to preserve 32K context and redacts sensitive A11y fields', () => {
    const messages = [1, 2, 3, 4].map((n) => ({
      role: 'user' as const,
      content: [
        {
          type: 'image' as const,
          base64: `img_${n}`,
          mimeType: 'image/jpeg' as const,
          width: 1280,
          height: 720,
        },
        { type: 'text' as const, text: `Turn ${n}` },
      ],
    }));

    const folded = foldDistantScreenshots(messages, 2);
    expect(folded[0]?.content[0]?.type).toBe('text');
    expect(folded[1]?.content[0]?.type).toBe('text');
    expect(folded[2]?.content[0]?.type).toBe('image');
    expect(folded[3]?.content[0]?.type).toBe('image');

    const promptText = formatAccessibilityElementsForPrompt([
      {
        id: 1,
        role: 'password',
        name: 'Master Password',
        value: 'super-secret-123',
        bounds: { x: 10, y: 10, width: 200, height: 30 },
        enabled: true,
        isSensitive: true,
      },
    ]);
    expect(promptText).not.toContain('super-secret-123');
    expect(promptText).toContain('[REDACTED]');
    expect(promptText).toContain('id=1 role=password name="Master Password"');
    expect(promptText).not.toContain('(110,25)');
  });
});
