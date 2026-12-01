// @vitest-environment jsdom
/**
 * Aceptación de LILA-114: editar `accent.primary` se ve al instante, exportar e importar reproduce
 * el tema exacto y un JSON inválido se rechaza con mensaje y sin tocar nada.
 *
 * `applyTheme` es el de verdad (no un mock): lo que se comprueba es la variable CSS del `:root`,
 * que es lo que pinta la app entera y por tanto la vista previa del ticket. El banco de pruebas
 * repite el cableado mínimo de `App.tsx` —aplicar el tema seleccionado y guardar la lista— porque
 * el componente no aplica ni persiste nada por sí solo, a propósito.
 */
import { readFileSync } from 'node:fs';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyTheme, type Theme } from '../theme/applyTheme';
import { esDelUsuario, temaDe, type TemaGuardado } from '../theme/temas';
import { temaPorDefecto } from '../theme/temaPorDefecto';
import { Apariencia, type Ranuras } from './Apariencia';
import { setLocale } from '../i18n';

// This suite pins the Spanish translation. English is the app's base language since
// LILA-210, so the locale is set here instead of depending on the machine's.
setLocale('es');

/**
 * Temas integrados de mentira. Un tema puede ser parcial (`docs/THEMES.md`), así que con cinco
 * tokens —uno de cada tipo de control— se prueba lo mismo que con los 40 y el JSON exportado cabe
 * en un `toEqual` legible.
 */
const EVA: Theme = {
  name: 'Eva-01',
  tokens: {
    'accent.primary': '#9EF01A',
    'bg.base': '#12101A',
    shadow: '#00000099',
    'font.ui': 'Archivo, Inter, system-ui, sans-serif',
    'font.size.base': '13px',
  },
};
const PAPEL: Theme = { name: 'Papel', tokens: { 'accent.primary': '#EC3013', 'bg.base': '#F3F2F2' } };
/**
 * Fake stand-in for `theme/themes/lila-light.json` (#422): jsdom has no `matchMedia`, so
 * `temaPorDefecto()` falls back to `'lila-light'` when the active user theme is deleted. Its
 * `accent.primary` is the real theme's, so the assertion below is the same one a real
 * `App.tsx`/`fetch('./lila-light.json')` mount would show.
 */
const LILA_LIGHT: Theme = { name: 'Lila Light', tokens: { 'accent.primary': '#7028F0', 'bg.base': '#FAF8EE' } };
const INTEGRADOS: Record<string, Theme> = { 'eva-01': EVA, papel: PAPEL, 'lila-light': LILA_LIGHT };

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
/** Lo último que el componente mandó guardar: lo que en la app va a `estado.json`/`localStorage`. */
let guardado: readonly TemaGuardado[] = [];
/**
 * The raw `seleccion` `onTemas` last received, mirroring what `App.tsx`'s `seleccionarTema` would
 * persist via `recordar({ tema })` (QA of #432, S1) — as opposed to the RESOLVED id it applies and
 * shows in the selector. Delete passes `''` ("no theme saved"); everything else passes a concrete
 * id, which is what this bench used to conflate with what gets displayed.
 */
let temaGuardado: string | undefined;

/** El cableado de `App.tsx`, en pequeño: aplica lo seleccionado y guarda la lista. */
function Banco(): React.JSX.Element {
  const [temaId, setTemaId] = useState('eva-01');
  const [tema, setTema] = useState<Theme>(EVA);
  const [temas, setTemas] = useState<readonly TemaGuardado[]>([]);
  // #472: the toggle and the two slots are plain state here; `App.tsx` owns what they do.
  const [seguir, setSeguir] = useState(true);
  const [ranuras, setRanuras] = useState<Ranuras>({ claro: 'lila-light', oscuro: 'lila-dark' });
  function seleccionar(id: string, lista: readonly TemaGuardado[]): void {
    // '' ("no theme saved", #422 QA S1) resolves to the system rule for applying/displaying, same
    // as `App.tsx`'s `seleccionarTema`; what gets tracked as "saved" (`temaGuardado`, below) stays
    // the original, unresolved `id`.
    const idAplicado = id === '' ? temaPorDefecto() : id;
    const t = esDelUsuario(idAplicado) ? temaDe(idAplicado, lista)?.tema : INTEGRADOS[idAplicado];
    if (t === undefined) return;
    applyTheme(t as Theme);
    setTema(t as Theme);
    setTemaId(idAplicado);
    temaGuardado = id;
  }
  return (
    <Apariencia
      temaId={temaId}
      tema={tema}
      temas={temas}
      onTemas={(lista, seleccion = temaId) => { guardado = lista; setTemas(lista); seleccionar(seleccion, lista); }}
      onSeleccionar={(id) => seleccionar(id, temas)}
      seguir={seguir}
      onSeguir={setSeguir}
      ranuras={ranuras}
      onRanura={(esquema, id) => setRanuras((r) => ({ ...r, [esquema]: id }))}
    />
  );
}

