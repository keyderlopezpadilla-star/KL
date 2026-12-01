# NEON Studio → editor profesional controlado por agentes

**Fase 1 (benchmark) · Fase 2 (auditoría y arquitectura objetivo)**
Estado: **aprobada** (30-11-2026). **M1 y M2 completados**; ver §6.

---

## 1. Benchmark: repos analizados

Los 8 repos existen y se han leído (README, docs de arquitectura y MCP, estructura de código). Licencias: OpenChatCut y Pireel son **AGPL-3.0**: tomamos ideas, nunca código. El resto (MIT / Apache-2.0) permite reutilizar código con atribución, aunque la propuesta no lo necesita.

| Repo | Qué es | Patrón más valioso para NEON |
|---|---|---|
| **WeftCut** (MIT, Electron + Rust) | NLE de escritorio con MCP sobre el proyecto abierto | Servidor MCP **dentro de la app** (HTTP loopback + token bearer) y un binario stdio que hace de puente. **Single-writer**: toda mutación (UI o agente) pasa por un actor que la acepta o la rechaza entera. Historial etiquetado `User` / `Agent{client}`. `begin_agent_session` crea un checkpoint y **bloquea el deshacer del usuario** mientras el agente trabaja. **Diff de cambios** con aprobar/revertir. Tiempos en **µs con la base explícita en el nombre** (`t_*`, `src_*`, `local_*`), ajustados a la rejilla de frames y devueltos tal como quedaron. `instructions` de 10 líneas en `initialize`. Notas del agente sobre rangos de tiempo (“Tacks”). |
| **OpenChatCut** (AGPL, React + Remotion + Electron) | Editor con agente integrado + MCP externo | El agente integrado y los externos **comparten las mismas herramientas**. Ediciones por **propuestas** validadas y deshacibles. Un único *skill router* que carga 26 skills bajo demanda para no inflar el contexto. Raíces de importación restringibles (`AGENT_IMPORT_ROOTS`). |
| **OpenFilm** (MIT) | Agente de código convertido en agente de vídeo | **El mismo archivo para humano y agente**, en tiempo real en ambos sentidos. “Señalar” (clip, rango, zona del cuadro) como contexto para el agente. Editores como plugins sobre un estándar abierto; color con LUT `.cube` y WYSIWYG. |
| **Pireel** (AGPL) | Estudio embebible (canvas, timeline, transcripción) | **Proveedores inyectables** (`StudioProviders`): la app no trae credenciales y el host aporta chat, transcripción y generación. Es exactamente la capa de adaptadores multi-IA que nos falta. |
| **MakeMyClip/editor** (MIT, Node) | Edición local determinista guiada por chat | **Motor de estado `applyOp(timeline, op)`**: verbos de alto nivel que se traducen a operaciones atómicas con su **inversa** en un *op-log* separado, una revisión por timeline y un *write lock*. Silencios con *dry run*, edición por transcripción, retomas repetidas, reencuadre, loudness en dos pasadas, **chequeo de cortes** que avisa si se corta una palabra, export FCPXML/XMEML. Regla del autor: *“state engine before composites”*. |
| **Kinocut** (Apache-2.0, Python) | MCP guardrailed sobre FFmpeg | **Superficie compacta**: 18 herramientas por defecto (≈22 KB de esquemas) frente a 206 (≈178 KB), con `list_operations` / `describe_operation` para el resto y perfiles por tarea. **Las salidas nunca sobrescriben** salvo `overwrite=true` explícito. Validación previa a ejecutar, *quality gates* (negro, silencio, loudness) y *Video Receipt* de lo ejecutado. Liberación con aprobación humana. |
| **video-edit-mcp** (MIT, Node) | MCP de edición/render sobre FFmpeg | Herramientas acotadas con nombres por familia (`captions.generate`, `audio.mix`…). Reencuadre a 9:16/1:1/4:5 con seguimiento o fondo desenfocado. Ducking + fades. `export.package` con medidas EBU R128 y checksums. Transportes stdio y Streamable HTTP. |
| **agentic-video-editor** (MIT, Python) | Pipeline multi-agente | **Director → Trim refiner → Editor → Reviewer** con reintento si la nota queda por debajo de un umbral. Pipelines declarados en YAML. Versiones `_vN` comparables. Preprocesado: escenas, transcripción e índice de planos. |

