import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ComputerActionSchema,
  DEFAULT_SKYDIVE_SETTINGS,
  GuideAnnotationSchema,
  GuideHighlightShapeSchema,
  OFFICIAL_SKYDIVE_SETTINGS_ROWS,
  ProviderKindSchema,
  SKYDIVE_COLORS,
  SKYDIVE_MORPH_SHAPES,
  SKYDIVE_SVG,
} from '@libredive/shared';
import {
  buildA11yAnnouncement,
  CALLOUT_ACCENT_SWATCHES,
  captureKeyboardShortcut,
  formatActionPreview,
  formatShortcutDisplay,
  getAccessibleAccentPalette,
  GuideHighlight,
  pickContrastingTextColor,
  PROVIDER_CATALOG_METADATA,
  restorePreviousFocus,
  ROUTER_PRESET_CARDS,
  SafetyConfirmPopover,
  SkydiveA11yAnnouncer,
  SkydiveDockIcon,
  SkydiveGlyph,
  SkydiveMorphLens,
  SkydiveOnboardingWizard,
  SkydiveOrb,
  SkydiveOverlay,
  SkydivePill,
  SkydiveSettingsPanel,
  SkydiveShortcutCheatsheet,
  SkydiveTimelineDrawer,
  UsageNoticeToast,
} from '../src/index.js';

describe('@libredive/overlay-ui stylesheet & design tokens', () => {
  const cssPath = resolve(import.meta.dirname, '../src/styles/skydive.css');
  const css = readFileSync(cssPath, 'utf8');

  it('includes all 4 verbatim 96-point liquid-glass morph paths and core keyframes', () => {
    expect(css).toContain(SKYDIVE_MORPH_SHAPES.long);
    expect(css).toContain(SKYDIVE_MORPH_SHAPES.narrow);
    expect(css).toContain(SKYDIVE_MORPH_SHAPES.bud);
    expect(css).toContain(SKYDIVE_MORPH_SHAPES.flower);

    expect(css).toContain('@keyframes skydive-morph-to-orb');
    expect(css).toContain('@keyframes skydive-morph-to-bar');
    expect(css).toContain('@keyframes skydive-cloud-bud');
    expect(css).toContain('@keyframes skydive-submit-text-clear');
    expect(css).toContain('@keyframes skydive-orb-pool-0');
    expect(css).toContain('@keyframes skydive-orb-pool-1');
    expect(css).toContain('@keyframes skydive-wave-bar');
    expect(css).toContain('@keyframes skydive-click-ripple');
    expect(css).toContain('@keyframes skydive-callout-seed-expand');
    expect(css).toContain('@keyframes skydive-arrow-draw');
  });

  it('includes dark-mode vivid #4AA8FF voice rim, reduced-motion guard, dialog scroll containment, 280px compact pill, and zero-width inline tools', () => {
    expect(css).toContain('#4AA8FF');
    expect(css).toContain('color-scheme: light dark');
    expect(css).toContain('@media (prefers-reduced-motion: no-preference)');
    expect(css).toContain('overscroll-behavior: contain');
    expect(css).toContain('max-width: 280px');
    expect(css).toContain('.skydive-pill-inline-tools');
    expect(css).toContain('.skydive-root .skydive-bar-input:focus-visible');
    expect(css).not.toMatch(/@keyframes skydive-callout-seed-expand\s*\{[^}]*border-radius:\s*999px/);
  });

  it('catalog covers all 29 ProviderKind enum values and 5 presets', () => {
    const schemaKinds = new Set(ProviderKindSchema.options);
    const catalogKinds = new Set(PROVIDER_CATALOG_METADATA.map((p) => p.kind));
    expect(catalogKinds.size).toBe(31);
    for (const kind of schemaKinds) {
      expect(catalogKinds.has(kind)).toBe(true);
    }
    expect(ROUTER_PRESET_CARDS).toHaveLength(5);
  });

  it('computes contrasting text color cleanly for custom callouts', () => {
    expect(pickContrastingTextColor('#33C557')).toBe('#0A0A0C');
    expect(pickContrastingTextColor('#216EE9')).toBe('#FFFFFF');
    expect(pickContrastingTextColor('#FF9F0A')).toBe('#0A0A0C');
    expect(pickContrastingTextColor('#AF52DE')).toBe('#FFFFFF');
  });
});

describe('SkydiveOrb, SkydiveGlyph, SkydiveDockIcon & SkydiveMorphLens', () => {
  it('renders 48px glowing 6-lobed cloud orb with cyan-cobalt gradient and fluid pools', () => {
    const html = renderToStaticMarkup(
      React.createElement(SkydiveOrb, {
        size: 48,
        variant: 'glow',
        activity: 'listening',
        audioLevel: 0.4,
      }),
    );
    expect(html).toContain('viewBox="107 108 809 809"');
    expect(html).toContain(SKYDIVE_COLORS.cloudOrb.glowBody.topCyan);
    expect(html).toContain(SKYDIVE_COLORS.cloudOrb.glowBody.midnightCore);
    expect(html).toContain(SKYDIVE_COLORS.cloudOrb.coolPool);
    expect(html).toContain(SKYDIVE_COLORS.cloudOrb.deepPool);
    expect(html).toContain('skydive-orb-pool-0');
    expect(html).toContain('skydive-orb-pool-1');
  });

  it('renders frosted, monochrome, interactive button, glyph, dock icon, and 4-stage morph lens', () => {
    const frosted = renderToStaticMarkup(
      React.createElement(SkydiveOrb, {
        variant: 'frosted',
        showPointer: false,
        onClick: () => {},
      }),
    );
    expect(frosted).toContain('<button');
    expect(frosted).toContain('#E4F7FF');

    const glyph = renderToStaticMarkup(React.createElement(SkydiveGlyph, { size: 20 }));
    expect(glyph).toContain('fill-rule="evenodd"');
    expect(glyph).toContain(SKYDIVE_SVG.cloudCursorMonochrome.viewBox);

    const dock = renderToStaticMarkup(React.createElement(SkydiveDockIcon, { size: 48 }));
    expect(dock).toContain(SKYDIVE_COLORS.cloudOrb.squircleBackdrop[0]);

    const morphToOrb = renderToStaticMarkup(
      React.createElement(SkydiveMorphLens, { direction: 'to-orb', theme: 'dark', voiceActive: true }),
    );
    expect(morphToOrb).toContain('viewBox="0 0 600 252"');
    expect(morphToOrb).toContain('skydive-morph-path--to-orb');
    expect(morphToOrb).toContain('#4AA8FF');

    const morphToBar = renderToStaticMarkup(
      React.createElement(SkydiveMorphLens, { direction: 'to-bar', theme: 'light' }),
    );
    expect(morphToBar).toContain('skydive-morph-path--to-bar');
  });
});

