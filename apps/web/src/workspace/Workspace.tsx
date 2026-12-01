/**
 * The workspace shell (ADR-0005): the default experience. A top bar (project, Build / Simulate /
 * Review, Business / Technical, theme, open / save, Advanced), the project tree on the left, the
 * selected item's views in the centre, and the assistant on the right.
 *
 * It speaks to storage only through `ProjectStore` (ADR-023) and to the model only through
 * `./data` (the adapter). The old editor stays reachable as Advanced (`?advanced`), untouched.
 */
import { useEffect, useMemo, useState } from 'react';
import { newModelXml, projectStore } from '../project';
import { EJEMPLOS, proyectoDeEjemplo, type EjemploId } from '../ejemplos';
import { finishStartup } from '../startup';
import { storageKey } from '../channel';
import { PREFERENCIAS, setLocale, useLocale, useStrings, type Preferencia } from '../i18n';
import type { ProjectDocument, ProjectStore } from '../store/ProjectStore';
import { AssistantPanel } from './assistant/AssistantPanel';
import { MODE_VIEWS, MODES, VIEW_ICONS, ViewKindContext, EmptyState, type Mode, type ViewId, type ViewKind } from './common';
import {
  DEFAULT_DATA,
  engineReport,
  loadBusiness,
  structuralIssues,
  toWorkspaceProject,
  withProcessXml,
  type BusinessProject,
  type Issue,
  type WorkspaceData,
} from './data';
import { BUSINESS_EXAMPLES, businessExample, type BusinessExampleId } from './data/examples';
import { BrandMark, Icon } from './Icon';
import { Sidebar, type TreeItem } from './Sidebar';
import { FlowView } from './views/FlowView';
import { EntitiesView, RulesView, StatesView } from './views/ModelViews';
import { ChangesView, OverviewView, ValidationView } from './views/ReviewViews';
import { SimulationView } from './views/SimulationView';
import './workspace.css';

export type Theme = 'light' | 'dark';
export const THEME_KEY = 'bizmodel.theme';
export const KIND_KEY = 'bizmodel.viewKind';

function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch { /* storage disabled */ }
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function initialKind(): ViewKind {
  try { return localStorage.getItem(KIND_KEY) === 'technical' ? 'technical' : 'business'; } catch { return 'business'; }
}

const remember = (key: string, value: string): void => { try { localStorage.setItem(key, value); } catch { /* not kept */ } };

/** The URL of the Advanced (operational simulation) route: the existing editor. */
export function advancedUrl(href: string): string {
  const url = new URL(href);
  url.search = 'advanced';
  url.hash = '';
  return url.toString();
}

