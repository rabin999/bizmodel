/**
 * The read-only viewer for phones and tablets (#653). Not the editor on a small screen: a bpmn-js
 * `NavigatedViewer` (as in `MapasComparados.tsx`) over a project opened from the device's files or
 * the examples gallery, with finger pan and pinch zoom, a sheet with the tapped element's
 * simulation parameters, and the heat map and KPIs of the last run saved in the project.
 *
 * `main.tsx` mounts it instead of `App` (`abrirVisor`). It never writes: nothing opened here is
 * kept, so a reload shows the editor's last saved project again.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import NavigatedViewer from 'bpmn-js/lib/NavigatedViewer';
import type Modeler from 'bpmn-js/lib/Modeler';
import type Canvas from 'diagram-js/lib/core/Canvas';
import type { Point } from 'diagram-js/lib/util/Types';
import type ElementRegistry from 'diagram-js/lib/core/ElementRegistry';
import type Selection from 'diagram-js/lib/features/selection/Selection';
import { parseBpmn } from '@lila-modeler/engine/bpmn';
import { resolveExtends, type ResolvedScenario } from '@lila-modeler/engine/schema';
import { isCurrentRun, processesOf } from '@lila-modeler/engine/project';
import type { ProcessIR } from '@lila-modeler/engine';
import lila from '@lila-modeler/engine/bpmn/lila.moddle.json';
import { sincronizarOverlay } from './BottleneckOverlay';
import { colores } from './MapasComparados';
import { PanelResumen } from './PanelResumen';
import { nombreDeTipo } from './PropertiesPanel';
import { datosVistaRapida } from './vistaRapida';
import { EJEMPLOS, proyectoDeEjemplo, type EjemploId } from './ejemplos';
import { readLila, readProject } from './project';
import { finishStartup } from './startup';
import { engancharGestos } from './gestos';
import { storageKey } from './channel';
import { urlReporteActual } from './reportarProblema';
import { PREFERENCIAS, setLocale, useStrings, type Preferencia } from './i18n';
import type { ProjectDocument } from './store/ProjectStore';
import 'bpmn-js/dist/assets/diagram-js.css';
import 'bpmn-js/dist/assets/bpmn-js.css';
import './theme/tokens.css';
import './app.css';

export { abrirVisor } from './visorRuta';
export { pasoGesto, type Punto } from './gestos';

/** Set once the mobile notice was closed (button or Esc): it only shows on the first visit. */
export const AVISO_VISTO = storageKey('avisoMovil');

interface Elegido { id: string; nombre: string; tipo: string; documentacion: string }

