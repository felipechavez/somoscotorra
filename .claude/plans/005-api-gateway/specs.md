# API gateway con YARP: especificaciones

Documentos relacionados: [intent.md](intent.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

Cada requisito tiene un identificador, una descripción y criterios de aceptación (CA) comprobables. Donde aplica se usa la forma Dado/Cuando/Entonces. Las rutas del gateway son relativas a `api/src/SomosCotorra.Gateway/`, las de sus pruebas a `api/tests/SomosCotorra.Gateway.Tests/` y las de la API a `api/src/SomosCotorra.Api/`, salvo que se indique otra cosa. «Backend falso» es el destino de prueba en Kestrel descrito en [plan.md](plan.md) (incremento 1). Las IP de las pruebas y de la documentación son de documentación (`203.0.113.0/24`, `198.51.100.0/24`) o de la red de Docker del compose.

## Requisitos funcionales

### RF-01 Proyecto y solución

- Proyecto web `SomosCotorra.Gateway` (`Microsoft.NET.Sdk.Web`, `net10.0`, `Nullable` y `ImplicitUsings` activados, `TreatWarningsAsErrors=true`, como `SomosCotorra.Api.csproj`) con `Yarp.ReverseProxy` 2.3.0 (o la última estable MIT comprobada en T-01).
- Proyecto de pruebas `SomosCotorra.Gateway.Tests` con TUnit y referencia al gateway.
- Ambos en `api/SomosCotorra.slnx`, en las carpetas `/src/` y `/tests/`.
- `public partial class Program;` al final de `Program.cs`, para `WebApplicationFactory<Program>`. El proyecto de pruebas del gateway solo referencia al gateway, así que no choca con el `Program` de la API.

**Criterios de aceptación**

- `dotnet build api/SomosCotorra.slnx` compila sin avisos.
- `dotnet test api/SomosCotorra.slnx` ejecuta las pruebas de la API y las del gateway.
- `dotnet list api/src/SomosCotorra.Gateway package --vulnerable` no informa de vulnerabilidades.

### RF-02 Enrutado de REST y `/health`

Rutas de YARP hacia un único clúster `api`:

| Ruta | Destino |
|---|---|
| `/api/{**catch-all}` | API |
| `/hubs/{**catch-all}` | API (RF-03) |
| `/health` | API |

El gateway reenvía método, ruta, query, cuerpo y cabeceras de extremo a extremo, y devuelve sin cambios el código, las cabeceras (incluida `Set-Cookie` de `somoscotorra_refresh`) y el cuerpo de la respuesta. La dirección del destino sale de configuración (`ReverseProxy:Clusters:api:Destinations:primary:Address`).

**Criterios de aceptación**

- Dado el backend falso, cuando se hace `POST /api/eco?x=1` con un cuerpo JSON y una cabecera `Authorization: Bearer <valor ficticio>`, entonces el backend recibe el mismo método, ruta, query, cuerpo y cabecera, y el cliente recibe el mismo código y cuerpo que devolvió el backend.
- Dado que el backend responde con `Set-Cookie`, entonces el cliente la recibe intacta.
- Dado que el backend responde 401, 404, 409 o 500 con ProblemDetails, entonces el cliente recibe exactamente ese código y ese cuerpo.
- `GET /health` llega al backend y devuelve su respuesta.
- Con el stack local (incremento 4), `curl http://127.0.0.1:8080/health` responde `{"status":"healthy"}`.

### RF-03 SignalR a través del gateway

- `/hubs/*` admite la negociación por HTTP y la conexión por WebSocket, y también las alternativas SSE y long polling.
- El `access_token` de la query llega intacto a la API.
- No hay afinidad de sesión (una sola instancia de la API).

**Criterios de aceptación**

- Dado el backend falso con un hub de eco en `/hubs/chat`, cuando un cliente de SignalR (`Microsoft.AspNetCore.SignalR.Client`) se conecta al gateway con transporte WebSockets e invoca un método, entonces recibe la respuesta del hub.
- Lo mismo con transporte long polling.
- Dado un `access_token` ficticio en la conexión, entonces el backend lo recibe en la query de la negociación y de la conexión.
- Dada una conexión WebSocket abierta y sin mensajes durante más de 15 s (el keep-alive de SignalR), entonces sigue abierta.
- Con el stack local, las e2e de `web/` (incluidas `realtime` y `voz.spec.ts`) pasan a través del gateway.

### RF-04 Rutas que no se reenvían

- `POST`/`GET` `/api/livekit/webhook` y `/api/livekit/webhook/*`: 404 en el gateway, sin reenviar.
- `/metrics` por el puerto público: 404 (RF-10).
- Cualquier ruta que no sea `/api/*`, `/hubs/*`, `/health`, `/healthz` ni `/metrics` (por el puerto interno): 404 sin reenviar.

**Criterios de aceptación**

- Dado el backend falso con un contador de peticiones, cuando se llama a `/api/livekit/webhook`, `/`, `/desktop/latest.json`, `/assets/x.js` o `/apix`, entonces el gateway responde 404 y el contador del backend no cambia.
- `/api/livekit/webhooks` (otra ruta que solo comparte prefijo) sí se reenvía.

### RF-05 Cabeceras reenviadas e IP real

- Opciones `ForwardedHeaders` con el mismo contrato que la API (`Common/Options.cs:61-72`, `Program.cs:44-58`): `Enabled` (por defecto false), `KnownProxies` y `KnownNetworks`; con `Enabled` hace falta al menos un proxy o red válidos o el gateway no arranca.
- Con `Enabled`, `UseForwardedHeaders` (`X-Forwarded-For` y `X-Forwarded-Proto`) va antes del limitador y de YARP.
- YARP envía a la API `X-Forwarded-For` con **solo** la IP del cliente ya resuelta y `X-Forwarded-Proto` con el esquema resuelto. No reenvía `X-Original-For` ni `X-Original-Proto`.

**Criterios de aceptación**

- Dado `ForwardedHeaders:Enabled=true` y el cliente de prueba como proxy de confianza, cuando la petición trae `X-Forwarded-For: 203.0.113.7` y `X-Forwarded-Proto: https`, entonces el backend recibe `X-Forwarded-For: 203.0.113.7` y `X-Forwarded-Proto: https`.
- Dado un proxy que no es de confianza, entonces el backend recibe como `X-Forwarded-For` la IP de la conexión (la del cliente de prueba), no `203.0.113.7`.
- Dado `Enabled=false`, entonces se ignora la cabecera entrante y el backend recibe la IP de la conexión.
- Dado `X-Forwarded-For: 198.51.100.1, 203.0.113.7` desde un proxy de confianza, entonces el backend recibe `203.0.113.7` (límite de reenvío 1, como la API).
- Dado `Enabled=true` sin proxies ni redes, o con una red no válida, entonces el gateway no arranca.
- El backend no recibe `X-Original-For` ni `X-Original-Proto`.

### RF-06 Límite global por IP

- Ventana fija por IP del cliente (ya resuelta por RF-05): `RateLimiting:GlobalPermitLimit` (600) y `RateLimiting:GlobalWindowSeconds` (60), sin cola.
- `RateLimiting:Enabled` (por defecto true) lo activa o desactiva.
- Al superarlo: 429 con el mismo ProblemDetails que la API (título «Demasiadas peticiones», detalle «Has superado el límite de intentos. Inténtalo más tarde.») y sin reenviar al backend.
- `/healthz` y `/metrics` (puerto interno) quedan fuera del límite.

**Criterios de aceptación**

- Dado `GlobalPermitLimit=3`, cuando una IP hace 4 peticiones en la ventana, entonces las 3 primeras llegan al backend y la 4.ª recibe 429 con ese ProblemDetails, y el contador del backend vale 3.
- Dado un proxy de confianza, cuando dos clientes (`203.0.113.1` y `203.0.113.2`) hacen peticiones, entonces cada uno tiene su propio contador.
- Dado `RateLimiting:Enabled=false`, entonces no hay límite.
- Dado el límite agotado, entonces `/healthz` sigue respondiendo 200.
- Dado `GlobalPermitLimit` o `GlobalWindowSeconds` menor o igual que 0 con el límite activo, entonces el gateway no arranca.

### RF-07 Errores del destino

- Si la API no acepta la conexión o falla antes de responder: 502 con ProblemDetails (título «Servicio no disponible»).
- Si se agota el tiempo de actividad hacia la API: 504 con ProblemDetails (título «Tiempo de espera agotado»).
- El ProblemDetails solo se escribe cuando el error lo origina el reenvío (`IForwarderErrorFeature`) y la respuesta no ha empezado. Las respuestas de la API no se modifican.
- El cuerpo no incluye la URL de destino, la excepción ni la pila.

**Criterios de aceptación**

- Dado un destino sin nada escuchando, cuando se llama a `/api/x`, entonces 502 con `application/problem+json` y el título indicado.
- Dado un backend que tarda más que el `ActivityTimeout` configurado en la prueba, entonces 504 con ProblemDetails.
- Dado que el backend responde 500 con su propio cuerpo, entonces el cliente recibe ese cuerpo, no el del gateway.
- Ningún cuerpo de error contiene `http://`, el nombre del host de destino ni `Exception`.

### RF-08 Salud

- `GET /healthz`: 200 `{"status":"healthy"}` sin consultar la API.
- `/health` se reenvía (RF-02).
- El healthcheck de Docker del gateway usa `/healthz`.

**Criterios de aceptación**

- Dado un destino caído, entonces `/healthz` responde 200 y `/health` responde 502.
- `/healthz` no pasa por el limitador (RF-06).

### RF-09 Logs JSON sin PII

- Consola en JSON por configuración (`Logging__Console__FormatterName=json`, como la API en `infra/docker-compose.prod.yml:91-94`).
- Las categorías `Microsoft.AspNetCore.Hosting.Diagnostics` y `Yarp.ReverseProxy` quedan fijadas en Warning para todos los proveedores, después de leer la configuración: ningún appsettings ni variable de entorno puede bajarlas.
- El gateway no registra URL con query, cabeceras `Authorization` ni `Cookie`, ni cuerpos.

**Criterios de aceptación**

- Dado un proveedor de log de prueba en `Trace` y `Logging:LogLevel:Yarp=Trace` y `Logging:LogLevel:Microsoft.AspNetCore=Trace` en configuración, cuando se conecta un cliente a `/hubs/chat?access_token=<valor ficticio>`, se hace una petición con `Authorization: Bearer <valor ficticio>` y otra contra un destino caído, entonces ninguna línea registrada contiene esos valores ni `access_token=`.
- Con la configuración del compose de producción, cada línea del log del gateway (salvo las del arranque del runtime) es un objeto JSON.

### RF-10 Métricas Prometheus

- Opciones `Metrics` con el mismo contrato que la API (`Common/Options.cs:79-91`): `Enabled` (false), `Port` (9464) y `PublicPorts` (`[8080]`); el gateway no arranca si `Port` coincide con un puerto público.
- `/metrics` solo responde en conexiones recibidas por `Metrics:Port`; por el puerto público da 404 y no se reenvía.
- Meters: `Microsoft.AspNetCore.Hosting`, `Microsoft.AspNetCore.Server.Kestrel`, `Microsoft.AspNetCore.RateLimiting`, `System.Net.Http` y `System.Runtime`. Sin etiquetas con IP de clientes ni ID de usuario; la ruta es la plantilla de YARP.

**Criterios de aceptación**

- Dado `Metrics:Enabled=false`, entonces `/metrics` da 404.
- Dado `Enabled=true` y una petición previa a `/api/x`, cuando se pide `/metrics` por el puerto interno, entonces 200 en formato Prometheus con `http_server_request_duration_seconds` y `http_route="/api/{**catch-all}"`.
- Dado `Enabled=true`, cuando se pide `/metrics` por el puerto público, entonces 404 y el backend no recibe nada.
- Dado `Metrics:Port` igual a un puerto de `PublicPorts`, entonces el gateway no arranca y el error contiene «Metrics:Port no puede ser un puerto público».
- La salida de `/metrics` no contiene `203.0.113.` tras peticiones con esa IP reenviada.

### RF-11 Configuración validada al arrancar

- La dirección del clúster `api` es obligatoria y debe ser una URL absoluta `http` o `https`.
- Las opciones de RF-05, RF-06 y RF-10 se validan con `ValidateOnStart`.

**Criterios de aceptación**

- Dada una dirección vacía o `no-es-una-url`, entonces el gateway no arranca.
- Dada `ftp://api:8080/`, entonces el gateway no arranca.

### RF-12 Imagen Docker

- `api/gateway.Dockerfile` con contexto `api/`: SDK y runtime de .NET 10 con las mismas imágenes y digest que `api/Dockerfile:2` y `:9`, `USER app`, `ASPNETCORE_HTTP_PORTS=8080`, `EXPOSE 8080`.
- Solo copia el proyecto del gateway (no la API ni las pruebas).

**Criterios de aceptación**

- `docker build -f api/gateway.Dockerfile api` termina bien.
- El contenedor corre como usuario no root (`docker run --rm --entrypoint id <imagen>` no devuelve `uid=0`).
- La imagen no contiene `SomosCotorra.Api.dll`.

### RF-13 Compose local

- Servicio `gateway` en `infra/docker-compose.yml`: depende de `api` sana, publica `127.0.0.1:8080:8080`, healthcheck contra `/healthz`, `RateLimiting__Enabled: ${RATE_LIMITING_ENABLED:-true}` y destino `http://api:8080/`.
- La API pasa a publicarse en `127.0.0.1:8081:8080` (decisión por defecto 4).

**Criterios de aceptación**

- `docker compose -f infra/docker-compose.yml up -d --build` deja `gateway` y `api` en `healthy`.
- `curl http://127.0.0.1:8080/health` responde `{"status":"healthy"}` (por el gateway) y `curl http://127.0.0.1:8081/health` también (directo).
- Con `RATE_LIMITING_ENABLED=false`, las e2e de `web/` pasan sin 429.

### RF-14 Compose de producción, Caddy y Prometheus

- Servicio `gateway` en `infra/docker-compose.prod.yml` con IP fija `172.29.240.3`, sin puertos publicados, `ForwardedHeaders` activado confiando solo en `172.29.240.2` (Caddy), límite activo fijo (`RateLimiting__Enabled: "true"`), logs JSON y métricas en el puerto interno 9464.
- La API confía solo en el gateway: `ForwardedHeaders__KnownProxies__0: 172.29.240.3`.
- Caddy depende de `gateway` sano (en lugar de `api`) y su `@backend` hace `reverse_proxy gateway:8080`. Las reglas 404 del webhook y de `/metrics` se mantienen.
- `infra/prometheus.yml` añade el job `gateway` (`gateway:9464`).

**Criterios de aceptación**

- `docker compose -f infra/docker-compose.prod.yml config` es válido con un `infra/.env` de ejemplo.
- En el stack de producción local (dominios `*.localhost`, como en `infra/PRODUCCION.md:276`): `https://APP_DOMAIN/health` responde `{"status":"healthy"}`, `https://APP_DOMAIN/api/livekit/webhook` responde 404, el chat por SignalR funciona y la voz se conecta.
- Con dos clientes de IP distinta (o una prueba equivalente con `X-Forwarded-For` desde Caddy), la API y el gateway ven IP distintas (los límites por IP no se comparten).
- Con el perfil `observabilidad`, el target `gateway` aparece `up` en Prometheus.

### RF-15 Proxy de Vite y desarrollo web

- `web/vite.config.ts` no cambia de código: `VITE_API_TARGET` por defecto (`http://localhost:8080`) apunta ahora al gateway.
- Se actualiza el comentario de `web/.env.example:1` para decir que el destino por defecto es el gateway del compose. El de `web/vite.config.ts:12` («la API no necesita CORS») sigue siendo cierto y no cambia.

**Criterios de aceptación**

- `npm run build`, `npm run lint` y `npm test` de `web/` en verde.
- `npm run dev` con el stack local: el chat y la voz funcionan pasando por el gateway.

### RF-16 CI

- El job `api` no cambia de comandos: `dotnet build api/SomosCotorra.slnx` y `dotnet test api/SomosCotorra.slnx --no-build` (`.github/workflows/ci.yml:36-39`) ya incluyen los proyectos nuevos.
- El job `imagenes` añade `docker build -f api/gateway.Dockerfile api`.

**Criterios de aceptación**

- El workflow es YAML válido y el paso nuevo usa el mismo patrón que el de la API (`.github/workflows/ci.yml:120-121`).
- Las pruebas del gateway no necesitan Docker (no usan Testcontainers).

### RF-17 Documentación

- `README.md`: infraestructura local (gateway en 8080, API en 8081), «API sin contenedor» (cómo levantar también el gateway), pruebas (proyecto nuevo y filtro), cliente web (el proxy de Vite apunta al gateway) y límite de peticiones (`RATE_LIMITING_ENABLED` también desactiva el límite global).
- `infra/PRODUCCION.md`: stack, cadena de IP real (Caddy → gateway → API, IP fijas), logs del gateway, métricas (job `gateway`), comprobaciones y nota sobre la restauración (durante `restore.sh` el gateway responde 502).
- `plan-arquitectura-y-fases.md`: tabla de arquitectura y «Próximo sprint» (tachado y hecho, como `:85`).
- `AGENTS.md`: estado, tabla de carpetas (`api/` incluye el gateway) y comandos.
- `.claude/skills/pruebas-api/SKILL.md`: el proyecto de pruebas del gateway y su filtro.

**Criterios de aceptación**

- Los comandos documentados se han ejecutado y funcionan.
- `node .githooks/scan-leaks.mjs --all` no informa de nada.
- Ningún documento contiene credenciales ni datos reales (solo `example.com` y IP de documentación).

## Requisitos no funcionales

### RNF-01 Pruebas: seis categorías y TUnit

Todo el código nuevo del gateway lleva pruebas de las seis categorías (`.claude/skills/pruebas-api/SKILL.md:10`): camino exitoso, validaciones y reglas, casos límite, errores y excepciones, comportamientos negativos (obligatorias) e interacciones y dependencias (con dobles propios: backend falso y proveedor de log de prueba; sin librerías de mocks). Convenciones de TUnit del plan 004: `[Test]`, `await Assert.That(...)`, `[Arguments]`, `[NotInParallel(nameof(<Clase>))]` y límite de paralelismo por núcleos.

**Criterios de aceptación**

- [tasks.md](tasks.md) incluye una matriz de categorías por requisito y cada fila apunta a pruebas existentes.
- `dotnet test api/SomosCotorra.slnx --treenode-filter "/*/*/<Clase>/*"` ejecuta cada clase del gateway por separado.
- La suite del gateway pasa tres veces seguidas sin cambios entre ejecuciones.
- Sin `Skip`, `Retry` ni analizadores suprimidos.

### RNF-02 Contrato y API intactos

**Criterios de aceptación**

- `git diff` no toca `api/src/SomosCotorra.Api` ni `api/tests/SomosCotorra.Api.Tests`.
- `dotnet test api/SomosCotorra.slnx` mantiene en verde todas las pruebas de la API.
- Las e2e de `web/` pasan a través del gateway (con `RATE_LIMITING_ENABLED=false` y `AUTH_COOKIE_SECURE=false`, como hoy).

### RNF-03 Dependencias mínimas y libres

**Criterios de aceptación**

- El gateway solo añade `Yarp.ReverseProxy` y los dos paquetes de OpenTelemetry que ya usa la API; las pruebas, los mismos paquetes que `SomosCotorra.Api.Tests` menos Testcontainers. Todas con licencia libre (MIT o Apache 2.0) y versión fija.
- Ninguna dependencia nueva en `web/`, `desktop/` ni `infra/` (salvo la imagen del gateway, que reutiliza las de .NET).

### RNF-04 Seguridad y privacidad

**Criterios de aceptación**

- El gateway no recibe ningún secreto en los compose (ni `JWT_SIGNING_KEY`, ni contraseñas, ni claves de LiveKit).
- No se publica ningún puerto nuevo al exterior en producción; en local, todo en `127.0.0.1`.
- El gateway no añade la cabecera `Server` (`AddServerHeader = false`).
- RF-09 cumplido.

### RNF-05 Tiempos compatibles con SignalR

**Criterios de aceptación**

- El `ActivityTimeout` del clúster (por defecto de YARP, 100 s) es mayor que el keep-alive de SignalR (15 s) y que el sondeo de long polling (90 s); queda explícito en `appsettings.json` con un comentario en plan.md.
- La prueba de RF-03 de conexión inactiva pasa.

### RNF-06 Compatibilidad con los planes 003 y 004

**Criterios de aceptación**

- Ningún cambio en `api/src/SomosCotorra.Api` (el plan 003 lo reorganiza).
- Las pruebas del gateway siguen las convenciones de TUnit del plan 004 y no cambian el `global.json`.
