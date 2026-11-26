# ISSUE-05 — Auto-continuación al final del turno muerta

Prioridad: P1 · Área: cli · Estado: cerrado · hecho: `09ddff6`

## Síntoma

Cuando un hijo termina **mientras el padre está en un turno**, el trabajo que dejó debería generar un turno automático al cerrar el actual. Ese camino está inalcanzable: `maybeContinue()` se llama antes de liberar `turnInFlight`.

## Evidencia

- `cli/src/MainLoop.ts:506` — `this.maybeContinue({ userPrompt: userPrompt && delivered })`.
- `cli/src/MainLoop.ts:518` — `this.turnInFlight = false` ocurre **después**.
- `cli/src/MainLoop.ts:405-407` — `isWaitingForPrompt()` exige `!this.turnInFlight && this.pending !== null && this.queue.length === 0`.
- `cli/src/ui/continuation.ts:100` — con `waitingForPrompt === false`, `continuationDecision` devuelve `no` sin encolar nada.
- El comentario de `MainLoop.ts:502-505` dice explícitamente que ese es el momento de juzgar el settle.

## Impacto

El work-left-by-children se queda en `undelivered` hasta que el usuario escribe otra vez. Es exactamente el comportamiento que `cli/TODO.md` §P6 quería evitar.

## Plan

1. Mover `this.turnInFlight = false` **antes** de `maybeContinue()` (y antes del render de `turnEnd` si este puede lanzar), manteniendo el `try/catch` para que un fallo no deje el flag colgado.
2. `pending` ya fue consumido por `nextPrompt()` al tomar el turno, así que tampoco puede satisfacer `isWaitingForPrompt()`. Ampliar el criterio para el cierre de turno: permitir decisión de continuación cuando el turno acabó y no hay prompt del usuario en la cola, sin exigir un `pending` vivo.
3. Hacer que `continuationDecision` reciba una señal explícita (`atTurnEnd`) en vez de inferirlo de un estado imposible; conservar la regla de que un prompt del usuario en cola gana.
4. Añadir `maybeContinue()` al `catch` de `MainLoop.ts:520-526` para que un turno que lanza no se lleve por delante los hijos que asentaron durante él.

## Criterio de cierre

- Test con `MainLoop` y `UiAdapter` falso: hijo asienta durante `ask()`, el turno termina y se encola un prompt `continuation` sin que el usuario escriba.
- Test: prompt del usuario en cola durante el turno → no se encola continuación (el usuario gana).
- Test: `ask()` lanza con un hijo asentado → se evalúa la continuación y el flag `turnInFlight` queda en `false`.

## Tests

`cli/tests/ui/continuation.spec.ts` (decisión pura) y `cli/tests/MainLoop.spec.ts` o el equivalente de cableado que exista.

## Dependencias

ISSUE-06 (mismo camino de continuación).
