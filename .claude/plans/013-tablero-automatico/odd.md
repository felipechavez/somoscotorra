# Tablero de planes automático: ficha ODD

**Estado:** hecho (25-12-2026), aprobado por `supervisor` en dos rondas. Rama `feature/version-visible`, sin worktree.

<!-- tablero: hecho -->

## Petición

Del 25-12-2026, justo después de «si, actualiza el tablero de Obsidian con los planes 009 a 012»:

- «puedes automatizar mediante un hook esta actualizacion?=»
- A la pregunta «¿Añado la entrada del hook a `.claude/settings.json` y dejo que el estado del plan mande sobre el que se cambie a mano en Obsidian?»: «si, añade la entrada y que mande el plan».

## Resultado

Al guardar un documento de `.claude/plans/NNN-slug/` con Edit o Write, un hook crea o actualiza `wiki/planes/NNN-slug.md`, la nota que lee el tablero `wiki/bases/Planes.base`. Solo toca la nota de ese plan y nunca bloquea la edición.

### Marcador de estado

Una línea propia en `tasks.md` (SDD) u `odd.md` (ODD), debajo del estado: el comentario `<!-- tablero: VALOR -->`. Valores, los del tablero:

- `pendiente`: documentado, sin empezar.
- `en-curso`: implementación empezada.
- `revision`: implementado; falta la revisión o una comprobación del usuario.
- `hecho`: revisado y sin nada pendiente.

Solo cuenta si ocupa la línea entera: así no se confunde con un ejemplo dentro de un texto, como el de arriba.

### Comportamiento

| Caso | Qué hace |
|---|---|
| No existe la nota | La crea con el formato actual. `modo`: SDD si hay algún documento SDD (`intent`, `specs`, `plan` o `tasks`), ODD si solo hay `odd.md`. Título: H1 de `intent.md` (o del primer documento disponible) sin `: intención`, `: requisitos`, `: plan`, `: tareas` ni `: ficha ODD`. `rama`: la actual, o vacía si es `main` o no se puede saber |
| Estado al crearla | El del marcador. Sin marcador, según las casillas: ninguna marcada o sin casillas, `pendiente`; algunas, `en-curso`; todas, `hecho` |
| Existe, con marcador | Cambia `estado` si es distinto |
| Existe, sin marcador | No toca `estado` (así se respetan los puestos a mano, como los de 001 a 010) |
| El plan pasa de ODD a SDD | Cambia `modo` y, solo si sigue siendo la generada, la lista «(odd)» de la línea «Documentos del plan». Desde que hay algún documento SDD, el marcador de `odd.md` ya no cuenta |
| Marcador no válido, o nota sin frontmatter reconocible | No cambia la nota y avisa |

