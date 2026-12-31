# Panel de sonidos por servidor: plan técnico

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [tasks.md](tasks.md)

Las rutas de la API son relativas a `api/src/SomosCotorra.Api/` y las de la web, a `web/`, salvo que se indique otra cosa. Las líneas corresponden al commit `fc55587`, salvo las del incremento 6, que son de `c705c06`, y las del 7 y el 8, de `31a4bd0`. En el incremento 9, las de `src/voice/soundboard/` son de T-26, todavía sin commit.

## Hipótesis de la petición, contrastadas

| Hipótesis | Resultado |
|---|---|
| El token lleva `CanPublishData=false` | Confirmada: `Voice/VoiceEndpoints.cs:90` |
| La fuente `microphone` es única | Cierta con un matiz: el token admite `microphone`, `screen_share` y `screen_share_audio`, y con silencio de servidor pierde `microphone` (`Voice/VoiceEndpoints.cs:75`). No hay ninguna fuente para sonidos. La conclusión no cambia |
| El estado de voz está en Redis | Confirmada: `Voice/VoiceState.cs:18` y `:202` (`IsInAsync`) |
| La CSP no tiene `media-src` | Confirmada: `infra/Caddyfile:82`. Cae en `default-src 'self'`, así que un `<audio>` con S3 o `blob:` quedaría bloqueado. Deducido de la política, no ejecutado |
| `fetch` hacia S3 está permitido | Por la CSP, sí: `connect-src` incluye `https://{$S3_DOMAIN}` (`infra/Caddyfile:82`). Por CORS, **sin confirmar**: ver abajo |
| Cola de borrado de los avatares | Cierta, pero no es de los avatares: es común (`ObjectDeletionQueue`, `Attachments/AttachmentCleanupService.cs:8`) |
| **El patrón del avatar cubre el borrado del servidor** | **Falsa.** El avatar es del usuario y solo se encola al cambiarlo o quitarlo (`Account/AvatarEndpoints.cs:88` y `:121`). Al borrar un servidor solo se encolan los adjuntos (`Servers/ServerEndpoints.cs:103-105`): hay que añadir los sonidos |
| **Basta la validación por firma** | **Insuficiente.** `AvatarImages.Detect` (`Account/AvatarImages.cs:17`) reconoce el formato, no la duración. Hace falta leer la cabecera WAV entera |

**CORS de MinIO.** Se configura para todo el servidor con `MINIO_API_CORS_ALLOW_ORIGIN`: en local, `http://localhost:5173` (`infra/docker-compose.yml:122`); en producción, `https://APP_DOMAIN` (`infra/docker-compose.prod.yml:214`). La regla por bucket admite GET, PUT y HEAD (`Attachments/ObjectStorage.cs:85`), pero MinIO la ignora (`:96`). Hoy el navegador solo hace PUT por CORS (los adjuntos, con XHR: `src/chat/attachments.ts:73`); las imágenes van por `<img>`, que no usa CORS. **Nadie ha hecho todavía un GET con `fetch`**, y al escribir el plan Docker estaba parado. Es la primera prueba (T-02).

## Hechos del código que condicionan el diseño

**API**

- `ServerAccess.RequireAsync` da 404 al ajeno y 403 a quien no llega al rol (`Servers/ServerAccess.cs:14-24`). Quien ya no es miembro queda fuera aunque siga en Redis.
- El avatar sube a S3, abre transacción, bloquea la fila y, si algo falla, retira el objeto (`Account/AvatarEndpoints.cs:73-99`). `ReadBodyAsync` lee el cuerpo con tope, pero es `private` (`:33`).
- `IObjectStorage` ya tiene `PutAsync` y `CreateDownloadUrl` con `inline: false` (`Attachments/ObjectStorage.cs:23` y `:32`). No tiene lectura desde la API.
- `VoiceModerationService.ChannelsOfUserAsync` ya devuelve los canales de voz de un servidor donde está un usuario (`Voice/VoiceModerationService.cs:21`).
- `VoiceParticipant` lleva `SelfDeaf` y `ServerMuted` (`Voice/VoiceState.cs:10`); para el silencio de servidor manda la tabla `VoiceMutes`.
- `RealtimeNotifier.PublishAsync` difunde al grupo entero (`Realtime/RealtimeNotifier.cs:36`). No hay envío a una lista de usuarios, pero sí las piezas: `GetConnectionsAsync` (`Realtime/RealtimeState.cs:115`) y `Clients.Clients(...)` (`RealtimeNotifier.cs:125`).
- Las políticas de límite por usuario cuentan por instancia (`Program.cs:326-343`). Para contar entre instancias ya hay un contador en Redis, con script: `RealtimeState.TryConsumeTypingBudgetAsync` (`Realtime/RealtimeState.cs:196`).
- El registro de moderación exige `TargetUserId` (`Moderation/Moderation.cs:43`) y lo cruza con `Users` (`Moderation/ModerationEndpoints.cs:261`): no admite una acción sin usuario afectado.
- `EndpointMapTests` compara el inventario literal de rutas y su número (`api/tests/SomosCotorra.Api.Tests/EndpointMapTests.cs:115`).
- La copia de seguridad incluye el bucket entero (`infra/backup.sh:61`): los sonidos entran sin cambios.

**Web**

