# ISSUE-10 — Hijos `running` tras reinicio

Prioridad: P2 · Área: both · Estado: abierto

## Síntoma

Un hijo en vuelo cuando muere el proceso queda con `status: "running"` en el JSON de sesión para siempre. `load()` lo trata como historia irrecuperable: sin resultado, sin error, sin artefacto y sin cancelación posible. `shutdown()` no aborta a los hijos antes de guardar y salir.

## Evidencia

- `core/src/session/SessionManager.ts:383-385` — comentario explícito: «Children from a previous run are history only: they cannot be reattached».
- `core/src/session/SessionManager.ts:401-405` — solo `done`/`error` se re-encolan como pendientes.
- `cli/src/MainLoop.ts:574-614` — `shutdown()` guarda y cierra MCP, pero nunca llama `cancelSpawn()`.
- `core/src/contract.ts:156-164` — `cancelSpawn()` documentado como `false` para hijos restaurados.

## Impacto

El usuario ve un hijo «en marcha» en la franja de progreso que nunca termina, y no hay forma de saber qué estaba haciendo ni de relanzarlo con contexto.

## Plan

1. `shutdown()` debe cancelar todos los hijos `running` con `cancelSpawn()` antes de `save()`, esperando un plazo corto y acotado para que el settlement se persista como `cancelled`.
2. `load()` debe normalizar los `running` huérfanos a un estado terminal nuevo (`interrupted`) con `finishedAt` y un resumen que diga que el proceso murió. No dejar estados no terminales en disco.
3. Exponer en `listSpawns()`/`status` si un `interrupted` tiene log parcial (ISSUE-08); relanzarlo ya lo cubre `/retry [spawnId]` (ver `docs/journal/core/p1-spawn-retry.md`).
4. Cuidado con `/resume`: el manager vivo actual (`this.spawns`) no se reinicia al cargar otra sesión; los listeners pueden seguir escribiendo los hijos de la sesión anterior en la nueva. Reiniciar el `SpawnManager` en `load()` o filtrar por `sessionId`.

## Criterio de cierre

- Test: `shutdown()` con un hijo en vuelo → el record guardado dice `cancelled` (no `running`) dentro del plazo.
- Test: `load()` de un record con `running` huérfano → el handle sale `interrupted` y aparece en `listSpawns()` con resumen.
- Test: `/resume` de A a B con un hijo de A asentando afterwards → el handle no aparece en la sesión B.

## Tests

`core/tests/session/spawn.spec.ts`, `cli/tests/MainLoop.spec.ts`.

## Dependencias

ISSUE-08 (log parcial y artefacto).
