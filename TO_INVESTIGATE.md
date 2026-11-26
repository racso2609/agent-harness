# TO_INVESTIGATE — dudas abiertas que todavía no son tareas

Una duda entra aquí cuando no se puede escribir su `Done when:` sin decidir antes
algo. Cuando la decisión se toma, o se convierte en tarea en el TODO de su paquete,
o se descarta en el `## Descartados` de ese TODO. Este fichero no es una lista de
deseos: cada fila dice qué la convertiría en trabajo real.

| Pregunta | Por qué no es tarea aún | Se reabre si | Qué la cerraría |
| --- | --- | --- | --- |
| **¿Vale la pena integrar `fzf`?** | Aparcado: ahora no es interesante porque la TUI propia pasa a ser el camino principal. | Alguna lista supera las ~15 entradas (modelos, agentes, historial) y se quiere delegar la selección en un binario externo. | Decidir si `fzf` es una dependencia aceptable para un binario instalable o si se mantiene el `commandMenu` propio. |
| **¿Qué se toma de cada referencia?** Antigravity CLI, Claude Code y opencode | Resuelven el mismo problema con layouts distintos (panel lateral, estado inline, modo de pantalla completa), así que no hay una sola cosa que copiar. | Se va a portar la pantalla base y hay que elegir el layout antes de escribirla. | Listar 3–4 elementos concretos a imitar y descartar lo que no encaje antes de portar la pantalla base. |
| **¿Vale la pena usar el gateway desde el CLI?** | Hoy el CLI habla `@racso/core` en proceso, así que meter un gateway añadiría un salto de red y un servicio que mantener sin resolver ningún problema actual (mono-usuario, una sesión a la vez). | El gateway existe ([gateway/TODO.md](gateway/TODO.md)) y aparece un caso real —varios terminales contra las mismas sesiones, o correr el CLI en otra máquina—. | Decidir qué se gana frente a ejecutar el core in-process. |
| **¿Vault local o ficheros con apikeys hasheadas?** (cabecera de `core/TODO.md`: «definir si usar vault local (creo que seria mejor esta)» + «archivos con apikeys hasheadas») | No hay decisión de fondo: guardar las claves en un fichero con hash y usar un vault local son dos modelos incompatibles, porque un hash no sirve para autenticar contra el proveedor. Sin eso no se puede escribir el criterio de aceptación ni decir dónde viven las claves. | Se toca el almacenamiento de credenciales por cualquier otro motivo, o aparece un vault local ya disponible en la máquina del usuario. | Elegir uno de los dos modelos (vault local, que es la preferencia anotada, o fichero con claves hasheadas) y decir dónde vive y quién lo lee; la sanitización de apikeys en history y logs es tarea aparte (`core/TODO.md` §Herramientas). |
| **¿Merece la pena RAG?** | Nada lo pide aún: ni el core ni el CLI tienen recuperación sobre un corpus propio, y la memoria del proyecto (`docs/MEMORY.md`) ya resuelve «recordar entre sesiones». | Aparece un caso donde la memoria no llega: buscar en el repo, en `docs/` o en sesiones viejas. | Medir una tarea real que hoy falle por falta de recuperación; si ninguna falla, se descarta. |
| **¿Autentica el gateway las peticiones con un token?** | Las fases F0–F6 de `docs/ARCHITECTURE.md` no lo deciden, y sin autenticación un puerto que ejecuta tools (`shell`) es ejecución remota en la máquina del usuario. No es tarea hasta que se decida. | Se va a exponer el servidor fuera de `localhost` o antes de implementar F2. | Fijar si el token vive en `config.gateway` y si toda ruta salvo `/health` lo exige. |
| **¿Los `.map` viajan en los tarballs?** | Afecta al tamaño del paquete del gateway igual que al de los dos actuales; queda abierto en `docs/INSTALL.md` (`Preguntas abiertas`, punto 2) y hoy el plan los deja dentro. | Se decide el `files`/layout de publicación del gateway, o se revisa el de core y cli. | Tomar la misma decisión que en `docs/INSTALL.md` y aplicarla a los tres paquetes. |
| **¿Primera versión `1.0.0` o salto de versión?** | `core/package.json` y `cli/package.json` ya dicen `1.0.0` y no hay nada publicado; si el primer release va como `1.0.0`, cualquier cambio posterior obliga a `1.0.1`. | Antes de `pnpm publish` y de `gh release create` (el tag debe coincidir con la versión). | Decidir la versión de arranque antes de publicar; el tag y el `package.json` tienen que decir lo mismo. |
| **¿Con qué provider se implementa la memoria?** | El modelo de memoria (qué se guarda y con qué alcance) y el seam ya están decididos en `docs/MEMORY.md` §2 y §4–§7, y el código los tiene (`core/src/configuration/index.ts`, `config.memory.provider ??= "local"`). Lo abierto es qué provider concreto se implementa: `local` ya existe, Engram (mapeo en `core/src/memory/engram.ts`) y HTTP (`HttpMemoryProvider`) existen; lo diferido es solo el provider MCP (F-M5), que depende de «Conectar servidores MCP» en `core/TODO.md` §4 — Herramientas. | Se quiere reabrir el modelo de memoria, o aparece un provider nuevo que merezca implementarse. | Implementar el provider elegido o descartar explícitamente los que no se van a implementar, dejando en `docs/MEMORY.md` qué queda vivo. |



- watcher para procesos posiblemente largos y luego retomar la conversacion desde ahi para evitar timeouts
    constantemente tenemos timeout por code review 
    sobretodo por la ejecucion de test y compilado de cosas etc
    seria bueno un servicio en el que podamos delegar ciertas accieones a segundo plano y retormarlas en los agentes necesarios cuando terminen
    tambien al hacer timeput la session no sigue y nos quedamos sin contexto del hijo. Necesitamos un loggin o historial del child para retomar de donde dejo o mandar a escribir en disco lo que se encontro antes de termianr 

regla de split en codereview multiples agentes para evitaar timeouts 
monitoreo de consumo para poder observar como medidas que tomamos afectan el consumo de token


