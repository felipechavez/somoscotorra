# Recuperación de contraseña por correo: tareas

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [plan.md](plan.md)

Estado: plan aprobado por el usuario el 25-12-2026, sin empezar (0 de 16). Rama `feature/recuperacion-por-correo`, desde `da6bdf3`. Siguen pendientes la puerta tras la prueba de concepto (T-02) y elegir proveedor, dominio y remitente del correo (solo bloquea T-15 y T-16). Una casilla se marca solo cuando su «Hecho cuando» está comprobado. Los commits los ejecuta el usuario, en Conventional Commits y sin atribución a IA.

<!-- tablero: pendiente -->

## 0. Prueba de concepto y puerta

- [ ] **T-01** Prueba de concepto contra Keycloak 26.8.2 (Q1 a Q10).
  - Requisitos: RF-01, RF-03, RF-04, RNF-01, RNF-03.
  - Archivos: `.claude/plans/015-recuperacion-de-contrasena-por-correo/poc.md`; lo demás, desechable y fuera del repositorio.
  - Dependencias: ninguna (el uso de Mailpit está aceptado, D-17).
  - Pruebas unitarias: No aplica: es una comprobación manual con scripts desechables.
  - Pruebas e2e: No aplica todavía; los pasos se reutilizan en T-12.
  - Hecho cuando: cada pregunta tiene resultado y evidencia sin datos reales, y quedan anotados los identificadores de los pasos del flujo, las categorías de log y la versión y el digest de Mailpit.
- [ ] **T-02** Puerta: revisión del `supervisor` y visto bueno del usuario a los resultados.
  - Requisitos: RF-01.
  - Archivos: esta carpeta, si algo cambia.
  - Dependencias: T-01.
  - Pruebas unitarias: No aplica: es una revisión.
  - Pruebas e2e: No aplica: es una revisión.
  - Hecho cuando: el `supervisor` aprueba `poc.md`, el usuario da su visto bueno a los resultados (y decide si falla Q1, Q2 o Q3) y el plan queda ajustado.

## 1. La API cierra sesiones al cambiar la contraseña

- [ ] **T-03** Fecha del último cambio de contraseña y reconciliación.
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
- [ ] **T-04** Comprobación en el callback de entrada y en el cambio desde la app.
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
- [ ] **T-05** Revisión del `supervisor` del incremento 1.
  - Requisitos: RF-06.
  - Archivos: ninguno.
  - Dependencias: T-03, T-04.
  - Pruebas unitarias: No aplica: es una revisión.
  - Pruebas e2e: No aplica: es una revisión.
  - Hecho cuando: el `supervisor` aprueba el incremento.

## 2. SMTP, realm, entorno local y gateway

- [ ] **T-06** Variables SMTP, contraseña fuera del realm y Mailpit en local.
  - Requisitos: RF-08, RF-09, RF-11, RNF-03, RNF-04.
  - Archivos: `infra/docker-compose.yml`, `infra/docker-compose.prod.yml`, `infra/.env.example`, `infra/env.prod.example`, `infra/keycloak.Dockerfile` (si lo exige Q8), `infra/Caddyfile` (si lo exige Q6).
  - Dependencias: T-02.
  - Pruebas unitarias: No aplica: es configuración. Se comprueba `docker compose config` con y sin `SMTP_*`, el arranque sin ellas y el escáner de fugas.
  - Pruebas e2e: se cubre en T-12.
  - Hecho cuando: sin `SMTP_*` todo arranca como antes; Mailpit solo está en desarrollo y en `127.0.0.1`; y `SMTP_PASSWORD` no aparece en `keycloak.dump` (o queda documentado por Q8).
- [ ] **T-07** Script `apply-recovery.sh` y su uso en local.
  - Requisitos: RF-03, RF-04, RF-08, RF-09, RF-11, RNF-04.
  - Archivos: `infra/keycloak/apply-recovery.sh` (nuevo), `infra/keycloak.Dockerfile` y su `.dockerignore`, `infra/levantar-local.ps1`; `KeycloakRealTests.cs`, `Support/SharedKeycloak.cs`.
  - Dependencias: T-06.
  - Pruebas unitarias: en `KeycloakRealTests`, con el script ejecutado en el contenedor:
    - aplica todo en un realm recién importado; repetirlo no duplica nada;
    - `--check` antes y después; `--off`;
    - una variable vacía o `SMTP_SECURITY=none` fuera de local falla sin tocar el realm;
    - el flujo no incluye el paso que restablece el OTP, y los usuarios y sus credenciales no cambian;
    - la salida no contiene secretos.
  - Pruebas e2e: se cubre en T-12.
  - Hecho cuando: se cumplen los criterios de RF-08 y `levantar-local.ps1` se ejecuta dos veces seguidas sin errores.
