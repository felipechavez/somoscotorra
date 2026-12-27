# Recuperación de contraseña por correo: tareas

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [plan.md](plan.md) · [poc.md](poc.md)

Estado: plan aprobado por el usuario el 25-12-2026, en curso (14 de 16): incrementos 0 (T-01 y T-02), 1 (T-03 a T-05), 2 (T-06 a T-09), 3 (T-10 y T-11) y 4 (T-12 a T-14) hechos entre el 26 y el 27-12-2026, con el plan ajustado a sus resultados y a lo que aceptó el usuario. Rama `feature/recuperacion-por-correo`, desde `da6bdf3`. Solo queda el incremento 5 (T-15 y T-16), la activación en producción: la hace el usuario, después del 28-12-2026. El proveedor de correo es Mailgun (D-37); faltan el dominio y el remitente, y confirmar que su plan gratuito envía a cualquier dirección (T-15). La versión de Compose del VPS se comprueba antes, en cuanto se vaya a desplegar esta rama (T-15). Una casilla se marca solo cuando su «Hecho cuando» está comprobado. Los commits los ejecuta el usuario, en Conventional Commits y sin atribución a IA.

<!-- tablero: en-curso -->

## 0. Prueba de concepto y puerta

- [x] **T-01** Prueba de concepto contra Keycloak 26.8.2 (Q1 a Q10).
  - Requisitos: RF-01, RF-03, RF-04, RNF-01, RNF-03.
  - Archivos: `.claude/plans/015-recuperacion-de-contrasena-por-correo/poc.md`; lo demás, desechable y fuera del repositorio.
  - Dependencias: ninguna (el uso de Mailpit está aceptado, D-17).
  - Pruebas unitarias: No aplica: es una comprobación manual con scripts desechables.
  - Pruebas e2e: No aplica todavía; los pasos se reutilizan en T-12.
  - Hecho cuando: cada pregunta tiene resultado y evidencia sin datos reales, y quedan anotados los identificadores de los pasos del flujo, las categorías de log y la versión y el digest de Mailpit.
- [x] **T-02** Puerta: revisión del `supervisor` y visto bueno del usuario a los resultados.
  - Requisitos: RF-01.
  - Archivos: `intent.md`, `specs.md`, `plan.md` y `tasks.md` de esta carpeta.
  - Dependencias: T-01.
  - Pruebas unitarias: No aplica: es una revisión.
  - Pruebas e2e: No aplica: es una revisión.
  - Hecho cuando: el `supervisor` aprueba `poc.md`, el usuario da su visto bueno a los resultados (y decide si falla Q1, Q2 o Q3) y el plan queda ajustado.
  - Resultado (26-12-2026): Q1, Q2 y Q3 pasan. El `supervisor` aprobó `poc.md` en la segunda vuelta. El usuario respondió «acepto las tres recomendaciones, actualiza el plan y cierra T-02» ([intent.md](intent.md), D-09, D-21 y D-22).

## 1. La API cierra sesiones al cambiar la contraseña

- [x] **T-03** Fecha del último cambio de contraseña y reconciliación.
  - Requisitos: RF-06, RNF-03, RNF-05, RNF-07.
  - Archivos: `api/src/SomosCotorra.Api/Auth/User.cs`, `Data/Migrations/` (nueva), `Auth/Idp/` (clase nueva), `Auth/Idp/IdpReconciliationService.cs`; `api/tests/SomosCotorra.Api.Tests/IdpReconciliationTests.cs`, `KeycloakRealTests.cs`.
  - Dependencias: ninguna.
  - Pruebas unitarias:
    - éxito: fecha posterior, con sello rotado, refresh revocados, SignalR desconectado y fecha guardada;
    - reglas: solo en `oidc`; cuentas borradas o deshabilitadas no se consultan;
    - límites: primera pasada sin fecha, segunda pasada sin cambios, fecha más antigua (copia restaurada), usuario sin credencial de contraseña;
    - errores: Keycloak falla para un usuario y se revisa al resto; fallo al rotar el sello y reintento;
    - negativos: un JWT y un refresh anteriores dan 401; pasada abortada, sin cierres; logs sin correos;
    - interacciones: llamadas a `FakeIdpAdmin` y, con Keycloak real, un cambio hecho por la Admin API.
  - Pruebas e2e: se cubre en T-12 (escenario 1).
  - Hecho cuando: se cumplen los criterios de reconciliación de RF-06 y la suite de la API está en verde.
  - Resultado (26-12-2026): suite de `api/SomosCotorra.slnx` en verde (1192 pruebas, 0 errores, 0 omitidas). La comparación y el cierre están en `Auth/Idp/IdpPasswordChanges.cs`, registrada en `Program.cs`. El cambio se reclama con un UPDATE condicional dentro de la transacción que rota el sello. En Keycloak no se cierran las sesiones iniciadas a partir del cambio, para no cerrar la recién abierta.
