import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import type { SafetyConfirmDecision, SafetyConfirmRequest } from '@libredive/shared';
import { DesktopConfirmView } from './overlay-ui-adapter.js';
import { useDesktopState } from './use-desktop-state.js';
import './styles.css';

const ConfirmWindowApp: React.FC = () => {
  const { state, bridge, sendCommand } = useDesktopState();

  // Report exact screen bounds while active so the daemon takeover monitor whitelists ConfirmWindow.
  useEffect(() => {
    if (!bridge || !state.pendingConfirm) return;
    const report = () => {
      void bridge.reportBounds('confirm', {
        x: window.screenX,
        y: window.screenY,
        width: window.outerWidth,
        height: window.outerHeight,
      });
    };
    report();
    window.addEventListener('resize', report);
    return () => window.removeEventListener('resize', report);
  }, [bridge, state.pendingConfirm]);

  const handleDecision = (decision: SafetyConfirmDecision) => {
    if (bridge) {
      void bridge.submitSafetyDecision(decision);
    } else {
      sendCommand({ type: 'safety_decision', decision });
    }
  };

  const handleAddToNeverList = (pattern: string, request: SafetyConfirmRequest) => {
    const existing = state.settings.neverListUiPatterns;
    if (!existing.includes(pattern)) {
      sendCommand({
        type: 'update_settings',
        patch: { neverListUiPatterns: [...existing, pattern] },
      });
    }
    handleDecision({ requestId: request.id, decision: 'deny', source: 'click' });
  };

  return (
    <div className="libredive-confirm-shell">
      <DesktopConfirmView
        request={state.pendingConfirm}
        theme={state.settings.theme}
        onDecision={handleDecision}
        onAddToNeverList={handleAddToNeverList}
      />
    </div>
  );
};

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <ConfirmWindowApp />
    </React.StrictMode>,
  );
}
