# Sonido al ensordecerse: ficha ODD

**Estado:** en revisión (28-12-2026). Implementado y aprobado por `supervisor` en la primera ronda; falta que el usuario escuche el sonido. Worktree `somoscotorra-sonido-ensordecer`, rama `feature/sonido-de-ensordecer`, sin commit.

<!-- tablero: revision -->

Antecedente: [017-sonidos-de-silenciar](../017-sonidos-de-silenciar/odd.md), que dejó fuera de alcance un sonido propio para ensordecer.

## Petición

Del 28-12-2026:

> quiero agregar el sonido para ensorder por completo. usa el @ensordecer.mp3

## Resultado

En una llamada, al pulsar Ensordecer oyes `ensordecer.mp3`. Solo lo oyes tú, por el altavoz elegido y cuando el cambio ya se ha aplicado.

## Decisiones

**Del usuario**

- Usar `ensordecer.mp3` como sonido de ensordecerse.

**Por defecto**

1. Suena solo al ensordecerte tú con el botón Ensordecer (la bandeja no tiene esa opción). Si el cambio falla o acaba en otro estado, no suena.
2. Suena también si ya estabas silenciado, si estás solo escuchando o si te silenció un moderador: en los tres casos dejas de oír a los demás.
3. Al dejar de estar ensordecido con ese botón no suena nada, porque solo hay un archivo. Pulsar Silenciar estando ensordecido sigue sonando `sonido-on.mp3`.
4. No suena al pulsar durante «Conectando…», al entrar a la sala ya ensordecido ni por el silencio de un moderador.
5. Volumen 1, solo en local. Entra en el grupo de los sonidos de silencio: uno nuevo corta el anterior, y no corta los de entrada y salida.
6. Se oye aunque estés ensordecido: ensordecer silencia el audio remoto, no `playVoiceSound`.

## Cuándo suena

Según cómo termina `applyLocal` (`web/src/voice/controller.ts:1428-1472`) al pedir ensordecer:

| Situación | Estado final | ¿Suena? |
|---|---|---|
| Hablando o ya silenciado | `deafened: true` | Sí |
| Solo escuchando (`listenOnly`) | `deafened: true`, sigue `listenOnly` | Sí |
| Silenciado por un moderador (`micBlocked`), antes o a mitad del cambio | `deafened: true` | Sí |
| El micrófono no se corta y sigue emitiendo | se deshace: `deafened: false` y aviso | No |
| Se sale o se cambia de canal antes de aplicarse | otra generación | No |

Ensordecer nunca abre el micrófono, así que el permiso denegado y la falta de cifrado e2ee no lo impiden.

## Archivos afectados

Las líneas son las de antes del cambio.

- `web/src/voice/sounds.ts:4-28`: sonido `deafen`, con su archivo, su volumen y el corte compartido con `mute` y `unmute`.
- `web/src/voice/controller.ts:218-222` y `:503-520`: `toggleDeafen` avisa del ensordecido aplicado a quien se suscriba con `onDeafened(listener)`, que devuelve la baja.
- `web/src/voice/VoiceContext.tsx:130-133`: conecta ese aviso con `playVoiceSound("deafen", outputIdRef.current)`.
- `web/public/sounds/ensordecer.mp3`: ya copiado, sin seguimiento en git; entra en el commit.
- `docs/referencia.md:132`: añadir el sonido y corregir «no por Ensordecer», que solo vale para los de silencio.
- Pruebas: `sounds.test.ts`, `controller.test.ts` y `VoiceContext.sounds.test.tsx`, en `web/src/voice/`.

Sin dependencias nuevas.

**A tener en cuenta al implementar**

- `applyLocal` muestra `deafened: true` antes de cortar el micrófono (`controller.ts:1446`) y puede deshacerlo después (`:1460-1466`). El aviso va tras esperar a `applyLocal`, no al ver cambiar `session.deafened`.
- No sirve la condición de `notifyMuteToggled` (`:505`): descarta `micBlocked` y `deafened`, y aquí ambos deben sonar. Hay que comprobar la misma generación, que la sesión no esté `disconnected` y `deafened: true` al terminar.
- `onMuteToggled` no cambia: sus pruebas exigen que Ensordecer no avise por ahí (`controller.test.ts:2049`).
- El mock del controlador de `VoiceContext.sounds.test.tsx:12-29` necesita el método nuevo.

