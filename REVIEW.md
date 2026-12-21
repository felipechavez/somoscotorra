# Guía de revisión de código

Criterios para revisar cambios en Cotorra (revisión humana, `supervisor` y `/code-review`). Complementa [AGENTS.md](AGENTS.md).

## Prioridad de los hallazgos

1. **Seguridad y privacidad**: credenciales, PII, permisos, tokens.
2. **Corrección**: errores de lógica, condiciones de carrera, manejo de errores.
3. **Pruebas**: cobertura de lo nuevo o modificado.
4. **Convenciones y mantenibilidad**.

No se reportan preferencias de estilo que el linter o el formateador ya cubren.

## Seguridad y privacidad

- Ninguna credencial en el repositorio, ni de desarrollo: solo variables de entorno y `.env.example` con valores vacíos o `changeme`.
- Solo datos ficticios en código, pruebas, semillas y documentación (`usuario@example.com`).
- Los logs no incluyen contraseñas, tokens, correos, teléfonos ni contenido de mensajes; los usuarios se identifican por ID interno.
- Las respuestas de la API devuelven solo los campos que el cliente necesita.
- El backend valida los permisos del canal antes de emitir el token de LiveKit; el cliente nunca recibe la clave secreta.
- Las claves de firma del escritorio nunca entran en el repositorio.
- Los medios pasan siempre por LiveKit; no se implementa WebRTC propio.

## API (`api/`)

- Todo código nuevo o modificado lleva pruebas de las seis categorías (las cinco primeras son obligatorias); ver `.claude/skills/pruebas-api/SKILL.md`.
- Autorización comprobada en cada endpoint y en cada método de hub de SignalR.
- Validación de entrada y límites (tamaño, tasa) en los bordes.
- Migraciones reversibles y sin pérdida de datos.

## Web (`web/`) y escritorio (`desktop/`)

- `npm run build`, `npm run lint` y `npm test` pasan; en `desktop/src-tauri`, `cargo fmt --check`, `cargo clippy --all-targets --locked -- -D warnings` y `cargo test --locked`.
- Sin dependencias nuevas que no se hayan pedido.
- El puente con lo nativo (`web/src/desktop/`) no amplía permisos de Tauri sin justificarlo.
- Cumple la CSP vigente.

## Alcance y proceso

- El cambio hace solo lo pedido: sin refactorizaciones ni dependencias adicionales.
- No se afirma que algo funciona sin haberlo ejecutado.
- Mensajes de commit en formato Conventional Commits, sin `Co-Authored-By` ni atribución a una IA.
- No se usa `--no-verify` ni se cambia `core.hooksPath`.
- Los cambios en `.claude/settings.json`, `.claude/hooks/` y `.githooks/` solo se aceptan si el usuario los pidió.

## Formato del informe

Cada hallazgo indica archivo y línea, el problema, un escenario concreto de fallo y la corrección sugerida. Termina con un veredicto: `APROBADO` o `CAMBIOS REQUERIDOS`.
