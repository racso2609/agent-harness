# Journal — provider timeout y abort de turno (core/cli)

Cuerpo íntegro del ISSUE-11 del review del harness (2026-11-26), movido aquí desde `docs/issues/` al cerrarlo.

### ISSUE-11 — Provider sin timeout de petición ni de stream

## Síntoma

`BasicProvider._fetcher` acepta `timeout` en su firma pero nunca lo usa. No hay timeout de petición ni idle-timeout entre chunks de streaming. Un gateway que se cuelga antes de headers o a mitad del stream deja el turno colgado sin error y sin salida.

## Evidencia

- `core/src/providers/basic.ts:24-42,48-72` — `RequestInit & { timeout?: number }` llega a `fetch()` sin `AbortSignal.timeout` ni signal por defecto.
- `core/src/providers/basic.ts:68` — `throw new Error(await response.clone().text())`: cuerpo vacío → `Error("")`, sin status HTTP.
- `core/src/providers/openai.ts:125-145,152-198` — el bucle de `reader.read()` no tiene watchdog de inactividad.
- `cli/src/MainLoop.ts:473-526` — no hay `bounded()`/`AbortController` alrededor de `harness.ask()`.

## Impacto

El agente no «se quita»: se queda colgado indefinidamente y el usuario solo puede matar el proceso con Ctrl-C, perdiendo el turno y los resultados parciales (ISSUE-14).

## Plan

1. En `_fetcher`, combinar `init.signal` con un `AbortSignal.timeout(config)` cuando el llamador no ponga uno; exponer `requestTimeoutMs` en la config del provider (default p. ej. 60 s).
2. En el bucle de streaming, watchdog de inactividad configurable (`streamIdleTimeoutMs`, p. ej. 30 s) que aborta el reader y lanza un error con texto explícito.
3. Conservar `status` HTTP y el cuerpo en el error (`Gateway 429: ...`), y añadir reintento acotado para 429/5xx **solo** si es seguro (sin tool calls ejecutadas todavía).
4. Exponer `signal` en `AskOptions` público (`core/src/contract.ts:49-58`) para que embedders y CLI puedan cancelar un turno; el CLI debe pasar un `AbortController` ligado a SIGINT.

## Criterio de cierre

- Test: fetch que nunca responde → `ask()` rechaza antes de `requestTimeoutMs + margen` con mensaje que nombra el timeout.
- Test: stream que emite un chunk y calla → rechaza por `streamIdleTimeoutMs`.
- Test: respuesta 429 con cuerpo vacío → error contiene el status, no cadena vacía.
- Test: SIGINT durante `ask()` → abort observado por el provider (no solo guardado al final).

## Tests

`core/tests/providers/basic.spec.ts`, `core/tests/providers/openai.spec.ts`, `cli/tests/MainLoop.spec.ts`.

## Dependencias

ISSUE-14 (guardar estado parcial al abortar).

hecho: `553f3c6`; `_fetcher` combina timeout/signal del caller, errores HTTP con status, OpenAI stream con idle watchdog, `AskOptions.signal` público y CLI aborta el turno en primer SIGINT. Reintento acotado 429/5xx quedó fuera por seguridad (puede repetir side effects antes de tool calls).
