# API gateway con YARP: plan técnico

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [tasks.md](tasks.md)

Las rutas del gateway son relativas a `api/src/SomosCotorra.Gateway/`, las de sus pruebas a `api/tests/SomosCotorra.Gateway.Tests/` y las de la API a `api/src/SomosCotorra.Api/`, salvo que se indique otra cosa.

## Hechos del código que condicionan el diseño

**Enrutado actual**

- Caddy reenvía a la API solo `/api/*`, `/hubs/*` y `/health` (`infra/Caddyfile:92-96`, `reverse_proxy api:8080`). Responde 404 al webhook de LiveKit (`infra/Caddyfile:79-83`) y a `/metrics` (`:85-90`). Todo lo demás (web, `/desktop/`, LiveKit, MinIO, TURN) no toca la API (`:98-165`).
- Web y API comparten origen en producción (`infra/Caddyfile:61`) y en desarrollo (proxy de Vite, `web/vite.config.ts:12-18`, destino `VITE_API_TARGET` o `http://localhost:8080`, `:7`). Por eso la API no tiene CORS: el único CORS es el del bucket de MinIO (`Attachments/ObjectStorage.cs:75-97`). La CSP la pone Caddy (`infra/Caddyfile:75`).
- LiveKit llama al webhook directamente por la red interna: `http://api:8080/api/livekit/webhook` (`infra/livekit.yaml:15`, `infra/livekit.prod.yaml:24`).
- El cliente de SignalR negocia y usa los transportes por defecto (`web/src/realtime/hub.ts:84-88`, sin `skipNegotiation`). El hub está en `/hubs/chat` (`Program.cs:304`) y recibe el JWT en `access_token` solo bajo `/hubs` (`Program.cs:179-188`).

**IP real y límites**

- Cadena de producción: layer4 (443) → PROXY protocol v2 → Caddy HTTP (5443, solo acepta PROXY desde loopback) (`infra/Caddyfile:11-22`, `:28-45`). Caddy escribe `X-Forwarded-For` y la API confía solo en la IP fija de Caddy (`infra/docker-compose.prod.yml:41-42`, `:75-77`; `infra/PRODUCCION.md:50-58`).
- La subred es `172.29.240.0/24` y los contenedores sin IP fija reciben direcciones de `172.29.240.128/25` (`infra/docker-compose.prod.yml:243-247`): `172.29.240.3` está libre para el gateway.
- La API aplica `UseForwardedHeaders` (`XForwardedFor | XForwardedProto`, sin los proxies por defecto) antes de la autenticación y del limitador, solo si `ForwardedHeaders:Enabled` (`Program.cs:42-58`, `:275-277`), y no arranca si se activa sin proxies válidos (`:44-49`). Lo prueba `api/tests/SomosCotorra.Api.Tests/ForwardedHeadersTests.cs:41-113`.
- Límites de la API: política `auth` por IP en `/api/auth` y seis políticas por usuario (`sub`) después de la autenticación (`Program.cs:196-239`; opciones en `Common/Options.cs:24-55`). El 429 es un ProblemDetails con título «Demasiadas peticiones» (`Program.cs:230-238`). En local se desactiva con `RATE_LIMITING_ENABLED` (`infra/docker-compose.yml:19`, `infra/.env.example:26-28`); en producción va fijo a `true` (`infra/docker-compose.prod.yml:73`).

**Observabilidad y privacidad**

