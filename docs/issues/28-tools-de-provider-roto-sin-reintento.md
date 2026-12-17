# ISSUE-28 — Un provider dinámico que falla una vez pierde sus tools toda la sesión

Prioridad: P1 · Área: core · Estado: abierto

## Síntoma

Cuando un `ToolProvider` lanza, `ToolRegistry` lo marca como roto, avisa una vez y **nunca lo quita del conjunto**. A partir de ahí ese provider no se vuelve a invocar: todas sus tools desaparecen para el resto de la sesión aunque el fallo fuera transitorio. La única recuperación es reiniciar o `/mcp reload`, que reconstruye el registry.

## Evidencia

- `core/src/tools/ToolRegistry.ts:25` — `private brokenProviders = new Set<ToolProvider>();`.
- `core/src/tools/ToolRegistry.ts:102-113` — el bucle de `dynamic()`: `try { offered = provider(); } catch (err) { if (!this.brokenProviders.has(provider)) { this.brokenProviders.add(provider); logger.warn(...); } continue; }`.
- `core/src/tools/ToolRegistry.ts:96-97` — `dynamic()` se recalcula en cada `get()` (`:47`) y `list()` (`:51`), así que el `continue` se repite en cada lookup de la sesión.
- `core/src/tools/ToolRegistry.ts:11-12` — el comentario del tipo `ToolProvider` promete justo lo contrario: «Called on every lookup, so a tool that appears later (an MCP server that was still starting) is found without rebuilding the registry».
- `core/tests/mcp/mcpRegistry.spec.ts:224` y `core/tests/mcp/mcpRegistry.spec.ts:240` — los tests actuales fijan el comportamiento de hoy: el provider que lanza queda fuera y el aviso sale una sola vez.
- `cli/src/commands/CommandRepository.ts:285` — la única superficie de recuperación es `/mcp reload` (su sintaxis se anuncia aquí).

## Impacto

Si el discovery de MCP falla una vez (un arranque lento, un socket a medias, un `EAGAIN`), todas las tools de ese servidor desaparecen hasta reiniciar. El agente no puede usarlas, el modelo ve un `Unknown tool: mcp__x__y` (ISSUE-16) y el usuario no tiene señal de que sea recuperable. Con el `brokenProviders` permanente, el comentario del tipo describe una intención que el código no cumple.

## Plan

1. Sustituir el `Set<ToolProvider>` por un mapa `provider → { failures: number, retryAt: number }`.
2. Al lanzar: incrementar `failures`, calcular `retryAt = now + backoff(failures)` (exponencial acotado, p. ej. 1 s, 2 s, 4 s… con techo de 60 s) y avisar solo en el primer fallo y en cada cambio de orden de magnitud, nunca en cada lookup.
3. En `dynamic()`, saltar un provider solo mientras `now < retryAt`; al vencer, volver a llamarlo. Un éxito limpia la entrada del mapa.
4. Exponer un `reset()` (o reutilizar el que ya use `/mcp reload`) para que el usuario fuerce el reintento sin esperar el backoff.
5. Añadir el estado al log de forma que se vea que el provider está «roto y reintentando», no «desaparecido».

## Criterio de cierre

- `core/tests/tools/ToolRegistry.spec.ts`: un provider que lanza la primera vez y devuelve tools la segunda → tras vencer el backoff (relojes falsos), `list()` incluye las tools **sin reconstruir** el registry.
- El mismo test fija que `logger.warn` no se llama en cada lookup: el número de avisos no crece con el número de lookups.
- Un test de `/mcp reload` (o del `reset()` que exponga) → el provider se reintenta de inmediato.

## Tests

`core/tests/tools/ToolRegistry.spec.ts`, `core/tests/mcp/mcpRegistry.spec.ts` (los dos tests de comportamiento actual, `core/tests/mcp/mcpRegistry.spec.ts:224` y `:240`, hay que ajustarlos o acotarlos al primer fallo).

## Dependencias

- Es el paso 4 del Plan de **ISSUE-16**, que ya lo menciona como «reintento acotado de providers dinámicos»; este issue **no repite** ese plan y se centra solo en el reintento con backoff. El resto de ISSUE-16 (`reason`, corrección de `unknown_tool`, evento de UI) queda allí.
- Se apoya en lo que decisión `/mcp reload` de ISSUE-12 ya dejó: la recuperación existe, el problema es que es la única.
