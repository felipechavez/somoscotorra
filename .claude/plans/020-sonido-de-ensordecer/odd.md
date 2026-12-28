# Sonidos al ensordecerse y al volver a oír: ficha ODD

**Estado:** en revisión (28-12-2026). Las dos partes están implementadas y aprobadas por `supervisor`, cada una en la primera ronda; falta que el usuario escuche los sonidos. La primera (ensordecerse) está en el commit `782d879`; la segunda (volver a oír), sin commit. Worktree `somoscotorra-sonido-ensordecer`, rama `feature/sonido-de-ensordecer`.

<!-- tablero: revision -->

Antecedente: [017-sonidos-de-silenciar](../017-sonidos-de-silenciar/odd.md), que dejó fuera de alcance un sonido propio para ensordecer.

## Petición

Del 28-12-2026, primera parte:

> quiero agregar el sonido para ensorder por completo. usa el @ensordecer.mp3

Del 28-12-2026, segunda parte, al preguntarle si quería un sonido al dejar de estar ensordecido:

> tengo el sonido inverso, usa @web/public/sounds/mute.mp3  y @web/public/sounds/unmute.mp3

## Resultado

En una llamada, al ensordecerte con el botón Ensordecer oyes `mute.mp3` y al dejar de estarlo con el mismo botón, `unmute.mp3`. Solo los oyes tú, por el altavoz elegido y cuando el cambio ya se ha aplicado.

## Decisiones

**Del usuario**

- `mute.mp3` para ensordecerse y `unmute.mp3` para dejar de estarlo. `mute.mp3` es el mismo archivo que `ensordecer.mp3`, con otro nombre.

**Por defecto**

1. Suenan solo por tu pulsación del botón Ensordecer (la bandeja no tiene esa opción) y si el estado final es el pedido.
2. Cuenta si oyes o no a los demás, no el micrófono. Por eso suenan también si estás silenciado, solo escuchando o silenciado por un moderador.
3. El botón Silenciar no cambia: sigue con `sonido-off.mp3` y `sonido-on.mp3`. Pulsarlo estando ensordecido suena solo `sonido-on.mp3`.
4. No suenan al pulsar durante «Conectando…», al entrar a la sala, al salir o cambiar de canal antes de aplicarse, ni por el silencio de un moderador.
5. Volumen 1, solo en local. Comparten grupo con los sonidos de silencio: uno nuevo corta el anterior, y no cortan los de entrada y salida.
6. El de ensordecerse se oye aunque estés ensordecido: ensordecer silencia el audio remoto, no `playVoiceSound`.

La primera versión de esta ficha decidía no sonar al dejar de estar ensordecido, porque solo había un archivo. La segunda petición lo sustituye.

## Cuándo suena

Según cómo termina `applyLocal` (`web/src/voice/controller.ts:1452-1496`):

| Se pide | Situación | Estado final | ¿Suena? |
|---|---|---|---|
| Ensordecer | Hablando, silenciado, solo escuchando o silenciado por un moderador | `deafened: true` | `mute.mp3` |
| Ensordecer | El micrófono no se corta y sigue emitiendo | se deshace: `deafened: false` y aviso | No |
| Volver a oír | El micrófono se abre, o ya estabas silenciado o solo escuchando | `deafened: false` | `unmute.mp3` |
| Volver a oír | El micrófono no se abre (permiso denegado) | `deafened: false`, `muted` y `listenOnly` | `unmute.mp3` |
| Volver a oír | Canal e2ee sin cifrado activo | `deafened: false`, `muted` y aviso | `unmute.mp3` |
| Volver a oír | Silenciado por un moderador, antes o a mitad del cambio | `deafened: false`, `micBlocked` | `unmute.mp3` |
| Cualquiera | Se sale, se cae la sala o se cambia de canal antes de aplicarse | otra sesión o `disconnected` | No |

## Archivos afectados

Las líneas son las del commit `782d879`. Los archivos de la primera parte son los mismos.