- [ ] **T-08** Límite de la recuperación en el gateway.
  - Requisitos: RNF-02, RNF-03, RNF-05.
  - Archivos: `api/src/SomosCotorra.Gateway/appsettings.json`, `GatewayOptions.cs`, `Program.cs`; `api/tests/SomosCotorra.Gateway.Tests/RateLimitingTests.cs`, `RoutingTests.cs`, `LogPrivacyTests.cs`, `ConfigurationTests.cs`.
  - Dependencias: T-02 (rutas de Q10).
  - Pruebas unitarias:
    - éxito: 10 envíos pasan y llegan a Keycloak;
    - reglas: opciones no válidas impiden arrancar;
    - límites: el envío 11 da 429; los `GET` no cuentan; otra IP no se ve afectada;
    - errores: Keycloak caído da 502 sin query en los logs;
    - negativos: mayúsculas o `;x=1` en la ruta no evitan los límites; el límite de entrada no se gasta con la recuperación;
    - interacciones: el valor de `key` no aparece en ningún log.
  - Pruebas e2e: No aplica: las e2e corren con el límite desactivado.
  - Hecho cuando: se cumplen los criterios de RNF-02 y las pruebas del gateway están en verde.
- [ ] **T-09** Revisión del `supervisor` del incremento 2.
  - Requisitos: RF-08, RNF-02, RNF-03, RNF-04.
  - Archivos: ninguno.
  - Dependencias: T-06, T-07, T-08.
  - Pruebas unitarias: No aplica: es una revisión.
  - Pruebas e2e: No aplica: es una revisión.
  - Hecho cuando: el `supervisor` aprueba el incremento, con atención a secretos y logs.

## 3. Páginas y correo

- [ ] **T-10** Páginas del tema.
  - Requisitos: RF-02, RF-04, RF-05, RF-10, RNF-01, RNF-06.
  - Archivos: en `web/idp-theme/src/login/`: `KcPage.tsx`, `Template.tsx`, `i18n.ts`, `pages/Login.tsx`, `pages/Info.tsx`, `pages/LoginResetPassword.tsx` (nuevo), `pages/access.test.tsx`.
  - Dependencias: T-02.
  - Pruebas unitarias (Vitest):
    - «¿La olvidaste?» con la función activa, ausente con ella apagada y al reautenticar;
    - la página envía `username` a la acción de Keycloak, muestra el error en su campo y permite volver;
    - el aviso de correo enviado se anuncia con `role="status"` y no confirma que la cuenta exista;
    - la página de información sin URL enlaza a `/login`, y con URL sigue igual;
    - un solo `h1`, sin estilos en línea y todos los controles alcanzables con el teclado.
  - Pruebas e2e: se cubre en T-12.
  - Hecho cuando: las pruebas pasan, las de la app que comprueban la ausencia de «¿La olvidaste?» no han cambiado, y la imagen de Keycloak se construye.
- [ ] **T-11** Plantilla del correo y revisión del `supervisor` del incremento 3.
  - Requisitos: RF-07, RNF-03.
  - Archivos: `web/idp-theme/src/email/` (nuevo), `web/idp-theme/src/emailTheme.test.ts` (nuevo).
  - Dependencias: T-07, T-10.
  - Pruebas unitarias (Vitest, sobre los archivos): existen la versión HTML y la de texto; ninguna tiene URL externas, imágenes ni datos del usuario; todas las claves de texto existen en español.
  - Pruebas e2e: el contenido real se comprueba en T-12.
  - Hecho cuando: Mailpit muestra el correo con las dos versiones y el asunto correcto, y el `supervisor` aprueba el incremento.

## 4. E2e, documentación y revisión final

- [ ] **T-12** E2e de la recuperación.
  - Requisitos: RF-02 a RF-07, RF-10, RNF-01, RNF-05.
  - Archivos: `web/e2e/recuperacion.spec.ts` (nuevo), `web/e2e/keycloak.ts`.
  - Dependencias: T-05, T-09, T-11.
  - Pruebas unitarias: No aplica: la tarea son pruebas e2e.
  - Pruebas e2e: los siete escenarios de «Verificación» de [plan.md](plan.md). Se saltan fuera de `oidc`, como `keycloak.spec.ts`.
  - Hecho cuando: pasan los siete, la suite e2e completa sigue en verde en `oidc` y, tras ejecutarla, los logs no contienen correos ni enlaces.