- `http.ts` envía un `Blob` tal cual o serializa JSON (`src/api/http.ts:21-33`).
- `VoicePanel` siempre está montado mientras hay sesión de usuario y vive dentro de `ServersContext` y `RealtimeProvider` (`src/pages/AppLayout.tsx:28` y `:106-154`): puede leer el rol y escuchar eventos sin tocar `VoiceContext`.
- El rol se actualiza en vivo con `MemberRoleChanged` (`src/pages/AppLayout.tsx:92`).
- El panel de voz tiene `overflow-y: auto` (`src/styles.css:746`), que recortaría un panel flotante. `Select` ya lo resuelve con un portal y `useAnchoredPosition` (`src/components/Select.tsx:49` y `:74`).
- El `z-index` de los diálogos es 10 (`src/styles.css:552`), el de la lista de `Select`, 30 (`:216`), y el del cajón de miembros, 8 (`:836`).
- Los sonidos de la llamada usan `new Audio()` con archivos de `'self'` (`src/voice/sounds.ts:22`). No sirven de modelo para archivos de S3.
- `NoiseSettingsStore` es el patrón de preferencia en `localStorage` con suscripción (`src/voice/noise/settings.ts:47`).
- La barra tiene hoy cinco botones y cabe justa: con 272 px quedan 230 px útiles y con 13rem, 182 (`src/styles.css:395`, `:744-752`, `:829-834`). Un sexto botón no cabe con las medidas actuales.
- Vite no envía CSP: un fallo de CSP no se ve en desarrollo ni en las e2e normales.

## Diseño

### Flujo

1. Un administrador elige un archivo y, desde el incremento 6, el tramo. El navegador lo decodifica, lo recorta y sube el WAV por la API, que lo valida y lo guarda en S3.
2. Alguien pulsa un sonido: `POST .../play`.
3. La API comprueba que puede y envía `SoundPlayed` a los participantes del canal.
4. Cada cliente pide la URL prefirmada la primera vez, descarga con `fetch`, decodifica con `decodeAudioData` y reproduce con su propio volumen.

Quien pulsa también espera al evento: así oye lo mismo que los demás y un rechazo no suena en falso.

### Por qué WAV

- La duración sale del tamaño y no hay que decodificar en el servidor.
- `MediaRecorder` graba en tiempo real, da un contenedor distinto en cada navegador y su duración no se puede comprobar sin un decodificador.
- Subir el archivo original obligaría a fiarse de su cabecera y conservaría sus metadatos.
- El coste es el tamaño: 480 KB por sonido.

### Si T-02 falla

Si el GET con `fetch` no pasa por CORS y no se arregla con la configuración actual, la alternativa es que la API sirva los bytes en `GET {S}/sounds/{soundId}/audio`. El origen es `'self'` y no depende de CORS, pero exige un método de lectura en `IObjectStorage` y pasa el tráfico por la API. No se implementan los dos caminos: se cambia el plan antes de T-07.

## 1. Incremento 1: biblioteca de sonidos en la API (T-01 a T-07)

Carpeta nueva `Sounds/`, como el resto de áreas.

- **Preparación (T-01, T-02).** Rama al día con `origin/main` y validación del camino de audio en un navegador, sin código del producto.
- **Modelo (T-03).** `Sounds/ServerSound.cs`, `DbSet` y configuración en `Data/SomosCotorraDbContext.cs`, migración `ServerSounds`. `SoundOptions` en `Common/Options.cs` (sección `Sounds`): `MaxPerServer` 24, `DownloadUrlMinutes` 5, `ChannelPlayPermitLimit` 10 y `ChannelPlayWindowSeconds` 10.
- **Validador (T-04).** `Sounds/SoundAudio.cs`: función pura que comprueba los 44 bytes de cabecera campo a campo y devuelve la duración o nada. El formato y los 5 s son constantes, no configuración: el cliente depende de ellos.
- **Listar y añadir (T-05).** `Sounds/SoundEndpoints.cs`. El alta:
  1. Exige Admin y lee el cuerpo con tope (reutiliza `ReadBodyAsync`, que pasa a `internal`). El tope es el base64 del WAV máximo más 2 KB.
  2. Valida nombre, emoji y audio.
  3. Mira la cuota sin bloquear, para no subir en balde.
  4. Sube a S3.
  5. En una transacción, bloquea la fila del servidor (`SELECT ... FOR UPDATE`), vuelve a contar e inserta. Si el servidor ya no existe, 404; si está lleno, 409. En ambos casos, y ante cualquier excepción, retira el objeto.
  6. Difunde `SoundsChanged`.
- **Borrar (T-06).** El sonido, con su clave encolada en la misma transacción. En `ServerEndpoints.Delete` se bloquea primero la fila del servidor y después se encolan los sonidos: sin ese bloqueo, una subida que confirme entre el encolado y el borrado dejaría un objeto huérfano.
- **Descargar (T-07).** URL prefirmada con `inline: false`: abierta directamente, se descarga como tipo genérico.

`SoundsChanged` solo lleva `serverId`: el cliente vuelve a pedir la lista. Es idempotente y no hay que fusionar cambios.

## 2. Incremento 2: reproducir desde la API (T-08 a T-10)