- [x] **T-04** Comprobación en el callback de entrada y en el cambio desde la app.
  - Requisitos: RF-05, RF-06, RNF-05.
  - Archivos: `api/src/SomosCotorra.Api/Auth/Oidc/OidcCallback.cs`; `OidcTests.cs`, `OidcAccountTests.cs`.
  - Dependencias: T-03.
  - Pruebas unitarias:
    - éxito: entrada posterior al cambio, que cierra lo antiguo y abre una sesión que sobrevive a la siguiente pasada;
    - reglas: `update_password` conserva la sesión actual tras la siguiente pasada;
    - límites: `auth_time` en el mismo segundo que el cambio; usuario sin fecha guardada;
    - errores: Keycloak no responde al leer la credencial y la entrada sigue;
    - negativos: SSO con `auth_time` anterior o ausente no abre sesión; sin `acr` de nivel 2 sigue rechazándose;
    - interacciones: se cierra en Keycloak la sesión rechazada y se conserva la actual en el caso válido.
  - Pruebas e2e: se cubre en T-12 (escenario 1).
  - Hecho cuando: se cumplen los criterios de callback de RF-06 y las pruebas OIDC existentes siguen en verde.
  - Resultado (26-12-2026): en verde, sin cambiar pruebas existentes. Si no se puede leer la credencial pero ya hay una fecha guardada posterior a `auth_time`, se rechaza. Con Keycloak 26.8.2, `auth_time` se fija al terminar el flujo (contraseña temporal, `UPDATE_PASSWORD` obligatoria y `kc_action`), así que la regla no rechaza esas entradas (`KeycloakRealTests`).
  - Corrección tras la revisión (26-12-2026): como `kc_action_status` se puede falsear, en `update_password` la fecha solo se guarda si `auth_time - createdDate` está entre 0 y 2 s (medido en cambios propios: 0 o 1 s; otra acción pendiente se ejecuta antes). Si no, la siguiente pasada cierra también la sesión actual. Residuo: quien cancele y falsee el estado en esos segundos tras un restablecimiento ajeno (asumido, D-23).
- [x] **T-05** Revisión del `supervisor` del incremento 1.
  - Requisitos: RF-06.
  - Archivos: ninguno.
  - Dependencias: T-03, T-04.
  - Pruebas unitarias: No aplica: es una revisión.
  - Pruebas e2e: No aplica: es una revisión.
  - Hecho cuando: el `supervisor` aprueba el incremento.
  - Resultado (26-12-2026): aprobado en la segunda vuelta, con 1203 de 1203 pruebas en verde. El usuario respondió «acepto las tres recomendaciones, actualiza el plan y cierra T-05» ([intent.md](intent.md), D-23 a D-25). Sin comprobar en un navegador real ni con un cambio propio que use passkey: queda en T-12.

## 2. SMTP, realm, entorno local y gateway

- [x] **T-06** Variables SMTP, contraseña fuera del realm, Mailpit en local y logs sin correos ni enlaces.
  - Requisitos: RF-08, RF-09, RF-11, RNF-03, RNF-04.
  - Archivos: `infra/docker-compose.yml`, `infra/docker-compose.prod.yml`, `infra/.env.example`, `infra/env.prod.example`, `infra/keycloak.Dockerfile` (`--vault=file`), `infra/Caddyfile` (filtro de `key`).
  - Dependencias: T-02.
  - Qué incluye: `configs.content` con `${SMTP_PASSWORD:-}`, `KC_VAULT_DIR` y `QUARKUS_LOG_CONSOLE_JSON_EXCLUDED_KEYS=exception` en `keycloak`, en los dos compose; Mailpit con la versión y el digest de [plan.md](plan.md); y el bloque `log default` en Caddy.
  - Pruebas unitarias: No aplica: es configuración. Se comprueba a mano:
    - `docker compose config` y un arranque real, con y sin `SMTP_*`, en los dos compose;
    - `caddy validate` y, con el gateway parado, un enlace abierto: ni la URL ni `Referer` llevan el valor de `key`;
    - un SMTP que rechaza al destinatario repitiendo su dirección: el log de Keycloak conserva el código del fallo y no contiene la dirección;
    - el escáner de fugas.
  - Pruebas e2e: se cubre en T-12.
  - Hecho cuando:
    - sin `SMTP_*` todo arranca como antes;
    - Mailpit solo está en desarrollo y en `127.0.0.1`;
    - con un SMTP autenticado, el correo llega y `SMTP_PASSWORD` no aparece en `keycloak.dump`, en los logs ni en `docker inspect` (el realm se configura a mano para esta prueba, antes de T-07);
    - al cambiar la contraseña, `up -d --force-recreate keycloak` aplica la nueva;
    - las comprobaciones de logs de arriba pasan.
  - Resultado (26-12-2026): comprobado en pilas aisladas con los dos compose, con y sin `SMTP_*`. Sin ellas todo arranca; Mailpit solo en desarrollo y en `127.0.0.1:8025`. Con SMTP autenticado sin TLS el correo llega y la contraseña aparece 0 veces en el volcado de la base `keycloak` (`pg_dump` en texto), logs, `docker inspect` y procesos; `up -d` conserva la anterior y `--force-recreate` aplica la nueva. Con un SMTP falso que repite la dirección: 0 líneas con ella y los códigos `KC-SERVICES0029` y `0026` (2 líneas con la dirección sin el ajuste). Caddy con el gateway parado: `key=REDACTED` en la URL y en `Referer`, 0 apariciones del valor. El realm se configuró con el script de Bash que tenía entonces T-07, no a mano.
  - Nota (27-12-2026): con el cambio de T-07 a C# (D-27), las `SMTP_*` no secretas salen del servicio `keycloak`. Lo hace T-07, que repite las comprobaciones afectadas: el arranque con y sin `SMTP_*` y la contraseña fuera de `docker inspect`.
