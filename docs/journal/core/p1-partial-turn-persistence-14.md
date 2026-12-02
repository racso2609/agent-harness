# Journal — `ask()` persiste el turno parcial (core/cli)

Cuerpo íntegro del ISSUE-14 del review del harness (2026-11-26), movido aquí desde `docs/issues/` al cerrarlo.

### ISSUE-14 — `ask()` solo persiste al terminar

## Síntoma

`ask()` muta `history` durante el turno (prompt, mensaje del asistente, resultados de tools) pero solo llama `save()` al final. Cualquier excepción del provider o de un tool deja todo en memoria. El `SIGINT` del CLI guarda mid-turn sin abortar la petición en curso, pudiendo persistir un `tool_call` sin su resultado.

## Evidencia

- `core/src/session/SessionManager.ts:1059-1067` — `response = await ...; recordUsage(); save(); maybeAutoCompact()`.
- `core/src/session/SessionManager.ts:1087,1134,1166-1170` — mutaciones de `history` sin save intermédio.
- `cli/src/MainLoop.ts:301-311,583-585` — `SIGINT` → `shutdown()` → `harness.save()` sin `AbortController`.
- `core/src/configuration/index.ts:163-183` — auto-compact solo después de un turno con éxito, así que un turno que revienta el contexto no puede recuperarse ( ISSUE-03/13).

## Impacto

Tras un timeout o un Ctrl-C: pérdida total del progreso del turno, historial inconsistente en resume, y el siguiente turno repite trabajo o confunde al modelo con tool calls sin respuesta.

## Plan

1. Persistir en puntos seguros del loop: después del prompt, después de cada resultado de tool y antes de cada llamada al provider. `save()` es síncrono y barato; agrupar con un flag `dirty` si hace falta.
2. En `catch` de `ask()`, guardar un evento de fallo en `history` antes de relanzar, con el motivo, y mantener `outcome` coherente.
3. CLI: crear `AbortController` por turno, pasarlo en `AskOptions` (ISSUE-11) y abortarlo en `SIGINT` antes de `save()`, esperando el settlement para no escribir un turno a medias.
4. Al cargar, validar que todo `assistant.toolCalls` tenga su mensaje `tool` correspondiente; si no, cerrar la secuencia con un mensaje de sistema `tool result missing` en vez de dejarla rota.

## Criterio de cierre

- Test: provider lanza en la segunda iteración → el record guardado contiene prompt + resultado de la primera tool + evento de fallo.
- Test: abort con `SIGINT` simulado → no hay `toolCalls` sin `tool` en `load().history`.
- Test: turno que revienta contexto → `maybeAutoCompact()` se ejecuta aunque el turno haya fallado.

## Tests

`core/tests/session/SessionManager.spec.ts`, `cli/tests/MainLoop.spec.ts`.

## Dependencias

ISSUE-11 (signal público), ISSUE-18 (escritura atómica).

hecho: `4c575bd`; puntos de guardado en prompt/iteración/resultado de tool, evento `[turn failed]` con `lastOutcome` coherente, auto-compact tras fallo, reparación de `toolCalls` huérfanos al cargar y primer SIGINT sin `save()`.
