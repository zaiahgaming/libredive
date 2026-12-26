import React from 'react';
import { createRoot } from 'react-dom/client';
import { DesktopOverlayView } from './overlay-ui-adapter.js';
import { useDesktopState } from './use-desktop-state.js';
import './styles.css';

const OverlayWindowApp: React.FC = () => {
  const { state, defaultCalloutColor, sendCommand } = useDesktopState();

  return (
    <DesktopOverlayView
      state={state}
      defaultCalloutColor={defaultCalloutColor}
      onDismissAnnotation={(annotationId) =>
        sendCommand({ type: 'dismiss_annotation', annotationId })
      }
    />
  );
};

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <OverlayWindowApp />
    </React.StrictMode>,
  );
}
