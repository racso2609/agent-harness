# ISSUE-25 — `nativeNames` reserva un nombre con un `continue` que nunca se ejecuta

Prioridad: P3 · Área: core · Estado: abierto

## Síntoma

En el bucle que avisa de tools desconocidas en una allowlist hay un `continue` dedicado a `generate_image`, justificado con un comentario. Ese `continue` es código muerto: el aviso nunca se dispararía para `generate_image` de todas formas. Lo que sí ocurre hoy es distinto de lo que el comentario sugiere, y la reserva del nombre en `nativeNames` no tiene ninguna aserción que la fije.

## Evidencia

Comportamiento real, verificado leyendo el código:

- `core/src/tools/index.ts:141` — `const nativeNames = new Set([...all.map((tool) => tool.name), "generate_image"]);` — `generate_image` **no** está en `all` (se añade después como provider, línea 166-168), así que se lista a mano.
- `core/src/tools/index.ts:146-148` — `offered` filtra `all` por la allowlist; `generate_image` tampoco está ahí, de modo que con allowlist la tool llega por el provider de la línea 167.
- `core/src/tools/index.ts:152-154` — el comentario y el `if (name === "generate_image") continue;`.
- `core/src/tools/index.ts:155-157` — el aviso es `if (!all.some((tool) => tool.name === name)) logger.warn(...)`.

Corrección a la premisa del issue: **el warning nunca se dispararía de todas formas, pero no porque `generate_image` esté en `nativeNames`** —`nativeNames` solo se usa para filtrar tools remotas de MCP, en la línea 180— **sino porque el `continue` corta antes del `all.some(...)`**. `nativeNames` y este `continue` son dos mecanismos distintos que usan el mismo hecho («`generate_image` no está en `all`») y ninguno de los dos está testeado. Si alguien quita el `continue` creyendo que sobra, la allowlist `["generate_image"]` empieza a avisar de una tool desconocida que en realidad se ofrece.

## Impacto

Código que parece defensivo y no se ejecuta: el siguiente que toque el bloque puede borrarlo sin que ningún test lo note, o «arreglarlo» moviéndolo. Además, la reserva del nombre (`nativeNames` incluye `generate_image`) no tiene prueba: nada impide que un servidor MCP exponga un `generate_image` sin prefijo y compita por el nombre.

## Plan

1. Reducir la duplicación: en lugar de un `continue` hardcodeado, comprobar contra el conjunto de nombres nativos del agent, p. ej. `if (nativeNames.has(name)) continue;`. Así `nativeNames` pasa a ser la única fuente y el `continue` deja de ser un caso especial sin prueba.
2. Actualizar los comentarios de `core/src/tools/index.ts:135-140` y `:152-154` para que digan qué conjunto decide, y que `generate_image` entra por no estar en `all`.
3. Test que fija la allowlist `["generate_image"]` (ver criterio de cierre).
4. Test de la reserva del nombre: un manager que ofrece `generate_image` sin prefijo no lo gana sobre la tool nativa.

## Criterio de cierre

- `core/tests/mcp/mcpRegistry.spec.ts` (es donde vive el arnés de `createToolRegistry`; el warning se captura en `core/tests/mcp/mcpRegistry.spec.ts:8`): allowlist `["generate_image"]` → (i) `logger.warn` **no** recibe `Agent requested unknown tool`, y (ii) la tool se ofrece solo cuando el modelo tiene la capacidad (`currentCapabilities().image_generation === true && streaming === true`).
- Segundo test: allowlist `["generate_image"]` con un modelo sin capacidad → no se ofrece y tampoco se avisa.
- Tercer test: un provider que ofrece `generate_image` no desplaza a la nativa.

## Tests

`core/tests/mcp/mcpRegistry.spec.ts`, `core/tests/tools/ToolRegistry.spec.ts`.

## Dependencias

- Comparte la premisa del modelado de capacidades con ISSUE-23 (mismo provider, misma condición de capacidad); no repite su plan de instanciación.
- El spec propio de la tool es ISSUE-26.
