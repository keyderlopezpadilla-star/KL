<div align="center">

<img src="build/icon.png" width="96" />

# NEON Studio

**Editor de vídeo profesional + espejo del iPhone por USB, sin capturadora.**
Windows · Linux — próximamente iPad / iPhone.

</div>

---

## Módulos

### Cut — editor tipo VN
| Área | Funciones |
|---|---|
| **Timeline** | Multipista (texto, efectos, overlay, principal, música, voz), **pista principal magnética**, arrastrar entre pistas, recorte por bordes, dividir, duplicar, copiar/pegar clips, borrar con cierre de hueco, imán, marcas de ritmo, menú contextual, zoom continuo |
| **Vista previa** | Mover, escalar y rotar con el ratón; guías magnéticas al centro; clic para seleccionar la capa |
| **Keyframes** | Posición, escala, rotación, opacidad y volumen; easing por keyframe (lineal, acelerar, frenar, suave, mantener) y navegación |
| **Velocidad** | 0.1×–16× y **curvas tipo VN** (Montaje, Héroe, Bala, Salto, Flash in/out, libre) con audio sincronizado; **invertir** |
| **Color** | 10 filtros + **LUTs .cube**, brillo, contraste, saturación, luces, sombras, temperatura, tinte, tono, desvanecer, viñeta, nitidez |
| **Composición** | **Recorte**, **máscaras** (lineal, espejo, círculo, rectángulo con difuminado e inversión), croma, modos de fusión, voltear, **fondo desenfocado/color** |
| **Efectos** | Capas de efecto sobre todo lo de debajo: shake, RGB, glitch, VHS, pulso, píxel, espejo, caleidoscopio, grano, bloom, estrobo, ondas, ojo de pez, desenfoque, B/N y capa de ajuste de color |
| **Transiciones** | Entre clips: disolver, a negro, empujar, barrido, zoom, giro, glitch, flash, desenfoque. De entrada/salida: fundido, zoom, deslizar, giro, glitch, flash, desenfoque |
| **Elementos** | Texto con neón, sombra, contorno, caja y animaciones; formas (rectángulo, elipse, triángulo, línea, estrella, corazón) con neón; stickers |
| **Herramientas** | Congelar fotograma, separar audio, detección automática de ritmo, copiar/pegar efectos |
| **Audio** | Formas de onda, volumen hasta 200 %, fundidos, keyframes de volumen, voz en off |
| **Exportación** | MP4 H.264 + AAC hasta 4K60, **fotograma PNG** y **solo audio (M4A)**; render idéntico a la vista previa |
| **Proyecto** | `.neon` versionado con migración automática, deshacer/rehacer |

### Agentes de IA (MCP)
Claude Code, Claude Desktop, Codex, Gemini CLI o Cursor pueden leer y editar el proyecto abierto con 22 herramientas.
Ves cada cambio en directo, puedes deshacerlo y cada paso queda marcado con el agente que lo hizo.
Botón **Agente** → **Conectar**. Detalles en [docs/MCP.md](docs/MCP.md).