const variable = (nombre: string): string => document.documentElement.style.getPropertyValue(nombre);
const porEtiqueta = (etiqueta: string): HTMLInputElement =>
  container.querySelector<HTMLInputElement>(`[aria-label="${etiqueta}"]`)!;
const selectTema = (): HTMLSelectElement => container.querySelector<HTMLSelectElement>('select')!;
function boton(texto: string): HTMLButtonElement {
  const b = [...container.querySelectorAll('button')].find((x) => x.textContent === texto);
  expect(b, texto).toBeDefined();
  return b!;
}
/** El setter nativo + el evento `input` es lo que React traduce a `onChange`. */
function teclear(campo: HTMLInputElement, texto: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(campo, texto);
    campo.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
/** Sacar el foco del campo: React traduce el `focusout` nativo en `onBlur`. */
function salir(campo: HTMLElement): void {
  act(() => { campo.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
}
/** Empuja un archivo por el `<input type="file">`, que jsdom no deja rellenar de otra manera. */
async function importar(contenido: string): Promise<void> {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File([contenido], 'tema.json')] });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
}

beforeEach(async () => {
  guardado = [];
  temaGuardado = undefined;
  document.documentElement.removeAttribute('style');
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<Banco />));
  applyTheme(EVA);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await act(async () => root.unmount());
  container.remove();
  document.documentElement.removeAttribute('style');
  vi.restoreAllMocks();
});

it('editar el acento se aplica al instante y cae sobre una copia del tema integrado', () => {
  teclear(porEtiqueta('Hex de accent.primary'), '#123456');
  expect(variable('--accent-primary')).toBe('#123456');
  // El integrado no se toca: la edición nació como copia suya, que es la que queda seleccionada.
  expect(guardado).toHaveLength(1);
  expect(guardado[0]!.tema.name).toBe('Eva-01 (copia)');
  expect(guardado[0]!.origen['accent.primary']).toBe('#9EF01A');
  expect(selectTema().value).toBe(guardado[0]!.id);
  // Y sigue editándose la misma copia, no una nueva por tecla.
  teclear(porEtiqueta('Hex de accent.primary'), '#654321');
  expect(guardado).toHaveLength(1);
  expect(variable('--accent-primary')).toBe('#654321');
});

it('elegir otro tema integrado lo aplica sin crear nada', () => {
  act(() => {
    const select = selectTema();
    select.value = 'papel';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(variable('--accent-primary')).toBe(PAPEL.tokens['accent.primary']);
  expect(guardado).toEqual([]);
});

it('el selector de color respeta el alfa que el token ya tenía', () => {
  teclear(porEtiqueta('Color de shadow'), '#112233');
  expect(guardado[0]!.tema.tokens.shadow).toBe('#11223399');
});

it('exportar e importar reproduce el tema exacto', async () => {
  // jsdom no trae `createObjectURL` ni descarga nada: se sustituyen para quedarse con el Blob, que
  // es lo que el navegador guardaría en el archivo.
  const blobs: Blob[] = [];
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: (b: Blob) => { blobs.push(b); return 'blob:tema'; },
    revokeObjectURL: () => {},
  }));
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

  await act(async () => boton('Exportar').click());
  const exportado = await blobs[0]!.text();
  expect(JSON.parse(exportado)).toEqual({ name: EVA.name, tokens: EVA.tokens });

  await importar(exportado);
  expect(guardado).toHaveLength(1);
  expect(selectTema().value).toBe(guardado[0]!.id);
  // El tema importado vuelve a salir idéntico: la ida y vuelta no pierde ni añade nada.
  await act(async () => boton('Exportar').click());
  expect(JSON.parse(await blobs[1]!.text())).toEqual(JSON.parse(exportado));
});

