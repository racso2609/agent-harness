# ISSUE-03 — `finishReason` truncado cuenta como respuesta final

Prioridad: P1 · Área: core · Estado: cerrado · hecho: `96cede6`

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
