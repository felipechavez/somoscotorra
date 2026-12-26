---
name: sdd
description: Procedimiento de Spec-Driven Development (SDD) para requerimientos grandes, con varios incrementos o decisiones de diseño. Úsala cuando el triaje indique SDD o el usuario pida planificar con SDD. No sirve para cambios sencillos (van con la skill odd).
---

# SDD: desarrollo guiado por especificación

## Cuándo usarla
- El requerimiento tiene varios incrementos, decisiones de arquitectura o de seguridad, o toca varias carpetas (`api/`, `web/`, `infra/`, `desktop/`).
- Si durante la ejecución de un cambio ODD aparece algo de esto, para y pasa a SDD.

## Pasos
0. **Rama.** Si la rama actual es `main`, para, muestra la carpeta de trabajo y pide confirmación al usuario antes de editar.
1. **Planificar.** Lanza el agente `planificador` (herramienta Agent, `subagent_type: planificador`) con la petición literal del usuario. Debe guardar los cuatro documentos en `.claude/plans/NNN-slug/` (intent, specs, plan, tasks). `tasks.md` debe llevar, por cada tarea T-NN, las líneas **Pruebas unitarias:** y **Pruebas e2e:** (o «No aplica» con el motivo). Si no puede escribir (modo plan), pide que devuelva los documentos completos y guárdalos cuando el usuario lo apruebe.
2. **Decidir.** Muestra al usuario las «Preguntas abiertas» y las «Decisiones por defecto» del informe. No implementes hasta que las confirme o diga que sigas con los valores por defecto.
3. **Implementar por incrementos.** En el orden de `plan.md`, para cada incremento:
   a. Lanza `implementador` con la petición literal, el incremento completo (sus tareas T-NN de `tasks.md`) y la ruta de los documentos. Marca sus tareas como hechas en `tasks.md` solo cuando sus pruebas pasan, y lo indica en su informe. Al empezar y al avanzar, actualiza también el marcador `<!-- tablero: VALOR -->` de `tasks.md` (valores en `.claude/agents/planificador.md`).
   b. Lanza `supervisor` con la petición original, los informes completos del planificador y del implementador (no resúmenes) y la ruta de `.claude/plans/NNN-slug/`. Pídele que verifique las tareas T-NN de `tasks.md`: ejecutar sus pruebas unitarias y e2e, y validar cada «No aplica» con su motivo.
   c. Si responde `CAMBIOS REQUERIDOS`, reanuda al mismo implementador con SendMessage y sus hallazgos. Tras dos rechazos, para y consulta al usuario.
   d. Pasa al siguiente incremento.
4. **Cerrar.** Actualiza el estado y el marcador del tablero en `tasks.md`, resume lo hecho y lo pendiente, y sugiere `/commit` al usuario. Los commits los hace él.

## Pruebas
- Cada incremento define dos tipos de prueba cuando aplique: **unitarias** (API: las de `.claude/skills/pruebas-api/SKILL.md` con las seis categorías; web: Vitest con `npm test` en `web/`) y **punto a punto** (Playwright en `web/e2e/`, `npm run test:e2e`, con la API levantada con docker compose según `AGENTS.md`).
- El supervisor comprueba que las pruebas se ejecutaron y pasaron, no solo que existen.
- Una tarea no está hecha sin sus pruebas en verde.

## Reglas
- Si el sprint vive en un worktree, la sesión debe estar abierta en la carpeta de ese worktree.
- Las pruebas, la seguridad y las credenciales se rigen por `AGENTS.md`.
