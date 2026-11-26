# ISSUE-12 — MCP: timeout fijo y sin reintento

Prioridad: P2 · Área: core · Estado: abierto

## Síntoma

Un servidor MCP que tarda más de 10 s en arrancar o más de 60 s en una llamada queda marcado como fallido. No hay reintento automático: hace falta `/mcp reload`. Las llamadas por encima de 4 por servidor hacen cola, lo que aumenta la probabilidad de timeout.

## Evidencia

- `core/src/mcp/McpManager.ts:56-59` — `10_000`, `60_000`, `4` como defaults.
- `core/src/mcp/McpManager.ts:223-230` — valores aplicados; `CallLimiter` por servidor.
- `core/src/mcp/McpManager.ts:429-430` — `entry.failure` se guarda y solo se limpia en `:349` (`invalidate`/`reload`).
- `core/src/mcp/McpConnection.ts:217-258` — en timeout/error devuelve un string de error; el contenido parcial no se conserva.

## Impacto

Una herramienta remota que el agente necesita desaparece del turno siguiente sin aviso visible, o devuelve un error sin salida útil. El agente no puede completar la tarea y no sabe por qué.

## Plan

1. Diferenciar fallo transitorio (timeout de red, 5xx) de fallo de configuración (comando inexistente, handshake inválido) y reintentar solo el primero con backoff acotado antes de marcar `entry.failure`.
2. Permitir `startupTimeoutMs`/`callTimeoutMs` por servidor, no solo globales, para tools legítimamente lentas.
3. Conservar los `content` parciales recibidos antes del timeout y devolverlos junto al error, con la misma convención de artefacto que ISSUE-07.
4. Hacer visible en la UI el cambio de estado `ready → failed` y el reintento, para que el usuario sepa que la tool no está disponible (hoy solo se ve en `/mcp`).

## Criterio de cierre

- Test: servidor fake que falla una vez y responde al reintento → la tool sigue disponible sin `/mcp reload`.
- Test: timeout de call con contenido parcial → el string de error incluye ese contenido y la ruta del log.
- Test: servidor con `callTimeoutMs` propio respeta su valor, no el global.

## Tests

`core/tests/mcp/McpManager.spec.ts` y `McpConnection.spec.ts`.

## Dependencias

Ninguna; comparte convención de artefactos con ISSUE-07.
