<p align="center"><img src="assets/logo.svg" width="128" alt="Logo de iNexo"></p>
<h1 align="center">iNexo</h1>
<p align="center">Proyectos, agentes de IA y terminal en una sola app para macOS.</p>
<p align="center">**iNexo** · [iNexoTTY](https://github.com/iShun05/iNexoTTY) · [iRelevo](https://github.com/iShun05/iRelevo)</p>
<p align="center"><img src="docs/captura.png" width="900" alt="iNexo con datos de ejemplo"></p>
**Versión actual:** 0.7.21 · macOS · Apple Silicon

iNexo reúne proyectos, chats, equipos de agentes y terminales. Funciona con las CLI de IA que ya tengas instaladas y con tus propias cuentas.

## Descargar e instalar

1. Descarga [iNexo.zip](https://github.com/iShun05/Nexo/releases/latest/download/iNexo.zip).
2. Descomprime el ZIP y arrastra **iNexo.app** a **Aplicaciones**.
3. Abre iNexo en un Mac con Apple Silicon. El paquete lleva firma local (ad hoc) y no está notarizado. Si macOS pide verificar esta compilación, revisa el aviso en **Ajustes del Sistema → Privacidad y seguridad**.

## Versiones y código fuente

| Versión | Plataforma | Cambios |
| --- | --- | --- |
| [0.7.21](https://github.com/iShun05/Nexo/releases/tag/v0.7.21) **(actual)** | macOS · Apple Silicon | Abrir un proyecto en iNexoTTY. |
| [0.7.20](https://github.com/iShun05/Nexo/releases/tag/v0.7.20) | macOS · Apple Silicon | Código abierto (MIT) e imágenes. |
| [0.7.19](https://github.com/iShun05/Nexo/releases/tag/v0.7.19) | macOS · Apple Silicon | Logo nuevo en matriz de puntos. |
| [0.7.18](https://github.com/iShun05/Nexo/releases/tag/v0.7.18) | macOS · Apple Silicon | Diseño iNexo: superficie flotante, plano, negro y un solo acento. |
| [0.7.17](https://github.com/iShun05/Nexo/releases/tag/v0.7.17) | macOS · Apple Silicon | El nombre se escribe iNexo. |
| [0.7.16](https://github.com/iShun05/Nexo/releases/tag/v0.7.16) | macOS · Apple Silicon | Nuevo nombre inexo, logo en la barra lateral, versión y contacto. |
| [0.7.15](https://github.com/iShun05/Nexo/releases/tag/v0.7.15) | macOS · Apple Silicon | Chat durante la generación, cancelación, dictado y acciones confirmadas con Ollama. |
| [0.7.14](https://github.com/iShun05/Nexo/releases/tag/v0.7.14) | macOS · Apple Silicon | Vista de plegado y guardado más fiable para Word. |
| [0.7.13](https://github.com/iShun05/Nexo/releases/tag/v0.7.13) | macOS · Apple Silicon | Edición por fragmentos, recuperación de borradores, tablas y notas PDF. |
| [0.7.12](https://github.com/iShun05/Nexo/releases/tag/v0.7.12) | macOS · Apple Silicon | Búsqueda y edición conjunta en Ollama. |
| [0.7.11](https://github.com/iShun05/Nexo/releases/tag/v0.7.11) | macOS · Apple Silicon | Búsqueda web, tiempo actual y escritura de texto con Ollama. |
| [0.7.10](https://github.com/iShun05/Nexo/releases/tag/v0.7.10) | macOS · Apple Silicon | Ctrl+V, búsqueda por contenido, pestañas, versiones de archivos y revisión de parches. |

## primer uso.

1. abre iNexo desde Aplicaciones y pulsa **añadir proyecto**.
2. introduce un nombre para crear su carpeta en **Documentos/Nexo**. usa **abrir carpeta existente** si ya tienes un proyecto.
3. elige proveedor y modelo desde el cuadro de escritura. cuando el proveedor confirma el predeterminado, iNexo muestra su nombre y el ID. **Ver tokens y cuota** abre las métricas y distingue el espacio de contexto de la cuota del plan.
4. en **Ajustes → Apariencia** puedes elegir el modo claro, oscuro o el del sistema. la elección se conserva al cerrar.
5. **Terminal** abre la shell del proyecto. **Herramientas** agrupa los cambios, la actividad, los entregables y las conexiones. **Detalles** abre la ficha de la conversación.

## carpetas, archivos y mensajes.

- desde cualquier chat, escribe `crea una carpeta en descargas llamada "mis notas"`. también puedes indicar Documentos, Escritorio o el proyecto actual. iNexo crea la carpeta de manera local, según los permisos del sistema.
- **Acceso al equipo** está activado al iniciar con Codex y Claude Code. lo puedes ajustar desde el indicador de permisos junto al botón de enviar. el agente puede editar archivos y ejecutar comandos con los permisos de la cuenta. desactiva el interruptor para usar el modo de lectura, o activa **Revisar parche** para solicitar una propuesta antes de aplicar cambios.
- **Editar y ejecutar** está activado al iniciar con Antigravity. los permisos que solicita la CLI aparecen en el chat y se pueden permitir una sola vez.
- los permisos de archivos protegidos, accesibilidad y automatización de macOS se gestionan en Ajustes del Sistema. las políticas de cada proveedor pueden limitar el acceso.
- abre **Opciones del mensaje** en tu mensaje o en una respuesta para copiar el texto, llevarlo al borrador, editarlo o eliminarlo. editar actualiza el historial sin enviar otro mensaje.

## conexiones.

- **Codex** usa el App Server de la CLI oficial y el inicio de sesión de ChatGPT. conserva sus sesiones y muestra la cuota y el contexto cuando están disponibles.
- **Claude Code** usa tu instalación oficial. abre el terminal e inicia sesión con `claude auth login` si lo necesitas. el conector admite texto y usa las herramientas nativas en modo agente. mantiene límites de tiempo, pasos y repetición.
- **Antigravity / Gemini** usa el ACP oficial y requiere Antigravity CLI 1.5.0 o posterior. abre `agy` para iniciar sesión con Google. el listado de modelos depende de tu plan y del servidor ACP.
- **Ollama** detecta el catálogo del motor local en `127.0.0.1:11434`. debes tener instalado y cargado un modelo. si habilitas lectura del proyecto, un modelo compatible con herramientas puede listar carpetas y consultar archivos admitidos dentro del proyecto, con límites de tamaño y de llamadas.
- **extensiones de proveedor** permite registrar un servidor local con API compatible con OpenAI, como LM Studio o llama.cpp, en una dirección como `http://127.0.0.1:1234/v1`. es un registro de conexiones, sin acceso a servidores externos mediante ese formulario.

Para consultar internet con Ollama, escribe «busca en internet» seguido del tema. También puedes pedir la temperatura actual de una localidad. La consulta se envía a Bing u Open-Meteo y la respuesta se genera con el modelo local. Estos turnos funcionan en solo lectura y usan la pregunta actual y la anterior, sin herramientas de archivos.

Para guardar desde el chat de Ollama, indica el nombre, el contenido y el destino. Puedes crear un archivo de texto en Descargas o en el proyecto. Con acceso de lectura al proyecto también puedes pedir que sustituya un fragmento exacto de un archivo de texto. iNexo pide **Permitir una vez** antes de cada escritura. Crear un archivo conserva cualquier archivo que ya tenga ese nombre. Puedes indicar «mejor en Descargas» en el mensaje siguiente a una petición de creación. Para una escritura exacta, usa `/crear descargas hola.html` o `/crear proyecto hola.html` en la primera línea y el contenido a partir de la segunda. Para abrir una aplicación desde un chat de Ollama, prueba «Abre Obsidian» o `/abrir Nombre de la aplicación`. iNexo confirma cada apertura.

## equipos.

elige **equipo automático**, selecciona un preset o configura de dos a cuatro etapas y asigna una función a cada una. el equipo comprueba la disponibilidad, ejecuta las etapas en orden y entrega a la siguiente las aportaciones previas. la última etapa compara propuestas y cierra con una síntesis. las etapas trabajan en modo lectura. en un proyecto Git con un commit, iNexo prepara una copia de trabajo aislada desde HEAD, valida allí el diff de la etapa de implementación y lo entrega a revisión. aplica el diff al proyecto original mediante **Revisar parche**. los cambios sin commit quedan fuera de la copia aislada.

puedes pausar un equipo al final de un paso, reanudarlo desde el siguiente hito en esa sesión o cancelar su trabajo. el punto de control funciona mientras la ejecución sigue abierta.

## control del proyecto.

**Ctrl+J** abre el terminal, la vista de cambios de Git y el historial de parches de iNexo. si prefieres revisar el cambio antes de escribir, activa **Revisar parche**. revisa la propuesta y aplícala desde el chat, o habilita la aplicación automática de parches solicitados para ese proyecto. las propuestas se limitan a archivos de texto del proyecto. las credenciales quedan en las herramientas oficiales y el historial de ediciones guarda rutas, estados y hashes SHA-256, sin guardar un hash de las claves.

## actividad y equipos guardados.

cada petición nueva tiene un desplegable de actividad. recoge las etapas del equipo y los eventos públicos del proveedor, por ejemplo las llamadas de herramientas y subagentes cuando se anuncian. **Actividad y estado** reúne los turnos recientes, las sesiones de terminal y la comprobación de conexiones.

en **Equipo automático** puedes guardar varios equipos, ordenar sus etapas y ajustar el contexto compartido. las opciones de reintento, reasignación y revisión cruzada amplían el flujo. una reasignación utiliza otro proveedor ya configurado en el equipo. las etapas se ejecutan en secuencia y pueden realizar llamadas adicionales según los ajustes elegidos.

## historial, escritorio y conexiones.

- en **Control del proyecto** puedes ver los archivos de texto y parches detectados durante un turno con acceso de escritura. **Ver cambios** abre la diferencia y **Deshacer** pide confirmación. la reversión comprueba que los archivos sigan en el estado registrado.
- **Escritorio y permisos** distingue el control de clics y teclado de la grabación de pantalla. si el control está pendiente, **Solicitar permiso a macOS** abre el flujo del sistema y iNexo vuelve a comprobarlo al regresar. puedes abrir aplicaciones, capturar la pantalla principal localmente, elegir un punto para hacer clic o programar escritura visible. el sistema conserva el control de acceso. para sugerencias del chat, usa un bloque Markdown etiquetado `nexo-desktop` con un objeto JSON como `{"kind":"activate","application":"Finder"}`. **Revisar acción de escritorio** carga los campos. tú eliges si ejecutas.
- la búsqueda lateral encuentra texto en los chats y abre el mensaje original. **Entregables** muestra archivos del proyecto, vistas previas de texto y acceso a su ubicación en Finder.
- **Conexiones del proyecto** activa servidores MCP que ya estén configurados en el perfil local de Codex. las activaciones rigen para ese proyecto y su definición actual. en ese mismo panel puedes abrir una terminal SSH hacia un equipo ya configurado. el historial y el agente del chat se ejecutan en el Mac.

## compilación en macOS con Apple Silicon.

necesitas Node.js, Rust y las herramientas de línea de comandos de Xcode.

```sh
npm ci
rustup target add aarch64-apple-darwin
npm run bundle:mac
```

el resultado se genera en `src-tauri/target/aarch64-apple-darwin/release/bundle/macos/iNexo.app`. para desarrollo interactivo usa `npm run desktop`.

`src/` contiene la interfaz TypeScript y la terminal. `src-tauri/src/` contiene el registro de proveedores, adaptadores, equipo, almacenamiento y PTY. el frontend incorpora xterm.js con su licencia MIT en `vendor/LICENSE`.

## Dictado, comandos y editor lateral

- Pulsa el micrófono junto a Enviar para dictar al borrador y vuelve a pulsarlo para terminar. macOS puede solicitar acceso al micrófono y al reconocimiento de voz en el primer uso. También puedes usar el atajo configurado en el sistema. **Escritorio y permisos** reúne los accesos a Dictado, Micrófono, Archivos y carpetas, Fotos y Acceso total al disco. macOS aplica los permisos desde Ajustes del Sistema.
- Los bloques de código cerrados tienen **Copiar**. Los bloques de shell tienen **Ejecutar en iNexo** y se ejecutan en una pestaña PTY local nueva, desde la carpeta del proyecto activo.
- En **Archivos**, pulsa el nombre del PDF o DOCX, o **Ver al lado**. El visor PDF permite cambiar de página y girar la página actual. Word muestra texto y permite ediciones puntuales. **Abrir en macOS** abre el documento en su aplicación asociada.
- Escribe `/obsidian Carpeta/Nota.md` en la primera línea y el contenido debajo. Al enviar, selecciona la raíz de la bóveda. iNexo crea la nota sin sustituir archivos, verifica su contenido e intenta abrirla en Obsidian.
- Con Codex, usa `/nombre-de-la-habilidad` seguido de la petición para invocar una habilidad que Codex CLI enumere como habilitada. Los MCP configurados en Codex se activan en **Conexiones del proyecto**.
- También puedes indicar la ruta absoluta de la nota tras `/obsidian`. El destino debe estar dentro de una bóveda existente.
- En Claude Code y con **Acceso al equipo**, un turno que comienza por `/nombre` habilita los comandos de su perfil de usuario. `/claude-mcp petición` permite usar la configuración MCP de Claude Code para ese turno.

## Terminal ajustable y navegador de pruebas

- El selector de posición coloca la terminal debajo, encima, a la izquierda o a la derecha. Arrastra el borde interior para ajustar el tamaño o pulsa **Expandir terminal**. La sesión sigue abierta al mover el panel.
- Abre **Herramientas → Navegador de pruebas** o escribe `/web https://ejemplo.com`. Con agent-browser instalado, iNexo abre una sesión aislada de Chromium, puede leer la página, listar elementos, mostrar consola y errores, y hacer clic con referencias como `clic @e1`.

## Adjuntos

El selector acepta imágenes y archivos, incluidos PDF, DOCX, SQL y otros formatos de texto. En el envío, solo las imágenes conservan su formato visual. Los documentos aportan texto identificado por nombre y con un límite de contexto. iNexo intenta OCR local en hasta ocho páginas con poco texto, incluso en un PDF mixto.

Escribe `/` en el chat para ver comandos y habilidades disponibles. Pulsa Tab para completar la primera sugerencia. `/mcp` abre las conexiones del proyecto. Con acceso al equipo, Codex usa la configuración de plugins y apps de su perfil.

En **Proyecto → ··· → Cambiar icono**, elige una de las 24 formas y 12 colores o un PNG, JPEG o WebP de hasta 512 KB. En **Archivos**, abre el PDF y selecciona la página que quieras girar.

Los DOCX de Entregables admiten búsqueda y reemplazo dentro de fragmentos con el mismo formato.

`/mac <tarea>` usa Codex con Acceso completo y el servidor `open-computer-use` aprobado en `/mcp`. En el editor lateral, los PDF muestran la página seleccionada y los DOCX muestran el texto del cuerpo.

**Archivos** abre los entregables del proyecto. **Abrir el archivo más reciente** lleva al último que admite vista lateral. El panel muestra la ruta, permite copiarla o abrir su ubicación en Finder y recuerda la anchura elegida. Arrastra el borde izquierdo, o enfócalo y usa las flechas.

El menú de proyecto se abre con clic derecho o **···**. Incluye icono, conexiones y Finder. En **Ajustes → Apariencia** están Medianoche, Grafito, Océano, Ciruela y Ámbar. El chat ofrece **Volver al último mensaje**, puedes ampliar el desglose de una ejecución y usar `@` para completar rutas de archivos. En los PDF mixtos se aplica OCR local a hasta ocho páginas con poco texto.

Cada conversación conserva su borrador y las referencias a los adjuntos pendientes. Los enlaces a archivos compatibles dentro del proyecto se abren desde las respuestas en el panel lateral.


## Paleta, documentos y equipos

- **⌘K** abre la paleta con herramientas, archivos y habilidades de Codex. Pulsa el código en línea en un mensaje para copiarlo.
- El visor PDF alterna imagen y **Texto / OCR**. Un enlace con el sufijo #page=2 abre la página indicada de un PDF del proyecto.
- **Vista maquetada** muestra la primera página de Word. **Abrir en macOS** abre el documento completo.
- En **Equipo automático → Ajustes**, asigna de dos a cuatro tareas a dos o más proveedores y activa **Ejecutar tareas independientes en paralelo**. Este modo usa lectura. Los parches siguen el flujo por etapas.
- Cada proyecto recuerda el tema, la anchura del visor, el documento activo y la posición de la terminal.


## Tests interactivos y actividad

- Escribe «Hazme un test de 8 preguntas sobre SQL» o usa **/test** seguido del tema. Puedes pedir verdadero/falso, respuesta única, selección múltiple y varias pistas.
- Contesta desde el chat. **Comprobar** muestra la solución y su explicación. **Repetir test** reinicia el resultado y vuelve a ordenar las opciones de selección.
- En **Actividad → Ampliar actividad** puedes consultar el proveedor, el inicio, la duración registrada, el recuento de acciones y los tipos de paso.


## Búsqueda, edición y revisión

- **Ctrl+V** pega texto del portapapeles. **⇧⌘F** busca contenido en archivos UTF-8 del proyecto de hasta 100 KB por archivo y ofrece filtros por ruta y mayúsculas. El resultado abre el archivo en la línea indicada.
- Las pestañas del editor mantienen abiertos varios archivos del proyecto. SQL y Markdown tienen resaltado. **Problemas y pruebas** abre informes .log o .txt con ubicaciones archivo:línea y permite navegar.
- **Versiones** guarda copias manuales y permite comparar y restaurar. Los archivos de texto muestran un diff y los PDF y DOCX muestran si el contenido cambió. Los tests pueden guardarse como JSON para editarlos y versionarlos.
- **Extensiones y conexiones** diagnostica el proveedor activo y registra servidores HTTPS en el perfil local de Codex, con activación por proyecto. **Recetas reutilizables** inserta las instrucciones en el borrador.
- **Instrucciones en cola** guarda indicaciones de texto para pasarlas al borrador cuando quieras. **Preparar continuación** recupera la petición y los últimos pasos registrados en un borrador revisable.
- **Revisar parche** permite seleccionar bloques de archivo de un diff de Git y añadir observaciones. La reversión del historial actúa sobre cada aplicación registrada.


Con **Ollama**, puedes pedir «Busca en internet qué es OpenStreetMap y actualiza resumen.md con las fuentes». El archivo de texto debe estar en el proyecto y iNexo pedirá permiso antes de escribir.

En **Detalles** se acumulan los cambios de código observados durante los turnos supervisados y puedes volver a abrir los archivos registrados en la conversación. Usa **Ajustes → Tipografía** para elegir la fuente.

### Edición por selección

Selecciona código o texto y pulsa **Pedir cambio de la selección**. Completa la instrucción en el chat. Cuando llegue una propuesta compatible, el editor muestra el original y el reemplazo. Puedes descartar, aplicar al borrador o deshacer un fragmento aplicado. **Guardar** escribe en disco y avisa si el archivo cambió externamente.

**Buscar y reemplazar**, **Formatear**, **Comprobar sintaxis** e **Historial de este editor** están disponibles en los archivos de texto. Los CSV y TSV pueden editarse por celdas y Markdown tiene vista previa. Word ofrece una vista editable por fragmentos y permite previsualizar reemplazos globales. El visor PDF permite girar páginas y añadir notas. Pulsa sobre la página PDF y escribe para colocar un texto de anotación en ese punto.

**Vista de plegado** permite contraer bloques detectados en código y Markdown. Haz doble clic en una línea para volver al editor en esa posición.

## Licencia
Código abierto con licencia [MIT](LICENSE). Las dependencias conservan las suyas: [THIRD_PARTY.md](THIRD_PARTY.md).

## Contacto

[Instagram](https://www.instagram.com/_shun._05/)
