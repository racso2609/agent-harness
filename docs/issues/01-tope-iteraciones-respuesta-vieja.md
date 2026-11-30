# ISSUE-01 — Tope de iteraciones devuelve texto viejo como respuesta

Prioridad: P1 · Área: core · Estado: cerrado · hecho: `96cede6`

## Síntoma

Al agotar `tools.maxIterations` justo después de ejecutar tools, el turno devuelve como respuesta el último texto que el modelo emitió **antes** de las tools. Ese texto suele ser «ahora escribo el fichero» o «voy a lanzar los tests», nunca el resultado.

## Evidencia

- `core/src/session/SessionManager.ts:1114` — `lastText = result.turn.text` se asigna antes de ejecutar las tools.
- `core/src/session/SessionManager.ts:1160-1171` — las tools corren al final del bucle y sus resultados se meten en `history`.
- `core/src/session/SessionManager.ts:1174-1183` — salida del bucle: `text: lastText || "Stopped: maximum tool iterations reached"` con `outcome.status: "incomplete"`.
- `core/src/session/SessionManager.ts:489-502` — `save()` no persiste `outcome`; el historial queda como un turno normal.
- `cli/src/MainLoop.ts:488-490` — el CLI pinta `text` como respuesta autoritativa.

## Impacto

Revisión o tarea multi-paso terminada a medias, pero presentada al usuario como una respuesta cerrada. Tras `/resume` no hay señal de que faltara trabajo: el modelo siguiente ve un turno completado.

## Plan

1. Diferenciar `lastText` del texto final: al salir por el tope, no reutilizar el texto previo a las tools.
2. Tras la última iteración ejecutada, hacer **una** llamada extra al modelo sin tools (o con un prompt explícito `respond now with the final result`) para que produzca la respuesta final con los resultados ya en `history`. Presupuesto: 1 llamada, no una iteración más del bucle de tools.
3. Si esa llamada falla o vuelve vacía, devolver un texto sintético explícito (`Stopped: maximum tool iterations reached; N tool results were applied`) y conservar `outcome: incomplete`.
4. Persistir `outcome` en `SessionRecord` (lo necesita también ISSUE-09) y hacer que el CLI pinte el aviso de cierre aunque haya texto.

## Criterio de cierre

- Un test con `maxIterations: 1`, un modelo que devuelve texto + `writeFile`, y un modelo final que devuelve `done`: la respuesta es `done`, no el texto previo a la tool.
- Otro test con el modelo final vacío: la respuesta empieza por `Stopped:` y `outcome.status === "incomplete"`.
- Tras guardar y `load()`, el `outcome` del turno sigue disponible en el record.

## Tests

`core/tests/session/SessionManager.spec.ts` (nuevos casos de tope) y `cli/tests/ui/outcome.spec.ts` (aviso con texto presente).

## Dependencias

Compartido con ISSUE-02 y ISSUE-09 (persistencia de `outcome`).
