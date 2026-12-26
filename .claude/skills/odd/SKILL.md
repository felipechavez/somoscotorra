---
name: odd
description: "Procedimiento ODD (one-shot development) para cambios muy sencillos: una sola pieza, sin decisiones de diseño y con una sola ficha versionada (`odd.md`). Úsala cuando el triaje indique ODD o el usuario pida un cambio directo con /odd."
---

# ODD: cambio directo en un paso

## Cuándo usarla
Solo si se cumplen todas estas condiciones:
- Un solo incremento y sin decisiones de diseño o de seguridad pendientes.
- Una sola carpeta de nivel superior (`api/`, `web/`, `infra/` o `desktop/`).
- Como máximo 3 archivos de código (los archivos de prueba no cuentan en este límite; las pruebas obligatorias de `api/` siguen siendo obligatorias).
- Nada que toque auth, permisos o datos personales.
- Comprobable con pruebas existentes o una nueva. Si toca `api/`, aplica `.claude/skills/pruebas-api/SKILL.md` y añade las pruebas obligatorias; un cambio en `api/` que no pueda cubrirlas no es ODD.

Si no se cumplen, es SDD: usa la skill `sdd`.

## Pasos
0. **Rama.** Si la rama actual es `main`, para, muestra la carpeta de trabajo y pide confirmación al usuario antes de editar.
1. **Escribir la ficha.** Antes de implementar, lanza `planificador` (herramienta Agent, `subagent_type: planificador`) con el encargo «Ficha ODD» y la petición literal. Guarda un solo archivo, `.claude/plans/NNN-slug/odd.md`, con el resultado, los criterios de aceptación y el marcador del tablero (su valor inicial, en `.claude/agents/planificador.md`). Es obligatoria en todo ODD, también si el cambio es solo documentación. Los cambios triviales de «Flujo según tamaño» (`AGENTS.md`) que no pasan por ODD siguen sin ficha.
2. **Implementar.** Lanza `implementador` con la petición literal y la ruta de la ficha. La documentación trivial (`.md` o `.txt` fuera de `.claude/` y `.githooks/`) la edita la sesión principal, sin agente.
3. **Revisar una vez.** Lanza `supervisor` con la petición original, el informe del implementador y la ruta de la ficha. Si responde `CAMBIOS REQUERIDOS`, reanuda al implementador con SendMessage. Tras dos rechazos, consulta al usuario. Si el cambio es solo documentación sin seguridad ni datos personales, no hace falta revisión.
4. **Cerrar.** Reanuda al mismo `planificador` con SendMessage, pásale los informes (o lo que hayas comprobado tú si no hubo agentes) y pídele que actualice el Estado, el marcador del tablero, los criterios y la Verificación de la ficha solo con lo comprobado de verdad. Después resume en pocas líneas y sugiere `/commit`.

## Si el cambio crece
Si aparece más de un incremento o una decisión de diseño, para, lo indicas y propones pasar a la skill `sdd`. El plan SDD reutiliza la misma carpeta y número: `odd.md` queda como antecedente, enlazado desde `intent.md`.
