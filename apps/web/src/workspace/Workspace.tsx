/**
 * The workspace shell (ADR-0005, ADR-0009): the default experience. A top bar (project, Build /
 * Simulate / Review, Business / Technical, theme, open / save, Advanced), the project tree on the
 * left, the selected item's views in the centre, and the assistant on the right.
 *
 * Two kinds of project open here:
 * - a business project (version 3, with a model catalog): its files are the truth. The revision on
 *   screen (main model, a draft, an approved version) is an agent workspace over a backend — the
 *   collab repository in memory (local single-user mode, saved inside the project) or the
 *   collaboration server (team mode, with login and roles). Every change goes through the agent's
 *   one command layer; drafts stage changes, explained before they are applied.
 * - a process-only project (upstream versions 1 and 2): its BPMN is edited with the engine's
 *   structured edit operations, as before. The old editor stays reachable as Advanced.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { emptyProject, type Explanation } from '@bizmodel/agent';
import { projectStore } from '../project';
import { EJEMPLOS, proyectoDeEjemplo, type EjemploId } from '../ejemplos';
import { finishStartup } from '../startup';
import { storageKey } from '../channel';
import { PREFERENCIAS, setLocale, useLocale, useStrings, type Preferencia } from '../i18n';
import type { ProjectDocument, ProjectStore } from '../store/ProjectStore';
import { AssistantPanel, type AssistantContext } from './assistant/AssistantPanel';
import type { ChatProvider } from '@bizmodel/agent';
import { ExplainDialog, type ExplainChoice } from './changes/ExplainDialog';
import { TargetBar } from './changes/TargetBar';
import { MODE_VIEWS, MODES, VIEW_ICONS, ViewKindContext, EmptyState, type Mode, type ViewId, type ViewKind } from './common';
import {
  DEFAULT_DATA,
  engineReport,
  loadBusiness,
  processIssues,
  structuralIssues,
  toWorkspaceProject,
  withProcessXml,
  type BusinessProject,
  type Issue,
  type WorkspaceData,
} from './data';
import { BUSINESS_EXAMPLES, businessExample, type BusinessExampleId } from './data/examples';
import { BrandMark, Icon } from './Icon';
import { LocalBackend, ServerBackend, serverLogout, type ProjectBackend, type ProjectUser } from './model/backend';
import { docFromFiles, isBusinessDoc, processRefs, projectFilesOf, workspaceProjectOf } from './model/files';
import { messageOf, useTarget } from './model/useTarget';
import { ReviewWorkspace, type ReviewTab } from './review';
import { Sidebar, type TreeItem } from './Sidebar';
import { ServerPanel } from './ServerPanel';
import { ModelEditingContext, type ModelEditing } from './views/editing';
import { FlowView } from './views/FlowView';
import { EntitiesView, RulesView, ScenariosView, StatesView } from './views/ModelViews';
import { ChangesView, ModuleView, NewObjects, OverviewView, ValidationView } from './views/ReviewViews';
import { SimulationView } from './views/SimulationView';
import { W } from './words';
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
  /** Injected in tests: a scripted assistant provider. */
  readonly provider?: ChatProvider | null | undefined;
  /** Injected in tests: the collaboration server's base URL (the app uses the same origin). */
  readonly serverUrl?: string | undefined;
}

/** A business project open in the shell. */
interface Business {
  readonly backend: ProjectBackend;
  /** The document it was opened from or last saved as (local mode). */
  readonly doc: ProjectDocument | null;
  readonly name: string;
}