- `RealtimeNotifier.PublishToUsersAsync(userIds, evento, datos)`: busca las conexiones y envía, con el mismo tope de espera y la misma gestión de fallos que `PublishAsync`.
- `VoiceState.TryConsumeSoundBudgetAsync(channelId, ...)`: el mismo script que el contador de «escribiendo». Clave `{prefix}:voice:sound-budget:{channelId}`.
- Política `sound-play` en `Program.cs`, con `SoundPlayPermitLimit` 5 y `SoundPlayWindowSeconds` 10 en `RateLimitingOptions`.
- Orden de `Play`: membresía, sonido del servidor, canal del usuario, ensordecido, silencio de servidor, límite del canal y envío. El límite va el último para que un rechazo no lo gaste.
- Destinatarios: participantes del canal que aparecen en `Members`. Es necesario: el envío directo no pasa por los grupos, así que un expulsado que aún figure en Redis lo recibiría.
- Si Redis no responde, la petición falla con el 500 genérico, como `PUT voice/me`.

## 3. Incremento 3: oír y pulsar en la web (T-11 a T-15)

Carpeta nueva `src/voice/soundboard/`.

| Archivo | Función |
|---|---|
| `settings.ts` | Preferencias (patrón de `NoiseSettingsStore`) |
| `player.ts` | Descarga, caché, reproducción, límite de 4, volumen, altavoz y cierre. Recibe sus dependencias por parámetro, porque jsdom no tiene Web Audio |
| `useSoundPlayback.ts` | Une la sesión y `SoundPlayed` con el reproductor |
| `Soundboard.tsx` | Botón de la barra, panel flotante y, en el incremento 4, los diálogos |

- **Integración.** `VoicePanel` llama a `useSoundPlayback` antes de su `return null` y pinta `Soundboard` en la fila. No se tocan `VoiceContext.tsx`, `controller.ts` ni `sounds.ts`, donde trabajan los planes 020 y 022. «Activar audio» reanuda también el reproductor.
- **Audio.** Un `AudioContext` por llamada, creado con el primer sonido y cerrado al salir. Cada sonido es un `AudioBufferSourceNode` conectado a una ganancia común.
- **Altavoz.** `AudioContext.setSinkId` si existe; si no, el del sistema. TypeScript puede no conocerlo: se comprueba en ejecución, como `setSinkId` en `sounds.ts:34`.
- **Condiciones.** Encendido, no ensordecido y canal correcto se comprueban al llegar el evento y otra vez cuando el audio está listo.
- **Descarga.** `safeHttpUrl`, `fetch` sin credenciales y con tope de tiempo. Las peticiones simultáneas del mismo sonido comparten una sola.
- **Panel.** `role="dialog"` no modal con `aria-label="Sonidos"`, en un portal, colocado con `useAnchoredPosition` y con `z-index` 9, por debajo de los diálogos. La lista se pide al abrir y se recarga con `SoundsChanged` y `Ready`.
- **Barra.** Con candado, seis botones necesitan 28 px de mínimo y 2 px de separación en la barra de 272 px. En la de 13rem hay que reducir también la ficha de estado a 24 px. El implementador lo mide en el navegador y ajusta.

## 4. Incremento 4: añadir y borrar en la web (T-16 a T-18)

- `prepareSound.ts`: valida el tamaño, decodifica con un `OfflineAudioContext` a 48 kHz (que ya remuestrea), mezcla a mono, recorta, aplica el fundido y escribe el WAV. `wav.ts` contiene la escritura y el base64, puros y fáciles de probar.
- `AddSoundDialog.tsx`: archivo, nombre y paleta de emojis. Usa `Modal`, `Field` y `Alert`.
- «Quitar» activa un modo en el que cada sonido muestra una papelera; la confirmación es `ConfirmDialog`.
- Los diálogos son hermanos del panel, no hijos: al abrir uno, el panel se cierra y, al terminar, vuelve a abrirse. Así Escape o un clic no cierran dos cosas a la vez.
- `TrashIcon` y la clase `icon-only` los trae el plan 019.

## 5. Incremento 5: documentación (T-19)

`docs/referencia.md`, `infra/PRODUCCION.md` (solo el texto que explica `connect-src`) y `AGENTS.md`.

## 6. Incremento 6: elegir el tramo al añadir (T-22 a T-25)

Ampliación del 30-12-2026, solo en `web/`. Se hace antes del cierre (T-20 y T-21).

El incremento 8 sustituye lo que aquí se dice de la zona de 15 s, «Zona del archivo» y «Fin». El resto sigue valiendo.

**La API no cambia, confirmado.** `Sounds/SoundAudio.cs:21-41` admite cualquier WAV del formato con al menos una muestra y 5 s como máximo, y calcula la duración con los bytes. `Sounds/SoundEndpoints.cs` solo añade el tope del cuerpo (`:33`). Ninguno sabe de qué parte del archivo sale el audio: el tramo no se envía ni se guarda.

**Hechos del código (`c705c06`)**

