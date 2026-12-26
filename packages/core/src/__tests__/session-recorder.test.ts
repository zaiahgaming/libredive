import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCoreDaemon, type SkydiveDaemon } from '../daemon.js';
import { VirtualDesktopDriver } from '../fallback-driver.js';
import { SkydiveOrchestrator } from '../orchestrator.js';
import {
  scrubSensitiveText,
  scrubWindowLabel,
  SESSION_BUNDLE_FORMAT,
  type LibreDiveSessionBundle,
} from '../session-recorder.js';

describe('Privacy-Safe Session Recorder & Replay Exporter', () => {
  let daemon: SkydiveDaemon | null = null;

  afterEach(async () => {
    if (daemon) {
      await daemon.stop();
      daemon = null;
    }
  });

  it('strictly scrubs API keys, passwords, emails, credit cards, SSNs, and blackout window titles', () => {
    const dirty = [
      'key=sk-proj-supersecret1234567890',
      'gemini=AIzaSyA1234567890abcdefghijklmno',
      'password=MyUltraSecretPass!',
      'contact=alice.smith@company.com',
      'card=4532-1234-5678-9010',
      'ssn=123-45-6789',
    ].join(' ');

    const scrubbed = scrubSensitiveText(dirty);
    expect(scrubbed.redacted).toBe(true);
    expect(scrubbed.text).not.toContain('sk-proj-supersecret1234567890');
    expect(scrubbed.text).not.toContain('AIzaSyA1234567890abcdefghijklmno');
    expect(scrubbed.text).not.toContain('MyUltraSecretPass!');
    expect(scrubbed.text).not.toContain('alice.smith@company.com');
    expect(scrubbed.text).not.toContain('4532-1234-5678-9010');
    expect(scrubbed.text).not.toContain('123-45-6789');
    expect(scrubbed.text).toContain('[REDACTED_API_KEY]');
    expect(scrubbed.text).toContain('[REDACTED_SECRET]');
    expect(scrubbed.text).toContain('[REDACTED_EMAIL]');
    expect(scrubbed.text).toContain('[REDACTED_CARD]');
    expect(scrubbed.text).toContain('[REDACTED_SSN]');

    expect(scrubWindowLabel('1Password Vault — Personal').text).toBe('[REDACTED_BLACKOUT_WINDOW]');
    expect(scrubWindowLabel('https://secure.chase.com/accounts').text).toBe(
      '[REDACTED_BLACKOUT_WINDOW]',
    );
    expect(scrubWindowLabel('Photo Studio').redacted).toBe(false);
  });

  it('exports redacted .libredive-session.json bundle and replays non-redacted steps safely in dry-run mode', async () => {
    const driver = new VirtualDesktopDriver();
    const clickSpy = vi.spyOn(driver, 'click');

    const orchestrator = new SkydiveOrchestrator({
      deps: { driver },
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
    });

    // Execute one normal safe action + one action containing an accidental secret & email
    await orchestrator.executeActionBatch(
      {
        taskTitle: 'Photo edit',
        actions: [
          { kind: 'click', button: 'left', clicks: 1, x: 500, y: 300, targetDescription: 'Warmth Slider' },
          { kind: 'type', text: 'Email bob@example.com with sk-ant-liveSecretKey99999' },
        ],
      },
      'act',
    );

    const bundle = orchestrator.exportSessionBundle();
    const serialized = JSON.stringify(bundle);

    expect(bundle.format).toBe(SESSION_BUNDLE_FORMAT);
    expect(bundle.version).toBe(1);
    expect(bundle.redactedCount).toBeGreaterThan(0);
    expect(bundle.timeline).toHaveLength(2);
    expect(bundle.phaseTransitions.length).toBeGreaterThan(0);
    expect(serialized).not.toContain('bob@example.com');
    expect(serialized).not.toContain('sk-ant-liveSecretKey99999');

    // Replay defaults to dry-run (zero real OS clicks!) and skips the redacted step
    clickSpy.mockClear();
    const replayRes = await orchestrator.replaySession(bundle);
    expect(replayRes.ok).toBe(true);
    expect(replayRes.mode).toBe('dry-run');
    expect(replayRes.replayedSteps).toBe(1);
    expect(replayRes.skippedRedactedSteps).toBe(1);
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it('serves GET /api/session/export and POST /api/session/replay over HTTP', async () => {
    daemon = createCoreDaemon({
      port: 0,
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
    });
    const addr = await daemon.start();
    const authHeaders = { Authorization: `Bearer ${daemon.getAuthToken()}` };

    // Generate timeline activity
    await fetch(`${addr.httpUrl}/api/demo/scenario`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenarioId: 'act-spreadsheet' }),
    });

    // Export bundle
    const exportRes = await fetch(`${addr.httpUrl}/api/session/export`, { headers: authHeaders });
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('content-disposition')).toContain('.libredive-session.json');
    const bundle = (await exportRes.json()) as LibreDiveSessionBundle;
    expect(bundle.format).toBe('libredive-session');
    expect(bundle.timeline).toHaveLength(2);

    // Replay bundle via POST /api/session/replay
    const replayRes = await fetch(`${addr.httpUrl}/api/session/replay`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ bundle, mode: 'dry-run' }),
    });
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as {
      ok: boolean;
      mode: string;
      replayedSteps: number;
    };
    expect(replayBody.ok).toBe(true);
    expect(replayBody.mode).toBe('dry-run');
    expect(replayBody.replayedSteps).toBe(2);
  });
});
