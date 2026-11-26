# ISSUE-06 — Tope de auto-continuación nunca se cuenta

Prioridad: P1 · Área: cli · Estado: cerrado · hecho: `09ddff6`

## Síntoma

`sessions.maxAutoContinuations` (default 5) no limita la vía normal de continuación. El contador solo se incrementa cuando la continuación entra en `queue`, pero en ese momento `enqueue()` hace hand-off directo al `pending` del loop y devuelve antes de contar.

## Evidencia

- `cli/src/MainLoop.ts:330-335` — rama de hand-off directo: resuelve `pending` y `return`.
- `cli/src/MainLoop.ts:336-339` — `queue.push(entry)` y el incremento `autoContinuations += 1` quedan **después** del return.
- `cli/src/MainLoop.ts:405-407` + `cli/src/ui/continuation.ts:100` — la decisión de continuar solo se toma cuando `pending !== null`, que es justo la rama de hand-off.
- `cli/tests/ui/spawnWiring.spec.ts:196-206` — test de forma que fija el incremento en la rama muerta, así que la suite no detecta el fallo.

## Impacto

Cadenas hijo → padre → hijo sin límite, y el aviso `Stopping automatic continuation...` nunca aparece. Las pruebas de humo de §P6 no pueden fallar aunque el tope esté roto.

## Plan

1. Mover el incremento al punto en que la continuación **realmente se entrega al loop**, cubriendo las dos ramas de `enqueue()` (hand-off y cola). El contador debe significar «turnos automáticos iniciados», no «entradas en la cola».
2. Actualizar el test de forma de `spawnWiring.spec.ts` y, mejor, sustituirlo por un test de comportamiento: 6 asentos sucesivos con el loop aparcado → 5 continuaciones y el aviso de tope en la sexta.
3. Asegurar que `enqueueFromUser()` sigue resetting el contador (`MainLoop.ts:347`) solo para prompts del usuario reales, no para el `CONTINUATION_PROMPT`.

## Criterio de cierre

- Test de comportamiento con `maxAutoContinuations: 2`: tres batches de hijos que asientan con el loop aparcado → exactamente dos turnos automáticos; el tercero solo produce el aviso de tope.
- Test: un prompt del usuario entre medias reinicia el presupuesto a 0.

## Tests

`cli/tests/ui/continuation.spec.ts` y `cli/tests/ui/spawnWiring.spec.ts` (reemplazar la aserción de forma por una de comportamiento).

## Dependencias

Ninguna; comparte camino con ISSUE-05.
