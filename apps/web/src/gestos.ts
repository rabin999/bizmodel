/**
 * Finger pan and pinch zoom for a bpmn-js canvas (#653). Shared by the phone viewer (`Visor.tsx`)
 * and the workspace shell's diagram (`workspace/views/Diagram.tsx`).
 */
import type Canvas from 'diagram-js/lib/core/Canvas';

export interface Punto { x: number; y: number }

/**
 * One step of a one- or two-finger gesture: the same fingers before and after a move, in
 * container pixels. The centroid's shift pans; the change of the first two fingers' spread zooms
 * around the new centroid.
 */
export function pasoGesto(antes: readonly Punto[], despues: readonly Punto[]): { dx: number; dy: number; factor: number; centro: Punto } {
  const centro = (ps: readonly Punto[]): Punto => ({ x: ps.reduce((s, p) => s + p.x, 0) / ps.length, y: ps.reduce((s, p) => s + p.y, 0) / ps.length });
  const abertura = (ps: readonly Punto[]): number => (ps.length < 2 ? 0 : Math.hypot(ps[0]!.x - ps[1]!.x, ps[0]!.y - ps[1]!.y));
  const a = centro(antes);
  const d = centro(despues);
  const sa = abertura(antes);
  return { dx: d.x - a.x, dy: d.y - a.y, factor: sa > 0 ? abertura(despues) / sa : 1, centro: d };
}

/**
 * diagram-js 15 has no touch module (MoveCanvas is mouse-only, ZoomScroll wheel-only): this is the
 * finger half. The mouse is left to diagram-js. Returns the unhook.
 */
export function engancharGestos(contenedor: HTMLElement, canvas: Canvas): () => void {
  const dedos = new Map<number, Punto>();
  const punto = (e: PointerEvent): Punto => {
    const r = contenedor.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const abajo = (e: PointerEvent): void => { if (e.pointerType !== 'mouse') dedos.set(e.pointerId, punto(e)); };
  const mueve = (e: PointerEvent): void => {
    if (!dedos.has(e.pointerId)) return;
    const antes = [...dedos.values()];
    dedos.set(e.pointerId, punto(e));
    const { dx, dy, factor, centro } = pasoGesto(antes, [...dedos.values()]);
    canvas.scroll({ dx, dy });
    // ZoomScroll's own limits.
    if (factor !== 1) canvas.zoom(Math.min(4, Math.max(0.2, canvas.zoom() * factor)), centro);
  };
  const arriba = (e: PointerEvent): void => { dedos.delete(e.pointerId); };
  const eventos = [['pointerdown', abajo], ['pointermove', mueve], ['pointerup', arriba], ['pointercancel', arriba]] as const;
  for (const [nombre, f] of eventos) contenedor.addEventListener(nombre, f, true);
  // The sheet opening or a rotation resizes the canvas: keep what was in its centre in its centre.
  let previo = contenedor.getBoundingClientRect();
  const tamano = new ResizeObserver(() => {
    const r = contenedor.getBoundingClientRect();
    canvas.resized();
    canvas.scroll({ dx: (r.width - previo.width) / 2, dy: (r.height - previo.height) / 2 });
    previo = r;
  });
  tamano.observe(contenedor);
  return () => { tamano.disconnect(); for (const [nombre, f] of eventos) contenedor.removeEventListener(nombre, f, true); };
}