- [ ] **T-13** Documentación.
  - Requisitos: RNF-02, RNF-03, RNF-06, RNF-07.
  - Archivos: `infra/PRODUCCION.md`, `infra/DESARROLLO-LOCAL.md`, `docs/referencia.md`, `README.md`, `AGENTS.md`; comentarios «no hay SMTP» de `KeycloakAdminClient.cs:63` e `IIdpAdminClient.cs:42`.
  - Dependencias: T-12.
  - Pruebas unitarias: No aplica: son textos; se ejecuta el escáner de fugas.
  - Pruebas e2e: No aplica: son textos.
  - Hecho cuando:
    - la guía cubre proveedor, DNS, activación, comprobaciones, `--off`, rotación de la contraseña SMTP, ayuda a quien no tiene segundo factor y efecto en la vuelta atrás;
    - la frase «No hay recuperación por correo» queda corregida;
    - cada comando de la guía se ha ensayado en local o se marca como no ensayado;
    - en una pila de producción local, con Caddy, el recorrido no da violaciones de CSP y, con Keycloak parado, el log de Caddy no contiene el valor de `key`.
- [ ] **T-14** Revisión final del `supervisor`.
  - Requisitos: todos.
  - Archivos: ninguno.
  - Dependencias: T-12, T-13.
  - Pruebas unitarias: No aplica: es una revisión.
  - Pruebas e2e: No aplica: es una revisión.
  - Hecho cuando: el `supervisor` aprueba el conjunto.

## 5. Activación en producción (la hace el usuario)

- [ ] **T-15** Proveedor de correo y DNS.
  - Requisitos: RF-08, RNF-02, RNF-03.
  - Archivos: ninguno en el repositorio (`infra/.env` del VPS).
  - Dependencias: que el usuario elija proveedor, dominio y remitente. Conviene empezar pronto por los plazos del DNS.
  - Pruebas unitarias: No aplica: es una gestión externa.
  - Pruebas e2e: No aplica: es una gestión externa.
  - Hecho cuando: el dominio está verificado con SPF, DKIM y DMARC, el seguimiento está desactivado, hay un tope diario y el VPS alcanza el servidor SMTP.
- [ ] **T-16** Despliegue, activación y comprobación real.
  - Requisitos: RF-08, RF-10, RF-11, RNF-03, RNF-07.
  - Archivos: el resultado se anota en este `tasks.md`.
  - Dependencias: T-14, T-15 y el fin de la ventana de reversión (28-12-2026, D-14).
  - Pruebas unitarias: No aplica: es una operación en producción.
  - Pruebas e2e: No aplica en producción; el recorrido se hace a mano, también desde la app de escritorio.
  - Hecho cuando: el usuario recupera su propia contraseña con un correo real, SPF, DKIM y DMARC pasan, los logs no contienen correos ni enlaces, el permiso temporal de administrador está borrado y los usuarios están avisados.

## Trazabilidad requisito a tareas

T-14 revisa todos los requisitos y no se repite en la tabla.

| Requisito | Tareas |
|---|---|
| RF-01 Prueba de concepto y puerta | T-01, T-02 |
| RF-02 Pedir el enlace | T-10, T-12 |
| RF-03 Enlace de un solo uso y con caducidad | T-01, T-07, T-12 |
| RF-04 Segundo factor obligatorio | T-01, T-07, T-10, T-12 |
| RF-05 Contraseña nueva y nueva entrada | T-04, T-10, T-12 |
| RF-06 Cierre de las sesiones de la app | T-03, T-04, T-05, T-12 |
| RF-07 Correo de recuperación | T-11, T-12 |
| RF-08 SMTP y realm ya importado | T-06, T-07, T-09, T-15, T-16 |
| RF-09 Entorno local | T-06, T-07 |
| RF-10 Otro dispositivo y escritorio | T-10, T-12, T-16 |
| RF-11 Activación y apagado | T-06, T-07, T-16 |
| RNF-01 Sin enumeración | T-01, T-10, T-12 |
| RNF-02 Límites y abuso | T-08, T-09, T-13, T-15 |
| RNF-03 Privacidad y logs | T-01, T-03, T-06, T-08, T-09, T-11, T-13, T-15, T-16 |
| RNF-04 Secretos | T-06, T-07, T-09 |
| RNF-05 Pruebas | T-03, T-04, T-08, T-12 |
| RNF-06 Accesibilidad y CSP | T-10, T-13 |
| RNF-07 Despliegue y documentación | T-03, T-13, T-16 |
