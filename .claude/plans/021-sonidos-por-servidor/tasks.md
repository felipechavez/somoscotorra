# Panel de sonidos por servidor: tareas

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [plan.md](plan.md)

Estado: en curso (26 de 28), a 31-12-2026. Quedan T-20 y T-21, en ese orden. El incremento 6 (T-22 a T-25, elegir el tramo al añadir un sonido) lo pidió el usuario el 30-12-2026 y está hecho. El 7 (T-26, borde que se rellena mientras suena) lo pidió el 31-12-2026 y está hecho. El 8 (T-27, el archivo entero en el selector de tramo) lo pidió el mismo día y está hecho. El 9 (T-28, quien pulsa se ve como al hablar) lo pidió también el 31-12-2026, está hecho y sustituye la decisión de no mostrar quién pulsa. T-20 está empezada por el usuario, sin resultados anotados todavía. El usuario confirmó el 29-12-2026 las preguntas abiertas de [intent.md](intent.md) («con tus recomendaciones»): sonidos permitidos en canales cifrados con aviso, icono emoji, 24 sonidos por servidor, 5 pulsaciones cada 10 s por persona y 10 por canal (configurables), sin mostrar quién pulsa (cambiado el 31-12-2026 con el incremento 9: ahora se ve en la lista de la sala), y el resto de decisiones por defecto.

<!-- tablero: en-curso -->

Una casilla se marca solo cuando su «Hecho cuando» está comprobado. Las rutas de la API son relativas a `api/src/SomosCotorra.Api/`, las de sus pruebas, a `api/tests/SomosCotorra.Api.Tests/`, y las de la web, a `web/`. En la API, los números entre paréntesis son las categorías de [pruebas-api](../../skills/pruebas-api/SKILL.md). Verificación común de la web: `npm run build`, `npm run lint` y `npm test`. Los commits los ejecuta el usuario, en Conventional Commits y sin atribución a IA.

## 1. Biblioteca de sonidos en la API

- [x] **T-01** Poner la rama al día y comprobar el punto de partida.
  - Requisitos: RNF-04, RNF-05.
  - Archivos: ninguno. El usuario trae `origin/main` a la rama.
  - Dependencias: ninguna.
  - Pruebas unitarias: las existentes, sin cambios.
  - Pruebas e2e: No aplica, todavía no hay cambios.
  - Hecho cuando: la migración `IdpPasswordChangedAt` está en la rama, `dotnet test api/SomosCotorra.slnx` pasa y, tras `npm ci` en `web/`, pasa la verificación común.
- [x] **T-02** Validar el camino de audio en un navegador, sin código del producto.
  - Requisitos: RNF-01, RF-08, RF-11.
  - Archivos: ninguno versionado. Si algo falla, [plan.md](plan.md).
  - Dependencias: ninguna; necesita Docker en marcha.
  - Pruebas unitarias: No aplica, es una comprobación en navegador.
  - Pruebas e2e: No aplica todavía; la versión automática es de T-15.
  - Hecho cuando: con un WAV ficticio subido como adjunto, cuya URL ya es prefirmada y de descarga forzada, hay evidencia de cada punto: (a) en local, `fetch` a MinIO desde el origen de la web responde 200 con `Access-Control-Allow-Origin`; (b) lo mismo con la pila de producción local y su CSP, sin `securitypolicyviolation`; (c) `decodeAudioData` decodifica y suena; (d) un `<audio>` a la misma URL sí queda bloqueado; (e) si `AudioContext.setSinkId` existe en Chromium. Si fallan (a), (b) o (c), se para y se cambia el plan antes de T-07.
  - Resultado (29-12-2026): los cinco puntos comprobados en el Chromium de Playwright sin ventana, con contenedores desechables. (a) y (b): 200 con `Access-Control-Allow-Origin`, y en (b) con la CSP literal del `Caddyfile` sin violaciones; (c): decodifica y el `AnalyserNode` mide señal; (d): `<audio>` bloqueado por `media-src`; (e): `AudioContext.setSinkId` existe. El plan no cambia.
- [x] **T-03** Modelo, opciones y migración `ServerSounds`.
  - Requisitos: RF-01.
  - Archivos: `Sounds/ServerSound.cs` (nuevo), `Data/SomosCotorraDbContext.cs`, `Data/Migrations/`, `Common/Options.cs`, `Program.cs`.
  - Dependencias: T-01.
  - Pruebas unitarias: `SoundTests.cs`: borrar el servidor borra sus filas (1); borrar la cuenta del autor conserva el sonido (3).
  - Pruebas e2e: No aplica, sin funcionalidad visible.
  - Hecho cuando: la migración solo crea la tabla con sus índices y claves, y se aplica al arrancar sobre una base con las migraciones anteriores.
- [x] **T-04** Validador del WAV.
  - Requisitos: RF-04.
  - Archivos: `Sounds/SoundAudio.cs` (nuevo), `SoundAudioTests.cs` y `Support/TestSounds.cs` (nuevos).
  - Dependencias: ninguna.
  - Pruebas unitarias: WAV válido y su duración (1); cada campo de la cabecera alterado (2); exactamente 5 s, una muestra más, una sola muestra, sin datos y bytes impares (3); entrada vacía, truncada en cada tramo de la cabecera y tamaños declarados enormes, sin excepción ni desbordamiento (4); MP3, OGG, estéreo, 44 100 Hz, 8 y 24 bits, coma flotante, bloques añadidos y tamaño declarado falso (5). La 6 no aplica: es una función pura.
  - Pruebas e2e: No aplica, función interna.
  - Hecho cuando: se cumplen todos los criterios de RF-04.
