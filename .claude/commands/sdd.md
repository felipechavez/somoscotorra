---
description: Planifica y ejecuta un requerimiento con SDD (intención, especificación, plan y tareas)
argument-hint: "<requerimiento>"
allowed-tools: Bash(git branch --show-current), Bash(git rev-parse:*)
disable-model-invocation: true
---

Rama actual: !`git branch --show-current`
Carpeta del repositorio: !`git rev-parse --show-toplevel`

Lee `.claude/skills/sdd/SKILL.md` y sigue su procedimiento para este requerimiento, literal: $ARGUMENTS

Si el requerimiento está vacío, pídelo y termina.