interface Props {
  readonly store: ProjectStore;
  /** Injected in tests: the business engine and where its files come from. */
  readonly data?: WorkspaceData | undefined;
  /** Injected in tests; the app navigates to `advancedUrl`. */
  readonly onOpenAdvanced?: (() => void) | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

export function Workspace({ store, data = DEFAULT_DATA, onOpenAdvanced, fetchImpl }: Props): React.JSX.Element {
  const S = useStrings();
  const locale = useLocale();
  const session = useMemo(() => projectStore(store), [store]);
  const [doc, setDoc] = useState<ProjectDocument | null>(() => session?.restoreSession?.() ?? null);
  const [dirty, setDirty] = useState(false);
  const [mode, setMode] = useState<Mode>('build');
  const [view, setView] = useState<ViewId>('flow');
  const [selected, setSelected] = useState<TreeItem | null>(null);
  const [processId, setProcessId] = useState<string | null>(null);
  const [kind, setKind] = useState<ViewKind>(initialKind);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(() => typeof innerWidth !== 'number' || innerWidth >= 1100);
  const [message, setMessage] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  const [issues, setIssues] = useState<readonly Issue[] | null>(null);
  const [bounded, setBounded] = useState<string | null>(null);
  const [business, setBusiness] = useState<{ readonly doc: ProjectDocument; readonly project: BusinessProject | null; readonly error: string | null } | null>(null);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey('idioma'));
      if (PREFERENCIAS.includes(saved as Preferencia)) setLocale(saved as Preferencia);
    } catch { /* storage disabled */ }
    finishStartup();
  }, []);

  useEffect(() => { document.documentElement.dataset['wsTheme'] = theme; }, [theme]);

  const project = useMemo(() => (doc === null ? null : toWorkspaceProject(doc)), [doc]);

  // The business model is loaded by the engine from the project's files, again after each edit.
  useEffect(() => {
    if (doc === null) { setBusiness(null); return undefined; }
    let alive = true;
    const timer = setTimeout(() => {
      loadBusiness(doc, data)
        .then((loaded) => { if (alive) setBusiness({ doc, project: loaded, error: null }); })
        .catch((e: unknown) => { if (alive) setBusiness({ doc, project: null, error: e instanceof Error ? e.message : String(e) }); });
    }, business === null ? 0 : 250);
    return () => { alive = false; clearTimeout(timer); };
    // `business` only picks the delay of the first load.
  }, [doc, data]);
  const businessProject = business?.project ?? null;
  const loadError = business?.error ?? null;

  // The process on screen: the picked one, else the first.
  const process = project?.processes.find((p) => p.id === processId) ?? project?.processes[0] ?? null;

  // With a business model the engine's report covers everything (structural checks included);
  // without one (no engine, or the model could not be loaded), the upstream structural checks.
  useEffect(() => {
    if (doc === null) { setIssues(null); setBounded(null); return undefined; }
    const usesEngine = data.engine !== null && data.filesOf(doc) !== null;
    if (usesEngine && business?.doc !== doc) return undefined; // the model of this revision is still loading
    let alive = true;
    const timer = setTimeout(() => {
      let report: ReturnType<typeof engineReport> = null;
      if (usesEngine && businessProject !== null) {
        try { report = engineReport(data.engine, businessProject); } catch { /* the structural checks still run */ }
      }
      // The upstream structural checks (in the active language), plus the engine's own findings.
      void structuralIssues(doc, locale).then((found) => {
        if (!alive) return;
        setIssues([...found, ...(report?.issues.filter((i) => i.source === 'semantic') ?? [])]);
        setBounded(report?.bounded ?? null);
      });
    }, 0);
    return () => { alive = false; clearTimeout(timer); };
  }, [doc, locale, data, business, businessProject]);

  const say = (text: string, tone: 'info' | 'error' = 'info'): void => setMessage({ text, tone });

  const confirmDiscard = (): boolean => !dirty || window.confirm(S.ws.confirmDiscard);

  const activate = (next: ProjectDocument, isDirty: boolean): void => {
    setDoc(next);
    setDirty(isDirty);
    session?.setDirty?.(isDirty);
    setProcessId(null);
    setSelected({ kind: 'overview' });
    setView('overview');
  };

  const openProject = async (): Promise<void> => {
    if (session === null || !confirmDiscard()) return;
    try {
      const opened = await session.openProject();
      if (opened !== null) { activate(opened, false); say(S.ws.opened(opened.name)); }
    } catch (e) {
      session.undoOpen?.();
      say(S.ws.openFailed(e instanceof Error ? e.message : String(e)), 'error');
    }
  };

  const newProject = (): void => {
    if (!confirmDiscard()) return;
    const xml = newModelXml();
    const bpmnId = /<(?:\w+:)?process\b[^>]*\bid="([^"]+)"/.exec(xml)?.[1] ?? 'Process_1';
    session?.forget?.();
    activate({
      version: 1,
      id: crypto.randomUUID(),
      name: S.ws.untitled,
      model: { id: bpmnId, name: 'model.bpmn', xml, revision: 0 },
      scenarios: {},
      scenarioRevisions: {},
      runs: [],
    }, true);
    setMode('build');
    setView('flow');
  };

  const openExample = (id: EjemploId): void => {
    if (!confirmDiscard()) return;
    session?.forget?.();
    activate(proyectoDeEjemplo(id), false);
  };

  const openBusinessExample = (id: BusinessExampleId): void => {
    if (!confirmDiscard()) return;
    session?.forget?.();
    try { activate(businessExample(id), false); } catch (e) { say(S.ws.openFailed(e instanceof Error ? e.message : String(e)), 'error'); }
  };

  const save = async (): Promise<void> => {
    if (session === null || doc === null) return;
    try {
      const saved = await session.saveProject(doc);
      if (saved === null) return;
      setDoc(saved);
      setDirty(false);
      session.setDirty?.(false);
      say(S.ws.saved(saved.name));
    } catch (e) {
      say(S.ws.saveFailed(e instanceof Error ? e.message : String(e)), 'error');
    }
  };

  const openAdvanced = (): void => {
    if (dirty && !window.confirm(S.ws.confirmAdvanced)) return;
    if (onOpenAdvanced !== undefined) onOpenAdvanced();
    else location.assign(advancedUrl(location.href));
  };

  const pickMode = (m: Mode): void => {
    setMode(m);
    if (!MODE_VIEWS[m].includes(view)) setView(MODE_VIEWS[m][0]!);
  };

  const openProcess = (id: string): void => {
    setProcessId(id);
    setSelected({ kind: 'process', id });
    setView(mode === 'simulate' ? 'simulation' : 'flow');
    setSidebarOpen(false);
  };

  const pick = (item: TreeItem): void => {
    setSelected(item);
    setSidebarOpen(false);
    switch (item.kind) {
      case 'overview': setView('overview'); break;
      case 'process': openProcess(item.id); break;
      case 'module': setView('overview'); break;
      case 'entity': setView('entities'); break;
      case 'state': setView('states'); break;
      case 'rule': setView('rules'); break;
      case 'issues': setView('validation'); break;
      case 'changes': setView('changes'); break;
    }
  };

  const onEdit = (xml: string): void => {
    if (doc === null || process === null) return;
    setDoc(withProcessXml(doc, process.id, xml));
    setDirty(true);
    session?.setDirty?.(true);
  };

  const focusId = selected !== null && 'id' in selected ? selected.id : null;
  const model = businessProject?.model ?? null;
  const tabs = MODE_VIEWS[mode];
  const context = project === null ? S.ws.assistant.noProject
    : S.ws.assistant.projectContext(project.name, project.processes.map((p) => p.name));

  const title = view === 'overview' ? S.ws.tree.overview
    : view === 'flow' && process !== null ? process.name : S.ws.views[view];

  return (
    <ViewKindContext.Provider value={kind}>
      <div className="ws" data-theme={theme} data-sidebar={sidebarOpen ? 'open' : undefined} data-assistant={assistantOpen ? 'open' : undefined}>
        <header className="ws-topbar">
          <div className="ws-topbar-start">
            {project !== null && (
              <button type="button" className="ws-icon-button ws-only-narrow" aria-label={S.ws.showTree} title={S.ws.showTree}
                aria-expanded={sidebarOpen} onClick={() => setSidebarOpen((v) => !v)}><Icon name="menu" /></button>
            )}
            <span className="ws-brand"><BrandMark /><span className="ws-brand-name">{S.ws.brand}</span></span>
            {project !== null && (
              <span className="ws-project" title={project.name}>
                <span className="ws-ellipsis">{project.name}</span>
                {dirty && <span className="ws-dirty" title={S.ws.unsaved}><span className="ws-visually-hidden">{S.ws.unsaved}</span></span>}
              </span>
            )}
          </div>

          {project !== null && (
            <div className="ws-topbar-center">
              <div className="ws-segmented" role="radiogroup" aria-label={S.ws.modeLabel}>
                {MODES.map((m) => (
                  <button key={m} type="button" role="radio" aria-checked={mode === m} className="ws-segment" onClick={() => pickMode(m)}>
                    {S.ws.modes[m]}
                  </button>
                ))}
              </div>
              <div className="ws-segmented ws-segmented-quiet" role="radiogroup" aria-label={S.ws.kindLabel}>
                {(['business', 'technical'] as const).map((k) => (
                  <button key={k} type="button" role="radio" aria-checked={kind === k} className="ws-segment"
                    onClick={() => { setKind(k); remember(KIND_KEY, k); }}>
                    {S.ws.kinds[k]}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="ws-topbar-end">
            <button type="button" className="ws-icon-button" aria-label={S.ws.openProject} title={S.ws.openProject}
              disabled={session === null} onClick={() => void openProject()}><Icon name="folder" /></button>
            {project !== null && (
              <button type="button" className="ws-icon-button" aria-label={S.ws.save} title={S.ws.save}
                disabled={session === null} onClick={() => void save()}><Icon name="save" /></button>
            )}
            <button type="button" className="ws-icon-button" aria-label={theme === 'dark' ? S.ws.lightTheme : S.ws.darkTheme}
              title={theme === 'dark' ? S.ws.lightTheme : S.ws.darkTheme}
              onClick={() => { const t = theme === 'dark' ? 'light' : 'dark'; setTheme(t); remember(THEME_KEY, t); }}>
              <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
            </button>
            <button type="button" className="ws-button ws-quiet ws-hide-narrow" onClick={openAdvanced} title={S.ws.advancedHint}>
              {S.ws.advanced}
            </button>
            <button type="button" className="ws-icon-button ws-only-narrow" onClick={openAdvanced} aria-label={S.ws.advanced} title={S.ws.advancedHint}>
              <Icon name="external" />
            </button>
            <button type="button" className="ws-icon-button" aria-label={assistantOpen ? S.ws.assistant.hide : S.ws.assistant.show}
              title={assistantOpen ? S.ws.assistant.hide : S.ws.assistant.show} aria-pressed={assistantOpen}
              onClick={() => setAssistantOpen((v) => !v)}><Icon name="chat" /></button>
          </div>
        </header>

        <div className="ws-body">
          {project !== null && (
            <>
              <div className="ws-scrim" aria-hidden="true" onClick={() => setSidebarOpen(false)} />
              <Sidebar project={project} model={model} issues={issues} selected={selected} onSelect={pick} />
            </>
          )}

          <main className="ws-main">
            {project === null
              ? <Welcome canOpen={session !== null} onOpen={() => void openProject()} onNew={newProject} onExample={openExample} onBusinessExample={openBusinessExample} />
              : (
                <>
                  <div className="ws-main-head">
                    <h1 className="ws-title" title={title}>{title}</h1>
                    <div className="ws-tabs" role="tablist" aria-label={S.ws.viewsLabel}>
                      {tabs.map((v) => (
                        <button key={v} type="button" role="tab" aria-selected={view === v} className="ws-tab" onClick={() => setView(v)}>
                          <Icon name={VIEW_ICONS[v]} />{S.ws.views[v]}
                        </button>
                      ))}
                    </div>
                  </div>
                  {loadError !== null && <p className="ws-alert" role="alert">{S.ws.modelFailed(loadError)}</p>}
                  <div className="ws-view" role="tabpanel" aria-label={title}>
                    {view === 'overview' && <OverviewView name={project.name} processes={project.processes} model={model} issues={issues} onOpenProcess={openProcess} />}
                    {view === 'flow' && (process === null
                      ? <EmptyState icon="flow" title={S.ws.flow.noProcess} />
                      : <FlowView key={process.id} process={process} processes={project.processes} editable={mode === 'build'}
                          onChange={onEdit} onOpenProcess={openProcess} />)}
                    {view === 'entities' && <EntitiesView model={model} focusId={focusId} />}
                    {view === 'states' && <StatesView model={model} focusId={focusId} />}
                    {view === 'rules' && <RulesView model={model} focusId={focusId} />}
                    {view === 'simulation' && <SimulationView engine={data.engine} business={businessProject} processes={project.processes}
                      onOpenAdvanced={openAdvanced} onOpenProcess={openProcess} />}
                    {view === 'validation' && <ValidationView issues={issues} processes={project.processes} engineAvailable={bounded !== null} bounded={bounded} model={model}
                      onShow={(pid) => { setMode((m) => (m === 'simulate' ? 'review' : m)); setProcessId(pid); setSelected({ kind: 'process', id: pid }); setView('flow'); }} />}
                    {view === 'changes' && <ChangesView />}
                  </div>
                </>
              )}
          </main>

          {assistantOpen && (
            <>
              <div className="ws-scrim ws-scrim-assistant" aria-hidden="true" onClick={() => setAssistantOpen(false)} />
              <AssistantPanel context={context} onClose={() => setAssistantOpen(false)} {...(fetchImpl === undefined ? {} : { fetchImpl })} />
            </>
          )}
        </div>

        {message !== null && (
          <div className="ws-toast" data-tone={message.tone} role={message.tone === 'error' ? 'alert' : 'status'}>
            <span>{message.text}</span>
            <button type="button" className="ws-icon-button" aria-label={S.ws.close} onClick={() => setMessage(null)}><Icon name="close" /></button>
          </div>
        )}
      </div>
    </ViewKindContext.Provider>
  );
}

function Welcome({ canOpen, onOpen, onNew, onExample, onBusinessExample }: {
  canOpen: boolean; onOpen: () => void; onNew: () => void; onExample: (id: EjemploId) => void; onBusinessExample: (id: BusinessExampleId) => void;
}): React.JSX.Element {
  const S = useStrings();
  return (
    <div className="ws-welcome">
      <h1 className="ws-page-title">{S.ws.welcome.title}</h1>
      <p className="ws-muted">{S.ws.welcome.text}</p>
      <div className="ws-row">
        <button type="button" className="ws-button ws-primary" onClick={onOpen} disabled={!canOpen}><Icon name="folder" />{S.ws.openProject}</button>
        <button type="button" className="ws-button" onClick={onNew}><Icon name="new" />{S.ws.newProject}</button>
      </div>
      <h2 className="ws-subtitle">{S.ws.welcome.businessExamples}</h2>
      <ul className="ws-example-list">
        {BUSINESS_EXAMPLES.map((id) => (
          <li key={id}>
            <button type="button" className="ws-row-button" onClick={() => onBusinessExample(id)}>
              <Icon name="module" />
              <span className="ws-example-text">
                <span className="ws-ellipsis">{S.ws.welcome.business[id].title}</span>
                <span className="ws-muted ws-small">{S.ws.welcome.business[id].hint}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <h2 className="ws-subtitle">{S.ws.welcome.examples}</h2>
      <ul className="ws-example-list">
        {EJEMPLOS.map((e) => (
          <li key={e.id}>
            <button type="button" className="ws-row-button" onClick={() => onExample(e.id)}>
              <Icon name="flow" />
              <span className="ws-example-text">
                <span className="ws-ellipsis">{S.bienvenida.ejemplos[e.id].titulo}</span>
                <span className="ws-muted ws-small">{S.bienvenida.ejemplos[e.id].pista}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
