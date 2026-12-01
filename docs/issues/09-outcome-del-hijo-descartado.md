# ISSUE-09 — `outcome` del hijo se descarta

Prioridad: P1 · Área: core · Estado: cerrado · hecho: `e6d4f2c`

Cuerpo movido a `docs/journal/core/p1-turn-closure-18-09.md` al cerrar.

## Síntoma

El runner del hijo devuelve un `AgentResponse` con `outcome` (`incomplete`, `toolError`, con `pending`/`next`), pero `SpawnManager` copia solo `response.text`. El handle dice `done` aunque el hijo haya terminado por el tope de iteraciones o con tools fallidas.

## Evidencia

- `core/src/session/spawn.ts:277-286` — `job.result = response.text`; `response.outcome` se ignora.
- `core/src/types/providers.ts:43-49` — `AgentResponse.outcome?: TurnOutcome` existe.
- `core/src/session/SessionManager.ts:1174-1183` — el hijo sí produce `outcome: incomplete` al agotar iteraciones.
- `core/src/session/SessionManager.ts:877-924` — `formatSpawnResult()` decide el cuerpo solo por `status`/`result`/`error`.

## Impacto

El padre recibe «todo bien» con un informe que el propio hijo marcó como incompleto, y la lógica de continuación (`continuation.ts:52-53`) cuenta ese hijo como trabajo válido. Se propaga el fallo hacia arriba sin que nadie lo vea.

## Plan

1. Añadir `outcome?: TurnOutcome` a `SpawnJob` y `SpawnHandle` (contrato público en `core/src/contract.ts` y serialización en `SessionRecord.spawns`).
2. Copiar `response.outcome` en `settle()` y hacer que `status` distinga `done` de `done-incomplete` sin romper `SpawnStatus`: basta con `outcome.status !== "completed"` en el handle.
3. `formatSpawnResult()` debe anteponer el pending/next del hijo al informe, para que el padre vea lo que queda, no solo lo que se escribió.
4. `leftWork()` en `cli/src/ui/continuation.ts:52-53` debe tener en cuenta el `outcome` del hijo: un hijo `done` pero `incomplete` es trabajo pendiente, no trabajo cerrado.

## Criterio de cierre

- Test: hijo con `maxIterations: 1` que devuelve `outcome.incomplete` → handle con `outcome.status === "incomplete"` y el mensaje al padre contiene `finish the turn within tools.maxIterations`.
- Test: tras `load()` de la sesión, el `outcome` del handle se conserva.
- Test de continuación: ese hijo cuenta como `hasPendingWork === true`.

## Tests

`core/tests/session/spawn.spec.ts`, `core/tests/session/SessionManager.spec.ts`, `cli/tests/ui/continuation.spec.ts`.

## Dependencias

ISSUE-01 (persistencia de `outcome` en el turno).