- [x] **T-05** Listar y añadir, con cuota y `SoundsChanged`.
  - Requisitos: RF-02, RF-03, RF-05, RNF-02, RNF-05.
  - Archivos: `Sounds/SoundEndpoints.cs` (nuevo), `Account/AvatarEndpoints.cs` (`ReadBodyAsync` pasa a `internal`), `Realtime/RealtimeEvents.cs`, `Program.cs`, `SoundTests.cs`, `EndpointMapTests.cs`.
  - Dependencias: T-03, T-04.
  - Pruebas unitarias: alta por Admin y propietario, lista y objeto en S3 (1); nombre, emoji y audio no válidos (2); nombre de 32 y 33 caracteres, emoji compuesto y nulo, 24 sonidos y dos altas simultáneas con 23 (3); fallo de S3 y de la base de datos sin restos, JSON y base64 mal formados, y 413 (4); sin sesión, ajeno y miembro sin rol (5); `SoundsChanged` llega a los miembros y no al ajeno, límite `uploads` y logs sin nombre (6).
  - Pruebas e2e: No aplica todavía, sin interfaz; lo cubre T-18.
  - Hecho cuando: se cumplen RF-02, RF-03 y RF-05, y el inventario de endpoints pasa con las filas nuevas.
- [x] **T-06** Borrar un sonido y encolar los del servidor borrado.
  - Requisitos: RF-06, RF-07.
  - Archivos: `Sounds/SoundEndpoints.cs`, `Servers/ServerEndpoints.cs`, `SoundTests.cs`, `EndpointMapTests.cs`.
  - Dependencias: T-05.
  - Pruebas unitarias: borrado y limpieza del objeto (1); hueco libre tras borrar con la cuota llena (2); borrar dos veces, y servidor con adjuntos y sonidos a la vez (3); S3 caído durante la limpieza, que se reintenta (4); miembro sin rol, ajeno y sonido de otro servidor (5); clave encolada, `SoundsChanged` y subida en curso al borrar el servidor, con un interceptor que la pausa (6).
  - Pruebas e2e: No aplica todavía, sin interfaz; lo cubre T-18.
  - Hecho cuando: se cumplen RF-06 y RF-07, y las pruebas de borrado de servidores siguen verdes.
- [x] **T-07** Descargar el audio y cerrar el incremento.
  - Requisitos: RF-08, RNF-02.
  - Archivos: `Sounds/SoundEndpoints.cs`, `SoundTests.cs`, `EndpointMapTests.cs`.
  - Dependencias: T-02, T-05.
  - Pruebas unitarias: la URL devuelve los mismos bytes (1); caduca a los 5 minutos configurados (2); un sonido recién borrado da 404 (3); un ID mal formado da 404 (4); ajeno, expulsado, vetado y sonido de otro servidor (5); la URL fuerza la descarga con tipo genérico (6).
  - Pruebas e2e: No aplica todavía; lo cubre T-15.
  - Hecho cuando: se cumple RF-08, pasan las pruebas de la API y `supervisor` aprueba el incremento 1.
  - Resultado (29-12-2026): `supervisor` aprobó el incremento 1. Después se corrigieron sus cuatro observaciones, que `supervisor` revisó y aprobó el 29-12-2026: (1) interbloqueo entre borrar un sonido y borrar el servidor (el borrado del sonido bloquea primero la fila del servidor); (2) la prueba de las dos altas simultáneas es determinista; (3) un alta rechazada retira el objeto de S3 con la transacción ya cerrada; (4) se comprueba que el 409 por cuota no deja objetos nuevos. Esa revisión incluyó además: (5) la prueba de la URL de descarga admite `X-Amz-Expires` de 301 (`X-Amz-Date` va en segundos enteros y el SDK redondea la duración hacia arriba); no cambia el código de producción.

## 2. Reproducir desde la API

- [x] **T-08** Envío a una lista de usuarios y límites de reproducción.
  - Requisitos: RF-09, RF-10.
  - Archivos: `Realtime/RealtimeNotifier.cs`, `Voice/VoiceState.cs`, `Common/Options.cs`, `Program.cs`, `SoundPlayTests.cs` (nuevo).
  - Dependencias: T-03.
  - Pruebas unitarias: el evento llega a las conexiones indicadas, varias por usuario (1); el límite del canal corta en el máximo y se recupera (2); lista vacía y usuario sin conexiones (3); un fallo al enviar se registra solo con IDs y no lanza (4); quien no está en la lista no lo recibe (5); la clave de Redis siempre tiene caducidad (6).
  - Pruebas e2e: No aplica, piezas internas.
  - Hecho cuando: las pruebas pasan y las de `HubTests` y `VoiceStateTests` siguen verdes.
  - Resultado (29-12-2026): comprobado con la suite completa de la API (1184 de 1184, con `HubTests` y `VoiceStateTests`). Las pruebas del límite del canal fallan al mutar en una copia el contador (no atómico, en memoria o sin reponer la caducidad).
- [x] **T-09** Endpoint `play` y evento `SoundPlayed`.
  - Requisitos: RF-09, RF-10, RF-13.
  - Archivos: `Sounds/SoundEndpoints.cs`, `Realtime/RealtimeEvents.cs`, `SoundPlayTests.cs`, `EndpointMapTests.cs`.
  - Dependencias: T-05, T-08.
  - Pruebas unitarias: dos participantes lo reciben, incluido quien pulsa (1); fuera del canal, ensordecido y silencio de servidor (2); silencio propio, canal cifrado, dos pestañas y usuario en otro canal del servidor (3); sonido borrado e ID mal formado (4); ajeno, expulsado que sigue en Redis, vetado, sonido de otro servidor y miembro que no está en la llamada (5); límites por usuario y por canal, y que un rechazo no gasta el del canal (6).
  - Pruebas e2e: No aplica todavía, sin interfaz; lo cubre T-15.
  - Hecho cuando: se cumplen RF-09 y RF-10.
  - Resultado (29-12-2026): `SoundPlayTests.cs` (28 pruebas, con las de T-08) y el inventario de endpoints (64 filas) pasan. Las mutaciones que quitan el filtro de miembros, los rechazos por ensordecido o silencio, los dos límites o el orden del límite del canal hacen fallar alguna prueba.
