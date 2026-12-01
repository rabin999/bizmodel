<p align="center"><img src="docs/design/branding/web/logo-horizontal.png" width="420" alt="Lila Modeler"></p>

<p align="center">Simulación de eventos discretos open source para procesos BPMN — en el navegador, en el escritorio, desde la CLI o por MCP.</p>

<p align="center">
  <a href="https://alambritodito.github.io/lila-modeler/app/"><img src="https://img.shields.io/badge/Pru%C3%A9bala-app_web-6f42c1" alt="Pruébala"></a>
  <a href="https://github.com/AlambritoDito/lila-modeler/releases/tag/v1.0.2"><img src="https://img.shields.io/badge/Descargar-1.0.2_(macOS_%C2%B7_Windows_sin_probar)-0969da" alt="Descargar 1.0.2 (macOS; Windows sin probar)"></a>
  <a href="docs/"><img src="https://img.shields.io/badge/Docs-docs%2F-6e7781" alt="Docs"></a>
  <a href="docs/es/COMING-FROM-BIZAGI.md"><img src="https://img.shields.io/badge/Vienes_de-Bizagi_Modeler-bf8700" alt="Vienes de Bizagi"></a>
  <a href="https://github.com/AlambritoDito/lila-modeler/actions/workflows/ci.yml"><img src="https://github.com/AlambritoDito/lila-modeler/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/Licencia-Apache--2.0-1a7f37" alt="Licencia: Apache-2.0"></a>
</p>

Leer en: [English](../../README.md)

## Qué es Lila Modeler