- `prepareSound` decodifica, recorta y codifica en una sola llamada, al elegir el archivo (`src/voice/soundboard/prepareSound.ts:47-63`), y el `AudioBuffer` queda libre al volver. El diálogo solo guarda el base64 (`AddSoundDialog.tsx:24` y `:73`). Hay que separar «abrir» de «cortar».
- El fundido final solo se aplica si el archivo pasa de 5 s (`prepareSound.ts:36-38`).
- `SoundPlayer` ya tiene contexto, ganancia con el volumen, altavoz y reanudación con tope de espera (`player.ts:65`, `:70`, `:91` y `:131-156`), y `useSoundPlayback` ya lo corta al ensordecerse y lo cierra al salir (`useSoundPlayback.ts:36` y `:41`). Falta poder darle muestras: `start` es privado, solo admite un `AudioBuffer` ya descargado y aplica el tope de 4 (`player.ts:194-196`).
- El reproductor vive en `VoicePanel` (`src/voice/VoicePanel.tsx:46`) y el diálogo cuelga de `Soundboard` (`:140` y `Soundboard.tsx:123`): la escucha llega por propiedades, como `resume` y `uploads`.
- Con el diálogo abierto, el panel está desmontado: el volumen y el interruptor no se pueden tocar a la vez.
- La línea de estado es una región viva y no se añaden otras para que un doble clic en «Añadir» no caiga en otro botón (`AddSoundDialog.tsx:114`). Al enviar, el foco pasa al botón solo si estaba en el archivo o en un icono (`:86`): habrá que incluir los controles nuevos.
- El diálogo mide 26rem como máximo y se desplaza por dentro (`src/styles.css:559` y `:853`): a 360 px quedan unos 280 px útiles.
- La CSP no afecta: un `<canvas>` no carga nada y React aplica `style` por CSSOM, que `style-src 'self'` permite (`infra/Caddyfile:93`).

**Archivos**

| Archivo | Cambio |
|---|---|
| `prepareSound.ts` | `openSound(file)`: valida, decodifica y devuelve la copia en mono (10 minutos como máximo), la duración del archivo y si se ha limitado. `cutSound(sound, clip)`: las muestras del tramo con sus fundidos. Sustituyen a `prepareSound` |
| `clip.ts` (nuevo) | Reglas del tramo y de la zona, puras: inicial, mover inicio, mover fin, mover entero y mover zona |
| `ClipSelector.tsx` (nuevo) | Forma de onda, controles de rango y «Escuchar» |
| `player.ts` | `preview(muestras)` y `stopPreview()` |
| `useSoundPlayback.ts`, `VoicePanel.tsx`, `Soundboard.tsx` | Llevan la escucha y el ensordecido hasta el diálogo |
| `AddSoundDialog.tsx` | Guarda el audio abierto y el tramo; corta y codifica en `submit` |

**Tramo (`clip.ts`).** Se cuenta en pasos enteros de 0,05 s (2400 muestras), sin decimales: mínimo 2, máximo 100 (240 000 muestras exactas) y zona de 300. El último paso puede ser parcial: el final se limita al número de muestras, y así «Fin» llega al final exacto. Por eso un tramo pegado al final puede durar hasta un paso menos de lo que indican sus pasos; el texto muestra la duración real.

**Forma de onda.** Un `<canvas>` con `aria-hidden`, dibujado solo al cambiar de zona: como mucho recorre 15 s (720 000 muestras), así que no hacen falta picos precalculados del archivo entero. El tramo resaltado es un `<div>` encima, colocado en porcentaje: moverlo no redibuja. jsdom no tiene `getContext`: sin contexto, no se dibuja y el resto funciona.

**Arrastre.** Eventos de puntero con `setPointerCapture` sobre el tramo y `touch-action: pan-y`, para que el dedo siga desplazando el diálogo en vertical. Fuera del tramo se actúa en `click`, no en `pointerdown`: si no, empezar a desplazar el diálogo movería el tramo.

**Controles.** `<input type="range">` en pasos enteros y con `aria-valuetext` en segundos. «Inicio» y «Fin» recorren la zona visible, así que van alineados con la forma de onda. «Zona del archivo» avanza de 1 en 1 s y solo existe si el archivo pasa de 15 s. Con 280 px, la precisión al arrastrar es de unos 0,05 s por píxel, dure lo que dure el archivo.

**Escuchar.** `preview` crea un `AudioBuffer` con las muestras de `cutSound` y lo conecta a la ganancia común, fuera de la lista de los 4. Solo hay una escucha a la vez, y `stop()` y `close()` también la cortan. Como el arranque es asíncrono (reanudar y cambiar de altavoz), una marca descarta lo que ya se ha detenido. Quien llama sabe cuándo termina y si no pudo sonar. Se llama dentro del clic, así que el navegador deja arrancar el audio. No se crea otro reproductor: habría que repetir el volumen, el altavoz, el ensordecido y el cierre.

**Memoria.** Hasta 10 minutos × 48 000 × 4 bytes = 115 MB retenidos (cálculo, sin medir). La copia es siempre nueva, también si el archivo ya era mono: una vista mantendría vivo el búfer completo. El pico sube en esa misma cantidad, porque durante la mezcla conviven los dos. No se puede limitar la duración antes de decodificar: solo se sabe después, y leerla con un `<audio>` y `blob:` lo impide la CSP. Por eso los 10 minutos acotan lo que se guarda, no el pico.

**Textos.** La línea de estado pasa a decir la duración del archivo («Audio preparado: 7 s.») y, si toca, el límite de 10 minutos; no cambia al mover el tramo. La ayuda del archivo pasa a «Cualquier audio de hasta 10 MB. Después eliges hasta 5 segundos.».

## 7. Incremento 7: borde que se rellena mientras suena (T-26)

Ampliación del 31-12-2026, solo en `web/`. Se hace antes del cierre. No es ODD porque toca cinco archivos de código.

**Hechos del código (`31a4bd0`)**

