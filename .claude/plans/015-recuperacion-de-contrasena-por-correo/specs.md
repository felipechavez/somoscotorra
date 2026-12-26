# Recuperación de contraseña por correo: requisitos

Documentos relacionados: [intent.md](intent.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

Todo se aplica al modo `oidc`. «Cuenta con segundo factor» es la que tiene app de autenticación (TOTP), passkey o códigos de recuperación en Keycloak. Datos de ejemplo ficticios (`usuario@example.com`).

## Requisitos funcionales

### RF-01 Prueba de concepto y puerta

Antes de implementar los incrementos 2 a 5 se comprueba en local, contra Keycloak 26.8.2 y con datos ficticios, lo que el diseño supone y no está verificado (preguntas Q1 a Q10 de [plan.md](plan.md)).

Criterios de aceptación:

- Hay un `poc.md` en esta carpeta con cada pregunta, el comando o los pasos, el resultado y su consecuencia en el diseño.
- Si Q1, Q2 o Q3 (segundo factor en el flujo, denegación sin factor y nueva entrada) fallan, no se sigue: se actualiza el plan y decide el usuario.
- Nada se ejecuta contra producción.

### RF-02 Pedir el enlace

La pantalla de entrada de Keycloak ofrece «¿La olvidaste?» junto a la contraseña. Lleva a una página con un solo campo, «Correo electrónico», el botón «Enviar enlace» y un enlace para volver.

Criterios de aceptación:

- Dado el realm con la recuperación activa, cuando se abre la entrada, entonces aparece «¿La olvidaste?» y su destino es el que da Keycloak (`url.loginResetCredentialsUrl`).
- Dada la recuperación apagada (`resetPasswordAllowed=false`), entonces el enlace no aparece.
- Dada una reautenticación (correo oculto), entonces el enlace tampoco aparece: esa persona ya tiene sesión y dispone de «Cambiar contraseña».
- Cuando se envía el formulario, entonces se muestra «Si hay una cuenta con ese correo, recibirás un enlace para elegir una contraseña nueva. Caduca en 15 minutos. Revisa también el correo no deseado.».
- Dado un campo vacío, entonces hay un error junto al campo y no se envía ningún correo.

### RF-03 Enlace de un solo uso y con caducidad

Criterios de aceptación:

- El enlace apunta al origen público de la app, bajo `/idp/realms/cotorra/`.
- Dado un enlace con más de 15 minutos, cuando se abre, entonces no permite cambiar la contraseña y ofrece pedir otro.
- Dado un enlace con el que ya se cambió la contraseña, cuando se vuelve a abrir, entonces no permite cambiarla otra vez.
- Dada una petición `GET` previa de un analizador de correo, entonces el enlace sigue sirviendo a la persona (sin verificar: Q5).
- Dado un cambio de correo posterior al envío, entonces el enlace enviado al buzón antiguo deja de servir (sin verificar: Q5). Si Keycloak no lo hace, se documenta como riesgo acotado por los 15 minutos y el segundo factor.

### RF-04 El segundo factor es obligatorio y no se toca

Tras abrir el enlace y **antes** de elegir la contraseña, Keycloak pide un segundo factor: TOTP, passkey o código de recuperación.

Criterios de aceptación:

- Dada una cuenta con segundo factor, cuando se abre el enlace, entonces no se llega a la página de contraseña nueva sin superar el segundo factor.
- Dado un código erróneo, entonces la contraseña no cambia.
- Dada una cuenta sin segundo factor, cuando se abre el enlace, entonces se muestra «Esta cuenta aún no tiene un segundo factor y no se puede recuperar por correo. Pide ayuda a un administrador.» y la contraseña no cambia. El aviso solo aparece tras abrir el enlace, nunca al pedirlo.
- Cuando se completa la recuperación, entonces las credenciales `otp`, `webauthn` y `recovery-authn-codes` son las mismas que antes, salvo el código de recuperación gastado.
- El flujo de recuperación del realm no contiene ningún paso que restablezca el OTP.

### RF-05 Contraseña nueva y nueva entrada

Se usa la página «Elige una contraseña nueva.» del tema, con los requisitos del plan 007: repetición, ojo, barra y lista.

Criterios de aceptación:

- La política es la del realm (`infra/keycloak/realm-cotorra.json:19`), con los mismos mensajes que en la app.
- Cuando se guarda la contraseña, entonces **no** se abre sesión en la app: se muestra «Contraseña cambiada» y un enlace para entrar.
- Dada la contraseña nueva, cuando se entra con ella y el segundo factor, entonces se abre la sesión. Con la anterior, se rechaza.
- Aunque Keycloak devolviera al callback una entrada sin `acr` de nivel 2, la API no abre sesión (ya implementado; no debe cambiar).

### RF-06 Cierre de las sesiones de la app

Cuando la contraseña de Keycloak cambia fuera del flujo «Cambiar contraseña» de la app, la API cierra todas las sesiones de esa cuenta. La señal es la fecha de creación (`createdDate`) de la credencial de contraseña, comparada con la última que la API conoce de ese usuario.

Criterios de aceptación:

- Dada una cuenta con sesiones abiertas, cuando la reconciliación ve una fecha posterior a la guardada, entonces rota el sello, revoca todos los refresh, cierra las sesiones de Keycloak (mejor esfuerzo), desconecta SignalR y guarda la fecha nueva. Un JWT anterior deja de valer en el acto (`sst`).
- Dada una cuenta sin fecha guardada, entonces se guarda la actual y **no** se cierra nada (primera pasada tras desplegar).
- Dada una segunda pasada sin cambios, entonces no hace nada.
- Dada una entrada cuya autenticación (`auth_time`) es anterior al último cambio de contraseña, o sin `auth_time`, entonces no se abre sesión, se cierra esa sesión de Keycloak y se vuelve a `/login?error=oidc`. La comparación se hace en segundos enteros, para no rechazar una entrada hecha en el mismo segundo.
- Dada una entrada posterior al cambio, entonces primero se cierran las sesiones antiguas y después se abre la nueva, que no se cierra en la siguiente pasada.
- Dado el cambio desde la app (`action=update_password`), entonces la sesión actual se conserva, como hoy, también tras la siguiente pasada.
- Dado un fallo al leer la credencial en una entrada, entonces la entrada sigue adelante y lo corrige la reconciliación. En la reconciliación, el fallo de un usuario no impide revisar a los demás.
- Dada una cuenta borrada o deshabilitada, entonces no se consulta. En `local` y `dual` no se hace nada.

### RF-07 Correo de recuperación

Criterios de aceptación:

- Asunto «Restablece tu contraseña de Cotorra», en español, con versión HTML y de texto plano y el mismo contenido.
- Contiene: qué se ha pedido, el enlace, cuánto dura, que se pedirá el segundo factor y qué hacer si no lo pidió la persona («Ignora este correo: tu contraseña no cambia»).
- No contiene el nombre visible, la dirección, imágenes, fuentes, estilos externos ni píxeles de seguimiento. La única URL es el enlace.
- Remitente «Cotorra» con la dirección de `SMTP_FROM`.

### RF-08 SMTP y realm ya importado

Criterios de aceptación:

- Las variables son `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY` (`starttls`, `ssl` o `none`), `SMTP_FROM`, `SMTP_USER` y `SMTP_PASSWORD`, vacías en los archivos de ejemplo.
- `infra/keycloak/apply-recovery.sh` deja en el realm el SMTP, el tema de correo, la duración del enlace, el flujo de recuperación y `resetPasswordAllowed=true`.
- Dado un realm ya configurado, cuando se vuelve a ejecutar, entonces termina con 0 y no duplica nada.
- `--check` no escribe: sale con 0 si todo coincide y con 1 si falta algo, diciendo qué. `--off` solo apaga `resetPasswordAllowed`.
- Dado `SMTP_SECURITY=none` con un servidor que no sea el de pruebas local, o una variable obligatoria vacía, entonces falla sin tocar el realm.
- El script no imprime contraseñas ni las pasa como argumento, y borra su configuración temporal también si falla.
- Los usuarios, sus credenciales y el resto del realm no cambian.

### RF-09 Entorno local

Criterios de aceptación:

- `infra/docker-compose.yml` incluye Mailpit, con el SMTP solo en la red interna y su buzón en `127.0.0.1:8025`. No está en `infra/docker-compose.prod.yml`.
- `infra/levantar-local.ps1` ejecuta el script contra el Keycloak local. Repetirlo no falla.
- Ningún correo sale a Internet.

### RF-10 Otro dispositivo y app de escritorio

Criterios de aceptación:

- Dado un enlace abierto en un navegador distinto del que lo pidió, entonces la recuperación se completa igual.
- Al terminar, la página dice que ya se puede volver a Cotorra, en el navegador o en la app de escritorio, y entrar con la contraseña nueva.
- En el escritorio, «¿La olvidaste?» y la petición del enlace ocurren dentro de la ventana, porque es el mismo origen. El enlace del correo se abre en el navegador del sistema. Después se entra desde la ventana sin reinstalar ni publicar una versión nueva.
- Si la página de entrada que quedó abierta ha caducado, ofrece volver a empezar.

### RF-11 Activación y apagado

Criterios de aceptación:

- Dada la versión nueva desplegada sin variables `SMTP_*` y sin ejecutar el script, entonces todo arranca igual que antes y no aparece «¿La olvidaste?».
- Cuando se ejecuta `--off`, entonces el enlace desaparece sin desplegar ni reiniciar, y pedir la recuperación por URL directa no envía correos.

## Requisitos no funcionales

### RNF-01 Sin enumeración de cuentas

- Dados un correo con cuenta, otro sin ella y uno de una cuenta deshabilitada, entonces el código de estado, la página y el texto son iguales.
- Se mide la diferencia de tiempo entre los dos primeros casos y se anota (Q7).
- Se comprueba qué responde Keycloak cuando el SMTP falla (Q7). Si solo falla para las cuentas que existen, se anota como riesgo residual y se minimiza con el texto del tema.

### RNF-02 Límites y abuso

- Dada una IP con 10 envíos a la ruta de recuperación en 15 minutos, entonces el siguiente recibe 429 y no llega a Keycloak. Los `GET` y el resto de rutas no se ven afectados.
- Variar mayúsculas o añadir parámetros a la ruta no permite saltarse los límites: como mínimo se aplica el actual de formularios (20 por 60 s).
- El límite sigue desactivándose solo con `RATE_LIMITING_ENABLED=false`, en local.
- La guía indica fijar un tope diario en el proveedor de correo.

### RNF-03 Privacidad y logs

- Dado un recorrido completo, una petición con un correo inexistente, un SMTP caído y un destinatario rechazado, entonces los logs de Keycloak, gateway y API no contienen ninguna dirección de correo ni el valor del enlace.
- Dado Keycloak o el gateway caídos, cuando se abre un enlace, entonces el log de Caddy no contiene el valor de `key`.
- No se añade `jboss-logging` ni se activan eventos. El `KC_LOG_LEVEL` actual se conserva; si hace falta silenciar algo más, se añade solo la categoría necesaria.
- La API registra el cierre de sesiones solo con IDs.
- El proveedor tiene desactivado el seguimiento de clics y aperturas: con él, los enlaces apuntarían a su dominio y cada clic, con el valor secreto, pasaría por sus servidores de seguimiento. El proveedor ve de todos modos el contenido del correo que transporta; por eso el enlace caduca pronto y no basta sin el segundo factor.

### RNF-04 Secretos

- `SMTP_PASSWORD` no aparece en el repositorio, en el realm exportado, en `keycloak.dump`, en los logs ni en la lista de procesos. Si Q8 lo descarta, se acepta en la base de Keycloak y la guía lo dice.
- `node .githooks/scan-leaks.mjs --all` termina en verde.

### RNF-05 Pruebas

- El código de `api/` lleva las categorías de `.claude/skills/pruebas-api/SKILL.md`; las cinco primeras son obligatorias, también en el gateway.
- El tema se prueba con Vitest y el recorrido real con Playwright en `oidc`, leyendo el correo de Mailpit. La CI no ejecuta las e2e: se ejecutan en local y se anota el resultado.

### RNF-06 Accesibilidad y CSP

- Las páginas nuevas usan `AuthLayout`, `Field` y los componentes del plan 007, con un solo `h1`, errores enlazados al campo, avisos con `role="status"` o `role="alert"` y uso completo con teclado.
- La CSP de `/idp` no cambia (`infra/Caddyfile:103`) y no hay violaciones en el recorrido.

### RNF-07 Despliegue y documentación

- La migración de la base es aditiva: la versión anterior de la API funciona con ella.
- `infra/PRODUCCION.md` explica requisitos de DNS (SPF, DKIM y DMARC), activación, comprobaciones, apagado, soporte a personas sin segundo factor y efecto en la vuelta atrás.
- `infra/DESARROLLO-LOCAL.md`, `docs/referencia.md`, `README.md` y `AGENTS.md` quedan al día.