- [x] **T-10** Documentar el contrato de la API y cerrar el incremento.
  - Requisitos: RNF-05.
  - Archivos: `docs/referencia.md` (apartado nuevo tras «Moderación (API)»); con la ampliación, `infra/docker-compose.yml`, `infra/docker-compose.prod.yml`, `infra/.env.example`, `infra/env.prod.example`, `infra/PRODUCCION.md` y `Program.cs` (validación al arrancar).
  - Dependencias: T-07, T-09.
  - Pruebas unitarias: la validación al arrancar de la cuota y de los límites (`SoundPlayTests.cs:497-510`); pasa toda la suite de la API.
  - Pruebas e2e: No aplica, es documentación.
  - Hecho cuando: están los cinco endpoints, los dos eventos, los límites y las variables, y `supervisor` aprueba el incremento 2.
  - Nota (29-12-2026): los compose de `infra/` no pasaban `Sounds__*` a la API. **Cambio respecto al plan, aprobado por el usuario el 29-12-2026** («sí, empieza el incremento 2 y añade las variables»): los dos compose y los `.env` de ejemplo pasan la cuota y los límites por persona y por canal (cantidad y ventana) como variables opcionales; sin definir o vacías, 24, 5 y 10 cada 10 s; un valor que no sea un entero positivo impide que la API arranque.
  - Resultado (29-12-2026): `supervisor` aprobó el incremento 2 y la ampliación de `infra/`, sin hallazgos que bloqueen. Comprobado: apartado «Sonidos (API)» en `docs/referencia.md` y nota en `infra/PRODUCCION.md`; `docker compose config` de los dos archivos sin variables, con ellas vacías y con otros valores; API 1184 de 1184 y gateway 171 de 171.

## 3. Oír y pulsar en la web

- [x] **T-11** Tipos, cliente de la API, eventos y preferencias.
  - Requisitos: RF-02, RF-08, RF-09, RF-12.
  - Archivos: `src/api/types.ts`, `src/api/client.ts`, `src/realtime/events.ts`, `src/voice/soundboard/settings.ts` y su prueba (nuevos).
  - Dependencias: T-10. Antes, el usuario trae `main` con 019, 020 y 022 si ya están fusionadas.
  - Pruebas unitarias: valores por defecto, límites del volumen, valores guardados no válidos, persistencia, aviso a los suscritos y `localStorage` bloqueado.
  - Pruebas e2e: No aplica, sin interfaz.
  - Hecho cuando: pasa la verificación común y los dos eventos están en `HUB_EVENT_NAMES`.
  - Resultado (30-12-2026): `npm run build`, `npm run lint` y `npm test` pasan (937 de 937) y `SoundsChanged` y `SoundPlayed` están en `HUB_EVENT_NAMES`.
- [x] **T-12** Reproductor.
  - Requisitos: RF-11, RF-12, RNF-01, RNF-06.
  - Archivos: `src/voice/soundboard/player.ts` y su prueba (nuevos).
  - Dependencias: T-02, T-11.
  - Pruebas unitarias: con dobles de Web Audio y de `fetch`: caché, descarga compartida, más de 3 s, máximo de 4, volumen en vivo, cortar todo, URL no válida, fallo de red y de decodificación, audio suspendido, con y sin `setSinkId`, y cierre sin restos.
  - Pruebas e2e: se cubre en T-15.
  - Hecho cuando: se cumplen los criterios de RF-11 que dependen del reproductor y ningún fallo se propaga.
  - Resultado (30-12-2026): `player.test.ts` pasa. El audio suspendido, que T-02 no probó, se comprobó en el Chromium de Playwright exigiendo gesto (`--autoplay-policy=document-user-activation-required`, script temporal, no versionado): sin gesto no suena, no encola nada ni lanza; tras un clic y `resume`, suena.
- [x] **T-13** Conectar el reproductor con la llamada.
  - Requisitos: RF-11, RF-12, RF-13.
  - Archivos: `src/voice/soundboard/useSoundPlayback.ts` y su prueba (nuevos), `src/voice/VoicePanel.tsx`, `VoicePanel.test.tsx`.
  - Dependencias: T-12.
  - Pruebas unitarias: solo el canal de la llamada, ensordecer corta en el acto, apagar corta y no descarga, cambio de canal, salida, cambio de altavoz y que ensordecerse durante la descarga impide que suene.
  - Pruebas e2e: se cubre en T-15.
  - Hecho cuando: RF-13 se cumple al oír, sin cambios en `VoiceContext.tsx`, `controller.ts` ni `sounds.ts`.
  - Resultado (30-12-2026): `useSoundPlayback.test.tsx` y la e2e pasan. Al quitar en una copia las condiciones o los cortes de ensordecido, apagado y canal, falla al menos una prueba de Vitest en cada caso.
- [x] **T-14** Botón de la barra y panel.
  - Requisitos: RF-13, RF-14, RF-17, RNF-02, RNF-03.
  - Archivos: `src/voice/soundboard/Soundboard.tsx` y su prueba (nuevos), `src/voice/VoicePanel.tsx`, `src/components/icons.tsx`, `src/styles.css`.
  - Dependencias: T-13.
  - Pruebas unitarias: lista, vacío para administrador y para miembro, carga y error, cada motivo de bloqueo, 403, 409 y 429 dentro del panel, aviso de cifrado, recarga con `SoundsChanged`, cierre por cada vía, vuelta del foco y nombres accesibles.
  - Pruebas e2e: se cubre en T-15.
  - Hecho cuando: se cumplen RF-14 y RF-17, y la barra mide lo que pide RNF-03.
  - Resultado (30-12-2026): `Soundboard.test.tsx` y la e2e pasan. Barra medida en el navegador (ancho útil / líneas / botón): 272 px, 230 / 1 / 32 px sin candado y 29 px con él; 13rem, 182 / 1 / 24 px sin candado y 2 líneas con él; a 360 px de ventana, 274 / 1.
