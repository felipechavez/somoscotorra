# Cotorra: referencia técnica

Contratos de la API, seguridad y comportamiento del cliente. Presentación y puesta en marcha en el [README](../README.md).

## Voz y pantalla compartida (API)

Los medios pasan siempre por LiveKit (no hay WebRTC propio). La API valida que el usuario es miembro del servidor, emite un token de vida corta y recibe los webhooks de LiveKit para mostrar a todos quién está en cada canal de voz. El navegador nunca recibe el secreto de LiveKit.

| Qué | Contrato |
|---|---|
| `POST /api/servers/{serverId}/channels/{channelId}/voice/token` | Solo miembros y solo canales de voz. 200 `{url, token, room}`; 404 si no es miembro o el canal no existe; 400 si el canal es de texto; 409 si la sala está llena; 429 por límite (20 por minuto y usuario). `url` es la URL pública de LiveKit (`LIVEKIT_PUBLIC_URL`) y `room` es `voice-{channelId sin guiones}`. El token dura 10 min (solo vale para entrar), da `roomJoin` en esa sala, publicar solo micrófono y pantalla compartida (`canPublishSources`: `microphone`, `screen_share` y `screen_share_audio`; ni cámara ni datos), suscribirse, y no puede enviar datos ni cambiar su nombre o metadatos. La identidad del participante es el ID de usuario y el nombre, su displayName. Pedir el token de otro canal saca al usuario del anterior. |
| `GET /api/servers/{serverId}/voice` | Estado inicial: `[{channelId, version, participants: [{userId, displayName, selfMute, selfDeaf, screenSharing, serverMuted}]}]`, uno por cada canal de voz, con los participantes por orden de entrada. `screenSharing` es true mientras el participante tiene publicada una pista de pantalla (para marcar «En vivo» en el listado de canales aunque no estés en la llamada). |
| `PUT /api/servers/{serverId}/voice/me` | `{selfMute, selfDeaf}` (ambos obligatorios). 204; 409 si el usuario no está en un canal de voz de ese servidor. Ensordecerse implica silenciarse. Es la señal visible para los demás: silenciar la pista es cosa del cliente. |
| Evento SignalR `VoiceStateChanged` | `{serverId, channelId, version, participants}`: estado completo del canal tras cada cambio (cada participante lleva `screenSharing` y `serverMuted`). El cliente descarta los eventos con `version` menor o igual a la que ya tiene del canal. Ver `RealtimeEvents.cs`. |
| `POST /api/livekit/webhook` | Solo para LiveKit (anónimo, pero exige la firma: cabecera `Authorization` con un JWT firmado con la clave de la API que incluye el sha256 del cuerpo; sin firma o manipulado, 401). Procesa `participant_joined`, `participant_left`, `room_finished` y, solo cuando la fuente es `SCREEN_SHARE`, `track_published` y `track_unpublished` (marcan o quitan `screenSharing`, con el mismo control de versiones y atómico en Redis; un `track_unpublished` de una pista anterior no apaga la nueva, y al salir el participante vuelve a false). La reconciliación periódica corrige `screenSharing` con las pistas reales de `ListParticipants`. LiveKit envía estos webhooks sin configuración adicional (`infra/` no cambia). En producción no es accesible desde fuera (ver [infra/PRODUCCION.md](../infra/PRODUCCION.md)). |

**Revocación.** Un token no corta una conexión ya abierta, así que la API usa RoomService de LiveKit: al expulsar o abandonar el servidor saca al usuario de las salas de voz de ese servidor; al borrar un canal de voz borra su sala y al borrar el servidor, todas las suyas. Antes de aplicar cada una se comprueba que sigue procediendo (si el usuario ya volvió a entrar al servidor o al canal, se descarta). Cada una se anota en la tabla `VoiceCleanups` (outbox, en la misma transacción) y se reintenta cada minuto si LiveKit no responde. Ninguna petición espera más de `LiveKit__RequestTimeoutSeconds` (3 s) a LiveKit. Cada minuto, además, se reconcilia el estado con `ListParticipants` por si se perdió o llegó desordenado algún webhook, y se saca de las salas a quien ya no sea miembro.

**Configuración de la API** (variables de entorno; en el compose ya están cableadas):

```
LiveKit__Url=<URL interna de LiveKit, p. ej. http://livekit:7880>
LiveKit__PublicUrl=<URL que ve el navegador, p. ej. ws://localhost:7880>
LiveKit__ApiKey=<clave de la API de LiveKit>
LiveKit__ApiSecret=<secreto, 32 bytes o más>
```

Opcionales: `LiveKit__TokenMinutes` (10), `LiveKit__MaxParticipantsPerRoom` (25), `LiveKit__RequestTimeoutSeconds` (3), `LiveKit__ReconcileSeconds` (60) `RateLimiting__VoicePermitLimit`/`VoiceWindowSeconds` (tokens: 20 por minuto y usuario) y `RateLimiting__VoiceStatePermitLimit`/`VoiceStateWindowSeconds` (`PUT voice/me`: 120 por minuto y usuario, aparte para no bloquear reconexiones).

**LiveKit en local.** `infra/livekit.yaml` anuncia `rtc.node_ip: 127.0.0.1` y el compose publica 7881/TCP y 7882/UDP solo en 127.0.0.1: sirve para un navegador del mismo equipo que Docker. El webhook apunta a `http://api:8080/api/livekit/webhook` y su clave (solo el nombre, no el secreto) se sustituye al arrancar desde `LIVEKIT_API_KEY`: no hay claves en archivos versionados.

**Producción.** `infra/docker-compose.prod.yml` (con `infra/livekit.prod.yaml`, `infra/Caddyfile` y `infra/env.prod.example`) resuelve `wss://` con TLS, la IP pública de los medios, TURN/TLS en 443 y el webhook solo interno. Pasos, firewall, métricas y copias de seguridad en [infra/PRODUCCION.md](../infra/PRODUCCION.md).

## Cifrado de extremo a extremo (voz y pantalla)

Los canales de voz pueden ser **e2ee**: el cliente cifra el audio y la pantalla con una clave que sale de una **contraseña por canal** que los participantes acuerdan fuera de la aplicación. Ni la API ni LiveKit la conocen nunca: no se envía, no se guarda, no va en el token ni en metadatos y no se registra en logs (LiveKit solo reenvía paquetes cifrados).

| Qué | Contrato |
|---|---|
| `POST /api/servers/{serverId}/channels` | Admin u Owner. Acepta `e2ee` (bool, por defecto `false`). 400 (`errors.e2ee`) si es `true` en un canal de texto. |
| `PATCH /api/servers/{serverId}/channels/{channelId}` | Admin u Owner. Acepta `e2ee`; 400 si el canal es de texto. **Si el valor cambia, se cierra la sala del canal** (outbox `VoiceCleanups` con `Force`, el mismo mecanismo fiable que el borrado de canal): todos los conectados se desconectan, el estado de voz queda vacío y vuelven a entrar con el modo correcto. Renombrar o repetir el mismo valor no desconecta a nadie. |
| `ChannelResponse` y eventos `ChannelCreated`/`ChannelUpdated` | Añaden `e2ee: bool` (siempre `false` en canales de texto). Es lo único que guarda el servidor (columna `Channels.E2ee`). |
| `POST .../voice/token` | No pide nada del cifrado. La respuesta añade `e2ee` (bool, el modo actual del canal); no lleva ni la contraseña ni nada derivado de ella. |

