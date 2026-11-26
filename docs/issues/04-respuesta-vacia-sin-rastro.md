# ISSUE-04 — Respuesta vacía sin rastro

Prioridad: P2 · Área: core · Estado: abierto

## Síntoma

Si el gateway devuelve una respuesta sin texto y sin tool calls, el loop reintenta `maxIterations` veces sin añadir nada al historial (petición idéntica cada vez). Si sigue vacía, devuelve `Stopped: the model returned an empty response`, texto que no se persiste ni se distingue en el transcript tras `/resume`.

## Evidencia

- `core/src/session/SessionManager.ts:1123-1130` — `continue` sin `history.push` ni delay/backoff.
- `core/src/session/SessionManager.ts:1132-1134` — «The empty answer is not persisted».
- `core/src/session/SessionManager.ts:1147-1157` — texto sintético con `outcome.incomplete`, nunca metido en `history`.
- `core/tests/providers/openai.spec.ts:189-208` — stream normal sin `finish_reason` da `"other"`, que agrava ISSUE-03.

## Impacto

Varias llamadas pagadas por nada, y después de `/resume` el usuario ve solo su prompt: no hay constancia de que el turno falló.

## Plan

1. Separar el presupuesto de reintentos vacíos de `tools.maxIterations` (p. ej. `tools.emptyRetries`, default 2) y añadir backoff corto; un `maxIterations: 1` no debe implicar cero reintentos si la config no lo pide.
2. Registrar cada respuesta vacía como evento (`logger.warn` ya existe) y añadir un único mensaje de sistema al historial cuando se agote, con el texto del fallo y el motivo.
3. Persistir `outcome` (ISSUE-01) y hacer que `conversation()` no oculte ese mensaje de sistema de fallo (los filtros actuales esconden `system` salvo persona/compactación).

## Criterio de cierre

- Test: gateway vacío 3 veces con `emptyRetries: 2` → exactamente 3 llamadas al provider, una línea de sistema en `history`, `outcome.status === "incomplete"`.
- Test: `load()` del record → el mensaje de sistema de fallo aparece en `conversation()`.

## Tests

`core/tests/session/SessionManager.spec.ts`.

## Dependencias

ISSUE-01.