- El reproductor no avisa de qué suena: `playing` guarda solo los nodos, sin el sonido (`src/voice/soundboard/player.ts:64`), y `start` no recibe cuál es (`:255`).
- Un sonido deja de sonar por tres caminos: `onended` (`:261`), el quinto simultáneo (`:257`) y `stop()` (`:167`), que también usa `close()`. En los dos últimos, `silence` anula `onended` (`:271`): el aviso hay que darlo aparte.
- `start` apunta el nodo en `playing` antes de llamar a `source.start()` (`:266-267`). Si este falla, el nodo se queda en la lista y su borde no se quitaría.
- `play` se traga cualquier error (`:103`): si quien escucha el aviso lanza antes de `source.start()`, el sonido no se oiría y nadie lo sabría.
- Hay un reproductor por canal (`useSoundPlayback.ts:28-43`), y vive en `VoicePanel` (`src/voice/VoicePanel.tsx:46`). El panel se monta y desmonta aparte.
- Mover el volumen vuelve a pintar el panel (`Soundboard.tsx:202`), también con algo sonando.
- `Sound` trae `durationMs` (`src/api/types.ts:104-109`), pero la duración del audio decodificado está siempre en el reproductor, aunque la lista no haya cargado.
- Con movimiento reducido, `src/styles.css:973` anula todas las animaciones con `!important`.
- `style-src 'self'` (`infra/Caddyfile:93`) bloquea los atributos `style` del HTML, no los que React aplica por CSSOM, como ya hacen `NoiseControls.tsx:92` y `ClipSelector.tsx:178`. Una máscara en `data:` sí quedaría bloqueada por `img-src`.

**Diseño**

- **Reproductor.** Cada entrada de `playing` lleva el sonido, el momento de arranque, la duración (`buffer.duration`) y un identificador propio. Publica una lista inmutable con la última reproducción de cada sonido, que solo cambia al empezar, terminar o cortarse una. Se publica después de `source.start()`, y un fallo de quien escucha no afecta al audio.
- **Hasta el panel.** `useSoundPlayback` devuelve una fuente estable (`subscribe` y `getSnapshot`) que sobrevive al cambio de reproductor. Solo se suscribe `SoundboardPanel`, con `useSyncExternalStore`, para no repintar `VoicePanel` con cada sonido.
- **Borde.** Un elemento decorativo dentro del botón, `aria-hidden` y sin eventos de puntero, con el identificador de la reproducción como `key`: repetir lo vuelve a montar y reinicia la animación. La duración y lo ya transcurrido (retraso negativo) se fijan al montarlo. Si se recalcularan en cada pintado, mover el volumen haría saltar el relleno.
- **Final.** Quita el borde el reproductor, no el final de la animación.
- **Movimiento reducido.** El estado base en CSS es el borde completo y la animación solo define desde dónde parte (vacío). Así la regla global deja el borde completo sin nada más.
- **Técnica.** La elige el implementador. `conic-gradient` con máscara empieza arriba y gira a la derecha sin medir el botón, pero animarlo exige registrar el ángulo con `@property`: donde no exista, el borde salta en vez de avanzar. Un `<rect>` de SVG con `pathLength` avanza a ritmo uniforme, pero empieza en la esquina superior izquierda y hay que corregirlo. Vale cualquiera que cumpla RF-20 sin medir en cada fotograma.

## 8. Incremento 8: el archivo entero a la vista (T-27)

Segunda ampliación del 31-12-2026, solo en `web/`. Se hace después de T-26 y antes del cierre. La API no cambia: el tramo sigue siendo de 5 s como máximo.

**Hechos del código (`31a4bd0`)**

- La zona está en `Clip` y en media docena de funciones de `src/voice/soundboard/clip.ts` (`:9-26` y `:46-55`). `clipRange` ya limita el final a las muestras del archivo (`:60`).
- Hoy «Inicio» no puede pasar de «Fin» (`clip.ts:30`). Con los dos sobre un archivo de 4 minutos, para ir al minuto 2 con «Inicio» el tirador se pararía a los 4,9 s: unos 6 px.
- La onda se dibuja en un efecto que depende de la zona y recorre todas las muestras visibles (`ClipSelector.tsx:28-43` y `:100-102`). Sin zona se dibuja una vez por archivo, con 28,8 millones de muestras como máximo. `inMono` ya recorre las mismas por cada canal en el hilo principal (`prepareSound.ts:30-38`).
- El tramo se puede agarrar 10 px por cada lado (`src/styles.css:876`), y un clic en esa franja no lo mueve (`ClipSelector.tsx:154`). En un archivo de 10 minutos, 44 px son más de minuto y medio: un toque al lado del tramo no haría nada.
- `.add-sound` se desplaza por dentro (`src/styles.css:853`) y `.clip-wave` no recorta lo que sobresale (`:871`): una franja más ancha en el borde derecho añadiría desplazamiento horizontal.

**La precisión.** En unos 300 px, un píxel son 0,8 s con 4 minutos y 2 s con 10. Se separa en dos preguntas: dónde empieza («Inicio», sobre todo el archivo) y cuánto dura («Duración», de 0,1 a 5 s, con unos 3 px por paso). Solo el inicio necesita ajuste fino: cuatro botones, «−1 s», «−0,05 s», «+0,05 s» y «+1 s». Con el tirador a 1 s del sitio bastan unas 11 pulsaciones, y «Escuchar» dice si está bien.

| Alternativa | Por qué no |
|---|---|
| «Inicio» y «Fin» con botones en los dos | Los tiradores quedarían pegados y «Inicio» se pararía junto a «Fin» (ver arriba). Harían falta ocho botones |
| Solo «−0,05 s» y «+0,05 s» | Con el dedo, el tirador puede quedar a varios segundos: decenas de pulsaciones |
| Ampliar la onda o volver a una zona | Es lo que el usuario ha pedido quitar |