- `RequestLogPrivacy.Apply` fija `Microsoft.AspNetCore.Hosting.Diagnostics` en Warning para todos los proveedores en un `PostConfigure`, porque la URL del hub lleva el JWT (`Common/RequestLogPrivacy.cs:5-29`, `Program.cs:31-34`).
- YARP registra en Information, en la categoría `Yarp.ReverseProxy.Forwarder.HttpForwarder`, la URL de destino de cada petición reenviada («Proxying to …»; código fuente de YARP, no del repositorio: lo confirma la prueba de T-08 con el filtro desactivado antes de activarlo). En `/hubs` esa URL lleva `access_token`: el gateway necesita una regla equivalente a `RequestLogPrivacy` para `Yarp.ReverseProxy`.
- Logs JSON por variables de entorno (`infra/docker-compose.prod.yml:91-94`).
- Métricas: OpenTelemetry + Prometheus, solo por el puerto interno 9464; la API no arranca si `Metrics:Port` está en `PublicPorts` (`Program.cs:59-63`, `:241-253`, `:268-273`; `Common/Options.cs:79-91`; prueba en `api/tests/SomosCotorra.Api.Tests/MetricsTests.cs`). Prometheus raspa `api:9464` (`infra/prometheus.yml:8-12`).
- `/health` de la API comprueba la base de datos y responde `{"status":"healthy"}` o 503 (`Program.cs:285-289`). Los healthchecks de Docker usan `bash` y `/dev/tcp` porque la imagen `aspnet` no trae `curl` (`infra/docker-compose.yml:35-40`).

**Proyecto, imagen y CI**

- `api/SomosCotorra.slnx:1-8` tiene un proyecto en `/src/` y uno en `/tests/`. `SomosCotorra.Api.csproj` usa `net10.0`, `TreatWarningsAsErrors` y los paquetes de OpenTelemetry `1.21.0` y `1.21.0-beta.1`.
- `api/Dockerfile:1-15`: contexto `api/`, SDK `10.0.405` y aspnet `10.0.16` fijados por digest, `USER app`, puerto 8080. `api/.dockerignore:3` excluye `tests/`.
- `SomosCotorra.Api.Tests.csproj` usa `TUnit.Engine` y `TUnit.Assertions` 1.91.0, `Microsoft.AspNetCore.Mvc.Testing` y `Microsoft.AspNetCore.SignalR.Client` 10.0.16. El paralelismo se limita a los núcleos (`Support/TestExecution.cs:1-9`). `global.json` activa Microsoft.Testing.Platform. SDK local: 10.0.403 y 10.0.405 (`dotnet --list-sdks`).
- CI: `dotnet build api/SomosCotorra.slnx` y `dotnet test api/SomosCotorra.slnx --no-build` (`.github/workflows/ci.yml:36-39`); imágenes en el job `imagenes` (`:112-124`).
- `infra/restore.sh:116` para la API y `:137` la vuelve a arrancar.

**Versión de YARP (nuget.org, 2026-12-11)**

- `Yarp.ReverseProxy` 2.3.0 es la última versión estable (después de 2.2.0; no hay 2.4 ni 3.x). Licencia MIT, publicada el 2025-02-27. Dependencias para `net6.0`, `net7.0` y `net8.0` (en `net8.0` solo `System.IO.Hashing` 8.0.0). No declara `net10.0`, así que .NET 10 usa el recurso de `net8.0`.

## 1. Incremento 1: proyecto, enrutado y salud

### Proyectos (T-01)

- `SomosCotorra.Gateway.csproj`: `Microsoft.NET.Sdk.Web`, `net10.0`, `Nullable`, `ImplicitUsings`, `TreatWarningsAsErrors`, `RootNamespace` `SomosCotorra.Gateway`, y `Yarp.ReverseProxy` 2.3.0.
- `SomosCotorra.Gateway.Tests.csproj`: `Microsoft.NET.Sdk`, `net10.0`, `IsPackable=false`, `TreatWarningsAsErrors`, con TUnit 1.91.0, `Microsoft.AspNetCore.Mvc.Testing` y `Microsoft.AspNetCore.SignalR.Client` 10.0.16, y referencia al gateway.
- Ambos en `api/SomosCotorra.slnx`. Antes se comprueban otra vez en nuget.org las versiones y licencias, y `dotnet list package --vulnerable`.

### Soporte de pruebas (T-02)

- `Support/FakeBackend.cs`: un `WebApplication` en Kestrel (`http://127.0.0.1:0`) que hace de API:
  - `/{**path}` de eco: devuelve método, ruta, query, cuerpo y las cabeceras recibidas que interesan a las pruebas (`Authorization` solo como «presente/ausente» en la salida a log, nunca su valor);
  - `/api/status/{code}` con un ProblemDetails propio, `/api/cookie` con `Set-Cookie`, `/api/slow` con espera configurable y `/health`;
  - un hub `/hubs/chat` con un método `Echo(string)` y registro del `access_token` recibido;
  - un contador de peticiones y la última petición recibida.
