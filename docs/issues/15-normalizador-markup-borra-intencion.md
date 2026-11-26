# ISSUE-15 — Normalizador borra tool calls malformados

Prioridad: P1 · Área: core · Estado: abierto

## Síntoma

`normalizeToolMarkup` limpia del texto **todos** los bloques que encajan con un patrón, incluso los que no lograron parsearse. Si el modelo emite dos tool calls en texto y uno tiene JSON inválido, el inválido desaparece sin ejecución ni error. Si ninguno parsea, el markup crudo se devuelve como respuesta final.

## Evidencia

- `core/src/providers/normalizeToolMarkup.ts:81-82` — si ya hay `toolCalls` estructurados, devuelve el turno sin mirar el texto (se pierden las calls en texto).
- `core/src/providers/normalizeToolMarkup.ts:88-104` — `if (!parsed) continue`, pero `pattern.strip(turn.text)` quita todas las coincidencias.
- `core/src/providers/normalizeToolMarkup.ts:34-44` — `name` con forma de objeto (`{"function":{"name":...}}`) y argumentos JSON inválidos se descartan en silencio.
- `core/src/providers/normalizeToolMarkup.ts:107` — sin calls parseadas, `return turn` con `finishReason: "stop"`, que cierra el turno (ISSUE-03).
- `core/src/providers/openai.ts:231-241` — la rama normalizada no emite `toolCallEnd`, así que la UI no muestra la actividad.

## Impacto

Gateways que escupan markup en texto (DeepSeek y similares, mencionados en el README) ejecutan solo parte de la intención del modelo. El usuario ve una respuesta normal aunque falte una tool call.

## Plan

1. Hacer `strip` selectivo: quitar solo el rango del match que se convirtió en `ToolCall`; dejar el resto como texto y emitir un error visible para los bloques no parseados.
2. Procesar también el markup cuando ya existen tool calls estructuradas, combinando ambas listas en vez de hacer `return turn` temprano.
3. Soportar la forma anidada `function.name` y, cuando `arguments` no sea JSON válido, producir un `ToolCall` con `parseError` en vez de descartarlo (el registry ya sabe manejar `parseError`).
4. Si quedan bloques markup sin convertir, el turno no debe cerrarse como `completed`: devolver `finishReason` de error o metadata para que el loop pida corrección (ISSUE-02).
5. Emitir `toolCallEnd` también en la rama normalizada.

## Criterio de cierre

- Test: dos bloques, uno válido y uno inválido → el válido se ejecuta; el inválido aparece como error en el historial, no borrado.
- Test: una call estructurada + una en texto → ambas llegan al registry.
- Test: `{"function":{"name":"readFile","arguments":"{...}"}}` → se convierte en call.
- Test: rama normalizada emite `toolCallEnd`.

## Tests

`core/tests/providers/normalizeToolMarkup.spec.ts` y `openai.spec.ts`.

## Dependencias

ISSUE-02 (error de tool como señal de trabajo incompleto).
