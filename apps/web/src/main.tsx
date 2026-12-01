import { lazy, StrictMode, Suspense } from 'react';
import { failStartup } from './startup';
import { createRoot } from 'react-dom/client';
import { abrirVisor } from './visorRuta';
import { Workspace } from './workspace/Workspace';
import { BrowserStore } from './store/BrowserStore';
import { AvisoBeta } from './AvisoBeta';
import { channelOf } from './channel';
import { DesktopStore } from './store/DesktopStore';
import pedido from '../../../examples/pedido/model.bpmn?raw';
// Archivo es la tipografía que eligió el diseño (`docs/design/README.md`). Vite empaqueta los
// `.woff2`, así que la app sigue funcionando sin red y dentro del CSP `'self'` de Electron.
import '@fontsource/archivo/400.css';
import '@fontsource/archivo/500.css';
import '@fontsource/archivo/600.css';
import '@fontsource/archivo/700.css';
// JetBrains Mono es la `font.mono` del artefacto (`docs/design/11-tabla-tokens.png`): cifras de
// tablas y KPIs, ids, atajos y barra de estado. Mismos tres pesos que usa la UI.
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/700.css';

// The upstream editor and the phone viewer load only when asked for (ADR-0005): their stylesheets
// are global, and the workspace shell must not wear them.
const App = lazy(() => import('./App').then((m) => ({ default: m.App })));
const Visor = lazy(() => import('./Visor').then((m) => ({ default: m.Visor })));

// Único punto de elección BrowserStore/DesktopStore (OP-01).
const desktop = typeof window.lila !== 'undefined';
const store = desktop ? new DesktopStore() : new BrowserStore(new Map([['pedido', { xml: pedido, name: 'model.bpmn' }]]));
// ADR-0005: the workspace shell is the default on the web. `?advanced` opens the existing editor
// (Advanced, operational simulation); the desktop app keeps it until its native menus are wired
// to the new shell.
const params = new URLSearchParams(location.search);
const advanced = desktop || params.has('advanced');
// #653: in Advanced, a phone (or `?visor`) gets the read-only viewer, which only reads the saved session.
const visor = !desktop && (params.has('visor') || (advanced && abrirVisor(location.search, Math.min(screen.width, screen.height))));
const vista = visor
  ? <Suspense fallback={null}><Visor inicial={(store as BrowserStore).restoreSession()} /></Suspense>
  : advanced
    ? <Suspense fallback={null}><App store={store} bpmnFilesEnabled={!desktop} /></Suspense>
    : <Workspace store={store} />;
// #704: the beta build on Pages says so in a band over the editor or the viewer; the stable app
// and the desktop never do.
const beta = !desktop && channelOf() === 'beta';
createRoot(document.getElementById('root')!, { onUncaughtError: (error) => { console.error(error); failStartup(); } }).render(
  <StrictMode>{beta ? <div className="canal-beta"><AvisoBeta />{vista}</div> : vista}</StrictMode>,
);
