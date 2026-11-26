# ISSUE-16 — Errores de tool disfrazados de respuesta

Prioridad: P2 · Área: core · Estado: abierto

## Síntoma

Herramienta desconocida, excepción lanzada por una tool y falta de approval handler se convierten en un string que el modelo puede ignorar. En el caso del approval, la negación solo se registra con `logger.warn`, invisible con el nivel por defecto, y el agente interpreta que la herramienta «no funciona».

## Evidencia

- `core/src/tools/ToolRegistry.ts:66-68` — tool desconocida → `{ output: "Unknown tool: X", isError: true }`.
- `core/src/tools/ToolRegistry.ts:75-82` — excepciones swallowed en un string; sin reintento.
- `core/src/session/SessionManager.ts:1399-1402` — sin approval handler: `deny` + warn en log.
- `core/src/tools/ToolRegistry.ts:96-113` — un provider dinámico que falla hace que **todas** sus tools desaparezcan para el resto de la sesión, sin reintento (recuperación solo con `/mcp reload`, ISSUE-12).

## Impacto

El agente responde que no pudo hacerlo (o peor, que lo hizo) sin que el usuario sepa si fue un fallo técnico, una política de aprobación o un nombre mal escrito.

## Plan

1. Distinguir en `ToolResult` las causas `unknown_tool`, `threw`, `denied`, `provider_unavailable`, con un campo `reason` además de `isError`.
2. Para `unknown_tool`, pedir corrección al modelo con la lista de nombres disponibles en el propio error; hay una iteración de gracia (ISSUE-02).
3. Para `denied` por falta de handler, error explícito que diga «no approval handler installed», y mostrarlo también como evento de UI, no solo en log.
4. Reintento acotado de providers dinámicos: marcar `brokenProviders` con timestamp y reintentar discovery tras un backoff o al recibir `/mcp reload`.
5. Sanitizar los mensajes de error para no filtrar secretos (ya hay `core/src/memory/redact.ts` y `core/TODO.md` §Herramientas).

## Criterio de cierre

- Test: tool desconocida → `result.reason === "unknown_tool"` y el error lista las tools válidas.
- Test: approval sin handler → evento visible en UI con el motivo.
- Test: provider que falla una vez → sus tools vuelven a aparecer tras el backoff sin reiniciar.

## Tests

`core/tests/tools/ToolRegistry.spec.ts`, `core/tests/session/SessionManager.spec.ts`.

## Dependencias

ISSUE-02, ISSUE-12.
