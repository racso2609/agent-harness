# ISSUE-18 — Persistencia de sesión no atómica

Prioridad: P1 · Área: core · Estado: cerrado · hecho: `e6d4f2c`

Cuerpo movido a `docs/journal/core/p1-turn-closure-18-09.md` al cerrar.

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