- `web/src/voice/sounds.ts:4-28`: `deafen` pasa a `mute.mp3`; sonido nuevo `undeafen`, con `unmute.mp3`, volumen 1 y el mismo grupo de corte.
- `web/src/voice/controller.ts:160`, `:225-229` y `:522-545`: `onDeafened(listener)` pasa a `onDeafenToggled(listener: (deafened: boolean) => void)`.
- `web/src/voice/VoiceContext.tsx:124` y `:134`: reproduce `deafen` o `undeafen` según el aviso.
- `web/public/sounds/`: `ensordecer.mp3` pasa a `mute.mp3` y se añade `unmute.mp3`. Ya hecho, sin commit.
- `docs/referencia.md:132`: nombres nuevos y el sonido de volver a oír.
- Pruebas: `sounds.test.ts`, `controller.test.ts` y `VoiceContext.sounds.test.tsx`, en `web/src/voice/`.

Sin dependencias nuevas.

**A tener en cuenta al implementar**

- Los nombres engañan: `mute.mp3` y `unmute.mp3` son de los sonidos `deafen` y `undeafen`; los sonidos `mute` y `unmute` usan `sonido-off.mp3` y `sonido-on.mp3`. Conviene un comentario en `SOURCES`.
- Lo pedido se guarda antes de esperar a `applyLocal` y después se compara con `session.deafened`. No basta con avisar del estado final: si el micrófono no se corta al ensordecer, queda `deafened: false` y sonaría `unmute.mp3` por error.
- `muted`, `micBlocked`, `listenOnly` y los avisos de la sesión no deben impedir el sonido.
- Al volver a oír, `applyLocal` devuelve el audio remoto y muestra `deafened: false` antes de abrir el micrófono (`:1469-1470`). El sonido llega después, así que se retrasa si el navegador pide permiso.
- La prueba de `controller.test.ts:2241` exige que dejar de estar ensordecido no avise: hay que cambiarla. `onMuteToggled` y sus pruebas no cambian.
- El mock de `VoiceContext.sounds.test.tsx:28` usa el nombre anterior.

## Fuera de alcance

- Ensordecer desde la bandeja o con un atajo.
- Cambiar los sonidos del botón Silenciar.
- Ajuste para desactivar los sonidos, y recortar o normalizar los mp3.
- `api/`, `infra/` y `desktop/`.

## Criterios de aceptación

**Primera parte** (commit `782d879`, con el archivo aún llamado `ensordecer.mp3`)

- [x] Ensordecerse reproduce su sonido una vez, a volumen 1 y por el altavoz elegido, con el micrófono ya cortado.
- [x] Suena también estando silenciado, solo escuchando o silenciado por un moderador, incluso a mitad del cambio.
- [x] No suena si el micrófono no se corta, si se sale o se cambia de canal antes de aplicarse, al entrar ya ensordecido ni al pulsar durante «Conectando…».
- [x] Silenciar estando ensordecido suena solo `sonido-on.mp3`, y Ensordecer no reproduce los de silencio.
- [x] Corta el sonido de silencio anterior y este lo corta a él, también si aún esperaba a `setSinkId`; no corta los de entrada y salida.

**Segunda parte**

- [x] Ensordecerse reproduce `mute.mp3` y dejar de estarlo con el mismo botón, `unmute.mp3`: una vez cada uno, a volumen 1 y por el altavoz elegido.
- [x] El aviso de volver a oír llega con el cambio ya aplicado, no al pulsar.
- [x] `unmute.mp3` suena también si el micrófono no se abre, falta el cifrado e2ee, ya estabas silenciado o solo escuchando, o un moderador te silencia antes o a mitad del cambio.
- [x] Si al ensordecer el micrófono no se corta, no suena ninguno de los dos.
- [x] Al volver a oír, no suena si se sale, se cae la sala o se cambia de canal antes de aplicarse, ni al pulsar durante «Conectando…».
- [x] Silenciar estando ensordecido sigue sonando solo `sonido-on.mp3`.
- [x] `undeafen` está en el mismo grupo de corte que `deafen`, `mute` y `unmute`, y no corta los de entrada y salida.
- [x] No queda ninguna referencia a `ensordecer.mp3` fuera de `.claude/plans/`, y `docs/referencia.md` describe los dos sonidos.
- [x] `npm run lint`, `npm test` y `npm run build` pasan.
- [ ] El usuario los escucha en una llamada y le parecen bien.

