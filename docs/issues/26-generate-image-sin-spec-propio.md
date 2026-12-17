# ISSUE-26 — La tool `generate_image` no tiene spec propio

Prioridad: P2 · Área: core · Estado: abierto

## Síntoma

`generate_image` es la única tool nativa sin spec dedicado. Sus tres comportamientos propios —args inválidos, `ctx.generateImage` ausente y aprobación denegada— solo se rozan desde el spec de `SessionManager`, y el camino de `ctx.generateImage` ausente no lo ejercita nadie.

## Evidencia

- `core/tests/tools/` contiene `forget.spec.ts`, `memoryRegistry.spec.ts`, `paths.spec.ts`, `recall.spec.ts`, `remember.spec.ts`, `shell.spec.ts`, `shellPolicy.spec.ts`, `spawn.spec.ts`, `ToolRegistry.spec.ts`, `writeFile.spec.ts`. **No hay `generateImage.spec.ts`** (verificado con `ls core/tests/tools/`).
- `core/src/tools/generateImage.ts:20-23` — prompt vacío o no-string → `throw`.
- `core/src/tools/generateImage.ts:25-27` — sin `ctx.generateImage` → `{ isError: true }` con «Image generation is not available for the active model». **Sin cobertura.**
- `core/src/tools/generateImage.ts:31-38` — `ctx.approve` con `kind: "exec"`; `deny` → `{ isError: true }` sin llamar a `generateImage` (línea 40).
- `core/src/tools/generateImage.ts:42-45` — `response.text || "Image generated"` y `images` solo si hay.
- Cobertura indirecta existente: `core/tests/session/SessionManager.spec.ts:3250` (ofrece la tool y devuelve imágenes), `:3346` (no la ofrece sin capacidad), `:3375` (aprobación denegada, última confirmación en `bd96e47`).

## Impacto

El camino `!ctx.generateImage` no tiene ninguna prueba: es justo el que se recorre si el wiring cambia de forma y la tool se ofrece a un contexto sin el callback, y su envoltorio de error es distinto (result en vez de throw). Y como la validación de args solo se prueba a través del agente, un cambio en los mensajes o en la forma del error no la detecta ningún spec de la tool.

## Plan

1. Crear `core/tests/tools/generateImage.spec.ts` siguiendo la forma de `core/tests/tools/writeFile.spec.ts` y `shell.spec.ts` (tool instanciada directamente, `ctx` mínimo construido en el test).
2. Cubrir los cuatro casos del criterio de cierre.
3. Añadir el caso `approve` resuelto con `"allow"`: se llama a `generateImage` con el prompt y se devuelven `images`.
4. Añadir el caso `response.images` vacío o ausente → el resultado no lleva la clave `images`.
5. No mover la cobertura de `SessionManager.spec.ts`: allí se prueba el enrutado por capacidades, que es otro sujeto.

## Criterio de cierre

`core/tests/tools/generateImage.spec.ts` existe y contiene, como mínimo:

- prompt vacío (`""` y `"   "` y no-string) → `execute` lanza.
- `ctx.generateImage` ausente → `{ isError: true }` con el mensaje «Image generation is not available for the active model».
- `ctx.approve` → `"deny"` → `{ isError: true }` y `generateImage` **no** se ha llamado.
- `ctx.approve` → `"allow"` → `generateImage` se llama con el prompt y el resultado lleva `images`.

## Tests

`core/tests/tools/generateImage.spec.ts` (nuevo). Cobertura vecina que se mantiene: `core/tests/session/SessionManager.spec.ts`.

## Dependencias

- ISSUE-23 propone el test de instancia única; encaja en `ToolRegistry.spec.ts`, no aquí.
- ISSUE-27 decide el `subject` de la aprobación, y su test de decisión vivirá en este spec o en el de `SessionManager`.