it('exportar e importar reproduce byte a byte un tema del usuario editado', async () => {
  // La ida y vuelta del ticket es la del tema que la persona acaba de tocar, no la del integrado:
  // un token de cada control (hex, selector de color con alfa, número, familia) y el nombre.
  const blobs: Blob[] = [];
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: (b: Blob) => { blobs.push(b); return 'blob:tema'; },
    revokeObjectURL: () => {},
  }));
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

  teclear(porEtiqueta('Hex de accent.primary'), '#00FFAA');
  teclear(porEtiqueta('Color de shadow'), '#112233');
  teclear(porEtiqueta('Tamaño base (px)'), '19');
  act(() => {
    const familia = container.querySelector<HTMLSelectElement>('.token select')!;
    familia.value = 'system-ui, sans-serif';
    familia.dispatchEvent(new Event('change', { bubbles: true }));
  });
  teclear(container.querySelector<HTMLInputElement>('.campo input[type="text"]')!, 'Mi tema');

  await act(async () => boton('Exportar').click());
  const exportado = await blobs[0]!.text();
  expect(JSON.parse(exportado)).toEqual({
    name: 'Mi tema',
    tokens: { ...EVA.tokens, 'accent.primary': '#00FFAA', shadow: '#11223399', 'font.size.base': '19px', 'font.ui': 'system-ui, sans-serif' },
  });
  // Byte a byte, no solo `toEqual`: mismo orden de claves y mismo formato, así que el archivo que
  // el usuario vuelve a exportar es idéntico al que importó.
  await importar(exportado);
  await act(async () => boton('Exportar').click());
  expect(await blobs[1]!.text()).toBe(exportado);
});

it('en el escritorio exportar va por el diálogo de guardar de la app, no por una descarga (#564)', async () => {
  const exportar = vi.fn(async () => '/Users/x/eva-01.json');
  vi.stubGlobal('lila', { exportar });
  const crear = vi.fn(() => 'blob:tema');
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: crear, revokeObjectURL: () => {} }));

  await act(async () => boton('Exportar').click());
  expect(exportar).toHaveBeenCalledOnce();
  const [{ nombre, tipo, datos }] = exportar.mock.calls[0] as unknown as [{ nombre: string; tipo: string; datos: string }];
  expect([nombre, tipo]).toEqual(['eva-01', 'json']);
  expect(JSON.parse(datos)).toEqual({ name: EVA.name, tokens: EVA.tokens });
  expect(crear).not.toHaveBeenCalled();
});

it('un JSON inválido se rechaza con mensaje y sin aplicar nada', async () => {
  const antes = variable('--accent-primary');
  await importar('{ "name": "Malo", "tokens": { "accent.primary": "azul" } }');
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('"accent.primary"');
  expect(guardado).toEqual([]);
  expect(variable('--accent-primary')).toBe(antes);

  await importar('{ "name": "Malo", "tokens": { "acento": "#FFFFFF" } }');
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('"acento"');
  await importar('no soy json');
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('JSON válido');
  expect(guardado).toEqual([]);
  expect(variable('--accent-primary')).toBe(antes);
});

it.each([
  // Un array es JSON válido y no es un tema; `{ name }` sin `tokens`, tampoco.
  ['[]', 'no es un tema'],
  ['{ "name": "X" }', 'no es un tema'],
  ['{ "tokens": {} }', 'no tiene nombre'],
  // El nombre vacío deja el tema sin rótulo en la lista: se rechaza en la puerta.
  ['{ "name": "", "tokens": {} }', 'no tiene nombre'],
  ['{ "name": "   ", "tokens": {} }', 'no tiene nombre'],
  // Colores que CSS ignoraría en silencio dejando la app a medio pintar.
  ['{ "name": "X", "tokens": { "accent.primary": "#GGGGGG" } }', 'no es un hex'],
  ['{ "name": "X", "tokens": { "accent.primary": "rgb(1,2,3)" } }', 'no es un hex'],
  ['{ "name": "X", "tokens": { "accent.primary": 16711680 } }', 'no tiene un valor de texto'],
  ['{ "name": "X", "tokens": { "density": "enorme" } }', 'La densidad'],
  // `__proto__` es una clave propia al salir de `JSON.parse`: se cae por no ser un token, y de
  // paso queda fijado que no llega a escribirse en ningún objeto.
  ['{ "name": "X", "tokens": { "__proto__": "#FFFFFF" } }', 'no existe en Bizmodel'],
])('%s se rechaza con mensaje en español y sin tocar :root', async (json, esperado) => {
  const antes = variable('--accent-primary');
  await importar(json);
  const alerta = container.querySelector('[role="alert"]')?.textContent ?? '';
  expect(alerta).toContain('No se importó el tema.');
  expect(alerta).toContain(esperado);
  expect(guardado).toEqual([]);
  expect(variable('--accent-primary')).toBe(antes);
  expect(({} as { contaminado?: string }).contaminado).toBeUndefined();
});

