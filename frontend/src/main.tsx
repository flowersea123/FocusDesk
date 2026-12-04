import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import './readability.css';
import './design-tokens.css';
import './workspace-surfaces.css';
import App from './App';
import DeviceSimulator from './DeviceSimulator';

const reader = new URLSearchParams(location.search).has('paper');
const Page = reader ? lazy(() => import('./PaperReader')) :
  window.location.pathname.replace(/\/+$/, '') === '/simulator' ? DeviceSimulator : App;

createRoot(document.getElementById('root')!).render(
  <StrictMode><Suspense fallback={<p role="status">Opening…</p>}><Page /></Suspense></StrictMode>,
);
