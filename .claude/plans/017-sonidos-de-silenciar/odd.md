# Sonidos al silenciarse y volver a hablar: ficha ODD

**Estado:** en revisión (26-12-2026). Implementado y aprobado por `supervisor` en la primera ronda; falta que el usuario escuche los sonidos. Worktree y rama `feature/recuperacion-por-correo`, en un commit aparte del plan 015.

<!-- tablero: revision -->

## Petición

Del 26-12-2026:

> en la carpeta la app web agrege nuevos sonidos @web/public/sounds/sonido-off.mp3 y @web/public/sounds/sonido-on.mp3
>
> uno es para mutearse y otro para desmutearse .. implementalos porfavor

## Resultado

En una llamada, al silenciarte oyes `sonido-off.mp3` y al volver a hablar, `sonido-on.mp3`. Solo los oyes tú, por el altavoz elegido y cuando el cambio ya se ha aplicado.

## Decisiones

**Del usuario**

- Usar los dos mp3 que añadió: uno para silenciarse y otro para quitar el silencio.

**Por defecto**

1. `sonido-off.mp3` es silenciarse y `sonido-on.mp3`, volver a hablar (por el nombre: micrófono off/on).
2. Suenan solo por la acción propia de silenciar o quitar el silencio, con el botón o la bandeja, una vez aplicada. Si falla o acaba en otro estado, no suena nada.
3. No suenan por el botón Ensordecer, el silencio de un moderador, la tecla de push-to-talk, entrar a la sala ni pulsar durante «Conectando…».
4. Pulsar Silenciar estando ensordecido quita las dos cosas, así que suena `sonido-on.mp3`.
5. «Activar micrófono» (solo escuchando) es el mismo botón: si el micrófono se abre, suena `sonido-on.mp3`.
6. Se oyen solo en local, con `playVoiceSound`; no se envían a la sala.
7. Volumen 1 para estos dos, porque están grabados mucho más bajo; los de entrada y salida siguen a 0,5.
8. Al pulsar rápido, el sonido nuevo de silencio corta el anterior (duran 2-3 s). No corta los de entrada y salida.

## Archivos afectados

Las líneas citadas en esta sección son las de antes del cambio.

- `web/src/voice/sounds.ts:4-25`: sonidos `mute` y `unmute`, volumen por sonido y corte del anterior.
- `web/src/voice/controller.ts:478-491`: `toggleMute` avisa del resultado aplicado a quien se suscriba con `onMuteToggled(listener)`, que devuelve la baja.
- `web/src/voice/VoiceContext.tsx:124-146`: conecta ese aviso con `playVoiceSound` y `outputIdRef`.
- `web/public/sounds/sonido-off.mp3` y `sonido-on.mp3`: ya están, sin seguimiento en git; entran en el commit.
- `docs/referencia.md:132`: descripción de los sonidos.
- Pruebas: `sounds.test.ts`, `controller.test.ts` y `VoiceContext.sounds.test.tsx`, en `web/src/voice/`.

Sin dependencias nuevas.

**A tener en cuenta al implementar**

- `applyLocal` (`controller.ts:1406-1450`) no devuelve el resultado y puede cambiarlo: sin permiso de micrófono, pista que no se corta o e2ee sin cifrado. Hay que comparar lo pedido con el estado final, en la misma sesión.
- Si un moderador silencia mientras se abre el micrófono, `syncPermissions` marca `micBlocked` (`controller.ts:1177`), pero `applyLocal` puede escribir después `muted: false` (`:1448`). Con `micBlocked` al terminar no debe sonar `sonido-on.mp3`.
- Con altavoz elegido, `play()` espera a `setSinkId` (`sounds.ts:19-21`). Un sonido cortado durante esa espera no debe arrancar después.
- El mock del controlador en `VoiceContext.sounds.test.tsx:11-23` necesita el método nuevo. `VoiceContext.tray.test.tsx` usa el controlador real, así que no.

## Fuera de alcance

- Sonido propio para ensordecer.
- Ajuste para desactivar los sonidos.
- Recortar o normalizar los mp3.
- `api/`, `infra/` y el plan 015.

