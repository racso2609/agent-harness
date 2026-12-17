# ISSUE-24 — Un `tools.imageGeneration` inválido en el JSON cae a `auto` en silencio

Prioridad: P3 · Área: core · Estado: abierto

## Síntoma

`tools.imageGeneration` está tipado `"auto" | "off"` en TypeScript, pero el valor llega de un JSON de configuración sin validar. Cualquier otro valor (`"OFF"`, `"false"`, `false`, `null`, un número) se acepta, el default no lo sustituye, y la comprobación compara `=== "off"`, así que el resultado es `auto` sin ningún aviso. El usuario cree que desactivó la generación de imágenes y no la desactivó.

## Evidencia

- `core/src/configuration/index.ts:51` — `imageGeneration?: "auto" | "off";` en `ToolsConfig`.
- `core/src/configuration/index.ts:178` — `config.tools.imageGeneration ??= "auto";` en `applyDefaults`: `??=` solo actúa con `undefined`/`null`, no valida el dominio (`"OFF"` o `false` sobreviven).
- `core/src/configuration/index.ts:351-359` — `readConfig()` lee el JSON y llama a `applyDefaults(parsed)` sin validación de valores.
- `core/src/session/SessionManager.ts:2027-2029` — `imageGenerationOff()` devuelve `this.config.config.tools?.imageGeneration === "off"`: solo esa cadena exacta apaga.
- `core/src/session/SessionManager.ts:2010-2024` — `canGenerateImages()` e `imageOnlyModel()` dependen de `imageGenerationOff()`.
- Nota: `approval` (`core/src/configuration/index.ts:38`, default en `:175`) tiene el mismo patrón: tipo en TS, cero validación en runtime.

## Impacto

Apagar la generación de imágenes es la salida de emergencia documentada para un catálogo de modelos mal etiquetado que deja la sesión atrapada en modo imagen. Si el valor se escribe mal, la salida no existe y la sesión sigue enroutando a imagen sin que nada lo diga. El fallo es silencioso en la dirección peligrosa (más gasto, no menos).

## Plan

1. Decidir el alcance: solo `imageGeneration`, o una normalización general de `ToolsConfig`. Recomendación: general, para no repetir el problema en `approval` (que hoy tiene el mismo agujero y un modo `deny` que tampoco se activaría con `"Deny"`).
2. Implementar la normalización en `applyDefaults` (`core/src/configuration/index.ts:168`), que es el único punto por el que pasan tanto `readConfig()` (`:359`) como el constructor (`:244`): comparar en minúsculas, aceptar `"off"`/`"OFF"`, y para cualquier valor fuera de `{"auto","off"}` emitir `logger.warn` nombrando la clave y el valor recibido, y quedarse con `"auto"`.
3. Si se elige el alcance general, extender lo mismo a `approval` con sus tres valores.
4. No tocar `imageGenerationOff()`: después del paso 2 el valor ya está normalizado y la comparación sigue siendo suficiente.

## Criterio de cierre

- Test en `core/tests/configuration/config.spec.ts`: config cruda con `tools: { imageGeneration: "OFF" }` → (i) se ha llamado a `logger.warn` una vez con la clave y el valor, y (ii) el valor resultante es `"auto"`.
- Test complementario: `"off"` válido → sin warning y valor `"off"`.

## Tests

`core/tests/configuration/config.spec.ts` (hoy solo hay un `describe("Config providers")`; el caso de `applyDefaults` hay que añadirlo ahí). La consecuencia sobre el enrutado ya tiene cobertura en `core/tests/session/SessionManager.spec.ts` (bloque `imageGeneration is off`, línea 3301).

## Dependencias

- Ninguna; no duplica ISSUE-17 (agente desconocido cae al `default`), que es un fallback análogo pero sobre otra clave y con otro consumidor.
- Si se decide el alcance general, la parte de `approval` conviene coordinarla con ISSUE-16 (la negación pasa hoy solo por `logger.warn`, que es exactamente el nivel que este issue usa para avisar).