### Live — pantalla del iPhone en tiempo real
- **Linux**: por cable USB **sin capturadora**, mediante el protocolo de QuickTime (vía [qvh](https://github.com/danielpaulus/quicktime_video_hack), incluido en el instalador).
- Decodificación H.264 por hardware (WebCodecs), latencia mínima, rotación, pantalla completa, siempre encima, capturas PNG.
- **Grabación sin pérdidas**: guarda el H.264 original del iPhone en MP4 sin recodificar, y lo manda a la línea de tiempo con un clic.
- **Fuente "Dispositivo"**: cualquier capturadora, webcam u OBS Virtual Camera (Windows y Linux).

> **Windows y el iPhone por USB:** Apple no ofrece el modo pantalla por USB en Windows y el protocolo abierto no tiene versión para Windows. En Windows, Live funciona con la fuente **Dispositivo**.

---

## Instalar

Descarga el instalador en **Actions → Instaladores → Artifacts**, o en **Releases** si se ha publicado una versión con tag `v*`.

| Sistema | Archivo |
|---|---|
| Windows 10/11 | `NEON Studio Setup x.y.z.exe` |
| Linux (Debian/Ubuntu) | `neon-studio_x.y.z_amd64.deb` — instala la regla USB automáticamente |
| Linux (cualquiera) | `NEON Studio-x.y.z.AppImage` |

### Activar Live en Linux (una sola vez)
Con el `.deb` ya está hecho. Con el AppImage:
```bash
./scripts/linux/install-live.sh
```
Después: conecta el iPhone, desbloquéalo, pulsa **Confiar** y en NEON Studio → **Live → Conectar**.

---

## Desarrollo

Monorepo con npm workspaces:

```
packages/core     @neon/core — modelo, comandos, historial con inversas, invariantes (sin DOM)
apps/desktop      neon-studio — Electron + React + motor de render
docs/             EVOLUCION.md (benchmark, auditoría y arquitectura objetivo)
```

```bash
npm install
npm run dev            # Vite + Electron con recarga en caliente
npm test               # tests del núcleo (vitest)
npm run typecheck
npm run build
xvfb-run -a npm run test:e2e   # e2e con la app real (requiere ffmpeg; en Windows/macOS sin xvfb-run)
npm run dist:linux     # AppImage + .deb en apps/desktop/release/
npm run dist:win       # instalador .exe (desde Linux sin Wine: makensis + build/installer.nsi)
```

### Arquitectura
```
packages/core/src
  schema.ts         esquemas zod del proyecto (alineados con types.ts en compilación)
  commands.ts       comandos tipados: la única forma de cambiar un proyecto (UI hoy, MCP en M2)
  engine.ts         DocumentEngine: un solo escritor, parches immer + inversas, transacciones, origen y revisión
  invariants.ts     reglas que todo commit respeta (sin solapes, límites de material, tipos de pista…)
apps/desktop
  electron/         main (ventana, protocolo neon-media://, escritura posicional), preload, puente Live
  src/core          store (espejo del motor), medios, LUT, puente nativo
  src/engine        compositor WebGL2, escena compartida preview/export, reproductor, exportador, herramientas
  src/live          decoder WebCodecs + grabador sin pérdidas
  src/ui            interfaz (React)
```
- **Lo que ves es lo que exportas:** preview y exportación usan la misma función de escena y el mismo shader.
- **Preview:** decodificación por hardware del navegador, reloj maestro propio y audio por WebAudio.
- **Export:** decodificación frame a frame con timestamps exactos ([Mediabunny](https://mediabunny.dev)), mezcla de audio offline y codificación por hardware cuando está disponible.

### Atajos
`Espacio` reproducir · `S` dividir · `Supr` borrar · `Shift+Supr` borrar y cerrar hueco · `Ctrl+D` duplicar · `K` keyframe · `M` marca de ritmo · `← →` frame · `Shift+← →` segundo · `Ctrl+rueda` zoom · `Ctrl+S` guardar · `Ctrl+E` exportar

---

## Notas
- **Vídeos HEVC del iPhone:** en Windows se decodifican por GPU. En Linux dependen del driver (VA-API). Si un clip no se ve, graba en *Ajustes → Cámara → Formatos → Más compatible* (H.264).
- **Audio en velocidad ≠ 1×:** la vista previa conserva el tono; la exportación aún no (lo cambia, como una cinta).

## Hoja de ruta
- [x] Curvas de velocidad, invertir, máscaras, formas, LUTs, stickers, separar audio, detección de ritmo
- [ ] Plantillas, proxies automáticos para 4K / HEVC, conservar el tono en exportaciones a velocidad ≠ 1×
- [ ] **iPad / iPhone**: app nativa SwiftUI + AVFoundation + Metal con el mismo formato `.neon`, compilada en GitHub Actions (macOS) e instalada con Sideloadly