- [x] **T-15** E2e de reproducción y cierre del incremento.
  - Requisitos: RF-09, RF-11, RF-12, RF-13, RF-14, RF-17, RNF-01, RNF-03.
  - Archivos: `e2e/sonidos.spec.ts` (nuevo), `e2e/support.ts` (crear un sonido por la API).
  - Dependencias: T-14.
  - Pruebas unitarias: No aplica, la tarea es de e2e.
  - Pruebas e2e: los seis escenarios del incremento 3 de [plan.md](plan.md), incluido el de la CSP impuesta.
  - Hecho cuando: pasan los escenarios nuevos y los de `voz.spec.ts`, `e2ee.spec.ts` y `moderacion.spec.ts`, salvo fallos que ya existieran y se nombren, y `supervisor` aprueba el incremento 3.
  - Resultado (30-12-2026): `supervisor` aprobó el incremento 3, sin hallazgos que bloqueen. `sonidos.spec.ts` (8 casos) pasa 40 de 40 con `--repeat-each=5`; con `voz`, `e2ee` y `moderacion`, 36 pasan y 1 falla: «el indicador de quién habla» (`voz.spec.ts:276`), que ya fallaba antes de tocar `web/`.

## 4. Añadir y borrar en la web

- [x] **T-16** Preparar el audio en el navegador.
  - Requisitos: RF-04, RF-16, RNF-02, RNF-04.
  - Archivos: `src/voice/soundboard/wav.ts`, `prepareSound.ts` y sus pruebas (nuevos).
  - Dependencias: T-04, T-11.
  - Pruebas unitarias: cabecera byte a byte igual a la que exige la API, muestras fuera de rango, base64 de un archivo grande, recorte a 240 000 muestras, archivo corto sin relleno, fundido solo si se recorta, más de 10 MB, vacío y no decodificable, sin peticiones en esos casos.
  - Pruebas e2e: se cubre en T-18, con un archivo real.
  - Hecho cuando: se cumple RF-16.
  - Resultado (30-12-2026): `wav.test.ts` y `prepareSound.test.ts` pasan, y la e2e lo comprueba contra la API real con WAV (estéreo a 44 100 Hz y mono a 22 050 Hz), MP3 y Opus. Las mutaciones que quitan el recorte o el límite de 10 MB hacen fallar una prueba cada una. Límite conocido: los 10 MB acotan lo que se lee, no lo que ocupa al decodificar (medido en Chromium: un MP3 de 10 MB a 32 kbps, 44 minutos, lleva el renderizador a unos 1,15 GB durante 3 s).
- [x] **T-17** Diálogo de alta y borrado.
  - Requisitos: RF-15, RNF-02, RNF-03.
  - Archivos: `src/voice/soundboard/AddSoundDialog.tsx` y su prueba (nuevos), `Soundboard.tsx`, `src/api/client.ts`, `src/styles.css`.
  - Dependencias: T-14, T-16. Usa `TrashIcon` y `icon-only` del plan 019.
  - Pruebas unitarias: visibilidad por rol y al cambiar el rol, nombre propuesto, emoji opcional, errores por campo sin perder lo escrito, 409 y 429, cuota llena, confirmación al quitar, y vuelta al panel al terminar y al cancelar.
  - Pruebas e2e: se cubre en T-18.
  - Hecho cuando: se cumple RF-15.
  - Resultado (30-12-2026): `AddSoundDialog.test.tsx` y `Soundboard.test.tsx` pasan (`npm run build`, `npm run lint` y `npm test`, 990 de 990). Las mutaciones que muestran la gestión sin rol o permiten el doble envío hacen fallar alguna prueba.
- [x] **T-18** E2e de gestión y cierre del incremento.
  - Requisitos: RF-03, RF-06, RF-15, RF-16.
  - Archivos: `e2e/sonidos.spec.ts`.
  - Dependencias: T-15, T-17.
  - Pruebas unitarias: No aplica, la tarea es de e2e.
  - Pruebas e2e: los dos escenarios del incremento 4 de [plan.md](plan.md).
  - Hecho cuando: pasa `sonidos.spec.ts` entero y `supervisor` aprueba el incremento 4.
  - Resultado (30-12-2026): `supervisor` aprobó el código del incremento 4 en su segunda revisión. `npm run build`, `npm run lint` y `npm test` pasan (1016 de 1016). E2e sobre el código actual (compose `cotorra-021`, modo local): `sonidos.spec.ts` 13 de 13 (una pasada, sin `--repeat-each`); con `voz`, `e2ee` y `moderacion`, 41 de 42. El fallo es el ya conocido «el indicador de quién habla» (`voz.spec.ts:261`, aserción en la línea 276).
  - Correcciones de la revisión (30-12-2026): el diálogo se puede cerrar mientras sube y el estado de la subida vive en `VoicePanel` (`useUploads.ts`), así que se conserva al pasar de la barra lateral a Inicio o Ajustes; archivo e icono se desactivan durante la subida; el foco no se pierde si desaparece su control.
  - Decisión (30-12-2026): si una subida falla con el panel cerrado, no se avisa al abrirlo. `supervisor` recomienda dejarlo así y no contradice [specs.md](specs.md).

## 5. Documentación

- [x] **T-19** Documentación.
  - Requisitos: RNF-05.
  - Archivos: `docs/referencia.md` (cliente web), `infra/PRODUCCION.md` (qué usa `connect-src`), `AGENTS.md` (estado).
  - Dependencias: T-18.
  - Pruebas unitarias: No aplica, es documentación.
  - Pruebas e2e: No aplica, es documentación.
  - Hecho cuando: la documentación coincide con lo implementado, incluidos los límites conocidos, y `node .githooks/scan-leaks.mjs --all` sale limpio.
  - Resultado (30-12-2026): `docs/referencia.md`, `infra/PRODUCCION.md`, `AGENTS.md` y la tabla de riesgos de [plan.md](plan.md) actualizados y contrastados con el código. `node .githooks/scan-leaks.mjs --all` sale limpio.
  - Límite conocido, documentado (29-12-2026, incremento 2): si LiveKit falla durante un cambio de canal y el usuario consta en dos canales, `play` puede usar el anterior, como `PUT voice/me`. `supervisor` lo reprodujo y no exige corregirlo.
  - Límite conocido, documentado (30-12-2026, incremento 4): memoria al decodificar. Los 10 MB acotan la entrada, no lo que ocupa decodificada. Pico del renderizador medido en Chromium (unos 150 MB en vacío): WAV estéreo de 10 MB (1 min), 213 MB; MP3 de 10 MB a 128 kbps (10,9 min), 661 MB; MP3 de 10 MB a 32 kbps (43,9 min), 1150 MB durante 3 s; MP3 de 2,5 MB a 8 kbps (43,7 min), 1127 MB. Sin medir: 10 MB a 8 kbps serían unas 2,9 h y unos 4 GB. Consecuencia: la pestaña o la app pueden cerrarse y sacar al administrador de la llamada. `supervisor` recomienda no mitigarlo ahora.
  - Sospecha de `supervisor` sin reproducir (30-12-2026): si tras una reconexión falla la recarga de servidores (`web/src/pages/AppLayout.tsx:66` con la comprobación del rol en `web/src/voice/soundboard/Soundboard.tsx`), podría salir «Ya no eres administrador» sin ser cierto.

