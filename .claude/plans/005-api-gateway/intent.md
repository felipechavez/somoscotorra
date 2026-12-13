# API gateway con YARP: intención

Documentos relacionados: [specs.md](specs.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

## Contexto

Esta documentación (intención, requisitos, diseño técnico y tareas) guía una implementación posterior. Escribir estos cuatro documentos no implementa nada. La carpeta se llama `005-api-gateway` (numerada tras `004-tunit-pruebas-api`) y va en ASCII.

Petición original del usuario:

> «implementemos el apigateway con .net 10»

`plan-arquitectura-y-fases.md:83-84` («Próximo sprint») anota «API gateway con YARP». Hoy la cadena de producción es: cliente → layer4 de Caddy (443, PROXY protocol v2) → Caddy HTTP (5443 interno) → API (`api:8080`). Caddy reenvía a la API solo `/api/*`, `/hubs/*` y `/health` (`infra/Caddyfile:92-96`), responde 404 al webhook de LiveKit y a `/metrics` (`infra/Caddyfile:79-90`) y sirve la web, las releases de escritorio y los dominios de LiveKit, MinIO y TURN. En desarrollo, Vite hace de proxy de `/api`, `/health` y `/hubs` hacia `http://localhost:8080` (`web/vite.config.ts:7-18`).

## Problema

- No existe un punto propio de .NET entre el proxy de borde (Caddy) y la API. Las políticas transversales (límite de peticiones global, IP real, métricas del tráfico de entrada, errores de destino) viven repartidas entre Caddy y la propia API.
- La API solo limita algunas rutas (`/api/auth` por IP y seis políticas por usuario, `Program.cs:196-239`). El resto de rutas anónimas o la negociación del hub no tienen tope por IP.
- Si mañana la API se divide o se escala a varias instancias, no hay un sitio en .NET donde enrutar y balancear sin tocar Caddy.

## Objetivo

Añadir un proyecto **`api/src/SomosCotorra.Gateway`** en .NET 10 con **YARP** (`Yarp.ReverseProxy`) que se sitúe entre Caddy y la API, sin cambiar el contrato HTTP ni el de SignalR que ven la web y el escritorio. El gateway enruta REST, SignalR (WebSockets) y `/health`, reenvía la IP real, aplica un límite global por IP, escribe logs JSON sin PII, expone métricas Prometheus por un puerto interno, tiene su propia imagen Docker y se integra en los compose local y de producción, en Caddy, en el proxy de Vite (sin cambio de código), en CI y en la documentación.

## Resultado esperado

- `api/src/SomosCotorra.Gateway` y `api/tests/SomosCotorra.Gateway.Tests` (TUnit) añadidos a `api/SomosCotorra.slnx`, con pruebas de las seis categorías de `.claude/skills/pruebas-api/SKILL.md`.
- `api/gateway.Dockerfile` y el servicio `gateway` en `infra/docker-compose.yml` y `infra/docker-compose.prod.yml`. Caddy apunta a `gateway:8080` en lugar de `api:8080`. En producción la API confía solo en la IP fija del gateway para `X-Forwarded-For`.
- Las pruebas existentes de la API (`api/tests/SomosCotorra.Api.Tests`) y las e2e de `web/` pasan sin modificarse, ahora con el tráfico atravesando el gateway.
- `api/src/SomosCotorra.Api` no cambia (solo cambia su configuración en los compose).
- README, `infra/PRODUCCION.md`, `plan-arquitectura-y-fases.md`, `AGENTS.md` y la skill de pruebas describen el gateway.

## Decisiones del usuario

1. **Implementar el API gateway con .NET 10.** El contexto del sprint fija **YARP** como biblioteca (`plan-arquitectura-y-fases.md:84`).
2. **Ubicación:** un proyecto nuevo dentro de `api/` (p. ej. `api/src/SomosCotorra.Gateway`), entre Caddy y la API (indicado en el encargo de la sesión principal).
3. **Pruebas con TUnit y la regla de las seis categorías** (`.claude/skills/pruebas-api/SKILL.md:8-10`; plan 004).

Todo lo demás son decisiones por defecto y se listan como preguntas abiertas.

## Decisiones por defecto

Las propone este plan; se cambian si no encajan. Se detallan en [plan.md](plan.md).

1. **Qué aporta el gateway frente a Caddy.** Caddy sigue siendo el borde: TLS, layer4/TURN, PROXY protocol, CSP y cabeceras de seguridad, web estática, `/desktop/` y los dominios de LiveKit, MinIO y TURN. El gateway solo se ocupa del tráfico de la API: enrutado, límite global por IP, errores de destino con ProblemDetails, métricas y logs del tráfico de entrada. Con una sola instancia de la API, su valor es sobre todo de preparación (balanceo y división futura) más el límite global; no sustituye a Caddy.
2. **Responsabilidades que se mueven: ninguna de la API.** La autenticación (JWT, `sst`), los permisos y las siete políticas de límite actuales se quedan en la API: dependen del usuario autenticado y de cada endpoint, y moverlas obligaría a dar la clave de firma al gateway. El gateway **añade** un límite global por IP (no duplica las políticas existentes).
3. **Límite global por IP en el gateway:** ventana fija de **600 peticiones por 60 s por IP**, configurable (`RateLimiting:GlobalPermitLimit`, `RateLimiting:GlobalWindowSeconds`). Se activa con la misma variable que la API (`RateLimiting:Enabled`, `RATE_LIMITING_ENABLED` en `infra/.env`), así que las e2e locales lo desactivan igual que hoy. El 429 usa el mismo ProblemDetails que la API (`Program.cs:230-238`).
4. **Exposición de la API.** En producción la API sigue sin publicarse y Caddy deja de apuntarle: solo el gateway la alcanza (y LiveKit, para el webhook, por la red interna). En local, el gateway ocupa `127.0.0.1:8080` (así `VITE_API_TARGET` y `curl 127.0.0.1:8080/health` del README siguen valiendo) y la API pasa a `127.0.0.1:8081`, solo para diagnóstico.
5. **IP real:** el gateway aplica `UseForwardedHeaders` confiando solo en la IP fija de Caddy (`172.29.240.2`) y YARP reenvía `X-Forwarded-For` con la IP del cliente. El gateway recibe la IP fija `172.29.240.3` y la API confía solo en ella (`ForwardedHeaders__KnownProxies__0`). En local, como hoy, sin forwarded headers.
6. **El webhook de LiveKit no pasa por el gateway.** LiveKit sigue llamando a `http://api:8080/api/livekit/webhook` (`infra/livekit.yaml:15`, `infra/livekit.prod.yaml:24`). El gateway responde 404 a esa ruta sin reenviarla (defensa en profundidad, además de la regla de Caddy).
7. **Salud:** `/health` se reenvía a la API (el contrato `{"status":"healthy"}` no cambia). El gateway tiene además `/healthz`, de vida propia y sin depender de la API, para el healthcheck de Docker. Caddy no la reenvía (solo reenvía `/api/*`, `/hubs/*` y `/health`). Sin health checks activos de YARP mientras haya un solo destino.
8. **Sin afinidad (sticky) mientras haya una sola instancia de la API.** Aviso: el backplane de Redis reparte los mensajes, pero **no** elimina la necesidad de afinidad con varias instancias, porque el cliente negocia (`web/src/realtime/hub.ts:84-88`, sin `skipNegotiation`) y la conexión debe llegar a la misma instancia que la negociación. Escalar a varias instancias queda fuera de alcance y se documenta.
9. **Privacidad en logs:** el gateway fija en Warning, para todos los proveedores y sin que la configuración pueda subirlo, `Microsoft.AspNetCore.Hosting.Diagnostics` (como `RequestLogPrivacy`, `Common/RequestLogPrivacy.cs:19-29`) y **`Yarp.ReverseProxy`**, porque YARP registra en Information la URL de destino, que en `/hubs` lleva el JWT en `access_token`.
10. **Métricas:** OpenTelemetry con el exportador Prometheus en `/metrics` solo por el puerto interno 9464 del contenedor del gateway, con la misma validación que la API (`Program.cs:59-63`, `:270-273`). Prometheus añade el job `gateway`.
11. **Errores del destino:** si la API no responde o falla la conexión, el gateway responde 502 (o 504 por tiempo agotado) con ProblemDetails. Las respuestas de la API, también las 4xx y 5xx, pasan sin tocar.
12. **Código compartido: se copia, no se extrae.** `ForwardedHeadersSettings`, `MetricsOptions` y la regla de privacidad de logs se copian en el gateway (unas 60 líneas) en lugar de crear un proyecto común, para no tocar `api/src/SomosCotorra.Api` mientras el plan 003 lo reorganiza.
13. **Versión de YARP: `Yarp.ReverseProxy` 2.3.0** (MIT, publicada el 2025-02-27; es la última estable en nuget.org, comprobado el 2026-12-11). Su TFM más alto es `net8.0`, que .NET 10 consume sin problema. Se vuelve a comprobar al implementar (T-01).
14. **Paquetes del gateway:** `Yarp.ReverseProxy` 2.3.0, `OpenTelemetry.Extensions.Hosting` 1.21.0 y `OpenTelemetry.Exporter.Prometheus.AspNetCore` 1.21.0-beta.1 (las mismas versiones que la API, `SomosCotorra.Api.csproj`). Pruebas: `TUnit.Engine` y `TUnit.Assertions` 1.91.0, `Microsoft.AspNetCore.Mvc.Testing` y `Microsoft.AspNetCore.SignalR.Client` 10.0.16 (las mismas que `SomosCotorra.Api.Tests.csproj`). Sin Testcontainers: el destino de las pruebas es un backend falso en Kestrel.
15. **Orden respecto a los planes 003 y 004:** empezar cuando el plan 004 cierre T-19. El gateway no toca `api/src/SomosCotorra.Api`, así que puede intercalarse entre incrementos del plan 003; solo coinciden en `api/SomosCotorra.slnx` y `AGENTS.md`. Se recomienda no tener los dos planes en curso a la vez.
16. **Sin balanceo, sin autenticación en el gateway, sin caché de respuestas y sin transformaciones de rutas:** las rutas públicas son las mismas que hoy.

## Principios

- **Contrato idéntico.** La web, el escritorio, las pruebas de la API y las e2e no notan diferencia, salvo el límite global por IP.
- Caddy sigue siendo el borde; el gateway no duplica TLS, CSP ni cabeceras de seguridad.
- El gateway no tiene secretos: no necesita la clave JWT, ni Redis, ni la base de datos.
- Dependencias mínimas y con licencia libre (AGENTS.md, «Convenciones»).
- Privacidad: ni el gateway ni sus pruebas registran URL con `access_token`, cabeceras `Authorization`, cookies, correos ni contenido (AGENTS.md, «Credenciales y PII»). Datos ficticios (`usuario@example.com`, IP de documentación `203.0.113.0/24` y `198.51.100.0/24`).
- Incrementos pequeños, cada uno con `dotnet build` y `dotnet test` en verde y revisión del `supervisor`.

## Fuera de alcance

- Cambios en el código de `api/src/SomosCotorra.Api` (solo su configuración en los compose) y en las pruebas existentes de la API.
- Varias instancias de la API, balanceo, afinidad de sesión y health checks activos de YARP.
- Autenticación o autorización en el gateway, validación del JWT y mover las políticas de límite de la API.
- Límite distribuido (Redis) en el gateway: el contador es por instancia.
- Pasar por el gateway el tráfico de LiveKit, MinIO, TURN, la web estática o `/desktop/`.
- Cambios en la CSP, en las cabeceras de seguridad de Caddy, en `web/src` o en `desktop/`.
- HTTP/2 o HTTP/3 entre gateway y API (HTTP/1.1, como hoy entre Caddy y la API).
- Extraer un proyecto común entre API y gateway.
- e2e en CI (siguen solo en local).

## Referencias

- Plan de referencia de estilo: `.claude/plans/002-perfil-y-cuenta/`.
- Planes en curso que condicionan el orden: `.claude/plans/003-vertical-slices-api/` (pendiente desde el incremento 2) y `.claude/plans/004-tunit-pruebas-api/` (pendiente T-19).
- Arquitectura y fases: `plan-arquitectura-y-fases.md`.
- Producción: `infra/PRODUCCION.md` (IP real, métricas y logs).
- Convenciones, comandos y política de credenciales y PII: `AGENTS.md`.
- Regla de pruebas: `.claude/skills/pruebas-api/SKILL.md`.
- Fuente de la versión de YARP: `https://api.nuget.org/v3-flatcontainer/yarp.reverseproxy/index.json` (última: 2.3.0) y su `.nuspec` (licencia MIT, dependencias para `net6.0`, `net7.0` y `net8.0`), consultados el 2026-12-11.