**Limitaciones (importan).**
- **El servidor no puede imponer ni verificar el cifrado de los medios.** Solo guarda el indicador `e2ee`. La garantía la da el cliente: el cliente oficial se niega a publicar micrófono o pantalla si el cifrado local no está activo (lo activa antes de publicar y vuelve a comprobar cada pista publicada). Un cliente modificado o ajeno podría publicar sin cifrar en un canal e2ee; el cliente oficial lo avisa («X emite sin cifrar») pero no puede impedirlo.
- **La contraseña no se puede recuperar.** Si se pierde hay que acordar otra y cambiarla entre todos. Con una contraseña distinta no se oye ni se ve a los demás (ni ellos a ti) y la aplicación lo indica.
- Los metadatos siguen siendo visibles para el servidor: quién está en la sala, silencios, si alguien comparte pantalla y cuándo. Solo el contenido de los medios va cifrado.
- La clave se deriva en el cliente con PBKDF2-SHA256 (600 000 iteraciones, unos 100 ms en Chromium y fuera del hilo principal) y una sal por canal, y la librería aplica HKDF sobre el resultado; una contraseña débil sigue siendo adivinable por fuerza bruta por quien capture el tráfico cifrado. El cliente exige 10 caracteres como mínimo; usa una frase larga.
- Hace falta un navegador con `RTCRtpScriptTransform` o flujos codificados insertables (Chrome, Edge, Firefox y Safari recientes). Si no lo admite, el cliente no deja entrar a canales e2ee y lo explica; los canales normales siguen funcionando.
- El token de voz (`POST .../voice/token`) devuelve también `e2ee`, el modo del canal en ese instante (un booleano público, nunca la contraseña). Si no coincide con el que el cliente creía (lista desactualizada o cambio reciente), el cliente oficial no se conecta ni publica nada, avisa de que el modo cambió y el reintento usa el del servidor. Un cliente ajeno puede ignorarlo.

## Moderación (API)

Modera quien es Admin u Owner del servidor, con la jerarquía de la expulsión: un Admin solo modera a un Member, el Owner a todos, y nadie al Owner ni a sí mismo. Comunes a todas las rutas: 401 sin sesión; 404 si quien llama no es miembro; 403 si es Member o si la jerarquía no lo permite; 400 si el objetivo es uno mismo (también al levantar un veto o un silencio). Cada acción se anota en el registro de moderación en la misma transacción que la acción (solo IDs: nunca el contenido de un mensaje ni texto libre).

| Qué | Contrato |
|---|---|
| `PUT /api/servers/{serverId}/bans/{userId}` | Veta al usuario (el usuario debe existir: 404). Si es miembro, lo expulsa con la misma lógica que `DELETE members/{userId}` (membresía, revocación y salida de voz en una transacción) y se aplica la jerarquía; si no lo es, solo queda vetado. 204; idempotente (repetir no vuelve a registrar). Mientras exista el veto, aceptar una invitación de ese servidor da 403 **antes** de consumir un uso. El veto no afecta a un registro nuevo con código de invitación (el usuario creado en ese momento no puede estar vetado). Límite: el de editar mensajes (20 por 10 s y usuario). |
| `DELETE /api/servers/{serverId}/bans/{userId}` | Levanta el veto; no vuelve a añadir al usuario al servidor (necesitará una invitación). 204; idempotente. Solo exige Admin u Owner. |
| `GET /api/servers/{serverId}/bans` | `[{userId, displayName, createdAt}]`, del más reciente al más antiguo. |
| Evento SignalR `MemberLeft` | Ahora `{serverId, userId, banned}`. Al resto del grupo siempre `banned: false`; el expulsado recibe además el suyo con `banned: true` si fue un veto (para distinguir «expulsado» de «vetado»). |
| `PUT /api/servers/{serverId}/voice/mutes/{userId}` | Silencio de servidor, **persistente** (tabla `VoiceMutes`): el objetivo debe ser miembro (404). 204; idempotente. Mientras exista: los tokens nuevos no incluyen `microphone` en `canPublishSources`; si está conectado, se le quita el permiso en LiveKit en vivo (UpdateParticipant, y se silencian sus pistas de micrófono publicadas); `serverMuted` pasa a true en el estado de voz (`GET voice` y `VoiceStateChanged`) y se conserva al reconectar (se deriva de la tabla). Si entra con un token emitido antes del silencio, el webhook `participant_joined` se lo aplica. Un PUT repetido reaplica el permiso en vivo. Límite: `voice-state` (120 por minuto). |
| `DELETE /api/servers/{serverId}/voice/mutes/{userId}` | Quita el silencio y restaura el permiso de micrófono en vivo. 204; idempotente. Se puede quitar aunque el usuario ya no sea miembro (el silencio se conserva al salir del servidor). |
| `POST /api/servers/{serverId}/voice/{userId}/disconnect` | Saca al usuario de las salas de voz del servidor por la outbox (`VoiceCleanups`, forzada: se aplica aunque siga siendo miembro y con su token vigente) para que sea fiable aunque LiveKit tarde. Puede volver a entrar pidiendo un token. 204; 409 si no está en un canal de voz. |
| `POST /api/servers/{serverId}/voice/{userId}/stop-screen` | Quita en vivo `screen_share` y `screen_share_audio` de sus permisos en LiveKit hasta que pida otro token (que vuelve a incluirlos); `screenSharing` se actualiza por los webhooks de pistas. 204; 409 si no está en un canal de voz; 502 si LiveKit no responde (no hay estado persistido que lo reaplique: se repite la acción). |
| `GET /api/servers/{serverId}/moderation-log?before={id}&limit={n}` | Solo Admin u Owner. `{items: [{id, action, actorId, actorName, targetUserId, targetName, messageId, channelId, createdAt}], hasMore}`, de la más nueva a la más antigua, paginado por cursor como el historial de mensajes (`before` = `id` de la última entrada; `limit` 1-100, 50 por defecto). `action`: `Kick`, `Ban`, `Unban`, `DeleteMessage` (solo cuando quien borra no es el autor: `targetUserId` es el autor), `VoiceMute`, `VoiceUnmute`, `VoiceDisconnect`, `VoiceStopScreen`. Se borra en cascada con el servidor. |

**Si LiveKit falla al aplicar en vivo** un silencio, lo persistido manda: la petición responde 204 igualmente y el permiso se reaplica en el webhook `participant_joined` y en la reconciliación periódica (que compara el permiso real de cada participante con la tabla). El borrar mensajes ajenos ya existía (`DELETE .../messages/{messageId}`, autor o Admin+); ahora solo añade la entrada del registro.

## Sonidos (API)

Cada servidor tiene su biblioteca de sonidos cortos: la cambian Admin y propietario, y cualquiera que esté en un canal de voz puede pulsarlos para que suenen en ese canal. El panel del cliente web todavía no existe. Comunes a todas las rutas: 401 sin sesión y 404 a quien no es miembro (también expulsado o vetado). Errores con ProblemDetails.