### Patrones extraídos

| Área | Mejor práctica (origen) | Aplicación en NEON |
|---|---|---|
| Fuente de verdad | Un solo escritor serializa UI y agentes (WeftCut, MakeMyClip) | Bus de comandos único en el renderer. MCP y UI llaman a los mismos comandos. |
| Deshacer | Op-log con inversas, separado del documento (MakeMyClip). Origen por commit y checkpoints (WeftCut) | Parches inversos (immer) en lugar de snapshots completos. Cada commit lleva `rev`, `origin`, `label`. |
| Concurrencia | Sin locks de edición: el commit falla si rompe invariantes y el agente relee (WeftCut). `expected_revision` (WeftCut Motifs) | `expected_rev` opcional por llamada; `RevisionConflict` devuelve el estado actual. |
| Sesiones de agente | Checkpoint + bloqueo del deshacer ajeno + diff para aprobar (WeftCut) | `agent_session.begin/end` y panel «Cambios del agente» con aprobar o revertir. |
| Tiempo | µs enteros en la rejilla de frames, base explícita en el nombre (WeftCut) | Esquema v2 en µs (`start_us`, `src_in_us`); se elimina la deriva de los flotantes. |
| Tokens | Superficie pequeña y *discovery* bajo demanda (Kinocut). Un skill router (OpenChatCut) | Unas 20 herramientas con lotes (`items[]`) y vistas de lectura resumidas con `fields` y paginación. |
| Seguridad | Nunca sobrescribir, raíces permitidas, validación antes de ejecutar (Kinocut, OpenChatCut). Token bearer en loopback (WeftCut) | Política de rutas con `realpath` y raíces; `overwrite` explícito; zod en cada entrada; errores con código y cómo arreglarlo. |
| Flujos agénticos | Silencios, retomas, chequeo de cortes, loudness (MakeMyClip). Escenas y descripción (WeftCut). Revisión con reintento (AVE) | Herramientas de **análisis que no mutan** y devuelven sugerencias; luego se aplican como un único paso deshacible. |
| Multi-IA | Proveedores inyectables (Pireel). El agente integrado usa las mismas herramientas (OpenChatCut) | Paquete `ai/` con adaptadores (whisper.cpp local, OpenAI, Gemini, Anthropic) detrás de interfaces. |

---

## 2. Auditoría de NEON Studio (commit `6517461`)

**Stack:** Electron 45 + Vite + React 18 + Zustand + TypeScript estricto. Render en WebGL2 propio y Mediabunny (WebCodecs) para decodificar y exportar. Unas 5 600 líneas.

### Qué conservar (es sólido)
- **WYSIWYG real:** `drawScene` es la misma función en vista previa y exportación. Compositor con FBO, efectos encadenados, LUT 3D, máscaras y croma en una pasada.
- **Exportación determinista** frame a frame con timestamps exactos y audio mezclado offline.
- **Seguridad Electron:** `contextIsolation`, `sandbox`, preload mínimo y CSP.
- **Formato `.neon`** versionado con migración, y curvas de velocidad con integral exacta (`sourceTime`).

