# ISSUE-29 — El diseño de `scripts/release.mjs` no está implementado y solo vive en un directorio gitignored

Prioridad: P1 · Área: both · Estado: abierto

## Síntoma

El procedimiento de publicación está diseñado al detalle en dos revisiones, pero (a) el script que debía encarnarlo no existe y (b) el diseño vigente vive en `.racso-harness/artifacts/`, que está en `.gitignore`. Un `git clean -xdf` borra el diseño y no queda nada: ni el script ni el documento del que se escribiría.

## Evidencia

- `ls scripts/` → solo `smoke-install.mjs`. No hay `release.mjs`.
- `.gitignore:3` — `.racso-harness/`.
- `.racso-harness/artifacts/session-00c081f8-bb6a-483b-98e3-1929bf4d464d/spawn-9477a5af-34f2-4fb2-9e75-cadf63b87422.md` — diseño vigente, **Revisión 2**, 39 647 bytes, cabecera «Diseño de `scripts/release.mjs` — revisión 2: modelo de versiones por paquete». Declara que sustituye partes del previo y que el resto se conserva y se cita.
- `.racso-harness/artifacts/session-00c081f8-bb6a-483b-98e3-1929bf4d464d/spawn-67e464a3-5453-4363-8508-17529bc5934a.md` — revisión 1, **superada** (27 868 bytes, «Diseño de `scripts/release.mjs`» sin número de revisión). No se copia; la revisión 2 la cita en lo que conserva.
- `.racso-harness/artifacts/session-00c081f8-bb6a-483b-98e3-1929bf4d464d/spawn-24a3627e-bae3-4f56-8681-6c30a81af375.md`, `spawn-b55bcdd0-fa2a-4889-bf09-429f8bcbb8eb.md`, `spawn-f6b592dc-b7a2-4b59-beff-8954ac70bff5.md` — otros artefactos de la misma sesión, ninguno es el diseño de release.
- `docs/RELEASE.md` — el procedimiento en prosa; es lo que hoy se ejecuta de memoria.

## Impacto

El diseño contiene decisiones verificadas con comandos reales (probe del registry, resolución de `workspace:^` en el tarball, esquema de tags, guarda de bump vacío) que no están en ningún fichero versionado. Mientras el directorio exista, el diseño es recuperable; si se limpia, hay que volver a hacer el trabajo de campo. Y el modo de fallo que el script debía eliminar (publicar un tag sobre el commit anterior al bump, releases en borrador con assets `untagged-…`, tags ligeros mezclados con anotados) sigue siendo posible.

## Plan

1. **Copia la Revisión 2 a `docs/` primero**, antes de cualquier otra cosa y mientras el directorio siga existiendo: `docs/RELEASE-DESIGN.md` (o `docs/release-design.md`). Copiar, no mover; verificar con `git status` que el fichero entra en el índice.
2. Decidir si la Revisión 1 se archiva como histórico en el mismo documento (apéndice «cambios respecto a la revisión 1») o se descarta. Recomendación: apéndice corto con las secciones sustituidas, porque la Revisión 2 se apoya en «lo demás del previo se conserva».
3. Implementar `scripts/release.mjs` con los subcomandos `check`, `bump`, `publish`, `tag`, `release`, `verify`, `go`, tal como los define la Revisión 2 §2-§4. Solo Node builtins y `pnpm` como invocador; nada de dependencias nuevas.
4. Respetar el **orden obligatorio de publicación ya decidido**: push del commit **antes** de `gh release create`, y el tag sobre el sha explícito del commit de la release, nunca sobre `--target main`.
5. `check` antes de `publish`; `publish` no publica por si acaso (el `pnpm publish` es irreversible, `E409`); `verify` comprueba el resultado y es el que decide si la release queda en borrador.
6. Documentar el uso en `docs/RELEASE.md`, dejando la prosa como explicación y el script como ejecución.

## Criterio de cierre

- El documento de diseño vive bajo `docs/` y **sobrevive a un `git clean -xdf`** (es decir, está trackeado en git; comprobable con `git ls-files docs/ | grep -i release`).
- `scripts/release.mjs` existe y `node scripts/release.mjs --help` lista los siete subcomandos: `check`, `bump`, `publish`, `tag`, `release`, `verify`, `go`.
- `node scripts/release.mjs check` en un árbol limpio termina con código 0 y no imprime ningún `E_CHECK`.
- Un test de humo (o un `--dry-run` de `publish`) demuestra que el orden es push → tag → release, sin llegar a publicar.

## Tests

No hay spec para `scripts/` hoy (ver `ls scripts/`). El paso 1 se verifica con `git ls-files`; los subcomandos, con `--help` y con un modo `--dry-run` que se pueda ejecutar en CI sin red. `scripts/smoke-install.mjs` es el precedente de script sin spec: si se adopta esa línea, el criterio es el comando, no un test.

## Dependencias

- El **orden obligatorio de publicación** (push del commit antes de `gh release create`; tag sobre sha explícito) ya está decidido en la memoria del proyecto y hay que respetarlo; este issue no lo rediscute.
- El modelo de versiones por paquete (Revisión 2) sustituye al lockstep de la Revisión 1; si se retoma el diseño, partir de la Revisión 2, no de `docs/RELEASE.md`.
- No depende de ningún otro issue de esta carpeta.