- `Support/GatewayFactory.cs`: `WebApplicationFactory<Program>` con `Settings` (diccionario, como `ApiFactory`), destino apuntando al backend falso, un proveedor de log de prueba que guarda todo (nivel `Trace`) y **Kestrel real** en `127.0.0.1:0` (WebSockets y IP remota reales). YARP no puede reenviar WebSockets desde `TestServer` (no ofrece la característica de upgrade).
  - .NET 10 añade `UseKestrel()` a `WebApplicationFactory`. Se valida en T-02 con un caso mínimo. Si no sirve, la alternativa es el patrón de sobrescribir `CreateHost` para arrancar el host con Kestrel.
- `Support/Ports.cs`: obtiene un puerto libre (abrir y cerrar un `TcpListener`) para el destino caído y para el puerto interno de métricas.
- `Support/TestExecution.cs`: `[assembly: ParallelLimiter<ProcessorCountLimit>]`, como `api/tests/SomosCotorra.Api.Tests/Support/TestExecution.cs:1-9`. Cada clase lleva `[NotInParallel(nameof(<Clase>))]`.

### Enrutado y salud (T-03)

- `appsettings.json`, sección `ReverseProxy`:
  - rutas `api` (`/api/{**catch-all}`), `hubs` (`/hubs/{**catch-all}`) y `health` (`/health`), todas al clúster `api`;
  - transformaciones de cada ruta: `X-Forwarded: Set` (sustituye los valores entrantes por los ya resueltos) y `RequestHeaderRemove` de `X-Original-For` y `X-Original-Proto` (los añade `UseForwardedHeaders`; incremento 3);
  - clúster `api` con un destino `primary`, `HttpRequest.Version` `1.1`, `VersionPolicy` `RequestVersionOrLower` y `ActivityTimeout` `00:01:40` explícito (RNF-05: mayor que los 15 s del keep-alive y los 90 s del long polling de SignalR).
- `appsettings.Development.json`: destino `http://localhost:5282/` (perfil `http` de la API, `api/src/SomosCotorra.Api/Properties/launchSettings.json`). `Properties/launchSettings.json`: `http://localhost:5280`.
- `Program.cs`:
  - `builder.WebHost.ConfigureKestrel(o => o.AddServerHeader = false)`;
  - validación al arrancar de la dirección del destino (URL absoluta `http`/`https`; RF-11);
  - `AddReverseProxy().LoadFromConfig(config.GetSection("ReverseProxy"))`;
  - `MapGet("/healthz", …)` con `{"status":"healthy"}`, sin dependencias (RF-08);
  - `Map("/api/livekit/webhook")` y `Map("/api/livekit/webhook/{**rest}")` que responden 404. Ganan a `/api/{**catch-all}` por precedencia de rutas (segmentos literales); lo fija una prueba (RF-04);
  - `MapReverseProxy()`.
- Sin ruta para `/metrics`, `/`, `/desktop/*` ni `/assets/*`: 404 sin reenviar.

### Pruebas del incremento

- `RoutingTests.cs` (RF-02, RF-04), `HealthTests.cs` (RF-08) y `ConfigurationTests.cs` (RF-11, destino). Matriz de categorías en [tasks.md](tasks.md).

## 2. Incremento 2: SignalR y errores del destino

### SignalR (T-04)

- No requiere código nuevo si T-03 está bien: YARP reenvía WebSockets (upgrade de HTTP/1.1) y las peticiones de SSE y long polling sin configuración adicional.
- `SignalRTests.cs`: conexión con WebSockets y con long polling, `access_token` intacto en la negociación y en la conexión, y conexión inactiva 20 s que sigue viva. Si algo falla, el ajuste va en `appsettings.json` (tiempos o versión HTTP), no en la API.

### Errores del destino (T-05)