| Qué | Contrato |
|---|---|
| `GET /api/servers/{serverId}/sounds` | Cualquier miembro. `{sounds: [{id, name, emoji, durationMs}], max}`, por orden de creación; `max` es la cuota del servidor. |
| `POST /api/servers/{serverId}/sounds` | Admin u Owner. `{name, emoji, audio}`, con `audio` en base64: WAV PCM de 16 bits, mono, a 48 000 Hz, con la cabecera de 44 bytes y nada más, de 5 s como máximo (480 044 bytes). La duración la calcula la API. 201 con `{id, name, emoji, durationMs}`; 400 (`errors.name`: vacío, más de 32 caracteres o con caracteres de control; `errors.emoji`: no es un único símbolo visible, opcional; `errors.audio`); 403 a un Member; 409 con la cuota llena; 413 si el cuerpo es demasiado grande; 429 con más de 10 subidas por minuto (política `uploads`). |
| `DELETE /api/servers/{serverId}/sounds/{soundId}` | Admin u Owner. 204; 404 si no existe o es de otro servidor. El objeto se encola para borrarlo. Al borrar el servidor se encolan todos. |
| `GET /api/servers/{serverId}/sounds/{soundId}/audio` | Cualquier miembro. `{url, expiresAt}`: URL prefirmada de 5 minutos que fuerza la descarga. |
| `POST /api/servers/{serverId}/sounds/{soundId}/play` | Cualquier miembro que esté en un canal de voz del servidor (lo dice el estado en Redis, no el cliente). Sin cuerpo. 204; 404 si el sonido no existe o es de otro servidor; 409 si no está en un canal de voz del servidor o está ensordecido; 403 si tiene silencio de servidor (tabla `VoiceMutes`); 429 si se supera un límite. El silencio propio no lo impide. |
| Evento SignalR `SoundsChanged` | `{serverId}`, a todos los miembros, al añadir o borrar un sonido: el cliente vuelve a pedir la lista. |
| Evento SignalR `SoundPlayed` | `{serverId, channelId, soundId}`, solo a las conexiones de los participantes de ese canal que siguen siendo miembros, incluido quien pulsa. No dice quién ha pulsado. Cada cliente descarga y reproduce el sonido por su cuenta: no pasa por LiveKit. |

**Límites al reproducir.** Por persona, 5 pulsaciones cada 10 s (política `sound-play`; cuenta también las que la API rechaza por otro motivo, se cuenta por instancia y se desactiva con `RateLimiting__Enabled=false`). Por canal de voz, 10 cada 10 s, contadas en Redis entre todas las instancias; solo gastan las que van a sonar y no se desactiva. Si Redis no responde, `play` falla con 500 y no suena nada.

**Canales cifrados.** Los sonidos funcionan también en canales e2ee, pero no van cifrados: el servidor sabe qué sonido se pulsa, en qué canal y cuándo.

**Configuración** (variables de entorno de la API; entre paréntesis, el valor por defecto y el nombre en `infra/.env`). Los límites y la cuota deben ser enteros positivos: si no, la API no arranca.

| API | `infra/.env` |
|---|---|
| `Sounds__MaxPerServer` (24) | `SOUNDS_MAX_PER_SERVER` |
| `RateLimiting__SoundPlayPermitLimit` (5) | `RATE_LIMITING_SOUND_PLAY_PERMIT_LIMIT` |
| `RateLimiting__SoundPlayWindowSeconds` (10) | `RATE_LIMITING_SOUND_PLAY_WINDOW_SECONDS` |
| `Sounds__ChannelPlayPermitLimit` (10) | `SOUNDS_CHANNEL_PLAY_PERMIT_LIMIT` |
| `Sounds__ChannelPlayWindowSeconds` (10) | `SOUNDS_CHANNEL_PLAY_WINDOW_SECONDS` |
| `Sounds__DownloadUrlMinutes` (5) | No la pasan los compose |

## Perfil y cuenta

**Política de contraseñas.** Las contraseñas nuevas (registro y `POST /api/auth/password`) tienen entre 10 y 128 caracteres, con al menos una mayúscula (A-Z), una minúscula (a-z), un número (0-9) y un símbolo (cualquier otro carácter; la ñ, las letras con tilde y el espacio cuentan como símbolo). Si no se cumple, 400 en `errors.password` o `errors.newPassword`. El inicio de sesión, el cambio de correo y el borrado de cuenta no la aplican, así que las cuentas anteriores siguen funcionando. La web la replica en `web/src/components/passwordPolicy.ts`.

Todas las rutas exigen sesión (401 sin ella). Una contraseña actual errónea siempre da 400 (nunca 401, que el cliente tomaría por sesión caducada), suma un fallo de Identity y, al quinto, bloquea la cuenta; con la cuenta bloqueada se responde el mismo 400. Solo cuenta como fallo la contraseña actual errónea: un correo no válido, una contraseña nueva fuera de política o una confirmación distinta de `ELIMINAR` dan 400 sin sumar. Ni los correos ni las contraseñas se registran en logs.

| Qué | Contrato |
|---|---|
| `PATCH /api/me` | `{displayName}` (1-32 caracteres). 200 `UserResponse`; 400 con `errors.displayName`. |
| `PUT /api/me/email` | `{email, currentPassword}`. 200 `UserResponse`; 400 (correo no válido en `errors.email`, o contraseña errónea / cuenta bloqueada); 409 genérico si el correo ya está registrado. |
| `POST /api/auth/password` | `{currentPassword, newPassword}`. 200 `AuthResponse` con un access token nuevo; 400 (contraseña actual errónea o `errors.newPassword` si incumple la política). Rota el `SecurityStamp`, revoca las demás sesiones (la actual conserva su cookie; sin cookie o familia activa se revocan todas y se crea una nueva) y cierra las conexiones de SignalR. |
| `POST /api/auth/logout-all` | 204. Revoca todas las sesiones (la actual incluida), borra la cookie de refresh y cierra SignalR. |
| `POST /api/auth/delete-account` | `{password, confirmation}` (`confirmation` debe ser `ELIMINAR`). 204; 400 (contraseña errónea o `errors.confirmation`); 409 con `servers: [{id, name}]` si es Owner de algún servidor (no se modifica nada). Anonimiza la cuenta (correo, nombre de usuario, hash y teléfono a nulo; nombre «Usuario eliminado»), la saca de sus servidores y voz, borra sus sesiones y encola su avatar para borrarlo; sus mensajes se conservan. El correo queda libre (volver a registrarlo exige invitación, como cualquier alta). |
| `PUT /api/me/avatar` | Cuerpo: la imagen sin envolver (no multipart) con su `Content-Type`. PNG, JPEG o WebP de hasta 512 KB (`Avatars__MaxSizeBytes`); el tipo se comprueba por bytes mágicos. 200 `UserResponse`; 400 (tipo no admitido como GIF o SVG, bytes que no coinciden o cuerpo vacío); 413 si pasa del máximo. Clave `avatars/{userId:N}/{avatarId:N}` (GUID sin guiones) con un `avatarId` nuevo en cada subida; el anterior se encola para borrarlo. |
| `DELETE /api/me/avatar` | 200 `UserResponse` con `avatarId: null`; encola la clave. |
| `GET /api/users/{id}/avatar` | `{url, expiresAt}` con una URL S3 prefirmada (`Avatars__DownloadUrlMinutes`, 60). Solo para uno mismo o compañeros de servidor; 404 para extraños, si no hay avatar o la cuenta está borrada (sin distinguir los casos). |
| Evento SignalR `UserUpdated` | `{userId, displayName, avatarId}` (sin correo). Lo emiten el cambio de nombre, el avatar y el borrado de cuenta; llega a los grupos de todos los servidores del usuario y, si no tiene ninguno, a sus propias conexiones. |

`UserResponse`, `MemberResponse` y `MemberJoined` incluyen `avatarId` (`null` sin avatar); ninguna respuesta expone el tipo de contenido, la clave de objeto, `deletedAt` ni el `SecurityStamp`.

