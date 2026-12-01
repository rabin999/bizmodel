/**
 * Which view a web visit opens (#653): kept apart from `Visor.tsx` so `main.tsx` can decide without
 * loading the viewer and its stylesheet.
 *
 * `?visor` always; otherwise on a phone — the screen's short side under 600 CSS px, whatever the
 * orientation — unless `?editor`. 600 is Material's compact width: every phone is under it, the
 * smallest tablets (7" Android, iPad mini at 744) are not, and they reach the viewer from «View».
 */
export function abrirVisor(search: string, ladoCorto: number): boolean {
  const q = new URLSearchParams(search);
  return q.has('visor') || (!q.has('editor') && ladoCorto < 600);
}