## 6. Elegir el tramo al añadir

La numeración sigue tras T-21 para no renumerar, pero estas tareas van antes que T-20 y T-21. Diseño en el apartado 6 de [plan.md](plan.md).

- Respuesta del usuario (30-12-2026): aprobó el diseño («Sí, empieza»). A la pregunta sobre limitar la elección a los 10 primeros minutos del archivo respondió «que sigan los 5 segundos»: confirma el máximo de 5 s del tramo, pero no se pronuncia sobre los 10 minutos. D-23 queda como decisión por defecto, no como aprobada expresamente.

- [x] **T-22** Abrir el archivo, reglas del tramo y corte.
  - Requisitos: RF-04, RF-16, RF-18, RNF-04, RNF-07.
  - Archivos: `src/voice/soundboard/prepareSound.ts` y su prueba, `src/voice/soundboard/clip.ts` y su prueba (nuevos), `AddSoundDialog.tsx`, `AddSoundDialog.test.tsx` y `src/voice/VoicePanel.test.tsx` (usan `prepareSound`).
  - Dependencias: T-18.
  - Pruebas unitarias: sin tocar el tramo, el WAV de un archivo de más de 5 s y el de uno corto son idénticos byte a byte a los de antes; fundido solo en los extremos que no coinciden con los del archivo, también si el archivo se limitó a 10 minutos; mono y copia nueva aunque ya fuera mono; límite de 10 minutos; tramo inicial; mínimo y máximo; los extremos se detienen o se siguen según RF-18; mover entero y mover zona en los bordes; último paso parcial; archivo de 0,1 s o menos; ningún tramo pasa de 240 000 muestras; más de 10 MB, vacío y no decodificable siguen rechazándose.
  - Pruebas e2e: se cubre en T-25.
  - Hecho cuando: pasa la verificación común y el diálogo sigue subiendo el tramo inicial, ahora generado al enviar.
  - Resultado (30-12-2026): `clip.test.ts`, `prepareSound.test.ts` (compara byte a byte con una copia de la preparación anterior) y la verificación común pasan.
- [x] **T-23** Escuchar unas muestras en local.
  - Requisitos: RF-19, RNF-01, RNF-06.
  - Archivos: `src/voice/soundboard/player.ts`, `src/voice/soundboard/useSoundPlayback.ts` y sus pruebas.
  - Dependencias: T-22.
  - Pruebas unitarias: volumen y altavoz de los sonidos, sin `fetch`; una sola escucha a la vez; no corta los 4 de la llamada ni ellos la cortan; `stopPreview`, `stop`, `close` y ensordecerse la cortan; detener mientras arranca impide que suene; suena con los sonidos apagados y no ensordecido; aviso al terminar; audio suspendido y sin Web Audio devuelven que no pudo sonar, sin lanzar.
  - Pruebas e2e: se cubre en T-25.
  - Hecho cuando: se cumplen los criterios de RF-19 que dependen del reproductor y las pruebas previas de `player.test.ts` siguen verdes sin cambiarlas.
  - Resultado (30-12-2026): pasan `player.test.ts` (sin cambiar las pruebas previas) y `useSoundPlayback.test.tsx`. La escucha usa el contexto de Web Audio de la llamada, que se cierra al salir; al cerrar el diálogo se desconecta su nodo.
- [x] **T-24** Selector de tramo en el diálogo.
  - Requisitos: RF-15, RF-18, RF-19, RNF-02, RNF-03, RNF-07.
  - Archivos: `src/voice/soundboard/ClipSelector.tsx` y su prueba (nuevos), `AddSoundDialog.tsx`, `Soundboard.tsx`, `src/voice/VoicePanel.tsx`, sus pruebas y `src/styles.css`.
  - Dependencias: T-22, T-23.
  - Pruebas unitarias: controles con nombre y valor en segundos, y su ausencia cuando no aplican (0,1 s o menos; «Zona del archivo» hasta 15 s); arrastre, toque fuera y `pointercancel`; mover el tramo no codifica ni cambia la región viva; lo que se escucha son las muestras que se envían; la escucha se corta al cambiar el tramo o el archivo, enviar y cerrar; ensordecido, volumen a 0 y navegador que no puede sonar; todo desactivado durante la subida, con el foco conservado; el tramo se conserva tras un error de la API y vuelve al inicial con otro archivo; solo cuenta el último archivo elegido.
  - Pruebas e2e: se cubre en T-25.
  - Hecho cuando: se cumplen RF-15, RF-18 y RF-19, y el diálogo a 360 px se ha visto en el navegador.
  - Resultado (30-12-2026): `ClipSelector.test.tsx` y las pruebas del diálogo pasan; el diálogo a 360 y 1280 px se ha visto en capturas del Chromium de Playwright. Verificación común: build, lint y 1085 de 1085.