**Política de límite `account`.** Contraseña, correo, cierre de sesiones, borrado y avatar (`PUT`/`DELETE`) comparten un límite por usuario de 10 peticiones por 60 s (`RateLimiting__AccountPermitLimit` y `RateLimiting__AccountWindowSeconds`); la 11.ª da 429. El `GET` del avatar no lo usa. Se desactiva con `RateLimiting__Enabled=false` (solo local y pruebas).

**Claim `sst` y validación del JWT.** El access token lleva `sst` (hash del `SecurityStamp`) y, en cada petición, la API lo compara con la base de datos: si falta, no coincide o la cuenta está borrada, responde 401. Por eso cambiar la contraseña, cerrar todas las sesiones o borrar la cuenta invalidan al instante los access tokens anteriores, y SignalR cierra las conexiones de la instancia local en el acto y las de otras instancias en la siguiente reconciliación. El refresh de una cuenta borrada falla.

**Migraciones.** `dotnet-ef` está fijado en `dotnet-tools.json` (raíz): `dotnet tool restore` y después, por ejemplo, `dotnet ef migrations add <Nombre> --project api/src/SomosCotorra.Api`.

## API sin contenedor

Necesita PostgreSQL, Redis y un almacén compatible con S3 (MinIO) accesibles, y estas variables de entorno (la clave de firma debe tener 32 bytes o más):

```
ConnectionStrings__Default=<cadena de conexión de Npgsql>
Jwt__SigningKey=<secreto aleatorio>
Redis__ConnectionString=<host:puerto,password=...>
S3__Endpoint=<URL interna, p. ej. http://localhost:9000>
S3__PublicEndpoint=<URL que ve el navegador; por defecto, S3__Endpoint>
S3__AccessKey=<clave de acceso>
S3__SecretKey=<clave secreta>
S3__Bucket=<bucket; se crea al arrancar si no existe>
LiveKit__Url=<URL interna de LiveKit, p. ej. http://localhost:7880>
LiveKit__PublicUrl=<URL de LiveKit que ve el navegador, p. ej. ws://localhost:7880>
LiveKit__ApiKey=<clave de la API de LiveKit>
LiveKit__ApiSecret=<secreto de LiveKit, 32 bytes o más>
Auth__CookieSecure=false            # solo para desarrollo por HTTP
Database__MigrateOnStartup=true     # aplica las migraciones al arrancar
```

Opcionales de producción (desactivados por defecto; el compose de producción ya los cablea): `ForwardedHeaders__Enabled`, `ForwardedHeaders__KnownProxies__0` y `ForwardedHeaders__KnownNetworks__0` (proxy de confianza para la IP real del cliente), `Metrics__Enabled`, `Metrics__Port` (9464, puerto interno; la API no arranca si coincide con uno de `Metrics__PublicPorts`, por defecto 8080) y `Logging__Console__FormatterName=json` (logs JSON).

```
dotnet run --project api/src/SomosCotorra.Api
```

La API queda en http://localhost:5282. Para pasar por el gateway como en el compose, levanta además `dotnet run --project api/src/SomosCotorra.Gateway` (http://localhost:5280, destino `http://localhost:5282/` en `appsettings.Development.json`) y apunta el cliente web a él con `VITE_API_TARGET=http://localhost:5280`.

**API gateway.** `api/src/SomosCotorra.Gateway` es un proxy inverso propio (.NET 10 con YARP) delante de la API: reenvía `/api/*`, `/hubs/*` (SignalR) y `/health`, y responde 404 al resto (también al webhook de LiveKit). Aplica un límite global por IP (600 peticiones por 60 s por defecto: `RateLimiting__GlobalPermitLimit`, `RateLimiting__GlobalWindowSeconds` y `RateLimiting__Enabled`), resuelve la IP real con `ForwardedHeaders__*` (mismo contrato que la API; solo detrás de un proxy de confianza), responde 502/504 con ProblemDetails si la API no responde, no registra URL con query ni tokens, y expone `/metrics` (`Metrics__*`) solo por un puerto interno. Su destino es `ReverseProxy__Clusters__api__Destinations__primary__Address` (obligatorio; URL `http` o `https`). Su salud propia es `GET /healthz`. En producción la cadena es Caddy → gateway → API (ver [infra/PRODUCCION.md](../infra/PRODUCCION.md)).

## Cliente web

El access token vive solo en memoria; la sesión se restaura con la cookie HttpOnly de refresh. Los refresh se serializan (una sola petición en vuelo por pestaña y `navigator.locks` entre pestañas) porque la API trata dos refresh simultáneos con la misma cookie como reutilización y revoca la sesión.

**Voz.** Un clic en un canal de voz pide primero el permiso de micrófono (`getUserMedia`, también si se entra silenciado: sin él Firefox solo reúne candidatos IPv6 de enlace local y la conexión no se establece), después un token a la API (`POST .../voice/token`), se conecta a LiveKit con `livekit-client` y publica el micrófono; esa captura previa no se publica y se detiene en cuanto se ha entrado, falla la entrada o se sale. Mientras el aviso de permiso siga sin respuesta, la llamada queda en «Conectando…». Solo hay una sala a la vez: entrar en otro canal desconecta del anterior y conserva el silencio y el ensordecido. Junto a cada canal de voz se ve quién está dentro (con iconos de silenciado y ensordecido), aunque no estés tú; el estado viene de `GET /voice` (se recarga tras cada `Ready`) y del evento `VoiceStateChanged`, descartando versiones menores o iguales a la que ya se tiene. El panel de voz (al pie de la barra lateral del servidor o, fuera de ella, del contenido) es una fila: un punto con pulso con el estado (verde conectado, naranjo conectando o reconectando, rojo sin conexión; el texto del estado, el canal y el servidor van en su tooltip y para lectores de pantalla), un candado si el canal es cifrado y los botones Silenciar, Ensordecer, Compartir pantalla, expandir («Detalles y ajustes de voz») y Desconectar. Debajo salen solo los avisos que apliquen. El panel empieza contraído; al expandirlo muestra sobre la fila el estado en texto, «canal · servidor» y los ajustes de supresión de ruido, micrófono y altavoz (la elección de expandido dura lo que la sesión de voz; se recuerda solo el `deviceId` en localStorage; sin `setSinkId`, p. ej. Firefox, se usa el altavoz del sistema). Tras una caída, la fila ofrece «Volver a entrar» y «Cerrar». Con la llamada conectada suenan `web/public/sounds/entrada.wav` y `salida.wav` cuando alguien entra o sale del canal, y al entrar y salir tú (no por el estado inicial ni en canales donde no estás). Al silenciarte suena `sonido-off.mp3` y al volver a hablar (también si estabas ensordecido y pulsas Silenciar, o al activar el micrófono estando solo escuchando), `sonido-on.mp3`: solo los oyes tú, por el altavoz elegido, cuando el cambio ya se ha aplicado y solo por el botón Silenciar o la bandeja (no por Ensordecer, push-to-talk, el silencio de un moderador, entrar a la sala ni pulsar durante «Conectando…»). Con el botón Ensordecer suena `mute.mp3` al ensordecerte y `unmute.mp3` al dejar de estarlo (ojo: no son los de Silenciar), también si estás silenciado, solo escuchando o te silenció un moderador, y aunque al volver a oír no se pueda abrir el micrófono: igualmente solo los oyes tú, por el altavoz elegido y con el cambio ya aplicado (no suenan si el ensordecido se deshace porque el micrófono sigue emitiendo, al entrar a la sala ni al pulsar durante «Conectando…»). Entre los sonidos de silencio y los de ensordecer, uno nuevo corta el anterior. No hay ajuste para desactivar los sonidos por ahora.

