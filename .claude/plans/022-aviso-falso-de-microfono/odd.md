# Aviso falso de micrófono al cancelar la pantalla compartida: ficha ODD

**Estado:** en revisión (29-12-2026). Implementado y aprobado por `supervisor` en la primera ronda; falta que el usuario lo pruebe en una llamada. Sin commit todavía. Worktree y rama `fix/aviso-falso-de-microfono`, creada desde `main` local.

<!-- tablero: revision -->

## Petición

Del 29-12-2026, con una captura del panel de voz que mostraba «No hay permiso para usar el micrófono: estás en el canal solo escuchando. Permítelo en el navegador y pulsa «Activar micrófono».»:

> estoy en un canal hablando y sale esto,, que es?

Tras explicarle la causa y proponerle «Ese aviso debe salir solo cuando el error sea del micrófono, con una prueba que cancele la ventana de compartir pantalla»:

> sí, corrígelo en una rama nueva desde main

## Resultado

Cancelar la ventana de compartir pantalla, o que falle su captura, ya no muestra el aviso de micrófono. El aviso sale solo cuando lo que falla es el micrófono.

## Causa

Leída en el código, no reproducida:

- `web/src/voice/controller.ts:949-951`: el manejador de `RoomEvent.MediaDevicesError` pone `micErrorText(error)` como aviso sin mirar qué dispositivo falló.
- `livekit-client` 2.26.2 emite ese evento cuando falla la captura de cualquier fuente, también la pantalla (`src/room/participant/LocalParticipant.ts:541`). El segundo argumento, `kind`, lo dice: `audioinput` para el micrófono, `videoinput` para la cámara y `undefined` para la pantalla (`src/room/track/utils.ts:213-221`).
- Al cancelar, el navegador rechaza con `NotAllowedError`, que `micErrorText` traduce a falta de permiso de micrófono (`web/src/voice/messages.ts:40-44`).
- El manejador solo cambia `notice`: el micrófono sigue abierto, y `listenOnly` y `muted` no cambian. El texto «solo escuchando» es falso en ese caso.

## Decisiones

**Del usuario**

- El aviso sale solo si el error es del micrófono, con una prueba que cancele la ventana de compartir pantalla.
- Se corrige en una rama nueva desde `main`.

**Por defecto**

1. Se filtra por `kind === "audioinput"`. Con `undefined` o `videoinput` no se toca `notice`, así que un aviso legítimo anterior se conserva.
2. Los fallos de pantalla los sigue tratando solo `toggleScreenShare`: cancelar no avisa y un fallo real deja su propio aviso (`controller.ts:583-588`).
3. Los textos no cambian.

## Archivos afectados

Las líneas citadas en esta ficha son las de antes del cambio.

- `web/src/voice/controller.ts:949-951`: recibir `kind` y avisar solo con `audioinput`.
- `web/src/voice/controller.test.ts`: el doble de la sala y las pruebas.

Sin dependencias nuevas.

**A tener en cuenta al implementar**

- `FakeRoom` lanza `screenError` (`controller.test.ts:93`) y `micEnableError` (`:127`) sin emitir `MediaDevicesError`; por eso la prueba de cancelar (`:521`) pasa hoy con el fallo presente. Debe emitirlo antes de lanzar, como el SDK: con `undefined` para la pantalla y `"audioinput"` para el micrófono.
- Un fallo al abrir el micrófono también pone el aviso desde los `catch` del controlador (`controller.ts:1388`, `:1415` y `:1459`). Para probar el manejador hay que emitir el evento con `"audioinput"` directamente en una sala conectada.

## Fuera de alcance

- Cambiar los textos o el diseño de los avisos.
- Ampliar la e2e de cancelar (`web/e2e/pantalla.spec.ts:413`), que comprueba el aviso de pantalla y las alertas, pero no el aviso de micrófono.
- `api/`, `infra/` y `desktop/`.

## Criterios de aceptación

- [x] Cancelar la ventana de compartir pantalla con el micrófono abierto deja `notice` en `null` y no cambia `listenOnly` ni `muted`.
- [x] Un fallo real de la captura de pantalla deja solo el aviso de pantalla, sin el de micrófono.
- [x] Un `MediaDevicesError` con `audioinput` sigue mostrando el aviso de micrófono.
- [x] Sin permiso de micrófono se sigue entrando solo escuchando, silenciado y con el aviso.
- [x] La prueba de cancelar falla con el código anterior y pasa con el corregido.
- [x] `npm run build`, `npm run lint` y `npm test` pasan.
- [ ] El usuario cancela la ventana de compartir pantalla en una llamada y no ve el aviso.

## Verificación

**Antes de implementar** (planificador, leyendo el código)

- La causa, en `controller.ts` y en las fuentes de `livekit-client` 2.26.2, la versión que fija `web/package-lock.json`.
- `web/src/voice/` es igual en `main` local y en `origin/main`.

**Ejecutado por el implementador y repetido por el supervisor** (29-12-2026, desde `web/`)

- `npm run build` y `npm run lint`: código 0.
- `npm test`: 63 archivos y 768 pruebas pasadas.
- `controller.test.ts` con el manejador anterior: fallan 2 de 160, la de cancelar y la del fallo real de pantalla.
- `controller.test.ts` con la condición del manejador siempre falsa: falla 1 de 160, la nueva del error de micrófono.
- `node .githooks/scan-leaks.mjs --all`, desde la raíz: código 0.

**Ejecutado solo por el implementador**

- `npm ci`: código 0.

**Comprobado por el supervisor, leyendo el código**

- En `livekit-client` 2.26.2, `LocalParticipant.ts:541` es el único origen del evento.

**No verificado**

- Que el usuario hubiera cancelado la ventana de compartir pantalla antes de ver el aviso: se deduce del código y de que seguía hablando.
- El comportamiento en un navegador real y en la app de escritorio.
- Las pruebas e2e, que no se ejecutaron.

## Observaciones

Nota del supervisor, no bloqueante y anterior a este cambio:

- **Captura denegada por el sistema.** `isScreenShareCancel` (`web/src/voice/screen.ts:49-52`) trata todo `NotAllowedError` como una cancelación. Si el sistema operativo deniega la captura con ese nombre, no saldrá ningún aviso. Sin probar en un navegador real y sin corregir, fuera de alcance.

## Pasos del usuario

- [ ] Compartir pantalla en una llamada, cancelar la ventana y confirmar que no sale el aviso.
- [ ] Hacer el commit.
