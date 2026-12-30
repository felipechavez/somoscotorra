# Panel de sonidos por servidor: plan técnico

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [tasks.md](tasks.md)

Las rutas de la API son relativas a `api/src/SomosCotorra.Api/` y las de la web, a `web/`, salvo que se indique otra cosa. Las líneas corresponden al commit `fc55587`.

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

1. Un administrador elige un archivo. El navegador lo decodifica, lo recorta y sube el WAV por la API, que lo valida y lo guarda en S3.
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

## 5. Incremento 5: documentación y cierre (T-19 a T-21)

`docs/referencia.md`, `infra/PRODUCCION.md` (solo el texto que explica `connect-src`) y `AGENTS.md`; comprobación manual y revisión final.

## Archivos afectados

| Zona | Archivos |
|---|---|
| API, nuevos | `Sounds/ServerSound.cs`, `Sounds/SoundAudio.cs`, `Sounds/SoundEndpoints.cs`, migración `ServerSounds` |
| API, cambios | `Data/SomosCotorraDbContext.cs` y su snapshot, `Common/Options.cs`, `Program.cs`, `Account/AvatarEndpoints.cs` (visibilidad de `ReadBodyAsync`), `Servers/ServerEndpoints.cs`, `Realtime/RealtimeEvents.cs`, `Realtime/RealtimeNotifier.cs`, `Voice/VoiceState.cs` |
| Pruebas de la API | `SoundAudioTests.cs`, `SoundTests.cs`, `SoundPlayTests.cs` (nuevos), `Support/TestSounds.cs` (nuevo), `EndpointMapTests.cs` |
| Web, nuevos | `src/voice/soundboard/` y sus pruebas, `e2e/sonidos.spec.ts` |
| Web, cambios | `src/voice/VoicePanel.tsx` y su prueba, `src/api/client.ts`, `src/api/types.ts`, `src/realtime/events.ts`, `src/components/icons.tsx`, `src/styles.css`, `e2e/support.ts` |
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
| Un sonido molesto o demasiado fuerte | Volumen inicial al 50 %, interruptor propio, límites y borrado por los administradores |
| La primera vez se oye con retraso y no a la vez en todos | Aceptado (D-15); si molesta, se precarga al abrir el panel |
| Un participante recién llegado todavía no está en Redis y se pierde un sonido | Aceptado: dura lo que tarda el webhook de LiveKit |
| La barra se parte en dos líneas | Medidas en RNF-03 y e2e de diseño a tres anchos |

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

Para saber que algo suena, la prueba registra las llamadas a `AudioBufferSourceNode.prototype.start`, como `voz.spec.ts` registra las pistas de micrófono. Eso demuestra que se reprodujo, no que se oiga: oírlo es de T-20.

## Orden de entrega

1. Incremento 1: API, biblioteca. No cambia nada visible.
2. Incremento 2: API, reproducción.
3. Incremento 3: web, oír y pulsar. Los sonidos se crean por la API en las pruebas.
4. Incremento 4: web, añadir y borrar. Aquí la función queda completa para el usuario.
5. Incremento 5: documentación, comprobación manual y revisión final.

Cada incremento lo revisa `supervisor`, con dos vueltas como máximo; tras dos rechazos se consulta al usuario. La API se despliega antes que la web o a la vez: una web nueva con una API antigua mostraría un error al abrir el panel.