### Qué refactorizar (deuda que bloquea a los agentes)
| # | Problema | Impacto | Corrección |
|---|---|---|---|
| R1 | La lógica de edición está repartida entre `store.ts` y los manejadores de la UI (`Timeline` arrastre/recorte, `Inspector.retime`, `tools.ts`) | Un agente no puede reutilizarla; habría lógica duplicada | Extraer `core/commands`: verbos puros y tipados |
| R2 | Deshacer = clonar el proyecto entero (hasta 150 copias) | Memoria; sin origen, revisión ni checkpoints | Op-log con parches inversos + `rev` + `origin` |
| R3 | Tiempos en segundos `float` | Errores de redondeo y cortes fuera de frame | Esquema v2 en µs enteros con ajuste a frame |
| R4 | Las invariantes (sin solapes, `in + span ≤ duración`) solo se cumplen en la UI | Un agente podría dejar el proyecto inválido | `validateProject()` tras cada commit; se rechaza si falla |
| R5 | Sin validación de entradas ni errores estructurados (toasts y `console.warn`) | MCP necesita errores con código y forma de arreglarlo | zod + `NeonError{code, message, fix}` |
| R6 | **Sin tests en el repo** (los e2e están fuera) | Riesgo de regresión al refactorizar | Vitest para `core` + Playwright/Electron en `tests/e2e` + CI |
| R7 | La exportación corre en el hilo de la UI | La app se congela durante el export | Worker con `OffscreenCanvas`; trabajos con progreso y cancelación |
| R8 | Rutas absolutas en el proyecto; `neon-media://` sirve cualquier ruta y `sink:write` escribe en cualquiera | Aceptable con renderer de confianza, **inaceptable con MCP** | Rutas relativas a la carpeta del proyecto + relink; política de rutas en main |
| R9 | Pistas sin roles; audio separado sin vínculo con su vídeo | Ducking y movimientos enlazados imposibles | `role` (dialogue/music/sfx/voice) y `linkId` |
| R10 | `store.ts` mezcla estado de UI y de dominio | Acoplamiento | `core` sin DOM y `ui-state` aparte |

### Brechas frente a un editor profesional con agentes
- **Audio y voz:** transcripción con marcas por palabra, subtítulos con estilos (karaoke, pop, caja), edición por transcripción, silencios y retomas.
- **Formato y mezcla:** reencuadre automático con seguimiento, ducking, normalización a −14 LUFS y tono conservado al cambiar velocidad.
- **Análisis de metraje:** detección de escenas y chequeo de cortes.
- **MCP y colaboración:** capa MCP, sesiones de agente, diff de cambios, notas en la timeline, y conexión para Claude, Codex, Gemini y Cursor.
- **Medios e intercambio:** proxies (HEVC y 4K) e intercambio con NLE (FCPXML).

---

## 3. Arquitectura objetivo

```
packages/
  core/        TS puro, sin DOM ni Node · fuente de la lógica
    schema/      zod v2 (µs, roles, links, captions) + migraciones v1→v2
    time/        µs ↔ frames, snap, bases t_/src_/local_
    commands/    verbos tipados (clips.add, clips.trim, …) → parches
    history/     op-log {rev, origin, label, patches, inverse}, checkpoints, sesiones
    invariants/  validateProject() → NeonError[]
    views/       lecturas compactas para agentes (summary, tracks, clip, diff)
  engine/      navegador · render, preview, export (worker), análisis
  ai/          adaptadores: transcribe / describe / llm (whisper.cpp, OpenAI, Gemini, Anthropic)
  mcp/         catálogo de herramientas, recursos, prompts, guardrails (independiente del transporte)
apps/
  desktop/     Electron: main (host MCP HTTP loopback + token, política de rutas, jobs), preload, renderer (UI)
  cli/         `neon mcp` (puente stdio ↔ HTTP) y `neon print-config`
```

### Flujo de autoridad (single-writer)
```
Cliente MCP ──stdio──▶ neon mcp ──HTTP 127.0.0.1 + Bearer──▶ main
                                                   │ zod + política de rutas + sesión
                                                   ▼ IPC (invoke)
UI (ratón/teclado) ─────────────▶  Bus de comandos (renderer, un solo escritor)
                                      │ core.apply(cmd, origin) → parches
                                      │ validateProject() → commit | rechazo
                                      ▼
                         historial (rev++, origin, inverse) → store → UI + notificación MCP
```
- **La app abierta es la autoridad**, como en WeftCut: el usuario ve cada edición del agente en directo. Si la app está cerrada, `neon mcp` ofrece solo `neon_status` y `launch_neon`.
- El **render y el análisis** se quedan en el renderer o en workers, donde está la GPU y WebCodecs. Main solo orquesta trabajos.

