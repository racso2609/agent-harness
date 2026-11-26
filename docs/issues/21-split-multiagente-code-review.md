# ISSUE-21 — Sin reparto multiagente de reviews

Prioridad: P2 · Área: core · Estado: abierto

## Síntoma

`maxChildren` permite hasta 4 hijos, pero las tools de un turno corren en `for … await` secuencial y el único reparto de trabajo depende de que el modelo decida llamar `spawn`. No hay forma de partir un diff grande por archivos y reunir los informes sin que un solo agente agote su presupuesto.

## Evidencia

- `core/src/session/SessionManager.ts:1160-1171` — ejecución secuencial de tool calls.
- `core/src/configuration/index.ts:180` — `sessions.maxChildren ??= 4`, pero no hay ningún planificador que lo use para dividir trabajo.
- `core/src/tools/spawn.ts` — el modelo decide los prompts; no hay primitiva `splitReview(paths)`.
- `core/TODO.md` §4 — tarea abierta «Ejecutar tool calls en paralelo detrás de un flag».
- `TO_INVESTIGATE.md:28` — nota: «regla de split en codereview múltiples agentes para evitar timeouts».

## Impacto

Un review de un cambio grande se concentra en un agente; el timeout llega antes del informe completo y no hay resultado parcial aprovechable (ISSUE-08).

## Plan

1. Decidir la unidad de reparto: por archivo o por `git diff --name-only <rango>` (el reviewer ya pide un diff declarado en `core/TODO.md` §4). Agrupar archivos por directorio para no crear un hijo por línea.
2. Añadir una tool `splitReview(paths, agentId?)` que valida los paths, crea N hijos con prompts con alcance explícito y devuelve los `spawnId`. Debe reutilizar `spawn`, no duplicar el runner.
3. Reunir los informes con la convención de artefacto (ISSUE-09): cada hijo escribe su informe a disco y el padre recibe resumen + ruta.
4. Habilitar paralelismo real de tool calls detrás de `config.tools.parallel.enabled` (tarea existente en TODO) para que la recopilación no sea el cuello de botella. Los mensajes `tool` deben empujarse en el orden original.
5. Límite superior de hijos por split y aviso cuando el diff excede ese número, con instrucción de agrupar.

## Criterio de cierre

- Test: `splitReview` con 7 archivos y `maxChildren: 4` → 4 hijos, cada prompt nombra su alcance y todos los archivos aparecen exactamente una vez.
- Test: informes largos → el padre recibe rutas de artefacto y no un texto truncado inutilizable.
- Test: con `parallel.enabled: true`, dos `readFile` corren en concurrencia y los mensajes `tool` quedan en orden.

## Tests

`core/tests/tools/splitReview.spec.ts`, `core/tests/session/SessionManager.spec.ts`.

## Dependencias

ISSUE-08, ISSUE-09, ISSUE-20 y la tarea existente de paralelismo en `core/TODO.md` §4.
