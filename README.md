<p align="center">
  <img src="web/public/images/cotorra-isotipo-128.png" alt="Logo de Cotorra" width="128" height="128">
</p>

<h1 align="center">Cotorra</h1>

<p align="center">
  Chat de texto, voz y pantalla compartida para una comunidad privada, en tu propio servidor.
</p>

## Qué ofrece

- **Servidores y canales** de texto y voz, con invitaciones y roles (propietario, administrador y miembro).
- **Chat en tiempo real** con adjuntos, menciones, presencia y mensajes no leídos.
- **Voz** con selección de micrófono y altavoz, silenciar y ensordecer.
- **Pantalla compartida** a 1080p, con audio del sistema si el navegador lo permite y varias transmisiones a la vez.
- **Cifrado de extremo a extremo** opcional en los canales de voz, con una contraseña por canal que el servidor nunca conoce.
- **Moderación:** expulsar, vetar, silenciar, desconectar, cortar una pantalla y consultar el registro de acciones.
- **Cuenta:** nombre, avatar, correo, contraseña, cierre de todas las sesiones y borrado de la cuenta. Con Keycloak, además, segundo factor obligatorio (app de autenticación, códigos de recuperación y passkeys) y, si la activas, recuperación de la contraseña por correo.
- **App de escritorio para Windows:** ejecutable portable con push-to-talk global, bandeja, notificaciones, inicio con Windows y actualización automática.

El registro es cerrado: hace falta un código de invitación. Solo el primer usuario de una instalación vacía puede registrarse sin él.

## Tecnología

| Carpeta | Contenido |
|---|---|
| `web/` | Cliente web: React, TypeScript, Vite y `livekit-client` |
| `api/` | ASP.NET Core con SignalR, y un API gateway propio con YARP |
| `desktop/` | Aplicación de escritorio con Tauri v2 |
| `infra/` | Docker Compose: PostgreSQL, Redis, MinIO, LiveKit, Caddy y Keycloak |

La voz y la pantalla pasan siempre por [LiveKit](https://livekit.io/). La API comprueba los permisos y emite el token; el navegador nunca recibe la clave secreta.

## Puesta en marcha en local

Requisitos: .NET SDK 10, Docker (Compose v2), Node 22 y, solo para el escritorio, Rust estable con las herramientas de compilación de Windows.

```
cp infra/.env.example infra/.env     # rellena los secretos; el archivo no se versiona
docker compose -f infra/docker-compose.yml up -d --build
```

El archivo de ejemplo ya trae `AUTH_COOKIE_SECURE=false` para poder usar el cliente por HTTP en local; en producción debe ser `true`. Después:

```
cd web
npm ci
npm run dev        # http://localhost:5173
```

| Servicio | Dirección local |
|---|---|
| Gateway (entrada de la API) | http://127.0.0.1:8080 |
| API directa (solo diagnóstico) | http://127.0.0.1:8081 |
| Redis | puerto 6380 |
| MinIO | puertos 9000 y 9001 |
| LiveKit | 7880 (señalización), 7881 TCP y 7882 UDP (medios) |

Todos los puertos escuchan solo en 127.0.0.1. Comprueba el estado con `curl http://127.0.0.1:8080/health`. Para parar y **borrar los datos**: `docker compose -f infra/docker-compose.yml down -v`.

## Inicio de sesión: modos y Keycloak

La API tiene tres modos de autenticación, que se eligen con `AUTH_MODE` (se lee al arrancar):

| Modo | Cómo se entra |
|---|---|
| `local` (por defecto) | Correo y contraseña de la propia API (ASP.NET Identity), sin Keycloak |
| `dual` | Los dos: la vía local y Keycloak. Es solo de transición |
| `oidc` | Solo Keycloak (OpenID Connect), con contraseña y **segundo factor obligatorio** |

En `oidc`, la web lleva a Keycloak en `/idp` (**mismo origen** que la app: la ventana de escritorio no sale al navegador) con PKCE; al volver, la API valida el
`id_token` y abre su propia sesión (JWT de 15 minutos y cookie de refresh), así que SignalR, LiveKit y `GET /api/me` no cambian. El registro está
cerrado: la cuenta la crea la API (`POST /api/auth/oidc/register`) con una invitación y la persona entra después por Keycloak, donde activa su app de autenticación. Las
operaciones sensibles (cambiar contraseña o correo, borrar la cuenta, quitar un factor) exigen una reautenticación reciente: el JWT lleva
la marca `rat`. La recuperación de contraseña por correo necesita un proveedor SMTP y se activa aparte (desplegar no la activa). En producción Keycloak está **apagado** hasta el corte: ver [infra/PRODUCCION.md](infra/PRODUCCION.md) y, para el entorno local con
Keycloak, [infra/DESARROLLO-LOCAL.md](infra/DESARROLLO-LOCAL.md). Endpoints y subcomandos (`idp-migrate`, `idp-admin`) en [docs/referencia.md](docs/referencia.md).

## Producción

Despliegue en un VPS con TLS automático, TURN/TLS en el puerto 443, métricas con Prometheus y Grafana, copias de seguridad con restauración (también de la base de Keycloak) y la transición a Keycloak con vuelta atrás. Guía completa en [infra/PRODUCCION.md](infra/PRODUCCION.md).

## Aplicación de escritorio

La app carga la web de tu instalación y añade las funciones nativas. La dirección se fija al compilar. Desarrollo, compilación firmada y publicación de versiones: [desktop/README.md](desktop/README.md).

## Pruebas

```
dotnet test api/SomosCotorra.slnx                 # API y gateway (requiere Docker en marcha)

cd web
npm run build && npm run lint && npm test         # cliente web
npm run test:e2e                                  # Playwright, con el compose levantado
```

Las pruebas de extremo a extremo necesitan `AUTH_COOKIE_SECURE=false` y `RATE_LIMITING_ENABLED=false` en `infra/.env`. **Nunca desactives el límite de peticiones en producción.** También corren con `AUTH_MODE=oidc` (usuarios creados por las pantallas de Keycloak, con TOTP y passkeys). Más detalles en la [referencia técnica](docs/referencia.md#pruebas).

Los hooks de git se activan una vez por clon con `git config core.hooksPath .githooks`.

## Documentación

- [Referencia técnica](docs/referencia.md): contratos de la API, cifrado, moderación, cuenta y cliente web.
- [Arquitectura](plan-arquitectura-y-fases.md)
- [Cambios por versión](CHANGELOG.md)

## Licencia

[MIT](LICENSE)