- [x] **T-07** Comando `idp-admin recovery` y su uso en local (D-27; sustituye a `apply-recovery.sh`).
  - Requisitos: RF-03, RF-04, RF-05, RF-06, RF-08, RF-09, RF-11, RNF-04, RNF-05.
  - Archivos:
    - `api/src/SomosCotorra.Api/`: `Auth/Idp/IdpRecoveryCommand.cs` y `RecoveryAdminApi.cs` (nuevos), `Auth/Idp/IdpAdminCommand.cs`, `Auth/Idp/IdpCommandHost.cs`, `Common/Options.cs`;
    - `api/tests/SomosCotorra.Api.Tests/`: `IdpRecoveryCommandTests.cs` (nuevo), `KeycloakRealTests.cs`, `Support/SharedKeycloak.cs`;
    - `infra/docker-compose.yml`, `infra/docker-compose.prod.yml` (servicio `keycloak-recovery`), `infra/.env.example`, `infra/env.prod.example`, `infra/levantar-local.ps1`, `infra/keycloak.Dockerfile`.
  - Dependencias: T-06.
  - Pruebas unitarias. Conservan todos los casos de las pruebas del script. Con un doble HTTP, sin Docker:
    - éxito: `--apply` sobre un realm sin configurar escribe lo de RF-08, apagar es la primera escritura y activar la última; `--check` no escribe; `--off` solo apaga, sin `SMTP_*`;
    - reglas: el flujo correcto no se toca ni se apaga la función; el flujo vinculado que hay que reconstruir pasa antes por `cotorra reset closed`; `none` solo con `mailpit`;
    - límites: prioridades repetidas o desordenadas dan 1 en `--check` y reconstrucción en `--apply`; `accessCodeLifespanUserAction` igual y mayor que el plazo de entrada (D-28);
    - errores: 401 con una sola renovación, 403, 500, tiempo agotado y respuesta ilegible salen con 2; un fallo en cada escritura no llega a activar;
    - negativos: cada variable vacía o no válida (servidor, puerto, seguridad, remitente, caracteres de control), `SMTP_USER` sin indicador o al revés, y sin credencial de administrador, con 0 peticiones enviadas; sin acción, con dos o con otra distinta, 64; ni la salida ni los errores contienen secretos o direcciones;
    - interacciones: el token se pide en `master` y el cuerpo del `PUT` del realm conserva los atributos y ajustes ajenos.
  - Con Keycloak real, las menos posibles:
    - recorrido completo: aplicar, repetir sin duplicar, `--check` antes y después, desvíos (`force-login`, plazo de entrada, referencia al almacén sin contraseña) y `--off`. El flujo leído coincide con la tabla de [plan.md](plan.md), con sus prioridades y sin `reset-otp`; el valor general de duración, los usuarios, sus credenciales y los atributos puestos a mano no cambian;
    - fallo a mitad: queda apagada y al repetir se completa;
    - cuenta de servicio temporal del realm `master`, y secreto erróneo.
  - Comprobación manual, en pilas aisladas con los dos compose, sobre **PostgreSQL** (H2 no muestra el fallo de prioridades):
    - cinco reconstrucciones seguidas, borrado de los flujos y nueva aplicación, y `UPDATE` de una fila con reinicio: el orden no cambia;
    - una recuperación completa con TOTP y su correo;
    - los comandos del paso 4 del incremento 5 de [plan.md](plan.md), tal como están escritos, incluida la cuenta temporal y su borrado;
    - el indicador de contraseña, con contraseña y sin ella (sin ella hay un directorio en lugar del archivo);
    - `up -d` no arranca `keycloak-recovery`; `docker inspect` de `api` no muestra la credencial del administrador, y el de `keycloak-recovery` no muestra la contraseña SMTP ni secretos de la API;
    - arranque con y sin `SMTP_*`, porque esas variables cambian de servicio.
  - Pruebas e2e: se cubre en T-12.
  - Hecho cuando:
    - se cumplen los criterios de RF-08 y la comprobación manual está anotada;
    - `levantar-local.ps1` se ejecuta dos veces seguidas sin errores, con el comando;
    - la suite de `api/SomosCotorra.slnx` se ha medido sin carga y tarda 213 s o menos. Si no, se mide qué lo causa y se explica aquí;
    - no queda ninguna referencia a `apply-recovery.sh` fuera de esta carpeta.
  - Aprendido con la versión en Bash (26 y 27-12-2026), que el comando conserva:
    - Actualizar un paso sin `priority` la deja en 0, y en PostgreSQL el orden del flujo queda a merced de la base.
    - Una escritura parcial del realm borra atributos: se escribe entero. Al guardarlo, Keycloak añade como atributos algunos valores por defecto (`0` o `false`); los existentes no cambian.
    - Un enlace de 900 s abierto pasados los 600 s del plazo de entrada funciona (a los 615, 640, 862 y 870 s).
    - Una cuenta de servicio creada a mano, y no con `bootstrap-admin service`, necesita además el ámbito `kc-admin-api`.
    - Sin las tandas de pruebas aparecen tiempos agotados en Keycloak.
    - Las pruebas del script tardaban 356 s: 358 arranques de `kcadm.sh`, 280 s (el 79 %).
  - Resultado (27-12-2026), aprobado por el `supervisor`:
    - `run --rm --no-deps` usa la red del Keycloak en marcha sin recrearlo ni reiniciarlo, y `-e VARIABLE` sin valor toma la de la shell. `apply-recovery.sh` está borrado y no queda ninguna referencia fuera de esta carpeta.
    - Pruebas: 59 con doble HTTP y 3 con Keycloak real. Detectan estas mutaciones: sin prioridad, apagar solo si no existe el flujo, rehacer sin el flujo que deniega, activar antes de terminar y no comprobar la acción de usuario.
    - Manual, sobre PostgreSQL: todo lo de «Comprobación manual». El bloque del paso 4 del incremento 5 se ensayó en producción aislada, con el borrado de la cuenta y también con `frontendUrl` puesto en `master`; el último `--check` da «estado 401». Ese ensayo no incluyó una cuenta temporal de un intento anterior, caso en que el 401 no prueba el borrado: lo corrige T-13.
    - `levantar-local.ps1`: dos veces seguidas sin errores en una copia aislada, y una tercera con `SMTP_USER`.
  - Duración de la suite de la API (27-12-2026, `--no-build`, pasadas alternadas del árbol y de `HEAD`, `07c4bc9`). El equipo estaba sin uso, con el stack local en marcha: entre 1,4 y 4,1 GB de RAM libre y la CPU del 15 al 26 % al empezar.

    | Versión | Pasadas (fallos) | Media |
    |---|---|---|
    | Árbol, 1290 pruebas | 241 s (8), 225 s (1), 235 s (0) | 234 s |
    | `HEAD`, 1203 pruebas | 240 s (2), 228 s (2), 229 s (0) | 232 s |
    | Script en Bash, con el equipo en uso | 428, 522 y 584 s | 511 s |

    - Aparte, una pasada del `supervisor` sobre el árbol: 212 s, 1290 de 1290. Otra de `HEAD` no vale para la duración, porque el equipo se suspendió 17 min; tuvo 1 fallo.
    - **No se llega a 213 s de media, y la causa no es este incremento:** `HEAD` tampoco llega en las mismas condiciones. Las 59 pruebas con doble tardan 4 s y las 3 con Keycloak real suman 7 s dentro de la suite. Los 213 s eran una medición anterior de `HEAD`.