- Sin permiso de micrófono (o sin micrófono) se entra solo escuchando y los demás te ven silenciado; «Activar micrófono» lo reintenta.
- Ensordecer silencia al momento todo el audio remoto y el micrófono; al quitarlo se restaura el silencio previo. Silenciar y ensordecer se aplican primero a la pista local y después se avisa con `PUT .../voice/me` (con reintentos); si el micrófono no se puede cerrar, se deshace el cambio y se avisa. Lo que se pulsa mientras el micrófono se está abriendo al entrar se aplica al terminar (ensordecer corta ya el audio remoto): nunca se pide abrir y cerrar a la vez, porque el SDK no silencia una publicación en curso. Si antes de aplicarse se cambia de canal o se vuelve a entrar, se entra con lo último pulsado (salir del todo lo olvida). Con la llamada aún en «Conectando…» (los botones del panel están deshabilitados, pero la bandeja de escritorio no) no hay nada publicado: lo pulsado se muestra al momento, se entra con ello sin abrir el micrófono si toca silencio y se avisa a la API ya dentro.
- Se desconecta al cerrar sesión, al cerrar la pestaña, al perder la membresía (expulsión, abandono, borrado del servidor) y al borrar el canal. Las reconexiones internas de LiveKit no piden token nuevo; si la sala se pierde del todo, se informa y se ofrece «Volver a entrar» (no hay reconexión en bucle).
- El token y la URL de LiveKit nunca se escriben en la consola (`livekit-client` va con el registro silenciado).

**Pantalla compartida.** El panel de voz tiene «Compartir pantalla» / «Dejar de compartir» (`aria-pressed`; si el navegador no tiene `getDisplayMedia`, p. ej. el móvil, se oculta y se explica). Publica con `setScreenShareEnabled` a 1080p y 15 fps, `contentHint` «detail» (prioriza la nitidez del texto), simulcast (capas 360p y 720p además de la alta) y audio del sistema si el navegador lo da (Chrome/Edge en Windows; en otros se publica solo el vídeo y se avisa de forma discreta). La Room usa `adaptiveStream` y `dynacast`. Cancelar el diálogo del navegador no muestra error; dejar de compartir desde la barra del navegador actualiza la interfaz.
- **Suscripción manual** (`autoSubscribe: false`): el micrófono se pide al aparecer, pero el vídeo y el audio de una pantalla ajena solo se suscriben mientras alguien la mira, y se sueltan al dejar de verla. Se pueden mirar varias transmisiones a la vez, pero suena como máximo una: solo se suscribe el audio de pantalla de la que se escucha. Ensordecer silencia también el audio de pantalla.
- **Convivencia con el chat:** con la llamada del servidor activa, el encabezado del área principal ofrece «Chat» y «Transmisiones (n)». Al abrir la vista de transmisiones (`StreamStage`) se ven todas al instante, sin audio (si ya sonaba una, sigue), y las que empiecen después aparecen solas; lo que se cierra a mano no se reabre mientras siga abierta (quien deja de compartir y vuelve cuenta como nuevo). Muestra un visor por cada transmisión que se mira, en una cuadrícula adaptable (una sola ocupa toda la vista; la propia es una vista previa local, sin suscripción), cada uno con «Pantalla completa» (Fullscreen API) y «Dejar de ver», y la lista de transmisiones con «Ver»/«Dejar de ver» (todos estos botones son iconos, con la ayuda al pasar el ratón); con dos o más hay además «Ver todas», y mirando dos o más, «Dejar de ver todas». «Ver todas» abre sin audio (si ya sonaba una, sigue). El visor de una transmisión ajena con audio tiene «Escuchar»/«Silenciar» (también un icono) y el que suena lleva la marca «Con sonido» (no mientras se está ensordecido; en un canal cifrado, un audio de pantalla sin cifrar no se ofrece). Abrir con «Ver» da el audio a esa, salvo que no comparta audio y ya suene otra. Si la que suena termina o se deja de ver, no se elige otra sola. Al volver al chat se dejan de ver todas menos la que se escucha, que sigue sonando; al reabrir la vista se muestran todas otra vez. Lo mismo pasa mientras la vista no está en pantalla (otro servidor, ajustes o inicio): no se suscribe nada solo, y al volver al servidor de la llamada la vista sigue elegida. Una reconexión completa de LiveKit no reabre lo cerrado a mano. El chat se desmonta mientras se ven transmisiones (los mensajes nuevos cuentan como no leídos y el borrador del compositor no se conserva); «Chat» vuelve a él.
- **Listado de canales:** quien transmite lleva la marca «En vivo» (viene de `screenSharing`) y un botón «Ver» (un icono con ayuda) que entra al canal si hace falta, abre la vista con todas las transmisiones y da el audio a esa.
- **Limpieza:** al salir, cambiar de canal, ser expulsado o borrarse el canal se detiene la captura (las pistas quedan en `ended` y se apaga el indicador del navegador) y se sueltan las suscripciones.

**Moderación (cliente web).** Quien es Admin u Owner ve, con las mismas reglas de jerarquía que la API (que decide en última instancia), los botones «Expulsar» y «Vetar» en la lista de miembros (con diálogo de confirmación que, si la API rechaza la acción, muestra el motivo), y en cada participante de un canal de voz «Silenciar en el servidor»/«Quitar silencio», «Desconectar» y, si comparte pantalla, «Cortar pantalla». En la lista de miembros y en los canales de voz estos botones son iconos, con la ayuda al pasar el ratón. El silencio de servidor se muestra con su propio icono y deshabilita el micrófono del afectado con una explicación; si le cortan la pantalla o lo desconectan, lo ve en el panel de voz. En Ajustes del servidor, los Admin+ tienen la lista de vetados (con «Levantar veto») y el registro de moderación paginado. Los textos de error distinguen jerarquía, red y permisos. Pruebas: `e2e/moderacion.spec.ts`.