Todo lo demás de la nota (`rama`, título, «## Notas», fin de línea LF o CRLF) se conserva byte a byte. Si no hay cambios, no se escribe.

## Decisiones

**Del usuario**

- Automatizar con un hook la actualización del tablero.
- Registrar el hook en `.claude/settings.json`, en `PostToolUse` con matcher `Edit|Write`. Solo se añade esa entrada.
- Con marcador manda el plan: un estado cambiado a mano en Obsidian se sobrescribe en la siguiente edición del plan. Para cambiarlo de forma duradera, se cambia el marcador.

**Por defecto**

- Sin modo `--all`: las notas 001 a 012 ya existen, y un plan cambiado a mano o por la shell se pone al día en su siguiente edición con Edit o Write.
- Los avisos salen como `additionalContext` (igual que en `plan-mode.mjs`) para que los vea quien edita; con código 0, stderr puede pasar inadvertido. El código de salida es siempre 0.
- Seguridad: solo se actúa si la ruta real está dentro de `.claude/plans/` de este repositorio, el nombre cumple `^\d{3}-[a-z0-9]+(-[a-z0-9]+)*$`, `wiki/planes/` existe y está dentro del repositorio, y la nota no es un enlace. No se crean carpetas.
- La raíz sale de la ubicación del script, como en `require-agents.mjs:11`: cada worktree actualiza su propia wiki.

## Archivos afectados

- `.claude/hooks/sync-plan-board.mjs`: nuevo, sin dependencias.
- `.claude/settings.json:61-72`: entrada nueva en `PostToolUse`, sin tocar la existente.
- `.claude/agents/planificador.md:22,24-37`: marcador en los formatos SDD y ODD, con sus valores.
- `.claude/skills/sdd/SKILL.md:17,21`: actualizar también el marcador al empezar, avanzar y cerrar. En SDD, `tasks.md` lo editan el `implementador` y la sesión principal, no solo el `planificador`.
- `.claude/skills/odd/SKILL.md:20,23`: marcador al escribir y al cerrar la ficha.
- `.claude/hooks/tests/sync-plan-board.test.mjs`: nuevo. Copia el script a una carpeta temporal con la misma estructura, para no tocar la wiki real.
- `.claude/plans/011-version-visible/odd.md` y `.claude/plans/012-ficha-odd-obligatoria/odd.md`: solo el marcador, puesto junto con esta ficha.

## Fuera de alcance

- Cambios hechos a mano, por la shell o con git: no disparan el hook.
- Llevar cambios de la wiki a los planes, y borrar o renombrar notas.
- Poner marcadores en los planes 001 a 010.
- Otros hooks, otras claves de `settings.json`, `Planes.base` e `Inicio.md`.
- Ejecutar en CI las pruebas de `.claude/hooks/tests/`: hoy solo ejecuta las de `.githooks/` (`.github/workflows/ci.yml:135`).

## Criterios de aceptación

- [x] Crea la nota de un plan ODD y la de uno SDD con el formato de las existentes (modo, título, rama y estado).
- [x] Al guardar `intent.md` antes que `tasks.md`, la nota nace como SDD y `pendiente`; al llegar `tasks.md` con marcador, toma su estado.
- [x] Con marcador, cambia solo `estado`; sin él, una nota existente queda idéntica byte a byte.
- [x] Al pasar de ODD a SDD, cambia `modo` y conserva `rama`, título y «## Notas», también con CRLF.
- [x] Un marcador citado dentro de un texto no cuenta; uno con valor desconocido avisa y no cambia nada.
- [x] No escribe con rutas `..`, nombres no válidos, archivos fuera de `.claude/plans/`, notas que son enlaces ni sin `wiki/planes/`.
- [x] Ante una entrada no válida o un error de lectura, sale con código 0.
- [x] El diff de `settings.json` solo añade la entrada nueva y los hooks existentes no cambian.
- [x] En una sesión real, editar un documento de un plan actualiza su nota.

## Verificación

Resultados del 25-12-2026.

**Implementador, tras las correcciones**

- Pruebas de `.claude/hooks/tests/`: 58 pasadas, 0 fallos.
- Pruebas de `.githooks/tests/`: 9 pasadas, 0 fallos.
- `node .githooks/scan-leaks.mjs --all`: código 0.
- Al romper cada comportamiento en copias temporales, falló su prueba.

**Supervisor, primera ronda: APROBADO**

- Criterios 1 a 8 cumplidos.
- Ensayo en una copia temporal con el comando exacto de `settings.json`: las notas 001 a 012 quedan idénticas y solo se crea la 013.
- Tres hallazgos menores, ya corregidos: pruebas de creación con tildes y BOM y con `.claude/plans` enlazada; `estado` o `modo` en varias líneas (lista YAML) avisa y no escribe; valor inicial del marcador en ODD (`en-curso`).

**Supervisor, segunda ronda: APROBADO, sin hallazgos**

- Los tres hallazgos están corregidos. Pruebas: 58 y 9 pasadas, 0 fallos; `scan-leaks --all`, código 0.
- Sobre una copia de las 13 notas reales, en LF y CRLF, cambiar el marcador solo modifica `estado`.

**Prueba real, hecha por `planificador` en la sesión en curso**

- Actualización de una nota existente: al pasar el marcador de esta ficha a `hecho` con Edit, la nota 013 pasó sola de `estado: revision` a `estado: hecho`, sin otros cambios.
- Creación: al poner esta ficha en `revision` con Edit, el hook creó `wiki/planes/013-tablero-automatico.md` con `estado: revision`, `modo: ODD`, la rama y el título correctos. Las notas 001 a 012 no cambiaron (mismo resumen SHA-1 antes y después).

**Sin comprobar**

- Linux y macOS.
- Enlace simbólico a un archivo: se probó con una junction.
- CI no ejecuta estas pruebas.
