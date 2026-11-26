# ISSUE-22 — Sin serie temporal de consumo

Prioridad: P3 · Área: core · Estado: abierto

## Síntoma

Hay `usage`/`costUsd` acumulados por turno y `status()`, pero la estimación de contexto ignora `toolCalls` y razonamiento, y `getContextTokens()` mide la petición anterior, no el historial actual después de nuevos resultados de tools. No hay forma de ver qué medida (más iteraciones, más hijos, split) afecta al consumo.

## Evidencia

- `core/src/session/history.ts:12-16` — `estimateHistoryTokens` suma solo `message.content.length`.
- `core/src/session/SessionManager.ts:1585-1587` — `getContextTokens() || estimateHistoryTokens(...)`.
- `core/src/providers/openai.ts:300-302` — `lastContextTokens` viene del `usage` del último request.
- `core/src/session/SessionManager.ts:1089-1113` — usage se acumula, pero no se registra por iteración ni se persiste como serie.
- `TO_INVESTIGATE.md:29` — nota: «monitoreo de consumo para poder observar cómo medidas que tomamos afectan el consumo de token».

## Impacto

El auto-compact dispara tarde (ISSUE-13) y no se puede comparar el coste de un review con split frente a uno secuencial más que a ojo. Las decisiones de presupuesto se toman sin datos.

## Plan

1. Corregir `estimateHistoryTokens`: contar `toolCalls` (nombre + arguments), `reasoning` y resultados de tools, con un factor distinto por rol si hace falta. Test de regresión contra un historial sintético.
2. Registrar una muestra por iteración del loop: `{turnId, iteration, promptTokens, completionTokens, costUsd, historyTokens, toolNames}` y persistirla en el `SessionRecord`.
3. Exponer `usageSeries()` en `IHarness` y un comando `/usage` que imprima totales y picos por turno, con desglose de hijos (`parentId`).
4. Añadir `contextUsage` calculado sobre el historial actual para `status()`, no sobre la última petición.

## Criterio de cierre

- Test: historial con 10 tool calls de 1 KB → la estimación crece al menos 10 KB frente al mismo historial sin calls.
- Test: dos turnos → `usageSeries()` devuelve dos entradas con tokens distintos de cero y coste.
- Test: `/usage` imprime el desglose padre/hijo y el pico de `historyTokens`.

## Tests

`core/tests/session/history.spec.ts`, `core/tests/session/SessionManager.spec.ts`, `cli/tests/commands/CommandRepository.spec.ts`.

## Dependencias

Ninguna; ISSUE-13 depende de la corrección del paso 1.
