# Requisitos de contraseña: tareas

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [plan.md](plan.md)

Rutas de la API relativas a `api/src/SomosCotorra.Api/`, las de pruebas de la API a `api/tests/SomosCotorra.Api.Tests/` y las de la web a `web/`, salvo que se indique otra cosa. Estado: **en curso**. Un `implementador` trabaja ya en el cambio (rama `feature/strict-password-policy`); ninguna tarea está hecha ni revisada todavía y las líneas citadas son las de `1caeca3`. Verificación común: en la API, `dotnet build api/SomosCotorra.slnx` y `dotnet test api/SomosCotorra.slnx` (con Docker); en la web, `npm run build`, `npm run lint`, `npm test` y la e2e relacionada. Los mensajes de commit siguen Conventional Commits y no llevan atribución a IA; los ejecuta el usuario.

## 1. Política en la API

- [ ] **T-01** Activar las reglas de composición en Identity y actualizar el mensaje de la política.
  - Requisitos: RF-01, RF-02, RF-03, RF-04.
  - Archivos: `Program.cs` (líneas 151-154), `Auth/AuthEndpoints.cs` (línea 81), `Account/AccountEndpoints.cs` (línea 120).
  - Dependencias: ninguna.
  - Hecho cuando: `RequireDigit`, `RequireLowercase`, `RequireUppercase` y `RequireNonAlphanumeric` valen `true`, `RequiredLength` sigue en 10, el registro y el cambio devuelven el mensaje de la política de [intent.md](intent.md) (mismo texto en ambos, idealmente una constante compartida) y login, cambio de correo y borrado no cambian; `dotnet build` verde.
- [ ] **T-02** Adaptar los datos de prueba de la API a la política.
  - Requisitos: RNF-03.
  - Archivos: `Support/ApiFactory.cs` (`TestPass`, línea 36), `AccountTests.cs` (`NewPass`, línea 23; línea 261), `AuthTests.cs` (línea 85), `ValidationContractTests.cs` (mensaje en la línea 40; líneas 174, 183 y 293).
  - Dependencias: T-01.
  - Hecho cuando: `TestPass` y `NewPass` cumplen la política con valores ficticios, los nombres no disparan el escáner (`.githooks/lib/leak-rules.mjs:36-41`), `ValidationContractTests` espera el mensaje nuevo y la suite existente vuelve a estar verde.
- [ ] **T-03** Pruebas de la política en la API (seis categorías de `.claude/skills/pruebas-api/SKILL.md`).
  - Requisitos: RF-01 a RF-04, RNF-01, RNF-04.
  - Archivos: `AuthTests.cs`, `AccountTests.cs`, `ValidationContractTests.cs` (o `PasswordPolicyTests.cs` nuevo).
  - Dependencias: T-02.
  - Hecho cuando: cubren éxito (registro y cambio válidos), validaciones (falta cada regla y 9 caracteres, en `password` y `newPassword` con el mensaje exacto), límites (10 exactos, 128 y 129, ñ/tilde/espacio como símbolo, `Á` no es mayúscula), errores (la invitación no se consume; el cambio rechazado no rota el stamp ni corta la otra sesión), negativos (la nueva fuera de política no suma fallos; una cuenta heredada con hash fijado sin validador entra, refresca, cambia el correo, borra la cuenta y usa su contraseña como actual) e interacciones (logs sin la contraseña con `CaptureLoggerProvider`); `dotnet test api/SomosCotorra.slnx` verde.
- [ ] **T-04** Revisión del `supervisor` del incremento 1.
  - Requisitos: RF-01 a RF-04, RNF-03, RNF-04.
  - Archivos: ninguno (revisión).
  - Dependencias: T-01 a T-03.
  - Hecho cuando: informe `APROBADO` o `CAMBIOS REQUERIDOS`.

## 2. Componente y formularios en la web

- [ ] **T-05** Módulo de política del cliente.
  - Requisitos: RF-01, RF-05, RNF-01.
  - Archivos: `src/components/passwordPolicy.ts` (nuevo).
  - Dependencias: ninguna.
  - Hecho cuando: exporta los cinco requisitos con los textos de [intent.md](intent.md), `meetsPasswordPolicy`, `passwordStrength` con los niveles de RF-05 («Fuerte» solo con los cinco) y los mensajes de política y no coincidencia; las expresiones son ASCII como Identity y la longitud usa `.length`; un comentario lo ata a `Program.cs`.
- [ ] **T-06** `Field` ampliado, iconos, `PasswordField` y estilos.
  - Requisitos: RF-05, RNF-02, RNF-05.
  - Archivos: `src/components/Field.tsx`, `src/components/icons.tsx`, `src/components/PasswordField.tsx` (nuevo), `src/styles.css`.
  - Dependencias: T-05.
  - Hecho cuando: `Field` acepta `trailing` y `children` y **combina** el `aria-describedby` recibido con el de error y pista (sin ellos, mismo marcado que hoy); `PasswordField` tiene el ojo `type="button"` con «Mostrar contraseña», `aria-pressed` y `title` alterno, la barra de 4 segmentos `aria-hidden` con texto de nivel, la lista «Requisitos de la contraseña» con estado en texto e iconos decorativos, y `autoCapitalize`/`autoCorrect`/`spellCheck` desactivados; estilos solo por clases y `data-level`, sin `style` en línea ni dependencias nuevas.