**Diseño**

- **`clip.ts`.** `Clip` pasa a `{ start, length }`, en pasos. `length` es la duración elegida; la real la limita `clipRange`. Así, al llevar «Inicio» al final y volver, la duración se recupera sola. «Inicio» llega hasta dos pasos antes del final. Desaparecen la zona y sus funciones.
- **Arrastre y toque.** El tramo entero se mueve con la duración que se ve y se detiene en los bordes, como hasta ahora. El toque se decide por la posición respecto al tramo que se ve, no por el elemento que recibe el clic, y el clic que sigue a un arrastre no cuenta.
- **Tramo estrecho.** Ancho mínimo de 4 px, centrado en su sitio: el desvío es de unos 2 px como mucho. La franja para agarrarlo mide 44 px con dedo y 24 con ratón; junto a un borde de la onda se desplaza hacia dentro y conserva su ancho (solo la limita el ancho de la onda), sin mover el tramo que se ve. Los tiempos exactos están en el resumen.
- **Botones.** Nombre accesible con la acción («Inicio: retroceder 1 segundo»). Mueven el inicio igual que el deslizador, cortan la escucha y, durante la subida, usan `aria-disabled` como «Escuchar». No llevan región viva: quien usa lector de pantalla oye el valor en el deslizador, que da los mismos pasos con las flechas.
- **Onda.** Se mide el dibujo con 10 minutos en Chromium. Si pasa de 100 ms, se mira una muestra de cada N por columna; es decorativa y no hace falta más.

## 9. Incremento 9: quien pulsa se ve como al hablar (T-28)

Tercera ampliación del 31-12-2026, en `api/` y `web/`. Se hace después de T-27 y antes del cierre.

**Hechos del código**

- La API ya sabe quién pulsa por la sesión (`Sounds/SoundEndpoints.cs`, `Play`: `member!.UserId`), pero no lo envía (`:210` y `Realtime/RealtimeEvents.cs:67`). Una prueba comprueba que el evento no lo dice: `Los_del_canal_lo_reciben_incluido_quien_pulsa_y_el_evento_no_dice_quien` (`SoundPlayTests.cs:211`).
- Quién habla llega de LiveKit a `session.speaking` (`src/voice/controller.ts:969`), y solo lo usa `src/pages/ServerView.tsx:85`, que lo pasa a `VoiceParticipants`. **No hay otra vista que muestre quién habla:** ni el panel de voz, ni la de pantallas compartidas. `AuthLayout.tsx` es un dibujo fijo.
- `talking` exige no estar silenciado ni ensordecido (`src/voice/VoiceParticipants.tsx:84`): no sirve para el sonido.
- «Hablando» es un texto oculto en la fila, no una región viva (`:101`).
- El reproductor publica solo la última reproducción de cada sonido (`player.ts`, `publish`): si dos personas pulsan el mismo, la primera se perdería.
- La fuente de lo que suena se crea en `useSoundPlayback`, dentro de `VoicePanel`, y `ServerView` no la ve. `VoicePanel` se monta una sola vez (`src/pages/AppLayout.tsx:154`).

**Diseño**

- **API.** `SoundPlayedEvent` gana `UserId`, el de la sesión. Destinatarios, límites y permisos no cambian. Un cliente antiguo ignora el campo.
- **Reproductor.** `play` recibe el `userId` opcional y lo guarda en `Playback`. Se publican todas las reproducciones en curso, por orden; el panel se queda con la última de cada sonido (`findLast`), así que el borde no cambia.
- **Fuente compartida.** Un único `PlaybackStore` de módulo, como `soundboardSettings`: `useSoundPlayback` lo llena y `ServerView` lo lee con `useSyncExternalStore`. Es menos cambio que pasarlo por `VoiceContext`, y ya queda vacío al salir o cambiar de canal.
- **Fila.** `ServerView` calcula quién suena solo en el canal de la llamada y lo pasa aparte de `speaking`. El anillo y las barras salen con cualquiera de los dos; `data-speaking` sigue siendo solo la voz, porque lo usan otras e2e, y el sonido lleva `data-sounding`. Se reutilizan los estilos, también con movimiento reducido.
- **Canales cifrados.** El aviso del panel sigue siendo cierto y no cambia: el servidor ya sabía quién pulsaba. Lo nuevo es que lo saben los demás de la sala.

## 10. Cierre (T-20 y T-21)

Comprobación manual, con el selector del archivo entero, el borde de los sonidos y el efecto en quien pulsa, y revisión final.

## Archivos afectados

| Zona | Archivos |
|---|---|
| API, nuevos | `Sounds/ServerSound.cs`, `Sounds/SoundAudio.cs`, `Sounds/SoundEndpoints.cs`, migración `ServerSounds` |
| API, cambios | `Data/SomosCotorraDbContext.cs` y su snapshot, `Common/Options.cs`, `Program.cs`, `Account/AvatarEndpoints.cs` (visibilidad de `ReadBodyAsync`), `Servers/ServerEndpoints.cs`, `Realtime/RealtimeEvents.cs`, `Realtime/RealtimeNotifier.cs`, `Voice/VoiceState.cs` |
| Pruebas de la API | `SoundAudioTests.cs`, `SoundTests.cs`, `SoundPlayTests.cs` (nuevos), `Support/TestSounds.cs` (nuevo), `EndpointMapTests.cs` |
| Web, nuevos | `src/voice/soundboard/` y sus pruebas, `e2e/sonidos.spec.ts` |
| Web, cambios | `src/voice/VoicePanel.tsx` y `src/voice/VoiceParticipants.tsx` con sus pruebas, `src/pages/ServerView.tsx`, `src/api/client.ts`, `src/api/types.ts`, `src/realtime/events.ts`, `src/components/icons.tsx`, `src/styles.css`, `e2e/support.ts` |
| Documentación | `docs/referencia.md`, `infra/PRODUCCION.md`, `AGENTS.md` |

