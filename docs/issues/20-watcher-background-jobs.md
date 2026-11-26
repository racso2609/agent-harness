# ISSUE-20 — Sin watcher ni trabajo en segundo plano

Prioridad: P1 · Área: both · Estado: abierto

## Síntoma

No existe ningún servicio que vigile operaciones largas. `ShellTool.execute` es un único `Promise` que se resuelve o se mata; `SpawnManager.run` guarda solo el texto final del hijo. Cuando hay timeout, no hay job al que volver y el contexto del trabajo queda en la memoria del proceso que murió.

## Evidencia

- `core/src/tools/shell.ts:96-219` — un `Promise` con timer y `kill()`, sin `jobId` ni persistencia.
- `core/src/session/spawn.ts:273-305` — `job.result = response.text` y `settle()`; no hay log incrementa l ni reanudación.
- `core/src/session/SessionManager.ts:819` — hijo sin `onEvent`.
- `TO_INVESTIGATE.md:22-26` — nota del usuario: watcher para procesos largos, retomar conversación desde ahí, delegar acciones a segundo plano, logging/historial del hijo antes de terminar.

## Impacto

Cada review larga o compilación que pasa de 30 s (shell) o 300 s (hijo) se convierte en pérdida de trabajo. El agente no puede «seguir desde donde lo dejó» porque no existe el sitio donde se dejó.

## Plan

1. Definir un contrato mínimo `JobHandle` en `core/src/contract.ts`: `id`, `kind: "shell" | "spawn"`, `status`, `startedAt`, `updatedAt`, `logPath`, `resultPath`, `ownerSessionId`. Debe ser serializable y persistirse en el `SessionRecord`.
2. Implementar `JobStore` con un fichero por job bajo `.racso-harness/jobs/<id>.json` más un log append-only. Escritura atómica según ISSUE-18.
3. `shell` en background crea un job y devuelve `jobId`; un watching loop (en el core, sin UI) actualiza estado y log, y emite eventos por el mismo `onEvent` que ya existe.
4. `spawn` escribe el log del hijo desde el primer evento (ISSUE-08) y registra el job en cuanto arranca, no al asentar.
5. Exponer en la API pública `listJobs()`, `readJobLog(id)`, `waitJob(id, timeout)`, `resumeJob(id)`; en el CLI, comandos `/jobs`, `/job <id>`, `/job resume <id>` y una franja en la TUI para los jobs en marcha.
6. Al arrancar, detectar jobs `running` de un proceso anterior, marcarlos `interrupted` y ofrecer el log (ISSUE-10). No reintentar automáticamente sin pedirlo.

## Criterio de cierre

- Test: lanzar un shell en background, matar el proceso, reiniciar y `readJobLog(id)` devuelve la salida producida antes del corte.
- Test: un hijo que asienta escribe su log incremental antes del settlement.
- Test: `/jobs` lista trabajos `running`/`done`/`interrupted` con `logPath` válido.
- Test: `resumeJob(id)` relanza con el prompt/contexto originales y un job nuevo que enlaza al anterior.

## Tests

`core/tests/jobs/JobStore.spec.ts`, `core/tests/tools/shell.spec.ts`, `cli/tests/commands/CommandRepository.spec.ts`.

## Dependencias

ISSUE-07, ISSUE-08, ISSUE-18. Es el paraguas de las notas de `TO_INVESTIGATE.md`.