Lila Modeler es un motor de simulación de eventos discretos (DES) para procesos BPMN. Dibujas el
proceso, describes un escenario (llegadas, tiempos de proceso, recursos, calendarios, costos), lo
corres con replicaciones, lees tablas de resultados al estilo Bizagi y comparas escenarios lado a
lado. Está inspirado en el flujo de simulación de Bizagi Modeler y validado contra sus ejemplos
públicos documentados; no es un sustituto directo (ver
[Cómo se compara](#cómo-se-compara-con-bizagi-modeler)).

El núcleo del motor no tiene dependencias y corre igual en Node, en un Web Worker del navegador y
detrás de un servidor MCP. Los contratos —el IR del proceso, el formato de escenario y el de
resultados— están documentados en [`docs/`](../../docs/) antes que el código, y son la parte del
proyecto que se mantiene estable.

![Modo Modelar: editor bpmn-js con paleta agrupada, minimapa y marcadores de validación](../../docs/design/en/model.png)

## Funciones

- **Tres modos en una ventana** — Modelar, Simular y Resultados. Resultados muestra la corrida sobre el propio diagrama (mapa de calor, cuellos, tokens) y contiene la comparación.
- **Simular en seis pasos** — Llegadas, Tiempos, Rutas, Recursos, Calendarios y Ejecución, que cubren los
  cuatro niveles de Bizagi (validación, tiempos, recursos, calendarios) sin interruptor de nivel.
- **Distribuciones** — las 13 de BPSim 2.0 (incluida la empírica) más la constante.
- **Replicaciones con intervalo de confianza del 95 %**, siempre; con semilla, las corridas son
  deterministas byte a byte.
- **Recursos y calendarios** — pools con capacidad, costo fijo y por hora; calendarios semanales con
  capacidad por turno; «Asignar carril» rellena los recursos de todas las tareas de un carril de una
  vez.
- **Enrutamiento según el resultado previo del caso** — `conditions: [{ flowTaken, probability }]`
  en los flujos de una compuerta exclusiva.
- **Timers de borde interruptores** sobre tareas (primer corte).
- **Resultados** — los nombres de columna de Bizagi más las extras de Lila: p50/p90/p95, longitud
  de cola, throughput, costo por caso, ranking de cuellos de botella, espera fuera de horario
  separada de la espera por recurso. Exportación a CSV y XLSX.
- **Comparar** — «Comparar con…» en Resultados (un escenario sin resultados se simula al elegirlo):
  seis KPI con su cambio, dos mapas lado a lado con la diferencia de espera por tarea y las tablas
  por métrica con marca de significancia (IC 95 % sin solape).
- **Tokens** — reproduce el log de eventos de la corrida sobre el mapa de Resultados con contadores
  por elemento y puntos en los flujos (`Espacio` reproduce y pausa); sin volver a simular.
- **Validar rutas** — una herramienta de Modelar (botón sobre el lienzo o `⌘K`): la animación
  didáctica de tokens de `bpmn-js-token-simulation`; no lee el escenario ni produce resultados.
- **Archivo de proyecto `.lila`** — la carpeta de proyecto zipeada. Guardar/abrir desde la app web
  (descarga), doble clic en el escritorio.
- **Temas** — `eva-01` (oscuro, por defecto), `papel` (claro), `tieso` (claro, azules del ITESO), `akira` (oscuro, Neo-Tokio) y `montana` (morado, rosa chicle y dorado, inspirado en Hannah Montana Linux), archivos JSON.
- **Inglés y español** en la app, la CLI y el servidor MCP.
- **Pantalla de bienvenida de escritorio** con proyectos recientes (solo Electron).
- **Servidor MCP** con veinticinco tools, para que un agente lea un proyecto, cree un proceso desde una lista de pasos, lo edite y lo anote, valide, describa, corra, compare, parchee y exporte.

## Inicio rápido

### Web

Abre [alambritodito.github.io/lila-modeler/app/](https://alambritodito.github.io/lila-modeler/app/).
Arranca con el ejemplo del restaurante (`examples/pedido`) cargado. **Archivo ▸ Guardar** (tooltip:
Guardar proyecto) descarga un `.lila` y conserva una copia en el navegador para restaurarla al
recargar; no se sube nada a ningún sitio.

### Compartir un proyecto con un colega

Compartir es pasar un archivo `.lila` portable, no edición simultánea — no hay cuenta, backend ni
sincronización en tiempo real. Usa **Archivo ▸ Guardar** (web, tooltip: Guardar proyecto) o
**Guardar como…** (escritorio) para obtener un `.lila`, envíalo como enviarías cualquier archivo,
y tu colega lo abre con **Archivo ▸ Abrir** (tooltip: Abrir proyecto) en la app web, **Archivo ▸ Abrir proyecto…** en la app de
escritorio, o con doble clic en el Finder (ver la guía de macOS: la ruta open-file se verificó con `open -a`; el doble clic físico en Finder no).
¿Encontraste un problema reproducible en el camino?
[Abre un issue](https://github.com/AlambritoDito/lila-modeler/issues/new/choose)
— la plantilla de bug pide un archivo `.bpmn` mínimo o un escenario que lo muestre.

### App de escritorio

La versión actual es la [1.0.2](https://github.com/AlambritoDito/lila-modeler/releases/tag/v1.0.2), la versión estable
vigente (también en <https://github.com/AlambritoDito/lila-modeler/releases/latest>). Adjunta dos instaladores y un
archivo `SHA256SUMS` para verificarlos. Cómo está cada plataforma:

- **macOS (Apple Silicon)** — `Lila-Modeler-1.0.2-mac-arm64.dmg`. La plataforma en la que se
  desarrolla y se prueba el proyecto. La app lleva un sello ad hoc pero **no está notarizada**, así
  que el primer arranque se bloquea: tras el primer intento bloqueado (doble clic en la app), ve a
  **Ajustes del Sistema ▸ Privacidad y seguridad** y pulsa **Abrir de todos modos** junto al mensaje
  que nombra la app, luego confirma **Abrir**. En macOS más antiguo, Control-clic sobre la app ▸
  **Abrir** ▸ **Abrir** funciona directamente. No desactives Gatekeeper para evitar esto.
  [`docs/es/GUIA-BETA-MAC.md`](../../docs/es/GUIA-BETA-MAC.md) explica el flujo completo, incluida la
  verificación del checksum.
- **Windows** — el canal principal es la **app web instalada desde Chrome o Edge**
  ([ADR-031](../../docs/es/DECISIONS.md)): abre <https://alambritodito.github.io/lila-modeler/app/> y luego
  **Instalar Lila Modeler** (el icono de instalar a la derecha de la barra de direcciones en Chrome;
  **⋯ ▸ Aplicaciones ▸ Instalar este sitio como una aplicación** en Edge). Tiene su propia ventana y
  su entrada en el menú Inicio, abre archivos `.lila` con doble clic, guarda sobre el mismo archivo y
  funciona sin conexión una vez abierta. Sin instalador, sin permisos de administrador, sin aviso de
  SmartScreen. Todavía no se ha probado en una máquina Windows real:
  [`docs/es/GUIA-PROBADOR-WINDOWS-PWA.md`](../../docs/es/GUIA-PROBADOR-WINDOWS-PWA.md) guía paso a paso a
  quien no es desarrollador y termina con una plantilla de reporte.
- **Instalador de Windows (x64, secundario)** — `Lila-Modeler-1.0.2-win-x64.exe`, el instalador NSIS construido por CI.
  **No está firmado** y **todavía no se ha probado en una máquina Windows real**: nadie lo ha
  ejecutado en una instalación limpia, así que espera asperezas. SmartScreen de Windows mostrará
  «Windows protegió su PC»; **Más información ▸ Ejecutar de todas formas** permite continuar.
  SignPath Foundation rechazó firmar el instalador hasta que el proyecto tenga usuarios, así que no
  hay un build firmado de Windows que prometer. ¿Quieres ser quien lo pruebe primero?
  [`docs/es/GUIA-PROBADOR-WINDOWS.md`](../../docs/es/GUIA-PROBADOR-WINDOWS.md) está escrita para quien no es
  desarrollador y termina con una plantilla de reporte.
- **Linux** — CI construye un AppImage, sin probar y no adjunto al release.
- **Web** — funciona en el navegador; Chrome es el que se ha probado. La aceptación en Safari está
  pendiente (#379). En Chrome y Edge se puede instalar como app (ver Windows arriba; lo mismo sirve
  en macOS y Linux); en otros navegadores Abrir usa el selector de archivos y Guardar descarga el
  `.lila`.

La app de escritorio se registra como editor de archivos `.bpmn` y `.lila` y te
avisa cuando hay una versión nueva (no se actualiza sola).

### Informar de un problema

Si algo falla o se lee mal, usa **Informar de un problema…** (escritorio: **Ayuda ▸ Informar de un
problema…**; web: el menú de la app, o ⌘K / Ctrl+K y escribe «informar»). Abre el formulario de bug
de GitHub con la versión y tu plataforma ya rellenadas; no se envía nada hasta que pulses
**Submit**. Adjunta el `.lila` o `.bpmn` más pequeño que muestre el problema y di qué esperabas que
pasara.

### CLI

Requiere Node.js **22 o superior**. El motor y la CLI están en npm como `@lila-modeler/engine` (con
la etiqueta `latest`): `npx @lila-modeler/engine validate model.bpmn`. Los ejemplos de abajo
corren desde un clon, que además trae el benchmark de referencia:

```bash
git clone https://github.com/AlambritoDito/lila-modeler.git
cd lila-modeler
npm ci
npm run build
```

`npx lila` resuelve el binario del propio workspace (`packages/engine/bin/lila.js`), sin consultar
el registro. Tres comandos sobre el benchmark de referencia:

1. Validar el modelo:

```bash
npx lila validate examples/pedido/model.bpmn
```

2. Simular el escenario AS-IS: tablas en stdout + JSON + CSV + XLSX:

```bash
npx lila run \
  examples/pedido/model.bpmn examples/pedido/as-is.scenario.json \
  --seed 42 --replications 3 \
  --json out/result.json --csv out/csv --xlsx out/as-is.xlsx
```

3. Comparar AS-IS contra TO-BE (un cajero más) lado a lado:

```bash
npx lila compare \
  examples/pedido/model.bpmn \
  examples/pedido/as-is.scenario.json examples/pedido/to-be-3-cajeros.scenario.json \
  --seed 42 --replications 3
```

```
Compared scenarios
#  Name              File                                           Seed  Replications
-  ----------------  ---------------------------------------------  ----  ------------
0  AS-IS (base)      examples/pedido/as-is.scenario.json            42    3
1  TO-BE 3 cashiers  examples/pedido/to-be-3-cajeros.scenario.json  42    3

Process elements
Id                Name        Metric                               AS-IS (base)  TO-BE 3 cashiers
...
Task_TomarPedido  Take order  Average time (waiting for resource)  0.234564      0.0344 (-85.334633%)*
```

`--json` y `--xlsx` funcionan en `run` y en `compare`; `--csv` solo en `run`; `--all` muestra
todas las métricas en `compare`. `--lang en|es` (en cualquier posición) elige el idioma de la
salida; `--help` en cualquier subcomando lista las opciones. Formatos:
[`docs/es/SCENARIO_FORMAT.md`](../../docs/es/SCENARIO_FORMAT.md),
[`docs/es/RESULTS_FORMAT.md`](../../docs/es/RESULTS_FORMAT.md). Referencia completa, códigos de salida
y una sección «para agentes»: [`docs/es/CLI.md`](../../docs/es/CLI.md).

### MCP

`@lila-modeler/mcp` es un servidor MCP por stdio con veinticinco tools sobre el mismo motor:
`validate_bpmn`, `describe_process`, `run_simulation`, `compare_scenarios`, `patch_scenario`, `create_process`,
`get_process_outline`, `edit_process`, `export_diagram`, `export_document`, `export_results`,
`annotate_element`, `define_attribute`, `get_raci_matrix`, `import_scenario_sheet`, `export_scenario_template`,
`create_project`, `get_project`, `get_scenario`, `get_process_bpmn`, `put_process_bpmn`, `rename_process`,
`delete_process`, `rename_scenario`, `delete_scenario`.

```bash
claude mcp add lila -- npx -y @lila-modeler/mcp
```

Los demás clientes llevan `"command": "npx"` y `"args": ["-y", "@lila-modeler/mcp"]`. Desde un clon,
`lila mcp` arranca el mismo servidor, y el repo trae un `.mcp.json` de proyecto, así que abrir Claude
Code en la raíz del repo lo registra solo. Contratos de cada tool y límites conocidos (sin cancelación; todo I/O contra el
disco del servidor) en [`docs/es/MCP.md`](../../docs/es/MCP.md), con la configuración para Claude Desktop,
Codex y Hermes Agent. La [guía para agentes](../../docs/es/GUIA-AGENTES.md) recorre el flujo completo de un
agente: entrevista, esquema, escenario, corrida, documento y la app abierta que se recarga sola.

## Cómo se compara con Bizagi Modeler

Lila reproduce el flujo de simulación de Bizagi y contrasta sus números con los cuatro ejemplos
que Bizagi publica (niveles 1–4) con una tolerancia de ±5 %
([test](../../packages/engine/test/bizagi-parity.test.ts)). Es un criterio interno de validación, no una
promesa de paridad: el checklist completo, con cada diferencia documentada y su causa, está en
[`docs/es/BIZAGI_PARITY.md`](../../docs/es/BIZAGI_PARITY.md); el mapa pantalla por pantalla para
usuarios, en [`docs/es/COMING-FROM-BIZAGI.md`](../../docs/es/COMING-FROM-BIZAGI.md).

| Capacidad | Bizagi Modeler | Lila Modeler |
|---|---|---|
| Cuatro niveles: validación, tiempos, recursos, calendarios | ✓ | ✓ como los pasos de Simular (Llegadas, Tiempos, Rutas, Recursos, Calendarios, Ejecución); sin recursos ⇒ capacidad infinita, sin calendario ⇒ 24×7 |
| Distribuciones | subconjunto no documentado | las 13 de BPSim 2.0 (incl. empírica) + constante |
| Replicaciones y determinismo | replicaciones solo en what-if; semilla parcial | siempre, con IC 95 %; determinista byte a byte |
| Comparación what-if | ✓ | ✓ «Comparar con…» en Resultados y `lila compare`, con deltas y marca de significancia |
| Exportación de resultados | Excel | CSV y XLSX |
| Percentiles, longitud de cola, throughput, costo por caso, ranking de cuellos, espera fuera de horario | ✗ | ✓ |
| Animación con contadores en vivo | ✓ | ✓ los tokens sobre el mapa de Resultados reproducen el log de eventos |
| Plataformas | solo Windows | app web (probada en Chrome), macOS (probado); Windows con la app web instalada desde Chrome o Edge (sin probar en Windows), instalador sin firmar y sin probar; AppImage de Linux sin probar |
| Importar un `.bpmn` de Bizagi | — | solo el diagrama: Bizagi no exporta sus parámetros de simulación |
| Publicación de documentos (Word/PDF/web) | ✓ | ✓ documento del proceso en Word (.docx) o en un HTML imprimible de una página; sin plantillas ni repositorio compartido |
| Compuerta basada en eventos (ramas de tiempo y de mensaje) | ✓ | ✓ gana la primera rama que vence |
| Eventos de mensaje/señal/enlace sueltos | parcial | ✗ error de validación explícito |
| Tarea multi-instancia (paralela o secuencial) | ✗ | ✓ `N` instancias por entrada, desde `loopCardinality` o una distribución |
| Compuerta compleja, coreografía | ✗ | ✗ fuera de alcance |

### Límites conocidos

- **Perfil BPMN soportado**: start/end (none y terminate), timer intermedio, timer de borde
  (interruptor o no), compuerta basada en eventos con ramas de tiempo o de mensaje, tareas (todas
  las variantes), call activity, tarea o call activity multi-instancia, subproceso embebido, compuertas XOR/OR/AND, lanes y pools. Lo demás es un error de validación explícito, nunca un fallo silencioso
  ([`docs/es/SEMANTICS.md`](../../docs/es/SEMANTICS.md) §§ 2–3).
- **Los calendarios conservan el offset UTC de `run.start`**: hay recurrencia semanal, mensual y
  anual y festivos, pero no zona horaria por calendario ni horario de verano (`timezone` es un
  campo reservado).

## Estructura del proyecto

- `packages/engine` — `@lila-modeler/engine`: el núcleo del motor (`src/core/`, sin dependencias), el
  parser BPMN, los esquemas, los escritores CSV/XLSX y la CLI `lila`.
- `packages/mcp` — `@lila-modeler/mcp` (en npm): el servidor MCP, capa fina sobre el motor.
- `apps/web` — editor y visor en React 19 + Vite + bpmn-js.
- `apps/desktop` — empaquetado Electron de `apps/web`; `.github/workflows/desktop.yml` construye
  los tres instaladores con tags `v*` y adjunta el DMG de macOS y el `.exe` de Windows (más los
  checksums) a un Release en borrador.
- `examples/` — `pedido` (benchmark de referencia), `bizagi-levels` (los ejemplos publicados por
  Bizagi), `mm1`, `bizagi-exports` (exportaciones reales de Bizagi del BPMN MIWG).
- `docs/` — contratos y guías; `tools/` — scripts de build y de comprobación; `site/` — la landing
  de Pages.

## Documentación

El inglés es el idioma base; las versiones en español viven en `docs/es/`.

- [`SEMANTICS.md`](../../docs/es/SEMANTICS.md) — perfil BPMN soportado y semántica exacta del motor.
- [`SCENARIO_FORMAT.md`](../../docs/es/SCENARIO_FORMAT.md) — el escenario JSON.
- [`RESULTS_FORMAT.md`](../../docs/es/RESULTS_FORMAT.md) — resultados, CSV y XLSX.
- [`PROJECT_FORMAT.md`](../../docs/es/PROJECT_FORMAT.md) — la carpeta de proyecto y el archivo `.lila`.
- [`BPMN_EXTENSION.md`](../../docs/es/BPMN_EXTENSION.md) — el namespace `lila:` y la política de ids.
- [`GUIA-AGENTES.md`](../../docs/es/GUIA-AGENTES.md) — el flujo de un agente, de una entrevista a un documento.
- [`CLI.md`](../../docs/es/CLI.md) — la línea de comandos `lila`: cada subcomando, códigos de salida y
  una sección «para agentes».
- [`MCP.md`](../../docs/es/MCP.md) — el servidor MCP y sus veinticinco tools.
- [`THEMES.md`](../../docs/es/THEMES.md) — el formato de tema.
- [`DECISIONS.md`](../../docs/es/DECISIONS.md) — registros de decisiones de arquitectura (ADR-001 …
  ADR-032).
- [`ROADMAP.md`](../../docs/es/ROADMAP.md) — el roadmap organizacional: repositorio, catálogo, tablas,
  RACI, Insights, mapas, riesgos y gobierno planeados; brechas actuales y aceptación por fases
  (notas de investigación en [`docs/es/research/`](../../docs/es/research/README.md)).
- [`REPOSITORY_CONTRACT.md`](../../docs/es/REPOSITORY_CONTRACT.md) — el contrato del repositorio (RM-01,
  ADR-032): versión 3 con objetos de catálogo, identidad, adjuntos y almacenamiento por objeto,
  planeada.
- [`BIZAGI_PARITY.md`](../../docs/es/BIZAGI_PARITY.md) — checklist de comportamiento de referencia y
  diferencias documentadas.
- [`COMING-FROM-BIZAGI.md`](../../docs/es/COMING-FROM-BIZAGI.md) — guía pantalla por pantalla para
  usuarios de Bizagi.
- [`GUIA-BETA-MAC.md`](../../docs/es/GUIA-BETA-MAC.md) — instalar la app de escritorio sin firma en macOS.
- [`GUIA-PROBADOR-WINDOWS-PWA.md`](../../docs/es/GUIA-PROBADOR-WINDOWS-PWA.md) — instalar la app web en Windows desde Chrome o Edge, abrir y guardar archivos `.lila`, y reportar qué pasa.
- [`GUIA-PROBADOR-WINDOWS.md`](../../docs/es/GUIA-PROBADOR-WINDOWS.md) — probar el instalador de Windows, sin firmar y sin probar, y reportar qué pasa.
- [`EXAMPLES_POLICY.md`](../../docs/es/EXAMPLES_POLICY.md), [`ORACLES.md`](../../docs/es/ORACLES.md),
  [`PAGES.md`](../../docs/PAGES.md) — política de ejemplos, oráculos de test, despliegue de Pages (este
  último en inglés).
- [`RELEASING.md`](../../docs/RELEASING.md) — cortar una versión y publicar `@lila-modeler/engine` en npm (en
  inglés).
- `LILA_MODELER_ESTRUCTURA.md` — estructura del proyecto e hitos; `BACKLOG.md` — desglose del
  trabajo (los tickets viven en GitHub Issues).

## Hoja de ruta

Épicas abiertas, en [GitHub Issues](https://github.com/AlambritoDito/lila-modeler/issues?q=is%3Aopen+label%3Aepic):

- **#124** — cobertura BPMN extra: adaptadores BPSim y QBP, y construcciones fuera del perfil
  soportado (start/completion quantity, eventos de borde, de mensaje y de señal, compuerta basada en
  eventos); para el simulador, #639: multi-instancia, bucles, eventos de borde de error, eventos de
  borde en subprocesos, eventos de mensaje y de lanzamiento.
- **#336** — confianza y adopción: guía de inicio, firma y notarización (#109), publicación de
  `@lila-modeler/engine` en npm (#48), validación de usabilidad.
- **#125** — servidor autoalojado. **#130** — minería de procesos (parámetros desde logs de
  eventos).
- **#497** — el repositorio organizacional al estilo de ADONIS (catálogo, RACI, mapas de procesos,
  riesgos y controles), que empieza tras la épica de agentes #527: ver
  [`docs/es/ROADMAP.md`](../../docs/es/ROADMAP.md).

## Cómo contribuir

Ver [`CONTRIBUTING.md`](../../CONTRIBUTING.md) (setup, checks, proceso de PR; en inglés) y
[`CODE_OF_CONDUCT.md`](../../CODE_OF_CONDUCT.md). Antes de tocar el motor, lee `docs/es/SEMANTICS.md`,
`docs/es/SCENARIO_FORMAT.md` y `docs/es/RESULTS_FORMAT.md`. Reglas del repo (cabecera de `BACKLOG.md`):

1. `packages/engine/src/core/` no importa nada fuera de `core/`.
2. Ningún ticket/PR cierra sin su prueba de aceptación en verde.
3. Los nombres de columna de resultados siguen las tablas públicas de Bizagi Modeler.
4. Todo tiempo en segundos, dinero en `run.currency`.
5. El `id` BPMN es la única clave; el nombre nunca desambigua.

Antes de abrir un PR: `npm run typecheck && npm test && npm run check:links`.

## Licencia y NOTICE

Apache-2.0, ver [`LICENSE`](../../LICENSE). Copyright 2026 Perfer Process; el nombre Lila y sus logos
están sujetos a [`NOTICE`](../../NOTICE). `examples/bizagi-exports/` es CC BY 3.0 del BPMN MIWG (ver
[su README](../../examples/bizagi-exports/README.md)). Las dependencias de tiempo de ejecución y sus
licencias están en [`THIRD_PARTY_LICENSES.md`](../../THIRD_PARTY_LICENSES.md); el editor es
[bpmn-js](https://github.com/bpmn-io/bpmn-js), cuya licencia exige que la marca «Powered by
bpmn.io» quede visible en el lienzo.

Bizagi y Bizagi Modeler son marcas de Bizagi. Lila Modeler es un proyecto open source
independiente, no afiliado a Bizagi ni respaldado por Bizagi.