describe('SkydivePill across every official Skydive HUD state', () => {
  it('renders expanded idle light bar centered without animate-enter transform collision (P0-UI-2) and bold mic (P1-UI-5)', () => {
    const html = renderToStaticMarkup(
      React.createElement(SkydivePill, {
        hudState: 'expanded-idle',
        theme: 'light',
        anchor: 'top-center',
      }),
    );
    expect(html).toContain('data-skydive-theme="light"');
    expect(html).toContain('data-skydive-anchor="top-center"');
    expect(html).toContain('class="skydive-root skydive-pill-shell"');
    expect(html).toContain('width:320px');
    expect(html).toContain('placeholder="Control computer"');
    expect(html).toContain('stroke="#111820"');
    expect(html).toContain('stroke-width="2.05"');
    expect(html).toContain('skydive-pill-inline-tools');
    expect(html).not.toContain('skydive-stop-button');
  });

  it('auto-widens expanded typing bar smoothly up to 600px', () => {
    const longPrompt =
      'Please analyze this quarterly budget table and highlight the three biggest variance rows with arrows';
    const html = renderToStaticMarkup(
      React.createElement(SkydivePill, {
        hudState: 'expanded-typing',
        inputText: longPrompt,
        theme: 'light',
      }),
    );
    expect(html).toContain('width:600px');
    expect(html).toContain('Please analyze this quarterly budget table');
  });

  it('renders crisp 6-lobed frosted cloud-bud submit transition (no blurry feColorMatrix) + 200ms motion-blur text clear + Stop button (P0-UI-3)', () => {
    const html = renderToStaticMarkup(
      React.createElement(SkydivePill, {
        hudState: 'expanded-submitting',
        showCloudBud: true,
        submittingText: 'Tell me how to mask the branch',
        theme: 'light',
      }),
    );
    expect(html).toContain('skydive-cloud-bud');
    expect(html).toContain('skydive-animate-cloud-bud');
    expect(html).toContain('viewBox="107 108 809 809"');
    expect(html).not.toContain('feColorMatrix');
    expect(html).toContain('skydive-submit-blur-text');
    expect(html).toContain('Tell me how to mask the branch');
    expect(html).toContain('skydive-stop-button');
  });

  it('renders dark voice bar with "Talk or type", 4-bar equalizer, Stop button, and enlarged borderless reply bubble (P1-UI-7)', () => {
    const html = renderToStaticMarkup(
      React.createElement(SkydivePill, {
        hudState: 'expanded-voice',
        voiceConnected: true,
        audioLevels: [0.3, 0.85, 0.6, 0.25],
        lastReplyText: 'Yes, I can hear you.',
        theme: 'dark',
      }),
    );
    expect(html).toContain('data-skydive-theme="dark"');
    expect(html).toContain('skydive-glass-bar--voice');
    expect(html).toContain('placeholder="Talk or type"');
    expect(html).toContain('skydive-stop-button');
    expect(html).toContain('Yes, I can hear you.');
    expect(html).toContain('font-size:19.5px');
  });

  it('renders expanded acting bar with hanging status sub-pill ("Export sequence")', () => {
    const html = renderToStaticMarkup(
      React.createElement(SkydivePill, {
        hudState: 'expanded-acting',
        liveTaskTitle: 'Export sequence',
        theme: 'dark',
      }),
    );
    expect(html).toContain('skydive-hanging-subpill');
    expect(html).toContain('Export sequence');
  });

  it('renders compact orb mode ("Listening" & "Screenshot hike profile") without truncation (P0-UI-4)', () => {
    const listeningHtml = renderToStaticMarkup(
      React.createElement(SkydivePill, {
        hudState: 'compact-listening',
        liveTaskTitle: 'Listening',
        theme: 'light',
      }),
    );
    expect(listeningHtml).toContain('skydive-compact-hud');
    expect(listeningHtml).toContain('Listening');
    expect(listeningHtml).toContain('margin-bottom:-11px');
    expect(listeningHtml).toContain('max-width:226px');

    const actingHtml = renderToStaticMarkup(
      React.createElement(SkydivePill, {
        hudState: 'compact-acting',
        liveTaskTitle: 'Screenshot hike profile',
        theme: 'dark',
      }),
    );
    expect(actingHtml).toContain('Screenshot hike profile');
    expect(actingHtml).toContain('Stop Skydive');
  });

  it('renders morphing lens, takeover pause banner, and hidden null state', () => {
    const morph = renderToStaticMarkup(
      React.createElement(SkydivePill, { hudState: 'morphing-to-compact', voiceConnected: true }),
    );
    expect(morph).toContain('skydive-morph-stage');

    const takeover = renderToStaticMarkup(
      React.createElement(SkydivePill, { hudState: 'paused-takeover', theme: 'dark' }),
    );
    expect(takeover).toContain('skydive-takeover-pill');
    expect(takeover).toContain('Resume');

    const hidden = renderToStaticMarkup(
      React.createElement(SkydivePill, { hudState: 'hidden' }),
    );
    expect(hidden).toBe('');
  });
});