**Cifrado de extremo a extremo (cliente web).** Código en `web/src/voice/e2ee.ts`, `PasswordDialog.tsx` y `controller.ts`.
- Un canal e2ee se marca con un candado en la lista. Al entrar, un diálogo pide la contraseña (campo `password` con `autocomplete="new-password"`, sin `<form>` ni envío nativo —Enter envía desde el campo— y con marcas para que los gestores de contraseñas no la guarden; mínimo 10 caracteres, con aviso de que no se puede recuperar). Solo vive en memoria del controlador de voz de esa pestaña: nunca en `localStorage`/`sessionStorage`, ni en el estado de React, ni en la consola, ni en ninguna petición. Se conserva mientras la sesión se reconecta o se reintenta («Volver a entrar») y se olvida al desconectarte tú, al cambiar de canal, al perder el acceso y al cerrar sesión o recargar.
- API de `livekit-client` usada: `ExternalE2EEKeyProvider({ ratchetSalt, ratchetWindowSize: 0 })` + `setKey(secreto)`, donde el secreto son 256 bits derivados con `crypto.subtle` (PBKDF2-SHA256, 600 000 iteraciones, sal por canal); `new Room({ e2ee: { keyProvider, worker } })` con `worker = new Worker(new URL("livekit-client/e2ee-worker", import.meta.url), { type: "module" })`; `room.setE2EEEnabled(true)` tras conectar y antes de publicar; `isE2EESupported()`; eventos `RoomEvent.ParticipantEncryptionStatusChanged` y `RoomEvent.EncryptionError`. Al recibir un `ArrayBuffer`, `setKey` aplica HKDF con `ratchetSalt` como sal (verificado en `node_modules`); tanto el PBKDF2 propio como el HKDF usan `somoscotorra-e2ee-v1:<id del canal>`: la misma contraseña en dos canales da claves distintas (hay una prueba que lo comprueba cifrando con ambas).
- Si el navegador no lo admite, no se entra al canal e2ee y se explica. Si el cifrado no queda activo tras conectar, se sale sin publicar nada. El micrófono y la pantalla no se publican si `localParticipant.isE2EEEnabled` es falso, y una pista propia que no conste cifrada se retira.
- Indicadores: candado en el canal, en el panel de voz y por participante (cifrado / «emite sin cifrar: se ignora» / aviso de descifrado). En un canal e2ee el cliente no se suscribe a las pistas ajenas que no consten cifradas y descarta las que lleguen. Solo los errores de clave del worker (`InvalidKey`, `MissingKey`) activan el aviso de descifrado; el aviso se limpia al resuscribirse al micrófono de esa persona (si sigue mal, el error reaparece), al irse ella o al reentrar tú. Si no se puede descifrar a alguien: «No se puede descifrar a X: ¿contraseña distinta?» con el botón «Reintroducir contraseña» (vuelve a entrar con la nueva).
- Pantalla compartida: el cifrado cubre todas las pistas; simulcast y la suscripción manual funcionan igual (probado en `e2e/e2ee.spec.ts`).
- Si un administrador cambia el modo del canal con la llamada activa, la sesión se cierra con un aviso y «Volver a entrar» pide la contraseña si ahora es e2ee.
- Crear/editar canal: casilla «Cifrado de extremo a extremo (los participantes necesitan una contraseña compartida)», solo en canales de voz y solo para Admin+; al cambiarla en un canal existente se avisa de que se desconectará a quienes estén dentro.
- CSP: el worker de cifrado es un archivo del build servido desde `'self'` y no necesita `wasm-unsafe-eval` ni `unsafe-eval`; ver [infra/PRODUCCION.md](../infra/PRODUCCION.md). La supresión de ruido (siguiente apartado) sí necesita `'wasm-unsafe-eval'` en `script-src`; `unsafe-eval` sigue sin permitirse.

**Supresión de ruido (cliente web).** Código en `web/src/voice/noise/` y su integración en `controller.ts`. El micrófono se procesa en el navegador antes de codificarse, cifrarse y publicarse: micrófono → RNNoise (WebAssembly en un AudioWorklet, a 48 kHz y mono) → puerta de ruido → pista procesada. Solo afecta a la pista del micrófono, no a la pantalla compartida ni al audio que se recibe. No se envía ni se guarda audio, niveles ni nada fuera del equipo.
- **Preferencias** (solo `localStorage`, sin servidor): `somoscotorra.voice.noiseSuppression` (`on`/`off`; por defecto y ante un valor no válido, `on`) y `somoscotorra.voice.gateThreshold` (entero de −80 a −20 dB; por defecto −50; un número fuera de rango se ajusta al límite y un texto, a −50). Con `localStorage` bloqueado valen solo durante la sesión.
- **Puerta de ruido** (propia, después de RNNoise): abre al superar el umbral (5 ms), solo empieza a cerrar por debajo del umbral menos 6 dB y tras 200 ms de retención, y cierra en una rampa de 150 ms; con −80 dB está siempre abierta. El umbral se cambia en marcha. El worklet informa del nivel unas 20 veces por segundo por una suscripción aparte (`subscribeNoiseLevel`) que no pasa por el estado de la sesión.
- **Interfaz:** interruptor «Supresión de ruido» en el panel de voz (expandido) y en Configuración > Voz y audio, donde además están «Sensibilidad de entrada», el medidor de nivel y «Probar micrófono» (mide sin llamada, sin publicar ni reproducir; la captura termina al detener, salir de la sección o entrar a una llamada). Ambos interruptores comparten estado.
- **Supresión del navegador:** con RNNoise activo se apagan `noiseSuppression` y `voiceIsolation` del navegador (y siguen `echoCancellation` y `autoGainControl`); no se apagan hasta que el procesador funciona y se vuelven a encender al apagar la supresión o si falla. El cambio se hace con `restartTrack` conservando el micrófono elegido; con el micrófono silenciado se aplaza hasta reactivarlo.
- **Vuelta a la del navegador:** sin AudioWorklet o WebAssembly, fallo de descarga o compilación, contexto de audio que no arranca, RNNoise sin salida (prueba de arranque), más de 5 s de preparación o un error durante la llamada. La llamada sigue (sin silenciar ni «solo escuchando»), se publica la pista original y el panel y Configuración muestran «No se pudo activar la supresión de ruido: se usa la del navegador.». La preferencia sigue en `on` y se reintenta al volver a entrar o al apagar y encender. Nunca se publica la salida de un procesador que no superó la prueba de arranque.
- **Canales cifrados:** la pista procesada se cifra como cualquier otra; no cambia el contrato de voz ni el de cifrado.
- **CSP:** necesita `script-src 'self' 'wasm-unsafe-eval'` (compila WebAssembly en la página y en el worklet). Los worklets y el `.wasm` son archivos de `/assets/` del mismo origen. Sin ese valor funciona la vuelta a la supresión del navegador. Detalle y comprobación en [infra/PRODUCCION.md](../infra/PRODUCCION.md).
- Pruebas: unitarias en `web/src/voice/noise/*.test.*` y `controller.noise.test.ts`; e2e en `web/e2e/ruido.spec.ts`. El test del indicador de voz de `voz.spec.ts` apaga la supresión porque RNNoise puede eliminar el pitido del micrófono falso.

**Licencias de terceros de la supresión de ruido.** Dependencia `@sapphi-red/web-noise-suppressor` 0.4.2 (versión exacta, MIT; trae los worklets y los `.wasm`). El worklet de RNNoise incluye la cabecera `@shiguredo/rnnoise-wasm`, de `shiguredo/rnnoise-wasm` (Apache-2.0), y RNNoise es de Xiph.Org (`xiph/rnnoise`, BSD-3-Clause, archivo `COPYING`). Confirmadas el 2026-12-20: la MIT en el `LICENSE` del paquete, la cabecera `@license: Apache-2.0` en el worklet publicado y las otras dos en el campo de licencia de sus repositorios en GitHub; el paquete solo cita a RNNoise en su README sin copiar su licencia. Ningún recurso se carga desde una CDN.

Un enlace `/invite/<código>` rellena el código en el registro o, con sesión iniciada, acepta la invitación.

## Pruebas

Las pruebas usan TUnit sobre Microsoft.Testing.Platform, activado por el `global.json` de la raíz (lanza `dotnet test` desde el repositorio). Para ejecutar una sola clase: `dotnet test api/SomosCotorra.slnx --treenode-filter "/*/*/<Clase>/*"`. El proyecto del gateway (`api/tests/SomosCotorra.Gateway.Tests`) no necesita Docker (usa un backend falso propio y un Kestrel real); para solo sus pruebas: `dotnet test api/tests/SomosCotorra.Gateway.Tests/SomosCotorra.Gateway.Tests.csproj`, o una clase con `--treenode-filter "/*/*/RoutingTests/*"`.

