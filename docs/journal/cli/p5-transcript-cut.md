# Journal — CLI · P5 — El transcript se cortaba y no se podía bajar hasta el final

Índice: [TODO del repo](../../../TODO.md) · TODO vivo: [cli/TODO.md](../../../cli/TODO.md)
Estado: cerrado el 2026-11-11, salvo el plegado de una respuesta larguísima, que queda abierto

Lo que reportó el usuario: al leer una respuesta larga, el transcript se cortaba y no
había forma de bajar hasta el final. Eran cinco causas encadenadas —el pintado, la
medición, la tecla, la rueda y la barra de estado—; el arreglo las deja cerradas y la
deuda del plegado se queda abierta, escrita abajo.

### El corte por filas: se pinta la ventana, no el final de la entrada

hecho: `ui/tui/App.tsx#Line` recibe `cutTop` y `cutBottom` y, en **todas** sus ramas,
pinta `rows.slice(cutTop, rows.length - cutBottom)`. Antes solo se aplicaba `cutTop`
(y por la vía del margen), de modo que una entrada alta recortada por abajo se pintaba
desde su principio, o se pintaba entera y el clip de la caja se comía justo lo nuevo.
El orden de pintado es 1:1 con `rows`, así que el corte de la ventana es literalmente
el índice del array: no hay aritmética de márgenes que descuadre. Nota de lo
descartado: se probó `marginBottom` negativo para recortar por abajo y se descartó
porque Yoga lo ignora en el último hijo de una columna, así que no recortaba nada; un
margen tampoco podría devolver una fila levantada por `marginTop` negativo, porque ink
solo recorta lo que desborda la caja.
tests: `tests/ui/scrollRender.spec.tsx` — «paints the requested slice, not the end of
the entry in it» (la ventana pide la franja de arriba de una entrada alta y se pinta
esa franja, no su pie) y «paints the head of the entry at the top limit, not its
foot» (en el límite superior se ve el principio de la entrada).
Depends on: ninguno.

### Medición == pintado: las mismas filas que se reservan son las que se pintan

hecho: la altura de cada entrada la resuelven `ui/tui/layout.ts` —
`countWrappedLines`, `paragraphRows` y `blockRows`, que devuelve las mismas filas que
pinta `Block`— y `ui/tui/scroll.ts#heightOf`, que recibe el `BlockLayout` de la
entrada y suma lo que ocupa de verdad. Antes el panel reservaba filas con
`estimateLines` (un corte por caracteres dentro de `ui/tui/collapse.ts`), que no es lo
que pinta el word-wrap: cuando subestimaba, el panel reservaba menos filas de las que
pintaba y la última línea se caía por el borde inferior —que es justo donde está la
respuesta—; cuando sobrestimaba, quedaban huecos y la ventana pedía filas que no
existían. `estimateLines` sigue existiendo dentro de `collapse.ts`, para el colapso,
pero ya no decide la geometría del transcript. El render y la medición comparten
además el mismo `width` y el mismo `gap` dentro de la altura de la entrada.
tests: `tests/ui/measurePaint.spec.ts` (5 casos: «reserves exactly the rows the
word-wrap criterion paints», «reserves the rows `blockRows` resolves for the same
paragraph», «reserves the rows an answer really paints», «measures a whole transcript
the same way it wraps each entry» y «reserves one row for an empty entry, which it
paints as one row»).
Depends on: el corte por filas — sin el slice, medir bien no bastaba.

### `ctrl+e` para volver al fondo

hecho: `ui/tui/viewport.ts#scrollActionForKey` devuelve `{kind:"bottom"}` para
`ctrl+e`. El motivo: `end` no llega nunca con el foco en el input, porque la rama de
texto de `useInput` se queda la tecla, así que quien está escribiendo no tenía forma
de volver abajo; y `ctrl+u` ya está tomado para borrar el borrador, así que el fondo
no podía ir ahí. `ctrl+e` es la tecla del fondo de todos los pagers (less, vim, man) y
no colisiona con el editor de una línea. `nextView` la resuelve a `bottomView()`, que
re-engancha `follow`.
tests: `tests/ui/scrollRender.spec.tsx` — «returns to the bottom of the transcript on
ctrl+e»; `tests/ui/viewport.spec.ts` — «jumps to the bottom with ctrl+e without
disturbing the other keys» y «brings a scrolled-up view back to the bottom on ctrl+e».
Depends on: ninguno.

### Las muescas de rueda de un mismo chunk se pliegan por ref

hecho: `ui/tui/App.tsx` guarda el offset pendiente en `offsetRef` y lo encadena desde
ahí (`clampView({ offset: offsetRef.current ?? effectiveView.offset, follow: false },
…)`), en vez de usar un updater de `setView`. Un chunk de stdin puede traer varias
muescas, y con un updater cada evento partiría del mismo offset ya renderizado (React
agrupa los updates y ningún render ocurre entre ellos), así que N muescas se habrían
comportado como una: tres líneas por chunk en lugar de tres líneas por muesca. El ref
da el estado inmediato dentro de la misma ráfaga y se limpia cuando el render ya lo ha
incorporado. Un solo `offsetRef` cubre todos los eventos del chunk —las muescas y las
flechas que llegan tras ellas—, así que también encadenan entre sí.
tests: `tests/ui/scrollRender.spec.tsx` — «moves three lines per wheel notch and
leaves the draft empty» (una muesca mueve exactamente `WHEEL_LINES` y no ensucia el
borrador).
Depends on: ninguno.

### La barra de estado se queda en una fila

hecho: la barra pinta `truncateCell(statusLine(state.status), width)`. ink envuelve
en vez de recortar, así que una barra más ancha que el terminal ocupaba dos filas
mientras `ui/tui/viewport.ts#STATUS_ROWS` seguía cobrando una a la geometría: el
transcript perdía una fila por abajo sin que nadie se la hubiera descontado al
calcular el viewport. Recortar al ancho del contenido mantiene la línea en su fila y
el contrato con `chromeRows`.
tests: `tests/ui/statusBarRender.spec.tsx` — «never takes more than the row it is
charged for», «cuts the bar to the columns instead of wrapping it», «keeps one row on
a terminal wide enough for the whole bar» y «keeps one row when the snapshot has
nothing to say».
Depends on: ninguno.

### Deuda abierta: el plegado de una respuesta larguísima no está implementado

DICHO CLARO: **no está hecho**. Lo de arriba hace que una respuesta larga se pueda
leer entera bajando con la rueda, `pageDown`, `ctrl+d` o `ctrl+e`; lo que **no**
existe es plegar una respuesta larguísima a una cabecera más su cola, que es lo que
hoy sí hacen el razonamiento (`ctrl+r`) y las tool calls (`ctrl+t`).
`ui/tui/collapse.ts#CollapsibleRole` sigue siendo solo `"reasoning" | "tool"`: no hay
rol `"answer"`, así que `collapse()` no puede devolver un `shown`/`summary` para una
respuesta. `tests/ui/answerCollapse.spec.ts` conserva ese contrato en un bloque
`// PENDING:` (los tres `it` del plegado están comentados y no se ejecutan; el
`describe` «the collapse API» que sí corre solo fija que hoy **no** hay rol para una
respuesta), de modo que el día que se implemente el fichero se abre sin escribir el
contrato desde cero.
tests: `tests/ui/answerCollapse.spec.ts` (contrato en `// PENDING:`; hoy en verde
porque fija la ausencia del rol).
Depends on: el corte por filas y la medición unificada — plegar una respuesta solo
tiene sentido cuando la ventana pinta exactamente las filas que se le piden.