describe('SkydiveOverlay click-through spatial visual layer', () => {
  it('renders AI cursor, click ripples, streaming & completed callouts, arrows, chart bands, checklists, SoM, and blackout zones', () => {
    const html = renderToStaticMarkup(
      React.createElement(SkydiveOverlay, {
        theme: 'light',
        cursor: { visible: true, x: 420, y: 260, mode: 'clicking', label: 'Adjust Exposure' },
        ripples: [
          { id: 'r1', x: 420, y: 260, button: 'left', clicks: 2, timestampMs: 1000 },
          { id: 'r2', x: 500, y: 300, button: 'right', clicks: 1, timestampMs: 1100 },
        ],
        annotations: [
          {
            kind: 'callout',
            id: 'c-stream',
            text: '1. Quick Selection (W) is highlighted in',
            isStreaming: true,
            x: 160,
            y: 120,
            showSeedDot: true,
            showTrailingDot: true,
            dismissible: true,
            completed: false,
          },
          {
            kind: 'callout',
            id: 'c-green',
            text: '1. Quick Selection (W) is highlighted in the left toolbar.',
            isStreaming: false,
            x: 160,
            y: 220,
            bgColor: '#33C557',
            arrowTo: { x: 80, y: 310 },
            showSeedDot: true,
            showTrailingDot: true,
            dismissible: true,
            completed: false,
          },
          {
            kind: 'highlight',
            id: 'hl-1',
            bounds: { x: 60, y: 280, width: 44, height: 44 },
            label: 'Quick Selection',
            stepNumber: 1,
            pulse: true,
            completed: false,
            dismissible: true,
          },
          {
            kind: 'chart_band',
            id: 'band-1',
            bounds: { x: 100, y: 400, width: 180, height: 120 },
            label: 'Day 1 - 7–9h',
            color: '#216EE9',
            opacity: 0.24,
            dismissible: true,
          },
          {
            kind: 'checklist',
            id: 'chk-1',
            title: 'Photo Edit Steps',
            x: 680,
            y: 160,
            items: [
              { id: 'i1', text: 'Select blossoms', done: true },
              { id: 'i2', text: 'Boost warmth +15%', done: false },
            ],
            dismissible: true,
          },
        ],
        debugElements: [
          {
            id: 1,
            role: 'button',
            name: 'Export',
            bounds: { x: 900, y: 80, width: 84, height: 32 },
            enabled: true,
          },
        ],
        redactedZones: [{ x: 40, y: 500, width: 320, height: 220 }],
        onDismissAnnotation: () => {},
      }),
    );

    expect(html).toContain('pointer-events:none');
    expect(html).toContain('skydive-ai-cursor');
    expect(html).toContain('Adjust Exposure');
    expect(html).toContain('skydive-ripple-layer');
    expect(html).toContain('#216EE9');
    expect(html).toContain('#A78BFA');
    expect(html).toContain('skydive-callout-stream-cursor');
    expect(html).toContain('skydive-callout-trailing-dot');
    expect(html).toContain('#33C557');
    expect(html).toContain('skydive-arrow-callout-c-green');
    expect(html).toContain('Day 1 - 7–9h');
    expect(html).toContain('Photo Edit Steps');
    expect(html).toContain('#1');
    expect(html).toContain('REDACTED LOCALLY');
    // Perimeter aura MUST be OFF by default
    expect(html).not.toContain('skydive-perimeter-aura');
  });

  it('enables perimeter aura ONLY when showPerimeterAura is explicitly true', () => {
    const html = renderToStaticMarkup(
      React.createElement(SkydiveOverlay, {
        showPerimeterAura: true,
        controlMode: 'guide',
      }),
    );
    expect(html).toContain('skydive-perimeter-aura');
  });
});

describe('SafetyConfirmPopover & UsageNoticeToast', () => {
  it('renders deterministic SafetyConfirmPopover with risk pill, preview, and action buttons', () => {
    const html = renderToStaticMarkup(
      React.createElement(SafetyConfirmPopover, {
        modal: true,
        theme: 'dark',
        request: {
          id: 'req-1',
          title: 'Send email to team@company.com?',
          description: 'Skydive is about to click the Send button in Mail.',
          action: { kind: 'click', button: 'left', clicks: 1, targetDescription: 'Send email' },
          riskLevel: 'high',
          matchedRule: 'ui:send-email',
          targetApp: 'Mail',
          createdAtMs: Date.now(),
        },
      }),
    );
    expect(html).toContain('<dialog');
    expect(html).not.toMatch(/<dialog[^>]*\sopen(?:=|\s|>)/);
    expect(html).toContain('HIGH RISK');
    expect(html).toContain('Send email to team@company.com?');
    expect(html).toContain('click &quot;Send email&quot;');
    expect(html).toContain('Approve');
    expect(html).toContain('Deny');
    expect(html).toContain('Add to Never List');
  });

  it('formats action previews cleanly', () => {
    expect(
      formatActionPreview({ kind: 'key', combo: 'rm -rf /tmp/test' }),
    ).toBe('hotkey rm -rf /tmp/test');
    expect(
      formatActionPreview({ kind: 'open_url', url: 'https://example.com' }),
    ).toBe('open_url https://example.com');
  });

  it('renders UsageNoticeToast for both 20s toast pill and 50% mandatory pause card', () => {
    const toastHtml = renderToStaticMarkup(
      React.createElement(UsageNoticeToast, {
        notice: {
          id: 'u1',
          level: 'info',
          message: '30% of weekly usage used',
          percentUsed: 30,
          autoDismissMs: 20_000,
          requiresContinue: false,
        },
      }),
    );
    expect(toastHtml).toContain('skydive-usage-toast');
    expect(toastHtml).toContain('30% of weekly usage used');

    const pauseHtml = renderToStaticMarkup(
      React.createElement(UsageNoticeToast, {
        notice: {
          id: 'u2',
          level: 'pause-50',
          message: "You've used 50% of your allowance. Continue?",
          percentUsed: 50,
          requiresContinue: true,
        },
        onResumeVoice: () => {},
      }),
    );
    expect(pauseHtml).toContain('skydive-usage-pause-card');
    expect(pauseHtml).toContain('Continue');
    expect(pauseHtml).toContain('⌘D');
    expect(pauseHtml).toContain('Stop');
  });
});

