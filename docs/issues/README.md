# Issues — review del harness (2026-11-26)

Índice: [TODO](../TODO.md) · formato de tareas: [todo-format](../core/skills/todo-format.md)

Salida del review de `core/` y `cli/` centrado en un modo de fallo concreto: **el agente
se quita a mitad de operación o entrega como terminado trabajo que no hizo**. Cada fila
es un issue con evidencia en código, plan y criterio de cierre observable. No son tareas
del TODO todavía: cuando se decida ejecutarlas, el cuerpo se mueve al TODO del paquete
que corresponda y el cierre al journal.

Estado: `abierto` salvo 01, 02, 03 (cerrados con `96cede6`, cuerpo en
[`docs/journal/core/p1-turn-closure.md`](../journal/core/p1-turn-closure.md)) y 05/06,
cerrados con `09ddff6` (cuerpo en
[`docs/journal/cli/p6-auto-continuation.md`](../journal/cli/p6-auto-continuation.md)).
Prioridad P1 = duele hoy; P2 = valioso sin urgencia; P3 = pulido. Área `core` = SDK,
`cli` = cliente de terminal, `both` = contrato compartido.

| ID  | Issue                                                                                        | Área | Prioridad | Raíz                          |
| --- | -------------------------------------------------------------------------------------------- | ---- | --------- | ----------------------------- |
| 01  | [Tope de iteraciones devuelve texto viejo](01-tope-iteraciones-respuesta-vieja.md)           | core | P1        | `SessionManager.ts:1287`      |
| 02  | [Fallo de tool no bloquea la respuesta](02-fallo-tool-no-bloquea-respuesta.md)               | core | P1        | `SessionManager.ts:1228`      |
| 03  | [`finishReason` truncado cuenta como final](03-finish-reason-truncado-como-final.md)         | core | P1        | `SessionManager.ts:1187`      |
| 04  | [Respuesta vacía sin rastro](04-respuesta-vacia-sin-rastro.md)                               | core | P2        | `SessionManager.ts:1123`      |
| 05  | [Auto-continuación al final del turno muerta](05-auto-continuacion-fin-turno-muerto.md)      | cli  | P1        | `MainLoop.ts:506`             |
| 06  | [Tope de auto-continuación nunca se cuenta](06-tope-auto-continuacion-no-contado.md)         | cli  | P1        | `MainLoop.ts:330`             |
| 07  | [`shell`: timeout duro sin reanudación](07-shell-timeout-sin-reanudacion.md)                 | core | P1        | `shell.ts:65`                 |
| 08  | [Timeout del hijo pierde sus hallazgos](08-timeout-hijo-pierde-findings.md)                  | core | P1        | `SessionManager.ts:819`       |
| 09  | [`outcome` del hijo se descarta](09-outcome-del-hijo-descartado.md)                          | core | P1        | `spawn.ts:286`                |
| 10  | [Hijos `running` tras reinicio](10-hijos-running-tras-restart.md)                            | both | P2        | `SessionManager.ts:383`       |
| 11  | [Provider sin timeout de petición ni de stream](11-provider-sin-timeout.md)                  | core | P1        | `basic.ts:48`                 |
| 12  | [MCP: timeout fijo y sin reintento](12-mcp-timeout-sin-retry.md)                             | core | P2        | `McpManager.ts:429`           |
| 13  | [Compactación pierde el contexto antiguo](13-compactacion-pierde-contexto.md)                | core | P1        | `history.ts:81`               |
| 14  | [`ask()` solo persiste al terminar](14-ask-guarda-solo-al-final.md)                          | core | P1        | `SessionManager.ts:1059`      |
| 15  | [Normalizador borra tool calls malformados](15-normalizador-markup-borra-intencion.md)       | core | P1        | `normalizeToolMarkup.ts:88`   |
| 16  | [Errores de tool disfrazados de respuesta](16-errores-tool-disfrazados.md)                   | core | P2        | `ToolRegistry.ts:66`          |
| 17  | [Agente inexistente cae al `default`](17-agente-desconocido-cae-default.md)                  | core | P2        | `SessionManager.ts:1707`      |
| 18  | [Persistencia de sesión no atómica](18-persistencia-no-atomica.md)                           | core | P1        | `SessionStore.ts:50`          |
| 19  | [Resume con provider ido crea sesión vacía](19-resume-provider-ausente-crea-sesion-vacia.md) | cli  | P2        | `SessionManager.ts:365`       |
| 20  | [Sin watcher ni trabajo en segundo plano](20-watcher-background-jobs.md)                     | both | P1        | `shell.ts:97`, `spawn.ts:273` |
| 21  | [Sin reparto multiagente de reviews](21-split-multiagente-code-review.md)                    | core | P2        | `SessionManager.ts:1160`      |
| 22  | [Sin serie temporal de consumo](22-monitoreo-consumo-tokens.md)                              | core | P3        | `history.ts:12`               |

## Orden recomendado

1. **05 + 06** (continuación del hijo): son dos líneas, y hoy el trabajo delegado se queda sin retomar.
2. **01 + 02 + 03** (cierre del turno): el agente reporta "listo" con trabajo sin hacer.
3. **20 + 07 + 08 + 09** (background y hallazgos del hijo): ataca directamente los timeouts de tests/builds/reviews.
4. **11 + 14 + 18** (timeout de provider, persistencia parcial, escritura atómica): evita perder el turno entero.
5. El resto por prioridad.

## Solapamiento con listas existentes

- **08 / 11** cortan con `core/TODO.md` §4 «Abortar el `fetch` en curso al alcanzar `childTimeoutMs`».
- **21** comparte superficie con `core/TODO.md` §4 «Ejecutar tool calls en paralelo detrás de un flag».
- **20** recoge las notas sueltas de `TO_INVESTIGATE.md` (watcher, timeouts de code review, retomar al hijo).
- **19** es pariente de `cli/TODO.md` §P5 `/resume` (repintado), pero la causa aquí es la carga, no el render.

## Convención

1. Un issue por gap; si un issue se parte durante el diseño, el hijo enlaza al padre.
2. `Evidencia` cita `archivo:linea` sobre el árbol actual (commit `6818480`). Si el código se mueve, se actualiza la cita al cerrar.
3. `Criterio de cierre` es observable: nombre de test, salida de comando o comportamiento visible. Nunca "funciona bien".
4. Al cerrar: marcar `Estado: cerrado`, añadir `hecho:` con el commit y mover el cuerpo al TODO/journal del paquete. No borrar el issue.