it('un tema con menos tokens es válido y el hex de tres dígitos también', async () => {
  // `docs/THEMES.md`: un tema puede traer solo los tokens que cambia, y `#rgb` es un color.
  await importar('{ "name": "Cian", "tokens": { "accent.primary": "#0cf" } }');
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(guardado).toHaveLength(1);
  expect(guardado[0]!.tema).toEqual({ name: 'Cian', tokens: { 'accent.primary': '#0cf' } });
  expect(variable('--accent-primary')).toBe('#0cf');
});

it('restablecer devuelve el tema del usuario a su origen', () => {
  teclear(porEtiqueta('Hex de accent.primary'), '#123456');
  expect(variable('--accent-primary')).toBe('#123456');
  act(() => boton('Restablecer').click());
  expect(variable('--accent-primary')).toBe('#9EF01A');
  expect(guardado[0]!.tema.tokens['accent.primary']).toBe('#9EF01A');
  // Sigue siendo el tema del usuario, con su nombre: restablecer no lo borra.
  expect(guardado[0]!.tema.name).toBe('Eva-01 (copia)');
});

it('eliminar el tema del usuario cae al Lila del sistema (#422), no al fijo eva-01', () => {
  teclear(porEtiqueta('Hex de accent.primary'), '#123456');
  act(() => boton('Eliminar').click());
  expect(guardado).toEqual([]);
  // jsdom no trae `matchMedia`: `temaPorDefecto()` lo lee como "no oscuro" y cae en Lila Light.
  expect(selectTema().value).toBe('lila-light');
  expect(variable('--accent-primary')).toBe('#7028F0');
  // QA of #432, S1: what gets PERSISTED is '' ("no theme saved"), not the resolved 'lila-light' —
  // saving the resolved id would freeze the app on today's OS scheme, since a later launch would
  // read that concrete id back as an explicit choice instead of re-resolving the system rule.
  expect(temaGuardado).toBe('');
});

/**
 * Lo tecleado a medias (QA de #277). El hex pasa por `#`, `#1`, `#12`… y el nombre por el vacío:
 * aplicarlos pinta la app de nada y persistirlos dejaba en disco un tema que al releerlo había que
 * reparar. El control enseña lo tecleado, lo marca como inválido y no llama a `onTemas`.
 */
it('un hex a medias se ve pero no se aplica ni se guarda; al completarlo, sí', () => {
  teclear(porEtiqueta('Hex de accent.primary'), '#12');
  expect(porEtiqueta('Hex de accent.primary').value).toBe('#12');
  expect(porEtiqueta('Hex de accent.primary').getAttribute('aria-invalid')).toBe('true');
  expect(variable('--accent-primary')).toBe('#9EF01A');
  expect(guardado).toEqual([]);

  teclear(porEtiqueta('Hex de accent.primary'), '#123456');
  expect(porEtiqueta('Hex de accent.primary').getAttribute('aria-invalid')).toBe('false');
  expect(variable('--accent-primary')).toBe('#123456');
  expect(guardado).toHaveLength(1);
  expect(guardado[0]!.tema.tokens['accent.primary']).toBe('#123456');
});

it('vaciar el tamaño base no guarda «px» como longitud', () => {
  teclear(porEtiqueta('Tamaño base (px)'), '');
  expect(porEtiqueta('Tamaño base (px)').getAttribute('aria-invalid')).toBe('true');
  expect(variable('--font-size-base')).toBe('13px');
  expect(guardado).toEqual([]);
  teclear(porEtiqueta('Tamaño base (px)'), '19');
  expect(variable('--font-size-base')).toBe('19px');
});