describe('SkydiveSettingsPanel across all 4 tabs', () => {
  it('renders exact 6 official OpenAI Skydive rows in exact order on General tab', () => {
    const html = renderToStaticMarkup(
      React.createElement(SkydiveSettingsPanel, {
        open: true,
        modal: false,
        activeTab: 'general',
        settings: DEFAULT_SKYDIVE_SETTINGS,
      }),
    );
    expect(html).toContain('Settings → Integrations → Skydive');
    const indices = OFFICIAL_SKYDIVE_SETTINGS_ROWS.map((row) =>
      html.indexOf(`skydive-official-row-${row.id}`),
    );
    for (let i = 0; i < indices.length; i++) {
      const curr = indices[i] ?? -1;
      expect(curr).toBeGreaterThan(-1);
      if (i > 0) {
        const prev = indices[i - 1] ?? -1;
        expect(curr).toBeGreaterThan(prev);
      }
    }
    expect(html).toContain('Open Skydive');
    expect(html).toContain('Custom instructions');
    expect(html).toContain('Model speed');
    expect(html).toContain('Applies next time you stop Skydive.');
    expect(html).toContain('Mouse speed');
    expect(html).toContain('Keep focus in Skydive');
    expect(html).toContain('Type to Skydive while it controls your apps');
    expect(html).toContain('Reset Skydive&#x27;s memory');
    expect(html).toContain('Control Mode');
    expect(html).toContain('Voice Activation');
    expect(html).toContain('Voice Replies');
  });

  it('renders 5 presets, local server status pills, and all 29 providers across 3 roles', () => {
    const html = renderToStaticMarkup(
      React.createElement(SkydiveSettingsPanel, {
        open: true,
        modal: false,
        activeTab: 'providers',
        settings: DEFAULT_SKYDIVE_SETTINGS,
        providerStatuses: [
          {
            providerId: 'llama-cpp-local',
            kind: 'llama-cpp',
            ok: true,
            latencyMs: 12,
            modelsCount: 2,
            checkedAtMs: Date.now(),
          },
        ],
      }),
    );
    for (const preset of ROUTER_PRESET_CARDS) {
      expect(html).toContain(`skydive-preset-${preset.id}`);
    }
    expect(html).toContain('skydive-local-status-llama-cpp');
    expect(html).toContain('skydive-local-status-ollama');
    expect(html).toContain('skydive-local-status-lm-studio');
    expect(html).toContain('skydive-local-status-mlx');
    expect(html).toContain('skydive-local-status-webgpu-browser');
    expect(html).toContain('skydive-role-voice');
    expect(html).toContain('skydive-role-planner');
    expect(html).toContain('skydive-role-grounder');
    expect(html).toContain('role="combobox"');
    expect(html).toContain('label="Local &amp; Browser (No Key Needed)"');
    expect(html).toContain('label="Free Cloud Tier"');
    expect(html).toContain('label="Cloud &amp; Enterprise (BYOK / Custom)"');
    expect(html).toContain('No key needed');
    expect(html).toContain('Use Provider');
    expect(html).not.toContain('<datalist');
    expect(html).toContain('$0.00 FREE');
  });

  it('renders Safety & Privacy blackout zones and Never List patterns', () => {
    const html = renderToStaticMarkup(
      React.createElement(SkydiveSettingsPanel, {
        open: true,
        modal: false,
        activeTab: 'safety',
        settings: DEFAULT_SKYDIVE_SETTINGS,
      }),
    );
    expect(html).toContain('On-Device Privacy Blackout Zones');
    expect(html).toContain('1Password');
    expect(html).toContain('Bitwarden');
    expect(html).toContain('Keychain Access');
    expect(html).toContain('Never List Patterns');
  });

  it('renders Usage & Telemetry latency breakdown, zero-burn counter, and notice preview', () => {
    const html = renderToStaticMarkup(
      React.createElement(SkydiveSettingsPanel, {
        open: true,
        modal: false,
        activeTab: 'telemetry',
        settings: DEFAULT_SKYDIVE_SETTINGS,
      }),
    );
    expect(html).toContain('Live Latency Breakdown');
    expect(html).toContain('skydive-zero-burn-card');
    expect(html).toContain('Zero-Silent-Burn Savings');
    expect(html).toContain('$0.00 FREE');
    expect(html).toContain('Usage Notice Banner Preview');
    expect(html).toContain('skydive-usage-toast');
  });

  it('renders native modal <dialog> without HTML open attribute so showModal() promotes into Top Layer (P0-UI-1)', () => {
    const html = renderToStaticMarkup(
      React.createElement(SkydiveSettingsPanel, {
        open: true,
        modal: true,
        activeTab: 'general',
        settings: DEFAULT_SKYDIVE_SETTINGS,
      }),
    );
    expect(html).toContain('<dialog');
    expect(html).not.toMatch(/<dialog[^>]*\sopen(?:=|\s|>)/);
    expect(html).toContain('tabindex="-1"');
  });

  it('renders 5th Tools & MCP tab with Sandboxed Shell Fast-Path toggle, MCP servers, Add form, and opt-in highContrast class', () => {
    const html = renderToStaticMarkup(
      React.createElement(SkydiveSettingsPanel, {
        open: true,
        modal: false,
        activeTab: 'tools',
        highContrast: true,
        settings: DEFAULT_SKYDIVE_SETTINGS,
        shellFastPathEnabled: true,
        mcpServers: [
          {
            id: 'demo-mcp',
            name: 'Demo MCP',
            transport: 'stdio',
            commandOrUrl: 'node demo-mcp-server.js',
            status: 'connected',
            toolCount: 3,
          },
        ],
      }),
    );
    expect(html).toContain('skydive-high-contrast');
    expect(html).toContain('skydive-tab-tools');
    expect(html).toContain('Sandboxed Shell');
    expect(html).toContain('skydive-settings-mcp-demo-mcp');
    expect(html).toContain('Demo MCP');
    expect(html).toContain('3 tools');
    expect(html).toContain('skydive-add-mcp-form');
    expect(html).toContain('tabindex="0" aria-selected="true"');
    expect(html).toContain('tabindex="-1" aria-selected="false"');
  });
});

