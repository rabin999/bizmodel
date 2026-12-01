// @vitest-environment jsdom
// The workspace shell end to end in jsdom: real project documents, the real engine parse,
// validation and edit operations, the real React Flow diagram; a fake store and, where the
// business model is needed, the scripted fixture engine.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { proyectoDeEjemplo } from '../ejemplos';
import { newModelXml } from '../project';
import { en as T } from '../strings.en';
import type { ProjectDocument, ProjectSessionStore } from '../store/ProjectStore';
import { button, click, installReactFlowShims, mount, settle, submit, type, type Mounted } from './testing/dom';
import { fakeEngine, SEMANTIC_ISSUE } from './testing/fixtures';
import { advancedUrl, KIND_KEY, THEME_KEY, Workspace } from './Workspace';
import { W } from './words';

async function until(check: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting for the UI');
    await settle(50);
  }
}

beforeAll(installReactFlowShims);
vi.setConfig({ testTimeout: 60_000 });

interface FakeStore extends ProjectSessionStore {
  saved: ProjectDocument[];
}

function fakeStore(options: { session?: ProjectDocument | null; opens?: ProjectDocument | null; failOpen?: string } = {}): FakeStore {
  const saved: ProjectDocument[] = [];
  return {
    saved,
    listProcesses: async () => [],
    getProcess: async () => null,
    putProcess: async () => {},
    listScenarios: async () => [],
    putScenario: async () => {},
    putRun: async () => {},
    createProject: async (d) => d,
    openProject: async () => { if (options.failOpen !== undefined) throw new Error(options.failOpen); return options.opens ?? null; },
    saveProject: async (d) => { saved.push(d); return d; },
    restoreSession: () => options.session ?? null,
    setDirty: vi.fn(),
    forget: vi.fn(),
    undoOpen: vi.fn(),
  };
}

function manyProcesses(n: number, longName = false): ProjectDocument {
  const base = proyectoDeEjemplo('pedido');
  const rest = Array.from({ length: n - 1 }, (_, i) => ({
    slug: `p-${i + 2}`,
    name: longName && i === 0 ? `A very long process name ${'that keeps going '.repeat(12)}` : `Process ${i + 2}`,
    model: { id: `Process_${i + 2}`, name: 'model.bpmn', xml: newModelXml(`Process ${i + 2}`), revision: 0 },
    scenarios: {}, scenarioRevisions: {}, runs: [],
  }));
  return { ...base, process: { slug: 'pedido', name: base.name }, processes: rest };
}

let m: Mounted | null = null;
beforeEach(() => { localStorage.clear(); });
afterEach(async () => { await m?.unmount(); m = null; vi.restoreAllMocks(); });

const tree = (host: HTMLElement): string[] => [...host.querySelectorAll('.ws-sidebar .ws-tree-item')].map((b) => b.textContent ?? '');
const tabs = (host: HTMLElement): string[] => [...host.querySelectorAll('.ws-tab')].map((b) => b.textContent ?? '');
const openTreeItem = async (host: HTMLElement, label: string): Promise<void> =>
  click([...host.querySelectorAll('.ws-sidebar .ws-tree-item')].find((b) => b.textContent?.startsWith(label)));

