import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { isWebHosted } from './platform';
import './styles.css';

// Service worker (web push + installable PWA) only when served from the Zelvo server.
if (isWebHosted && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => undefined);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
