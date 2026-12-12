---
name: pruebas-api
description: Reglas de pruebas y comandos de la API (`api/`). Cárgala al crear o modificar código de `api/`, antes de escribir o revisar pruebas.
---

# Pruebas y comandos de la API

## Regla de las seis categorías

Todo código nuevo o modificado de la API lleva pruebas de seis categorías: 1 camino exitoso, 2 validaciones y reglas de negocio, 3 casos límite, 4 errores y excepciones, 5 comportamientos negativos (lo que debe rechazarse) y 6 interacciones y dependencias (según el componente). Las cinco primeras son obligatorias. Cuentan las pruebas de integración con `WebApplicationFactory`. La 6 se verifica con dobles propios (`FakeLiveKitRooms`, `Support/FixedTime.cs`, `HubProbe`…); no se añaden librerías de mocks sin permiso del usuario.

## Comandos de `api/`

- Compilar: `dotnet build api/SomosCotorra.slnx`.
- Probar: `dotnet test api/SomosCotorra.slnx`. Las pruebas usan TUnit sobre Microsoft.Testing.Platform (activado por el `global.json` de la raíz, así que `dotnet test` se lanza desde el repositorio).
- Para una clase: `dotnet test api/SomosCotorra.slnx --treenode-filter "/*/*/<Clase>/*"`.
- Gateway (`api/src/SomosCotorra.Gateway`): sus pruebas están en `api/tests/SomosCotorra.Gateway.Tests` y **no necesitan Docker** (backend falso propio, Kestrel real y proveedor de log de prueba; sin Testcontainers). Solo ellas: `dotnet test api/tests/SomosCotorra.Gateway.Tests/SomosCotorra.Gateway.Tests.csproj`; una clase: añade `--treenode-filter "/*/*/<Clase>/*"` (p. ej. `RoutingTests`, `SignalRTests`, `RateLimitingTests`). Las seis categorías también aplican al gateway.
- Usan Testcontainers (PostgreSQL, Redis, MinIO y LiveKit): necesitan Docker en marcha.
- Migraciones: `dotnet-ef` va fijado en `dotnet-tools.json` (raíz); `dotnet tool restore` y luego `dotnet ef migrations add <Nombre> --project api/src/SomosCotorra.Api`.
