# ISSUE-17 — Agente inexistente cae al `default`

Prioridad: P2 · Área: core · Estado: abierto

## Síntoma

Si un `spawn` pide un agente que no existe (typo, definición borrada), `resolveAgent()` avisa por log y devuelve el agente por defecto. El `SpawnHandle` sigue diciendo el id solicitado, así que el padre cree que la revisión la hizo el especialista.

## Evidencia

- `core/src/session/SessionManager.ts:1707-1712` — `logger.warn('Unknown agent "${agentId}", using default')` + `builtInDefaultAgent()`.
- `core/src/session/SessionManager.ts:809` — el runner inicializa al hijo con `agentId` pedido; el warning ocurre dentro de `initialize()`.
- `core/src/tools/spawn.ts:71-75` — el texto de vuelta al modelo anuncia el agente pedido.
- `core/src/session/SessionManager.ts:661` — otra ruta de resolve con warning similar.

## Impacto

Una revisión «la hizo el code-reviewer» pero corrió con el persona, tools y `maxIterations` del default. El fallback puede carecer de `readFile`/`shell` y no hacer el trabajo en absoluto.

## Plan

1. Decidir política: fallback explícito **solo** para el agente `default` del config; un id inexistente en un `spawn` debe fallar con error actionable, no degradarse en silencio.
2. Si se conserva el fallback por compatibilidad en `initialize()`, el `SpawnHandle` debe registrar `agentId` **real** y un campo `requestedAgentId`/`warning`, visible en `formatSpawnResult()`.
3. Validar los ids en `spawn` tool antes de crear el job: devolver al modelo la lista de agentes disponibles y pedir corrección.
4. Hacer visible el warning en la UI (evento de spawn o notice), no solo en `logger.warn`.

## Criterio de cierre

- Test: `spawn` con `agentId: "code-reviewe"` → error al modelo con exhaustive list, sin job creado.
- Test: `initialize()` con agente inexistente → si cae al default, el handle y el record dicen el id real y llevan `requestedAgentId`.
- Test: el notice aparece en el renderer de línea y en la TUI.

## Tests

`core/tests/agents/AgentRegistry.spec.ts`, `core/tests/session/spawn.spec.ts`.

## Dependencias

Ninguna.