## Verificación de la primera parte

Vale para el commit `782d879`, no para la segunda parte.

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

## Verificación de la segunda parte

**Antes de implementar**

- Sesión principal: `unmute.mp3` dura 0,86 s, audible de 0,03 a 0,27 s, con pico 0,123 y el tono subiendo donde `mute.mp3` baja.
- Planificador: `mute.mp3` es idéntico (SHA-256) al `ensordecer.mp3` del commit `782d879`. `unmute.mp3` lleva metadatos de procedencia (Content Credentials, C2PA) que indican que lo proporcionó Claude; en su texto legible no hay datos personales. Se publicarán con el archivo.

**Ejecutado por el implementador y por el supervisor, por separado** (28-12-2026)

- `npm run lint`, desde `web/`: código 0.
- `npm test`: 64 archivos y 821 pruebas pasadas.
- `npm run build`: código 0, con el aviso conocido de fragmentos de más de 500 kB.
- `node .githooks/scan-leaks.mjs --all`, desde la raíz: código 0.

**Comprobado por el supervisor**

- Todas las mutaciones del código hacen fallar pruebas salvo dos:
  - Quitar la comprobación de `disconnected`, que es una guarda defensiva.
  - Leer lo pedido de `this.intent` después de esperar a `applyLocal`. Ninguna prueba pulsa Ensordecer dos veces antes de aplicarse la primera; el código actual es correcto.
- La cobertura de la primera parte se conserva.
- Los dos mp3 llegan idénticos a `web/dist/sounds/`, y no quedan referencias a `ensordecer.mp3` ni a `onDeafened` fuera de `.claude/plans/`.
- Los metadatos de `unmute.mp3` no llevan nombres de personas, correos ni rutas. No se validó su firma. `mute.mp3` no tiene metadatos.

**No verificado**

- La escucha real, en el navegador y en la app de escritorio.
- Las e2e (no se ejecutaron ni se añadieron) y la imagen de Caddy con el cliente web.

**Límite conocido.** Los picos (0,12) son algo menores que los de los sonidos de silencio, ya a volumen 1. Pueden oírse bajos; subirlos más exige normalizar los archivos.

## Observaciones

- **Silencio de moderador sobrescrito** (anterior a este cambio, sin corregir, fuera de alcance). Si un moderador silencia mientras se aplica un ensordecido o una vuelta a oír, el `patch` final de `applyLocal` (`controller.ts:1495`, con la segunda parte puesta) escribe el `muted: false` calculado antes de la espera, aunque `micBlocked` sea `true`. El supervisor lo reprodujo en los dos casos. Consecuencias deducidas leyendo el código, no reproducidas:
  - Al ensordecer: si el moderador quita el silencio y después dejas de estar ensordecido, el micrófono se abriría sin haber pulsado Silenciar.
  - Al volver a oír: cuando el moderador quita el silencio, el botón Silenciar saldría sin pulsar con el micrófono cerrado.
  - Tiene el mismo origen que la observación del [plan 017](../017-sonidos-de-silenciar/odd.md) y afecta a la privacidad. Está propuesto al usuario como trabajo aparte.

## Pasos del usuario

- [x] Commit y push de la primera parte (`782d879`).
- [ ] Escuchar los dos sonidos en una llamada y confirmar que no están invertidos y que el volumen basta.
- [ ] Hacer el commit de la segunda parte, con `mute.mp3`, `unmute.mp3` y el borrado de `ensordecer.mp3`.