- [x] **T-08** Límite de la recuperación en el gateway.
  - Requisitos: RNF-02, RNF-03, RNF-05.
  - Archivos: `api/src/SomosCotorra.Gateway/appsettings.json`, `GatewayOptions.cs`, `Program.cs`; `api/tests/SomosCotorra.Gateway.Tests/RateLimitingTests.cs`, `RoutingTests.cs`, `LogPrivacyTests.cs`, `ConfigurationTests.cs`.
  - Dependencias: T-02 (rutas de Q10).
  - Pruebas unitarias:
    - éxito: 10 peticiones, mezclando `GET` y `POST`, pasan y llegan a Keycloak;
    - reglas: opciones no válidas impiden arrancar;
    - límites: la petición 11 da 429 sea cual sea el método; otra IP no se ve afectada; tras un `POST`, los `GET` repetidos se cortan al agotar el cupo;
    - errores: Keycloak caído da 502 sin query en los logs;
    - negativos: `/` final, `reset%2Dcredentials` y `login%2Dactions` comparten el cupo; las mayúsculas no dan otro aparte; los `POST` con `;x=1` o `//` siguen bajo el límite de formularios; el límite de entrada no se gasta con la recuperación, ni al revés;
    - interacciones: el valor de `key` no aparece en ningún log.
  - Pruebas e2e: No aplica: las e2e corren con el límite desactivado.
  - Hecho cuando: se cumplen los criterios de RNF-02 que dependen del gateway, sus pruebas están en verde y, contra un Keycloak real con el límite activo, una recuperación con TOTP se completa y 1 `POST` más 40 `GET` no envían más de 10 correos. El 429 sale como JSON, sin el diseño de la app: es lo previsto.
  - Resultado (26-12-2026): 171 de 171 pruebas del gateway en verde. Contra Keycloak 26.8.2 con el límite activo: recuperación con TOTP completa (3 peticiones); 1 `POST` y 40 `GET` dan 9 correos en total y 32 respuestas 429. Con el cupo agotado, ninguna variante de la ruta (`/` final, `%2D`, `;x=1`, `//`, mayúsculas, `%2F`) envía.
- [x] **T-09** Revisión del `supervisor` del incremento 2.
  - Requisitos: RF-08, RNF-02, RNF-03, RNF-04, RNF-05.
  - Archivos: ninguno.
  - Dependencias: T-06, T-07, T-08.
  - Pruebas unitarias: No aplica: es una revisión.
  - Pruebas e2e: No aplica: es una revisión.
  - Hecho cuando: el `supervisor` aprueba el incremento, con atención a secretos y logs, y comprueba que el comando conserva todas las garantías del script.
  - Suite de la API (D-32, aceptada por el usuario el 27-12-2026): tres pasadas completas, con 0 fallos en las pruebas de T-06 a T-08. Solo se admiten los fallos intermitentes `NpgsqlException`, que ya ocurren en `HEAD` y cuya causa no se conoce, si no son más que en la versión anterior. Para compararlo, tres pasadas de `HEAD` en las mismas condiciones y sin carga (detalle del plan). Se anotan todos. Buscar su causa va en una tarea aparte, fuera de este plan.
  - Primera revisión (26-12-2026): cambios requeridos en T-07 (prioridades de los pasos en PostgreSQL).
  - Segunda revisión (27-12-2026), sobre el comando: el `supervisor` **aprueba** el código y la infraestructura, sin hallazgos obligatorios.
  - Resultado (27-12-2026): cerrada. El criterio de D-32 **no se cumplió** al pie de la letra, y el usuario lo aceptó sabiéndolo: «acepto, cierra T-09 y dame los comandos de commit» ([intent.md](intent.md), D-33). La causa queda para la tarea aparte. Los datos:
    - 9 fallos `NpgsqlException` en las tres pasadas del árbol, frente a 4 en las tres válidas de `HEAD`. Ninguno en pruebas de T-06 a T-08.
    - 8 de los 9 son de una sola pasada, y en ambas versiones fallaron 2 de las 3.
    - El `supervisor` no encontró razón para atribuirlos a las pruebas nuevas, pero no lo descarta del todo.

