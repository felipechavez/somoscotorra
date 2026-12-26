# Ficha obligatoria en todo cambio ODD: ficha ODD

**Estado:** hecho (25-12-2026). Parte 1 aprobada por `supervisor` en segunda ronda, en el commit `81852a3`; parte 2 aprobada, con una aclaración posterior a la revisión en `AGENTS.md:85` (ver Verificación). Rama `feature/version-visible`, sin worktree.

<!-- tablero: hecho -->

La parte 1 se documenta a posteriori: la regla que obliga a escribir esta ficha antes de implementar nació con ella. Para la parte 2, la ficha es previa.

## Petición

Del 25-12-2026:

- «necesito que ODD cree la documentación, siempre».
- A la pregunta «¿Añado la ficha obligatoria a la fila «Pequeño o mediano» de AGENTS.md y corrijo el aviso del hook plan-mode.mjs para que admita ODD?»: «si, añade la ficha obligatoria y corrige el hook».

## Resultado

1. **Parte 1:** todo ODD deja una ficha versionada, `.claude/plans/NNN-slug/odd.md`. La escribe `planificador` antes de implementar y la actualiza tras la revisión.
2. **Parte 2:** la tabla «Flujo según tamaño» exige esa ficha en los cambios pequeños o medianos, y los avisos del modo plan admiten los dos formatos: los cuatro documentos SDD o `odd.md`.

## Decisiones

**Del usuario**

- ODD crea documentación siempre.
- La ficha es obligatoria en la fila «Pequeño o mediano», y se corrige el hook.

**Por defecto**

- Un solo archivo por cambio ODD, no los cuatro de SDD, con el mismo correlativo que los planes.
- La fila «Trivial» sigue sin ficha.
- Si un ODD pasa a SDD, se reutilizan carpeta y número, y `odd.md` queda como antecedente.
- En el hook solo cambian los textos, que nombran los dos formatos porque el hook no sabe qué modo se eligió. La lógica de bloqueo no cambia.
- Se trata como ODD aunque sus límites hablan de carpetas de producto (`api/`, `web/`, `infra/`, `desktop/`) y este cambio es del flujo de trabajo: queda un solo archivo de código, sin decisiones pendientes y comprobable con pruebas.

## Archivos afectados

Parte 1 (hecha):

- `.claude/skills/odd/SKILL.md:20-23,26`: pasos de la ficha y del cierre, y paso a SDD.
- `.claude/commands/odd.md:2`: descripción.
- `.claude/agents/planificador.md:24-37`: sección «Ficha ODD»; ajustes en 3, 9, 13, 18-19, 40-41 y 64.
- `AGENTS.md:63,74,78,92`: tabla de agentes y reglas.

Parte 2 (líneas anteriores al cambio):

- `AGENTS.md:85`: fila «Pequeño o mediano».
- `.claude/hooks/plan-mode.mjs:7-13`: textos `AVISO` y `POST`. El comentario de la línea 4 también habla solo de SDD.
- `.claude/hooks/tests/plan-mode.test.mjs:32-36,78-82`: pruebas de los dos textos.

## Fuera de alcance

- La lógica de bloqueo de `plan-mode.mjs`, y los hooks `require-agents.mjs` y `block-git-write.mjs`.
- Un hook que compruebe que la ficha existe: la obligación queda en las instrucciones.
- Fichas retroactivas de cambios pequeños anteriores.
- Los criterios que separan SDD de ODD.

## Criterios de aceptación

Parte 1:

- [x] La skill `odd` exige la ficha antes de implementar y su actualización al cerrar.
- [x] `planificador` define las secciones de la ficha y qué hacer si no puede escribir.
- [x] `AGENTS.md` dice que todo ODD deja una ficha versionada.

Parte 2:

- [x] La fila «Pequeño o mediano» exige la ficha de `planificador` antes de `implementador` y su cierre tras la revisión.
- [x] La fila «Trivial» no cambia.
- [x] `AVISO` y `POST` admiten los cuatro documentos SDD o `odd.md`, según el modo.
- [x] Las pruebas comprueban que los dos textos mencionan ambos formatos.
- [x] El diff de `plan-mode.mjs` solo toca textos y comentarios, y las pruebas de bloqueo existentes pasan sin modificarse.

## Verificación

**Parte 1:** los tres criterios están comprobados leyendo los archivos. Son instrucciones en Markdown, sin pruebas automáticas.

**Parte 2:** aprobada por `supervisor` (25-12-2026). Ejecutado por implementador y supervisor, desde la raíz:

- Pruebas de `.claude/hooks/tests/`: 35 pasadas, 0 fallos. La nueva está en `plan-mode.test.mjs:38-46`.
- Pruebas de `.githooks/tests/`: 9 pasadas, 0 fallos.
- `node .githooks/scan-leaks.mjs --all`: código 0.
- Diff: en `plan-mode.mjs` solo cambian las líneas 4, 10 y 13 (comentario y textos); en `AGENTS.md`, solo la fila «Pequeño o mediano».

**No ejecutado:** que la prueba nueva fallaría con los textos anteriores se dedujo del diff.

**Posterior a la revisión:** el supervisor señaló, como hallazgo menor no bloqueante, que la fila pedía ODD para cualquier cambio de un incremento, aunque tocara auth o varias carpetas. La sesión principal añadió después en `AGENTS.md:85` «(si no cumple los criterios de ODD, SDD)». El supervisor no ha revisado esa aclaración.
