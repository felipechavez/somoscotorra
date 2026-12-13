# API gateway con YARP: tareas

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [plan.md](plan.md)

Estado: plan aprobado por el usuario con las decisiones por defecto; incremento 1 (T-01 a T-03) implementado y aprobado por el `supervisor`; incremento 2 (T-04 y T-05) implementado y aprobado por el `supervisor`; incremento 3 (T-06 y T-07) implementado y aprobado por el `supervisor`; incremento 4 (T-08 y T-09) implementado y aprobado por el `supervisor`; incremento 5 (T-10 a T-13) implementado y aprobado por el `supervisor`; incremento 6 (T-14 a T-16, documentación y verificación final) implementado, pendiente de su revisión. Notas: `Yarp.ReverseProxy` 2.3.0 sigue siendo la última estable (MIT, 2026-12-12), sin vulnerabilidades; `UseKestrel(0)` de `WebApplicationFactory` sirvió (hace falta el puerto 0, el por defecto es 5000); la validación del destino va tras `Build()` y antes de YARP. Requisito previo: a 2026-12-12 el T-19 del plan 004 sigue abierto (lo sabe el usuario; `tasks.md` del plan 004, líneas 5 y 186), sin conflicto en `api/SomosCotorra.slnx`, y no hay un incremento del plan 003 a medias. Rutas del gateway relativas a `api/src/SomosCotorra.Gateway/` y de sus pruebas a `api/tests/SomosCotorra.Gateway.Tests/`, salvo que se indique otra cosa. Verificación común **al cerrar cada incremento**, con Docker en marcha: `dotnet build api/SomosCotorra.slnx` sin avisos y `dotnet test api/SomosCotorra.slnx` en verde, sin cambios en `api/src/SomosCotorra.Api` ni en `api/tests/SomosCotorra.Api.Tests` (RNF-02). Toda prueba sigue RNF-01 (seis categorías, TUnit, `[NotInParallel(nameof(<Clase>))]`, sin `Skip` ni `Retry`) y usa datos ficticios. Los mensajes de commit siguen Conventional Commits, no llevan atribución a IA y los ejecuta el usuario.

## 1. Proyecto, enrutado y salud

- [x] **T-01** Comprobar versiones y crear los dos proyectos vacíos.
  - Requisitos: RF-01, RNF-03.
  - Archivos: `SomosCotorra.Gateway.csproj`, `Program.cs` mínimo, `SomosCotorra.Gateway.Tests.csproj`, `api/SomosCotorra.slnx`.
  - Dependencias: requisito previo del estado.
  - Hecho cuando: se han vuelto a comprobar en nuget.org la versión y la licencia de `Yarp.ReverseProxy` (2.3.0 o una estable posterior con MIT; si hay una posterior, se anota aquí), de TUnit 1.91.0, `Microsoft.AspNetCore.Mvc.Testing` y `Microsoft.AspNetCore.SignalR.Client` 10.0.16; `dotnet list api/src/SomosCotorra.Gateway package --vulnerable` no informa de nada; `dotnet build api/SomosCotorra.slnx` compila sin avisos; `dotnet test api/SomosCotorra.slnx` sigue en verde con las pruebas de la API.
- [x] **T-02** Soporte de pruebas: backend falso, fábrica con Kestrel real, puertos libres, log de prueba y límite de paralelismo.
  - Requisitos: RNF-01, RF-03 (preparación).
  - Archivos: `Support/FakeBackend.cs`, `Support/GatewayFactory.cs`, `Support/Ports.cs`, `Support/TestLogger.cs`, `Support/TestExecution.cs`.
  - Dependencias: T-01.
  - Hecho cuando: un caso mínimo (que se queda como `GatewayFactory` de humo en `RoutingTests` de T-03) arranca el gateway en Kestrel real con `UseKestrel()` contra el backend falso y hace una petición HTTP real; si `UseKestrel()` no sirve, se aplica la alternativa de plan.md (sobrescribir `CreateHost`) y se anota aquí; el log de prueba captura todos los niveles.