### Esquema del proyecto v2 (resumen)
```ts
type US = number; // microsegundos enteros, siempre en la rejilla de frames
interface ProjectV2 {
  format: 'neon-project'; version: 2;
  id: string; name: string; rev: number;
  settings: { width: number; height: number; fps: { num: number; den: number }; background: string; sampleRate: 48000 };
  assets: Record<AssetId, { id; kind: 'video'|'audio'|'image'; path: string /* relativa a la carpeta */; hash: string; duration_us: US; width?; height?; hasAudio; fps? }>;
  tracks: { id; kind: 'video'|'audio'|'text'|'caption'|'effect'; role?: 'dialogue'|'music'|'sfx'|'voice'; name; hidden; muted; locked }[];
  clips: Record<ClipId, {
    id; trackId; kind: 'media'|'text'|'shape'|'effect'|'caption';
    assetId?; linkId?;                    // vídeo y audio separado se mueven juntos
    start_us: US; duration_us: US; src_in_us: US;
    speed: number; curve: SpeedCurve | null; reversed: boolean;
    // transform, adjust, filter, lut, chroma, crop, mask, bg, transiciones, kf → igual que v1 con tiempos en µs
  }>;
  captions: Record<CaptionTrackId, { style: CaptionStyle; words: { text: string; start_us: US; end_us: US; speaker?: string }[] }>;
  transcripts: Record<AssetId, { lang: string; words: Word[]; model: string }>;
  markers: { id; t_us: US; kind: 'beat'|'note'|'chapter'; label? }[];
  notes: { id; range: [US, US]; text; author: 'user'|'agent'; status: 'open'|'resolved' }[]; // «Tacks»
}
interface Commit { rev: number; origin: { kind: 'user' } | { kind: 'agent'; client: string; session?: string }; label: string; patches: Patch[]; inverse: Patch[]; at: number }
```

### Herramientas MCP propuestas (unas 20, compactas y con lotes)
Convenciones:
- **Respuestas:** cada mutador devuelve el registro confirmado (ids creados, tiempos ajustados y `rev` nuevo).
- **Opciones comunes:** `expected_rev` opcional y `dry_run` en todo lo destructivo.
- **Errores:** `isError` con `code` y `fix`. Las instrucciones dicen que nunca se reintente la misma llamada sin cambios.

| Grupo | Herramienta | Mutante | Notas |
|---|---|---|---|
| Lectura | `project_read {view: summary\|tracks\|clip\|assets\|history\|notes\|diff, ids?, range?, fields?}` | no | Vista compacta y paginada. También como recursos `neon://project/…` |
| | `frame_snapshot {t_us, width≤768}` | no | Imagen para verificar visualmente |
| | `media_probe {asset_id\|path}` | no | |
| Medios | `media_import {paths[]}` | sí | Solo raíces permitidas; las fuentes nunca se modifican |
| Timeline | `clips_add {items[]}` · `clips_update {items[]}` · `clips_move {items[]}` · `clips_trim {items[]}` · `clips_split {at_us, clip_ids?}` · `clips_delete {ids, ripple, dry_run}` | sí | Un lote = un paso de deshacer |
| | `keyframes_set {clip_id, prop, keys[]}` · `text_add` · `effect_add` · `transition_set` | sí | |
| | `edit_batch {ops[]}` | sí | Todo o nada, una sola entrada en el historial |
| Historial | `history {undo\|redo\|checkpoint\|restore, …}` | sí | `restore` requiere `confirm: true` |
| | `agent_session {begin\|end, reason, lock}` | — | Crea checkpoint, bloquea el deshacer ajeno y abre la vista de cambios |
| | `notes {create\|reply\|resolve}` | — | Notas en rangos de tiempo, como los Tacks; no entran en el historial |
| Análisis (trabajos con progreso) | `analyze {kind: silence\|scenes\|beats\|loudness\|transcript\|cut_check, target}` | no | Devuelve rangos o sugerencias |
| | `cut_ranges {clip_id, ranges[], pad_ms}` | sí | Aplica silencios, retomas o selección de la transcripción |
| Formato y audio | `captions_generate {track?, style, max_chars}` · `reframe {aspect, mode: blur\|follow\|fit}` · `audio_mix {duck: {music, voice, depth_db}, normalize_lufs}` | sí | |
| Export | `export_start {preset, path?, overwrite?}` · `export_status {job_id, wait_s≤60}` | — | Destino por defecto: carpeta de exportaciones. Nunca sobrescribe sin `overwrite: true` |
| Sistema | `neon_status` · `list_operations` / `describe_operation` | no | Discovery solo si el catálogo supera unas 25 herramientas |