## 3. Páginas y correo

- [x] **T-10** Páginas del tema.
  - Requisitos: RF-02, RF-03, RF-04, RF-05, RF-10, RNF-01, RNF-06.
  - Archivos: en `web/idp-theme/src/login/`: `KcPage.tsx`, `Template.tsx`, `i18n.ts`, `pages/Login.tsx`, `pages/Info.tsx`, `pages/Error.tsx`, `pages/LoginResetPassword.tsx` (nuevo), `pages/access.test.tsx`, `theme.css`.
  - Dependencias: T-02.
  - Pruebas unitarias (Vitest):
    - «¿La olvidaste?» con la función activa, ausente con ella apagada y al reautenticar;
    - la página envía `username` a la acción de Keycloak, muestra el error en su campo y permite volver;
    - el aviso de correo enviado se anuncia con `role="status"` y no confirma que la cuenta exista;
    - las páginas de información y de error sin URL enlazan a `/login`, y con URL siguen igual;
    - al terminar se lee «Contraseña cambiada», y el enlace caducado y el usado tienen texto propio que invita a pedir otro;
    - un solo `h1`, sin estilos en línea y todos los controles alcanzables con el teclado.
  - Pruebas e2e: se cubre en T-12.
  - Hecho cuando: las pruebas pasan, las de la app que comprueban la ausencia de «¿La olvidaste?» no han cambiado, y la imagen de Keycloak se construye.
  - Resultado (27-12-2026): `npm test` 791 de 791 (787 en la revisión), `lint` y `build` en verde, imagen construida y recorrido contra Keycloak 26.8.2 y Mailpit en una pila aislada, sin violaciones de CSP. Las pruebas de la app no cambian. «Contraseña cambiada» y su texto están en `Info.tsx`, no en `i18n.ts`, y solo salen con el cliente `cotorra-api`: como mensaje global, una acción enviada por un administrador (dar de alta el TOTP) terminaba diciendo «Contraseña cambiada». El enlace caducado abierto en el navegador que lo pidió no da error, sino la entrada con el aviso.
  - Cambios posteriores a la revisión, aceptados por el usuario ([intent.md](intent.md), D-34 y D-35): recuadro para el aviso de correo enviado (`kc-notice`), textos del enlace caducado y del usado, y cuatro casos de prueba: dos de `cotorra-api` con otro encabezado y dos de los mensajes `info` y `warning`. Los comprobaron el implementador y la sesión principal, no el `supervisor`.
- [x] **T-11** Plantilla del correo y revisión del `supervisor` del incremento 3.
  - Requisitos: RF-07, RNF-03.
  - Archivos: `web/idp-theme/src/email/` (nuevo), `web/idp-theme/src/emailTheme.test.ts` (nuevo).
  - Dependencias: T-07, T-10.
  - Pruebas unitarias (Vitest, sobre los archivos): existen la versión HTML y la de texto; ninguna tiene URL externas, imágenes ni datos del usuario; todas las claves de texto existen en español.
  - Pruebas e2e: el contenido real se comprueba en T-12.
  - Hecho cuando: Mailpit muestra el correo con las dos versiones, el asunto correcto y la duración de 15 minutos, y el `supervisor` aprueba el incremento.
  - Resultado (27-12-2026): el `supervisor` aprobó el incremento a la primera, sin hallazgos obligatorios, y el usuario respondió «acepto las dos recomendaciones, aplícalas y cierra T-11». Mailpit muestra HTML y texto, asunto «Restablece tu contraseña de Cotorra», remitente «Cotorra», «15 minutos» (`exp-iat` = 900) y una sola URL. Los correos de verificación y de acción obligatoria siguen saliendo con la plantilla de Keycloak.
  - Comprobado además por el `supervisor`:
    - respuesta idéntica para una cuenta existente, inexistente, sin segundo factor, deshabilitada y bloqueada, con 9 a 12 ms de diferencia (del orden asumido en D-22);
    - guardar con el enlace ya caducado no cambia la contraseña, y un `Host` falsificado no cambia el enlace;
    - uso con teclado en Chromium sin ventana, y 0 violaciones de CSP.

## 4. E2e, documentación y revisión final

