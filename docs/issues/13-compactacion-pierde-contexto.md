# ISSUE-13 — Compactación pierde el contexto antiguo

Prioridad: P1 · Área: core · Estado: abierto

## Síntoma

Hay dos problemas acoplados: el auto-compact no dispara con mensajes grandes (exige más de 350 mensajes), y cuando dispara descarta el resumen anterior y conserva solo los primeros 500 caracteres de cada mensaje plegado. Las instrucciones dadas al principio de la sesión se pierden de forma duradera.

## Evidencia

- `core/src/configuration/index.ts:163` — `compactThreshold ??= 350`.
- `core/src/session/history.ts:88` — `if (conversation.length <= compactThreshold) return { history, summary: "", title: "" }`.
- `core/src/session/history.ts:81-85` — el bloque `[Memoria previa compactada]` se descarta en cada pasada.
- `core/src/session/history.ts:24-34` — 500 chars por mensaje y `break` al llenar el budget; el `"…"` final marca mensajes omitidos, no bodies truncados.
- `core/src/session/SessionManager.ts:1616-1625` — `maybeAutoCompact()` depende de `contextWindow` del catálogo; si falta, `contextUsage = 0` y nunca compacta.

## Impacto

En sesiones largas de review el agente olvida el alcance, el formato pedido o las restricciones iniciales; empieza a contradictecirse. Si el contexto se llena antes del compact, el provider devuelve `length` (ISSUE-03).

## Plan

1. Cambiar el disparador de compactación a tokens estimados **reales** del historial, no número de mensajes: `estimateHistoryTokens` debe contar `toolCalls`, `reasoning` y resultados de tools (ISSUE-22).
2. Hacer la compactación incremental: al plegar, el resumen nuevo debe incluir el resumen anterior además de los mensajes salientes, con un budget repartido. Si no cabe, conservar al menos una versión acortada del resumen previo; nunca descartarlo sin más.
3. Elevar el recorte de 500 chars a una política con cola y marcadores (`[recortado N chars]`) para conservar el final de los tool results.
4. Si `contextWindow` es desconocido, usar la estimación de tokens en vez de desactivar el auto-compact.
5. Validar `autoCompactThreshold`/`compactThreshold` en config: valores fuera de rango deben avisar, no causar compactación en cada turno o nunca.

## Criterio de cierre

- Test: 12 mensajes grandes con pocos tokens de ventana → se compacta (hoy no).
- Test: tres compactaciones sucesivas → una restricción del primer mensaje sigue presente en el bloque de memoria.
- Test: tool result de 5000 chars → el resumen conserva el tramo final con marcador de recorte.
- Test: modelo sin `context_length` en el catálogo → `maybeAutoCompact()` usa la estimación y compacta.

## Tests

`core/tests/session/history.spec.ts`, `core/tests/session/SessionManager.spec.ts`.

## Dependencias

ISSUE-22 (estimación de tokens) para la métrica correcta.