describe('Wave 5: SkydiveA11yAnnouncer, SkydiveOnboardingWizard & SkydiveTimelineDrawer', () => {
  it('announces polite phase/callout/action updates and assertive safety/takeover prompts cleanly', () => {
    const out = buildA11yAnnouncement({
      hudState: 'confirming',
      controlMode: 'guide',
      liveTaskTitle: 'Draft status update',
      lastActionSummary: 'Highlighted Send button',
      annotations: [
        {
          kind: 'callout',
          id: 'c1',
          text: 'Verify recipients before clicking Send.',
          isStreaming: false,
          x: 100,
          y: 100,
          showSeedDot: true,
          showTrailingDot: true,
          dismissible: true,
          completed: false,
        },
      ],
      pendingConfirm: {
        id: 'sec-1',
        title: 'Send email?',
        description: 'Confirm sending to team@company.com',
        action: { kind: 'click', button: 'left', clicks: 1, targetDescription: 'Send' },
        riskLevel: 'high',
        matchedRule: 'ui:send',
        createdAtMs: Date.now(),
      },
    });
    expect(out.polite).toContain('Guide read-only mode active');
    expect(out.polite).toContain('Current task: Draft status update');
    expect(out.polite).toContain('Verify recipients before clicking Send.');
    expect(out.assertive).toContain('Safety confirmation required (high risk): Send email?');

    const html = renderToStaticMarkup(
      React.createElement(SkydiveA11yAnnouncer, {
        hudState: 'paused-takeover',
        liveTaskTitle: 'Zoom in',
      }),
    );
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-live="assertive"');
    expect(html).toContain('Skydive paused because you took manual control.');
  });

  it('renders 3-step SkydiveOnboardingWizard cleanly with modal <dialog> (zero HTML open attribute)', () => {
    const step1 = renderToStaticMarkup(
      React.createElement(SkydiveOnboardingWizard, {
        open: true,
        modal: true,
        step: 1,
        providerStatuses: [
          {
            providerId: 'llama-cpp-local',
            kind: 'llama-cpp',
            ok: true,
            latencyMs: 11,
            modelsCount: 1,
            checkedAtMs: Date.now(),
          },
        ],
      }),
    );
    expect(step1).toContain('<dialog');
    expect(step1).not.toMatch(/<dialog[^>]*\sopen(?:=|\s|>)/);
    expect(step1).toContain('skydive-onboarding-step-1');
    expect(step1).toContain('100% Free Local LFM3-Omni-2B');
    expect(step1).toContain('./scripts/setup-lfm3.sh');
    expect(step1).toContain('llama.cpp online (11ms)');

    const step2 = renderToStaticMarkup(
      React.createElement(SkydiveOnboardingWizard, {
        open: true,
        modal: false,
        step: 2,
      }),
    );
    expect(step2).toContain('skydive-onboarding-step-2');
    expect(step2).toContain('OS Permissions Checklist');
    expect(step2).toContain('Zero-Silent-Burn VAD Active');

    const step3 = renderToStaticMarkup(
      React.createElement(SkydiveOnboardingWizard, {
        open: true,
        modal: false,
        step: 3,
      }),
    );
    expect(step3).toContain('skydive-onboarding-step-3');
    expect(step3).toContain('⌃Space');
    expect(step3).toContain('⌘D');
    expect(step3).toContain('Esc × 2');
    expect(step3).toContain('skydive-starter-prompt-0');
    expect(step3).toContain('Start Using LibreDive');
  });

  it('keeps SkydiveTimelineDrawer closed by default and renders Routines, Timeline, and Tools & MCP tabs when open', () => {
    const closed = renderToStaticMarkup(React.createElement(SkydiveTimelineDrawer, {}));
    expect(closed).toBe('');

    const routinesHtml = renderToStaticMarkup(
      React.createElement(SkydiveTimelineDrawer, {
        open: true,
        activeTab: 'routines',
        routines: [
          {
            id: 'photo-warmth',
            name: 'Photo Warmth & Zoom',
            description: 'Boosts vibrance & warmth then zooms into blossoms',
            voiceTrigger: 'run photo warmth',
            stepCount: 4,
            builtIn: true,
          },
        ],
      }),
    );
    expect(routinesHtml).toContain('skydive-drawer-routines');
    expect(routinesHtml).toContain('Photo Warmth &amp; Zoom');
    expect(routinesHtml).toContain('run photo warmth');
    expect(routinesHtml).toContain('Record Session');

    const timelineHtml = renderToStaticMarkup(
      React.createElement(SkydiveTimelineDrawer, {
        open: true,
        activeTab: 'timeline',
        timeline: [
          {
            id: 'step-1',
            timestampMs: Date.now(),
            actionLabel: 'Drag Vibrance slider to +58',
            status: 'executed',
            providerLabel: 'Local llama.cpp (LFM3-Omni-2B)',
            modelId: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
            latency: { vadMs: 12, prefillMs: 38, modelMs: 112, groundMs: 15, actMs: 8 },
            costUsd: 0,
            safetyVerdict: 'allowed',
            undoable: true,
          },
        ],
      }),
    );
    expect(timelineHtml).toContain('skydive-drawer-timeline');
    expect(timelineHtml).toContain('Drag Vibrance slider to +58');
    expect(timelineHtml).toContain('$0.00');
    expect(timelineHtml).toContain('Undo Last');

    const toolsHtml = renderToStaticMarkup(
      React.createElement(SkydiveTimelineDrawer, {
        open: true,
        activeTab: 'tools',
        mcpServers: [
          {
            id: 'srv-1',
            name: 'Demo MCP',
            transport: 'stdio',
            commandOrUrl: 'node demo-mcp-server.js',
            status: 'connected',
            toolCount: 3,
          },
        ],
        mcpTools: [
          {
            name: 'shell_exec',
            serverName: 'local',
            description: 'Execute workspace-jailed shell command',
            risk: 'high',
          },
        ],
      }),
    );
    expect(toolsHtml).toContain('skydive-drawer-tools');
    expect(toolsHtml).toContain('Sandboxed Shell Fast-Path');
    expect(toolsHtml).toContain('skydive-mcp-server-srv-1');
    expect(toolsHtml).toContain('skydive-mcp-tool-shell_exec');
  });

  it('Wave 9: renders NL Routine Compiler, Smart Profile + .libredive-session.json export, Chrome MV3 Companion status, and Display Topology', () => {
    const compilerHtml = renderToStaticMarkup(
      React.createElement(SkydiveTimelineDrawer, {
        open: true,
        activeTab: 'routines',
        compiledRoutinePreview: {
          name: 'Photo Boost & Export',
          description: 'Open Photo Studio, boost warmth, click Export',
          steps: [
            { description: 'Focus Photo Studio', risk: 'low' },
            { description: 'Click Export', risk: 'medium', requiresConfirmation: true },
          ],
        },
      }),
    );
    expect(compilerHtml).toContain('skydive-routine-compiler');
    expect(compilerHtml).toContain('Compile from English');
    expect(compilerHtml).toContain('Compile &amp; Preview');
    expect(compilerHtml).toContain('skydive-compiled-preview');
    expect(compilerHtml).toContain('Photo Boost &amp; Export');
    expect(compilerHtml).toContain('CONFIRM');
    expect(compilerHtml).toContain('Save Routine');

    const timelineHtml = renderToStaticMarkup(
      React.createElement(SkydiveTimelineDrawer, {
        open: true,
        activeTab: 'timeline',
        activeProfileName: 'Photo Studio · Fast · Auto-Profile',
      }),
    );
    expect(timelineHtml).toContain('skydive-active-profile-pill');
    expect(timelineHtml).toContain('Photo Studio · Fast · Auto-Profile');
    expect(timelineHtml).toContain('skydive-export-session-btn');
    expect(timelineHtml).toContain('Export .libredive-session.json');

    const toolsHtml = renderToStaticMarkup(
      React.createElement(SkydiveTimelineDrawer, {
        open: true,
        activeTab: 'tools',
        browserBridgeStatus: {
          connected: true,
          domElementCount: 42,
          redactedFieldCount: 3,
        },
        displays: [
          { id: 'disp-1', label: 'Retina Primary', width: 2560, height: 1600, scaleFactor: 2, primary: true },
          { id: 'disp-2', label: 'Studio Display', width: 3840, height: 2160, scaleFactor: 2 },
        ],
      }),
    );
    expect(toolsHtml).toContain('skydive-browser-bridge-card');
    expect(toolsHtml).toContain('CONNECTED');
    expect(toolsHtml).toContain('42');
    expect(toolsHtml).toContain('3');
    expect(toolsHtml).toContain('skydive-displays-card');
    expect(toolsHtml).toContain('2 displays');
    expect(toolsHtml).toContain('2560×1600 @2x');
    expect(toolsHtml).toContain('3840×2160 @2x');
  });
});

