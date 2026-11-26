# ISSUE-07 — `shell`: timeout duro sin reanudación

Prioridad: P1 · Área: core · Estado: abierto

## Síntoma

`ShellTool` mata el proceso a los 30 s por defecto con SIGKILL, sin job id, sin modo background y sin forma de retomar. Además conserva la **cabeza** de la salida (32 KB) y descarta la cola, justo donde suelen estar los fallos de un test o de un build.

## Evidencia

- `core/src/tools/shell.ts:65` — `timeoutMs ?? 30_000`.
- `core/src/tools/shell.ts:141-154` — `append()` descarta todo lo que llegue después de `maxOutputBytes`.
- `core/src/tools/shell.ts:156-169` — `kill()` usa `SIGKILL` directo; `onAbort` marca `timedOut = true`, así que una cancelación se reporta como timeout.
- `core/src/tools/shell.ts:171-174,201-217` — timer, mensaje `Command timed out` y resultado final.
- `core/src/tools/index.ts` — `ShellTool` se construye con los valores de `config.tools.shell` (`configuration/index.ts:173-174`).

## Impacto

Tests/compilados largos mueren a mitad, sin log completo y sin reanudación. Es la causa directa de los timeouts de code review que se repiten en `TO_INVESTIGATE.md`.

## Plan

1. Separar cancelación de timeout en el tool result (`isError`, `reason: "cancelled" | "timeout" | "exit"`) para no mentir sobre el motivo.
2. Escalada de señales: SIGTERM → gracia configurable → SIGKILL, reutilizando `core/src/mcp/killTree.ts` en vez de `process.kill(-pid, "SIGKILL")` directo.
3. Retener salida en ring-buffer (cola, no cabeza) y escribir el log completo a un fichero bajo `.racso-harness/artifacts/<sessionId>/shell-<id>.log`, con la ruta en el `ToolResult`.
4. Añadir `background: true` en los args: el tool devuelve `jobId` de inmediato, el proceso sigue vivo y un tool `pollJob(jobId)`/`readJobLog(jobId)` permite retomar. El job sobrevive al turno (ver ISSUE-20 para el servicio que lo vigila).
5. El valor por defecto de `timeoutMs` debe documentarse como «timeout de primer plano»; los comandos que el modelo sepa largos deben lanzarse en background.

## Criterio de cierre

- Test: comando que escribe 64 KB con `maxOutputBytes: 1024` → el resultado contiene el **final** y la ruta del log completo existe.
- Test: abort explícito → `result.reason === "cancelled"`, no `Command timed out`.
- Test de integración: `background: true` con un comando de 2 s → respuesta inmediata con `jobId`; `pollJob` devuelve `running` y después `done` con la salida.

## Tests

`core/tests/tools/shell.spec.ts` y nuevos tests de job.

## Dependencias

ISSUE-20 (watcher/servicio de jobs) para la persistencia y retomada entre sesiones; los pasos 1–3 son independientes.
