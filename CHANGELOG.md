# Historial de Nexo

## 0.7.21 — 2026-11-30

**Añadido**

- **Abrir en iNexoTTY** en las opciones de cada proyecto: abre la terminal con una pestaña en su carpeta (necesita iNexoTTY v0.12).

**Archivos y pruebas**

- `src-tauri/src/{artifacts,main}.rs`, `src/main.ts`. macOS Apple Silicon. 37 pruebas Rust (1 omitida). Sin probar a mano con las dos apps.

## 0.7.20 — 2026-11-30

**Añadido**

- Proyecto de código abierto con licencia MIT, logo, imagen de ejemplo y avisos de terceros.

**Archivos y pruebas**

- `LICENSE`, `THIRD_PARTY.md`, `README.md`, `docs/captura.png` (interfaz con datos ficticios). macOS Apple Silicon.

## 0.7.19 — 2026-11-30

**Cambiado**

- **Logo nuevo.** Familia «Pliegue» en matriz de puntos, en el icono de la app y en la barra lateral.

**Archivos y pruebas**

- `src-tauri/icons/`, `src/logo.png`, `assets/logo.svg`. macOS Apple Silicon. La descarga va firmada ad hoc y sin datos personales.

## 0.7.18 — 2026-11-30

**Cambiado**

- **Diseño iNexo.** El área de trabajo es una superficie redondeada sobre un marco continuo; la barra lateral y los detalles pierden sus bordes y los controles se distinguen por relleno. Solo menús y diálogos tienen sombra.
- **Color.** El tema oscuro usa negro y el verde del logo. Cada tema define fondo y acento, y el resto de colores se deriva de ellos.
- **Terminal.** Usa el mismo negro, texto y cursor que iNexoTTY, también con el tema claro.
- **Movimiento.** El resaltado se retira en 100 ms; se desactiva si el sistema pide reducir el movimiento.

**Archivos y pruebas**

- `src/design.css`, `src/terminal.css`, `src/Terminal.ts`. macOS Apple Silicon. Interfaz revisada en navegador con datos de ejemplo: temas oscuro, claro y Océano, ventana estrecha, ajustes, menú y panel de terminal.

## 0.7.17 — 2026-11-30

**Corregido**

- **Nombre.** La app se escribe **iNexo** en la ventana, los avisos y el paquete; en 0.7.16 aparecía en minúsculas.

**Archivos y pruebas**

- `src/`, `src-tauri/`, README. macOS Apple Silicon.

## 0.7.16 — 2026-11-30

**Cambiado**

- **Nombre.** La app pasa a llamarse **inexo** (antes Nexo) en la ventana, los avisos y el paquete. Se conservan el identificador, los ajustes y la carpeta Documentos/Nexo.
- **Logo.** La barra lateral muestra el logo de la app en lugar de los cuatro cuadros.

**Añadido**

- Versión visible y enlace a Instagram al final de Ajustes.

**Archivos y pruebas**

- `src/`, `src-tauri/`, README. macOS Apple Silicon.

## 0.7.15 — 2026-11-26

**Corregido**

- **Chat de macOS.** Conserva la posición al leer mensajes anteriores durante una respuesta y mantiene el borrador al generar texto.
- **Detener.** Procesa la cancelación durante el arranque y la generación de la respuesta.
- **Dictado.** Captura voz con Speech y AVFoundation y transcribe el resultado en el borrador.

**Añadido**

- **Acciones de Ollama.** Retoma la creación cuando el siguiente mensaje indica Descargas. Los comandos `/crear` y `/abrir` ejecutan la acción con confirmación de Nexo.

## 0.7.14 — 2026-11-26

- macOS: vista de plegado con numeración original para explorar bloques de código y Markdown, contraer secciones y saltar a la línea en el editor.
- macOS: Word conserva los espacios significativos de los fragmentos editados y rechaza el guardado si detecta que el archivo cambió durante la escritura.

## 0.7.13 — 2026-11-26

- macOS: enviar una selección de texto o código al chat y revisar la propuesta junto al original. Se aplica al borrador y se puede deshacer por fragmento.
- macOS: editor con números de línea, búsqueda y reemplazo, acciones de línea, formateo de JSON, tabulaciones y borradores recuperables. Comparación cuando el archivo cambia en disco e historial del editor para guardados y validaciones.
- macOS: vista previa Markdown, edición visual de CSV/TSV, texto editable directamente en Word y texto o notas añadidos sobre páginas PDF.
- macOS: comprobaciones locales de JSON, Markdown y CSV/TSV, y acceso al script npm test del proyecto desde el editor.

## 0.7.12 — 2026-11-26

- macOS: Ollama puede buscar en internet y editar un archivo de texto en el mismo turno. Las peticiones explícitas de edición incluyen las herramientas de lectura del proyecto.
- macOS: los permisos del chat identifican el proveedor correcto. Nexo pide confirmación para cada escritura y toma la intención de búsqueda y edición del mensaje del usuario.

- macOS: Detalles conserva los archivos detectados en cada conversación y el recuento de líneas de código. Incluye un visor lateral de imágenes.
- macOS: Ajustes permite elegir la tipografía de la interfaz.

## 0.7.11 — 2026-11-25

