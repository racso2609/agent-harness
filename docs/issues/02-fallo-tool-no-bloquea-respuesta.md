# ISSUE-02 — Fallo de tool no bloquea la respuesta

Prioridad: P1 · Área: core · Estado: cerrado · hecho: `96cede6`

## Síntoma

Una herramienta falla (archivo no encontrado, comando rechazado, tool desconocida), el error se mete en el historial como `[tool error] ...` y el modelo puede responder igualmente «listo». El `outcome: toolError` es solo metadata advisory que el CLI pinta como una línea al final; el texto sigue siendo la respuesta principal.

## Evidencia

- `core/src/session/SessionManager.ts:1160-1170` — `failedTools.push(call.name)` y el mensaje de error entra en `history`.
- `core/src/session/SessionManager.ts:1188-1198` — `outcomeOf()` marca `toolError` o `completed`; en ningún caso impide el `return` de `:1139-1145`.
- `cli/src/MainLoop.ts:488-490` — `text` se renderiza como `answer` antes del cierre.

## Impacto

El usuario cree que la operación se completó. En un review, una tool de lectura que falló significa que el revisor no vio el archivo y aun así emite conclusiones.

## Plan

1. Decidir la política: los fallos de tool **deben** forzar una iteración más con el error a la vista, hasta un pequeño presupuesto de reintentos (p. ej. 1 por tool, distinto de `maxIterations`), en vez de dejar que el modelo cierre el turno libremente.
2. El reintento se envía al modelo con una instrucción explícita: `the following tools failed; retry them or explain precisely what could not be done`.
3. Agotado el presupuesto, `outcome.status: "toolError"` debe ir acompañado de un `text` que diga qué no se pudo hacer; no reutilizar un texto optimista anterior (misma causa que ISSUE-01).
4. Corregir `outcomeOf()`: hoy marca `toolError` incluso si el modelo recuperó el trabajo tras un fallo anterior. El estado debe reflejar el **resultado del turno**, no el histórico de errores.
5. Persistir `outcome` en el record (ISSUE-01) y mostrarlo en el cierre del CLI.

## Criterio de cierre

- Test: tool que falla una vez y funciona al reintentar → la respuesta contiene el resultado del reintento y `outcome.status === "completed"`.
- Test: tool que falla siempre → `outcome.status === "toolError"`, el texto nombra la tool fallida y no afirma éxito.
- Test: fallo temprano seguido de éxito → no hay `toolError` residual.

## Tests

`core/tests/session/SessionManager.spec.ts`.

## Dependencias

ISSUE-01 (texto final y persistencia de `outcome`).
