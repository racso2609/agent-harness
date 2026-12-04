# Journal — Timeout del hijo conserva sus hallazgos (core/cli)

Cuerpo íntegro del ISSUE-08 del review del harness (2026-12-04), movido aquí desde `docs/issues/` al cerrarlo.

### ISSUE-08 — Timeout del hijo pierde sus hallazgos

## Síntoma

Al alcanzar `childTimeoutMs`, el `AbortController` aborta y solo sobrevive el string de error. El trabajo que el hijo ya había hecho (lecturas, diffs, conclusions parciales) vivía en su `history` en memoria y nunca se escribe ni se entrega al padre.

## Evidencia

- `core/src/session/spawn.ts:356-365` — `setTimeout(() => job.controller.abort(new SpawnTimeoutError()), timeoutMs)`.
- `core/src/session/SessionManager.ts:819` — `child.ask(fullPrompt, undefined, { signal })`: sin `onEvent`, así que streaming y tool calls del hijo no llegan a ningún sitio observable.
- `core/src/session/SessionManager.ts:1053-1067` — `ask()` persiste solo al final; un abort lanza en `:1104` o en el provider, antes de `save()`.
- `core/src/session/spawn.ts:287-304` — solo `job.error` se guarda; no hay artefacto, ni transcripción, ni resumen de lo encontrado.

## Impacto

El padre recibe «Spawn timed out» y no tiene nada que retomar. Coincide literalmente con la nota de `TO_INVESTIGATE.md`: «nos quedamos sin contexto del hijo… necesitamos un logging o historial del child para retomar de donde dejó».

## Plan

1. Dar al hijo un `onEvent` que escriba cada evento a un log incremental en disco (artifact por `spawnId`), con ruta de escritura acotada y saneada como `ensureResultArtifact`.
2. Persistir el `history` del hijo en su propia sesión en cada resultado de tool (no solo al final de `ask()`), o al menos en el `abort` handler. La sesión hija ya existe con `parentId`.
3. En timeout/cancel, forzar un `summary` de lo hecho: últimos N eventos + tools ejecutadas + ruta del log, y ponerlo en `SpawnHandle.error`/`summary`.
4. Entregar esa ruta al padre en `formatSpawnResult()` aunque el estado sea `error`, con instrucción explícita de leer el log antes de repetir trabajo.
5. Diferenciar `timeout` de `error` en `SpawnStatus` (hoy ambos colapsan en `"error"`, `spawn.ts:296-303`) para que el padre sepa que un retry con más presupuesto tiene sentido.

## Criterio de cierre

- Test: hijo que ejecuta dos tools y luego recibe abort → el fichero de log contiene ambas tool calls y el handle.error incluye la ruta.
- Test: `status === "timedOut"` distinto de `error` genérico.
- Test de resume: tras reiniciar, el padre puede leer el log del hijo abortado desde la sesión persistida.

## Tests

`core/tests/session/spawn.spec.ts` y `core/tests/session/SessionManager.spec.ts`.

## Dependencias

ISSUE-14 (persistencia parcial) e ISSUE-20 (retomar el trabajo).

hecho: `ebb6cb7`; log JSONL por `spawnId` con ruta validada como artifact, `timedOut` distinto de `error`, tools ejecutadas en el error y en el summary, entrega de la ruta al padre también para timeout, y tests de log, resume y contrato.