export function Visor({ inicial }: { inicial: ProjectDocument | null }): React.JSX.Element {
  const S = useStrings();
  const caja = useRef<HTMLDivElement>(null);
  const archivo = useRef<HTMLInputElement>(null);
  const aviso = useRef<HTMLDialogElement>(null);
  const [visor, setVisor] = useState<NavigatedViewer | null>(null);
  const [doc, setDoc] = useState<ProjectDocument>(() => inicial ?? proyectoDeEjemplo('pedido'));
  const [indice, setIndice] = useState(0);
  const [ir, setIr] = useState<ProcessIR | null>(null);
  const [elegido, setElegido] = useState<Elegido | null>(null);
  const [calor, setCalor] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const procesos = useMemo(() => processesOf(doc), [doc]);
  const p = procesos[Math.min(indice, procesos.length - 1)]!;
  // The editor's rule (`corridaActual`): only a run of this revision; the newest of any scenario.
  const run = useMemo(() => [...p.runs].reverse().find((r) => isCurrentRun(r, p.model.revision, p.scenarioRevisions)), [p]);
  const escenario = useMemo((): Record<string, unknown> | null => {
    if (run !== undefined) return run.inputs.scenario as Record<string, unknown>;
    const primero = Object.keys(p.scenarios)[0];
    try { return primero === undefined ? null : resolveExtends(primero, (r) => p.scenarios[r] ?? {}); } catch { return null; }
  }, [p, run]);

  useEffect(() => {
    try {
      const guardado = localStorage.getItem(storageKey('idioma'));
      if (PREFERENCIAS.includes(guardado as Preferencia)) setLocale(guardado as Preferencia);
    } catch { /* Browser storage can be disabled. */ }
    const contenedor = caja.current!;
    const v = new NavigatedViewer({ container: contenedor, bpmnRenderer: colores(), moddleExtensions: { lila } });
    const soltar = engancharGestos(contenedor, v.get<Canvas>('canvas'));
    v.on('selection.changed', ({ newSelection }: { newSelection: { id: string; businessObject?: Record<string, unknown> }[] }) => {
      const e = newSelection[0];
      const bo = e?.businessObject;
      if (e === undefined || bo === undefined) { setElegido(null); return; }
      const docs = (bo['documentation'] as { text?: string }[] | undefined) ?? [];
      setElegido({ id: e.id, nombre: String(bo['name'] ?? ''), tipo: String(bo['$type']), documentacion: docs.map((d) => d.text ?? '').join('\n').trim() });
    });
    setVisor(v);
    finishStartup();
    // The first visit says what this is: the mobile version, limited, the full system is on a computer.
    let visto = false;
    try { visto = localStorage.getItem(AVISO_VISTO) !== null; } catch { /* Browser storage can be disabled. */ }
    if (!visto) aviso.current?.showModal?.();
    return () => { soltar(); v.destroy(); };
  }, []);

  useEffect(() => {
    if (visor === null) return undefined;
    let vivo = true;
    setIr(null); setElegido(null); setError(null);
    void Promise.all([visor.importXML(p.model.xml), parseBpmn(p.model.xml, { scenarios: Object.values(p.scenarios) })])
      .then(([, parsed]) => { if (!vivo) return; // `'auto'` centres it; diagram-js accepts it, its typings only list a point.
        visor.get<Canvas>('canvas').zoom('fit-viewport', 'auto' as unknown as Point); setIr(parsed.ir); })
      .catch((e: unknown) => { if (vivo) setError(e instanceof Error ? e.message : String(e)); });
    return () => { vivo = false; };
  }, [visor, p]);

  useEffect(() => {
    if (visor === null || ir === null) return;
    const tareas = Object.keys(ir.nodes).filter((id) => ir.nodes[id]!.type === 'task');
    sincronizarOverlay(visor as unknown as Modeler, run === undefined ? null
      : { result: run.result, scenario: run.inputs.scenario as unknown as ResolvedScenario, originalIds: ir.source.originalIds, calor: { tareas } }, calor);
  }, [visor, ir, run, calor]);

  function abrir(nuevo: ProjectDocument): void { setDoc(nuevo); setIndice(0); setCalor(false); }

  async function leerArchivo(f: File): Promise<void> {
    try {
      const b = new Uint8Array(await f.arrayBuffer());
      // By its bytes, not its name: sharing on a phone often renames a .lila to .zip or drops the extension.
      abrir(b[0] === 0x50 && b[1] === 0x4b ? readLila(b) : readProject(JSON.parse(new TextDecoder().decode(b))));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  const vista = elegido === null ? null : datosVistaRapida({ id: elegido.id, ir, escenario, resultado: run?.result ?? null, S });
  const seleccionar = (id: string): void => {
    const el = visor?.get<ElementRegistry>('elementRegistry').get(id);
    if (el) visor!.get<Selection>('selection').select(el);
  };

  return (
    <div className="visor">
      <dialog ref={aviso} className="visor-aviso" aria-labelledby="visor-aviso-titulo"
        onClose={() => { try { localStorage.setItem(AVISO_VISTO, '1'); } catch { /* shown again next time */ } }}>
        <h2 id="visor-aviso-titulo">{S.visor.avisoTitulo}</h2>
        <p>{S.visor.avisoTexto}</p>
        <form method="dialog"><button type="submit" className="boton">{S.visor.avisoOk}</button></form>
      </dialog>
      <div className="visor-barra">
        <button type="button" className="boton" onClick={() => archivo.current?.click()}>{S.bienvenida.abrirLila}</button>
        {/* No `accept`: iOS greys out an extension it does not know, and .lila is one. */}
        <input ref={archivo} type="file" hidden onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (f) void leerArchivo(f);
        }} />
        <select className="visor-ejemplos" aria-label={S.bienvenida.ejemplosTitulo} value=""
          onChange={(e) => { if (e.currentTarget.value) abrir(proyectoDeEjemplo(e.currentTarget.value as EjemploId)); }}>
          <option value="">{S.bienvenida.ejemplosTitulo}</option>
          {EJEMPLOS.map((ej) => <option key={ej.id} value={ej.id}>{S.bienvenida.ejemplos[ej.id].titulo}</option>)}
        </select>
        {procesos.length > 1 && (
          <select className="visor-procesos" aria-label={S.procesos.nombre} value={Math.min(indice, procesos.length - 1)}
            onChange={(e) => setIndice(Number(e.currentTarget.value))}>
            {procesos.map((pr, i) => <option key={pr.slug} value={i}>{pr.name}</option>)}
          </select>
        )}
        <label className="visor-calor" title={run === undefined ? S.app.sinResultados : undefined}>
          <input type="checkbox" checked={calor} disabled={run === undefined} onChange={(e) => setCalor(e.currentTarget.checked)} />
          {S.c5.resultados.mapaCalor}
        </label>
        <a className="boton" href="?editor">{S.visor.editor}</a>
        {/* #645: the same prefilled GitHub form as Settings and the editor's Help (#651). */}
        <a className="boton" href={urlReporteActual()} target="_blank" rel="noopener noreferrer">{S.app.reportarProblema}</a>
      </div>
      <div ref={caja} className="visor-lienzo" />
      {error !== null && <p className="visor-hoja error" role="alert">{error}</p>}
      {(elegido !== null || (calor && run !== undefined && ir !== null)) && (
        <section className="visor-hoja" aria-live="polite">
          {elegido !== null && (
            <>
              <button type="button" className="boton visor-cerrar" aria-label={S.app.cerrar}
                onClick={() => visor?.get<Selection>('selection').select(null)}>×</button>
              <h2>{elegido.nombre || S.propiedades.sinNombre}</h2>
              <p className="visor-tipo">{nombreDeTipo(elegido.tipo)}</p>
              {elegido.documentacion !== '' && <p className="visor-doc">{elegido.documentacion}</p>}
              {vista !== null && (
                <dl>
                  {vista.rutas !== undefined ? (
                    <><dt>{S.rutas.propiedadesTitulo}</dt><dd>{vista.rutas.resumen}</dd></>
                  ) : (
                    <>
                      <dt>{S.propiedades.vistaTiempo}</dt><dd>{vista.tiempo}</dd>
                      {vista.recurso !== null && <><dt>{S.propiedades.vistaRecurso}</dt><dd>{vista.recurso}</dd></>}
                      <dt>{S.propiedades.vistaEsperaMedia}</dt><dd>{vista.espera?.texto ?? S.propiedades.vistaSinCorrida}</dd>
                    </>
                  )}
                </dl>
              )}
            </>
          )}
          {calor && run !== undefined && ir !== null && (
            <PanelResumen ir={ir} result={run.result} scenario={run.inputs.scenario as unknown as ResolvedScenario}
              seleccion={elegido?.id ?? null} onSeleccionar={seleccionar} />
          )}
        </section>
      )}
    </div>
  );
}
