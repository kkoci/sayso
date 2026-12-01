import { Buffer } from 'buffer';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/jetbrains-mono/400.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App, AppProvider } from './App.js';
import { httpApi } from './lib/api.js';
import { previewApi } from './lib/preview.js';
import { browserWallet, previewWallet } from './lib/wallet.js';

// web-sdk expects a global Buffer in the browser.
(globalThis as { Buffer?: typeof Buffer }).Buffer ??= Buffer;

const q = new URLSearchParams(window.location.search);
const preview = q.has('preview');
const api = preview ? previewApi({ pending: q.has('pending'), empty: q.has('empty') }) : httpApi();
const wallet = preview ? previewWallet() : browserWallet();

createRoot(document.getElementById('root')!).render(
  <AppProvider api={api} wallet={wallet}>
    <App />
  </AppProvider>,
);