- `ForwarderErrors.cs`: middleware del pipeline de YARP (`MapReverseProxy(pipeline => …)`). Después de `next()`, si existe `IForwarderErrorFeature` y la respuesta no ha empezado, escribe un ProblemDetails:
  - `ForwarderError.RequestTimedOut` → 504, «Tiempo de espera agotado»;
  - cualquier otro error → 502, «Servicio no disponible»;
  - sin URL de destino, excepción ni pila en el cuerpo.
- Si la respuesta de la API ya empezó (error a mitad de cuerpo o de WebSocket), no se toca: la conexión se corta, como hoy con Caddy.
- `ForwarderErrorTests.cs` (RF-07).

## 3. Incremento 3: IP real y límite global

### Cabeceras reenviadas (T-06)

- `GatewayOptions.cs`: copia de `ForwardedHeadersSettings` (`Common/Options.cs:61-72`) con la misma validación (`Program.cs:44-58`).
- `Program.cs`: si `ForwardedHeaders:Enabled`, `UseForwardedHeaders()` al principio del pipeline, antes de `UseRouting()`, del limitador y de YARP. `ForwardLimit` 1, como la API.
- Resultado: `HttpContext.Connection.RemoteIpAddress` es la IP del cliente; la transformación `X-Forwarded: Set` de YARP la envía a la API como único valor de `X-Forwarded-For`, y `X-Forwarded-Proto` con el esquema resuelto (`https` en producción).
- `ForwardedHeadersTests.cs` (RF-05). Con Kestrel real, el cliente de prueba conecta desde `127.0.0.1`: «proxy de confianza» es `KnownProxies:0=127.0.0.1` y «no de confianza», `198.51.100.99`.

### Límite global por IP (T-07)

- `GatewayOptions.cs`: `GatewayRateLimitingOptions` en la sección `RateLimiting` (`Enabled` true, `GlobalPermitLimit` 600, `GlobalWindowSeconds` 60), validada al arrancar si está activa.
- `Program.cs`: `AddRateLimiter` con `GlobalLimiter` = `PartitionedRateLimiter.Create` por `RemoteIpAddress` (ventana fija, `QueueLimit` 0); `GetNoLimiter` si está desactivado. `OnRejected` escribe el mismo ProblemDetails que la API (`Program.cs:230-238`). `UseRateLimiter()` después de `UseRouting()` para respetar `DisableRateLimiting()` en `/healthz`.
- Las políticas de la API no se tocan (decisión por defecto 2 de [intent.md](intent.md)).
- `RateLimitingTests.cs` (RF-06).

## 4. Incremento 4: logs y métricas

### Logs sin PII (T-08)

- `LogPrivacy.cs`: como `RequestLogPrivacy` (`Common/RequestLogPrivacy.cs:19-29`), pero para dos categorías: `Microsoft.AspNetCore.Hosting.Diagnostics` y `Yarp.ReverseProxy`. Quita las reglas existentes de esas categorías y añade Warning general y por proveedor. Se registra con `builder.Services.PostConfigure<LoggerFilterOptions>(LogPrivacy.Apply)`.
- El gateway no añade logs propios con URL, cabeceras ni cuerpos.
- `LogPrivacyTests.cs` (RF-09), con valores ficticios de token generados por la prueba.

### Métricas (T-09)

- `GatewayOptions.cs`: copia de `MetricsOptions` (`Common/Options.cs:79-91`) y su validación (`Program.cs:59-63`).
- Paquetes `OpenTelemetry.Extensions.Hosting` 1.21.0 y `OpenTelemetry.Exporter.Prometheus.AspNetCore` 1.21.0-beta.1.
- `Program.cs`: como `Program.cs:245-253` de la API, con los meters `Microsoft.AspNetCore.Hosting`, `Microsoft.AspNetCore.Server.Kestrel`, `Microsoft.AspNetCore.RateLimiting`, `System.Net.Http` y `System.Runtime`, y `UseOpenTelemetryPrometheusScrapingEndpoint` solo para `/metrics` en `Metrics:Port` (como `Program.cs:268-273`), antes del limitador.
- `MetricsTests.cs` (RF-10): dos puertos reales (el público y el interno de `Ports.cs`) o el filtro de puerto local de `api/tests/SomosCotorra.Api.Tests/MetricsTests.cs:76-87`.