`desktop/` no cambia. En `infra/`, además de esa documentación, los dos compose y los `.env` de ejemplo pasan a la API las variables opcionales de la cuota y de los límites de reproducción (aprobado por el usuario el 29-12-2026).

## Solapamiento con otras ramas y orden de fusión

| Rama | Coincide con este plan en | Riesgo |
|---|---|---|
| `origin/main` (plan 015) | Snapshot de EF, `Program.cs`, `Common/Options.cs`, `docs/referencia.md`, `infra/PRODUCCION.md`, `AGENTS.md` | **Alto en el snapshot**: trae la migración `20261226070115_IdpPasswordChangedAt` |
| `feature/iconos-en-botones` (019) | `src/components/icons.tsx`, `src/styles.css`, `docs/referencia.md` | Medio: además aporta `TrashIcon`, `icon-only` y `src/testing/iconButton.tsx` |
| `feature/sonido-de-ensordecer` (020) | `docs/referencia.md` (y todo `origin/main`, que ya incluye) | Bajo: sus cambios están en `VoiceContext.tsx`, `controller.ts` y `sounds.ts` |
| `fix/aviso-falso-de-microfono` (022) | Ninguno | Ninguno |
| `feature/correo-de-recuperacion-con-logo` (018) | Solo lo que ya trae `origin/main` | Ninguno propio |

Ninguna de esas ramas toca `VoicePanel.tsx`, así que la barra de voz no choca en el componente, sino en los estilos.

Orden recomendado; lo ejecuta el usuario:

1. Traer `origin/main` a esta rama **antes de T-03**. Una migración generada sobre un snapshot antiguo habría que rehacerla.
2. Fusionar en `main` 022, 020 y 019. 020 y 022 comparten `controller.ts`, en zonas distintas.
3. Traer `main` a esta rama **antes del incremento 3**, para usar los iconos de 019.
4. Fusionar 021 al final. El 018 es independiente.

Si 019 se retrasa, el incremento 3 puede empezar sin él: solo T-17 necesita `TrashIcon`.

## Riesgos y mitigación

| Riesgo | Mitigación |
|---|---|
| El GET con `fetch` a MinIO no pasa CORS, o `decodeAudioData` falla con la CSP real | T-02 va antes que el código y hay alternativa descrita |
| Un fallo de CSP pasa inadvertido en desarrollo | E2e con las directivas impuestas (T-15) y comprobación con la pila de producción (T-20) |
| Migración en conflicto con el plan 015 | Traer `origin/main` antes de T-03 |
| Quien no usa auriculares reinyecta el sonido por el micrófono | Lo trata la cancelación de eco del navegador; se escucha en T-20 |
| Quien comparte pantalla con audio del sistema retransmite el sonido y se oye doble | Ya ocurre con los demás sonidos de la llamada; se documenta |
| Un archivo de 10 MB muy comprimido ocupa mucha memoria al decodificarse | Solo afecta a la pestaña o la app del administrador que lo elige, que puede cerrarse y sacarle de la llamada. El tope de 10 MB acota lo que se lee, **no** la memoria al decodificar (más de 1 GB medido; detalle en T-19 de [tasks.md](tasks.md)). Se documenta y no se mitiga por ahora |
| Conservar el audio para elegir el tramo mantiene la memoria ocupada con el diálogo abierto (incremento 6) | Solo mono y 10 minutos como máximo (115 MB, calculado), y se suelta al cambiar de archivo y al cerrar. Se mide en T-25, también que baje después de cerrar |
| La copia en mono sube el pico al decodificar, que ya era alto | Hasta 115 MB más, sobre los 1150 MB medidos en el peor caso de T-19. Se mide y se documenta; el límite conocido sigue sin mitigarse |
| Controles muy finos o que se mueven al desplazar el diálogo con el dedo | Botones de ajuste fino y «Duración» aparte (incremento 8; antes, zona de 15 s), pasos de 0,05 s, `touch-action: pan-y` y salto solo con un toque completo. E2e a 360 px y prueba en un móvil real en T-20 |
| Lo que se escucha no coincide con lo que se sube | Las dos cosas salen de `cutSound`, y una prueba lo compara |
| Con altavoces o compartiendo el audio del sistema, los demás pueden oír la escucha | Como cualquier otro sonido del equipo: no se publica, pero el micrófono o la captura pueden recogerlo. Se documenta |
| Un sonido molesto o demasiado fuerte | Volumen inicial al 50 %, interruptor propio, límites y borrado por los administradores |
| La primera vez se oye con retraso y no a la vez en todos | Aceptado (D-15); si molesta, se precarga al abrir el panel |
| Un participante recién llegado todavía no está en Redis y se pierde un sonido | Aceptado: dura lo que tarda el webhook de LiveKit |
| La barra se parte en dos líneas | Medidas en RNF-03 y e2e de diseño a tres anchos |
| El borde se queda puesto o no coincide con el audio (incremento 7) | Lo pone y lo quita el reproductor en todos los caminos de corte, con una prueba por cada uno |
| Dibujar 10 minutos de onda congela el diálogo un momento (incremento 8) | Se dibuja una vez por archivo; se mide en T-27 y, si pasa de 100 ms, se muestrea |
| Alguien cree que quien pulsa tiene el micrófono abierto (incremento 9) | El icono de silencio sigue a la vista y el texto dice «sonando», no «hablando» |
| La e2e con CSP no detecta un estilo bloqueado, porque abre `style-src` para Vite | El borde se mira con la pila de producción en T-20 |