## Criterios de aceptación

- [x] Silenciarse reproduce `sonido-off.mp3` y quitar el silencio, `sonido-on.mp3`, a volumen 1 y por el altavoz elegido.
- [x] El botón y la bandeja se comportan igual, porque ambos pasan por `toggleMute`.
- [x] El aviso llega con el cambio ya aplicado, no al pulsar.
- [x] Silenciar estando ensordecido avisa de que se vuelve a hablar.
- [x] No hay aviso si no se abre el micrófono, no se corta la pista, falta el cifrado e2ee o un moderador silencia, tampoco a mitad del cambio.
- [x] No hay aviso por Ensordecer, push-to-talk, entrar a la sala ni pulsar durante «Conectando…».
- [x] Un sonido de silencio corta el anterior, también si aún esperaba a `setSinkId`, y no corta los de entrada y salida.
- [x] Los sonidos de entrada y salida no cambian (volumen 0,5).
- [x] `docs/referencia.md` describe los sonidos nuevos.
- [x] `npm run build`, `npm run lint` y `npm test` pasan.
- [ ] El usuario los escucha en una llamada y le parecen bien.

## Verificación

**Antes de implementar**

- Sesión principal, en Chromium: `sonido-off.mp3` dura 3,34 s (audible de 0,1 a 0,6 s, pico 0,14) y `sonido-on.mp3`, 2,43 s (audible de 0,2 a 0,7 s, pico 0,16). Los picos de `entrada.wav` y `salida.wav` son 0,96 y 0,63.
- Planificador, leyendo el código: la CSP de la app no hay que tocarla (`infra/Caddyfile:93`, `default-src 'self'`), y `main` no ha cambiado `web/src/voice/` ni `docs/referencia.md` respecto a esta rama.

**Ejecutado por el implementador y repetido por el supervisor** (26-12-2026, desde `web/`)

- `npm run lint`: código 0.
- `npm test`: 63 archivos y 765 pruebas pasadas.
- `npm run build`: código 0, con el aviso conocido de fragmentos de más de 500 kB.
- `node .githooks/scan-leaks.mjs --all`, desde la raíz: código 0.

**Ejecutado solo por el implementador**

- `npm ci`, con `package-lock.json` sin cambios.

**Comprobado por el supervisor**

- Las cinco mutaciones del código hacen fallar pruebas: `micBlocked` (1), estado final (4), generación (1), corte durante `setSinkId` (1) y `pause()` (1).
- Los mp3 llegan idénticos a `dist/sounds`.

**Comprobado leyendo el código, sin prueba nueva**

- El botón y la bandeja llaman al mismo `toggleMute` (`VoicePanel.tsx:110`, `VoiceContext.tsx:97`).

**No verificado**

- La escucha real en el navegador y en la app de escritorio, incluida la bandeja con la ventana oculta.
- Que off y on no estén invertidos y que el volumen baste.

**Límite conocido.** Aun a volumen 1, el pico queda en 0,14-0,16, frente a 0,48 de la entrada y 0,31 de la salida a 0,5. Pueden oírse bajos; subirlos más exige normalizar los archivos.

## Observaciones

Notas del supervisor, no bloqueantes:

- **Silencio de moderador sobrescrito** (gravedad muy baja, anterior a este cambio). Si un moderador silencia y vuelve a permitir mientras se abre el micrófono, `applyLocal` (`controller.ts:1470`) puede sobrescribir ese silencio: la interfaz queda en `muted=false` con la pista cerrada y ahora, además, suena `sonido-on.mp3`. Sin corregir, fuera de alcance.
- **Push-to-talk.** Con el modo activo, quitar el silencio con el botón hace sonar `sonido-on.mp3` aunque el micrófono no se abra hasta pulsar el atajo. Es coherente con las decisiones 2 y 3.

## Pasos del usuario

- [ ] Escuchar los dos sonidos en una llamada y confirmar que no están invertidos y que el volumen basta.
- [ ] Hacer el commit, sin mezclar los cambios del plan 015.