**Guardrails**
- zod en cada entrada.
- `realpath` y raíces permitidas: carpeta del proyecto, `Vídeos/NEON Studio` y raíces que apruebe el usuario.
- Tamaño máximo por respuesta; frames reducidos.
- Límite de operaciones por lote.
- Borrado de más de N clips o `restore` solo con `confirm: true` o dentro de una sesión de agente.
- Registro de actividad visible en la UI.

### Conexión multi-IA (borrador de documentación)
```jsonc
// Claude Desktop · claude_desktop_config.json   |   Cursor · .cursor/mcp.json   |   Gemini CLI · ~/.gemini/settings.json
{ "mcpServers": { "neon": { "command": "<userData>/cli/neon", "args": ["mcp"] } } }
```
```toml
# Codex · ~/.codex/config.toml
[mcp_servers.neon]
command = "<userData>/cli/neon"
args = ["mcp"]
```
```bash
claude mcp add neon -- "<userData>/cli/neon" mcp     # Claude Code
```
Ajustes → Agente mostrará estos fragmentos con la ruta real, como hace WeftCut.

---

## 4. Plan incremental (cada hito compila, se prueba y no rompe lo anterior)

| Hito | Entrega | Verificación |
|---|---|---|
| **M1 · Cimientos** | `packages/core`: esquema v2 + migración, tiempo en µs, comandos, op-log con inversas, invariantes. La UI migra a comandos **sin cambiar su comportamiento**. Tests en el repo + CI | `npm test` (unidades: aplicar e invertir cada comando, migración v1→v2, invariantes); e2e actual movido a `tests/e2e` en verde |
| **M2 · MCP núcleo** | Host HTTP en main + token, puente `neon mcp`, lectura, timeline, historial, sesiones y export; panel «Actividad / Cambios» | Test de contrato con el cliente oficial del SDK: listar herramientas, editar, deshacer, conflicto de revisión, ruta fuera de raíz rechazada, sin sobrescritura |
| **M3 · Análisis** | Silencios, escenas, loudness EBU R128, chequeo de cortes, ritmo; sugerencias + `cut_ranges` | Medios sintéticos con silencios y cortes conocidos (tolerancia de ±1 frame) |
| **M4 · Voz** | whisper.cpp local con modelo descargable, transcripción por palabra, pista de subtítulos con estilos, edición por transcripción y retomas | Audio TTS con texto conocido; tiempos de subtítulos dentro de ±80 ms |
| **M5 · Formato y audio pro** | Reencuadre con seguimiento facial (MediaPipe en worker), ducking por roles, normalización, conservar el tono al cambiar velocidad, proxies | Medición LUFS ±0,5; centro de la cara dentro del encuadre en clips de prueba |
| **M6 · Estudio y multi-IA** | Ajustes → Agente con fragmentos por cliente, adaptadores `ai/` (OpenAI, Gemini, Anthropic, local), export FCPXML, pipeline opcional *director → revisor* | Conexión real con Claude Code y Gemini CLI; FCPXML importado en DaVinci |

## 5. Decisiones a confirmar
1. **Autoridad = app abierta** (estilo WeftCut) frente a un servidor sin interfaz. Recomiendo la app abierta: ves al agente editar en directo y el render reutiliza la GPU.
2. **Puente stdio:** binario Go mínimo (como WeftCut, sin dependencias, compilado en CI) o script Node (requiere Node instalado). Recomiendo Go.
3. **Transcripción local** con whisper.cpp (privado y gratis, unos 150 MB de modelo) como opción por defecto, con proveedores en la nube opcionales.
4. **Monorepo con npm workspaces** (`packages/*`, `apps/*`) frente a mantener `src/` con carpetas. Recomiendo workspaces: fronteras de importación verificables.