- [x] **T-12** E2e de la recuperación.
  - Requisitos: RF-02 a RF-07, RF-10, RNF-01, RNF-05.
  - Archivos: `web/e2e/recuperacion.spec.ts` (nuevo), `web/e2e/keycloak.ts`.
  - Dependencias: T-05, T-09, T-11.
  - Pruebas unitarias: No aplica: la tarea son pruebas e2e.
  - Pruebas e2e: los siete escenarios de «Verificación» de [plan.md](plan.md). Se saltan fuera de `oidc`, como `keycloak.spec.ts`.
  - Comprobación manual en local, sin prueba automática:
    - cancelar la passkey (autenticador virtual) no cambia la contraseña;
    - un enlace abierto pasados 15 minutos reales se rechaza;
    - en un navegador real, «Cambiar contraseña» desde la app conserva la sesión actual tras la siguiente pasada de reconciliación, con TOTP y con passkey (autenticador virtual) como segundo factor. El incremento 1 no lo comprobó.
  - Sin comprobar en el incremento 3; se comprueba aquí o se anota que sigue pendiente (T-16 recoge lo que exige dispositivos o correo reales): la passkey en las páginas de recuperación, la vuelta completa desde `/login` con la API, Firefox, Safari, la app de escritorio, un lector de pantalla y clientes de correo reales.
  - Hecho cuando: pasan los siete, la suite e2e completa sigue en verde en `oidc`, la comprobación manual está anotada y, tras ejecutarlo todo, los logs no contienen correos ni enlaces.
  - Resultado (27-12-2026): los siete escenarios pasan (21 de 21 en tres repeticiones en Chromium, y 7 de 7 en Firefox y en WebKit de Playwright, que no equivale a Safari).
    - Suite completa en `oidc`: la del implementador, 115 pasadas, 3 saltadas (propias de `local`) y **1 fallada**, `voz.spec.ts:261` «el indicador de quién habla»; la del `supervisor`, 116 pasadas, 3 saltadas y 0 falladas.
    - Esa prueba es intermitente: en la suite completa del `supervisor` pasa, y sola en un navegador nuevo falla, igual con el cliente web de `da6bdf3`. No la causa este plan. No se conoce la causa ni si afecta a usuarios reales. El usuario aceptó cerrar T-12 y dejarla para una tarea aparte: «acepto, cierra T-12 y dame los comandos de commit» ([intent.md](intent.md), D-36).
    - Hecho a mano con autenticador virtual: passkey cancelada (la contraseña no cambia), recuperación con passkey, «Cambiar contraseña» con TOTP y con passkey conservando la sesión tras la reconciliación (acortada a 1 min en la pila de pruebas), enlace abierto a los 926 s (rechazado) y vuelta completa desde `/login`.
    - Sin direcciones ni `key=ey` en los logs de Keycloak, gateway y API (el de la API, solo desde su última recreación en la pila de desarrollo).
    - Corrección en las pruebas: `escribirCredenciales` espera al formulario (en WebKit se saltaba el correo).
    - Siguen pendientes (T-16): escritorio, lector de pantalla, Safari, una passkey real y clientes de correo reales.