Usan PostgreSQL, Redis, MinIO y LiveKit reales con Testcontainers (las mismas imágenes que el compose), así que Docker debe estar en marcha. La prueba con LiveKit real (`LiveKitRealTests`) además levanta el CLI oficial de LiveKit (`livekit/livekit-cli`, fijado por digest) como participante WebRTC y un túnel de Testcontainers (`testcontainers/sshd`) para recibir los webhooks en el equipo de pruebas; no hay un cliente WebRTC razonable en .NET y el audio en navegador se verifica en las e2e del cliente web (`web/e2e/voz.spec.ts`).

Pruebas E2E (Playwright, solo Chromium) contra la API real: antes hay que levantarla con `docker compose -f infra/docker-compose.yml up -d --build`, con `AUTH_COOKIE_SECURE=false` en `infra/.env` (el cliente corre en HTTP local). Con la primera ejecución sobre una base vacía se crea un usuario base (guardado en `web/e2e/.auth/`, ignorado por git); si la base ya tiene usuarios (la API responde 403), define `E2E_BASE_EMAIL` y `E2E_BASE_PASSWORD` o reinicia con `down -v`. Tras un `down -v`, el setup detecta que `base.json` quedó obsoleto y crea otro usuario base si la base está vacía; si no puede, indica borrar `web/e2e/.auth/`. Una vez, `npx playwright install chromium`.

**Límite de peticiones.** `/api/auth` limita las peticiones por IP (20 por minuto por defecto) y las E2E hacen muchas más (cada prueba registra usuarios y cada carga de página renueva la sesión). Para las E2E locales pon `RATE_LIMITING_ENABLED=false` en `infra/.env` (desactiva a la vez el límite global del gateway y los de la API) y recréalos (`docker compose -f infra/docker-compose.yml up -d --build api gateway`). El gateway añade además un límite global por IP (600 por minuto por defecto). **Nunca lo desactives en producción.** Si la API responde 429, el setup y los helpers fallan enseguida con un mensaje que lo indica, sin esperas.

Cada prueba crea sus propios usuarios y servidores por la API (los usuarios inician sesión con la cookie de refresh de su contexto de navegador, sin pasar por el formulario de login salvo en las pruebas de login). Los datos no se limpian: usa una base local desechable. Solo el registro de los propietarios usa la invitación base de la ejecución y abandonan el servidor base al crearse.

```
npm run test:e2e      # también guarda capturas en web/e2e-capturas/
npm run test:e2e:ui
E2E_TRACE=1 npm run test:e2e   # trazas de Playwright (por defecto desactivadas)
```

**Las trazas (`E2E_TRACE=1` o `--trace`) contienen las contraseñas efímeras de prueba y las cabeceras `Authorization: Bearer`.** No las adjuntes a issues, PR ni artefactos públicos de CI. `npm run lint` comprueba también los tipos de `e2e/`.

Las pruebas de pantalla compartida (`e2e/pantalla.spec.ts`) usan además LiveKit real y `getDisplayMedia` real: en el Chromium de Playwright 1.65.2 funciona sin diálogo con los flags de voz (`--use-fake-ui-for-media-stream`), capturando la pestaña con su audio; `--auto-accept-this-tab-capture` y `--auto-select-desktop-capture-source` dan el mismo resultado, así que no se añaden. Como una pestaña estática casi no produce fotogramas, la página que comparte lleva un cuadrado animado. Comprueban que el vídeo avanza (`requestVideoFrameCallback`), que sin mirar no hay receptores de vídeo WebRTC, la marca del listado, la limpieza (pistas `ended`), la pantalla completa y el diseño a 360, 800 y 1280 px. Dejar de compartir desde la barra del navegador se simula emitiendo `ended` en la pista (`stop()` no lo emite).

Las pruebas de voz (`e2e/voz.spec.ts`) usan el LiveKit real del compose y el micrófono falso de Chromium: la configuración de Playwright añade `--use-fake-ui-for-media-stream` y `--use-fake-device-for-media-stream` y concede el permiso `microphone`. Necesitan que el navegador alcance LiveKit (`LIVEKIT_PUBLIC_URL`, `ws://localhost:7880`, y los puertos 7881/7882) y, como el resto, `RATE_LIMITING_ENABLED=false` en local: cada prueba registra 3 o 4 usuarios.

**E2E con Keycloak (`AUTH_MODE=oidc`).** Las mismas pruebas se ejecutan con la API en modo `oidc`; el setup lo detecta con `GET /api/auth/options` y lo anota en `web/e2e/.auth/run.json`. Con ese modo, los usuarios de cada prueba se crean por el formulario de registro de la app (que crea la cuenta por `POST /api/auth/oidc/register`) y la primera entrada por las pantallas reales del tema de Keycloak (alta obligatoria de TOTP leyendo la clave del modo manual y códigos de recuperación): tardan unos segundos más y el tope de cada prueba se triplica.

- Puesta en marcha: `AUTH_MODE=oidc` en `infra/.env`, `AUTH_COOKIE_SECURE=false` y `RATE_LIMITING_ENABLED=false` como siempre, y la base **vacía** (`docker compose -f infra/docker-compose.yml down -v` y `up -d --build`): el usuario base se registra por el formulario de la app y el primer usuario no necesita invitación. Un realm ya importado con una versión anterior del JSON (con el registro abierto) hay que reimportarlo (ver `infra/DESARROLLO-LOCAL.md`). Con un usuario base propio: `E2E_BASE_EMAIL`, `E2E_BASE_PASSWORD` y `E2E_BASE_TOTP_SECRET` (la clave base32 de su app de autenticación).
- Segundo factor: el generador TOTP de `web/e2e/keycloak.ts` es el de RFC 6238 con `node:crypto`, sin dependencias. Keycloak rechaza un código usado dos veces y admite el paso anterior y el siguiente, así que cada cuenta recuerda los pasos gastados. Las passkeys usan el autenticador virtual de Chromium (CDP `WebAuthn.addVirtualAuthenticator`), sin hardware.
- `e2e/keycloak.spec.ts` (registro cerrado con invitación, sin invitación y con correo repetido, formulario de la app con indicador de fortaleza, que Keycloak no ofrece su propio registro, cambio de contraseña, reautenticación para el correo) y `e2e/mfa.spec.ts` (TOTP, código erróneo, códigos de recuperación, passkey, quitar un factor, regenerar los códigos y `mfa-reset`) solo corren en `oidc`; en `local` y `dual` se saltan. Las pruebas del formulario de contraseña de la app se saltan en `oidc` (su equivalente está en esos archivos).
- `e2e/recuperacion.spec.ts` (recuperación por correo, solo `oidc`) lee el correo de Mailpit por su API (`E2E_MAILPIT_URL`, por defecto `http://127.0.0.1:8025`) y necesita la recuperación activada en el realm (`idp-admin recovery --apply`; lo hace `infra/levantar-local.ps1`, ver `infra/DESARROLLO-LOCAL.md`). Tras borrar la base o reimportar el realm hay que activarla otra vez.
- La prueba de `mfa-reset` ejecuta `idp-admin`: define `E2E_IDP_ADMIN_COMMAND` con el comando que lo lanza contra esta API (p. ej. `docker compose -f infra/docker-compose.yml run --rm -T api idp-admin`); sin él se salta.
- Para no chocar con otra instancia de Vite, `E2E_PORT` cambia el puerto (y `VITE_API_TARGET` apunta al gateway de ese stack); el origen web debe coincidir con `WEB_ORIGIN` del compose, porque de él salen la URI de retorno de OIDC y el `KC_HOSTNAME`.