- [x] **T-03** Enrutado YARP, 404 del webhook, `/healthz` y validación del destino.
  - Requisitos: RF-02, RF-04, RF-08, RF-11 (destino), RNF-04 (`AddServerHeader`), RNF-05.
  - Archivos: `Program.cs`, `appsettings.json`, `appsettings.Development.json`, `Properties/launchSettings.json`, `RoutingTests.cs`, `HealthTests.cs`, `ConfigurationTests.cs`.
  - Dependencias: T-02.
  - Hecho cuando: pasan las pruebas de las categorías de RF-02, RF-04, RF-08 y RF-11 de la matriz de abajo; `ActivityTimeout` explícito en `appsettings.json`; la respuesta no lleva cabecera `Server`. **Revisión del `supervisor` del incremento 1.**

## 2. SignalR y errores del destino

- [x] **T-04** SignalR a través del gateway.
  - Requisitos: RF-03, RNF-05.
  - Archivos: `SignalRTests.cs`; `appsettings.json` solo si hace falta ajustar tiempos o versión HTTP.
  - Dependencias: T-03.
  - Hecho cuando: un cliente de SignalR conecta al hub de eco del backend falso a través del gateway con WebSockets y con long polling; el backend recibe el `access_token` ficticio en la negociación y en la conexión; una conexión WebSocket inactiva 20 s sigue viva; la prueba pasa tres veces seguidas.
- [x] **T-05** ProblemDetails ante errores del reenvío.
  - Requisitos: RF-07, RF-08 (`/health` con destino caído).
  - Archivos: `ForwarderErrors.cs`, `Program.cs` (`MapReverseProxy(pipeline => …)`), `ForwarderErrorTests.cs`, `HealthTests.cs`.
  - Dependencias: T-03.
  - Hecho cuando: destino caído → 502 ProblemDetails; backend lento con `ActivityTimeout` corto en la prueba → 504 ProblemDetails; un 500 del backend pasa con su propio cuerpo; ningún cuerpo de error contiene `http://`, el host de destino ni `Exception`; con destino caído `/healthz` da 200 y `/health` 502. **Revisión del `supervisor` del incremento 2.**

## 3. IP real y límite global

- [x] **T-06** Forwarded headers en el gateway y `X-Forwarded-For` limpio hacia la API.
  - Requisitos: RF-05.
  - Archivos: `GatewayOptions.cs` (`ForwardedHeadersSettings`), `Program.cs`, `appsettings.json` (transformaciones `X-Forwarded: Set` y `RequestHeaderRemove`), `ForwardedHeadersTests.cs`.
  - Dependencias: T-03.
  - Hecho cuando: pasan los seis criterios de RF-05 (proxy de confianza por IP, por red, no de confianza, desactivado, cadena de dos valores y arranque fallido sin proxies o con red no válida), y el backend no recibe `X-Original-For` ni `X-Original-Proto`.
- [x] **T-07** Límite global por IP.
  - Requisitos: RF-06, RF-11 (opciones del límite).
  - Archivos: `GatewayOptions.cs` (`GatewayRateLimitingOptions`), `Program.cs`, `RateLimitingTests.cs`.
  - Dependencias: T-06.
  - Hecho cuando: con `GlobalPermitLimit=3`, la 4.ª petición da 429 con el ProblemDetails de la API y el backend cuenta 3; dos IP reenviadas por un proxy de confianza tienen contadores separados; `Enabled=false` sin límite; `/healthz` responde con el límite agotado; valores no positivos impiden arrancar. **Revisión del `supervisor` del incremento 3.**

## 4. Logs y métricas

- [x] **T-08** Privacidad de logs.
  - Requisitos: RF-09, RNF-04.
  - Archivos: `LogPrivacy.cs`, `Program.cs`, `LogPrivacyTests.cs`.
  - Dependencias: T-04, T-05.
  - Hecho cuando: antes de activar el filtro, la prueba falla (demuestra que YARP registra la URL con `access_token`); con el filtro y la configuración en `Trace`, ninguna línea capturada contiene el token ficticio, el valor de `Authorization` ni `access_token=` tras una conexión al hub, una petición autenticada y otra contra un destino caído; una prueba unitaria de `LogPrivacy.Apply` comprueba que sustituye reglas específicas de proveedor.
- [x] **T-09** Métricas Prometheus por el puerto interno.
  - Requisitos: RF-10, RF-11 (opciones de métricas), RNF-03.
  - Archivos: `SomosCotorra.Gateway.csproj` (paquetes de OpenTelemetry), `GatewayOptions.cs` (`MetricsOptions`), `Program.cs`, `MetricsTests.cs`.
  - Dependencias: T-07.
  - Hecho cuando: pasan los cinco criterios de RF-10 (desactivado 404; puerto interno 200 con `http_route="/api/{**catch-all}"`; puerto público 404 sin reenviar; arranque fallido con puerto público; sin `203.0.113.` en la salida). **Revisión del `supervisor` del incremento 4.**