export function Workspace({ store, data = DEFAULT_DATA, onOpenAdvanced, fetchImpl, provider, serverUrl }: Props): React.JSX.Element {
  const S = useStrings();
  const locale = useLocale();
  const session = useMemo(() => projectStore(store), [store]);
  const restored = useMemo(() => session?.restoreSession?.() ?? null, [session]);
  const [doc, setDoc] = useState<ProjectDocument | null>(() => (restored !== null && !isBusinessDoc(restored) ? restored : null));
  const [biz, setBiz] = useState<Business | null>(() => (restored !== null && isBusinessDoc(restored) ? localBusiness(restored) : null));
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
  const [business, setBusiness] = useState<{ readonly key: unknown; readonly project: BusinessProject | null; readonly error: string | null } | null>(null);
  const [explaining, setExplaining] = useState<{ readonly e: Explanation; readonly resolve: (c: ExplainChoice) => void } | null>(null);
  const [simOn, setSimOn] = useState<'current' | 'approved'>('current');
  // The Review tab survives the reload that follows an action (validation finding: adding a comment jumped tabs).
  const [reviewTab, setReviewTab] = useState<ReviewTab>('compare');
  const [baselineBusiness, setBaselineBusiness] = useState<BusinessProject | null>(null);

  const tc = useTarget(biz?.backend ?? null);
  const ws = tc.ws;

  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey('idioma'));
      if (PREFERENCIAS.includes(saved as Preferencia)) setLocale(saved as Preferencia);
    } catch { /* storage disabled */ }
    finishStartup();
  }, []);

  useEffect(() => { document.documentElement.dataset['wsTheme'] = theme; }, [theme]);

  // Local mode: every change to the model or its history is unsaved until the project is saved.
  useEffect(() => {
    const b = biz?.backend;
    if (!(b instanceof LocalBackend)) return undefined;
    return b.onChange(() => { setDirty(true); session?.setDirty?.(true); });
  }, [biz, session]);

  // The files on screen: the business revision (with anything staged), or the process project's.
  const files = useMemo(() => (ws === null ? null : ws.view()), [ws, tc.rev]);
  const project = useMemo(() => {
    if (biz !== null) return files === null ? null : workspaceProjectOf(files, biz.name);
    return doc === null ? null : toWorkspaceProject(doc);
  }, [biz, files, doc]);
  const refs = useMemo(() => (files === null ? [] : processRefs(files)), [files]);
  const modelIdOf = (slug: string): string | undefined => refs.find((r) => r.slug === slug)?.id;

  // The business model is loaded by the engine from the files, again after each change.
  const loadKey = biz !== null ? files : doc;
  useEffect(() => {
    if (loadKey === null) { setBusiness(null); return undefined; }
    let alive = true;
    const timer = setTimeout(() => {
      const load = biz !== null
        ? (data.engine === null || files === null ? Promise.resolve(null) : Promise.resolve().then(() => data.engine!.loadBusinessProject(files)))
        : loadBusiness(doc!, data);
      load.then((loaded) => { if (alive) setBusiness({ key: loadKey, project: loaded, error: null }); })
        .catch((e: unknown) => { if (alive) setBusiness({ key: loadKey, project: null, error: messageOf(e) }); });
    }, business === null ? 0 : 150);
    return () => { alive = false; clearTimeout(timer); };
    // `business` only picks the delay of the first load.
  }, [loadKey, data]);
  const businessProject = business?.project ?? null;
  const loadError = business?.error ?? null;

  // The approved baseline of a draft, for replaying scenarios on approved behaviour.
  useEffect(() => {
    const base = ws?.baseline;
    if (base === undefined || data.engine === null || base.ref === ws?.ref) { setBaselineBusiness(null); setSimOn('current'); return undefined; }
    let alive = true;
    data.engine.loadBusinessProject(base.files).then((p) => { if (alive) setBaselineBusiness(p); }).catch(() => { if (alive) setBaselineBusiness(null); });
    return () => { alive = false; };
  }, [ws, ws?.baseline, data]);

  // The process on screen: the picked one, else the first.
  const process = project?.processes.find((p) => p.id === processId) ?? project?.processes[0] ?? null;

  // With a business model the engine's report covers everything (structural checks included);
  // without one (no engine, or the model could not be loaded), the upstream structural checks.
  useEffect(() => {
    if (project === null) { setIssues(null); setBounded(null); return undefined; }
    const usesEngine = biz !== null || (data.engine !== null && doc !== null && data.filesOf(doc) !== null);
    if (usesEngine && business?.key !== loadKey) return undefined; // the model of this revision is still loading
    let alive = true;
    const timer = setTimeout(() => {
      let report: ReturnType<typeof engineReport> = null;
      if (usesEngine && businessProject !== null) {
        try { report = engineReport(data.engine, businessProject); } catch { /* the structural checks still run */ }
      }
      const structural = biz !== null ? processIssues(project.processes, locale) : structuralIssues(doc!, locale);
      void structural.then((found) => {
        if (!alive) return;
        setIssues([...found, ...(report?.issues.filter((i) => i.source === 'semantic') ?? [])]);
        setBounded(report?.bounded ?? null);
      });
    }, 0);
    return () => { alive = false; clearTimeout(timer); };
  }, [project, locale, data, business, businessProject]);

  const say = (text: string, tone: 'info' | 'error' = 'info'): void => setMessage({ text, tone });

  const confirmDiscard = (): boolean => !dirty || window.confirm(S.ws.confirmDiscard);

  const reset = (isDirty: boolean): void => {
    setDirty(isDirty);
    session?.setDirty?.(isDirty);
    setProcessId(null);
    setSelected({ kind: 'overview' });
    setView('overview');
  };

  const activate = (next: ProjectDocument, isDirty: boolean): void => {
    if (isBusinessDoc(next)) { setDoc(null); setBiz(localBusiness(next)); }
    else { setBiz(null); setDoc(next); }
    reset(isDirty);
  };

  const openProject = async (): Promise<void> => {
    if (session === null || !confirmDiscard()) return;
    try {
      const opened = await session.openProject();
      if (opened !== null) { activate(opened, false); say(S.ws.opened(opened.name)); }
    } catch (e) {
      session.undoOpen?.();
      say(S.ws.openFailed(messageOf(e)), 'error');
    }
  };

  const newProject = (): void => {
    if (!confirmDiscard()) return;
    session?.forget?.();
    setDoc(null);
    setBiz({ backend: new LocalBackend('untitled', emptyProject(S.ws.untitled)), doc: null, name: S.ws.untitled });
    reset(true);
    setMode('build');
    setAssistantOpen(true);
  };

  const openExample = (id: EjemploId): void => {
    if (!confirmDiscard()) return;
    session?.forget?.();
    activate(proyectoDeEjemplo(id), false);
  };

  const openBusinessExample = (id: BusinessExampleId): void => {
    if (!confirmDiscard()) return;
    session?.forget?.();
    try { activate(businessExample(id), false); } catch (e) { say(S.ws.openFailed(messageOf(e)), 'error'); }
  };

  const openServerProject = (name: string, user: ProjectUser): void => {
    if (!confirmDiscard()) return;
    session?.forget?.();
    setDoc(null);
    setBiz({ backend: new ServerBackend(name, user, { ...(serverUrl === undefined ? {} : { baseUrl: serverUrl }), ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }) }), doc: null, name });
    reset(false);
    say(S.ws.opened(name));
  };

  const save = async (): Promise<void> => {
    if (session === null) return;
    try {
      let toSave: ProjectDocument;
      if (biz !== null) {
        if (!(biz.backend instanceof LocalBackend)) return;
        const all = biz.backend.snapshot();
        if (processRefs(all).length === 0) { say(W.saveEmpty, 'error'); return; }
        toSave = docFromFiles(all, biz.doc);
      } else {
        if (doc === null) return;
        toSave = doc;
      }
      const saved = await session.saveProject(toSave);
      if (saved === null) return;
      if (biz !== null) setBiz({ ...biz, doc: saved });
      else setDoc(saved);
      setDirty(false);
      session.setDirty?.(false);
      say(S.ws.saved(saved.name));
    } catch (e) {
      say(S.ws.saveFailed(messageOf(e)), 'error');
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
      case 'module': setView('module'); break;
      case 'entity': setView('entities'); break;
      case 'state': setView('states'); break;
      case 'rule': setView('rules'); break;
      case 'scenario': setView('scenarios'); break;
      case 'issues': setView('validation'); break;
      case 'changes': setMode('review'); setView('changes'); break;
      case 'target': void tc.open(item.id); break;
    }
  };

  /** Opens whatever an id names: a process (model id, slug, `process#step`), a module or a catalog object. */
  const navigate = useCallback((raw: string): void => {
    const id = raw.split('#')[0]!;
    const byModelId = refs.find((r) => r.id === id || r.slug === id);
    if (byModelId !== undefined) { openProcess(byModelId.slug); return; }
    if (id.startsWith('process-binding-') && files !== null) {
      const ref = refs.find((r) => id === `process-binding-${r.slug}`);
      if (ref !== undefined) { openProcess(ref.slug); return; }
    }
    const kinds: [string, TreeItem['kind'], ViewId][] = [['module-', 'module', 'module'], ['entity-', 'entity', 'entities'], ['state-machine-', 'state', 'states'], ['rule-', 'rule', 'rules'], ['scenario-', 'scenario', 'scenarios']];
    for (const [prefix, k, v] of kinds) {
      if (id.startsWith(prefix)) {
        setSelected({ kind: k, id } as TreeItem);
        setView(v);
        if (mode === 'simulate' || (mode === 'review' && v !== 'flow')) setMode('build');
        setSidebarOpen(false);
        return;
      }
    }
  }, [refs, files, mode]);

  const onEdit = (xml: string): void => {
    if (doc === null || process === null) return;
    setDoc(withProcessXml(doc, process.id, xml));
    setDirty(true);
    session?.setDirty?.(true);
  };

  /** The explanation dialog; resolves with the person's choice. */
  const askToApply = useCallback((e: Explanation): Promise<ExplainChoice> => new Promise((resolve) => {
    setExplaining({ e, resolve: (c) => { setExplaining(null); resolve(c); } });
  }), []);

  const confirmForAgent = useCallback(async (e: Explanation): Promise<boolean> => {
    const c = await askToApply(e);
    if (c === 'discard') { ws?.discard(); tc.touch(); }
    return c === 'apply';
  }, [askToApply, ws, tc.touch]);

  const reviewAndApply = async (): Promise<void> => {
    if (ws === null) return;
    try {
      const e = await ws.explain();
      const c = await askToApply(e);
      if (c === 'apply') {
        const r = await ws.apply(async () => true);
        say(W.staged.applied(r.files.length));
      } else if (c === 'discard') {
        say(W.staged.discarded(ws.discard().discarded));
      }
    } catch (e) {
      say(messageOf(e), 'error');
    }
    tc.touch();
  };

  const role = biz?.backend.user.role ?? 'owner';
  const canEditRole = role !== 'reviewer';
  const editing = useMemo((): ModelEditing | null => (biz === null ? null : {
    ws,
    canEdit: mode === 'build' && canEditRole && ws !== null && ws.kind !== 'readonly',
    command: tc.command,
    navigate,
    rev: tc.rev,
  }), [biz, ws, mode, canEditRole, tc.command, navigate, tc.rev]);

  const focusId = selected !== null && 'id' in selected ? selected.id : null;
  const model = businessProject?.model ?? null;
  const tabs = MODE_VIEWS[mode];
  const selectedModule = selected?.kind === 'module' ? model?.modules.find((m) => m.id === selected.id) ?? null : null;

  const assistantContext = useMemo((): AssistantContext => {
    if (selected === null || !('id' in selected) || selected.kind === 'target') return { selection: {}, label: null, objectId: null };
    if (selected.kind === 'process') {
      const ref = refs.find((r) => r.slug === selected.id);
      return ref === undefined ? { selection: {}, label: null, objectId: null } : { selection: { process: ref.id }, label: ref.name, objectId: null };
    }
    if (selected.kind === 'module') return { selection: { module: selected.id }, label: model?.modules.find((m) => m.id === selected.id)?.name ?? selected.id, objectId: null };
    const all = model === null ? [] : [...model.entities, ...model.rules, ...model.stateMachines, ...model.scenarios];
    const name = all.find((o) => o.id === selected.id)?.name ?? selected.id;
    return { selection: {}, label: name, objectId: selected.id };
  }, [selected, refs, model]);

  const targetLabel = ws === null ? '' : ws.ref === 'main' ? W.target.main : tc.list?.drafts.find((d) => d.ref === ws.ref)?.title ?? ws.ref;

  const title = view === 'overview' ? S.ws.tree.overview
    : view === 'module' && selectedModule !== null ? selectedModule.name
    : view === 'flow' && process !== null ? process.name : S.ws.views[view];

  const serverUser = biz?.backend.mode === 'server' ? biz.backend.user : null;

  return (
    <ViewKindContext.Provider value={kind}>
      <ModelEditingContext.Provider value={editing}>
        <div className="ws" data-theme={theme} data-sidebar={sidebarOpen ? 'open' : undefined} data-assistant={assistantOpen ? 'open' : undefined}>
          <a className="ws-skip" href="#ws-main">{W.skip}</a>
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
              {serverUser !== null && (
                <span className="ws-user" title={W.login.signedIn(serverUser.name, W.login.roles[serverUser.role] ?? serverUser.role)}>
                  <Icon name="user" /><span className="ws-ellipsis ws-hide-narrow">{serverUser.name}</span>
                  <span className="ws-tag">{W.login.roles[serverUser.role] ?? serverUser.role}</span>
                  <button type="button" className="ws-text-button" onClick={() => { void serverLogout(fetchImpl, serverUrl); setBiz(null); reset(false); }}>{W.login.signOut}</button>
                </span>
              )}
              <button type="button" className="ws-icon-button" aria-label={S.ws.openProject} title={S.ws.openProject}
                disabled={session === null} onClick={() => void openProject()}><Icon name="folder" /></button>
              {project !== null && biz?.backend.mode !== 'server' && (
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
                <Sidebar project={project} model={model} issues={issues} selected={selected} onSelect={pick}
                  versions={biz === null ? undefined : tc.list} target={tc.target} />
              </>
            )}

            <main className="ws-main" id="ws-main" tabIndex={-1}>
              {project === null
                ? (biz !== null && tc.error !== null
                  ? <p className="ws-alert" role="alert">{W.target.failed(tc.error)}</p>
                  : biz !== null
                    ? <p className="ws-loading" role="status">{W.target.loading}</p>
                    : <Welcome canOpen={session !== null} onOpen={() => void openProject()} onNew={newProject} onExample={openExample} onBusinessExample={openBusinessExample}
                        server={<ServerPanel fetchImpl={fetchImpl} baseUrl={serverUrl} onOpen={openServerProject} />} />)
                : (
                  <>
                    {biz !== null && (
                      <TargetBar list={tc.list} ws={ws} target={tc.target} loading={tc.loading} canEdit={canEditRole}
                        onOpen={(ref) => void tc.open(ref)}
                        onStartDraft={async (t) => { try { await tc.startDraft(t); setMode('build'); } catch (e) { say(messageOf(e), 'error'); } }}
                        onBackToDraft={async () => { try { await biz.backend.review.setStatus(tc.target, 'draft'); await tc.refresh(); } catch (e) { say(messageOf(e), 'error'); } }}
                        onReview={reviewAndApply}
                        onDiscard={() => { if (ws !== null) { say(W.staged.discarded(ws.discard().discarded)); tc.touch(); } }} />
                    )}
                    {biz !== null && tc.error !== null && <p className="ws-alert" role="alert">{W.target.failed(tc.error)}</p>}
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
                      {view === 'overview' && (
                        <>
                          {editing?.canEdit === true && <NewObjects model={model} />}
                          <OverviewView name={project.name} processes={project.processes} model={model} issues={issues} onOpenProcess={openProcess} onOpenModule={(id) => navigate(id)} />
                        </>
                      )}
                      {view === 'module' && <ModuleView module={selectedModule} model={model} processes={project.processes} onNavigate={navigate} onOpenProcess={openProcess} />}
                      {view === 'flow' && (process === null
                        ? <EmptyState icon="flow" title={S.ws.flow.noProcess} />
                        : <FlowView key={process.id} process={process} processes={project.processes}
                            editable={mode === 'build' && (biz === null || editing?.canEdit === true)}
                            onChange={onEdit} onOpenProcess={openProcess}
                            modelProcessId={biz === null ? undefined : modelIdOf(process.id)} />)}
                      {view === 'entities' && <EntitiesView model={model} focusId={focusId} />}
                      {view === 'states' && <StatesView model={model} focusId={focusId} />}
                      {view === 'rules' && <RulesView model={model} focusId={focusId} />}
                      {view === 'scenarios' && <ScenariosView model={model} focusId={focusId} processes={refs} />}
                      {view === 'simulation' && (
                        <>
                          {baselineBusiness !== null && ws?.baseline !== undefined && (
                            <div className="ws-row ws-sim-on" role="radiogroup" aria-label={W.explore.runOn}>
                              <span className="ws-muted ws-small">{W.explore.runOn}</span>
                              <div className="ws-segmented ws-segmented-quiet">
                                <button type="button" role="radio" className="ws-segment" aria-checked={simOn === 'current'} onClick={() => setSimOn('current')}>{W.explore.current(targetLabel)}</button>
                                <button type="button" role="radio" className="ws-segment" aria-checked={simOn === 'approved'} onClick={() => setSimOn('approved')}>{W.explore.approved(ws.baseline.ref)}</button>
                              </div>
                              {simOn === 'approved' && <span className="ws-note ws-small">{W.explore.approvedNote(ws.baseline.ref)}</span>}
                            </div>
                          )}
                          {simOn === 'approved' && baselineBusiness !== null && ws?.baseline !== undefined
                            ? <SimulationView key="approved" engine={data.engine} business={baselineBusiness} processes={workspaceProjectOf(ws.baseline.files, project.name).processes}
                                onOpenAdvanced={openAdvanced} onOpenProcess={openProcess} />
                            : <SimulationView key="current" engine={data.engine} business={businessProject} processes={project.processes}
                                onOpenAdvanced={openAdvanced} onOpenProcess={openProcess} />}
                        </>
                      )}
                      {view === 'validation' && <ValidationView issues={issues} processes={project.processes} engineAvailable={bounded !== null} bounded={bounded} model={model}
                        onShow={(pid) => { setMode((m) => (m === 'simulate' ? 'review' : m)); setProcessId(pid); setSelected({ kind: 'process', id: pid }); setView('flow'); }} />}
                      {view === 'changes' && (biz === null
                        ? <ChangesView />
                        : <ReviewWorkspace key={`${biz.backend.project}:${tc.target}:${tc.rev}`} api={biz.backend.review} role={role} initialTarget={tc.target}
                            tab={reviewTab} onTab={setReviewTab}
                            onTarget={(ref) => void tc.open(ref)} onChanged={(next) => void tc.refresh(next)} />)}
                    </div>
                  </>
                )}
            </main>

            {assistantOpen && (
              <>
                <div className="ws-scrim ws-scrim-assistant" aria-hidden="true" onClick={() => setAssistantOpen(false)} />
                <AssistantPanel ws={ws} targetLabel={targetLabel} context={assistantContext} onClose={() => setAssistantOpen(false)}
                  onChanged={tc.touch} confirm={confirmForAgent} onNavigate={navigate}
                  {...(fetchImpl === undefined ? {} : { fetchImpl })} {...(provider === undefined ? {} : { provider })} />
              </>
            )}
          </div>

          {explaining !== null && <ExplainDialog explanation={explaining.e} onChoose={explaining.resolve} />}

          {message !== null && (
            <div className="ws-toast" data-tone={message.tone} role={message.tone === 'error' ? 'alert' : 'status'}>
              <span>{message.text}</span>
              <button type="button" className="ws-icon-button" aria-label={S.ws.close} onClick={() => setMessage(null)}><Icon name="close" /></button>
            </div>
          )}
        </div>
      </ModelEditingContext.Provider>
    </ViewKindContext.Provider>
  );
}

/** A business project document opened in local single-user mode. */
function localBusiness(doc: ProjectDocument): Business {
  return { backend: new LocalBackend(doc.id, projectFilesOf(doc)), doc, name: doc.name };
}

function Welcome({ canOpen, onOpen, onNew, onExample, onBusinessExample, server }: {
  canOpen: boolean; onOpen: () => void; onNew: () => void; onExample: (id: EjemploId) => void; onBusinessExample: (id: BusinessExampleId) => void; server: React.ReactNode;
}): React.JSX.Element {
  const S = useStrings();
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div className="ws-welcome" ref={ref}>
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
      {server}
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
      <p className="ws-credits">{W.credits}</p>
    </div>
  );
}