## Verificación

- API: `dotnet build api/SomosCotorra.slnx` y `dotnet test api/SomosCotorra.slnx` (necesita Docker).
- Web, desde `web/`: `npm ci`, `npm run build`, `npm run lint` y `npm test`.
- E2e: `npm run test:e2e`, con el compose levantado, LiveKit incluido, y `RATE_LIMITING_ENABLED=false` solo en local.
- Repositorio: `node .githooks/scan-leaks.mjs --all`.

Escenarios de Playwright (`e2e/sonidos.spec.ts`), con sonidos ficticios generados en la prueba:

| Incremento | Escenario |
|---|---|
| 3 | Dos miembros en el canal: uno pulsa y suena en las dos páginas; un tercero, fuera del canal, no lo oye |
| 3 | Bajar el volumen y apagar afectan solo a quien lo hace, y se conservan al recargar |
| 3 | Ensordecido no suena ni puede pulsar; con silencio de servidor oye, pero no puede pulsar |
| 3 | Con `default-src` y `connect-src` impuestas, suena y no hay violaciones; un `<audio>` a S3 sí la produce |
| 3 | En un canal cifrado funciona y muestra el aviso |
| 3 | El panel cabe a 360, 800 y 1280 px, y la barra cumple RNF-03 |
| 4 | Un administrador añade un archivo de más de 5 s, los demás lo ven sin recargar y dura 5 s; después lo quita |
| 4 | Un miembro no ve «Añadir» ni «Quitar» |
| 6 | Con un archivo de 7 s cuya segunda parte tiene otro tono, se elige esa parte con el teclado y se añade: el WAV enviado y lo que suena en los dos llevan ese tono y la duración elegida |
| 6 | «Escuchar» suena solo en quien añade, sin peticiones a `sounds` y sin sonar en el otro participante; «Detener», mover el tramo y cerrar lo cortan |
| 6 | A 360 px y con pantalla táctil: el selector cabe, se arrastra el tramo y el diálogo se desplaza empezando sobre la forma de onda |
| 6 | Con un archivo de más de 15 s, «Zona del archivo» permite llegar al final (lo sustituye el incremento 8) |
| 7 | Uno pulsa un sonido de 5 s: el borde se rellena en los dos, solo en ese botón y durante lo que dura; al repetir empieza de nuevo, al abrir el panel a mitad va por donde toca, y apagar los sonidos lo quita solo a quien los apaga |
| 8 | Con un archivo de 4 minutos, sin teclado: un toque en la onda y los botones llevan «Inicio» al punto exacto donde cambia el tono; el WAV enviado lleva solo ese tono y dura 5 s |
| 8 | Con un archivo de 40,52 s, un toque al final de la onda da un tramo que acaba en 40,52 s |
| 8 | A 360 px y con pantalla táctil, con el archivo de 4 minutos: todo cabe, el tramo se arrastra con el dedo, los botones miden 44 px y el diálogo se desplaza empezando sobre la forma de onda |
| 9 | Dos en la sala, quien pulsa silenciado: los dos ven el efecto en su fila, con el icono de silencio, y no en la otra; desaparece al terminar. Si el otro apaga los sonidos, solo él deja de verlo. Si los dos pulsan el mismo sonido, se ven los dos |

El escenario del incremento 4 que añade un archivo de 7 s sin tocar el tramo se conserva: demuestra que el resultado por defecto no cambia. Solo se actualiza el texto de estado que comprueba (`e2e/sonidos.spec.ts:531`).

Para saber que algo suena, la prueba registra las llamadas a `AudioBufferSourceNode.prototype.start`, como `voz.spec.ts` registra las pistas de micrófono. Eso demuestra que se reprodujo, no que se oiga: oírlo es de T-20.

## Orden de entrega

1. Incremento 1: API, biblioteca. No cambia nada visible.
2. Incremento 2: API, reproducción.
3. Incremento 3: web, oír y pulsar. Los sonidos se crean por la API en las pruebas.
4. Incremento 4: web, añadir y borrar. Aquí la función queda completa para el usuario.
5. Incremento 5: documentación.
6. Incremento 6: web, elegir el tramo al añadir, con su documentación.
7. Incremento 7: web, borde que se rellena mientras suena, con su documentación.
8. Incremento 8: web, el archivo entero en el selector de tramo, con su documentación.
9. Incremento 9: API y web, efecto de quien habla en quien pulsa, con su documentación.
10. Cierre: comprobación manual y revisión final.

Cada incremento lo revisa `supervisor`, con dos vueltas como máximo; tras dos rechazos se consulta al usuario. La API se despliega antes que la web o a la vez: una web nueva con una API antigua mostraría un error al abrir el panel.