## 5. Contenedor e infraestructura

- [x] **T-10** Imagen del gateway.
  - Requisitos: RF-12.
  - Archivos: `api/gateway.Dockerfile`.
  - Dependencias: T-09.
  - Hecho cuando: `docker build -f api/gateway.Dockerfile api` termina bien; `id` en el contenedor no es `uid=0`; la imagen no contiene `SomosCotorra.Api.dll`; `docker build -f api/Dockerfile api` sigue funcionando.
- [x] **T-11** Compose local y comentario de Vite.
  - Requisitos: RF-13, RF-15, RNF-02.
  - Archivos: `infra/docker-compose.yml`, `web/.env.example`.
  - Dependencias: T-10.
  - Hecho cuando: `up -d --build` deja `gateway` y `api` sanos; `curl http://127.0.0.1:8080/health` y `curl http://127.0.0.1:8081/health` responden `{"status":"healthy"}`; con `RATE_LIMITING_ENABLED=false` y `AUTH_COOKIE_SECURE=false`, `npm run test:e2e` pasa completo (incluido `voz.spec.ts`) y `npm run build`, `npm run lint` y `npm test` de `web/` en verde.
- [x] **T-12** Compose de producción, Caddy y Prometheus.
  - Requisitos: RF-14, RNF-04.
  - Archivos: `infra/docker-compose.prod.yml`, `infra/Caddyfile`, `infra/prometheus.yml`.
  - Dependencias: T-11.
  - Hecho cuando: `docker compose -f infra/docker-compose.prod.yml config` es válido con un `.env` de ejemplo; en el stack de producción local (`*.localhost`), `/health` responde, el webhook da 404, el chat y la voz funcionan, el target `gateway` está `up` con el perfil `observabilidad`, `docker compose … logs --no-log-prefix gateway | jq -c .` lee cada línea como JSON (salvo las del arranque del runtime), y la API y el gateway ven la IP del cliente y no la del proxy anterior (comprobado con un log temporal no versionado o con el límite `auth` desde dos orígenes). El gateway no recibe ningún secreto en el compose.
- [x] **T-13** CI.
  - Requisitos: RF-16.
  - Archivos: `.github/workflows/ci.yml`.
  - Dependencias: T-10.
  - Hecho cuando: el job `imagenes` tiene el paso `Gateway`; el comentario del job `api` menciona las pruebas del gateway; el YAML es válido. **Revisión del `supervisor` del incremento 5.**

## 6. Documentación y cierre

- [x] **T-14** README e `infra/PRODUCCION.md`.
  - Requisitos: RF-17.
  - Archivos: `README.md` (secciones «Infraestructura local», «API sin contenedor», «Pruebas», «Cliente web» y el párrafo del límite de peticiones), `infra/PRODUCCION.md` (stack, IP real, logs, métricas, comprobaciones, restauración y escalado con afinidad).
  - Dependencias: T-12, T-13.
  - Hecho cuando: los comandos documentados se han ejecutado; la cadena Caddy → gateway → API con sus IP fijas está explicada; no hay datos reales.
- [x] **T-15** Plan de arquitectura, `AGENTS.md` y skill de pruebas.
  - Requisitos: RF-17.
  - Archivos: `plan-arquitectura-y-fases.md` (tabla y «Próximo sprint»), `AGENTS.md` (estado, tabla de carpetas y comandos), `.claude/skills/pruebas-api/SKILL.md`.
  - Dependencias: T-14.
  - Hecho cuando: «API gateway con YARP» aparece tachado y hecho como `plan-arquitectura-y-fases.md:85`; `AGENTS.md` describe el gateway en `api/`; la skill indica el proyecto de pruebas del gateway y que no necesita Docker.