## 5. Incremento 5: contenedor e infraestructura

### Imagen (T-10)

- `api/gateway.Dockerfile` (contexto `api/`): mismas imágenes y digest que `api/Dockerfile:2` y `:9`; `COPY` y `restore`/`publish` solo de `src/SomosCotorra.Gateway/`; `USER app`, `ASPNETCORE_HTTP_PORTS=8080`, `EXPOSE 8080`, `ENTRYPOINT ["dotnet", "SomosCotorra.Gateway.dll"]`. Usa `api/.dockerignore` (excluye `tests/`, `bin/` y `obj/`).

### Compose local y Vite (T-11)

- `infra/docker-compose.yml`:
  - servicio `gateway` (`build: context: ../api, dockerfile: gateway.Dockerfile`), `depends_on: api: condition: service_healthy`, `ports: "127.0.0.1:8080:8080"`, `ReverseProxy__Clusters__api__Destinations__primary__Address: http://api:8080/`, `RateLimiting__Enabled: ${RATE_LIMITING_ENABLED:-true}`, healthcheck como el de la API pero contra `/healthz`, `restart: unless-stopped`;
  - `api`: `ports: "127.0.0.1:8081:8080"`.
- Sin forwarded headers en local (como hoy): Vite no añade `X-Forwarded-For` y el gateway no tiene IP fija.
- `web/.env.example:1`: el comentario indica que el destino por defecto es el gateway.

### Compose de producción, Caddy y Prometheus (T-12)

- `infra/docker-compose.prod.yml`:
  - servicio `gateway` con `networks.default.ipv4_address: 172.29.240.3`, sin `ports`, `depends_on: api` sana, destino `http://api:8080/`, `ForwardedHeaders__Enabled: "true"`, `ForwardedHeaders__KnownProxies__0: 172.29.240.2`, `RateLimiting__Enabled: "true"`, logs JSON (las tres variables de `:91-94`), `ASPNETCORE_HTTP_PORTS: "8080;9464"`, `Metrics__Enabled: "true"`, `Metrics__Port: "9464"`, healthcheck `/healthz` y `logging: *default-logging`;
  - `api`: `ForwardedHeaders__KnownProxies__0: 172.29.240.3` y el comentario de `:75` actualizado (confía en el gateway);
  - `caddy`: `depends_on: gateway` sana en lugar de `api`; el comentario de `:41` (IP fija de Caddy) pasa a decir que es la única en la que confía el gateway;
  - comentario de la subred (`:243-245`): al cambiarla hay que tocar también la IP del gateway y los dos `KnownProxies`.
- `infra/Caddyfile:92-96`: `reverse_proxy gateway:8080` y comentario. Las reglas de `:79-90` se mantienen.
- `infra/prometheus.yml`: job `gateway` con `gateway:9464`.

### CI (T-13)

- `.github/workflows/ci.yml`, job `imagenes`: paso `Gateway` con `docker build -f api/gateway.Dockerfile api`. Los comandos del job `api` no cambian; se actualiza su comentario para mencionar las pruebas del gateway (sin Docker).

## 6. Incremento 6: documentación y cierre

- README, `infra/PRODUCCION.md`, `plan-arquitectura-y-fases.md`, `AGENTS.md` y `.claude/skills/pruebas-api/SKILL.md` según RF-17 (T-14, T-15). `.claude/skills/` está hoy sin versionar (`git status`): el cambio se entrega igual y el usuario decide el commit.
- Verificación final (T-16).

## Archivos afectados

