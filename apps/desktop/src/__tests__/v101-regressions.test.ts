import { describe, expect, it } from 'vitest';
import { createInitialOverlayState, type DaemonToClientMessage } from '@libredive/shared';
import { reduceOverlayState } from '../main/daemon-bridge.js';

describe('LibreDive v1.0.1 desktop regressions', () => {
  it('keeps Settings open across 25 rapid daemon state_snapshot and settings_updated broadcasts', () => {
    let state = createInitialOverlayState({ settingsOpen: true });
    expect(state.settingsOpen).toBe(true);

    for (let i = 0; i < 25; i++) {
      const snapshotMsg: DaemonToClientMessage = {
        type: 'state_snapshot',
        state: createInitialOverlayState({
          settingsOpen: false, // daemon does NOT own local Settings window state
          liveTaskTitle: `Tick ${i}`,
          voiceLevels: [0.2, 0.5, 0.3, 0.1],
        }),
      };
      state = reduceOverlayState(state, snapshotMsg);
      expect(state.settingsOpen).toBe(true);

      const settingsMsg: DaemonToClientMessage = {
        type: 'settings_updated',
        settings: {
          ...state.settings,
          providerConfigs: [
            {
              id: 'gemini',
              kind: 'gemini',
              label: 'Google Gemini',
              enabled: true,
              hasApiKey: true,
            },
          ],
        },
      };
      state = reduceOverlayState(state, settingsMsg);
      expect(state.settingsOpen).toBe(true);
      expect(state.settings.providerConfigs[0]?.hasApiKey).toBe(true);
      expect(state.settings.providerConfigs[0]?.apiKey).toBeUndefined();
    }
  });

  it('keeps Settings closed when user has NOT opened it', () => {
    const initial = createInitialOverlayState({ settingsOpen: false });
    const next = reduceOverlayState(initial, {
      type: 'state_snapshot',
      state: createInitialOverlayState({ settingsOpen: false }),
    });
    expect(next.settingsOpen).toBe(false);
  });

  it('preserves hasApiKey true on settings_updated without leaking apiKey', () => {
    const initial = createInitialOverlayState({ settingsOpen: true });
    const next = reduceOverlayState(initial, {
      type: 'settings_updated',
      settings: {
        ...initial.settings,
        providerConfigs: [
          {
            id: 'codex-cli',
            kind: 'codex-cli',
            label: 'OpenAI Codex CLI (Local Auth)',
            enabled: true,
            hasApiKey: true,
          },
        ],
      },
    });
    expect(next.settingsOpen).toBe(true);
    expect(next.settings.providerConfigs[0]?.hasApiKey).toBe(true);
    expect(next.settings.providerConfigs[0]?.apiKey).toBeUndefined();
  });
});
