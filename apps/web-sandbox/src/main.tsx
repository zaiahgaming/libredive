import React from 'react';
import { createRoot } from 'react-dom/client';
import '@libredive/overlay-ui/styles/skydive.css';
import './styles/sandbox.css';
import { App } from './App.js';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
