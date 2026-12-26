# Ver todas las transmisiones: intención

Documentos relacionados: [specs.md](specs.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

## Contexto

Sprint 10. La documentación se escribe con la implementación ya en curso en la rama `feature/ver-todas-las-transmisiones`, sin worktree. El punto de partida es el commit `a910d65`.

Petición original del usuario:

> «necesito que la pantalla de tranmisiciones se permita visualizar todas las transmisiones disponibles dentro del canal donde se este ubicado»

Y después:

> «no olvides crear el sprint 10»

## Problema

- La vista de transmisiones muestra una sola a la vez: `watching` guarda un único usuario (`web/src/voice/controller.ts:55-56`).
- Elegir otra transmisión suelta la anterior, así que no se pueden comparar ni seguir dos pantallas a la vez.

## Objetivo

Que quien está en un canal de voz pueda ver a la vez todas las transmisiones de ese canal, o solo las que elija.

## Resultado esperado

- «Ver todas» abre de una vez todas las transmisiones del canal.
- Cada transmisión tiene su visor, con «Pantalla completa» y «Dejar de ver» propios.
- «Ver» añade una transmisión sin quitar las demás.
- Al abrir la vista de transmisiones se ven todas de inmediato, sin audio.
- «Dejar de ver todas» cierra de una vez las abiertas.
- Se ven varias, pero suena como máximo una, elegida por el usuario.
- Con una sola transmisión, la vista conserva el aspecto actual.

## Decisiones del usuario

1. La pantalla de transmisiones debe permitir ver todas las disponibles en el canal en el que se está.
2. Este trabajo es el sprint 10.
3. «sí, agrega el botón «Dejar de ver todas», pero es posible poder solo visualizar pero sin audio. pero si seleccionas una que sea con audio si es que esta compartido?»: hay botón «Dejar de ver todas», se puede mirar sin sonido y suena solo la transmisión elegida. Sustituye a la decisión por defecto anterior, por la que sonaban todas.

4. «funciona, es posible hacer que funcione con vista previa de inmediato?»: al abrir la vista se muestran todas las transmisiones, sin audio. Sustituye a la decisión por defecto anterior, por la que no se abrían solas.

## Decisiones por defecto

Fijadas por la sesión principal para la implementación. El usuario puede cambiarlas.

- **Con la vista abierta se ven todas**, también las que empiezan después. Lo cerrado a mano no se reabre mientras siga abierta. Con la vista cerrada no se abre nada solo.
- **Al volver al chat** se dejan de ver todas menos la que se escucha.
- **«Ver todas»** aparece con dos o más transmisiones e incluye la vista previa propia.
- **«Ver» añade**, también desde el listado de canales; antes sustituía a la que se miraba.
- **«Ver todas» abre sin audio**; si ya se escuchaba una, esa sigue sonando.
- **«Ver» elige el audio** de la que abre, salvo que no comparta audio y ya suene otra. La propia nunca suena.
- **Sin relevo automático:** si la que suena termina o se deja de ver, no se elige otra.
- **Sin límite** de transmisiones simultáneas.

## Principios

- Solo se descarga lo que se mira.
- Quitar una transmisión, o que termine, no interrumpe las demás.
- El cifrado de extremo a extremo no se relaja: nunca se pide una pista sin cifrar en un canal cifrado.

## Fuera de alcance

- Transmisiones de otros canales: solo se está en una sala a la vez.
- Volumen o silencio por transmisión, reordenar visores y destacar uno.
- Recordar qué se miraba al salir, cambiar de canal o perder la sala.
- Cambios en `api/`, `infra/` o `desktop/`, y dependencias nuevas.

## Referencias

- `AGENTS.md`, `plan-arquitectura-y-fases.md` (Fase 4) y `docs/referencia.md` («Pantalla compartida»).
- Estilo: `.claude/plans/009-supresion-de-ruido/`.
