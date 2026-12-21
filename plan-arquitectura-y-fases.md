# Plan: aplicación tipo Discord (voz, texto y compartir pantalla)

## Decisión de arquitectura

| Capa                          | Recomendación                                                   | Por qué                                                                                                                               |
| ----------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Backend de negocio            | ASP.NET Core (.NET) + SignalR                                   | Ya lo dominas; SignalR resuelve chat de texto en tiempo real, presencia y "escribiendo…"                                              |
| Medios (voz, video, pantalla) | **LiveKit** (SFU open source, self-hosted en Docker)            | No reinventar WebRTC: SFU, simulcast, TURN, reconexión y SDKs ya hechos                                                               |
| Base de datos                 | PostgreSQL (decidido)                                           | Usuarios, servidores, canales, mensajes, permisos                                                                                     |
| Caché / presencia             | Redis                                                           | Backplane de SignalR + estado online                                                                                                  |
| Archivos adjuntos             | S3 / MinIO                                                      | Imágenes y archivos del chat                                                                                                          |
| Cliente v1                    | Web (React con Vite + TypeScript, decidido) + SDK JS de LiveKit | Funciona en navegador desde el día 1, getDisplayMedia estable en Chrome/Edge/Firefox                                                  |
| Cliente escritorio v2         | **Tauri** (decidido; Rust)                                      | Usuarios mayoritariamente Windows (WebView2) y app liviana; la ventana carga la web remota en lugar de empaquetarla. Ver sección Rust |

Integración .NET ↔ LiveKit: el backend autentica al usuario, valida permisos del canal de voz y emite un token JWT de LiveKit (paquete NuGet `Livekit.Server.Sdk.Dotnet`). El cliente se conecta directo a LiveKit con ese token.

## ¿Y Rust?

- Rust en el **backend**: no aporta frente a .NET si los medios los maneja LiveKit.
- Rust **nativo puro** en el cliente (egui/iced/Slint + livekit-rust): posible, pero construir una UI tipo Discord ahí es lento.
- Rust vía **Tauri**: buen punto medio (app liviana, acceso nativo para push-to-talk global, bandeja, notificaciones). Riesgo: usa el webview del sistema; en Windows (WebView2/Chromium) compartir pantalla funciona bien, en macOS (WKWebView) y Linux (WebKitGTK) getDisplayMedia ha tenido bugs y limitaciones.
- **Electron**: más pesado, pero es lo que usa Discord y la captura de pantalla funciona igual en todos los SO.

Regla: si los usuarios son mayoritariamente Windows → Tauri. Si necesitas macOS/Linux sin dolores → Electron.

**Decisión tomada: Tauri.** Los usuarios son mayoritariamente Windows; Electron queda descartado.

## Fases

### Fase 0 – Definición — hecha
- Decidido: comunidad privada (grupo cerrado, roles simples), no producto público.
- Usuarios concurrentes esperados, calidad de stream (720p/1080p, 30/60 fps)
- Diagrama de dominio: Usuario, Servidor (guild), Miembro, Rol, Canal (texto/voz), Mensaje, Adjunto, Invitación

### Fase 1 – Fundaciones — hecha
- Monorepo: `api/` (.NET), `web/` (frontend), `infra/` (docker-compose)
- Auth: ASP.NET Identity + JWT (access + refresh). Desde el plan 008, inicio de sesión con Keycloak (OIDC, mismo origen en `/idp`) con segundo factor obligatorio, en tres modos (`local`, `dual` y `oidc`); la API sigue emitiendo el JWT y la sesión propia (detalle en [docs/referencia.md](docs/referencia.md), «Inicio de sesión con Keycloak»)
- CRUD servidores, canales, invitaciones, roles básicos
- docker-compose local: API, Postgres, Redis, MinIO, LiveKit

### Fase 2 – Chat de texto — hecha
- Hub SignalR por servidor/canal, persistencia, historial paginado (cursor)
- Presencia online/offline, "escribiendo…", menciones, edición/borrado
- Subida de adjuntos con URL prefirmada
- Notificaciones y contador de no leídos

### Fase 3 – Voz — hecha
- Endpoint `POST /voice/{channelId}/token` → token LiveKit con permisos
- Unirse/salir de canal de voz, lista de participantes (webhooks de LiveKit → SignalR)
- Mute, deafen, indicador de quien habla, selección de micrófono/salida
- Cancelación de eco (la da el navegador / SDK) y supresión de ruido propia en el cliente web (RNNoise con puerta de ruido, activa por defecto; con vuelta a la del navegador si falla)

### Fase 4 – Compartir pantalla — hecha
- Publicar pista de pantalla (getDisplayMedia) dentro de la sala de voz
- Elegir qué stream ver, pantalla completa, calidad adaptativa (simulcast)
- Audio del sistema (soportado en Chrome/Edge en Windows; limitado en otros)
- Cámara: no implementada