---

## 6. Estado de los hitos

### M1 · Cimientos — completado
- **Monorepo** con npm workspaces: `packages/core` (`@neon/core`, sin DOM ni Node) y `apps/desktop` (`neon-studio`).
- **Esquema v2** con zod (`schema.ts`), alineado con `types.ts` mediante comprobaciones de tipo en compilación, y migración v1 → v2.
- **19 comandos tipados** (`commands.ts`): `clip.add/split/delete/duplicate/paste/pasteAttributes/extractAudio/set/move`, `text.add`, `graphic.add`, `keyframe.toggle/setValue/ease`, `track.add/set`, `marker.toggle`, `project.set`, `timeline.compact`. Argumentos validados con zod.
- **`DocumentEngine`** (`engine.ts`):
  - Un solo escritor.
  - Parches immer con su inversa: deshacer exacto sin copiar el proyecto.
  - Origen (`user` / `agent{client}`) y revisión por commit.
  - `expectedRev` (conflictos) y `dryRun`.
  - Transacciones: un arrastre completo es un solo paso de deshacer.
- **Invariantes** (`invariants.ts`) validadas en cada commit; se rechaza solo lo que introduce violaciones nuevas, para no bloquear proyectos antiguos.
- **La UI usa el motor:** el store de Zustand es un espejo y las acciones llaman a comandos. Sin cambios visibles.
- **Tests:**
  - `npm test`: 19 tests del núcleo, incluido un fuzz de 300 comandos aleatorios que se deshacen hasta el estado inicial.
  - `npm run test:e2e`: 17 comprobaciones sobre la app Electron real (importar, arrastrar, recortar, pista magnética, herramientas, deshacer/rehacer completo y las tres exportaciones).
- **Instalador de Windows** reproducible desde Linux sin Wine (`build/installer.nsi`).

**Desviación respecto al diseño:** el núcleo sigue guardando segundos en coma flotante. La conversión a µs ajustados a la rejilla de frames se hará en la frontera MCP (M2), donde la piden los agentes. Así se evita reescribir el motor de render sin perder determinismo, porque los fps del proyecto son enteros.

### M2 · MCP núcleo — completado
- **Host MCP en el proceso principal:**
  - SDK oficial, Streamable HTTP en `127.0.0.1` con token Bearer y comprobación de `Host`.
  - Sesiones por cliente.
  - **Política de rutas** con `realpath` y carpetas raíz; la exportación nunca sobrescribe.
- **22 herramientas en el renderer** sobre los comandos de M1, con tiempos en µs ajustados a frame, lotes todo-o-nada (`edit_batch`), `expected_rev`, sesiones de agente, trabajos de exportación y `frame_snapshot`.
- **Puente stdio `neon mcp`** en Go, solo biblioteca estándar:
  - Se instala en `<userData>/cli`.
  - Abre la app si está cerrada y se recupera si se reinicia.
- **UI:**
  - Botón «Agente» con los clientes conectados.
  - Panel «Conectar» con fragmentos para Claude Code, Claude Desktop, Codex, Gemini CLI, Cursor y HTTP.
  - Panel «Actividad».
  - Aviso de sesión con Aprobar, Revertir todo y Desbloquear.
- **Arreglo descubierto en las pruebas:** con cambios sin guardar, la ventana no se podía cerrar (Electron ignora `beforeunload` sin diálogo). Ahora pregunta antes de salir.
- **Tests:** 28 comprobaciones de contrato con el SDK oficial (`tests/e2e/mcp.mjs`), por HTTP y por stdio, incluido un reinicio de la app con un cliente conectado. Documentación en [MCP.md](MCP.md).

### Siguiente: M3 · Análisis
Silencios, escenas, loudness EBU R128 y chequeo de cortes como sugerencias no destructivas, más `cut_ranges` para aplicarlas en un solo paso.
