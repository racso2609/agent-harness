# Journal — persistencia atómica y outcome de hijos (core)

Cuerpo íntegro de los ISSUE-18/09 del review del harness (2026-11-26), movidos aquí desde `docs/issues/` al cerrarlos.

### ISSUE-18 — Persistencia de sesión no atómica

## Síntoma

`SessionStore.save()` sobrescribe el JSON en el mismo fichero. Un crash o disco lleno a mitad de escritura deja un fichero truncado; `load()` captura cualquier error y devuelve `null`, así que la sesión se lee como «no existe» y desaparece de `list()`.

## Evidencia

- `core/src/session/SessionStore.ts:50-57` — `writeFileSync` directo, sin temp + rename ni fsync.
- `core/src/session/SessionStore.ts:60-94` — `catch { return null }` silencioso (corrupción, permisos, EISDIR se tratan igual).
- `core/src/configuration/index.ts:339-343` — `writeConfig` con el mismo patrón; un fallo puede dejar sin provider config e impedir cargar la sesión (ISSUE-19).

## Impacto

Pérdida silenciosa de la sesión justo después de un timeout o un Ctrl-C, que es cuando más se está escribiendo (ISSUE-14). No hay aviso ni copia de la que recuperarse.

## Plan

1. Escribir a `<id>.json.tmp`, `fsync`, y `rename` atómico al path final; conservar el fichero anterior como `<id>.json.bak` durante una ventana corta.
2. `load()` debe distinguir `missing`, `corrupt` y `unreadable`, y loguear los dos últimos con la ruta. Si existe `.bak` y el principal no parsea, cargar el backup y avisar.
3. Aplicar lo mismo a `writeConfig()` con backup de `config.json`.
4. Añadir un comando de recuperación (`/sessions repair` o similar) que intente el backup y explique qué se perdió.

## Criterio de cierre

- Test: simular `writeFileSync` lanzando en la mitad → el fichero principal sigue siendo el record anterior y existe `.bak`.
- Test: fichero principal truncado + `.bak` válido → `load()` devuelve el backup y emite un warn con la ruta.
- Test: `list()` no descarta silenciosamente un fichero corrupto sin log.

## Tests

`core/tests/session/SessionStore.spec.ts`, `core/tests/configuration.spec.ts`.

## Dependencias

Ninguna; ISSUE-14 aumenta la frecuencia de escritura.

hecho: `e6d4f2c`; helper `core/src/utils/atomicFile.ts` (tmp+fsync+rename, `.bak`, lectura con diagnóstico/fallback), aplicado a `SessionStore` y `Config`. Comando `/sessions repair` queda fuera del MVP de este issue.

### ISSUE-09 — `outcome` del hijo se descarta

## Síntoma

El runner del hijo devuelve un `AgentResponse` con `outcome` (`incomplete`, `toolError`, con `pending`/`next`), pero `SpawnManager` copia solo `response.text`. El handle dice `done` aunque el hijo haya terminado por el tope de iteraciones o con tools fallidas.

## Evidencia

- `core/src/session/spawn.ts:277-286` — `job.result = response.text`; `response.outcome` se ignora.
- `core/src/types/providers.ts:43-49` — `AgentResponse.outcome?: TurnOutcome` existe.
- `core/src/session/SessionManager.ts:1174-1183` — el hijo sí produce `outcome: incomplete` al agotar iteraciones.
- `core/src/session/SessionManager.ts:877-924` — `formatSpawnResult()` decide el cuerpo solo por `status`/`result`/`error`.

## Impacto

El padre recibe «todo bien» con un informe que el propio hijo marcó como incompleto, y la lógica de continuación (`continuation.ts:52-53`) cuenta ese hijo como trabajo válido. Se propaga el fallo hacia arriba sin que nadie lo vea.

## Plan

1. Añadir `outcome?: TurnOutcome` a `SpawnJob` y `SpawnHandle` (contrato público en `core/src/contract.ts` y serialización en `SessionRecord.spawns`).
2. Copiar `response.outcome` en `settle()` y hacer que `status` distinga `done` de `done-incomplete` sin romper `SpawnStatus`: basta con `outcome.status !== "completed"` en el handle.
3. `formatSpawnResult()` debe anteponer el pending/next del hijo al informe, para que el padre vea lo que queda, no solo lo que se escribió.
4. `leftWork()` en `cli/src/ui/continuation.ts:52-53` debe tener en cuenta el `outcome` del hijo: un hijo `done` pero `incomplete` es trabajo pendiente, no trabajo cerrado.

## Criterio de cierre

- Test: hijo con `maxIterations: 1` que devuelve `outcome.incomplete` → handle con `outcome.status === "incomplete"` y el mensaje al padre contiene `finish the turn within tools.maxIterations`.
- Test: tras `load()` de la sesión, el `outcome` del handle se conserva.
- Test de continuación: ese hijo cuenta como `hasPendingWork === true`.

## Tests

`core/tests/session/spawn.spec.ts`, `core/tests/session/SessionManager.spec.ts`, `cli/tests/ui/continuation.spec.ts`.

## Dependencias

ISSUE-01 (persistencia de `outcome` en el turno).

hecho: `e6d4f2c`; `outcome` copiado a `SpawnHandle`, persistido en `SessionRecord.spawns`, antepuesto en `formatSpawnResult()`, y `continuation.leftWork()` considera `incomplete/toolError` como trabajo pendiente.