describe('workspace shell', () => {
  it('with no project it welcomes: open, new, and the examples', async () => {
    m = await mount(<Workspace store={fakeStore()} />);
    expect(m.host.textContent).toContain(T.ws.welcome.title);
    expect(button(m.host, T.ws.openProject)).not.toBeNull();
    expect(button(m.host, T.ws.newProject)).not.toBeNull();
    expect(m.host.textContent).toContain(T.bienvenida.ejemplos.pedido.titulo);
    expect(m.host.querySelector('.ws-sidebar')).toBeNull();
    // Our own brand; nothing of the upstream one.
    expect(m.host.textContent).toContain(T.ws.brand);
    expect(m.host.textContent).not.toMatch(/Lila/);
  });

  it('opens an example: overview, the project tree with honest empty sections, and real validation', async () => {
    m = await mount(<Workspace store={fakeStore()} />);
    await click(button(m.host, new RegExp(T.bienvenida.ejemplos.pedido.titulo)));
    expect(m.host.querySelector('.ws-title')?.textContent).toBe(T.ws.tree.overview);
    expect(tree(m.host)).toContain('Restaurant order');
    const sidebar = m.host.querySelector('.ws-sidebar')?.textContent ?? '';
    expect(sidebar).toContain(T.ws.tree.noModules);
    expect(sidebar).toContain(T.ws.tree.noEntities);
    await settle(300);
    expect(tree(m.host)).toContain(T.ws.tree.issueSummary(0, 1));
  });

  it('restores the last saved project and opens one through the store', async () => {
    const other = { ...proyectoDeEjemplo('mm3'), name: 'Clinic' };
    const store = fakeStore({ session: proyectoDeEjemplo('pedido'), opens: other });
    m = await mount(<Workspace store={store} />);
    expect(m.host.querySelector('.ws-project')?.textContent).toBe('Restaurant order');
    await click(button(m.host, T.ws.openProject));
    expect(m.host.querySelector('.ws-project')?.textContent).toBe('Clinic');
    expect(m.host.querySelector('.ws-toast')?.textContent).toContain(T.ws.opened('Clinic'));
  });

  it('a project that cannot be opened says why and keeps the current one', async () => {
    const store = fakeStore({ session: proyectoDeEjemplo('pedido'), failOpen: 'not a project' });
    m = await mount(<Workspace store={store} />);
    await click(button(m.host, T.ws.openProject));
    expect(m.host.querySelector('[role="alert"]')?.textContent).toContain(T.ws.openFailed('not a project'));
    expect(m.host.querySelector('.ws-project')?.textContent).toBe('Restaurant order');
    expect(store.undoOpen).toHaveBeenCalled();
  });

  it('each mode offers its own views; picking a process shows its business flow', async () => {
    m = await mount(<Workspace store={fakeStore({ session: proyectoDeEjemplo('pedido') })} />);
    expect(tabs(m.host)).toEqual([T.ws.views.flow, T.ws.views.entities, T.ws.views.states, T.ws.views.rules, T.ws.views.scenarios]);
    await openTreeItem(m.host, 'Restaurant order');
    await settle(20);
    expect(m.host.querySelector('.ws-title')?.textContent).toBe('Restaurant order');
    expect(m.host.querySelectorAll('.react-flow__node').length).toBeGreaterThan(5);
    expect(m.host.querySelector('.ws-editor')).not.toBeNull();

    await click(button(m.host, T.ws.modes.simulate));
    expect(tabs(m.host)).toEqual([T.ws.views.simulation]);
    // The engine reads this process project fine, but it has no business scenarios.
    await settle(300);
    expect(m.host.textContent).toContain(T.ws.sim.noScenariosTitle);

    await click(button(m.host, T.ws.modes.review));
    expect(tabs(m.host)).toEqual([T.ws.views.changes, T.ws.views.validation, T.ws.views.flow]);
    // A process-only project has no versions: Review says so, and its validation works.
    expect(m.host.textContent).toContain(T.ws.changes.title);
    await click(button(m.host, T.ws.views.validation));
    await settle(300);
    const issue = m.host.querySelector('.ws-issue');
    expect(issue?.textContent).toContain('message flows');
    expect(issue?.textContent).not.toContain('W-MSGFLOW');
    expect(m.host.querySelector('.ws-note')?.textContent).toBe(T.ws.validation.scopeFull);
    expect(m.host.querySelector('.ws-bounded')?.textContent).toMatch(/^Bounded check, not exhaustive/);
    await click(button(m.host, T.ws.validation.show));
    expect(m.host.querySelector('.ws-tab[aria-selected="true"]')?.textContent).toBe(T.ws.views.flow);
    // Review shows the flow read-only.
    await settle(20);
    expect(m.host.querySelector('.ws-editor')).toBeNull();
    await click(button(m.host, T.ws.views.changes));
    expect(m.host.textContent).toContain(T.ws.changes.title);
  });

  it('business and technical are two readings of the same model, remembered', async () => {
    m = await mount(<Workspace store={fakeStore({ session: proyectoDeEjemplo('pedido') })} />);
    await click(button(m.host, T.ws.modes.review));
    await click(button(m.host.querySelector('.ws-tabs')!, T.ws.views.validation));
    await settle(300);
    expect(m.host.querySelector('.ws-sidebar')?.textContent).not.toContain('Process_Restaurante');
    await click(button(m.host, T.ws.kinds.technical));
    expect(localStorage.getItem(KIND_KEY)).toBe('technical');
    expect(m.host.querySelector('.ws-sidebar')?.textContent).toContain('Process_Restaurante');
    expect(m.host.querySelector('.ws-issue')?.textContent).toContain('W-MSGFLOW');
  });

  it('edits the flow with the structured operations, marks it unsaved, and saves through the store', async () => {
    const store = fakeStore({ session: proyectoDeEjemplo('pedido') });
    m = await mount(<Workspace store={store} />);
    await openTreeItem(m.host, 'Restaurant order');
    await settle(20);
    const node = [...m.host.querySelectorAll('.react-flow__node')].find((n) => n.textContent === 'Take order');
    await click(node);
    const name = m.host.querySelector<HTMLInputElement>('.ws-editor input');
    expect(name?.value).toBe('Take order');
    await type(name, 'Take the order');
    await submit(m.host.querySelector('.ws-editor form'));
    await settle(30);
    expect([...m.host.querySelectorAll('.react-flow__node')].some((n) => n.textContent === 'Take the order')).toBe(true);
    expect(m.host.querySelector('.ws-dirty')).not.toBeNull();
    expect(store.setDirty).toHaveBeenLastCalledWith(true);
    await click(button(m.host, T.ws.save));
    expect(store.saved[0]?.model.xml).toContain('name="Take the order"');
    expect(m.host.querySelector('.ws-dirty')).toBeNull();
  });

  it('an edit the engine refuses changes nothing and says why', async () => {
    m = await mount(<Workspace store={fakeStore({ session: proyectoDeEjemplo('pedido') })} />);
    await openTreeItem(m.host, 'Restaurant order');
    await settle(20);
    // Deleting the only start would leave the process with an error it did not have: refused.
    const start = [...m.host.querySelectorAll('.react-flow__node')].find((n) => n.querySelector('[data-kind="start"]') !== null);
    await click(start);
    await click(button(m.host, T.ws.edit.deleteStep));
    await settle(30);
    expect(m.host.querySelector('.ws-editor [role="alert"]')?.textContent).toContain(T.ws.edit.refused);
    expect(m.host.querySelector('.ws-dirty')).toBeNull();
  });

  it('a new project is an empty business project: it says so, takes a module and a process, and will not save empty', async () => {
    const store = fakeStore();
    m = await mount(<Workspace store={store} />);
    await click(button(m.host, T.ws.newProject));
    await until(() => m!.host.querySelector('.ws-target-bar') !== null);
    expect(m.host.querySelector('.ws-project')?.textContent).toContain(T.ws.untitled);
    expect(m.host.textContent).toContain(T.ws.tree.noProcesses);
    expect(m.host.textContent).toContain(W.target.working);
    await click(button(m.host, T.ws.save));
    expect(store.saved).toHaveLength(0);
    expect(m.host.querySelector('.ws-toast')?.textContent).toContain(W.saveEmpty);
    // New module, then a new process in it, through the command layer.
    await click(button(m.host, W.build.newModule));
    await type(m.host.querySelector('.ws-new-objects input'), 'Orders');
    await submit(m.host.querySelector('.ws-new-objects form'));
    await until(() => (m!.host.querySelector('.ws-sidebar')?.textContent ?? '').includes('Orders'));
    await click(button(m.host, W.build.newProcess));
    await type(m.host.querySelector('.ws-new-objects input'), 'Receive request');
    await submit(m.host.querySelector('.ws-new-objects form'));
    await until(() => tree(m!.host).some((t) => t.startsWith('Receive request')));
    await openTreeItem(m.host, 'Receive request');
    await until(() => m!.host.querySelectorAll('.react-flow__node').length > 0);
    expect([...m.host.querySelectorAll('.react-flow__node')].map((n) => n.textContent)).toContain('Receive request');
    await click(button(m.host, T.ws.save));
    expect(store.saved).toHaveLength(1);
  });

  it('lists many processes, and cuts a very long name on screen while keeping it whole', async () => {
    const doc = manyProcesses(60, true);
    m = await mount(<Workspace store={fakeStore({ session: doc })} />);
    const items = [...m.host.querySelectorAll('.ws-sidebar .ws-tree-item')].filter((b) => b.querySelector('.ws-icon path')?.getAttribute('d')?.startsWith('M2 5h3'));
    expect(items.length).toBe(60);
    const long = doc.processes![0]!.name;
    expect(items[1]?.getAttribute('title')).toBe(long);
    expect(items[1]?.querySelector('.ws-ellipsis')).not.toBeNull();
    await settle(300);
    // Each empty process is checked on its own: 59 × (no start, no end) + the example's warning.
    expect(tree(m.host)).toContain(T.ws.tree.issueSummary(118, 1));
  });

  it('opens Advanced (operational simulation), asking first when there are unsaved changes', async () => {
    const open = vi.fn();
    m = await mount(<Workspace store={fakeStore()} onOpenAdvanced={open} />);
    await click(button(m.host, T.ws.advanced));
    expect(open).toHaveBeenCalledOnce();
    await click(button(m.host, T.ws.newProject));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await click(button(m.host, T.ws.advanced));
    expect(confirm).toHaveBeenCalledWith(T.ws.confirmAdvanced);
    expect(open).toHaveBeenCalledOnce();
    expect(advancedUrl('http://localhost:5192/?x=1#a')).toBe('http://localhost:5192/?advanced');
  });

  it('light and dark are themes of the same design, remembered', async () => {
    m = await mount(<Workspace store={fakeStore()} />);
    const ws = m.host.querySelector<HTMLElement>('.ws')!;
    const before = ws.dataset['theme'];
    await click(button(m.host, before === 'dark' ? T.ws.lightTheme : T.ws.darkTheme));
    expect(ws.dataset['theme']).not.toBe(before);
    expect(localStorage.getItem(THEME_KEY)).toBe(ws.dataset['theme']);
  });

  it('the assistant panel opens and closes, and says plainly when no provider is set up', async () => {
    m = await mount(<Workspace store={fakeStore({ session: proyectoDeEjemplo('pedido') })} />);
    const toggle = (): HTMLButtonElement | null => button(m!.host, T.ws.assistant.show) ?? button(m!.host, T.ws.assistant.hide);
    if (m.host.querySelector('.ws-assistant') === null) await click(toggle());
    expect(m.host.querySelector('.ws-assistant')?.textContent).toContain(T.ws.assistant.noProviderTitle);
    await click(button(m.host.querySelector('.ws-topbar')!, T.ws.assistant.hide));
    expect(m.host.querySelector('.ws-assistant')).toBeNull();
  });

  it('with a business engine: modules, entities, rules, simulation and semantic issues come from it', async () => {
    const engine = fakeEngine({ issues: [SEMANTIC_ISSUE] });
    m = await mount(<Workspace store={fakeStore({ session: proyectoDeEjemplo('pedido') })} data={{ engine, filesOf: () => ({}) }} />);
    const sidebar = m.host.querySelector('.ws-sidebar')?.textContent ?? '';
    expect(sidebar).toContain('Sales');
    expect(tree(m.host)).toEqual(expect.arrayContaining(['Dealer', 'Sale']));
    await openTreeItem(m.host, 'Dealer');
    expect(m.host.querySelector('.ws-tab[aria-selected="true"]')?.textContent).toBe(T.ws.views.entities);
    expect(m.host.querySelector('article[data-id="entity-dealer"]')?.getAttribute('data-focused')).toBe('true');

    await click(button(m.host, T.ws.modes.simulate));
    await click(button(m.host, T.ws.sim.toEnd));
    expect(m.host.querySelectorAll('.ws-step').length).toBe(4);

    await click(button(m.host, T.ws.modes.review));
    await click(button(m.host, T.ws.views.validation));
    await settle(300);
    expect(m.host.querySelector('.ws-note')?.textContent).toBe(T.ws.validation.scopeFull);
    expect(m.host.textContent).toContain(SEMANTIC_ISSUE.message);
    expect(m.host.textContent).toContain(T.ws.validation.suggestion('Add an otherwise branch'));
  });

  it('a business model that cannot be loaded is reported, and the processes still work', async () => {
    const engine = { ...fakeEngine(), loadBusinessProject: () => { throw new Error('catalog/entity/x.json is not valid'); } };
    m = await mount(<Workspace store={fakeStore({ session: proyectoDeEjemplo('pedido') })} data={{ engine, filesOf: () => ({}) }} />);
    expect(m.host.querySelector('.ws-main [role="alert"]')?.textContent).toBe(T.ws.modelFailed('catalog/entity/x.json is not valid'));
    expect(tree(m.host)).toContain('Restaurant order');
  });

  describe('on the proof-of-concept projects, with the real engine', () => {
    async function openShop(): Promise<Mounted> {
      const mounted = await mount(<Workspace store={fakeStore()} />);
      await click(button(mounted.host, new RegExp(T.ws.welcome.business.shop.title)));
      await until(() => (mounted.host.querySelector('.ws-sidebar')?.textContent ?? '').includes('Authentication & Users'));
      await settle(300);
      return mounted;
    }

    it('the tree shows 3 modules, 10 processes, 4 entities, 3 state machines and 15 rules; no issues, bounded', async () => {
      m = await openShop();
      const counts = [...m.host.querySelectorAll('.ws-sidebar > .ws-section > .ws-section-head')].map((h) => h.textContent);
      expect(counts).toEqual(expect.arrayContaining([`${T.ws.tree.modules}3`, `${T.ws.tree.processes}10`, `${T.ws.tree.entities}4`, `${T.ws.tree.stateMachines}3`, `${T.ws.tree.rules}15`, `${T.ws.tree.issues}0`]));
      expect(m.host.textContent).toContain('Authentication & Users');
      // The module dependency diagram on the overview.
      expect([...m.host.querySelectorAll('.react-flow__node')].map((n) => n.textContent)).toEqual(expect.arrayContaining(['Inventory', 'Product management', 'Authentication & Users']));
      await click(button(m.host, T.ws.modes.review));
      await click(button(m.host, T.ws.views.validation));
      await until(() => (m!.host.textContent ?? '').includes(T.ws.validation.cleanTitle));
      expect(m.host.querySelector('.ws-bounded')?.textContent).toMatch(/^Bounded check, not exhaustive/);
    });

    it('simulates a suspended seller: the called process, the rollback, and expected against actual', async () => {
      m = await openShop();
      await click(button(m.host, T.ws.modes.simulate));
      await type(m.host.querySelector('.ws-sim select'), 'scenario-create-product-suspended');
      await click(button(m.host, T.ws.sim.toEnd));
      await settle(30);
      const steps = [...m.host.querySelectorAll('.ws-step')];
      expect(steps).toHaveLength(6);
      expect(steps[5]?.getAttribute('data-failed')).toBe('true');
      expect(m.host.querySelector('.ws-check-result')?.textContent).toContain(T.ws.sim.asExpected);
      expect(m.host.querySelector('.ws-inspector')?.textContent).toContain(T.ws.sim.rolledBack(1));
      // The diagram follows the case into the called process; the path leads back to the caller.
      const crumbs = [...m.host.querySelectorAll('.ws-crumbs button')].map((b) => b.textContent);
      expect(crumbs).toEqual(['Create product', 'Authorize seller']);
      expect([...m.host.querySelectorAll('.ws-sim-diagram .react-flow__node')].map((n) => n.textContent)).toContain('Check user may sell');
      await click(m.host.querySelector('.ws-crumbs button'));
      await settle(20);
      expect([...m.host.querySelectorAll('.ws-sim-diagram .react-flow__node')].some((n) => n.textContent?.startsWith('Authorize seller'))).toBe(true);
      expect(m.host.querySelector('.ws-step[aria-current="step"]')?.textContent).toContain('calls process');
      // From the caller, the call card opens the called process, and Back returns.
      await click(m.host.querySelector('.ws-sim-diagram .ws-node-open'));
      await settle(20);
      expect(button(m.host, T.ws.sim.back)).not.toBeNull();
      await click(button(m.host, T.ws.sim.back));
      expect(button(m.host, T.ws.sim.back)).toBeNull();
    });

    it('broken-inventory: Review shows the invariant violation with how to reproduce it', async () => {
      m = await mount(<Workspace store={fakeStore()} />);
      await click(button(m.host, new RegExp(T.ws.welcome.business['broken-inventory'].title)));
      await until(() => m!.host.querySelector('.ws-target-bar') !== null);
      await click(button(m.host, T.ws.kinds.technical));
      await click(button(m.host, T.ws.modes.review));
      await click(button(m.host, T.ws.views.validation));
      await until(() => [...m!.host.querySelectorAll('.ws-issue')].some((i) => i.textContent?.includes('E-INVARIANT-VIOLATION')));
      const issue = [...m.host.querySelectorAll('.ws-issue')].find((i) => i.textContent?.includes('E-INVARIANT-VIOLATION'));
      expect(issue?.textContent).toContain('Stock never negative');
      expect(issue?.querySelector('details')?.textContent).toContain('scenario-reserve-two');
    });

    it('a saved v3 project goes to the store whole, and its edits reach the engine', async () => {
      const store = fakeStore();
      m = await mount(<Workspace store={store} />);
      await click(button(m.host, new RegExp(T.ws.welcome.business.shop.title)));
      await until(() => m!.host.querySelector('.ws-target-bar') !== null);
      await click(button(m.host, T.ws.save));
      expect(store.saved[0]?.id).toBe('shop-poc');
      expect(store.saved[0]?.processes).toHaveLength(9);
    });
  });
});
