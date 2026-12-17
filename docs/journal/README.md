# Journal — historial de lo cerrado

Índice: [`../../TODO.md`](../../TODO.md) · TODO vivo: [`../../cli/TODO.md`](../../cli/TODO.md) (y el del paquete de cada fragmento)

Este directorio es el **sumidero** de los ítems ya cerrados (`[x]`) de los TODO por
paquete. Es una mudanza: el cuerpo de cada ítem se copia **literal** del TODO original
(con sus `hecho:`, `decisión:`, `tests:`, `revert:`, `pendiente:`, `riesgo conocido:`,
`nota:` y párrafos), nunca se resume ni se recorta. Los TODO vivos
([`cli/TODO.md`](../../cli/TODO.md), [`core/TODO.md`](../../core/TODO.md),
[`gateway/TODO.md`](../../gateway/TODO.md)) se quedan solo con lo abierto. La única excepción
es [`release/`](release/): no es sumidero de ítems del TODO, sino el registro de cada versión
publicada.

## Fragmentos

| Fecha      | Paquete | Fragmento                                      | Qué contiene                                                                                                              | Commits                                    |
| ---------- | ------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| 2026-11-01 | cli     | [P0](cli/p0-tui-stack.md)                      | Stack ink 8 + React 19, `UiAdapter`, pantalla base con approval, franja de progreso                                       | `907fc4a`                                  |
| 2026-11-01 | cli     | [P1](cli/p1-turn-feedback.md)                  | Eventos de spawn en la UI, trabajo en curso, estado por subagente, hijos restaurados                                      | `907fc4a`, `267d271`, `dc0b630`            |
| 2026-11-01 | cli     | [P2](cli/p2-outcome-contract.md)               | Contrato de resultado de spawn, aviso del estado final del hijo, cierre del turno                                         | `907fc4a`, `ec23080`                       |
| 2026-11-01 | cli     | [P3](cli/p3-transcript.md)                     | Razonamiento en streaming, salida viva de `shell`, stream formateado, colapso, aire                                       | `9bec14b`, `306fd80`, `eae7964`            |
| 2026-11-04 | cli     | [P4 empaquetado](cli/p4-packaging.md)          | Scope `@racso2609`, imports, `files`, `private` y `workspace:^`, `engines.node`, deps, `.npmrc`                           | `6026a65`, `a785a72`, `3e08d25`            |
| 2026-11-05 | cli     | [P4 publicación](cli/p4-publish.md)            | Tarballs y publicación, release `v1.0.0`, README, smoke test                                                              | `6026a65`, release `v1.0.0`                |
| 2026-11-03 | cli     | [P4.5](cli/p45-scroll-logger.md)               | Transcript en líneas visuales, rueda del ratón y recorte, logger silenciado                                               | `4585cf0`, `65ee2a6`                       |
| 2026-11-06 | cli     | [P5 `/resume`](cli/p5-resume.md)               | Reanudar una sesión repinta el transcript en los dos renderers                                                            | `0413bf2`, `4ef6dd0`                       |
| 2026-11-04 | cli     | [P5 tests](cli/p5-renderer-tests.md)           | Aserciones tautológicas cambiadas por literales exactos, con barrido de revert                                            | `729f621`                                  |
| 2026-11-02 | cli     | [P6](cli/p6-auto-continuation.md)              | `pendingSpawns()`, turno sin prompt, tope de continuaciones, aviso en el cierre, cierre del turno y conteo de ISSUE-05/06 | `9afaab0`, `c48b9a1`, `09ddff6`            |
| 2026-11-07 | core    | [0–8](core/0-8-mvp.md)                         | split core/cli, session manager, agentes, tooling §4.1–4.3, MVP lazy de skills                                            | —                                          |
| 2026-11-07 | core    | [§8–§9](core/s8-s9-reporting.md)               | Contrato de spawn público, listener, estado consultable, persistencia, progreso, `onOutput`, cierre                       | `baf5b93`, `267d271`, `c48b9a1`, `d92b818` |
| 2026-11-28 | core    | [P1 cierre del turno](core/p1-turn-closure.md) | ISSUE-01/02/03: cierre con tools agotados, reintento de tools fallidas, `finishReason` truncado                           | `96cede6`                                  |
| 2026-12-01 | core    | [P1 persistencia/hijos](core/p1-turn-closure-18-09.md) | ISSUE-18/09: save atómico con backup/recuperación, outcome de hijo propagado y visible en continuación | `e6d4f2c`                                  |
| 2026-12-01 | core/cli | [P1 timeout provider](core/p1-provider-timeout-11.md) | ISSUE-11: timeouts request/stream, HTTP status, AskOptions.signal, SIGINT aborta turno | `553f3c6`                                  |
| 2026-12-02 | core/cli | [P1 persistencia parcial](core/p1-partial-turn-persistence-14.md) | ISSUE-14: guardado incremental, evento de fallo, auto-compact tras fallo, reparación de tool calls huérfanos | `4c575bd`                                  |
| 2026-12-04 | core/cli | [P1 log del hijo timeout](core/p1-timeout-child-findings-08.md) | ISSUE-08: log JSONL por spawn, `timedOut` distinto, tools en error/summary, ruta entregada al padre y resume | `ebb6cb7`                                  |
| 2026-12-17 | core/cli | [P1 retry de hijo](core/p1-spawn-retry.md)                        | `retrySpawn` sobre `childHistory()`, `retryable` (solo `timedOut`/`error`), orientación guidance -> context -> prompt, `/retry [spawnId]` y aviso `/retry` en el cierre fallido | `aefc88e`, `b6e89e0`, `1ace593`            |

## Releases

No son sumidero de ítems del TODO: cada fichero de `release/` registra qué entra en una
versión publicada (los commits, las decisiones y las deudas), con el mismo tono y los mismos
campos que los fragmentos por paquete. Viven aquí para que el mapa quede en un solo índice.

| Fecha      | Release                     | Qué contiene                                                                                                                         | Commits                         |
| ---------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| 2026-11-10 | [v1.1.2](release/v1.1.2.md) | Cancelar un hijo en vuelo (`cancelSpawn` + estado `cancelled`), `/stop` en el prompt, informe largo del hijo como artefacto con ruta | `19580a6`, `5cd3f59`, `de3e65a` |

## Convención

1. Un fragmento por **tema/fase**, nunca por ítem; si pasa de 120 líneas se parte por fase con sufijo (`p4-packaging.md` / `p4-publish.md`).
2. Cada ítem entra como `### <Título exacto del TODO>` seguido de su cuerpo original **literal**: esto es un sumidero, no un resumen.
3. El TODO vivo no enlaza cada fragmento desde cada ítem: este índice es el mapa; el TODO enlaza el fragmento de cada sección.
4. La excepción es `release/`: sus ficheros no son ítems del TODO, sino el registro de una versión publicada, así que su `###` **no** es el título literal de un ítem.