- [x] **T-16** Verificación final.
  - Requisitos: RNF-01, RNF-02, RNF-06, RF-17.
  - Archivos: ninguno (solo esta casilla y la línea de estado).
  - Dependencias: T-15.
  - Hecho cuando: `dotnet test api/SomosCotorra.slnx` pasa tres veces seguidas; `node .githooks/scan-leaks.mjs --all` y `node --test .githooks/tests/hooks.test.mjs` en verde; `git diff --stat` no toca `api/src/SomosCotorra.Api` ni `api/tests/SomosCotorra.Api.Tests`; la matriz de categorías está completa. **Revisión del `supervisor` del incremento 6.**

## Matriz de categorías de pruebas (RNF-01)

Categorías: 1 camino exitoso, 2 validaciones y reglas, 3 casos límite, 4 errores y excepciones, 5 comportamientos negativos, 6 interacciones y dependencias.

| Requisito | Clase | 1 | 2 | 3 | 4 | 5 | 6 |
|---|---|---|---|---|---|---|---|
| RF-02 | `RoutingTests` | `POST /api/eco` con cuerpo, query y cabeceras | `Set-Cookie` intacta | ruta con caracteres codificados y query repetida; cuerpo vacío | 401/404/409/500 del backend pasan tal cual | — (ver RF-04) | el backend recibe exactamente lo enviado |
| RF-03 | `SignalRTests` | invocación por WebSockets | long polling | conexión inactiva 20 s | backend que cierra la conexión: el cliente ve el cierre | — | `access_token` llega en negociación y conexión |
| RF-04 | `RoutingTests` | `/api/livekit/webhooks` sí se reenvía | precedencia de la ruta literal | `/api/livekit/webhook/x` | — | webhook, `/`, `/desktop/…`, `/assets/…`, `/apix`: 404 | el contador del backend no cambia |
| RF-05 | `ForwardedHeadersTests` | proxy de confianza por IP | por red; arranque fallido sin proxies | cadena de dos valores | red no válida impide arrancar | proxy no de confianza y opción desactivada ignoran la cabecera | el backend recibe `X-Forwarded-For` limpio y sin `X-Original-*` |
| RF-06 | `RateLimitingTests` | peticiones bajo el límite llegan | contadores por IP | la N-ésima pasa y la N+1 no | valores no positivos impiden arrancar | 429 sin reenviar; desactivado sin límite | `/healthz` exento; contador del backend |
| RF-07 | `ForwarderErrorTests` | — | 500 del backend no se reescribe | tiempo agotado → 504 | destino caído → 502 | el cuerpo no filtra URL ni excepción | el error lo detecta `IForwarderErrorFeature` |
| RF-08 | `HealthTests` | `/healthz` 200 | `/health` reenviado | — | destino caído: `/healthz` 200 y `/health` 502 | `/healthz` no se reenvía | — |
| RF-09 | `LogPrivacyTests` | logs del gateway capturados | configuración en `Trace` no lo reactiva | reglas por proveedor sustituidas | destino caído sin URL en el log | ningún token ni `access_token=` | proveedor de log de prueba |
| RF-10 | `MetricsTests` | puerto interno 200 | puerto igual a un público impide arrancar | — | — | puerto público 404 y desactivado 404 | sin IP de clientes en la salida; ruta como plantilla |
| RF-11 | `ConfigurationTests` | configuración válida arranca | destino vacío o no URL | `ftp://` | arranque fallido con mensaje claro | — | — |

Las celdas «—» no aplican a ese requisito; las categorías 1 a 5 quedan cubiertas en conjunto por el componente (gateway), como exige `.claude/skills/pruebas-api/SKILL.md:10`.

## Trazabilidad requisito a tareas

| Requisito | Tareas |
|---|---|
| RF-01 | T-01 |
| RF-02 | T-03 |
| RF-03 | T-02, T-04 |
| RF-04 | T-03 |
| RF-05 | T-06 |
| RF-06 | T-07 |
| RF-07 | T-05 |
| RF-08 | T-03, T-05 |
| RF-09 | T-08 |
| RF-10 | T-09 |
| RF-11 | T-03, T-07, T-09 |
| RF-12 | T-10 |
| RF-13 | T-11 |
| RF-14 | T-12 |
| RF-15 | T-11 |
| RF-16 | T-13 |
| RF-17 | T-14, T-15, T-16 |
| RNF-01 | T-02 a T-09, T-16 |
| RNF-02 | T-11, T-16 |
| RNF-03 | T-01, T-09 |
| RNF-04 | T-03, T-08, T-12 |
| RNF-05 | T-03, T-04 |
| RNF-06 | T-16 |
