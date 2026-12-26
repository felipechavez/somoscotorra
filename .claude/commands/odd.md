---
description: Ejecuta un cambio muy sencillo en un paso, con una sola ficha versionada (ODD)
argument-hint: "<requerimiento>"
allowed-tools: Bash(git branch --show-current), Bash(git rev-parse:*)
disable-model-invocation: true
---

Rama actual: !`git branch --show-current`
Carpeta del repositorio: !`git rev-parse --show-toplevel`

Lee `.claude/skills/odd/SKILL.md` y sigue su procedimiento para este requerimiento, literal: $ARGUMENTS

Si el requerimiento está vacío, pídelo y termina.
