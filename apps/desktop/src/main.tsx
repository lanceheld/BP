import { createTauriPlatform } from '@bp/platform/tauri';
import { App } from '@bp/ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@bp/ui/styles.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('Missing #root element');
}

createRoot(container).render(
  <StrictMode>
    <App platform={createTauriPlatform()} />
  </StrictMode>,
);
