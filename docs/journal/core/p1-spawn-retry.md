# Journal — Reintentar un hijo fallido (core/cli)

Cierre del slice «reintentar un hijo fallido» (2026-12-17), construido sobre el log JSONL de [`p1-timeout-child-findings-08.md`](p1-timeout-child-findings-08.md): aquel slice dejó al hijo moribundo con un log legible, este le da al usuario la forma de volver sobre esa tarea sin reescribir el prompt.

## Síntoma

Un hijo que se agotaba por `childTimeoutMs` o que fallaba dejaba su log y sus hallazgos en disco, pero la única forma de volver sobre esa tarea era relanzarla a mano con el mismo prompt, y el padre solía empezar de cero y repetir trabajo ya pagado. El handle del hijo fallido no decía nada de que hubiera una salida, y el historial no tenía forma de encadenar dos tentativas de la misma tarea.

## Evidencia

- `core/src/session/spawn.ts` — solo existían `spawn`, `poll` y `cancel`; un handle asentado era terminal y no había ni un verbo para relanzarlo.
- `core/src/session/SessionManager.ts` — el historial persistido (`spawnHistory`) no se consultaba para relanzar, así que un `/resume` dejaba al usuario sin acceso al prompt original.
- `cli/src/commands/CommandRepository.ts` — el usuario tenía que copiar el prompt del hijo fallido y volver a escribirlo.

## Plan

1. `retrySpawn(spawnId, options?)` en `SessionManager` que lance un hijo **nuevo** con el mismo agente y el mismo prompt, sin mutar el original: el viejo conserva su `status`, su log y su sitio en el historial, y el handle nuevo apunta a él con `retriedFrom`.
2. Que solo `timedOut` y `error` cualifiquen (`retryable`), y que reintentar sea siempre decisión del usuario: el harness nunca lo hace solo.
3. Heredar `context`, y anteponer una orientación (`DEFAULT_RETRY_GUIDANCE`) delante del prompt, con el orden guidance -> context -> prompt.
4. Hacer que la búsqueda lea el historial persistido (`childHistory`), para que funcione tras un `/resume`.
5. Comando `/retry [spawnId]` en el CLI y una línea en el aviso de cierre del hijo fallido que lo nombre.

## Decisión

`retrySpawn` lanza un hijo **nuevo** y el original no se toca: conserva su `status` final, su log y su sitio en el historial, de modo que el historial cuenta las dos tentativas en vez de tapar la primera; el handle nuevo lleva `retriedFrom` al viejo y un reintento de un reintento encadena igual. Solo `timedOut` y `error` cualifican, porque son los dos únicos estados que son un fallo: `running` no ha terminado y relanzarlo duplicaría trabajo que puede salir bien, `done` no necesita nada y `cancelled` es un gesto del usuario, así que ofrecerle un relanzamiento contradiría la decisión que ya tomó. Nada se reintenta solo —un hijo que se agotó por falta de presupuesto tiende a agotarse otra vez y a gastar tokens dos veces—, y el reintento hereda agente, prompt y `context` para que la tarea no derive entre tentativas. La orientación (`DEFAULT_RETRY_GUIDANCE`) se antepone al prompt y nombra el hijo del que viene, cómo terminó y dónde está su log —omitida si no hay `logPath`, en vez de anunciar una ruta que no se escribió— y pide apoyarse en lo ya logrado y acotar el alcance si era demasiado grande; se compone guidance -> context -> prompt para que el hijo lea su propio encargo al final. `RetrySpawnOptions` solo permite sustituir `guidance` y `context`, y nada más, porque cambiar agente o prompt es cambiar la tarea. Un id desconocido o un status no reintentable lanzan y no arrancan ningún hijo. En el CLI, `/retry [spawnId]` con argumento reintenta ese y sin argumento elige entre los hijos fallidos del historial (con un solo candidato no pregunta, igual que `/stop`), descarta los que ya tienen un reintento (`retriedFrom` apuntándoles), y reporta verbatim el error del núcleo cuando lo rechaza.

## Descartado

- **Reintento automático**: lanzar otro hijo sin pedirlo el usuario, o dejar que el padre lo haga por su cuenta; el padre solo recibe el aviso de que puede pedirlo.
- **Reutilizar el handle del hijo muerto** (reintentar «en el mismo sitio»): se decidió un handle nuevo con `retriedFrom`, para no borrar la tentativa anterior del historial.
- **`/spawn retry <id>`**: el comando real es `/retry [spawnId]`; el plan de `docs/issues/10-hijos-running-tras-restart.md` se alineó con lo construido.
- **Permitir reintentar `cancelled` o `done`**: contradice el gesto del usuario o duplica una tarea que ya tiene resultado.

## Tests

- `core/tests/session/spawn.spec.ts`: «offers a retry only for timedOut and error», «keeps the retry link and the guidance on the settled handle», «treats a child with retriedFrom as an ordinary job», «describes the default guidance with the log path when there is one».
- `core/tests/session/SessionManager.spec.ts` (`describe("SessionManager retry")`): «prepends the guidance before the context and the prompt», «omits a blank guidance», «retries a timed out child with the inherited prompt and agent», «refuses a running and a cancelled child», «refuses an unknown spawn id», «retries a timed out child restored from a previous run», «adds the retry hint to a failed child message», «composes the child prompt from every combination», «lets the caller override the default guidance», «inherits the context of the original child», «chains a retry of a retry», «refuses the retry when spawning is disabled», «does not launch anything when the status is not retryable», «delivers the retry child report on its own, once»; más «places the retry hint after the log of a timed out child» y «keeps the retry hint in the artifact branch, exactly once».
- `core/tests/session/spawnContract.spec.ts`: «exposes retrySpawn and the guidance option».
- `cli/tests/commands/CommandRepository.spec.ts`: «asks which failed child to retry when there are several», «does not retry when the picker is canceled», «reports when there is nothing failed to retry», «says why a retry failed», «hides a child that already has a retry in history».

## Commits

`aefc88e` (core), `b6e89e0` (formato + inglés), `1ace593` (merge de main).