describe('Wave 11: Interactive Hotkey Recorder & Guide Callout Accent Color Picker', () => {
  it('captures valid modifier+key shortcuts, cancels on Escape, ignores bare keys, and formats macOS keycaps cleanly', () => {
    expect(captureKeyboardShortcut({ key: 'Escape' })).toEqual({ kind: 'cancel' });
    expect(captureKeyboardShortcut({ key: 'Control', ctrlKey: true })).toEqual({ kind: 'ignore' });
    expect(captureKeyboardShortcut({ key: 'a' })).toEqual({ kind: 'ignore' });

    expect(captureKeyboardShortcut({ key: ' ', ctrlKey: true })).toEqual({
      kind: 'captured',
      shortcut: 'Control+Space',
    });
    expect(captureKeyboardShortcut({ key: ' ', altKey: true })).toEqual({
      kind: 'captured',
      shortcut: 'Alt+Space',
    });
    expect(captureKeyboardShortcut({ key: 'k', metaKey: true, shiftKey: true })).toEqual({
      kind: 'captured',
      shortcut: 'CommandOrControl+Shift+K',
    });
    expect(captureKeyboardShortcut({ key: ' ', ctrlKey: true, shiftKey: true })).toEqual({
      kind: 'captured',
      shortcut: 'Control+Shift+Space',
    });

    expect(formatShortcutDisplay('Control+Space')).toBe('⌃Space');
    expect(formatShortcutDisplay('Alt+Space')).toBe('⌥Space');
    expect(formatShortcutDisplay('CommandOrControl+Shift+K')).toBe('⌘⇧K');
    expect(formatShortcutDisplay('Ctrl+Shift+Space')).toBe('⌃⇧Space');
  });

  it('renders Row 1 keycap recorder and all 5 Callout color swatches in Settings, and applies defaultCalloutColor in SkydiveOverlay', () => {
    expect(CALLOUT_ACCENT_SWATCHES.map((s) => s.color)).toEqual([
      null,
      '#33C557',
      '#216EE9',
      '#FF9F0A',
      '#AF52DE',
    ]);

    const settingsHtml = renderToStaticMarkup(
      React.createElement(SkydiveSettingsPanel, {
        open: true,
        modal: false,
        activeTab: 'general',
        settings: { ...DEFAULT_SKYDIVE_SETTINGS, openShortcut: 'CommandOrControl+Shift+K' },
        defaultCalloutColor: '#216EE9',
      }),
    );
    expect(settingsHtml).toContain('skydive-shortcut-recorder-btn');
    expect(settingsHtml).toContain('⌘⇧K');
    expect(settingsHtml).toContain('skydive-callout-color-picker');
    for (const swatch of CALLOUT_ACCENT_SWATCHES) {
      expect(settingsHtml).toContain(`skydive-callout-swatch-${swatch.id}`);
    }
    expect(settingsHtml).toContain('data-testid="skydive-callout-swatch-cobalt" aria-label="Cobalt #216EE9" aria-pressed="true"');

    const overlayHtml = renderToStaticMarkup(
      React.createElement(SkydiveOverlay, {
        theme: 'light',
        defaultCalloutColor: '#AF52DE',
        annotations: [
          {
            kind: 'callout',
            id: 'c-accent',
            text: 'Click Export to finish.',
            isStreaming: false,
            x: 200,
            y: 160,
            arrowTo: { x: 120, y: 200 },
            showSeedDot: true,
            showTrailingDot: true,
            dismissible: true,
            completed: false,
          },
        ],
      }),
    );
    expect(overlayHtml).toContain('#AF52DE');
    expect(overlayHtml).toContain('stroke="#AF52DE"');
  });
});

describe('Wave 13A: Savings Advisor Card, Wake-Word/Echo Gate & SkydiveShortcutCheatsheet', () => {
  it('renders Savings vs. OpenAI Skydive & Fastest-Provider Advisor card in Telemetry tab and Wake-Word + Echo Gate controls in General tab', () => {
    const telemetryHtml = renderToStaticMarkup(
      React.createElement(SkydiveSettingsPanel, {
        open: true,
        modal: false,
        activeTab: 'telemetry',
        settings: DEFAULT_SKYDIVE_SETTINGS,
        advisorSummary: {
          savingsPro100Usd: 100,
          savingsPro500Usd: 500,
          silenceBurnSavedPct: 95,
          fastestVoice: 'LFM3-Omni-2B (Local)',
          fastestPlanner: 'Groq GPT-OSS-120B (Free)',
          fastestGrounder: 'LFM3-VL-2B (Local)',
        },
      }),
    );
    expect(telemetryHtml).toContain('skydive-advisor-savings-card');
    expect(telemetryHtml).toContain('$0.00 spent · Up to $500/mo saved vs. Skydive Pro');
    expect(telemetryHtml).toContain('95% silence-burn saved');
    expect(telemetryHtml).toContain('Groq GPT-OSS-120B (Free)');
    expect(telemetryHtml).toContain('LFM3-VL-2B (Local)');

    const generalHtml = renderToStaticMarkup(
      React.createElement(SkydiveSettingsPanel, {
        open: true,
        modal: false,
        activeTab: 'general',
        settings: DEFAULT_SKYDIVE_SETTINGS,
        wakePhrase: 'hey libredive',
        echoGateEnabled: true,
        noiseFloorDb: -54.2,
      }),
    );
    expect(generalHtml).toContain('skydive-wake-phrase-input');
    expect(generalHtml).toContain('value="hey libredive"');
    expect(generalHtml).toContain('skydive-echo-gate-row');
    expect(generalHtml).toContain('Floor -54 dBFS');
    expect(generalHtml).toContain('skydive-calibrate-noise-btn');
  });

  it('renders SkydiveShortcutCheatsheet in native modal <dialog> (zero HTML open attribute) with all Skydive/LibreDive hotkeys', () => {
    const closedHtml = renderToStaticMarkup(
      React.createElement(SkydiveShortcutCheatsheet, { open: false }),
    );
    expect(closedHtml).toBe('');

    const openHtml = renderToStaticMarkup(
      React.createElement(SkydiveShortcutCheatsheet, {
        open: true,
        modal: true,
        openShortcut: 'Alt+Space',
      }),
    );
    expect(openHtml).toContain('<dialog');
    expect(openHtml).not.toMatch(/<dialog[^>]*\sopen(?:=|\s|>)/);
    expect(openHtml).toContain('skydive-shortcut-cheatsheet');
    expect(openHtml).toContain('⌥Space');
    expect(openHtml).toContain('⌘D');
    expect(openHtml).toContain('Esc × 2');
    expect(openHtml).toContain('⌘,');
    expect(openHtml).toContain('⌘/');
    expect(openHtml).toContain('Physical Human Takeover');
  });
});

