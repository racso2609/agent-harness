# ISSUE-27 — La aprobación de una imagen es por prompt, no por tool

Prioridad: P2 · Área: core · Estado: abierto

## Síntoma

Issue de **decisión**, no de bug. Hoy una imagen pide aprobación con `subject` = el prompt completo, así que la clave de memoria es `exec:<prompt>`: responder «always» a una imagen no cubre ninguna otra. Hay que decidir si eso es lo que se quiere y escribirlo en `CONTRACT.md`.

## Evidencia

- `core/src/tools/generateImage.ts:31-35` — `ctx.approve({ tool: this.name, kind: "exec", subject: input.prompt })`.
- `core/src/session/SessionManager.ts:1748` — `const key = \`${request.kind}:${request.subject}\`;`.
- `core/src/session/SessionManager.ts:1749` — `if (this.alwaysAllowed.has(key)) return "allow";`.
- `core/src/session/SessionManager.ts:1762-1765` — un `"always"` del handler añade `key` a `alwaysAllowed`.
- `core/src/session/SessionManager.ts:1751-1754` — en modo `"auto"` la clave se añade a `alwaysAllowed` sin preguntar.
- `core/src/tools/generateImage.ts:29-30` — el comentario justifica pasar por la misma puerta que `shell` y `writeFile` para que `tools.approval: "deny"` la bloquee.

## Impacto

En modo `"ask"`, el usuario que dijo «always» a una imagen vuelve a ver el diálogo en la siguiente: leído desde fuera parece un bug, no una política. Además el espacio de claves está compartido con `shell`, así que `exec:<prompt>` no distingue una generación de imagen de un comando con el mismo texto. Falla del lado cerrado (más preguntas, nunca menos), pero es fricción repetida sobre una acción de pago que el usuario ya autorizó.

## Las opciones

- **(A) Dejarlo por prompt** — cada imagen se pregunta en modo `ask`. Máximo control sobre el gasto, máxima fricción. Es el estado actual y no requiere código.
- **(B) `subject` fijo `"generate_image"`** — un «always» desactiva todas las imágenes de la sesión. Menos fricción, pero el usuario puede dejar de ver que se está gastando dinero con cada llamada; la aprobación deja de ser «esta imagen» y pasa a ser «generar imágenes».
- **(C) `kind: "image"` propio** — separa del espacio `exec:` de shell, de modo que un «always» de shell con el mismo texto no cubre una imagen ni al contrario. Es ortogonal a (A)/(B): se puede adoptar con cualquiera de las dos.
- Variante de (B): `subject` fijo pero `kind: "image"`, es decir (B)+(C).

Recomendación a discutir: **(C) siempre**, porque el espacio de claves compartido es un accidente y no una decisión; y entre (A) y (B), (B) con un texto de diálogo que diga explícitamente «todas las imágenes de esta sesión» para que el coste sea visible.

## Plan

1. Elegir una opción y anotar la justificación en este issue (cambiar `Estado` solo al aplicarla).
2. Escribir la decisión en `core/CONTRACT.md`: qué aprueba un «always» de `generate_image` y en qué espacio de claves vive.
3. Aplicarla: (A) no toca código; (B) cambia `subject` en `core/src/tools/generateImage.ts:34`; (C) cambia `kind` en `:33` y la unión de `kind` de `ApprovalRequest` en `core/src/tools/Tool.ts:9` (`"read" | "write" | "exec"`).
4. Si se elige (C), revisar los consumidores del `kind` (`SessionManager.approve` y el handler de aprobación en `cli/`) para que no ignoren el valor nuevo.

## Criterio de cierre

- Decisión escrita en este issue y en `core/CONTRACT.md`.
- Test que la fija: con la opción (B), dos prompts distintos tras un «always» → el handler de aprobación se llama **una** vez; con la opción (A), se llama dos veces. En ambos casos, un «always» de shell no cubre una imagen.

## Tests

`core/tests/tools/generateImage.spec.ts` (creado en ISSUE-26) y `core/tests/session/SessionManager.spec.ts` (bloque de aprobación).

## Dependencias

- La evidencia del problema está descrita en ISSUE-23 (b); este issue es la decisión, no la repite.
- ISSUE-26 crea el spec donde aterriza el test de esta decisión.
- ISSUE-16 pide distinguir causas de rechazo (`denied`) y afecta al mismo código; no decide sobre el `subject`.
