import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SKYDIVE_SETTINGS } from '@libredive/shared';
import { AppProfileManager } from '../app-profiles.js';
import { createCoreDaemon, type SkydiveDaemon } from '../daemon.js';
import { VirtualDesktopDriver } from '../fallback-driver.js';
import { SkydiveOrchestrator } from '../orchestrator.js';

describe('Per-App Smart Profiles (AppProfileManager & Daemon REST)', () => {
  let daemon: SkydiveDaemon | null = null;

  afterEach(async () => {
    if (daemon) {
      await daemon.stop();
      daemon = null;
    }
  });

  it('auto-detects all 9 built-in application profiles and prioritizes privacy-sensitive domains inside browsers', () => {
    const manager = new AppProfileManager();
    expect(manager.list().length).toBeGreaterThanOrEqual(9);

    expect(manager.detectProfile({ appName: 'Adobe Photoshop' })?.id).toBe('photoshop');
    expect(manager.detectProfile({ appName: 'Adobe Photoshop' })?.recommendedMouseSpeed).toBe('fast');

    expect(manager.detectProfile({ appName: 'Adobe Premiere Pro' })?.id).toBe('premiere');
    expect(manager.detectProfile({ appName: 'Cursor' })?.id).toBe('vscode');
    expect(manager.detectProfile({ appName: 'Google Chrome', title: 'GitHub Issues' })?.id).toBe(
      'browser',
    );
    expect(manager.detectProfile({ appName: 'Apple Mail', title: 'Inbox' })?.id).toBe('mail');
    expect(manager.detectProfile({ appName: 'Apple Mail' })?.recommendedMouseSpeed).toBe(
      'deliberate',
    );
    expect(manager.detectProfile({ appName: 'Slack' })?.id).toBe('chat');
    expect(manager.detectProfile({ appName: 'iTerm2' })?.id).toBe('terminal');
    expect(manager.detectProfile({ appName: 'Google Chrome', title: 'Q3 Budget - Google Sheets' })?.id).toBe(
      'spreadsheets',
    );

    // Privacy-sensitive banking/vault URLs inside Chrome MUST match banking-vault over generic browser!
    const bankingInChrome = manager.detectProfile({
      appName: 'Google Chrome',
      title: 'Chase Online Banking',
      url: 'https://secure.chase.com/dashboard',
    });
    expect(bankingInChrome?.id).toBe('banking-vault');
    expect(bankingInChrome?.isPrivacySensitive).toBe(true);
    expect(bankingInChrome?.recommendedMouseSpeed).toBe('step-by-step');
    expect(bankingInChrome?.recommendedControlMode).toBe('guide');

    expect(manager.detectProfile({ appName: '1Password' })?.id).toBe('banking-vault');
  });

  it('resolves dynamic instruction overlays, shortcut hints, and extra safety rules inside SkydiveOrchestrator', async () => {
    const manager = new AppProfileManager();
    const overlay = manager.resolveOverlay(
      { appName: 'Photo Studio', title: 'Portrait.psd' },
      DEFAULT_SKYDIVE_SETTINGS,
    );
    expect(overlay.profile?.id).toBe('photoshop');
    expect(overlay.effectiveMouseSpeed).toBe('fast');
    expect(overlay.mergedInstructions).toContain('Smart App Profile (Photoshop & Photo Studio)');
    expect(overlay.shortcutHintsText).toContain('Zoom In');

    // Verify Mail profile's extraNeverUiPatterns ("reply all") triggers SafetyGate confirmation in orchestrator!
    const driver = new VirtualDesktopDriver();
    driver.syncSandboxState({
      activeApp: 'Apple Mail',
      windowTitle: 'Inbox — Company Announcement',
      elements: [],
      logicalWidth: 1440,
      logicalHeight: 900,
    });
    const orchestrator = new SkydiveOrchestrator({
      deps: { driver },
      actionDelayScale: 0,
      confirmTimeoutMs: 5000,
    });

    let confirmId: string | null = null;
    orchestrator.subscribe((msg) => {
      if (msg.type === 'safety_confirm_request') confirmId = msg.request.id;
    });

    const batchPromise = orchestrator.executeActionBatch(
      {
        actions: [
          {
            kind: 'click',
            button: 'left',
            clicks: 1,
            x: 320,
            y: 120,
            targetDescription: 'Reply All',
          },
        ],
      },
      'act',
    );

    await new Promise((r) => setTimeout(r, 15));
    expect(confirmId).not.toBeNull();
    orchestrator.submitSafetyDecision({
      requestId: confirmId!,
      decision: 'deny',
      source: 'click',
    });

    const res = await batchPromise;
    expect(res.blockedCount).toBe(1);
  });

  it('serves GET /api/profiles and POST /api/profiles over HTTP', async () => {
    const driver = new VirtualDesktopDriver();
    driver.syncSandboxState({
      activeApp: 'Photo Studio',
      windowTitle: 'Sunset.psd',
      elements: [],
      logicalWidth: 1440,
      logicalHeight: 900,
    });

    daemon = createCoreDaemon({
      port: 0,
      deps: { driver },
      actionDelayScale: 0,
    });
    const addr = await daemon.start();
    const authHeaders = { Authorization: `Bearer ${daemon.getAuthToken()}` };

    const getRes = await fetch(`${addr.httpUrl}/api/profiles`, { headers: authHeaders });
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      profiles: Array<{ id: string }>;
      activeProfile: { id: string } | null;
    };
    expect(getBody.profiles.length).toBeGreaterThanOrEqual(9);
    expect(getBody.activeProfile?.id).toBe('photoshop');

    // Upsert a custom Blender profile via POST /api/profiles
    const postRes = await fetch(`${addr.httpUrl}/api/profiles`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'blender',
        name: 'Blender 3D',
        matchApps: ['Blender'],
        customInstructions: 'Use G/R/S viewport transform hotkeys.',
        recommendedMouseSpeed: 'fast',
        shortcutHints: { Render: 'F12' },
      }),
    });
    expect(postRes.status).toBe(201);
    const postBody = (await postRes.json()) as { ok: boolean; profile: { id: string } };
    expect(postBody.ok).toBe(true);
    expect(postBody.profile.id).toBe('blender');

    driver.syncSandboxState({
      activeApp: 'Blender',
      windowTitle: 'Scene.blend',
      elements: [],
      logicalWidth: 1440,
      logicalHeight: 900,
    });
    const afterRes = (await (
      await fetch(`${addr.httpUrl}/api/profiles`, { headers: authHeaders })
    ).json()) as {
      activeProfile: { id: string } | null;
    };
    expect(afterRes.activeProfile?.id).toBe('blender');
  });
});
