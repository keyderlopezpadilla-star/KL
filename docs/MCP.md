# NEON Studio · Servidor MCP

NEON Studio expone el proyecto abierto a agentes de IA mediante el [Model Context Protocol](https://modelcontextprotocol.io).
El agente edita **la misma timeline que ves**: cada cambio aparece en directo, entra en tu historial de deshacer y queda marcado con el nombre del cliente que lo hizo.

## Conectar un cliente

Abre NEON Studio → botón **Agente** (barra superior) → **Conectar**. Ahí tienes los fragmentos con la ruta real de tu equipo.
La ruta del puente es `<userData>/cli/neon` (`neon.exe` en Windows):

| Sistema | `<userData>` |
|---|---|
| Windows | `%APPDATA%\NEON Studio` |
| Linux | `~/.config/NEON Studio` |

**Claude Code**
```bash
claude mcp add neon -- "<userData>/cli/neon" mcp
```

**Claude Desktop** (`claude_desktop_config.json`) · **Cursor** (`~/.cursor/mcp.json`) · **Gemini CLI** (`~/.gemini/settings.json`)
```json
{ "mcpServers": { "neon": { "command": "<userData>/cli/neon", "args": ["mcp"] } } }
```

**Codex** (`~/.codex/config.toml`)
```toml
[mcp_servers.neon]
command = '<userData>/cli/neon'
args = ["mcp"]
```

**HTTP directo** (avanzado): `http://127.0.0.1:<puerto>/mcp` con cabecera `Authorization: Bearer <token>`. El panel muestra puerto y token. Deja de funcionar si renuevas el token o si cambia el puerto, por eso se recomienda stdio.

### Cómo funciona el puente stdio
`neon mcp` es un binario Go sin dependencias que reenvía JSON-RPC entre el stdin del cliente y el servidor HTTP de la app:
- Lee puerto y token de `<userData>/mcp_auth.json` en cada conexión, así que las configuraciones no contienen secretos.
- Si la app está cerrada, la abre (`<userData>/cli/launch.json`) y espera a que responda.
- Si la app se reinicia, reinicia la sesión MCP de forma transparente.
- `neon info` muestra el estado y `neon print-config` imprime la configuración.

## Herramientas (22)

Convenciones:
- **Tiempos** en microsegundos (`*_us`), ajustados a la rejilla de frames del proyecto. Cada respuesta devuelve los valores tal como quedaron.
- **Respuestas:** cada mutación devuelve el registro aplicado y la nueva `rev`.
- **`expected_rev`** opcional: si el proyecto cambió desde tu lectura, la llamada responde `REVISION_CONFLICT`.
- **Errores:** `isError` con `{code, message, fix}`. No repitas la misma llamada sin cambios.

| Grupo | Herramientas |
|---|---|
| Lectura | `project_read` (summary · clips · clip · history · session), `frame_snapshot` (PNG del fotograma) |
| Medios | `media_import`, `lut_import` |
| Timeline | `clips_add`, `clips_update`, `clips_move`, `clips_split`, `clips_delete`, `clips_duplicate`, `keyframes_set`, `text_add`, `graphic_add`, `tracks`, `project_update`, `markers` |
| Herramientas | `clip_tools` (freeze · reverse · extract_audio · detect_beats) |
| Lotes | `edit_batch`: varias ediciones como **un solo paso de deshacer**, todo o nada |
| Historial | `history` (undo · redo · list), `agent_session` (begin · end · status) |
| Exportar | `export_start` (video · frame · audio), `export_status` |

### Sesiones de agente
`agent_session begin` crea un punto de restauración, bloquea tu deshacer mientras el agente trabaja y muestra un aviso con su actividad.
Al terminar (`end`), puedes **Aprobar** o **Revertir todo**, y también puedes **Desbloquear** en cualquier momento.

## Seguridad
- **Red:** el servidor solo escucha en `127.0.0.1` y exige un token Bearer de 32 bytes, comparado en tiempo constante. Se rechaza cualquier `Host` que no sea de loopback (protección contra DNS rebinding).
- **Token:** se guarda en `mcp_auth.json` con permisos `0600` y se puede renovar en el panel.
- **Rutas de lectura:** solo dentro de tus carpetas de Vídeos, Descargas, Escritorio, Documentos, Imágenes y Música, y la carpeta del proyecto, siempre comprobadas con `realpath`. Puedes añadir más con `NEON_MCP_ROOTS`, separadas por `:` en Linux y `;` en Windows.
- **Medios originales:** nunca se modifican.
- **Exportación:** nunca sobrescribe sin `overwrite: true` y no escribe fuera de esas carpetas.
- **Acciones destructivas:** borrar más de 10 clips fuera de una sesión exige `confirm: true`.
- **Validación:** cada cambio pasa por los comandos del núcleo (validación zod e invariantes); si algo no cuadra, se rechaza sin tocar el proyecto.

## Verificación
```bash
npm run build && npm -w neon-studio run build:cli
xvfb-run -a node apps/desktop/tests/e2e/mcp.mjs   # 28 comprobaciones con el SDK oficial por HTTP y stdio
```