| Archivo | Cambio |
|---|---|
| `api/src/SomosCotorra.Gateway/SomosCotorra.Gateway.csproj` | Nuevo |
| `api/src/SomosCotorra.Gateway/Program.cs` | Nuevo: pipeline, YARP, validaciones, `/healthz`, 404 del webhook |
| `api/src/SomosCotorra.Gateway/GatewayOptions.cs` | Nuevo: `ForwardedHeadersSettings`, `MetricsOptions` y `GatewayRateLimitingOptions` |
| `api/src/SomosCotorra.Gateway/LogPrivacy.cs` | Nuevo |
| `api/src/SomosCotorra.Gateway/ForwarderErrors.cs` | Nuevo |
| `api/src/SomosCotorra.Gateway/appsettings.json`, `appsettings.Development.json` | Nuevos: rutas, clúster y logs |
| `api/src/SomosCotorra.Gateway/Properties/launchSettings.json` | Nuevo |
| `api/tests/SomosCotorra.Gateway.Tests/SomosCotorra.Gateway.Tests.csproj` | Nuevo |
| `api/tests/SomosCotorra.Gateway.Tests/Support/{FakeBackend,GatewayFactory,Ports,TestExecution,TestLogger}.cs` | Nuevos |
| `api/tests/SomosCotorra.Gateway.Tests/{Routing,Health,Configuration,SignalR,ForwarderError,ForwardedHeaders,RateLimiting,LogPrivacy,Metrics}Tests.cs` | Nuevos |
| `api/SomosCotorra.slnx` | Dos proyectos más |
| `api/gateway.Dockerfile` | Nuevo |
| `infra/docker-compose.yml` | Servicio `gateway`; la API pasa a 8081 |
| `infra/docker-compose.prod.yml` | Servicio `gateway`; `KnownProxies` de la API; `depends_on` de Caddy; comentarios |
| `infra/Caddyfile` | `reverse_proxy gateway:8080` |
| `infra/prometheus.yml` | Job `gateway` |
| `web/.env.example` | Comentario |
| `.github/workflows/ci.yml` | Paso de imagen del gateway y comentario |
| `README.md`, `infra/PRODUCCION.md`, `plan-arquitectura-y-fases.md`, `AGENTS.md`, `.claude/skills/pruebas-api/SKILL.md` | Documentación |

No cambian: `api/src/SomosCotorra.Api/**`, `api/tests/SomosCotorra.Api.Tests/**`, `api/Dockerfile`, `web/src/**`, `web/vite.config.ts`, `desktop/**`, `infra/livekit*.yaml`, `infra/backup*.sh`, `infra/restore.sh` y `global.json`.

## Riesgos y mitigación

| Riesgo | Mitigación |
|---|---|
| YARP registra en Information la URL de destino, con `access_token` en `/hubs`: el JWT acabaría en los logs | `LogPrivacy` fija `Yarp.ReverseProxy` en Warning para todos los proveedores sin que la configuración lo pueda bajar; `LogPrivacyTests` lo comprueba con configuración en `Trace` (RF-09) |
| Cadena de IP mal configurada: la API vería la IP del gateway y todos los usuarios compartirían el contador de `auth` (20 por minuto), bloqueando a todos | IP fija del gateway; la API confía solo en ella y el gateway solo en Caddy; pruebas de RF-05; comprobación en el stack de producción local (RF-14); explicación en `infra/PRODUCCION.md` |
| Límite global demasiado bajo para varios usuarios tras la misma IP (NAT doméstico) o para listas con muchos avatares | 600 por minuto y por IP, configurable; métrica `aspnetcore_rate_limiting_requests_total` del gateway para ajustarlo; pregunta abierta |
| `Yarp.ReverseProxy` 2.3.0 es de febrero de 2025 y solo declara hasta `net8.0`; un aviso de NuGet Audit sobre una dependencia transitiva rompería la compilación (`TreatWarningsAsErrors`) | Se comprueba en T-01 (`dotnet list package --vulnerable` y compilación limpia); si hay aviso, se consulta al usuario antes de fijar una versión transitiva |
| `WebApplicationFactory.UseKestrel()` no se comporta como se espera | Spike en T-02; alternativa: sobrescribir `CreateHost` para arrancar Kestrel real |
| YARP no reenvía WebSockets desde `TestServer` | Las pruebas usan Kestrel real (T-02) |
| Escalar la API a varias instancias rompería SignalR sin afinidad, aunque haya backplane | Fuera de alcance; documentado en `infra/PRODUCCION.md` (afinidad de sesión de YARP o `skipNegotiation` con WebSockets) |
| Mover la API local a 8081 rompe scripts propios que la llamen directamente | Las e2e y Vite van al 8080 (gateway); README actualizado; la API sigue accesible en 8081 |
| Durante `infra/restore.sh` la API se para y el gateway responde 502 | Comportamiento esperado (hoy Caddy también da 502); nota en `infra/PRODUCCION.md` |
| Cambiar la subred obliga a tocar más sitios | Comentario del compose actualizado con los cuatro valores (subred, IP de Caddy, IP del gateway y los dos `KnownProxies`) |
| Choque con el plan 003 en `api/SomosCotorra.slnx` y `AGENTS.md` | No llevar los dos planes en curso a la vez (decisión por defecto 15) |
| Copiar opciones y la regla de logs crea duplicación con la API | Aceptado y comentado en el código; pregunta abierta sobre un proyecto común |

