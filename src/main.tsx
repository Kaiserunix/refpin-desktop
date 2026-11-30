import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { hydrateCrossCanvas } from './state/crossCanvasStore';
import { desktopAdapter } from './platform/desktopAdapter';
import './index.css';

function renderApp() {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <ErrorBoundary scope="app">
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  );
}

void hydrateCrossCanvas()
  .catch(() => desktopAdapter.logDiagnosticEvent('warn', 'canvas', 'Could not load comparison canvas'))
  .then(renderApp);
