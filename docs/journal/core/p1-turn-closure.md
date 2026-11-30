# Journal — cierre del turno (core)

Cuerpo íntegro de los ISSUE-01/02/03 del review del harness (2026-11-26), movido aquí desde `docs/issues/` al cerrarlos.

### ISSUE-01 — Tope de iteraciones devuelve texto viejo como respuesta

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

hecho: `96cede6`; cierre verificado con `pnpm -r test`, `pnpm -r lint` y `pnpm -r build`.

### ISSUE-02 — Fallo de tool no bloquea la respuesta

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

hecho: `96cede6`; el reintento se inyecta como mensaje `unprompted` y el cierre con errores residuales sustituye el texto optimista.

### ISSUE-03 — `finishReason` truncado cuenta como respuesta final

## Síntoma

`length`, `contentFilter` y `other` se tratan igual que `stop`: si no hay tool calls, el contenido recibido se devuelve como respuesta final aunque el modelo haya sido cortado por límite de tokens o filtrado.

## Evidencia

- `core/src/session/SessionManager.ts:1139` — única condición de cierre: `finishReason !== "toolCalls" || toolCalls.length === 0`.
- `core/src/providers/openai.ts:28-41` — razones desconocidas y streams sin `finish_reason` mapean a `"other"`.
- `core/src/providers/openai.ts:219-227` — si hay tool calls, `effectiveFinishReason` se fuerza a `"toolCalls"` aunque el stream viniera con `length`; unos argumentos truncados pueden ejecutarse como si fueran completos.
- `openai.ts:152-198` — chunks SSE ilegibles se loguean en `debug` (invisible con el nivel por defecto) y se descartan.

## Impacto

Respuestas cortadas a mitad de frase presentadas como terminadas; herramientas ejecutadas con JSON de argumentos incompleto. Es otra forma de «el agente se quita a mitad» sin que nadie lo diga.

## Plan

1. Extender `FinishReason` con el truncate/filter diferenciado y dejar `"other"` solo para razones realmente desconocidas. Un stream sin `finish_reason` explícito no debe mapear a `"other"` si terminó limpio.
2. En `runAgentLoop`, `length` y `contentFilter` → no cierre del turno: continuar con una llamada de continuación (`Continue exactly where you stopped`) con presupuesto propio, y si no hay más hueco, devolver `outcome: incomplete` con texto explícito.
3. No ejecutar tool calls cuando `finishReason === "length"` y los argumentos están incompletos: validar JSON antes de `ToolRegistry.execute` (ya existe `parseError`) y markar el motivo como truncado, no como JSON inválido del modelo.
4. Elevar a `warn` los chunks SSE ilegibles y contarlos; si todos los chunks de una respuesta fallaron, la respuesta es vacía (ISSUE-04), no un éxito.

## Criterio de cierre

- Test de provider: stream con `finish_reason: "length"` → `turn.finishReason === "length"` (no `"other"` ni `"toolCalls"` falso).
- Test de loop: mismo stream → se hace la llamada de continuación o se devuelve `incomplete`; nunca un `completed` con texto cortado.
- Test: tool call con argumentos truncados → no se ejecuta y el error dice `truncated arguments`.

## Tests

`core/tests/providers/openai.spec.ts` y `core/tests/session/SessionManager.spec.ts`.

## Dependencias

ISSUE-01 (llamada final / texto sintético).

hecho: `96cede6`; `finish_reason` ausente mapea a `stop`, `length`/`contentFilter` se preservan y los chunks ilegibles cuentan en `ChatResult.malformedChunks`.