## Fuera de alcance

- Sonido al dejar de estar ensordecido.
- Ensordecer desde la bandeja o con un atajo.
- Ajuste para desactivar los sonidos, y recortar o normalizar el mp3.
- `api/`, `infra/` y `desktop/`.

## Criterios de aceptación

- [x] Ensordecerse reproduce `ensordecer.mp3` una vez, a volumen 1 y por el altavoz elegido.
- [x] El aviso llega con el micrófono ya cortado, no al pulsar.
- [x] Suena también estando silenciado, solo escuchando o silenciado por un moderador, incluso si este silencia a mitad del cambio.
- [x] No suena si el micrófono no se corta, ni si se sale o se cambia de canal antes de aplicarse.
- [x] No suena al dejar de estar ensordecido, al entrar a la sala ya ensordecido ni al pulsar durante «Conectando…».
- [x] Silenciar estando ensordecido sigue sonando solo `sonido-on.mp3`, y Ensordecer no reproduce los de silencio.
- [x] Corta el sonido de silencio anterior y este lo corta a él, también si aún esperaba a `setSinkId`; no corta los de entrada y salida.
- [x] `docs/referencia.md` describe el sonido nuevo.
- [x] `npm run lint`, `npm test` y `npm run build` pasan.
- [ ] El usuario lo escucha en una llamada y le parece bien.

## Verificación

**Antes de implementar**

- Sesión principal, en Chromium: el mp3 dura 1,10 s, audible de 0,03 a 0,31 s, con pico 0,12 (`sonido-off.mp3`: 3,34 s y pico 0,14).
- Planificador: el archivo de `web/public/sounds/` es idéntico al de `web/dist/sounds/` que tenía abierto el usuario (mismo SHA-256). La CSP no hay que tocarla (`infra/Caddyfile:93`, `default-src 'self'`).

**Ejecutado por el implementador y repetido por el supervisor** (28-12-2026)

- `npm run lint`, desde `web/`: código 0.
- `npm test`: 64 archivos y 811 pruebas pasadas.
- `npm run build`: código 0, con el aviso conocido de fragmentos de más de 500 kB.
- `node .githooks/scan-leaks.mjs --all`, desde la raíz: código 0.

**Comprobado por el supervisor**

- Doce de las trece mutaciones del código hacen fallar pruebas, entre ellas quitar la generación, quitar el estado final, avisar antes de esperar a `applyLocal`, excluir `micBlocked`, `listenOnly` o silenciado, y sacar el sonido del grupo de corte.
- La otra, quitar la comprobación de `disconnected`, no hace fallar ninguna. Es una guarda defensiva y no le vio consecuencia práctica.
- El mp3 llega idéntico (mismo SHA-256) a `web/dist/sounds/` recién compilado y no lleva etiquetas ID3.

**No verificado**

- La escucha real, en el navegador y en la app de escritorio.
- Las e2e: no se ejecutaron ni se añadieron. El resultado es audio local y la lógica la cubren las pruebas unitarias.
- La imagen de Caddy con el cliente web.

**Límite conocido.** El pico (0,12) es algo menor que el de los sonidos de silencio, ya a volumen 1. Puede oírse bajo; subirlo más exige normalizar el archivo.

## Observaciones

- **Silencio de moderador sobrescrito al ensordecer** (anterior a este cambio, sin corregir, fuera de alcance). Si un moderador silencia mientras se aplica un ensordecido, el `patch` final de `applyLocal` (`controller.ts:1494`, con el cambio puesto) escribe el `muted: false` calculado antes de la espera, aunque `micBlocked` sea `true`. Lo reprodujo el supervisor.
  - Consecuencia deducida leyendo el código, no reproducida: si el moderador quita el silencio y después dejas de estar ensordecido, el micrófono se abriría sin haber pulsado Silenciar.
  - Es el mismo origen que la observación del [plan 017](../017-sonidos-de-silenciar/odd.md). Afecta a la privacidad, así que conviene decidir si se corrige en un cambio aparte.

## Pasos del usuario

- [ ] Escuchar el sonido en una llamada y confirmar que el volumen basta.
- [ ] Hacer el commit, con `web/public/sounds/ensordecer.mp3` incluido.