- [x] **T-13** Documentación.
  - Requisitos: RF-06, RF-11, RNF-02, RNF-03, RNF-04, RNF-06, RNF-07.
  - Archivos: `infra/PRODUCCION.md`, `infra/DESARROLLO-LOCAL.md`, `docs/referencia.md`, `README.md`, `AGENTS.md`. Los comentarios «no hay SMTP» de `KeycloakAdminClient.cs` e `IIdpAdminClient.cs` ya se corrigieron en el incremento 2.
  - Dependencias: T-12.
  - Pruebas unitarias: No aplica: son textos; se ejecuta el escáner de fugas.
  - Pruebas e2e: No aplica: son textos.
  - Hecho cuando:
    - la guía cubre proveedor, DNS, activación, comprobaciones, `--off`, ayuda a quien no tiene segundo factor y efecto en la vuelta atrás;
    - la guía dice que cambiar la contraseña SMTP exige `up -d --force-recreate keycloak` y un correo de prueba, porque un despliegue no la aplica;
    - la guía explica el servicio `keycloak-recovery`: `--check`, `--apply`, `--off`, sus códigos de salida, el indicador de contraseña y por qué hacen falta `--build` y `--no-deps`;
    - la guía dice que `--off` necesita el permiso temporal, cómo apagar la función por la consola en una urgencia, y que hay que apagarla antes de volver a una imagen de la API sin el comando;
    - la guía dice que el indicador de contraseña se exporta siempre antes de `keycloak-recovery`: sin él, con `SMTP_PASSWORD` pero sin `SMTP_USER`, el comando no avisa y configura el correo sin autenticación;
    - la guía da los comandos para crear y borrar el administrador temporal, y advierte de que:
      - **nunca** se ejecute `bootstrap-admin` dentro del contenedor en marcha;
      - la cuenta se borra aunque el bloque se interrumpa, porque tiene rol de administrador en `master`, y se confirma con dos señales, «Cuenta temporal borrada.» y «estado 401»: el 401 solo no basta;
      - antes hay que mirar la memoria libre: en local, Keycloak llegó a 668 MiB de 1 GiB durante el borrado (por muestreo y sin usuarios), y en el VPS está sin medir;
    - la guía explica el límite (2 o 3 recuperaciones cada 15 minutos por IP), el tope diario del proveedor, los riesgos asumidos (D-22 y D-23) y cómo buscar un fallo de envío en el log, que ya no lleva trazas;
    - la guía pide repetir la prueba de fuga en los logs al actualizar Keycloak;
    - la guía explica el cierre de sesiones de RF-06, que puede desplegarse antes que el resto:
      - entrar una vez justo después de desplegar: sin `auth_time` se rechazarían todas las entradas;
      - la detección empieza en la primera pasada completa, 5 minutos después de cada arranque, o más si Keycloak falla;
      - un restablecimiento hecho antes de desplegar no se detecta nunca; si hubo alguno sospechoso, `idp-admin revoke-all-sessions --yes`, que cierra las sesiones de todos;
      - restaurar una copia de Keycloak devuelve la contraseña anterior sin cerrar sesiones;
      - `idp-migrate --sync` cambia la fecha de las contraseñas: tras una vuelta a `local`, la primera comparación al regresar a `oidc` cerraría sesiones;
      - si se sospecha que alguien tiene también el segundo factor, se restablece además de la contraseña (`idp-admin mfa-reset`);
    - la guía dice que, tras ejecutar `--apply`, la entrada completa tiene que caber en 10 minutos, y que `--off` no lo cambia;
    - la guía avisa de que los correos que un administrador envíe desde Keycloak dicen «12 horas minutos»: es un error de la traducción de Keycloak, igual con todos los temas;
    - la frase «No hay recuperación por correo» queda corregida;
    - cada comando de la guía se ha ensayado en local o se marca como no ensayado;
    - en una pila de producción local, con Caddy, el recorrido no da violaciones de CSP y, con el gateway parado y después con Keycloak parado, el log de Caddy no contiene el valor de `key`.
  - Resultado (27-12-2026): comandos ensayados en una pila de producción local; `free -h` y la prueba de puerto contra un servidor real quedan marcados como no ensayados. Recorrido con Caddy sin violaciones de CSP (28 cargas) y sin `key` en su log con el gateway parado ni con Keycloak parado. El ensayo descubrió un fallo en los comandos que daba [plan.md](plan.md), que ahora remite a la guía: el borrado de la cuenta temporal imprime «Cuenta temporal borrada.», porque el «estado 401» solo no lo prueba. Con una cuenta de un intento anterior, `bootstrap-admin` sale con 0 sin cambiarla, el borrado falla y el 401 sale igual.
  - Retoques posteriores a la revisión final (T-14), solo en `infra/PRODUCCION.md` e `infra/DESARROLLO-LOCAL.md`: avisos previos en las secciones de despliegue, `< /dev/null` en los bloques de activar y apagar, las dos señales de borrado en los comentarios, `--off` en un bloque aparte y referencias corregidas.
    - El implementador ensayó los dos bloques en una pila aislada, como script y por tubería: se ejecutan todas las órdenes y la cuenta temporal se borra. Sin `< /dev/null`, por tubería, el bloque se paraba a medias con salida 0 y dejaba viva la cuenta.
    - Los revisó la sesión principal, no el `supervisor`.
- [x] **T-14** Revisión final del `supervisor`.
  - Requisitos: todos.
  - Archivos: ninguno.
  - Dependencias: T-12, T-13.
  - Pruebas unitarias: No aplica: es una revisión.
  - Pruebas e2e: No aplica: es una revisión.
  - Hecho cuando: el `supervisor` aprueba el conjunto.
  - Resultado (27-12-2026): **aprobado**, sin hallazgos obligatorios.
    - E2e completa en `oidc`: 116 pasadas, 3 saltadas, 0 falladas. Web: 791 de 791, `lint` y `build` limpios. Siete mutaciones, todas detectadas. Escáner sin hallazgos.
    - API: 1288 de 1290. Las dos que fallan pasan solas: una es `NpgsqlException` (D-32) y la otra, `Borrados_simultaneos_del_mismo_mensaje_con_adjuntos_no_dan_error`, probablemente por la misma causa, sin demostrar.
  - Sin comprobar: el VPS, un proveedor real y SMTP con TLS, Safari, la app de escritorio, un lector de pantalla, una passkey física, clientes de correo reales y el resultado unido con `main` (`git merge-tree` no da conflictos, pero no se ha compilado ni probado).

## 5. Activación en producción (la hace el usuario)

