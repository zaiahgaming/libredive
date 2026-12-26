import { describe, expect, it, vi } from 'vitest';
import { DaemonBridge } from '../main/daemon-bridge.js';
import { ShortcutAndTrayManager } from '../main/shortcuts.js';

describe('v1.0.3 Desktop Responsiveness & Click Reliability', () => {
  it('skips rebuilding the native OS tray menu when tray state fields are unchanged', async () => {
    const callbacks = {
      onToggleHud: vi.fn(),
      onToggleVoice: vi.fn(),
      onEmergencyStop: vi.fn(),
      onSetControlMode: vi.fn(),
      onOpenSettings: vi.fn(),
      onQuit: vi.fn(),
    };
    const mgr = new ShortcutAndTrayManager(callbacks, { platform: 'linux' });

    await mgr.updateTrayState({ hudVisible: true, controlMode: 'auto', daemonConnected: false });
    expect(mgr.getTrayBuildCount()).toBe(0);

    await mgr.updateTrayState({ daemonConnected: true });
    expect(mgr.getTrayBuildCount()).toBe(1);

    // Repeating the same state 50x (like audio_output_chunk / voice_levels ticks) MUST be a no-op!
    for (let i = 0; i < 50; i += 1) {
      await mgr.updateTrayState({ hudVisible: true, controlMode: 'auto', daemonConnected: true });
    }
    expect(mgr.getTrayBuildCount()).toBe(1);

    await mgr.updateTrayState({ controlMode: 'guide' });
    expect(mgr.getTrayBuildCount()).toBe(2);
  });

  it('does not emit state listeners for no-op daemon events (pong / audio_output_chunk)', () => {
    const bridge = new DaemonBridge({ autoSpawn: false, demoMode: true });
    const listener = vi.fn();
    bridge.onState(listener);

    const handle = (
      bridge as unknown as {
        handleDaemonEvent: (msg: unknown) => void;
      }
    ).handleDaemonEvent.bind(bridge);

    handle({ type: 'pong', timestampMs: 1234 });
    handle({ type: 'audio_output_chunk', pcm16Base64: 'AAAA', sampleRateHz: 24000 });
    expect(listener).not.toHaveBeenCalled();

    handle({ type: 'hud_state_changed', hudState: 'expanded-acting', liveTaskTitle: 'Working' });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('deduplicates identical whitelist-rects syncs and debounces bursts', async () => {
    vi.useFakeTimers();
    try {
      const bridge = new DaemonBridge({ autoSpawn: false, demoMode: false });
      const fetchSpy = vi.spyOn(bridge, 'fetchApi').mockResolvedValue({ ok: true, status: 200 });

      const rectA = [{ x: 10, y: 10, width: 300, height: 50 }];
      const rectB = [{ x: 20, y: 10, width: 300, height: 50 }];
      const rectC = [{ x: 30, y: 10, width: 300, height: 50 }];

      void bridge.syncTakeoverWhitelistRects(rectA);
      void bridge.syncTakeoverWhitelistRects(rectB);
      void bridge.syncTakeoverWhitelistRects(rectC);

      expect(fetchSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(150);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          path: '/api/whitelist-rects',
          body: { rects: rectC },
        }),
      );

      // Sending identical rectC again must NOT fire another HTTP POST
      await bridge.syncTakeoverWhitelistRects(rectC);
      await vi.advanceTimersByTimeAsync(200);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      await bridge.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
