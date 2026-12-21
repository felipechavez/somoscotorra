---
description: "Crea un sprint: el planificador decide el modo (SDD u ODD) y si usa worktree; luego lo prepara"
argument-hint: "<requerimiento>"
allowed-tools: Agent, Read, Bash(git status:*), Bash(git branch --show-current), Bash(git worktree list:*), Bash(git worktree add:*), Bash(git switch -c:*), Bash(git rev-parse:*), Bash(git cat-file:*)
disable-model-invocation: true
---

Requerimiento (literal): $ARGUMENTS

Si el requerimiento está vacío, pídelo y termina. No ejecutes nada más.

## Estado actual
!`git branch --show-current`
!`git status --porcelain`
!`git worktree list`
!`git rev-parse --show-toplevel`

## Pasos

1. **Triaje.** Lanza el agente `planificador` (herramienta Agent, `subagent_type: planificador`) con este encargo: «Modo triaje. No escribas ningún archivo. Petición literal: <requerimiento>. Devuelve Modo, Worktree, Slug y Motivo según tu sección de triaje.»

   Valida el slug con la expresión `^[a-z0-9]+(-[a-z0-9]+)*$` antes de usarlo en ningún comando. Si no la cumple, para y dilo.

2. **Si Worktree es `sí`** (siempre en SDD):
   - **Los archivos del flujo deben estar en `main`.** El worktree sale de `main` y solo contiene lo versionado. Comprueba con `git cat-file -e main:.claude/skills/sdd/SKILL.md`, `git cat-file -e main:.claude/commands/sdd.md` y lo mismo para `odd` (`main:.claude/skills/odd/SKILL.md` y `main:.claude/commands/odd.md`), y también `git cat-file -e main:.claude/agents/planificador.md`, para que el worktree tenga el planificador nuevo. Si alguno falla, para y di al usuario que primero debe commitear estos cambios en `main` con `/commit`.
   - Comprueba que no existen la rama `feature/<slug>` (`git rev-parse --verify feature/<slug>` debe fallar) ni la carpeta del worktree (mira `git worktree list`). Si existe, para y dilo.
   - Calcula la ruta del worktree desde `git rev-parse --show-toplevel`: la carpeta padre del repositorio, más `somoscotorra-<slug>` (no relativa al directorio actual).
   - Crea el worktree desde la `main` local: `git worktree add -b feature/<slug> <ruta-calculada> main`.
   - Avisa de que los cambios sin commit de la sesión actual no pasan al worktree.
   - **No sigas con el flujo en esta sesión.** Las reglas de los hooks se aplican al repositorio de la sesión; para que sigan activas, el trabajo debe hacerse en una sesión abierta en la carpeta del worktree.
   - Responde con la ruta, la rama y el comando para pegar en una sesión nueva abierta en esa carpeta: `/sdd <requerimiento>` si el modo es SDD, o `/odd <requerimiento>` si es ODD.

3. **Si Worktree es `no`** (solo puede ocurrir en ODD):
   - Si la rama actual es `main` y no hay cambios sin commit, crea la rama con `git switch -c feature/<slug>`. Si hay cambios sin commit o ya estás en otra rama, no crees ninguna: indícalo y sigue en la rama actual.
   - Sigue la skill `odd` (`.claude/skills/odd/SKILL.md`) con el requerimiento literal.

4. Informa en este orden: modo, worktree, motivo del triaje, y el siguiente paso.