### Fase 5 – App de escritorio — hecha (después de la Fase 6)
- Tauri v2 en `desktop/`: la ventana carga la web remota (`APP_DOMAIN`); Rust solo aporta lo nativo
- Push-to-talk con hotkey global, bandeja del sistema, notificaciones nativas, arranque con Windows
- Auto-update firmado, servido por Caddy desde el `APP_DOMAIN`
- Detalle, seguridad y publicación de versiones en [desktop/README.md](desktop/README.md)

### Fase 6 – Producción — hecha
- VPS con IP pública, dominio, TLS con Caddy; TURN/TLS en 443 por SNI y PROXY protocol
- Rate limiting, forwarded headers, logs JSON, métricas (Prometheus/Grafana), backups y restauración, CSP y CI
- API gateway propio con YARP delante de la API (Caddy → gateway → API): límite global por IP, IP real y métricas propias
- Opcionales hechos: cifrado E2E con contraseña por canal y moderación (veto, silencio de servidor, desconectar, cortar pantalla, registro)
- Bots: descartados
- Puertos, configuración y operación en [infra/PRODUCCION.md](infra/PRODUCCION.md)

## Qué necesitas

**Conocimientos:** ASP.NET Core + SignalR (ya), TypeScript + React/Svelte, conceptos WebRTC (SFU, ICE, STUN/TURN), Docker, Linux básico. Rust para la parte nativa de Tauri.

**Infra mínima:** 1 VPS (4 vCPU / 8 GB) para API + DB + LiveKit al inicio; LiveKit idealmente en su propio servidor cuando crezca. Dominio + certificado.

**Costo principal = ancho de banda de salida.** Voz Opus ≈ 32–64 kbps por oyente; pantalla 1080p ≈ 2–4 Mbps por espectador. Ej.: 1 stream 1080p con 10 espectadores ≈ 30–40 Mbps de salida.

## Orden seguido
Web primero (texto → voz → pantalla) con .NET + LiveKit, después producción (Fase 6) y, por último, el escritorio con Tauri (Fase 5), porque la app carga la web ya desplegada y su auto-update depende del servidor de producción.

## Próximo sprint
- Integración de Keycloak (plan 008, en `.claude/plans/008-integracion-keycloak/`): hecha y en producción desde el corte del 21-12-2026 (modo `oidc`). Keycloak (OIDC) en el mismo origen (`/idp`), registro cerrado con invitación, MFA obligatoria (app de autenticación, códigos de recuperación y passkeys), migración de las cuentas locales con `idp-migrate`, cierre de todas las sesiones en el corte (`idp-admin`) y vuelta atrás a `local` durante 7 días. La prueba manual del escritorio y el corte (guía de [infra/PRODUCCION.md](infra/PRODUCCION.md), «Transición a Keycloak y vuelta atrás») están hechos. Quedan la vigilancia de las primeras 24 h, la ventana de reversión hasta el 28-12-2026 y, tras ella, la retirada del modo `local` (incremento 7, condicionado a tu aprobación).
- Requisitos de contraseña (plan en `.claude/plans/007-requisitos-de-contrasena/`): mayúscula, minúscula, número, símbolo y mínimo 10 caracteres, exigidos en la API y en la web; barra de fortaleza, lista de requisitos y botón para mostrar la contraseña en el registro y en el cambio de contraseña; repetir la contraseña en el registro.

## Sprint anterior
- ~~API gateway con YARP.~~ Hecho (`api/src/SomosCotorra.Gateway`, plan en `.claude/plans/005-api-gateway/`): proxy inverso propio en .NET 10 con YARP, en el mismo VPS entre Caddy y la API (Caddy → gateway → API). Reenvía `/api/*`, `/hubs/*` (SignalR) y `/health`; 404 al resto (incluido el webhook de LiveKit, que va directo a la API). Límite global por IP (600/60 s), IP real por forwarded headers (Caddy 172.29.240.2 → gateway 172.29.240.3 → API), 502/504 con ProblemDetails, logs sin tokens y métricas Prometheus en el puerto interno 9464. Sin cambios en la API ni en el contrato del cliente. Varias instancias de la API (afinidad de SignalR) quedan fuera de alcance.
- ~~Poder agregar sonidos de entrada y salida de un miembro.~~ Hecho en el cliente web (`web/src/voice/sounds.ts`).

## Pendiente
- Validación en el VPS real: Let's Encrypt, TURN/TLS desde fuera de la red, y los scripts de backup y restauración en Linux.
- Probar en Firefox y Safari (cliente web, incluido el cifrado E2E).
- Comprobaciones manuales de la lista de [desktop/README.md](desktop/README.md).
- Firma de código del ejecutable de Windows, si se quiere evitar SmartScreen.
- Cámara: sin implementar.
