# Panel de sonidos por servidor: especificaciones

Documentos relacionados: [intent.md](intent.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

Las rutas de la API son relativas a `api/src/SomosCotorra.Api/` y las de la web, a `web/`, salvo que se indique otra cosa. `{S}` es `/api/servers/{serverId}`. Todos los endpoints nuevos exigen sesión (401 sin ella) y responden 404 a quien no es miembro, como el resto. Los errores usan ProblemDetails. D-NN remite a las decisiones por defecto de [intent.md](intent.md).

## Requisitos funcionales

### RF-01 Modelo y migración

Tabla `ServerSounds`: `Id` (UUID v7), `ServerId`, `Name` (máx. 32), `Emoji` (opcional, máx. 32), `DurationMs`, `CreatedById` y `CreatedAt`. Se borra en cascada con el servidor; `CreatedById` usa `Restrict`, porque las cuentas se anonimizan y su fila no se borra. La clave del objeto es `sounds/{serverId:N}/{soundId:N}` y se calcula, no se guarda.

**Criterios de aceptación**

- La migración solo crea la tabla `ServerSounds` con sus índices y claves foráneas.
- Dado un sonido, cuando su autor borra su cuenta, entonces el sonido sigue en el servidor.
- Ninguna respuesta incluye la clave del objeto, `createdById` ni `createdAt`.

### RF-02 Listar los sonidos

`GET {S}/sounds`, para cualquier miembro. Devuelve `{sounds: [{id, name, emoji, durationMs}], max}`, por orden de creación.

**Criterios de aceptación**

- Dado un servidor nuevo, entonces `sounds` está vacío y `max` vale 24.
- Dado un miembro sin rol de administrador, entonces recibe la lista con 200.
- Dado un usuario ajeno al servidor, entonces recibe 404.

### RF-03 Añadir un sonido

`POST {S}/sounds` con `{name, emoji, audio}`, donde `audio` es el WAV en base64.

| Caso | Respuesta |
|---|---|
| Correcto | 201 con `{id, name, emoji, durationMs}` |
| Nombre vacío, de más de 32 caracteres o con caracteres de control | 400 en `errors.name` |
| `emoji` que no es un único símbolo visible de hasta 32 unidades UTF-16 | 400 en `errors.emoji` |
| `audio` ausente, que no es base64 o que incumple RF-04 | 400 en `errors.audio` |
| JSON mal formado | 400 |
| Miembro sin rol de administrador | 403 |
| Cuota llena (RF-05) | 409 |
| Cuerpo mayor que el máximo | 413 |
| Más de 10 subidas por minuto (política `uploads`) | 429 |

Tras guardar se difunde `SoundsChanged` `{serverId}` a los miembros del servidor.

**Criterios de aceptación**

- Dado un Admin o el propietario y un WAV válido, entonces 201, el objeto existe en S3 con los mismos bytes y el sonido sale en la lista.
- Dado `emoji` nulo o ausente, entonces 201 y `emoji` es `null`.
- Dado un fallo de la base de datos después de subir a S3, entonces el objeto se retira y no queda fila.
- Dado un fallo de S3, entonces no queda fila y la respuesta no revela detalles internos.
- Dado un miembro conectado, cuando se añade un sonido, entonces recibe `SoundsChanged`; un usuario ajeno, no.

### RF-04 Validación del audio en la API

Solo se admite WAV PCM de 16 bits, mono, a 48 000 Hz, con la cabecera de 44 bytes seguida de los datos y nada más. La duración se calcula con el número de bytes de datos (96 bytes por milisegundo), no con lo que diga el cliente.

**Criterios de aceptación**

- Dado un WAV de exactamente 5 s (480 044 bytes), entonces se acepta y `durationMs` es 5000.
- Dado un WAV con una muestra más, entonces 400.
- Dada una cabecera que declara menos datos de los que hay, o más, entonces 400: no se puede ocultar duración.
- Se rechazan con 400: MP3, OGG, estéreo, 44 100 Hz, 8 o 24 bits, coma flotante, sin datos, número impar de bytes, truncado y con bloques adicionales.

### RF-05 Cuota por servidor

Cada servidor tiene como máximo `Sounds:MaxPerServer` sonidos (24).

**Criterios de aceptación**

- Dado un servidor con 24 sonidos, cuando se añade otro, entonces 409 y no queda ningún objeto nuevo en S3.
- Dado un servidor con 23, cuando llegan dos altas a la vez, entonces una responde 201 y la otra 409.
- Dado un servidor lleno, cuando se borra un sonido, entonces se puede añadir otro.

### RF-06 Borrar un sonido

`DELETE {S}/sounds/{soundId}`, solo Admin o propietario. Responde 204, encola el objeto para borrarlo en la misma transacción y difunde `SoundsChanged`.

**Criterios de aceptación**

- Dado un Admin, entonces 204, el sonido deja de salir en la lista y la limpieza borra el objeto de S3.
- Dado un miembro sin rol de administrador, entonces 403 y el sonido sigue.
- Dado un sonido inexistente o de otro servidor, entonces 404.

### RF-07 Borrar el servidor

Al borrar un servidor se encolan también los objetos de todos sus sonidos.

**Criterios de aceptación**

- Dado un servidor con sonidos, cuando se borra y pasa la limpieza, entonces no queda ninguno de sus objetos en S3.
- Dada una subida en curso mientras se borra el servidor, entonces no queda un objeto sin encolar.

### RF-08 Descargar el audio

`GET {S}/sounds/{soundId}/audio`, para cualquier miembro. Devuelve `{url, expiresAt}` con una URL prefirmada de 5 minutos que fuerza la descarga (`attachment`, tipo genérico).

**Criterios de aceptación**

- Dado un miembro, entonces la URL devuelve los mismos bytes que se subieron.
- Dado un usuario ajeno, expulsado o vetado, entonces 404.
- Dado un sonido borrado o de otro servidor, entonces 404.

### RF-09 Reproducir un sonido

`POST {S}/sounds/{soundId}/play`, sin cuerpo. La API averigua en qué canal de voz de ese servidor está el usuario (estado en Redis) y envía `SoundPlayed` `{serverId, channelId, soundId, userId}`; `userId` es quien pulsa (desde el incremento 9).

| Caso | Respuesta |
|---|---|
| Correcto | 204 |
| Ajeno al servidor, sonido inexistente o de otro servidor | 404 |
| No está en un canal de voz de este servidor | 409 |
| Está ensordecido | 409 |
| Tiene silencio de servidor | 403 |
| Supera un límite (RF-10) | 429 |

El evento llega solo a las conexiones de los participantes de ese canal que siguen siendo miembros, incluido quien pulsa.

**Criterios de aceptación**

- Dados dos usuarios en el mismo canal, cuando uno pulsa, entonces los dos reciben `SoundPlayed`.
- `userId` sale de la sesión: lo que envíe el cliente en el cuerpo o en la URL no lo cambia.
- Dado un miembro fuera del canal, o en otro canal, entonces no lo recibe.
- Dado un expulsado que todavía figura en el estado de voz, entonces ni lo recibe ni puede pulsar.
- Dado un usuario con silencio propio, entonces puede pulsar.

### RF-10 Límites de frecuencia

Por usuario, 5 reproducciones cada 10 s (política `sound-play`). Por canal, 10 cada 10 s, contadas en Redis entre todas las instancias. Las dos son configurables.

**Criterios de aceptación**

- Dado un usuario, cuando pulsa por sexta vez en 10 s, entonces 429 y no se emite el evento.
- Dados varios usuarios, cuando el canal pasa de 10 en 10 s, entonces 429 aunque nadie supere su límite.
- Dado un canal bloqueado, entonces otro canal no se ve afectado y a los 10 s vuelve a admitir.
- Una petición rechazada por otro motivo (404, 409 o 403) no gasta el límite del canal.

### RF-11 Reproducción en el cliente

Al recibir `SoundPlayed`, el cliente descarga el sonido si no lo tiene, lo decodifica y lo reproduce por el altavoz elegido en la llamada, si el navegador lo permite.

**Criterios de aceptación**

- Solo suena si el evento es del canal de la llamada actual y la sesión está conectada.
- Dado un sonido ya descargado, cuando se repite, entonces no hay otra petición.
- Dadas dos pulsaciones seguidas de un sonido sin descargar, entonces se descarga una vez y suena dos.
- Dado un sonido que tarda más de 3 s en estar listo, entonces no suena esa vez y queda guardado.
- Como máximo suenan 4 a la vez; el quinto corta el más antiguo.
- Al salir de la llamada o cambiar de canal, todo se corta y la memoria se libera.
- Un fallo de descarga, de decodificación o de audio bloqueado no muestra error ni afecta a la llamada.

### RF-12 Volumen e interruptor

Preferencias locales en `localStorage`: `somoscotorra.voice.soundboard.enabled` y `somoscotorra.voice.soundboard.volume` (0 a 100).

**Criterios de aceptación**

- Sin preferencias guardadas, los sonidos están encendidos al 50 %.
- Mover el volumen afecta también a lo que ya suena, y solo a quien lo mueve.
- Apagar corta lo que suena; con los sonidos apagados no se descarga nada.
- Las preferencias sobreviven a una recarga. Un valor guardado no válido da el valor por defecto, y sin `localStorage` valen para esa sesión.

### RF-13 Ensordecer y silencios

| Estado | Oye | Puede pulsar | Quién lo impone |
|---|---|---|---|
| Ensordecido | No | No | Cliente al oír; cliente y API al pulsar |
| Silencio propio | Sí | Sí | |
| Silencio de moderador | Sí | No | Cliente y API |
| Solo escuchando (sin micrófono) | Sí | Sí | |
| Sonidos apagados | No | No | Cliente |

**Criterios de aceptación**

- Cuando el usuario se ensordece, entonces el sonido en curso se corta en el acto; al volver a oír no se reanuda.
- Cuando no se puede pulsar, los botones están deshabilitados y el panel dice por qué.

### RF-14 Panel «Sonidos»

Un botón «Sonidos» en la barra de la llamada abre un panel flotante con el interruptor, el volumen y la rejilla de botones (icono y nombre).

**Criterios de aceptación**

- El botón solo existe con la llamada activa y está deshabilitado mientras no esté conectada.
- Dado un servidor sin sonidos, entonces el panel lo dice; a un administrador le invita a añadir y a un miembro le explica quién puede hacerlo.
- El panel muestra los sonidos del servidor de la llamada, aunque se esté viendo otro servidor.
- Dado el panel abierto, cuando otro administrador añade o borra un sonido, entonces la rejilla se actualiza sin recargar.
- Se cierra con Escape, al pulsar fuera, con el propio botón y al terminar la llamada. Con Escape el foco vuelve al botón.
- Un 429, 403 o 409 al pulsar muestra el motivo dentro del panel.

### RF-15 Añadir y borrar desde la web

**Criterios de aceptación**

- Solo Admin y propietario ven «Añadir» y «Quitar». Si el rol cambia durante la llamada, los botones aparecen o desaparecen.
- «Añadir» pide archivo, nombre (propuesto a partir del archivo, sin extensión y recortado a 32) y un emoji opcional.
- Con la cuota llena, «Añadir» está deshabilitado y explica el máximo.
- Tras elegir un archivo válido aparece la sección del tramo (RF-18), con «Escuchar» (RF-19).
- Los errores de la API salen junto a su campo o en el diálogo, y no se pierden ni lo escrito ni el tramo elegido.
- Mientras sube, el tramo y «Escuchar» están desactivados, como el archivo y el icono. La sección no desaparece ni cambia de alto, y el foco no se pierde.
- «Quitar» pide confirmación con el nombre del sonido.
- Al terminar o cancelar se vuelve al panel.

### RF-16 Preparación del audio en el navegador

El cliente admite cualquier archivo que el navegador sepa decodificar, de hasta 10 MB, y produce el WAV de RF-04 con el tramo elegido (RF-18).

**Criterios de aceptación**

- Dado un archivo de más de 5 s, cuando no se toca el tramo, entonces se suben sus 5 primeros segundos con un fundido final de 10 ms: los mismos bytes que antes de existir el selector.
- Dado uno más corto, cuando no se toca el tramo, entonces conserva su duración, sin relleno ni fundidos.
- Dado un tramo que no empieza al principio del archivo, entonces lleva un fundido inicial de 10 ms; si no termina al final del archivo, uno final. Un extremo que coincide con el del archivo no se funde.
- El WAV se genera al enviar, no al mover el tramo.
- Dado un archivo estéreo o a otra frecuencia, entonces sale mono a 48 000 Hz.
- Dado un archivo de más de 10 MB, vacío o que no se puede decodificar, entonces se explica el motivo y no se hace ninguna petición.

### RF-17 Canales cifrados

Los sonidos funcionan en los canales con cifrado de extremo a extremo.

**Criterios de aceptación**

- Dado un canal cifrado, entonces el panel avisa: «Los sonidos no van cifrados: el servidor sabe cuál se pulsa y cuándo».
- El cifrado de la voz y de la pantalla no cambia, y la contraseña del canal no interviene.
- Dado un canal normal, entonces no hay aviso.

### RF-18 Elegir el tramo

Bajo el archivo, una sección con la forma de onda del archivo entero, el tramo resaltado, los controles «Inicio» y «Duración» y el resumen del tramo elegido.

Cambiado el 31-12-2026 (incremento 8, T-27). Antes se veía una zona de 15 s que se movía con «Zona del archivo», y los controles eran «Inicio» y «Fin».

**Criterios de aceptación**

- Al elegir un archivo, el tramo son sus 5 primeros segundos, o el archivo entero si dura menos.
- El tramo dura entre 0,1 y 5 s y se ajusta en pasos de 0,05 s. Puede llegar al final exacto del archivo; ahí el último paso puede ser más corto y el tramo durar hasta 0,05 s menos de esos límites. La duración que se muestra es la real.
- Dado un archivo de menos de 5 s, entonces también se puede recortar por los dos lados.
- Dado un archivo de 0,1 s o menos, entonces se usa entero y no hay controles de tramo.
- «Inicio» recorre el archivo entero y conserva la duración. Dado un inicio con menos audio por delante que la duración elegida, entonces el tramo acaba donde acaba el archivo; al volver atrás recupera la duración elegida.
- «Duración» va de 0,1 a 5 s sin mover el inicio y se detiene en el final del archivo.
- «Inicio» tiene además los botones «−1 s», «−0,05 s», «+0,05 s» y «+1 s». Con ellos se llega a cualquier paso sin teclado, dure lo que dure el archivo.
- Dada la forma de onda, cuando se arrastra el tramo con ratón o dedo, entonces se mueve entero sin cambiar de duración y se detiene en los bordes. Un toque fuera del tramo que se ve lo centra allí.
- Dado un archivo de 10 minutos a 360 px de ancho, entonces el tramo se ve (4 px como mínimo, centrados en su sitio) y se puede agarrar con el dedo en una franja de 44 px, sin que el diálogo se desplace en horizontal.
- Dure lo que dure el archivo, se ve entero y no hay zonas ni ampliación.
- Dado un archivo de más de 10 minutos, entonces solo se ven y se eligen los 10 primeros, y el diálogo lo dice.
- Al elegir otro archivo, el tramo vuelve al inicial.

### RF-19 Escuchar el tramo antes de añadir

«Escuchar» reproduce solo el tramo elegido, solo para quien lo añade. Mientras suena, el botón dice «Detener».

**Criterios de aceptación**

- Suenan las mismas muestras que se subirían, con sus fundidos.
- No hay ninguna petición a la API, no se publica nada en la llamada y los demás participantes no lo oyen.
- Se oye con el volumen de los sonidos y por el altavoz de la llamada. Con el volumen a 0, la sección lo dice.
- Con los sonidos apagados se puede escuchar igualmente.
- Dado un usuario ensordecido, entonces «Escuchar» está deshabilitado y se dice por qué; si se ensordece mientras suena, se corta en el acto.
- Se corta al pulsar «Detener», cambiar el tramo o el archivo, enviar, cerrar el diálogo o terminar la llamada. No se reanuda solo.
- Al terminar el tramo, el botón vuelve a «Escuchar» y conserva el foco.
- No cuenta entre los 4 sonidos simultáneos de RF-11: ni corta los de la llamada ni ellos lo cortan.
- Si el navegador no puede reproducirlo, se explica y se puede añadir igual.

### RF-20 Borde que se rellena mientras suena

En el panel, el borde del botón de cada sonido que está sonando en este equipo se rellena en el sentido de las agujas del reloj, desde el centro del lado de arriba, y se completa cuando termina el audio.

**Criterios de aceptación**

- Dado un sonido pulsado por cualquiera del canal, cuando empieza a sonar aquí, entonces su borde empieza a rellenarse y tarda lo que dura el audio; al terminar desaparece.
- Dado un sonido que no llega a sonar (descarga lenta o fallida, audio bloqueado, ensordecido, sonidos apagados o pulsación rechazada), entonces no hay borde.
- Dado un sonido que se corta (ensordecerse, apagar los sonidos, salir, cambiar de canal o el quinto simultáneo), entonces su borde desaparece en el acto. Los de los demás sonidos siguen.
- Dado un sonido que aún suena, cuando se repite, entonces el borde empieza de nuevo y el final de la vez anterior no lo borra.
- Dado un sonido empezado, cuando se abre el panel, entonces el borde aparece por donde va el audio.
- Mover el volumen, pasar a «Quitar» o recargar la lista no reinicia ni desplaza el relleno.
- La escucha del alta (RF-19) no rellena ningún borde.
- El borde sigue las esquinas redondeadas, no cambia el tamaño ni la posición de nada y se distingue del anillo de foco y del borde rojo de «Quitar».
- Con movimiento reducido, el borde se ve completo y fijo mientras suena.
- El nombre accesible, el foco y las regiones vivas no cambian: para lectores de pantalla el borde no existe.

### RF-21 Quien pulsa se ve como al hablar

En la lista de participantes de la sala, la fila de quien ha pulsado un sonido muestra el efecto de quien habla (anillo en el avatar y barras) mientras el sonido suena en este equipo.

**Criterios de aceptación**

- Dadas dos personas en la sala, cuando una pulsa, entonces las dos ven el efecto en la fila de quien pulsó y en ninguna otra. Empieza y acaba con el sonido.
- Dado un sonido que no llega a sonar o que se corta en este equipo, entonces no hay efecto o desaparece en el acto, solo en este equipo.
- Dada una persona silenciada, cuando pulsa, entonces se ve el efecto y también el icono de silencio. Silenciarse o ensordecerse a mitad no lo quita a los demás; quien se ensordece deja de verlo.
- Dados dos sonidos de la misma persona, entonces el efecto dura hasta que acaba el último.
- Dadas dos personas que pulsan el mismo sonido, entonces se ven las dos.
- El micrófono, el silencio y lo que se publica en LiveKit no cambian.
- La fila dice «Reproduciendo un sonido» a los lectores de pantalla, sin región viva. Si además habla, dice las dos cosas.
- El texto visible de la fila dice «sonando» en lugar de «hablando» o «conectado»; «silenciado», «ensordecido» y «en directo» mandan.
- Dado un evento sin `userId` (API anterior), entonces el sonido suena y no hay efecto ni error.

## Requisitos no funcionales

### RNF-01 CSP y CORS

El audio llega con `fetch` a una URL prefirmada de S3 y se reproduce con Web Audio. No se usa `<audio>` con S3, `blob:` ni `data:`.

**Criterios de aceptación**

- Con la CSP de `infra/Caddyfile`, oír, añadir y borrar un sonido no produce ninguna `securitypolicyviolation`.
- El Caddyfile no cambia. Si T-02 demuestra que hace falta, se para y se revisa el plan.
- Una e2e impone las directivas `default-src` y `connect-src`, porque Vite no envía CSP.

### RNF-02 Seguridad y privacidad

**Criterios de aceptación**

- Permisos, duración, cuota y límites se comprueban en la API.
- Los logs no contienen nombres de sonidos, emojis ni URL prefirmadas: solo IDs.
- El nombre del sonido no aparece en ninguna URL.
- El nombre y el emoji se pintan siempre como texto.
- El archivo original no sale del navegador: solo el WAV del tramo elegido, sin sus metadatos. Tampoco sale en qué parte del archivo estaba.

### RNF-03 Accesibilidad y diseño

**Criterios de aceptación**

- Cada botón tiene nombre accesible: «Reproducir «nombre»» o «Quitar «nombre»». El emoji es decorativo.
- Todo se maneja con teclado y el foco no se pierde al cerrar.
- En el selector de tramo, todo lo que se hace arrastrando se puede hacer con los controles de rango. Cada uno tiene nombre y anuncia su valor en segundos (minutos y segundos a partir de 1 minuto). La forma de onda es decorativa para los lectores de pantalla.
- Mover el tramo no dispara avisos en regiones vivas: lo anuncia el propio control.
- A 360 px de ancho, el selector cabe sin desplazamiento horizontal y el diálogo se puede recorrer con el dedo también empezando sobre la forma de onda. Con puntero táctil, los controles de rango y los botones de «Inicio» miden al menos 44 px de alto.
- El panel cabe entero en la ventana a 360, 800 y 1280 px.
- La fila de la barra cabe en una línea con la barra lateral de 272 px, con candado y sin él, y con la de 13rem sin candado. En la de 13rem con candado puede ocupar dos líneas, sin tapar nada.

### RNF-04 Sin dependencias nuevas

**Criterios de aceptación**

- `package.json`, `package-lock.json` y los `.csproj` no cambian.

### RNF-05 Pruebas y documentación

**Criterios de aceptación**

- El código de la API lleva las seis categorías de [pruebas-api](../../skills/pruebas-api/SKILL.md).
- `EndpointMapTests` incluye los cinco endpoints nuevos con su límite.
- `docs/referencia.md` describe el contrato y el cliente; `infra/PRODUCCION.md`, el uso de `connect-src`.

### RNF-06 Navegadores y escritorio

**Criterios de aceptación**

- Funciona en Chromium y en la app de escritorio sin tocar `desktop/`.
- Donde no se pueda elegir la salida de Web Audio, suena por el altavoz del sistema, sin error.
- Firefox, Safari y la app de escritorio se comprueban a mano (T-20). Lo que no se pruebe se dice.

### RNF-07 Memoria del diálogo de alta

Decodificar sigue ocupando lo que ocupe el archivo entero (límite conocido, T-19). Esto acota lo que se conserva después.

**Criterios de aceptación**

- Tras decodificar se conserva solo una copia en mono de 10 minutos como máximo. El audio decodificado completo y los bytes leídos se sueltan.
- Al elegir otro archivo se suelta la copia anterior antes de decodificar el nuevo; al cerrar el diálogo no queda ninguna.
- Mover el tramo no copia ni recorre el audio: la forma de onda se dibuja una vez por archivo.
- El pico al decodificar y lo que queda con el diálogo abierto y después de cerrarlo se miden con archivos como los de T-19 y se documentan.