## Inicio de sesión con Keycloak (plan 008)

**Modos** (`AUTH_MODE` → `Auth__Mode`, se lee al arrancar; `GET /api/auth/options` devuelve `{"mode": "local|dual|oidc"}` y no gasta la cuota de `auth`): `local`
(por defecto: correo y contraseña de la API), `dual` (ambos, solo transición) y `oidc` (solo Keycloak). Cada ruta declara los modos que admite y, en otro modo, responde 404.

**Flujo (`oidc`).** La web navega a `GET /api/auth/oidc/start`; la API fija `state`, `nonce` y PKCE (S256) y redirige a Keycloak en `/idp/realms/cotorra` (mismo origen). Tras la contraseña y el
segundo factor, Keycloak vuelve a `/api/auth/oidc/callback` (lo atiende el manejador OIDC); la API valida firma, `iss`, `aud`, `exp` y `nonce`, enlaza la cuenta por el atributo
`cotorra_user_id` (el `sub` de Keycloak se guarda como login externo), da de alta el perfil local si es la primera entrada, exige `acr` de segundo factor y abre su sesión propia:
JWT (con `sst` y, tras una reautenticación, `rat`) y cookie de refresh de siempre. Los tokens de Keycloak no llegan al navegador y el secreto del cliente solo va por entorno.

| Endpoint | Contrato |
|---|---|
| `GET /api/auth/oidc/start` | `dual` y `oidc`. Parámetros: `returnTo` (solo ruta relativa), `invite` (código), `login_hint` (correo, ≤ 256 caracteres), `purpose=reauth` (reautenticación reciente), `action=update_password\|configure_totp\|webauthn_register\|recovery_codes` (acción obligatoria de Keycloak). `intent=register` se acepta y se trata como entrada. Política `auth` |
| `POST /api/auth/oidc/register` | Solo `oidc`. `{email, displayName, password, inviteCode}`. La API crea la cuenta (perfil local y usuario de Keycloak con la contraseña) sin sesión: 201 `{}`; 403 genérico sin invitación válida (salvo el primer usuario); 409 genérico si el correo existe; 400 por campo (`email`, `password`, la misma política que el registro local). Borra de Keycloak lo que haya quedado si algo falla. Política `auth` |
| `GET /api/me/mfa` y `DELETE /api/me/mfa/{credentialId}` | Solo `oidc`, con sesión. Lista y quita segundos factores (`totp`, `passkey`, `recovery-codes`); quitar exige reautenticación reciente y no deja la cuenta sin segundo factor. Política `account` |
| Reautenticación reciente | Las operaciones sensibles en `oidc` (contraseña, correo, borrado, quitar un factor) piden un JWT con `rat` de menos de `Auth__ReauthMinutes` (5): si falta, 403 `{reauth: true}` (nunca 401, que el cliente tomaría por sesión caducada) y la web abre `start?purpose=reauth` |

`local` y `dual` conservan `POST /api/auth/register`, `/login`, `/refresh` y `/logout`; en `oidc` solo siguen `refresh` y `logout`. `logout` cierra también la sesión de SSO en Keycloak (mejor esfuerzo).

**Recuperación de contraseña por correo** (plan 015, solo `oidc`, apagada hasta activarla). La hace Keycloak: «¿La olvidaste?» en su entrada,
correo con un enlace de un solo uso (15 minutos), segundo factor obligatorio y contraseña nueva; no abre sesión. No tiene endpoints en la API.
La API cierra las sesiones de la app cuando la contraseña cambia fuera de «Cambiar contraseña» (por correo o desde la consola): compara la fecha de
la credencial en cada entrada y en la reconciliación, y rechaza las entradas autenticadas antes del cambio o sin `auth_time`. El gateway limita
`/idp/realms/cotorra/login-actions/reset-credentials`, con cualquier método, a 10 peticiones por 15 minutos e IP. Activación, apagado y límites de lo
que detecta: [PRODUCCION.md](../infra/PRODUCCION.md), «Recuperación de contraseña por correo».

**Reconciliación y borrado.** Un servicio en segundo plano (cada `Oidc__ReconcileMinutes`, 5; no hace nada en `local`) compara los vínculos locales con Keycloak: expulsa a quien
ya no está en Keycloak o está deshabilitado y, con `Oidc__DeleteOrphans=true` (fijo en producción; por defecto `false`), borra de Keycloak a quien no tenga perfil local pasadas
`Oidc__OrphanGraceHours` (24 h). Salvaguardas: un listado vacío o con más del 10 % de ausencias (`Oidc__MaxMissingRatio`) no actúa. Borrar la cuenta en la app la borra también en Keycloak (con reintentos).

**Subcomandos del ejecutable de la API** (`docker compose -f infra/docker-compose.prod.yml run --rm -T api <subcomando>`; usan la misma configuración y no levantan el servidor web; solo imprimen totales e IDs):

| Subcomando | Qué hace |
|---|---|
| `idp-migrate [--dry-run] [--sync]` | Crea en Keycloak los usuarios locales con su hash importado (Identity v3) y los vincula. Idempotente. `--dry-run` no escribe. `--sync` sobrescribe en Keycloak contraseña, correo y nombre con los locales (no vale en `oidc`) |
| `idp-migrate --verify` | Comprueba vínculo, usuario habilitado y contraseña de cada usuario activo; informa de quién tiene segundo factor. Salida 1 si hay huecos |
| `idp-migrate --report-local-gaps [--since <ISO 8601>]` | Cuentas que la base local no puede atender si se vuelve a `local` (sin hash local o con la contraseña cambiada en Keycloak después de `--since`) |
| `idp-admin recovery --apply\|--check\|--off` | Activa, comprueba o apaga la recuperación por correo en el realm. Se ejecuta con el servicio de compose `keycloak-recovery`, con un administrador de `master` y las `SMTP_*`. Salida 0, 1 (`--check` con diferencias), 2 o 64 |
| `idp-admin mfa-reset <userId>` | Borra los segundos factores de un usuario, revoca sus sesiones y cierra su SSO |
| `idp-admin revoke-all-sessions --yes` | Rota el sello de seguridad y revoca los refresh de **todos** los usuarios (sin `--yes`, no cambia nada y sale con 64) |
| `idp-admin local-password-reset <userId>` | Fija una contraseña local nueva (red de seguridad de la vuelta atrás; no toca Keycloak). La contraseña se lee de la entrada estándar, nunca por argumento; cumple la política (10 a 128), quita el bloqueo, revoca sesiones y no quita `IdpDisabledAt` |

Códigos de salida: 0 correcto; 1 queda trabajo manual; 2 fallo (Keycloak o base de datos) o configuración incompleta; 64 uso incorrecto. El procedimiento del corte, la vuelta atrás y `mfa-reset` están en
[../infra/PRODUCCION.md](../infra/PRODUCCION.md).

**Tema de Keycloak.** `web/idp-theme/` (Keycloakify): `npm run build:idp-theme` genera `cotorra-theme.jar` (necesita Java 21 y Maven; `infra/keycloak.Dockerfile` lo construye sin instalarlos en tu equipo). La CSP de `/idp` es propia (con `'unsafe-inline'` en scripts y estilos y `data:` en imágenes para el QR) y vive en `infra/Caddyfile`.

## Registro

El registro está cerrado: se necesita un código de invitación. Solo el primer usuario de una instalación vacía puede registrarse sin código.
