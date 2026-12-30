# Panel de sonidos por servidor: tareas

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [plan.md](plan.md)

Estado: en curso (19 de 21), a 30-12-2026. El usuario confirmó el 29-12-2026 las preguntas abiertas de [intent.md](intent.md) («con tus recomendaciones»): sonidos permitidos en canales cifrados con aviso, icono emoji, 24 sonidos por servidor, 5 pulsaciones cada 10 s por persona y 10 por canal (configurables), sin mostrar quién pulsa, y el resto de decisiones por defecto.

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

## 5. Documentación y cierre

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
- [ ] **T-20** Comprobación manual.
  - Requisitos: RF-11, RF-13, RF-17, RNF-01, RNF-06.
  - Archivos: ninguno.
  - Dependencias: T-18.
  - Pruebas unitarias: No aplica, es manual.
  - Pruebas e2e: No aplica: hay que oírlo y usar navegadores que Playwright no cubre aquí.
  - Hecho cuando: consta el resultado de cada punto, o que no se probó: (a) la pila de producción local, añadir, oír y borrar sin violaciones de CSP; (b) dos personas en una llamada, con altavoces y sin auriculares, sin eco apreciable; (c) altavoz elegido distinto del predeterminado; (d) Firefox; (e) Safari; (f) app de escritorio; (g) compartir pantalla con audio del sistema mientras suena.
  - A vigilar (30-12-2026, incremento 3), en (d) y (e): en Safari y quizá Firefox, un `AudioContext` creado al llegar el evento, sin gesto, podría quedar suspendido; «Activar audio» solo aparece si LiveKit marca `audioBlocked`, así que quien solo escucha podría no oír nada ni saber por qué.
  - A comprobar además: con un lector de pantalla, que se anuncian los motivos de bloqueo del panel.
- [ ] **T-21** Revisión final.
  - Requisitos: todos.
  - Archivos: [tasks.md](tasks.md).
  - Dependencias: T-19, T-20.
  - Pruebas unitarias: todas las de la API y de la web.
  - Pruebas e2e: la suite completa, con los fallos previos identificados.
  - Hecho cuando: `supervisor` aprueba el conjunto y el estado y el marcador reflejan lo comprobado.

## Trazabilidad requisito a tareas

| Requisito | Tareas |
|---|---|
| RF-01 Modelo y migración | T-03, T-21 |
| RF-02 Listar | T-05, T-11, T-21 |
| RF-03 Añadir | T-05, T-18, T-21 |
| RF-04 Validación del audio | T-04, T-16, T-21 |
| RF-05 Cuota | T-05, T-21 |
| RF-06 Borrar un sonido | T-06, T-18, T-21 |
| RF-07 Borrar el servidor | T-06, T-21 |
| RF-08 Descargar | T-02, T-07, T-11, T-21 |
| RF-09 Reproducir | T-08, T-09, T-11, T-15, T-21 |
| RF-10 Límites de frecuencia | T-08, T-09, T-21 |
| RF-11 Reproducción en el cliente | T-02, T-12, T-13, T-15, T-20, T-21 |
| RF-12 Volumen e interruptor | T-11, T-12, T-13, T-15, T-21 |
| RF-13 Ensordecer y silencios | T-09, T-13, T-14, T-15, T-20, T-21 |
| RF-14 Panel | T-14, T-15, T-21 |
| RF-15 Añadir y borrar en la web | T-17, T-18, T-21 |
| RF-16 Preparación del audio | T-16, T-18, T-21 |
| RF-17 Canales cifrados | T-14, T-15, T-20, T-21 |
| RNF-01 CSP y CORS | T-02, T-12, T-15, T-20, T-21 |
| RNF-02 Seguridad y privacidad | T-05, T-07, T-14, T-16, T-17, T-21 |
| RNF-03 Accesibilidad y diseño | T-14, T-15, T-17, T-21 |
| RNF-04 Sin dependencias nuevas | T-01, T-16, T-21 |
| RNF-05 Pruebas y documentación | T-01, T-05, T-10, T-19, T-21 |
| RNF-06 Navegadores y escritorio | T-12, T-20, T-21 |
