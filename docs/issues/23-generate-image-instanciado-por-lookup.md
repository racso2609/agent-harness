# ISSUE-23 — `generate_image` se instancia en cada lookup y comparte espacio de claves con `shell`

Prioridad: P2 · Área: core · Estado: abierto

## Síntoma

Dos defectos independientes en el cableado de `generate_image`: (a) la tool se construye de nuevo en **cada** lookup del registry, y cada lookup vuelve a consultar el catálogo de modelos; (b) la aprobación de una imagen usa `kind: "exec"` con el prompt como `subject`, así que comparte espacio de claves con `shell` y no reconoce un «always» dado para otra imagen.

## Evidencia

- `core/src/tools/index.ts:167` — `registry.addProvider(() => (wiring.imageGeneration?.() ? [new GenerateImageTool()] : []))`: el provider crea una instancia nueva cada vez que lo llaman.
- `core/src/tools/ToolRegistry.ts:47` — `get()` llama a `this.dynamic()`.
- `core/src/tools/ToolRegistry.ts:51` — `list()` llama a `this.dynamic()`.
- `core/src/tools/ToolRegistry.ts:60` — `specs()` se construye sobre `list()`, así que también recalcula.
- `core/src/tools/index.ts:161-164` — el comentario dice «re-evaluated on every lookup so switching between a chat model and an image-capable one does not need a second registry», y no menciona el coste.
- `core/src/session/SessionManager.ts:2010-2017` — `canGenerateImages()` llama a `currentCapabilities()`.
- `core/src/session/SessionManager.ts:1992-2002` — `currentCapabilities()` hace `provider.listModels().find(...)` en cada llamada.
- `core/src/tools/generateImage.ts:31-35` — `ctx.approve({ tool: this.name, kind: "exec", subject: input.prompt })`.
- `core/src/session/SessionManager.ts:1748` — `const key = \`${request.kind}:${request.subject}\`;`; `alwaysAllowed` se consulta en 1749 y se llena en 1752 y 1763.

## Impacto

(a) Es inocuo funcionalmente —`GenerateImageTool` no tiene estado— pero se paga por iteración: cada `get()`, `list()` o `specs()` del agente construye la tool y ejecuta `canGenerateImages()` → `listModels().find(...)`, y una tool call pasa por dos (el `specs()` del prompt y el `get()` del dispatch). En un turno de 8 iteraciones eso son ~16 barridos del catálogo de modelos para un dato que solo cambia al cambiar de modelo.

(b) El usuario que responde «always» a una imagen ve el diálogo otra vez en la siguiente: el `subject` es el prompt, no la tool. Y como el `kind` es `"exec"`, un «always» de imagen deja marcada la clave `exec:<prompt>`, en el mismo espacio que una aprobación de shell con ese texto. Falla del lado cerrado (pregunta de más, nunca de menos), así que no es un agujero de seguridad, sino fricción e incoherencia.

## Plan

1. Sacar `const imageTool = new GenerateImageTool()` fuera del closure del provider y dejar dentro solo la condición: `if (imageToolUsable && wiring.imageGeneration) registry.addProvider(() => (wiring.imageGeneration?.() ? [imageTool] : []));`
2. Confirmar que sigue pasando el test de «no ofrece `generate_image` sin capacidad» (`core/tests/session/SessionManager.spec.ts:3346`), que es lo que protege la re-evaluación por lookup.
3. Añadir el test de instancia única (ver criterio de cierre) antes de tocar el comentario.
4. Reescribir el comentario de `core/src/tools/index.ts:161-164` para vender la re-evaluación **y** decir explícitamente que la instancia se reutiliza y que el coste es la consulta de capacidades.
5. Decidir (b) en ISSUE-27, no aquí: este issue solo deja constancia de que la clave es `exec:<prompt>`.

## Criterio de cierre

- `core/tests/tools/ToolRegistry.spec.ts`: dos `list()` seguidos devuelven la **misma** instancia de `generate_image` (`toBe`, no `toEqual`), o se cuenta una sola instanciación para N lookups.
- El test existente «does not offer generate_image when the chat model lacks the capability» sigue en verde sin cambios.
- El bloque de `generate_image` de `core/tests/session/SessionManager.spec.ts` (desde la línea 3250) sigue en verde.

## Tests

`core/tests/tools/ToolRegistry.spec.ts`, `core/tests/session/SessionManager.spec.ts`.

## Dependencias

- El punto (b) es la evidencia de ISSUE-27 (decisión por prompt o por tool); no se duplica su plan.
- Cubrir la tool con spec propio es ISSUE-26, sitio natural para el test de instancia.
- ISSUE-16 ya reclama un `reason` en el error de aprobación; aquí no se toca.