- [ ] **T-15** Proveedor de correo, DNS y versión de Compose del VPS.
  - Requisitos: RF-08, RF-11, RNF-02, RNF-03.
  - Archivos: ninguno en el repositorio (`infra/.env` del VPS).
  - Proveedor: Mailgun, elegido por el usuario el 27-12-2026 ([intent.md](intent.md), D-37).
  - Datos de su documentación, leída el 27-12-2026. **Nada está probado y no hay cuenta creada:**
    - SMTP de la región UE: `smtp.eu.mailgun.org`, puertos 465 (`SMTP_SECURITY=ssl`) y 587 (`starttls`). La región se elige por dominio, y en ella se guardan los mensajes y los registros.
    - Usuario y contraseña SMTP: por dominio, en «SMTP Credentials». La API key no hace falta.
    - Plan gratuito: 100 correos al día, que hacen de tope diario, 3000 al mes y 1 dominio propio.
    - SPF y DKIM son obligatorios, con los valores del panel. El MX solo sirve para recibir. DMARC se añade aparte si el dominio no lo tiene.
    - El seguimiento de clics y aperturas no se activa solo.
  - Recomendado, sin confirmar por el usuario:
    - región UE; puerto 465 y, si el VPS no sale por él, 587;
    - no pasar al plan Basic, que no tiene tope diario;
    - no crear el CNAME de seguimiento. Su documentación lo marca como obligatorio, y no se sabe si el dominio se verifica sin él;
    - si exige el MX, ponerlo solo en un subdominio, para no tocar los buzones que pueda tener el dominio.
  - Por confirmar, **la primera antes de tocar el VPS:**
    - **que la cuenta gratuita envíe a cualquier dirección.** La página de precios incluye un dominio propio, pero la ayuda dice que sin tarjeta registrada solo se envía a 5 «Authorized Recipients», y hay 8 usuarios. Se prueba enviando a una dirección no autorizada. Si la rechaza, el usuario decide entre registrar una tarjeta o pasar a Resend;
    - qué pasa al llegar a los 100 diarios. Quien pida un enlace verá el aviso normal aunque el envío falle (Q7);
    - cuánto guarda el plan gratuito: los registros, 1 día según los precios y al menos 2 según la documentación; el contenido, que incluye el enlace, sin confirmar.
  - Fuentes: [precios](https://www.mailgun.com/pricing/), [destinatarios autorizados](https://help.mailgun.com/hc/en-us/articles/217531258-Authorized-Recipients), [verificar el dominio](https://documentation.mailgun.com/docs/mailgun/user-manual/domains/domains-verify), [regiones](https://documentation.mailgun.com/docs/mailgun/api-reference/api-overview), [SMTP](https://documentation.mailgun.com/docs/mailgun/user-manual/sending-messages/send-smtp) y [seguimiento](https://documentation.mailgun.com/docs/mailgun/user-manual/tracking-messages/tracking-messages).
  - Dependencias: que el usuario elija dominio y remitente. Conviene empezar pronto por los plazos del DNS. La comprobación de Compose no espera a esa elección: va **antes de desplegar cualquier versión que incluya T-06**.
  - Pruebas unitarias: No aplica: es una gestión externa.
  - Pruebas e2e: No aplica: es una gestión externa.
  - Hecho cuando: el dominio está verificado con SPF, DKIM y DMARC, el seguimiento está desactivado, hay un tope diario, un correo de prueba llega a una dirección no autorizada de antemano, el VPS alcanza el servidor SMTP y su versión de Compose está anotada y admite `configs.content`, `network_mode: service:` y `run --build`.
- [ ] **T-16** Despliegue, activación y comprobación real.
  - Requisitos: RF-08, RF-10, RF-11, RNF-03, RNF-04, RNF-07.
  - Archivos: el resultado se anota en este `tasks.md`.
  - Pasos: los del incremento 5 de [plan.md](plan.md), con los comandos de `infra/PRODUCCION.md` («Activar»): Keycloak se recrea con `--force-recreate`, y el administrador temporal se crea en un contenedor aparte, tras comprobar la memoria libre del VPS, y la activación se hace con `keycloak-recovery` (`--check`, `--apply` y `--check`). Se anota la memoria del contenedor de Keycloak durante el borrado de la cuenta: en local llegó a 668 MiB de 1 GiB, y en el VPS está sin medir.
  - Dependencias: T-14, T-15 y el fin de la ventana de reversión (28-12-2026, D-14).
  - Pruebas unitarias: No aplica: es una operación en producción.
  - Pruebas e2e: No aplica en producción; el recorrido se hace a mano, también desde la app de escritorio. Se anota qué se probó de Safari, un lector de pantalla y una passkey en un dispositivo real, que nadie ha comprobado aún. Firefox solo se ha probado con Playwright (T-12).
  - Hecho cuando: el usuario recupera su propia contraseña con un correo real enviado por TLS, SPF, DKIM y DMARC pasan, los logs no contienen correos ni enlaces, el permiso temporal de administrador está borrado (se vieron «Cuenta temporal borrada.» y, en el último `--check`, «estado 401») y los usuarios están avisados.

## Trazabilidad requisito a tareas

T-14 revisa todos los requisitos y no se repite en la tabla.

| Requisito | Tareas |
|---|---|
| RF-01 Prueba de concepto y puerta | T-01, T-02 |
| RF-02 Pedir el enlace | T-10, T-12 |
| RF-03 Enlace de un solo uso y con caducidad | T-01, T-07, T-10, T-12 |
| RF-04 Segundo factor obligatorio | T-01, T-07, T-10, T-12 |
| RF-05 Contraseña nueva y nueva entrada | T-04, T-07, T-10, T-12 |
| RF-06 Cierre de las sesiones de la app | T-03, T-04, T-05, T-07, T-12, T-13 |
| RF-07 Correo de recuperación | T-11, T-12 |
| RF-08 SMTP y realm ya importado | T-06, T-07, T-09, T-15, T-16 |
| RF-09 Entorno local | T-06, T-07 |
| RF-10 Otro dispositivo y escritorio | T-10, T-12, T-16 |
| RF-11 Activación y apagado | T-06, T-07, T-13, T-15, T-16 |
| RNF-01 Sin enumeración | T-01, T-10, T-12 |
| RNF-02 Límites y abuso | T-08, T-09, T-13, T-15 |
| RNF-03 Privacidad y logs | T-01, T-03, T-06, T-08, T-09, T-11, T-13, T-15, T-16 |
| RNF-04 Secretos | T-06, T-07, T-09, T-13, T-16 |
| RNF-05 Pruebas | T-03, T-04, T-07, T-08, T-09, T-12 |
| RNF-06 Accesibilidad y CSP | T-10, T-13 |
| RNF-07 Despliegue y documentación | T-03, T-13, T-16 |
