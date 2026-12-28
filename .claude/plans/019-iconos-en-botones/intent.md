# Iconos en los botones: intención

Documentos relacionados: [specs.md](specs.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

## Contexto

Petición original del usuario (28-12-2026):

> «Quiero tener más iconos y no tanto texto en los botones de web/. Incremento 1: editar y borrar en canales y mensajes; escuchar/silenciar, pantalla completa y dejar de ver en el visor; ver/dejar de ver en la lista de transmisiones; y que los botones no tapen el contador del canal de voz. Incremento 2: ver, silenciar en el servidor, desconectar y cortar pantalla en los participantes de voz; expulsar y vetar en miembros; cerrar aviso. Solo icono, con title y conservando los aria-label actuales; iconos nuevos en web/src/components/icons.tsx, sin dependencias. Siguen con texto formularios, diálogos, configuración, «Ver todas», «Dejar de ver todas», «Reintentar» y «Descartar».»

El rail, la cabecera del servidor, el compositor y el panel de voz ya usan botones de solo icono, con `aria-label` y `title`. Los quince botones de esta petición siguen con texto.

El trabajo se hace en la rama `feature/iconos-en-botones`, en su propio worktree.

## Problema

- Los botones de fila repiten el mismo texto en cada canal, mensaje, miembro y participante, y ocupan mucho sitio en una barra lateral de 272 px.
- «Editar» y «Borrar» miden juntos unos 117 px. En la barra estrecha (ventanas de hasta 960 px de ancho) tapan el contador del canal de voz.
- La hoja de estilos ya intenta reservar sitio para esos botones, pero la reserva está calculada para el texto y se queda corta. La causa está medida en [plan.md](plan.md).

## Objetivo

Que esos quince botones muestren solo un icono, sin perder nada de lo que hoy comunican: mismo nombre accesible, ayuda al pasar el ratón, foco visible, zona pulsable suficiente y acciones destructivas reconocibles.

## Resultado esperado

- Quince botones de solo icono, repartidos en dos incrementos que se revisan por separado.
- El contador del canal de voz se ve entero mientras los botones están visibles, a cualquier ancho.
- Nueve iconos nuevos en `web/src/components/icons.tsx`, sin dependencias.
- Las pruebas que ya existen siguen pasando sin cambiar sus selectores.

## Decisiones del usuario

1. Los botones afectados son los que enumera la petición, en dos incrementos.
2. Solo icono, con `title`, y se conservan los `aria-label` actuales.
3. Los iconos nuevos van en `web/src/components/icons.tsx`, sin dependencias.
4. Siguen con texto los formularios, los diálogos, la configuración, «Ver todas», «Dejar de ver todas», «Reintentar» y «Descartar».
5. Los botones no pueden tapar el contador del canal de voz.

## Decisiones por defecto

Las propone el plan. Se cambian si no encajan.

| Nº | Decisión | Motivo |
|---|---|---|
| D-1 | El `title` es el mismo texto que el `aria-label` (por ejemplo, «Borrar general») | Una sola fuente de texto, y la ayuda dice sobre qué se actúa. Es lo que ya hacen el panel de voz y «Crear canal de texto» |
| D-2 | Excepción: con la pantalla completa activa, el `title` es «Salir de pantalla completa» y el icono cambia. El `aria-label` no cambia | El estado ya lo da `aria-pressed`. Es el mismo patrón que «Mostrar contraseña» (`PasswordInput.tsx:27-34`) |
| D-3 | El icono representa lo que hará el botón, no el estado actual: ojo para «Ver», ojo tachado para «Dejar de ver» | Coincide con el nombre accesible y con el botón de la contraseña |
| D-4 | Borrar canal, borrar mensaje, expulsar, vetar, desconectar y cortar pantalla llevan el icono en rojo (`--danger`). Cada uno tiene además un dibujo distinto | Se distinguen de editar y ver sin depender solo del color |
| D-5 | Silenciar en el servidor no va en rojo | Se deshace con el mismo botón |
| D-6 | «Desconectar» y «Cortar pantalla» siguen actuando al primer clic, sin diálogo | Es el comportamiento actual y la petición no lo cambia |
| D-7 | «Expulsar y vetar en miembros» es el cajón de miembros. En Ajustes del servidor los dos botones siguen con texto | La petición deja la configuración con texto |
| D-8 | «Cerrar aviso» es el aviso global de `AppLayout.tsx:148`. El aviso de actualización de escritorio («Actualizar y reiniciar» y «Ahora no») no cambia | Es el único botón que se llama así. «Ahora no» aplaza, no cierra sin más |
| D-9 | «Vista previa», en la lista de transmisiones, también pasa a icono (ojo) | Es el mismo botón que «Ver», cuando la pantalla es la propia |
| D-10 | Botones de 28 px en filas y avisos, y de 32 px en el visor y la lista de transmisiones | Mantiene la altura actual y supera los 24 px de WCAG 2.2 AA (2.5.8) |
| D-11 | La reserva de sitio se corrige también en los canales de texto | Comparten los mismos botones: hoy también pisan unos 3 px de su contador |
| D-12 | No se crea un componente `IconButton` | La petición no pide refactorizar, y la app ya usa `button` con un icono dentro |

## Principios

- No se pierde información: lo que decía el texto lo dicen el nombre accesible y el `title`.
- El color nunca es la única señal.
- Reutilizar lo que hay: `Glyph`, los iconos existentes y los tokens de `styles.css`.
- Sin dependencias, sin cambios en la API y sin cambios de comportamiento.
- Datos ficticios en pruebas y documentación.

## Fuera de alcance

- Los textos que el usuario ha pedido conservar.
- Diálogos de confirmación nuevos.
- Los iconos de estado de `web/src/voice/icons.tsx`.
- Un tooltip propio: se usa el `title` del navegador.
- Otros botones con texto que no aparecen en la petición:
  - Panel de voz: «Volver a entrar», «Cerrar», «Activar audio», «Reintroducir contraseña» y «Ver transmisiones (n)».
  - Cabecera del canal: «Chat» y «Transmisiones».
  - Chat: «Mensajes nuevos», «Quitar» y «Cancelar» de los adjuntos en preparación, la descarga de adjuntos, y «Cancelar» y «Guardar» del editor de mensajes.
  - Barra lateral: «Activar notificaciones de menciones».
  - Aviso de actualización de escritorio.

## Referencias

- Convenciones, comandos y privacidad: `AGENTS.md`.
- Arquitectura y fases: `plan-arquitectura-y-fases.md`.
- Vista de transmisiones: `.claude/plans/010-ver-todas-las-transmisiones/`.
- Descripción de la interfaz: `docs/referencia.md`, líneas 141, 142 y 145.