- [x] **T-25** E2e, memoria, documentación y cierre del incremento.
  - Requisitos: RF-15, RF-16, RF-18, RF-19, RNF-01, RNF-02, RNF-03, RNF-05, RNF-07.
  - Archivos: `e2e/sonidos.spec.ts`, `docs/referencia.md` («Añadir», «Preparación del audio», el límite de memoria, «Audio del sistema» y «Comprobado y sin comprobar»).
  - Dependencias: T-24.
  - Pruebas unitarias: No aplica, la tarea es de e2e y documentación.
  - Pruebas e2e: los cuatro escenarios del incremento 6 de [plan.md](plan.md); en los que ya existen, solo cambia el texto de estado (`sonidos.spec.ts:531`). La escucha se hace una vez con la CSP del incremento 3 impuesta, sin violaciones.
  - Hecho cuando: pasan `sonidos.spec.ts` entero, la verificación común y `node .githooks/scan-leaks.mjs --all`; la memoria está medida en Chromium con los archivos de T-19 (pico, diálogo abierto y tras cerrarlo) y documentada; `docs/referencia.md` coincide con lo implementado; y `supervisor` aprueba el incremento 6.
  - Resultado (30-12-2026): `supervisor` aprobó el incremento 6, sin hallazgos que bloqueen, y ejecutó también `npm test` y `sonidos.spec.ts` (17 de 17). `sonidos.spec.ts` 17 de 17 (y los cinco casos nuevos o ampliados, 20 de 20 con `--repeat-each=4`); `voz`, `e2ee` y `moderacion`, 28 de 29, con el fallo ya conocido «el indicador de quién habla» (`voz.spec.ts:261`). Memoria medida y documentada en `docs/referencia.md`, con MP3 sintéticos mono y muestreo cada 0,1 a 0,3 s. En 18 mutaciones de Vitest sobre una copia, todas se detectan (una tras corregir la prueba); las e2e no se han mutado. El arrastre táctil se prueba con eventos emulados: falta el móvil real (T-20).
  - Sospecha sin medir (30-12-2026): al elegir un segundo archivo mientras el primero se decodifica, los dos picos de memoria podrían sumarse.

## 7. Borde que se rellena mientras suena

Va antes que T-20 y T-21. Diseño en el apartado 7 de [plan.md](plan.md).

- [x] **T-26** Rellenar el borde del botón mientras suena.
  - Requisitos: RF-20, RNF-01, RNF-03, RNF-04, RNF-05.
  - Archivos: `src/voice/soundboard/player.ts`, `src/voice/soundboard/useSoundPlayback.ts`, `src/voice/VoicePanel.tsx`, `src/voice/soundboard/Soundboard.tsx`, las pruebas de los cuatro, `src/styles.css`, `e2e/sonidos.spec.ts` y `docs/referencia.md`.
  - Dependencias: T-25.
  - Pruebas unitarias:
    - Reproductor: avisa al empezar, con el sonido y la duración del audio, y no antes de que arranque; al terminar; al cortar con `stop` y `close`; con el quinto sonido, quita solo el más antiguo; al repetir, publica la última y el final de la anterior no la quita; no avisa si no llega a sonar, si `source.start()` falla ni con la escucha del alta; un error de quien escucha no impide que suene.
    - `useSoundPlayback`: la fuente es la misma al cambiar de canal y queda vacía al ensordecerse, apagar los sonidos, cambiar de canal o salir.
    - Panel: el borde aparece solo en el botón que suena y desaparece al terminar; repetir lo reinicia; al abrir a mitad parte de lo transcurrido; mover el volumen, pasar a «Quitar» o recargar la lista no lo reinicia ni lo desplaza; dos sonidos a la vez, dos bordes; el nombre del botón no cambia y el borde es `aria-hidden`.
  - Pruebas e2e: el escenario del incremento 7 de [plan.md](plan.md), leyendo la animación con `getAnimations()`: duración igual a la del sonido, reinicio y avance al abrir a mitad. Un sonido corto pierde el borde solo. Con movimiento reducido emulado, borde sin animación mientras suena.
  - Documentación: en «Panel de sonidos (cliente web)» de `docs/referencia.md`, añadir: «**Qué está sonando:** mientras un sonido suena en este equipo, lo haya pulsado quien lo haya pulsado, el borde de su botón se rellena en el sentido de las agujas del reloj y se completa al terminar el audio. Empieza cuando el audio arranca, no al pulsar; si se repite, vuelve a empezar, y si se corta, desaparece. Con movimiento reducido se ve completo y fijo. Es decorativo para los lectores de pantalla y no dice quién ha pulsado.». En «Comprobado y sin comprobar», que el borde solo se ha visto en Chromium.
  - Hecho cuando: se cumple RF-20; el borde se ha visto en capturas de Chromium con la animación parada al 25, 50 y 75 % (sentido, inicio arriba en el centro y esquinas), con el foco de teclado y en modo «Quitar»; las pruebas previas pasan sin cambiar lo que comprueban; pasan la verificación común, `sonidos.spec.ts` entero y `node .githooks/scan-leaks.mjs --all`; y `supervisor` aprueba el incremento 7.
  - Resultado (31-12-2026): `supervisor` lo aprobó, con 1105 pruebas de web y `sonidos.spec.ts` 18 de 18, y con el `dist` servido con la CSP de producción (sin pasar por Caddy) sin ninguna violación. Solo visto en Chromium.

## 8. El archivo entero en el selector de tramo

Va después de T-26 y antes de T-20 y T-21. Diseño en el apartado 8 de [plan.md](plan.md).