describe('Wave 15: GuideHighlight Visual Sketch Shapes & Spotlight Focus', () => {
  it('validates all 4 GuideHighlight shapes in shared Zod schemas while keeping shape optional', () => {
    expect(GuideHighlightShapeSchema.options).toEqual(['box', 'circle', 'underline', 'spotlight']);

    const defaultParsed = GuideAnnotationSchema.parse({
      kind: 'highlight',
      id: 'hl-default',
      bounds: { x: 40, y: 80, width: 120, height: 36 },
      label: 'Save',
    });
    expect(defaultParsed.kind).toBe('highlight');
    if (defaultParsed.kind === 'highlight') {
      expect(defaultParsed.shape).toBeUndefined();
    }

    for (const shape of ['box', 'circle', 'underline', 'spotlight'] as const) {
      const parsedAnn = GuideAnnotationSchema.parse({
        kind: 'highlight',
        id: `hl-${shape}`,
        bounds: { x: 40, y: 80, width: 120, height: 36 },
        shape,
      });
      expect(parsedAnn.kind === 'highlight' && parsedAnn.shape).toBe(shape);

      const parsedAction = ComputerActionSchema.parse({
        kind: 'guide_highlight',
        label: 'Export',
        shape,
      });
      expect(parsedAction.kind === 'guide_highlight' && parsedAction.shape).toBe(shape);
    }
  });

  it('renders default box unchanged and renders circle, underline, and spotlight shapes cleanly with reduced-motion-safe classes', () => {
    const baseBounds = { x: 120, y: 180, width: 140, height: 42 };

    // Default (shape omitted) -> identical 'box' highlight
    const boxHtml = renderToStaticMarkup(
      React.createElement(GuideHighlight, {
        annotation: {
          kind: 'highlight',
          id: 'hl-box',
          bounds: baseBounds,
          label: 'Export',
          stepNumber: 1,
          pulse: true,
          completed: false,
          dismissible: true,
        },
      }),
    );
    expect(boxHtml).toContain('data-highlight-shape="box"');
    expect(boxHtml).toContain('border:2.5px solid #216EE9');
    expect(boxHtml).not.toContain('skydive-highlight-circle-svg');
    expect(boxHtml).not.toContain('skydive-highlight-spotlight-mask');

    // Organic hand-drawn 'circle'
    const circleHtml = renderToStaticMarkup(
      React.createElement(GuideHighlight, {
        annotation: {
          kind: 'highlight',
          id: 'hl-circle',
          bounds: baseBounds,
          label: 'Zoom In',
          color: '#33C557',
          shape: 'circle',
          pulse: true,
          completed: false,
          dismissible: true,
        },
      }),
    );
    expect(circleHtml).toContain('data-highlight-shape="circle"');
    expect(circleHtml).toContain('skydive-highlight-circle-svg');
    expect(circleHtml).toContain('skydive-sketch-stroke');
    expect(circleHtml).toContain('skydive-sketch-pulse');
    expect(circleHtml).toContain('stroke="#33C557"');

    // Organic hand-drawn 'underline'
    const underlineHtml = renderToStaticMarkup(
      React.createElement(GuideHighlight, {
        annotation: {
          kind: 'highlight',
          id: 'hl-underline',
          bounds: baseBounds,
          label: 'Key Metric',
          color: '#FF9F0A',
          shape: 'underline',
          pulse: true,
          completed: false,
          dismissible: true,
        },
      }),
    );
    expect(underlineHtml).toContain('data-highlight-shape="underline"');
    expect(underlineHtml).toContain('skydive-highlight-underline-svg');
    expect(underlineHtml).toContain('skydive-sketch-stroke');
    expect(underlineHtml).toContain('stroke="#FF9F0A"');

    // Translucent vignette 'spotlight' cutout
    const spotlightHtml = renderToStaticMarkup(
      React.createElement(GuideHighlight, {
        annotation: {
          kind: 'highlight',
          id: 'hl-spot',
          bounds: baseBounds,
          label: 'Click Here',
          color: '#216EE9',
          shape: 'spotlight',
          pulse: true,
          completed: false,
          dismissible: true,
        },
      }),
    );
    expect(spotlightHtml).toContain('data-highlight-shape="spotlight"');
    expect(spotlightHtml).toContain('skydive-highlight-spotlight-mask');
    expect(spotlightHtml).toContain('<mask');
    expect(spotlightHtml).toContain('pointer-events:none');
    expect(spotlightHtml).toContain('rgba(10, 14, 24, 0.44)');
  });
});

describe('Wave 16C: WCAG 2.2 AA Contrast, Focus Restoration, Zero Dangling aria-controls & High Contrast', () => {
  it('P1-A11Y-1: uses verified WCAG AA (>= 4.5:1) light-mode badge & CTA colors across Settings, SafetyConfirm, Onboarding, and TimelineDrawer', () => {
    const light = getAccessibleAccentPalette('light');
    expect(light.emerald).toBe('#047857');
    expect(light.orange).toBe('#9A3412');
    expect(light.indigo).toBe('#4338CA');
    expect(light.violet).toBe('#6D28D9');
    expect(light.ctaBg).toBe('#0062CC');

    const settingsLight = renderToStaticMarkup(
      React.createElement(SkydiveSettingsPanel, {
        open: true,
        modal: false,
        theme: 'light',
        activeTab: 'providers',
        settings: DEFAULT_SKYDIVE_SETTINGS,
      }),
    );
    expect(settingsLight).toContain('#047857');
    expect(settingsLight).toContain('#4338CA');

    const confirmLight = renderToStaticMarkup(
      React.createElement(SafetyConfirmPopover, {
        theme: 'light',
        modal: false,
        request: {
          id: 'req-aa',
          title: 'Send email?',
          description: 'Confirm dispatch',
          action: { kind: 'click', button: 'left', clicks: 1, targetDescription: 'Send' },
          riskLevel: 'high',
          matchedRule: 'ui:send',
          createdAtMs: Date.now(),
        },
      }),
    );
    expect(confirmLight).toContain('#9A3412');
    expect(confirmLight).toContain('#0062CC');

    const drawerLight = renderToStaticMarkup(
      React.createElement(SkydiveTimelineDrawer, {
        open: true,
        theme: 'light',
        activeTab: 'timeline',
        timeline: [
          {
            id: 's1',
            timestampMs: Date.now(),
            actionLabel: 'Guide callout',
            status: 'guided',
            providerLabel: 'Local',
            modelId: 'lfm3',
            latency: { vadMs: 10, prefillMs: 20, modelMs: 50, groundMs: 10, actMs: 5 },
            costUsd: 0,
            safetyVerdict: 'guide',
          },
        ],
      }),
    );
    expect(drawerLight).toContain('#6D28D9');
    expect(drawerLight).toContain('#047857');
  });

  it('P1-A11Y-3: omits aria-controls on inactive/unmounted tabs so zero dangling ARIA IDs exist in Settings & TimelineDrawer', () => {
    const settingsHtml = renderToStaticMarkup(
      React.createElement(SkydiveSettingsPanel, {
        open: true,
        modal: false,
        activeTab: 'general',
        settings: DEFAULT_SKYDIVE_SETTINGS,
      }),
    );
    const settingsAriaControls = settingsHtml.match(/aria-controls="[^"]+"/g) ?? [];
    expect(settingsAriaControls).toHaveLength(1);
    const activePanelId = settingsAriaControls[0]!.replace(/^aria-controls="|"$|/g, '');
    expect(settingsHtml).toContain(`role="tabpanel" id="${activePanelId}"`);

    const drawerHtml = renderToStaticMarkup(
      React.createElement(SkydiveTimelineDrawer, {
        open: true,
        activeTab: 'tools',
      }),
    );
    const drawerAriaControls = drawerHtml.match(/aria-controls="[^"]+"/g) ?? [];
    expect(drawerAriaControls).toHaveLength(1);
    const drawerPanelId = drawerAriaControls[0]!.replace(/^aria-controls="|"$|/g, '');
    expect(drawerHtml).toContain(`role="tabpanel" id="${drawerPanelId}"`);
  });

  it('P1-A11Y-2 & P2-A11Y-5: restores focus cleanly via restorePreviousFocus and includes @media (prefers-contrast: more) overrides', () => {
    let focusedWith: { preventScroll?: boolean } | null = null;
    const fakeTrigger = {
      isConnected: true,
      focus: (opts?: { preventScroll?: boolean }) => {
        focusedWith = opts ?? {};
      },
    } as unknown as HTMLElement;
    const origDocument = globalThis.document;
    (globalThis as unknown as { document: unknown }).document = {
      activeElement: null,
      body: {},
    };
    try {
      restorePreviousFocus(fakeTrigger);
      expect(focusedWith).toEqual({ preventScroll: true });
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
    }

    const css = readFileSync(resolve(import.meta.dirname, '../src/styles/skydive.css'), 'utf8');
    expect(css).toContain('@media (prefers-contrast: more)');
    expect(css).toContain('.skydive-chart-band-label');
  });
});

