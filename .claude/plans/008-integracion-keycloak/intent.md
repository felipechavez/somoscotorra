# Integración de Keycloak: intención

Documentos relacionados: [specs.md](specs.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

## Contexto

Esta documentación (intención, requisitos, diseño técnico y tareas) guía una implementación posterior. Escribir estos cuatro documentos no implementa nada. La carpeta se llama `008-integracion-keycloak` (correlativo siguiente a `007-requisitos-de-contrasena`) y va en ASCII. Las líneas citadas son las del commit `08dd995` (rama `feature/strict-password-policy`, con el sprint 007 ya hecho).

Peticiones originales del usuario, en orden:

> «quiero integrar keycloak, que implicancias conlleva en el estado actual hacerlo?»

> «usando keycloakify para hacer la opcion B, y asi no perder la politifica de contraseñas e indiicador de fortaleza?»

> «sí, encarga el plan SDD al planificador; si hay usuarios reales en produccion.»

> «puedes agregar al plan un rediseño del login que se encuentra en la carpeta design de la raiz»

El diseño está en `design/Cotorra Login UI redesign/` (sin versionar). Es material de referencia, no código a copiar:

- `Cotorra Login.dc.html`: prototipo de la pantalla de entrada.
- `support.js`: el entorno de ejecución de la herramienta de diseño, que carga React desde `unpkg.com`.
- `assets/cotorra-logo.png`: logo de 48×48 px y 2,8 KB.
- `uploads/pasted-1797213974337-0.png`: captura del login **actual** en producción, como referencia del «antes».
- `.thumbnail`: miniatura WebP de 640×395.

Entre la primera y la segunda petición, la sesión principal explicó dos opciones. La **opción B** es la que eligió el usuario: Keycloak solo autentica y la API conserva su propia sesión. La tercera petición confirma que **hay usuarios reales en producción**, así que la migración de cuentas no puede perder ninguna ni dejar a nadie sin poder entrar.

## Problema

- La autenticación es propia de la API: ASP.NET Identity con contraseñas en `AspNetUsers`, un JWT HS256 de 15 min y un refresh opaco en una cookie HttpOnly (`api/src/SomosCotorra.Api/Auth/TokenService.cs:25-45`, `api/src/SomosCotorra.Api/Auth/AuthEndpoints.cs:21-22` y `:177-183`). `plan-arquitectura-y-fases.md:37` lo recoge como decisión de la Fase 1.
- El usuario quiere delegar la autenticación en Keycloak sin perder la experiencia del sprint 007: repetir la contraseña, botón de ojo, barra de fortaleza y lista de requisitos (`web/src/components/PasswordField.tsx`, `web/src/components/passwordPolicy.ts`).
- Hay cuentas reales cuyas contraseñas solo existen como hash de Identity v3 (PBKDF2). No hay envío de correo (SMTP) ni recuperación de contraseña, así que un restablecimiento masivo no tiene un canal automático.
- Casi todas las tablas tienen FK al `Guid` del usuario (`api/src/SomosCotorra.Api/Data/SomosCotorraDbContext.cs`), que además es el `sub` del JWT y la identidad en LiveKit: no puede cambiar.

## Objetivo

Keycloak autentica (inicio de sesión, registro y cambio de contraseña) con un tema hecho con Keycloakify que reutiliza los componentes de contraseña de la web. La API recibe el resultado por OIDC (código de autorización con PKCE) y abre **su** sesión de siempre. Las cuentas existentes se migran a Keycloak con su contraseña actual, se vinculan por `AspNetUserLogins` y conservan su `Guid`. La transición en producción es reversible y no deja a nadie fuera.

Keycloak exige además un segundo factor (MFA): app TOTP, passkeys (WebAuthn) y códigos de recuperación. La MFA es **obligatoria para todos** (decisión 13). La API solo abre sesión si Keycloak acredita que hubo segundo factor.

Además, todas las pantallas de acceso adoptan el diseño de `design/`: la entrada, el registro, la invitación, los errores de acceso y el cambio de contraseña, tanto las de la app como las del tema de Keycloak. Comparten un único componente de maquetación y conservan los campos de contraseña del sprint 007.

## Resultado esperado

- Keycloak desplegado en local y en producción en el mismo origen que la aplicación, bajo `/idp`, con su propia base de datos en el PostgreSQL existente, incluido en las copias de seguridad y con la consola de administración cerrada al exterior.
- Un realm `cotorra` con la política de contraseñas del sprint 007 y un tema de Keycloakify en español para el inicio de sesión, el registro y el cambio de contraseña, con el mismo campo de contraseña que la web.
- La API con tres modos de autenticación (`local`, `dual` y `oidc`) que se cambian por configuración sin recompilar. En `oidc`, la API inicia y completa el flujo OIDC, vincula o crea el perfil local (con invitación) y emite su sesión: JWT con `sst`, refresh en cookie, SignalR, LiveKit y límites por usuario sin cambios.
- Cierre de sesión, cierre de todas las sesiones, cambio de correo y borrado de cuenta coordinados con Keycloak. Las bajas y los bloqueos hechos en Keycloak se propagan a la API.
- Una herramienta idempotente que importa a Keycloak las cuentas existentes con su hash, las vincula, verifica que no falta ninguna y sirve de base para la transición y la reversión.
- Pantallas de acceso rediseñadas con dos columnas:
  - la del formulario, con logo, titular y pie;
  - un panel lima decorativo con una vista previa ficticia de una sala de voz y de un canal.
  Usan el componente `AuthLayout`, compartido por `web/src/pages/AuthPages.tsx` y por el tema. El rediseño se puede publicar antes que Keycloak, en modo `local`.
- MFA en el realm, con su parte en cada pieza:
  - realm: TOTP, passkeys como segundo factor y códigos de recuperación;
  - tema: pantallas de alta y de uso de cada factor;
  - API: verifica el nivel de autenticación (`acr`) en el callback;
  - app: sección «Seguridad» en la configuración de usuario para ver, añadir y quitar métodos;
  - restablecimiento por el administrador si se pierde el dispositivo.
  Las passkeys en la app de escritorio solo se ofrecen si una prueba manual lo confirma.
- La web adaptada al modo `oidc` (entrada, registro, invitación y configuración de usuario). Las suites de .NET, Vitest y Playwright en verde. La guía de producción cubre el corte y la vuelta atrás.

## Decisiones del usuario

1. **Integrar Keycloak con la opción B:** Keycloak solo autentica. La API hace el flujo OIDC (código + PKCE) y después abre su sesión actual. El JWT HS256, el refresh en cookie HttpOnly, el claim `sst`, SignalR, LiveKit y los límites por usuario no cambian.
2. **Tema con Keycloakify (React)** que conserva la experiencia del sprint 007 en el **registro** y en **`login-update-password`** (cambio de contraseña con `kc_action=UPDATE_PASSWORD`): repetir la contraseña, ojo, barra de fortaleza y lista de requisitos. **No se tematiza la consola de cuenta.** `PasswordField.tsx` y `passwordPolicy.ts` se reutilizan o comparten, **sin copiarlos**.
3. **La política la impone el realm:** mínimo 10 y máximo 128 caracteres, con mayúscula, minúscula, número y símbolo.
4. **Se conserva el `Guid` actual del usuario.** El vínculo con Keycloak va en `AspNetUserLogins`, que ya existe (`api/src/SomosCotorra.Api/Data/Migrations/20261205043913_InitialCreate.cs:76-94`).
5. **Hay usuarios reales en producción:** la migración no puede perder cuentas ni dejar usuarios fuera.
6. **Rediseño del login** a partir de `design/Cotorra Login UI redesign/`.
7. **Fuente del diseño:** Instrument Sans, **autoalojada**, sin Google Fonts ni CDN (sustituye la propuesta inicial de D-26). Más tarde el usuario aprobó instalarla como dependencia npm, `@fontsource-variable/instrument-sans` 5.3.1.
8. **Panel lateral animado**, respetando el movimiento reducido (D-25). Más tarde pidió «haz que parezca mas real pero sin perder las animaciones» y aceptó el resultado de `fa788d0` tal cual («esta bien como esta»).
9. **Titulares:** los propuestos en D-29.
10. **En `oidc`, `/login` muestra el botón «Entrar»** y no redirige sola a Keycloak (D-31).
11. **MFA dentro del alcance:** «incluyamos MFA, porque para mi la seguridad  es vital». Antes se le había explicado que serían app TOTP y códigos de recuperación.
12. **Passkeys (WebAuthn) también:** «si es posible incluir passkeys mejor». Ya sabía que no se conoce su comportamiento en la app de escritorio.

13. **Segundo factor obligatorio para todos:** sí (cierra A-08).
14. **Cerrar todas las sesiones el día del cambio**, para que nadie siga dentro sin MFA: sí (cierra A-09).
15. **Transición corta** entre el login antiguo y Keycloak, porque mientras exista el antiguo se puede entrar sin MFA: de acuerdo (cierra A-10). La duración es una propuesta del plan, en D-14.
16. **Passkeys como segundo factor ahora, e inicio solo con passkey más adelante:** de acuerdo (cierra A-11).

Respuestas literales del usuario a esas cuatro preguntas:
- «¿Segundo factor obligatorio para todos? => si»
- «¿Cerrar todas las sesiones el día del cambio, para que nadie siga dentro sin MFA? => Si»
- «¿Transición corta entre el login antiguo y Keycloak? Mientras el antiguo exista, se puede entrar sin MFA. => ok»
- «¿Passkeys como segundo factor ahora, y entrar solo con passkey más adelante? => me parece bien»

17. **Keycloak en `/idp`, escritorio antes de producción y orden de arranque:** «si». La pregunta fue: «¿Apruebas Keycloak en /idp, dejar la prueba del escritorio para antes de producción, y que empiece por T-54 (descargar la imagen de Keycloak y probarla en contenedores temporales locales) seguido del incremento 1?». Con eso:
    - se confirma D-01;
    - la puerta T-04 queda **aprobada con la condición de que T-54 salga bien**;
    - la prueba del escritorio (P8 y T-55) se hace antes de producción y no bloquea los incrementos 1 a 5;
    - se empieza por T-54 y sigue el incremento 1.

Respuesta literal del usuario a esas cuatro preguntas: «- Fuente del diseño / - Animado / - Las del plan / - Boton entrar». «¿La olvidaste?» y los enlaces legales quedan fuera, como proponía D-24, sin objeción del usuario.

**Aprobaciones posteriores:** el usuario aprobó implementar el incremento R, instalar `@fontsource-variable/instrument-sans` en `web/` y añadir `design/` a `.gitignore`. El resto de incrementos sigue pendiente de su aprobación.

## Decisiones por defecto

Propuestas por el plan; se cambian si no encajan. Las que el usuario debe confirmar se repiten en el informe del planificador como preguntas abiertas.

- **D-01 Mismo origen, bajo `/idp`.** Confirmada por el usuario (decisión 17). Con un subdominio, la versión publicada del escritorio abriría el inicio de sesión en el navegador del sistema (`desktop/src-tauri/src/origin.rs:126-128` compara por origen y `desktop/src-tauri/src/webview_policy.rs:19-27` saca fuera todo lo demás), y habría que publicar antes una versión nueva. La contrapartida es que la CSP de `/idp` es más laxa (Keycloakify inyecta un script en línea) en el mismo origen que la app. El riesgo y su mitigación están en RNF-02 de [specs.md](specs.md).
- **D-02 Keycloak pasa por el gateway.** El recorrido es Caddy → gateway → Keycloak, con una ruta `/idp` que solo deja pasar el realm `cotorra` y los recursos estáticos, el límite global por IP y uno propio para los envíos de formularios de inicio de sesión. Caddy no tiene limitador.
- **D-03 Las consolas de administración y de cuenta no se publican.** `/idp/admin` y `/idp/realms/master` dan 404 desde fuera, y la administración se hace por túnel SSH a `127.0.0.1:8090`. La consola de cuenta de Keycloak queda bloqueada: el perfil se gestiona en la app.
- **D-04 La política se expresa con `regexPattern` de semántica ASCII**, más `length(10)` y `maxLength(128)`, y no con `upperCase`, `lowerCase`, `digits` ni `specialChars`. Esas cuatro clasifican por Unicode: la «Ñ» es mayúscula para Keycloak y símbolo para la web y para Identity. Con ellas, el indicador marcaría «Fuerte» contraseñas que Keycloak rechaza, como una de 10 caracteres con mayúscula, minúscula, número y una «ñ» como único «símbolo». La expresión replica exactamente `passwordPolicy.ts:5-11` e Identity (`Program.cs:150-154`).
- **D-05 Registro abierto en el realm e invitación exigida en la API.** La invitación se valida (sin consumirla) al iniciar el flujo, viaja en el estado OIDC y se consume al crear el perfil local en el callback, con el mismo bloqueo consultivo y la misma excepción del primer usuario que hoy (`AuthEndpoints.cs:63-72`). Nunca se vincula una cuenta automáticamente por correo.
- **D-06 Nombre visible en el formulario de registro de Keycloak**, como atributo `displayName` del perfil de usuario declarativo, que llega a la API en un claim del id_token. Después de la primera entrada solo se edita en la app, como hoy.
- **D-07 Keycloak es el maestro del correo y de la contraseña.** La API guarda una copia del correo que se sincroniza en cada entrada. El cambio de correo desde la app lo hace la API con la Admin API de Keycloak.
- **D-08 «Reautenticación reciente» en lugar de «contraseña actual».** Cambiar el correo y borrar la cuenta exigen haber pasado por Keycloak con `max_age=0` en los últimos 5 minutos (claim `rat` del access token). En modo `local` y `dual` se sigue pidiendo la contraseña actual.
- **D-09 Cierre de sesión coordinado.** Al cerrar sesión se revoca la familia de refresh y además la sesión de Keycloak por su `sid`. Al cerrar todas las sesiones se cierran también todas las de Keycloak. Si Keycloak no responde, la API registra un aviso (solo IDs) y su propio cierre sigue siendo efectivo. La sesión SSO de Keycloak es corta (30 min de inactividad) para acotar ese caso.
- **D-10 Borrado de cuenta:** la anonimización local se mantiene y la baja en Keycloak se encola en una outbox con reintentos.
- **D-11 Propagación desde Keycloak** por reconciliación periódica (cada 5 min) con la Admin API. Un usuario deshabilitado o borrado en Keycloak pierde sus sesiones en la API. Las cuentas de Keycloak sin vínculo de más de 24 h solo se notifican (por ID) hasta que se active su borrado por configuración. La reconciliación no actúa si el listado de Keycloak llega vacío o le falta una proporción anómala de usuarios.
- **D-12 Tres modos (`Auth:Mode` = `local` | `dual` | `oidc`)**, por variable de entorno, con `local` por defecto. La web los consulta en `GET /api/auth/options`. En `dual` funcionan el login por contraseña y el flujo OIDC (este último sin anunciarse en la web, para verificar el corte).
- **D-13 Migración importando los hashes** de Identity v3 a credenciales `pbkdf2-sha256` o `pbkdf2-sha512` de Keycloak con su sal e iteraciones, mediante un subcomando de la API (`idp-migrate`) idempotente, con `--dry-run`, `--sync` y `--verify`. Que Keycloak acepte esos hashes **no está verificado**: se comprueba en la prueba de concepto. Si falla hay dos alternativas: (a) un proveedor de hash propio en Java, empaquetado en el mismo JAR que el tema, o (b) contraseñas temporales que el administrador comunica fuera de banda, con `UPDATE_PASSWORD` obligatorio. La elección entre (a) y (b) es del usuario.
- **D-14 Transición corta y ventana de reversión (valores PROPUESTOS, pendientes de confirmar).** Sustituye a los 30 días iniciales, por la decisión 15 del usuario.
  - La fase `dual`, en la que se puede entrar sin MFA por la vía antigua, dura **como máximo 24 horas**. Basta para migrar, verificar y probar con las cuentas de prueba y del administrador; si algo falla, se vuelve a `local` y se repite otro día.
  - La **ventana de reversión** tras el corte es de **7 días**. En ella se conservan los hashes locales y el modo `local`, pero volver atrás supone entrar sin MFA y es una decisión explícita del usuario, no un paso rutinario.
  - Pasados los 7 días se propone retirar el modo local (incremento 7), que sigue exigiendo la aprobación expresa del usuario.
- **D-15 Dependencias nuevas mínimas:** el paquete oficial `Microsoft.AspNetCore.Authentication.OpenIdConnect` (versión alineada con JwtBearer 10.0.16), `keycloakify` como devDependency de `web/` y la imagen oficial de Keycloak fijada por digest. Por el rediseño se suma `@fontsource-variable/instrument-sans` 5.3.1 (D-26, aprobada por el usuario). El cliente de la Admin API se escribe con `HttpClient`, sin SDK de terceros. Para construir el tema hacen falta Java y Maven, que no están instalados en el equipo de desarrollo.
- **D-16 El tema vive en `web/`** como segunda entrada de Vite (`web/idp-theme/`). Importa `Field`, `PasswordField`, `icons`, `passwordPolicy` y `styles.css` desde `web/src/` sin copiarlos. Las páginas propias son `login`, `register`, `login-update-password`, `error` e `info`; el resto usa las páginas por defecto de Keycloakify.
- **D-17 La base de datos `keycloak` va en el mismo contenedor de PostgreSQL**, con un rol propio. La crea un servicio de un solo uso e idempotente, porque los scripts de inicialización de la imagen no se ejecutan sobre un volumen que ya existe. `backup.sh` y `restore.sh` la incluyen.
- **D-18 La imagen propia de Keycloak** (`infra/keycloak.Dockerfile`) se construye en el VPS como las demás. `infra/deploy.sh` no cambia (está instalado fuera del clon, `deploy.sh:9-10`). El heap se limita a 768 MB y el contenedor a 1 GB.
- **D-19 Fuerza bruta:** la detección del realm (5 fallos, espera de 15 min, sin bloqueo permanente) equivale al bloqueo de Identity (`Program.cs:155-157`).
- **D-20 Sin el listener de eventos `jboss-logging`**, que escribiría correos en los logs. Además, `KC_LOG_LEVEL` silencia los `WARN` de `UserResource` y `UsersResource`, que según la PdC P12 escriben correos con el nivel por defecto (RNF-03). «He olvidado mi contraseña» y «Recordarme» quedan desactivados (no hay SMTP).
- **D-21 Pruebas:** la API se prueba con un proveedor OIDC falso dentro del proceso y un doble de la Admin API. La importación de hashes se prueba contra un Keycloak real con Testcontainers (como `LiveKitRealTests.cs`). Las e2e usan el tema real de Keycloak.
- **D-22 Cookies:** la cookie de estado del flujo OIDC es `SameSite=Lax`, y la de refresh sigue en `Strict`.

Rediseño del acceso (inventario completo y comparación en RF-22 de [specs.md](specs.md)):

- **D-23 Se rediseñan la app y el tema, con un solo componente.** `AuthLayout` (`web/src/components/AuthLayout.tsx`) sustituye a `AuthShell` (`web/src/pages/AuthPages.tsx:13-24`) y lo usan `AuthPages.tsx` en todos los modos y el `Template` del tema. Motivos:
  - durante `dual` y en la ventana de reversión (D-14), los usuarios ven las páginas de la app;
  - en `oidc` la app sigue teniendo pantallas de acceso: el botón de entrada, el registro con invitación, `/invite/:code` y los `?error=`;
  - con un solo componente, las dos superficies no pueden divergir;
  - se puede publicar antes que Keycloak.
- **D-24 Lo que el diseño muestra sin funcionalidad detrás se omite:**
  - «¿La olvidaste?», porque no hay recuperación de contraseña ni SMTP;
  - los enlaces «Privacidad» y «Términos», porque esas páginas no existen;
  - la validación del prototipo («al menos 6 caracteres»), que contradice la política;
  - los marcadores de posición del correo (una dirección inventada con el dominio real `correo.com`) y de la contraseña (`••••••••`).
  El pie se queda con «© <año actual> Cotorra». El diseño no muestra login social, «Recordarme» ni selector de idioma, así que no se añaden.
- **D-25 Panel decorativo lima incluido y animado** (confirmado por el usuario, decisión 8). Es el panel de `fa788d0` (`web/src/components/AuthLayout.tsx`, `AuthPreview`), aceptado tal cual. Hecho con HTML y CSS:
  - imita la app real reutilizando las clases de la sala de voz y del chat (`voice-room`, `voice-participants`, `speaking-bars`, `message`, `composer-row`);
  - la sala «Sala de estar» tiene contador y una lista de participantes, cada uno con avatar, estado «conectado»/«hablando» y barras;
  - el canal `#planes-del-finde` tiene dos mensajes y un compositor decorativo inerte;
  - no tiene cronómetro ni etiqueta «VOZ», porque la app no los muestra;
  - `aria-hidden`, sin elementos enfocables y sin datos reales: nombres ficticios (Lucía, Mateo, Vale y «Dani (tú)») y mensajes inventados;
  - los avatares usan `--avatar`, sin tonos propios por persona, y el nombre no cambia de color con el turno;
  - sin JavaScript de animación: el turno de quien habla (cuatro personas, 2 s cada una, con retardos escalonados) y las barras se animan con `@keyframes`;
  - la animación se desactiva con `prefers-reduced-motion`, y en reposo todas las personas muestran «conectado»;
  - se oculta por debajo de 880 px de ancho.
- **D-26 Tipografía (confirmada por el usuario, decisión 7):** Instrument Sans autoalojada como **dependencia npm**, aprobada por el usuario:
  - paquete `@fontsource-variable/instrument-sans` **5.3.1**, versión exacta en `dependencies` de `web/package.json`;
  - `web/src/styles.css` referencia sus `woff2` desde `node_modules` (`@fontsource-variable/instrument-sans/files/…`) y Vite los copia al build con hash;
  - **no** se copian los `woff2` a `web/src/assets/fonts/`; ahí solo quedan la licencia (`OFL-InstrumentSans.txt`, SIL OFL 1.1) y la anotación en `README.md`;
  - eje `wght`, con los subconjuntos `latin` (30 092 bytes) y `latin-ext` (11 144 bytes), medidos y anotados en el README;
  - pesos usados: 400, 500 y 600;
  - funciona en la app (`/assets/…`) y en el tema de `/idp` (empaquetada en el JAR, `/idp/resources/…`), sin orígenes externos en la CSP.
  
  Solo se aplica a las pantallas de acceso, con el token `--font-auth` en `.auth-layout`: el resto de la app sigue con Bricolage. Los titulares siguen en Bricolage Grotesque (ya autoalojada), como en el diseño. JetBrains Mono se usa con los pesos 400 y 600 que ya existen, no con el 500 del diseño.
- **D-27 Colores con los tokens existentes:**
  - `--accent` #c6f36b, en lugar del #C8F26A del diseño;
  - `--bg-rail` #111114, en lugar de #111113;
  - `--muted` y `--dim`;
  - `--danger` para los errores, en lugar de #FF8A7A.
  El gris #5C5C66 del pie no llega a AA y se sustituye por `--dim`.
- **D-28 El botón de ver la contraseña sigue el sprint 007:** icono de ojo, nombre fijo «Mostrar contraseña» y `aria-pressed`, y no el texto «Mostrar»/«Ocultar» del diseño. Como el diseño lo pone en el **login**, se añade también al campo «Contraseña» de la entrada (aplicación y tema) con un `PasswordInput` que `PasswordField` reutiliza. Ese campo no lleva barra ni lista. Esto cambia la decisión por defecto del sprint 007, que ponía el ojo solo en la contraseña nueva.
- **D-29 Titulares del diseño por pantalla** (confirmados por el usuario, decisión 9):
  - entrada: «Vuelve a la conversación.»;
  - registro: «Únete a la conversación.»;
  - cambio de contraseña: «Elige una contraseña nueva.»;
  - invitación: «Te han invitado a Cotorra.».
  Las e2e que buscan el encabezado «Iniciar sesión» (`web/e2e/sesion.spec.ts:65`, `:71`, `:83`) se ajustan.
- **D-30 Repetir la contraseña, ojo, barra y lista se conservan** en el registro y en el cambio de contraseña, aunque el diseño (solo de entrada) no los muestre.
- **D-31 En `oidc`, `/login` de la app conserva el botón «Entrar»** (confirmado por el usuario, decisión 10) (RF-17), con el nuevo aspecto, en lugar de redirigir sola a Keycloak. Si Keycloak no pudo cerrar su sesión tras un «Salir», una redirección automática volvería a dejar al usuario dentro.
- **D-32 El enlace «Regístrate» del tema apunta a `/register` de la app**, que pide la invitación e inicia el flujo con `intent=register`, y no al registro de Keycloak. Desde el login de Keycloak, ese registro crearía cuentas que acaban en `invite_required` y quedan huérfanas en Keycloak.
- **D-33 Logo:** se reutiliza `web/public/images/cotorra-isotipo-128.png` (11 KB), mostrado a 36 px y nítido en pantallas de alta densidad. El PNG de 48 px del diseño (2,8 KB) no se usa: a 36 px con densidad 2 se vería borroso.
- **D-34 `design/` no se versiona ni se usa en el build.** `support.js` (con React desde `unpkg.com`) y Google Fonts quedan fuera.

MFA (decisiones 11 y 12 del usuario; requisitos RF-23 a RF-28 de [specs.md](specs.md)):

- **D-35 Factores:**
  - **TOTP** con una app de autenticación: SHA-1, 6 dígitos, 30 s y una ventana de ±1 paso, compatible con las apps comunes;
  - **passkeys (WebAuthn) como segundo factor**, alternativa a TOTP, con verificación del usuario «preferida»;
  - **códigos de recuperación** (12, de un solo uso), que se generan al dar de alta el primer factor.
  
  Sin SMS ni correo. Ninguna de las tres funciones se ha comprobado en Keycloak 26.8.2: la imagen no está en el equipo (la PdC la borró) y no se ha descargado. En particular, que los códigos de recuperación y las passkeys tengan soporte completo (no en vista previa) en esa versión está **sin verificar**; se comprueba en T-54.
- **D-36 RP ID de WebAuthn = dominio de la app** (`APP_DOMAIN`; `localhost` en desarrollo, que el navegador trata como contexto seguro). Como Keycloak está en el mismo origen (D-01), coincide con el de la app. Cambiar el RP ID o el dominio invalida **todas** las passkeys registradas. Si se prevé mover Keycloak a un subdominio (la alternativa de D-01), conviene usar el dominio registrable padre, pero esa elección no está confirmada.
- **D-37 La API verifica el segundo factor por el nivel de autenticación (`acr`).** El flujo del navegador tiene **un único nivel 2**, con la contraseña y el segundo factor (TOTP, passkey o código de recuperación) en el mismo subflujo. No hay un nivel 1 con solo la contraseña: con él se podía cambiar la contraseña sin segundo factor (RF-23). La API pide `acr_values` y, en el callback, exige **siempre** en `oidc` `acr` de nivel 2 (la MFA es obligatoria, decisión 13; no hay opción para desactivarlo). Si no lo trae, redirige a `/login?error=mfa_required` sin abrir sesión. La reautenticación (`max_age=0`, D-08) también exige el nivel 2. Que Keycloak 26.8.2 emita `acr` así (o un `amr` utilizable) está sin verificar: T-54.
- **D-38 La gestión de la MFA vive en la app, sección «Seguridad»** (`/settings/security`), porque la consola de cuenta de Keycloak está deshabilitada:
  - `GET /api/me/mfa` lista los métodos sin secretos (tipo, nombre de la passkey y fecha), leídos por la Admin API;
  - añadir TOTP, añadir una passkey y regenerar los códigos usan `kc_action` (`CONFIGURE_TOTP`, `webauthn-register`, `CONFIGURE_RECOVERY_AUTHN_CODES`);
  - quitar un método es `DELETE /api/me/mfa/{credentialId}` en la API, con la reautenticación reciente de RF-12, y no la acción `delete_credential` de Keycloak, que sigue deshabilitada. No se puede quitar el último segundo factor.
- **D-39 Pérdida del dispositivo sin SMTP:**
  - primero, los códigos de recuperación;
  - si no los tiene, **restablecimiento por el administrador** con el subcomando `idp-admin mfa-reset <userId>`: borra los segundos factores por la Admin API, rota el stamp, revoca las sesiones y obliga a dar de alta uno nuevo en la siguiente entrada;
  - la verificación de identidad se hace fuera de banda y se documenta en `infra/PRODUCCION.md`;
  - el registro del restablecimiento solo lleva IDs.
- **D-40 Administración de Keycloak con MFA**, igual que el resto: las cuentas del realm `master` tienen TOTP obligatorio. El administrador inicial se sustituye por uno permanente con MFA, y la consola sigue accesible solo por túnel SSH (D-03).
- **D-41 Hora sincronizada:** TOTP depende del reloj. El VPS debe tener NTP activo (`timedatectl`), y la guía lo incluye entre las comprobaciones previas al corte.
- **D-42 Cuentas migradas:** llegan sin segundo factor. Keycloak pide dar de alta TOTP en la primera entrada después del corte; la passkey se añade luego desde «Seguridad», porque en el escritorio no está verificada. `idp-migrate --verify` informa de cuántas cuentas tienen MFA, solo con totales e IDs.
- **D-43 Passkeys en la app de escritorio (Tauri/WebView2 con Windows Hello): sin verificar.**
  - `webview_policy.rs:32-42` deniega cualquier permiso que no sea el micrófono; no se sabe si WebAuthn pasa por ahí.
  - Una mini prueba manual que hace el usuario (T-55; los agentes no interactúan con el equipo) es la puerta **solo** de las passkeys en el escritorio y no bloquea TOTP.
  - Si falla, en el escritorio se ofrece TOTP y se explica que las passkeys funcionan en el navegador. Cambiar la política del webview exige publicar una versión nueva del escritorio.
- **D-44 CSP de `/idp`:** se añade `img-src 'self' data:`, porque Keycloak pinta el QR del alta de TOTP como imagen `data:`. Solo en `/idp`; la CSP de la app no cambia.
- **D-45 Pruebas:**
  - en las e2e, TOTP con un generador RFC 6238 propio en `web/e2e/support.ts` (`node:crypto`, sin dependencias) a partir del secreto que muestra el modo manual del alta;
  - passkeys con el autenticador virtual de Chromium (CDP `WebAuthn.addVirtualAuthenticator`);
  - en la API, `FakeOidcProvider` emite `acr` configurable.

## Decisiones abiertas tras la prueba de concepto

Pendientes del usuario. Salen de `poc.md` («Decisiones del usuario») y de la revisión del `supervisor`. El usuario pidió «dale, avanza», pero **no** ha dado el visto bueno de la puerta (T-04) ni ha confirmado ninguna de estas decisiones.

- **A-01 Registro abierto en Keycloak frente a invitación obligatoria.** Con el registro del realm abierto (D-05), Keycloak responde «El email ya existe» a cualquiera, lo que permite enumerar correos. Además, cualquiera puede **pre-registrar** el correo de un invitado antes que él: la cuenta de Keycloak queda creada a su nombre, aunque sin perfil en la app por falta de invitación (`invite_required`), y bloquea el correo. Es un retroceso frente a la API actual, que sin invitación responde 403 antes de mirar el correo (`AuthEndpoints.cs:71-72`). Posibles salidas, sin elegir:
  - cerrar el registro de Keycloak y crear las cuentas desde la API (por la Admin API, con la invitación ya validada) o con un autenticador propio que exija la invitación;
  - mantenerlo abierto y aceptar el riesgo, limpiando los huérfanos (D-11);
  - otra opción que proponga el usuario.
- **A-02 Puerta del incremento 1** (T-04): **cerrada** por la decisión 17. Queda aprobada con la condición de que T-54 salga bien.
- **A-03 D-01 (`/idp` en el mismo origen):** **cerrada**, confirmada por la decisión 17. Al confirmarla se tuvo en cuenta que:
  - exige `'unsafe-inline'` en `script-src`;
  - en el escritorio, las páginas de `/idp` alcanzarían los comandos del puente nativo (`poc.md`, P8);
  - el escritorio no está verificado.
- **A-04 Cerrar el registro durante la transición:** dar `manage-realm` a `cotorra-admin` o cerrarlo a mano desde la consola. Sin ese permiso, la Admin API responde 403 (P9).
- **A-05 Mensaje de cuenta bloqueada:** Keycloak responde «La cuenta está temporalmente desactivada…» aunque la contraseña sea errónea, lo que delata la cuenta. Se puede igualar desde el tema al de credenciales erróneas (recomendado) o dejar el de Keycloak.
- **A-06 PAR:** mantenerlo y ajustar el criterio de RF-07 (recomendado) o desactivarlo.
- **A-07 Cuándo verificar el escritorio:** **cerrada** por la decisión 17: antes de producción, incluidas las passkeys (T-55). Falta decidir cómo: con un portable de prueba contra el entorno local o a mano.
- **A-08 a A-11: cerradas por el usuario** (decisiones 13 a 16):
  - MFA obligatoria para todos;
  - cierre de todas las sesiones en el corte (tarea T-64);
  - transición corta, con la duración propuesta en D-14;
  - passkeys como segundo factor ahora y el inicio solo con passkey más adelante, fuera de este plan.

Hallazgos anotados sin decisión pendiente:

- **U+2028 en la política:** con `.*`, Keycloak rechazaría una contraseña que la web e Identity aceptan. RF-05 pasa a `[\s\S]*` y añade el vector correspondiente.
- **Sospecha sin verificar:** Keycloak podría rechazar correos que la API aceptó. `idp-migrate --dry-run` debe detectarlo (RF-16).

## Principios

- **Keycloak autentica; la API autoriza.** Permisos, roles por servidor, vetos, SignalR y LiveKit no cambian, y el `sub` del JWT sigue siendo el `Guid` local.
- **Nadie se queda fuera:** cada paso de la transición es idempotente, tiene simulación (`--dry-run`) y verificación, va precedido de una copia de seguridad y se puede revertir. **Nadie sigue dentro sin MFA:** en el corte se cierran todas las sesiones (decisión 14), y todo el mundo vuelve a entrar con su contraseña de siempre y un segundo factor.
- **Una sola política con la misma semántica** en el realm, en el tema y, mientras exista el modo `local`, en Identity. Una tabla de vectores compartida lo comprueba.
- **Reutilizar sin copiar:** el tema importa los componentes de `web/src/components/`.
- **El diseño se adapta al sistema existente, no al revés:**
  - los tokens, las fuentes autoalojadas, `Field` y `PasswordField` de `web/src/`;
  - nada de estilos en línea, porque la CSP de la app tiene `style-src 'self'` (`infra/Caddyfile:75`);
  - nada de recursos externos.
- **Seguridad del mismo origen:** nada de Keycloak expuesto fuera de lo imprescindible, CSP propia en `/idp` y la de la app sin cambios.
- **Privacidad:** ni la API, ni el gateway, ni Keycloak registran correos, contraseñas, códigos de autorización ni tokens. Los usuarios se identifican por su ID. Los secretos (cliente OIDC, cuenta de servicio, base de datos y administrador inicial) van solo por entorno, con `changeme` o vacíos en los `.env` de ejemplo.
- **Datos ficticios** en pruebas y documentación (`usuario@example.com`).
- **Pruebas de las seis categorías** para todo el código de la API (`.claude/skills/pruebas-api/SKILL.md`).

## Fuera de alcance

- Inicio de sesión social, SSO con otras aplicaciones y recuperación de contraseña o de MFA por correo (SMTP).
- Segundo factor por SMS o por correo.
- Inicio de sesión **sin contraseña** solo con passkey: el usuario lo deja para más adelante (decisión 16).
- Tematizar la consola de cuenta o la de administración de Keycloak.
- Usar los tokens de Keycloak como sesión de la app o sus roles para autorizar.
- Keycloak en alta disponibilidad, varias instancias de la API y un registro de imágenes.
- Cambios en `desktop/` (con el mismo origen no hacen falta), en SignalR, en LiveKit o en la CSP de la app.
- Forzar el cambio de las contraseñas existentes que no cumplen la política (decisión 3 del sprint 007, `.claude/plans/007-requisitos-de-contrasena/intent.md`).
- Cámara y cualquier otra función nueva.
- Del diseño: «¿La olvidaste?», las páginas de privacidad y términos y cualquier recurso de CDN, incluido Google Fonts (D-24, D-26, D-34).
- Usar Instrument Sans fuera de las pantallas de acceso.
- Rediseñar otras pantallas de la app que no sean de acceso.

## Referencias

- Plan de referencia de formato: `.claude/plans/002-perfil-y-cuenta/`. Ese plan creó la cuenta, el `sst` y el borrado por anonimización.
- Sprint de contraseñas: `.claude/plans/007-requisitos-de-contrasena/`.
- Gateway: `.claude/plans/005-api-gateway/`.
- Diseño del login: `design/Cotorra Login UI redesign/` (sin versionar, solo referencia).
- Arquitectura y fases: `plan-arquitectura-y-fases.md`. Producción: `infra/PRODUCCION.md`.
- Convenciones, comandos y política de credenciales/PII: `AGENTS.md`. Pruebas de la API: `.claude/skills/pruebas-api/SKILL.md`.