- [x] **T-27** Mostrar el archivo entero y ajustar el inicio con precisión.
  - Requisitos: RF-18, RNF-03, RNF-04, RNF-05, RNF-07.
  - Archivos: `src/voice/soundboard/clip.ts`, `src/voice/soundboard/ClipSelector.tsx`, sus pruebas, `AddSoundDialog.test.tsx` y `prepareSound.test.ts` (usan la zona o la forma de `Clip`), `src/styles.css`, `e2e/sonidos.spec.ts` y `docs/referencia.md`.
  - Dependencias: T-26.
  - Pruebas unitarias:
    - Desaparecen las de la zona en `clip.test.ts` y `ClipSelector.test.tsx`. La de «más de 10 minutos» de `AddSoundDialog.test.tsx` conserva el aviso y deja de buscar «Zona del archivo».
    - Reglas: «Inicio» recorre el archivo entero y conserva la duración; cerca del final la acorta y al volver la recupera; «Duración» se detiene en 0,1 s, 5 s y el final del archivo; un archivo de menos de 5 s se recorta por los dos lados; último paso parcial; ningún tramo pasa de 240 000 muestras ni se sale del archivo.
    - Controles: nombre y valor en segundos; los cuatro botones mueven lo que dicen, se detienen en los bordes y cortan la escucha; nada de esto con 0,1 s o menos; todo desactivado durante la subida.
    - Onda: se dibuja una vez por archivo y no al mover el tramo; un toque junto a un tramo estrecho lo lleva allí, uno sobre él no, y el clic tras arrastrar no cuenta.
    - Sin tocar el tramo, el WAV sigue siendo idéntico byte a byte: esas pruebas no cambian lo que comprueban.
  - Pruebas e2e: los tres escenarios del incremento 8 de [plan.md](plan.md). El de 40,52 s sustituye al de «Zona del archivo». El de 4 minutos usa un WAV mono de 8 000 Hz generado en la prueba (3,8 MB). Los del incremento 6 que usan «Fin» pasan a «Duración» sin perder lo que comprueban.
  - Documentación: en `docs/referencia.md`, «Elegir el tramo» (archivo entero, «Inicio» con sus botones, «Duración» y los 10 minutos), y quitar la zona de 15 s y «Fin» donde aparezcan. Las cifras de memoria siguen valiendo: la copia que se guarda no cambia.
  - Hecho cuando: se cumple RF-18; el diálogo se ha visto en capturas de Chromium a 360 y 1280 px con archivos de 3 s, 4 minutos y 10 minutos, con el tramo al principio, en medio y al final; consta lo que tarda en dibujarse la onda de 10 minutos; pasan la verificación común, `sonidos.spec.ts` entero y `node .githooks/scan-leaks.mjs --all`; y `supervisor` aprueba el incremento 8.
  - Resultado (31-12-2026): `supervisor` lo aprobó, con 1112 pruebas de web, `sonidos.spec.ts` 19 de 19 y `voz.spec.ts:261` intermitente; con el `dist` servido con la CSP de producción (sin pasar por Caddy), cero violaciones, y lo escuchado coincidió con lo subido. Después se retocaron, a partir de la revisión, el umbral de arrastre con el dedo, una frase de la documentación, una prueba y el nombre de los botones. Solo visto en Chromium.

## 9. Quien pulsa se ve como al hablar

Va después de T-27 y antes de T-20 y T-21. Diseño en el apartado 9 de [plan.md](plan.md). Es una sola tarea: el cambio de la API es un campo, y no se ve nada sin la web.

- [x] **T-28** Mostrar en la sala quién ha pulsado el sonido que suena.
  - Requisitos: RF-09, RF-21, RNF-02, RNF-03, RNF-04, RNF-05.
  - Archivos:
    - API: `Realtime/RealtimeEvents.cs` (con su comentario), `Sounds/SoundEndpoints.cs` y `SoundPlayTests.cs`.
    - Web: `src/realtime/events.ts` (`userId` opcional), `src/voice/soundboard/playback.ts`, `player.ts`, `useSoundPlayback.ts` y `Soundboard.tsx`, `src/voice/VoiceParticipants.tsx`, `src/pages/ServerView.tsx`, sus pruebas y `e2e/sonidos.spec.ts`.
    - `docs/referencia.md`.
  - Dependencias: T-27.
  - Pruebas unitarias:
    - API: todos los del canal reciben el ID de quien pulsa, y el evento lleva solo los cuatro campos (1; la prueba que comprobaba que no dice quién pasa a comprobar esto); con silencio propio y en un canal cifrado, igual (2); dos personas con el mismo sonido, cada evento con el suyo, y quien pulsa con dos pestañas lo recibe en las dos (3); con Redis caído, 500 sin evento (4, ya existe); un `userId` ajeno en el cuerpo o en la URL no cambia el del evento, y quien no está en el canal no lo recibe (5); el envío dirigido conserva los datos (6). Los logs siguen sin nombres ni correos.
    - Reproductor y fuente: cada reproducción lleva su `userId`; dos personas con el mismo sonido constan las dos; con el quinto sonido o un corte se quita la que toca; sin `userId`, suena igual; la fuente queda vacía al ensordecerse, apagar los sonidos, cambiar de canal o salir.
    - Panel: el borde sigue a la última reproducción de cada sonido. Las pruebas de T-26 sobre qué publica el reproductor se adaptan sin perder ese caso.
    - Fila: efecto con la persona silenciada, y el icono de silencio sigue; el texto y el de lectores de pantalla de D-38, también si habla a la vez; `data-speaking` no cambia; no hay región viva; en otra sala, o en quien no ha pulsado, nada.
  - Pruebas e2e: el escenario del incremento 9 de [plan.md](plan.md). Quien pulsa va silenciado: el micrófono falso pita y, si no, marcaría la fila por su cuenta. «Silenciar» sigue activado durante el sonido.
  - Documentación, en `docs/referencia.md`: `SoundPlayed` lleva `userId` y dice quién ha pulsado; en «Canales cifrados», que el servidor sabe también quién; en «Qué está sonando», quitar que no se dice quién y explicar el efecto en la sala, que no abre el micrófono y que indica lo que suena en el equipo propio, no que los demás lo oigan.
  - Hecho cuando: se cumplen RF-09 y RF-21; la fila se ha visto en capturas de Chromium con la persona silenciada y sin silenciar; pasan `dotnet test api/SomosCotorra.slnx`, la verificación común, `sonidos.spec.ts` y `voz.spec.ts` (salvo el fallo ya conocido) y `node .githooks/scan-leaks.mjs --all`; ningún texto dice ya que no se sabe quién pulsa; y `supervisor` aprueba el incremento 9.
  - Resultado (31-12-2026): `supervisor` lo aprobó. `sonidos.spec.ts` 20 de 20 y `npm test` 1130 de 1130. `dotnet test`: 1357 de 1357 en la pasada del implementador; en la de `supervisor`, 2 fallos por tiempo agotado al conectar con PostgreSQL (`IdpReconciliationTests.Un_listado_vacio_no_deja_a_nadie_sin_sesion_y_avisa` y `VoiceTokenTests.Limita_las_peticiones_por_usuario`), cuyas clases pasan al repetirlas solas. `voz.spec.ts:261` falla 6 de 6 con este código y 6 de 6 con una copia de HEAD `31a4bd0`: no lo causan los incrementos 7 a 9; causa sin investigar. Un nombre largo se recorta con las barras y el icono de silencio a la vez; se deja así. Solo visto en Chromium.