describe('Wave 18: One-Click Auto-Discover Local & Env Providers UI', () => {
  it('renders Auto-Discover button, zero-secret summary card, WCAG AA contrast tokens, and Apply Recommended button in Settings Tab 2 and Onboarding Step 1', () => {
    const sampleSummary = {
      localRuntimes: [
        { id: 'llama-cpp-local', label: 'LFM3-Omni-2B', online: true, latencyMs: 11, modelsCount: 1 },
        { id: 'llama-cpp-vl', label: 'LFM3-VL-2B', online: true, latencyMs: 14, modelsCount: 1 },
        { id: 'ollama', label: 'Ollama', online: false },
      ],
      configuredCloudEnvCount: 3,
      recommendedPresetId: 'free-local-lfm3-omni',
      recommendedPresetLabel: 'LFM3-Omni + LFM3-VL Local Cascade',
      estimatedMonthlyCostLabel: '$0/mo FREE',
    };

    const settingsHtml = renderToStaticMarkup(
      React.createElement(SkydiveSettingsPanel, {
        open: true,
        modal: false,
        theme: 'light',
        activeTab: 'providers',
        settings: DEFAULT_SKYDIVE_SETTINGS,
        discoverySummary: sampleSummary,
      }),
    );
    expect(settingsHtml).toContain('skydive-auto-discover-btn');
    expect(settingsHtml).toContain('Auto-Discover Local &amp; Env');
    expect(settingsHtml).toContain('skydive-discovery-summary-card');
    expect(settingsHtml).toContain('LFM3-Omni + LFM3-VL Local Cascade');
    expect(settingsHtml).toContain('$0/mo FREE');
    expect(settingsHtml).toContain('2 local runtimes online');
    expect(settingsHtml).toContain('3 cloud env vars detected');
    expect(settingsHtml).toContain('skydive-apply-recommended-btn');
    expect(settingsHtml).toContain('Apply Recommended');
    expect(settingsHtml).toContain('#047857');
    expect(settingsHtml).toContain('#0062CC');

    const onboardingHtml = renderToStaticMarkup(
      React.createElement(SkydiveOnboardingWizard, {
        open: true,
        modal: false,
        theme: 'light',
        step: 1,
        discoverySummary: sampleSummary,
        onDiscoverProviders: async () => sampleSummary,
      }),
    );
    expect(onboardingHtml).toContain('skydive-onboarding-auto-discover-btn');
    expect(onboardingHtml).toContain('Auto-Discover Local &amp; Env');
    expect(onboardingHtml).toContain('skydive-onboarding-discovery-card');
    expect(onboardingHtml).toContain('LFM3-Omni + LFM3-VL Local Cascade');
    expect(onboardingHtml).toContain('skydive-onboarding-apply-recommended-btn');
    expect(onboardingHtml).toContain('Apply Recommended');
  });
});

describe('Wave 20: Dark-Mode CTA AA Contrast & Starter Routine Templates Shelf', () => {
  it('lifts dark-mode primary CTAs to #0062CC (>= 5.8:1 WCAG 2.2 AA) alongside light mode', () => {
    const dark = getAccessibleAccentPalette('dark');
    expect(dark.ctaBg).toBe('#0062CC');
    expect(dark.ctaEmeraldBg).toBe('#047857');

    const darkSettings = renderToStaticMarkup(
      React.createElement(SkydiveSettingsPanel, {
        open: true,
        modal: false,
        theme: 'dark',
        activeTab: 'tools',
        settings: DEFAULT_SKYDIVE_SETTINGS,
      }),
    );
    expect(darkSettings).toContain('background:#0062CC');
  });

  it('omits Starter Library when routineTemplates is empty and renders collapsible shelf with Install/Installed controls when populated', () => {
    const emptyDrawer = renderToStaticMarkup(
      React.createElement(SkydiveTimelineDrawer, {
        open: true,
        activeTab: 'routines',
      }),
    );
    expect(emptyDrawer).not.toContain('skydive-starter-library');

    const populatedDrawer = renderToStaticMarkup(
      React.createElement(SkydiveTimelineDrawer, {
        open: true,
        theme: 'light',
        activeTab: 'routines',
        routineTemplates: [
          {
            id: 'morning-inbox-triage',
            name: 'Morning Inbox Triage',
            description: 'Safe Guide Mode highlights unread priority threads without clicking.',
            mode: 'guide',
            installed: false,
          },
          {
            id: 'local-lfm3-health',
            name: 'Local LFM3 & Provider Health Check',
            description: 'Verifies local llama.cpp & provider discovery latency.',
            mode: 'act',
            installed: true,
          },
        ],
      }),
    );
    expect(populatedDrawer).toContain('skydive-starter-library');
    expect(populatedDrawer).toContain('Starter Library (2)');
    expect(populatedDrawer).toContain('skydive-starter-template-morning-inbox-triage');
    expect(populatedDrawer).toContain('skydive-install-template-morning-inbox-triage');
    expect(populatedDrawer).toContain('GUIDE');
    expect(populatedDrawer).toContain('ACT');
    expect(populatedDrawer).toContain('Install');
    expect(populatedDrawer).toContain('Installed');
    expect(populatedDrawer).toContain('#0062CC');
  });
});
