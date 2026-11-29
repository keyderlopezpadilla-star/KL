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
| **Timeline** | Multipista (vídeo, overlay, texto, música, voz), arrastrar entre pistas, recorte por bordes, dividir, duplicar, borrar con cierre de hueco, imán a clips / cabezal / marcas, zoom continuo, virtualización |
| **Keyframes** | Posición, escala, rotación, opacidad y volumen con easing; división de clips conservando la animación |
| **Velocidad** | 0.1× – 16×, presets rápidos |
| **Color** | 10 filtros cinematográficos (Neon, Cyber, Teal & Orange, Noir, Film…) + brillo, contraste, saturación, temperatura, tinte, tono, desvanecer, viñeta y nitidez, todo en GPU |
| **Composición** | Croma (verde/azul/color libre, suavizado, derrame), modos de fusión (trama, sumar, multiplicar), espejo, PiP |
| **Transiciones** | Fundido, zoom, deslizar, giro, glitch RGB, flash, desenfoque, de entrada y de salida |
| **Texto** | Brillo neón, contorno, caja, tipografías, animaciones (pop, subir, máquina de escribir, parpadeo neón) |
| **Audio** | Formas de onda, volumen hasta 200 %, fundidos, voz en off grabada desde el cabezal, marcas de ritmo (`M`) |
| **Formato** | 16:9, 9:16, 1:1, 4:5, 21:9; el primer clip ajusta el formato automáticamente |
| **Exportación** | MP4 H.264 + AAC hasta 4K60, render idéntico a la vista previa, escritura en streaming al disco |
| **Proyecto** | `.neon` (JSON versionado, compartirá formato con la app de iOS), deshacer/rehacer ilimitado |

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

```bash
npm install
npm run dev          # Vite + Electron con recarga en caliente
npm run dist:linux   # AppImage + .deb en release/
npm run dist:win     # instalador .exe (en Windows)
```

### Arquitectura
```
electron/
  main.cjs          ventana sin marco, protocolo neon-media:// (Range), escritura posicional a disco
  preload.cjs       API mínima y tipada (contextIsolation + sandbox)
  live-bridge.cjs   qvh → FIFO → parser Annex B → access units → renderer
src/
  core/             modelo (.neon), store con historial, keyframes, importación y análisis de medios
  engine/           compositor WebGL2, escena compartida preview/export, reproductor, exportador
  live/             decoder WebCodecs + grabador sin pérdidas (remux a MP4)
  ui/               interfaz (React)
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
- [ ] Curvas de velocidad (rampas tipo VN) y reproducción inversa
- [ ] Máscaras (lineal, círculo, rectángulo) y overlays de forma
- [ ] LUTs `.cube`, stickers y plantillas
- [ ] Separar el audio del vídeo, detección automática de ritmo
- [ ] Proxies automáticos para 4K / HEVC
- [ ] **iPad / iPhone**: app nativa SwiftUI + AVFoundation + Metal con el mismo formato `.neon`, compilada en GitHub Actions (macOS) e instalada con Sideloadly