## 10. Cierre

- [ ] **T-20** Comprobación manual.
  - Requisitos: RF-11, RF-13, RF-17, RF-18, RF-19, RF-20, RF-21, RNF-01, RNF-03, RNF-06.
  - Archivos: ninguno.
  - Dependencias: T-18, T-25, T-26, T-27, T-28.
  - Pruebas unitarias: No aplica, es manual.
  - Pruebas e2e: No aplica: hay que oírlo y usar navegadores que Playwright no cubre aquí.
  - Hecho cuando: consta el resultado de cada punto, o que no se probó: (a) la pila de producción local, añadir, oír y borrar sin violaciones de CSP; (b) dos personas en una llamada, con altavoces y sin auriculares, sin eco apreciable; (c) altavoz elegido distinto del predeterminado; (d) Firefox; (e) Safari; (f) app de escritorio; (g) compartir pantalla con audio del sistema mientras suena; (h) con una canción real entera a la vista, llevar el tramo a un punto concreto de la mitad con el ratón y los botones, escucharlo y añadirlo, y que en la llamada suene lo mismo; (i) lo mismo en un móvil, con el dedo.
  - Con el incremento 6 (30-12-2026): lo que ya se haya probado sin abrir «Añadir sonido» sigue valiendo. Añadir se repite con el diálogo nuevo en (a), (d), (e) y (f).
  - Con el incremento 7 (31-12-2026): lo ya probado sigue valiendo. En (a), (d), (e) y (f) se mira además que el borde del botón avanza con el sonido y desaparece al terminar. En (a) importa más: ninguna e2e impone el `style-src` de producción.
  - Con el incremento 8 (31-12-2026): lo ya probado sin abrir «Añadir sonido» sigue valiendo. Lo probado con la zona de 15 s se repite, porque los controles cambian.
  - Con el incremento 9 (31-12-2026): en (b) se mira además que las dos personas ven el efecto en quien pulsa, también silenciado, y que nadie oye su micrófono.
  - A vigilar (30-12-2026, incremento 3), en (d) y (e): en Safari y quizá Firefox, un `AudioContext` creado al llegar el evento, sin gesto, podría quedar suspendido; «Activar audio» solo aparece si LiveKit marca `audioBlocked`, así que quien solo escucha podría no oír nada ni saber por qué.
  - A comprobar además: con un lector de pantalla, que se anuncian los motivos de bloqueo del panel, y que «Inicio» y «Duración» dicen su valor en segundos sin repetir avisos.
- [ ] **T-21** Revisión final.
  - Requisitos: todos.
  - Archivos: [tasks.md](tasks.md).
  - Dependencias: T-19, T-20, T-25, T-26, T-27, T-28.
  - Pruebas unitarias: todas las de la API y de la web.
  - Pruebas e2e: la suite completa, con los fallos previos identificados.
  - Hecho cuando: `supervisor` aprueba el conjunto y el estado y el marcador reflejan lo comprobado.

## Trazabilidad requisito a tareas

| Requisito | Tareas |
|---|---|
| RF-01 Modelo y migración | T-03, T-21 |
| RF-02 Listar | T-05, T-11, T-21 |
| RF-03 Añadir | T-05, T-18, T-21 |
| RF-04 Validación del audio | T-04, T-16, T-22, T-21 |
| RF-05 Cuota | T-05, T-21 |
| RF-06 Borrar un sonido | T-06, T-18, T-21 |
| RF-07 Borrar el servidor | T-06, T-21 |
| RF-08 Descargar | T-02, T-07, T-11, T-21 |
| RF-09 Reproducir | T-08, T-09, T-11, T-15, T-28, T-21 |
| RF-10 Límites de frecuencia | T-08, T-09, T-21 |
| RF-11 Reproducción en el cliente | T-02, T-12, T-13, T-15, T-20, T-21 |
| RF-12 Volumen e interruptor | T-11, T-12, T-13, T-15, T-21 |
| RF-13 Ensordecer y silencios | T-09, T-13, T-14, T-15, T-20, T-21 |
| RF-14 Panel | T-14, T-15, T-21 |
| RF-15 Añadir y borrar en la web | T-17, T-18, T-24, T-25, T-21 |
| RF-16 Preparación del audio | T-16, T-18, T-22, T-25, T-21 |
| RF-17 Canales cifrados | T-14, T-15, T-20, T-21 |
| RF-18 Elegir el tramo | T-22, T-24, T-25, T-27, T-20, T-21 |
| RF-19 Escuchar antes de añadir | T-23, T-24, T-25, T-20, T-21 |
| RF-20 Borde mientras suena | T-26, T-28, T-20, T-21 |
| RF-21 Efecto en quien pulsa | T-28, T-20, T-21 |
| RNF-01 CSP y CORS | T-02, T-12, T-15, T-23, T-25, T-26, T-20, T-21 |
| RNF-02 Seguridad y privacidad | T-05, T-07, T-14, T-16, T-17, T-24, T-25, T-28, T-21 |
| RNF-03 Accesibilidad y diseño | T-14, T-15, T-17, T-24, T-25, T-26, T-27, T-28, T-20, T-21 |
| RNF-04 Sin dependencias nuevas | T-01, T-16, T-22, T-26, T-27, T-28, T-21 |
| RNF-05 Pruebas y documentación | T-01, T-05, T-10, T-19, T-25, T-26, T-27, T-28, T-21 |
| RNF-06 Navegadores y escritorio | T-12, T-23, T-20, T-21 |
| RNF-07 Memoria del diálogo de alta | T-22, T-24, T-25, T-27, T-21 |