it('el nombre vacío no se persiste: se conserva el anterior hasta que vuelva a haber uno', () => {
  teclear(porEtiqueta('Hex de accent.primary'), '#123456');
  const nombre = (): HTMLInputElement => container.querySelector<HTMLInputElement>('.campo input[type="text"]')!;
  teclear(nombre(), '');
  expect(nombre().value).toBe('');
  expect(nombre().getAttribute('aria-invalid')).toBe('true');
  expect(guardado[0]!.tema.name).toBe('Eva-01 (copia)');
  teclear(nombre(), 'Mío');
  expect(guardado[0]!.tema.name).toBe('Mío');
});

/**
 * Salir del campo descarta el borrador (QA ronda 2 de #277). Sin esto el valor a medias seguía en
 * pantalla, en rojo, después de cambiar de tema o de «Restablecer»: el campo enseñaba `#12` con
 * Papel puesto, que tiene `#EC3013`, y no había forma de volver a ver el valor bueno salvo teclear
 * otro válido encima.
 */
it('salir del campo devuelve el hex al último valor bueno', () => {
  teclear(porEtiqueta('Hex de accent.primary'), '#12');
  expect(porEtiqueta('Hex de accent.primary').value).toBe('#12');
  salir(porEtiqueta('Hex de accent.primary'));
  expect(porEtiqueta('Hex de accent.primary').value).toBe('#9EF01A');
  expect(porEtiqueta('Hex de accent.primary').getAttribute('aria-invalid')).toBe('false');
  expect(guardado).toEqual([]);
});

