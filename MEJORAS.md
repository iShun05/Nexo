# hoja de ruta de Nexo.

| prioridad | mejora | cómo se comprueba. |
| --- | --- | --- |
| 1 | historial de acciones y deshacer. | cada edición indica quién la hizo y qué cambió. puedes revertirla sin sobrescribir una edición posterior. |
| 2 | centro de permisos y diagnóstico. | una pantalla muestra qué proveedor puede leer, editar, ejecutar comandos o usar aplicaciones. si macOS bloquea una tarea, indica el permiso concreto. |
| 3 | control visual del Mac como alternativa. | el agente puede abrir Finder y manejar ventanas o aplicaciones cuando el terminal y las herramientas de archivos no bastan. puedes ver lo que hace y detenerlo. |
| 4 | pausa, cancelación y recuperación. | puedes cancelar una tarea en curso y retomar luego desde el último hito verificado, con un resumen de los cambios que ya se hicieron. |
| 5 | varios agentes editando en equipo. | puedes asignar un planificador, un ejecutor y un revisor. las tareas independientes pueden correr en ramas separadas de Git y los cambios se comparan antes de fusionar. |
| 6 | integraciones MCP por proyecto. | ves qué herramientas externas tiene cada agente y autorizas las conexiones que quieras usar en el proyecto. |
| 7 | búsqueda, adjuntos y entregables. | puedes buscar en todos los chats de un proyecto, abrir archivos generados y localizar la petición que produjo cada cambio. |
| 8 | acceso al otro equipo. | desde tu Mac puedes seleccionar un proyecto del PC Windows, saber en qué máquina va a ejecutarse la tarea y ver su resultado desde Nexo. |

## criterio para el siguiente lanzamiento.

prueba con una carpeta desechable. pide a Codex, Claude y Antigravity que creen un archivo, lo editen y comprueben su contenido. verifica que Nexo muestre la actividad y refleje lo que ocurrió en disco. cancela un turno con herramientas en marcha y comprueba que ningún paso nuevo empieza después de detenerlo.