## Verificación

Por incremento (Docker en marcha para las pruebas de la API):

- `dotnet build api/SomosCotorra.slnx` sin avisos.
- `dotnet test api/SomosCotorra.slnx` en verde (API y gateway).
- Para una clase: `dotnet test api/SomosCotorra.slnx --treenode-filter "/*/*/<Clase>/*"`.

Incremento 5, además:

- `docker build -f api/gateway.Dockerfile api` y `docker build -f api/Dockerfile api`.
- `docker compose -f infra/docker-compose.yml up -d --build`; `docker compose -f infra/docker-compose.yml ps` con `gateway` y `api` sanos; `curl http://127.0.0.1:8080/health` y `curl http://127.0.0.1:8081/health`.
- Con `RATE_LIMITING_ENABLED=false` y `AUTH_COOKIE_SECURE=false`: `npm run test:e2e` en `web/` completo, incluido `voz.spec.ts`.
- `docker compose -f infra/docker-compose.prod.yml config` y el stack de producción local con dominios `*.localhost` (procedimiento de `infra/PRODUCCION.md:276-280`): `/health`, webhook 404, chat, voz y target `gateway` en Prometheus.
- `docker compose -f infra/docker-compose.yml down -v` al terminar (stack local desechable).

Cierre (T-16):

- La suite completa tres veces seguidas en verde.
- `node .githooks/scan-leaks.mjs --all` y `node --test .githooks/tests/hooks.test.mjs`.
- `npm run build`, `npm run lint` y `npm test` en `web/`.
- `git diff --stat` sin cambios en `api/src/SomosCotorra.Api` ni en `api/tests/SomosCotorra.Api.Tests`.

## Orden de entrega

Cada incremento es revisable por separado: el `implementador` lo hace, el `supervisor` lo revisa con la petición original, este plan y el informe del `implementador`. Si responde `CAMBIOS REQUERIDOS`, se corrige reanudando al mismo `implementador`. Como máximo **dos vueltas** por incremento; tras el segundo rechazo se consulta al usuario. Tras cada incremento aprobado, el usuario hace el commit (Conventional Commits, sin atribución a IA).

1. Incremento 1: proyecto, enrutado y salud (T-01 a T-03). Sugerencia de commit: `feat(gateway): añadir el gateway con YARP y el enrutado hacia la API`.
2. Incremento 2: SignalR y errores del destino (T-04, T-05). `feat(gateway): reenviar SignalR y responder ProblemDetails ante errores del destino`.
3. Incremento 3: IP real y límite global (T-06, T-07). `feat(gateway): aplicar forwarded headers y un límite global por IP`.
4. Incremento 4: logs y métricas (T-08, T-09). `feat(gateway): añadir logs sin PII y métricas Prometheus`.
5. Incremento 5: contenedor e infraestructura (T-10 a T-13). `build(infra): poner el gateway entre Caddy y la API`.
6. Incremento 6: documentación y cierre (T-14 a T-16). `docs: documentar el API gateway`.

Requisito previo: el plan 004 ha cerrado T-19 y no hay un incremento del plan 003 a medias.