- macOS: Ollama puede buscar en internet y consultar el tiempo actual desde Nexo en modo solo lectura. La actividad muestra la consulta y el modelo recibe resultados con enlaces a fuentes.
- macOS: Ollama puede crear archivos de texto en el proyecto o en Descargas y editar fragmentos de archivos del proyecto con permiso puntual. La creación evita sobrescrituras.

## 0.7.10 — 2026-11-25

- macOS: Ctrl+V pega texto del portapapeles en campos de edición y terminal.
- Búsqueda local de contenido UTF-8 con filtros, salto a línea y editor lateral con pestañas y resaltado SQL y Markdown.
- Problemas del archivo para comprobaciones JSON y Markdown, y ubicaciones enlazadas desde informes de pruebas o compilación.
- Versiones manuales para texto, PDF y Word. Comparación textual y restauración con copia del estado actual. Los tests del chat se pueden guardar como JSON.
- Centro de extensiones con diagnóstico y registro de MCP HTTPS en Codex. Recetas reutilizables con borrador previo al envío.
- Cola local de instrucciones, continuación asistida tras una interrupción y revisión de parches por archivo con selección y observaciones.

## 0.7.9 — 2026-11-25

- macOS: tests en el chat con verdadero/falso, selección única y múltiple, pistas, corrección explicada, marcador y reinicio.
- El formato del test se solicita al proveedor cuando la petición se reconoce como cuestionario o empieza por /test.
- La actividad ampliada muestra el proveedor, el inicio, la duración medida, el recuento de pasos y la categoría de cada acción. Los eventos de herramientas conservan la etiqueta de la acción al recibir el resultado.

## 0.7.8 — 2026-11-24

- macOS: copiar fragmentos de código en línea con clic o teclado.
- Equipos: modo paralelo de lectura para dos a cuatro agentes, con estado de cada tarea y resultados por separado.
- Paleta de acciones con ⌘K para herramientas, archivos y habilidades de Codex.
- PDF: texto y OCR por página y enlaces directos a páginas. Word: vista maquetada de la primera página.
- Tema, anchura del visor, documento activo y posición de terminal por proyecto. Acceso a permisos desde avisos compatibles.

## 0.7.7 — 2026-11-24

- macOS: menús translúcidos, fondo desenfocado al abrir diálogos y respuesta breve al pulsar controles. Respeta los ajustes de accesibilidad de movimiento y transparencia.
- Visor lateral de PDF con navegación por página, estado de carga y errores visibles. El nombre del PDF o DOCX abre el visor desde Entregables.
- Vista de texto de Word en UTF-8 con tipografía de lectura y estados de carga, documento vacío y error.
- Accesos directos a Dictado, Micrófono, Archivos y carpetas, Fotos y Acceso total al disco desde Escritorio y permisos.

## 0.7.6 — 2026-11-24

- macOS: borradores y adjuntos pendientes locales por conversación.
- Enlaces a entregables en las respuestas con apertura en el panel lateral y validación de la ruta del proyecto.

## 0.7.5 — 2026-11-24

- macOS: menú contextual de proyecto con icono, conexiones y Finder.
- Cinco paletas oscuras adicionales y colores compartidos en el panel de archivos.
- Volver al último mensaje, vista ampliada de actividad y sugerencias de rutas con @.
- Extracción de PDF por página y OCR en páginas con poco texto, incluidas las de documentos mixtos.

## 0.7.4 — 2026-11-24

- macOS: acceso directo a Archivos, apertura del entregable editable más reciente y panel lateral redimensionable.
- El panel muestra la ruta absoluta y permite copiarla o revelar el archivo en Finder.
- Word permite añadir un párrafo al final desde el panel.

## 0.7.3 — 2026-11-24

- macOS: comando /mac para encargar a Codex tareas de escritorio con el MCP aprobado del proyecto.
- Vista de página PDF y vista de texto DOCX actualizadas al guardar.

## 0.7.2 — 2026-11-24

- macOS Apple Silicon: iconos por proyecto con 24 formas, 12 colores e imagen opcional y rotación de páginas PDF, búsqueda y reemplazo de texto en DOCX y OCR local para PDF adjuntos sin capa de texto.

## 0.7.1 — 2026-11-24

- macOS Apple Silicon: sugerencias y autocompletado de comandos al escribir una barra.
- Acceso directo a las conexiones del proyecto con `/mcp`.
- Los turnos de Codex con acceso al equipo respetan la configuración de plugins y apps del perfil.

## 0.7.0 — 2026-11-24

### Añadido

- Dictado de macOS desde el cuadro de mensaje.
- Copia de bloques de código y ejecución explícita de bloques de shell en una pestaña local del proyecto.
- Editor lateral para archivos de texto y apertura de PDF y DOCX en su aplicación asociada.

- Creación y apertura de notas mediante `/obsidian`.
- Invocación explícita de habilidades de Codex mediante `/nombre`.

- Navegador de pruebas con lectura, inspección, clics y consola mediante agent-browser.

### Mejorado

- Terminal oscura con ajustes de contraste y preferencia por fuentes Nerd Font instaladas, cuatro posiciones, tamaño ajustable y expansión.

### Corregido

- Los PDF, DOCX y SQL adjuntos se procesan como archivos. Sus extractos se añaden al mensaje por nombre y las imágenes mantienen su canal visual.

### Plataforma

- Aplicación macOS para Apple Silicon.
