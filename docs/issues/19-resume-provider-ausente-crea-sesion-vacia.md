# ISSUE-19 — Resume con provider ido crea sesión vacía

Prioridad: P2 · Área: cli · Estado: abierto

## Síntoma

`resolveSession()` valida que el id exista en el store, pero `load()` puede devolver `false` porque el provider o el modelo ya no están en la config. `initialize()` interpreta eso como «no hay sesión que cargar» y crea una nueva, con id nuevo y transcript vacío, sin avisar.

## Evidencia

- `cli/src/MainLoop.ts:267-285` — `resolveResume()` comprueba solo `resolveSession(target)`.
- `core/src/session/SessionManager.ts:365-370` — `if (!providerConfig) return false; ... if (!provider.setModel(record.model)) return false`.
- `core/src/session/SessionManager.ts:350-356` — `const resumed = ... && await load(); if (!resumed) { applySystemPrompt(); save(); }`: guarda una sesión nueva.
- `core/src/session/SessionManager.ts:428` — `injectMemoryContext()` tras load, pero no hay `save()` posterior; el bloque refresco vive solo en memoria.

## Impacto

El usuario pide `/resume` o `--resume <id>`, ve una pantalla vacía y cree que perdió la sesión. Si además la config se corrompió (ISSUE-18), el fallo se propaga sin diagnóstico.

## Plan

1. Separar `load()` en tres resultados: `ok`, `not_found`, `unavailable(reason)`; `initialize()` debe relanzar un error de uso con el motivo (`provider 'x' no longer configured`, `model 'y' unavailable`) en vez de crear sesión nueva.
2. `resolveResume()` puede seguir validando el id, pero el arranque debe fallar antes de pintar el logo si `load()` no puede honrarlo, igual que ya hace con un id que no resuelve.
3. Ofrecer recuperación explícita: `--resume <id> --provider <otro>` o un aviso que diga qué falta en la config.
4. Guardar después de `injectMemoryContext()` en la rama de resume para que el bloque de memoria no se pierda al siguiente reinicio.

## Criterio de cierre

- Test: sesión grabada con provider `old`, config sin ese provider → `start()` lanza `UsageError` con el nombre del provider; no se crea ningún fichero nuevo.
- Test: con `--provider` de rescate → carga el historial completo.
- Test: `load()` + `injectMemoryContext()` → el record guardado contiene el bloque de memoria.

## Tests

`core/tests/session/SessionManager.spec.ts`, `cli/tests/MainLoop.spec.ts`.

## Dependencias

ISSUE-18 (config corrupta).