- [ ] **T-07** Registro con `PasswordField` y «Repite la contraseña».
  - Requisitos: RF-06, RNF-02.
  - Archivos: `src/pages/AuthPages.tsx` (`RegisterForm`, líneas 73-112).
  - Dependencias: T-06.
  - Hecho cuando: cumple los CA de RF-06: «Contraseña» es `PasswordField` sin la pista antigua, «Repite la contraseña» va detrás, la política y la coincidencia se comprueban antes de `setBusy(true)` y sin petición si fallan, y el 400 de la API en `password` se sigue mostrando; `/invite/:code` sin sesión tiene los mismos campos.
- [ ] **T-08** Cambio de contraseña con `PasswordField` y la política.
  - Requisitos: RF-07.
  - Archivos: `src/account/AccountSection.tsx` (`PasswordForm`, líneas 162-207).
  - Dependencias: T-06.
  - Hecho cuando: cumple los CA de RF-07: «Contraseña nueva» es `PasswordField` sin la pista antigua, el envío comprueba política y coincidencia sin petición si fallan y la contraseña actual no se valida contra la política.
- [ ] **T-09** Pruebas Vitest.
  - Requisitos: RF-01, RF-05 a RF-07, RNF-01, RNF-02, RNF-03.
  - Archivos: `src/components/passwordPolicy.test.ts`, `src/components/PasswordField.test.tsx`, `src/pages/AuthPages.test.tsx` (nuevos), `src/pages/UserSettingsPage.test.tsx` (líneas 142-170 y caso nuevo).
  - Dependencias: T-07, T-08.
  - Hecho cuando: cubren la tabla de RF-01 (misma que T-03), los niveles de RF-05, el ojo (cambia `type` y `aria-pressed`, no envía el formulario), la lista con estado en texto, el `aria-describedby` combinado con el error, el registro (válido llama a `register`; política o repetición incorrectas no llaman y muestran el error) y el cambio de contraseña (nueva fuera de política sin petición) con valores ficticios válidos; `npm run build`, `npm run lint` y `npm test` verdes.
- [ ] **T-10** Revisión del `supervisor` del incremento 2.
  - Requisitos: RF-05 a RF-07, RNF-01, RNF-02, RNF-05.
  - Archivos: ninguno (revisión).
  - Dependencias: T-05 a T-09.
  - Hecho cuando: informe `APROBADO` o `CAMBIOS REQUERIDOS`.

## 3. e2e, documentación y cierre

- [ ] **T-11** Adaptar las e2e.
  - Requisitos: RF-06, RNF-03.
  - Archivos: `web/e2e/support.ts` (`secretoAleatorio`, líneas 56-59; `registrarPorUi`, líneas 196-209), `web/e2e/sesion.spec.ts` (líneas 99-110), `web/e2e/flujos.spec.ts` (líneas 40-44).
  - Dependencias: T-04, T-10.
  - Hecho cuando: `secretoAleatorio` garantiza los cinco requisitos en cada llamada y su comentario lo dice; los registros por la interfaz rellenan «Contraseña» con `exact: true` y «Repite la contraseña» con el mismo valor; las e2e de login no cambian; `sesion`, `flujos` y `perfil` verdes.
- [ ] **T-12** Documentación.
  - Requisitos: RNF-05.
  - Archivos: `README.md` (sección de cuenta, zona de las líneas 93-109).
  - Dependencias: T-04, T-10.
  - Hecho cuando: el README describe la política (requisitos, máximo 128, mensaje en `password`/`newPassword`, login y borrado sin política, réplica en `web/src/components/passwordPolicy.ts`), coincide con la implementación, no toca la contraseña de canal e2ee y no contiene credenciales ni datos reales.
- [ ] **T-13** Verificación global.
  - Requisitos: RNF-03, RNF-05.
  - Archivos: ninguno.
  - Dependencias: T-11, T-12.
  - Hecho cuando: pasan `dotnet build` y `dotnet test api/SomosCotorra.slnx`, `npm run build`, `npm run lint`, `npm test`, `npm run test:e2e` y `node .githooks/scan-leaks.mjs --all`; `git diff` de `package.json`, `package-lock.json` y `.csproj` vacío y sin archivos en `infra/` ni `desktop/`.
- [ ] **T-14** Revisión final del `supervisor`.
  - Requisitos: todos.
  - Archivos: ninguno (revisión). Propuesta de mensajes de commit en Conventional Commits, sin atribución a IA.
  - Dependencias: T-13.
  - Hecho cuando: informe del `supervisor`; dos rechazos seguidos implican consultar al usuario.

## Trazabilidad requisito a tareas

| Requisito | Tareas |
|---|---|
| RF-01 Política de contraseñas nuevas | T-01, T-03, T-05, T-09 |
| RF-02 La API exige la política en el registro | T-01, T-03 |
| RF-03 La API exige la política en el cambio de contraseña | T-01, T-03 |
| RF-04 Login y borrado no aplican la política | T-01, T-03 (cuenta heredada) |
| RF-05 Componente de contraseña nueva | T-05, T-06, T-09 |
| RF-06 Registro con la política y «Repite la contraseña» | T-07, T-09, T-11 |
| RF-07 Cambio de contraseña con la política | T-08, T-09 |
| RNF-01 Paridad cliente y API | T-03, T-05, T-09 |
| RNF-02 Accesibilidad | T-06, T-07, T-09, T-10 |
| RNF-03 Contrato de pruebas y datos de prueba | T-02, T-09, T-11, T-13 |
| RNF-04 Privacidad | T-03 (logs con `CaptureLoggerProvider`) |
| RNF-05 Restricciones | T-06, T-12, T-13 |