it('cambiar de tema no arrastra el borrador del anterior', () => {
  teclear(porEtiqueta('Hex de accent.primary'), '#GGGGGG');
  // Para llegar al selector hay que salir del campo: es lo que hace el navegador y lo que descarta
  // el borrador.
  salir(porEtiqueta('Hex de accent.primary'));
  act(() => {
    const select = selectTema();
    select.value = 'papel';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(porEtiqueta('Hex de accent.primary').value).toBe(PAPEL.tokens['accent.primary']);
  expect(porEtiqueta('Hex de accent.primary').getAttribute('aria-invalid')).toBe('false');
});

it('salir del campo del nombre devuelve el nombre bueno', () => {
  teclear(porEtiqueta('Hex de accent.primary'), '#123456');
  const nombre = (): HTMLInputElement => container.querySelector<HTMLInputElement>('.campo input[type="text"]')!;
  teclear(nombre(), '');
  salir(nombre());
  expect(nombre().value).toBe('Eva-01 (copia)');
  expect(nombre().getAttribute('aria-invalid')).toBe('false');
});

/**
 * `min`/`max` del control no impiden teclear: `-5px` y `0px` son longitudes que CSS descarta en
 * silencio, así que se persistía un token que no pinta nada (QA ronda 2 de #277).
 */
it.each(['-5', '0', '999'])('el tamaño base fuera de rango (%s) no se aplica ni se guarda', (fuera) => {
  teclear(porEtiqueta('Tamaño base (px)'), fuera);
  expect(porEtiqueta('Tamaño base (px)').getAttribute('aria-invalid')).toBe('true');
  expect(variable('--font-size-base')).toBe('13px');
  expect(guardado).toEqual([]);
});

it('the light and dark theme selects show only while following the system (#472)', () => {
  const ranura = (etiqueta: string) => container.querySelector<HTMLSelectElement>(`select[aria-label="${etiqueta}"]`);
  const interruptor = [...container.querySelectorAll<HTMLLabelElement>('label.interruptor')]
    .find((l) => l.textContent === 'Seguir el tema del sistema')!.querySelector('input')!;
  expect(interruptor.checked).toBe(true);
  expect(ranura('Tema claro')?.value).toBe('lila-light');
  expect(ranura('Tema oscuro')?.value).toBe('lila-dark');
  // The main selector stays the first `<select>`: the slots come after it.
  expect(selectTema().getAttribute('aria-label')).toBeNull();
  act(() => { interruptor.click(); });
  expect(interruptor.checked).toBe(false);
  expect(ranura('Tema claro')).toBeNull();
  expect(ranura('Tema oscuro')).toBeNull();
  act(() => { interruptor.click(); });
  expect(ranura('Tema oscuro')).not.toBeNull();
});

// ---------- #441: theme cards and a keyboard-reachable Import (artboard 09) ----------

/** The theme radio group, named by its visible «Tema» label as a screen reader would. */
function tarjetas(): HTMLElement[] {
  const grupo = [...container.querySelectorAll<HTMLElement>('[role="radiogroup"]')]
    .find((g) => document.getElementById(g.getAttribute('aria-labelledby') ?? '')?.textContent === 'Tema');
  expect(grupo, 'radiogroup «Tema»').toBeDefined();
  return [...grupo!.querySelectorAll<HTMLElement>('[role="radio"]')];
}
const tarjeta = (nombre: string): HTMLElement => tarjetas().find((t) => t.querySelector('.nombre')?.textContent === nombre)!;
/** jsdom spells a colour back however it likes: compare through the same parser. */
function color(valor: string): string {
  const prueba = document.createElement('span');
  prueba.style.background = valor;
  return prueba.style.background;
}

it('the themes are cards in one radio group, each with a strip of its own palette (#441)', () => {
  // The path goes through a variable: Vite's asset plugin rewrites a literal `new URL(…, import.meta.url)`.
  const real = (id: string): Theme => { const ruta = `../theme/themes/${id}.json`; return JSON.parse(readFileSync(new URL(ruta, import.meta.url), 'utf8')) as Theme; };
  // Every built-in, in the catalog's order, tagged as such; the active one checked, one Tab stop.
  expect(tarjetas().map((t) => [t.querySelector('.nombre')?.textContent, t.querySelector('.tipo')?.textContent, t.getAttribute('aria-checked'), t.tabIndex]))
    .toEqual(['Lavanda claro', 'Lavanda oscuro', 'Eva-01', 'Papel', 'Tieso', 'Akira', 'Montana'].map((n) => [n, 'Integrado', String(n === 'Eva-01'), n === 'Eva-01' ? 0 : -1]));
  // The strip is the real theme file's surface and two accents, not the active theme's.
  for (const [nombre, id] of [['Papel', 'papel'], ['Lavanda oscuro', 'lila-dark'], ['Montana', 'montana']] as const) {
    const muestras = [...tarjeta(nombre).querySelectorAll<HTMLElement>('.muestra > span')].map((s) => s.style.background);
    const tokens = real(id).tokens;
    expect(muestras, nombre).toEqual([tokens['bg.base']!, tokens['accent.primary']!, tokens['accent.secondary']!].map(color));
  }
  expect(tarjeta('Papel').querySelector('.muestra')!.getAttribute('aria-hidden')).toBe('true');
});

it('a click or an arrow on a card applies that theme, and the hidden select follows (#441)', async () => {
  await act(async () => { tarjeta('Papel').click(); });
  expect(variable('--accent-primary')).toBe(PAPEL.tokens['accent.primary']);
  expect(tarjeta('Papel').getAttribute('aria-checked')).toBe('true');
  expect(tarjeta('Eva-01').getAttribute('aria-checked')).toBe('false');
  expect(selectTema().value).toBe('papel');
  expect(guardado).toEqual([]);
  // ← from Papel is Eva-01: it moves the focus there and applies it.
  tarjeta('Papel').focus();
  await act(async () => { tarjeta('Papel').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })); });
  expect(document.activeElement).toBe(tarjeta('Eva-01'));
  expect(variable('--accent-primary')).toBe(EVA.tokens['accent.primary']);
  expect(tarjeta('Eva-01').getAttribute('aria-checked')).toBe('true');
});

it('an edited copy shows up as a checked card of its own, tagged as mine, with its palette (#441)', () => {
  teclear(porEtiqueta('Hex de accent.primary'), '#123456');
  const mia = tarjeta('Eva-01 (copia)');
  expect(mia.getAttribute('aria-checked')).toBe('true');
  expect(mia.querySelector('.tipo')?.textContent).toBe('Mío');
  expect([...mia.querySelectorAll<HTMLElement>('.muestra > span')].map((s) => s.style.background)[1]).toBe(color('#123456'));
  expect(tarjeta('Eva-01').getAttribute('aria-checked')).toBe('false');
});

it('Import is a real button, in the Tab order, that opens the hidden file input (#441, QA of #437 N6)', async () => {
  const importar = boton('Importar');
  expect(importar.type).toBe('button');
  expect(importar.tabIndex).toBe(0);
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  expect(input.hidden).toBe(true);
  expect(importar.contains(input)).toBe(false);
  const abrir = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {});
  await act(async () => { importar.click(); });
  expect(abrir).toHaveBeenCalledOnce();
  expect(abrir.mock.contexts[0]).toBe(input);
});
