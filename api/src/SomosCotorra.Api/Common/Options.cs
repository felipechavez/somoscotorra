namespace SomosCotorra.Api.Common;

public sealed class JwtOptions
{
    public const string Section = "Jwt";

    /// <summary>Clave de firma HS256. Debe venir de configuración (mínimo 32 bytes).</summary>
    public string SigningKey { get; set; } = string.Empty;
    public string Issuer { get; set; } = "somoscotorra";
    public string Audience { get; set; } = "somoscotorra";
    public int AccessTokenMinutes { get; set; } = 15;
}

/// <summary>Cómo se autentican los usuarios: solo contraseña propia, ambos o solo Keycloak (plan 008).</summary>
public enum AuthMode
{
    Local,
    Dual,
    Oidc,
}

public sealed class AuthOptions
{
    public const string Section = "Auth";

    public int RefreshTokenDays { get; set; } = 30;

    /// <summary>Atributo Secure de la cookie de refresh. Solo se desactiva en desarrollo por HTTP.</summary>
    public bool CookieSecure { get; set; } = true;

    /// <summary>Modo de autenticación (<c>local</c> por defecto, <c>dual</c> u <c>oidc</c>). Se lee al arrancar.</summary>
    public AuthMode Mode { get; set; } = AuthMode.Local;

    /// <summary>Minutos de validez de una reautenticación reciente (RF-12).</summary>
    public int ReauthMinutes { get; set; } = 5;
}

/// <summary>Cliente OIDC de la API frente a Keycloak. Solo se valida cuando <c>Auth:Mode</c> no es <c>local</c>.</summary>
public sealed class OidcOptions
{
    public const string Section = "Oidc";

    /// <summary>Emisor público (el <c>iss</c> esperado), p. ej. https://cotorra.example/idp/realms/cotorra.</summary>
    public string Authority { get; set; } = string.Empty;

    /// <summary>URL interna del documento de descubrimiento (la API no sale a Internet para pedirlo).</summary>
    public string MetadataAddress { get; set; } = string.Empty;

    public string ClientId { get; set; } = string.Empty;
    public string ClientSecret { get; set; } = string.Empty;

    /// <summary>
    /// URL pública del callback (origen público más /api/auth/oidc/callback). Se fija en la petición: el gateway no
    /// reenvía el Host y deducirla de la petición daría una URL interna que Keycloak rechaza.
    /// </summary>
    public string RedirectUri { get; set; } = string.Empty;

    // Reconciliación con Keycloak (RF-15). MaxMissingRatio: si faltan en Keycloak más de esta fracción de los vínculos, no se actúa.
    public int ReconcileMinutes { get; set; } = 5;
    public int OrphanGraceHours { get; set; } = 24;
    public bool DeleteOrphans { get; set; }
    public double MaxMissingRatio { get; set; } = 0.1;

    /// <summary>Ausencias que siempre se toleran por pasada, aunque superen la fracción (con pocas cuentas, 10 % es menos de una).</summary>
    public int MinMissingAbsolute { get; set; } = 2;
}

/// <summary>Admin API de Keycloak (cuenta de servicio de la API). Solo se valida cuando <c>Auth:Mode</c> no es <c>local</c>.</summary>
public sealed class IdpAdminOptions
{
    public const string Section = "IdpAdmin";

    /// <summary>URL interna base de Keycloak, p. ej. http://keycloak:8080/idp.</summary>
    public string BaseUrl { get; set; } = string.Empty;
    public string Realm { get; set; } = "cotorra";
    public string ClientId { get; set; } = string.Empty;
    public string ClientSecret { get; set; } = string.Empty;

    /// <summary>Tope de cada llamada. Pasado el tiempo la petición sigue y el fallo solo deja un aviso.</summary>
    public int RequestTimeoutSeconds { get; set; } = 3;
}

/// <summary>Credencial y datos de <c>idp-admin recovery</c>. Solo los lee ese comando: la API en servicio no los enlaza.</summary>
public sealed class RecoveryOptions
{
    public const string Section = "Recovery";

    /// <summary>Administrador local del realm <c>master</c> (desarrollo).</summary>
    public string AdminUsername { get; set; } = string.Empty;
    public string AdminPassword { get; set; } = string.Empty;

    /// <summary>Cuenta de servicio temporal del realm <c>master</c> (producción).</summary>
    public string AdminClientId { get; set; } = string.Empty;
    public string AdminClientSecret { get; set; } = string.Empty;

    /// <summary><c>true</c> si el Keycloak en marcha tiene la contraseña SMTP en su almacén (D-30).</summary>
    public string SmtpPasswordReady { get; set; } = string.Empty;

    public bool UsesServiceAccount => AdminClientId.Length > 0 && AdminClientSecret.Length > 0;
}

public sealed class RateLimitingOptions
{
    public const string Section = "RateLimiting";

    public bool Enabled { get; set; } = true;
    public int AuthPermitLimit { get; set; } = 20;
    public int AuthWindowSeconds { get; set; } = 60;

    /// <summary>Creación de mensajes: máximo por usuario y ventana.</summary>
    public int MessagesPermitLimit { get; set; } = 10;
    public int MessagesWindowSeconds { get; set; } = 10;

    /// <summary>Editar y borrar mensajes: máximo por usuario y ventana.</summary>
    public int EditsPermitLimit { get; set; } = 20;
    public int EditsWindowSeconds { get; set; } = 10;

    /// <summary>Solicitudes de subida de adjuntos: máximo por usuario y ventana.</summary>
    public int UploadsPermitLimit { get; set; } = 10;
    public int UploadsWindowSeconds { get; set; } = 60;

    /// <summary>Emisión de tokens de voz: máximo por usuario y ventana.</summary>
    public int VoicePermitLimit { get; set; } = 20;
    public int VoiceWindowSeconds { get; set; } = 60;

    /// <summary>Cambios de silencio/ensordecimiento (PUT voice/me): más holgado, aparte del token para no bloquear reconexiones.</summary>
    public int VoiceStatePermitLimit { get; set; } = 120;
    public int VoiceStateWindowSeconds { get; set; } = 60;

    /// <summary>Reproducir sonidos (plan 021): máximo por usuario y ventana. El del canal está en <see cref="SoundOptions"/>.</summary>
    public int SoundPlayPermitLimit { get; set; } = 5;
    public int SoundPlayWindowSeconds { get; set; } = 10;

    /// <summary>Contraseña, correo, cierre de sesiones, borrado de cuenta y avatar: máximo por usuario y ventana.</summary>
    public int AccountPermitLimit { get; set; } = 10;
    public int AccountWindowSeconds { get; set; } = 60;
}

/// <summary>
/// Cabeceras X-Forwarded-For/Proto de un proxy inverso (Caddy en producción). Desactivado por defecto: sin
/// proxy, cualquier cliente podría falsear su IP. Al activarlo solo se confía en los proxies y redes indicados.
/// </summary>
public sealed class ForwardedHeadersSettings
{
    public const string Section = "ForwardedHeaders";

    public bool Enabled { get; set; }

    /// <summary>IP de proxies de confianza.</summary>
    public string[] KnownProxies { get; set; } = [];

    /// <summary>Redes de confianza en notación CIDR (p. ej. la subred de Docker donde está el proxy).</summary>
    public string[] KnownNetworks { get; set; } = [];
}

/// <summary>
/// Métricas Prometheus en /metrics. Desactivadas por defecto. Al activarlas, el endpoint solo responde en las
/// conexiones recibidas por <see cref="Port"/> (un puerto interno de Kestrel que no se publica ni se proxifica;
/// hay que añadirlo a ASPNETCORE_HTTP_PORTS). Por el puerto público, /metrics da 404.
/// </summary>
public sealed class MetricsOptions
{
    public const string Section = "Metrics";

    public bool Enabled { get; set; }
    public int Port { get; set; } = 9464;

    /// <summary>
    /// Puertos públicos de la API (los que proxifica Caddy). <see cref="Port"/> no puede coincidir con ninguno: se
    /// rechaza al arrancar para que /metrics no se sirva nunca por un puerto público por un error de configuración.
    /// </summary>
    public int[] PublicPorts { get; set; } = [8080];
}

public sealed class RedisOptions
{
    public const string Section = "Redis";

    /// <summary>Cadena de conexión de StackExchange.Redis (host:puerto,password=...). Obligatoria.</summary>
    public string ConnectionString { get; set; } = string.Empty;

    /// <summary>Prefijo de claves y de canales del backplane. Permite compartir un Redis entre entornos.</summary>
    public string Prefix { get; set; } = "somoscotorra";
}

public sealed class PresenceOptions
{
    public const string Section = "Presence";

    /// <summary>Vida de cada conexión en Redis sin latido. Una instancia caída deja de contar pasado este tiempo.</summary>
    public int ConnectionTtlSeconds { get; set; } = 60;
    public int HeartbeatSeconds { get; set; } = 20;

    /// <summary>Intervalo mínimo entre dos avisos «escribiendo» del mismo usuario en el mismo canal.</summary>
    public int TypingIntervalSeconds { get; set; } = 3;

    /// <summary>Tope de avisos «escribiendo» por usuario y minuto, sumando todos los canales.</summary>
    public int TypingUserLimitPerMinute { get; set; } = 30;

    /// <summary>Cada cuánto se comparan los grupos de las conexiones locales con las membresías de la BD.</summary>
    public int ReconcileSeconds { get; set; } = 60;

    /// <summary>
    /// Espera máxima de una operación de grupo o de difusión dentro de una petición HTTP. Con el backplane de Redis,
    /// una operación sobre una conexión que no está en esta instancia espera un ack (hasta ~30 s); si la conexión
    /// ya no existe, no llega nunca. Pasado el tiempo la petición sigue y el reconciliador y la outbox corrigen.
    /// </summary>
    public int GroupOperationTimeoutSeconds { get; set; } = 3;

    /// <summary>
    /// Cuánto tiempo se conservan las revocaciones de membresía para reconciliar. Debe superar la vida del access
    /// token (una conexión no vive más que su JWT); se valida al arrancar.
    /// </summary>
    public int RevocationWindowMinutes { get; set; } = 30;
}

public sealed class S3Options
{
    public const string Section = "S3";

    /// <summary>Endpoint al que se conecta la API (en el compose, http://minio:9000).</summary>
    public string Endpoint { get; set; } = string.Empty;

    /// <summary>Endpoint que ve el navegador; las URL prefirmadas se firman para este host. Por defecto, Endpoint.</summary>
    public string PublicEndpoint { get; set; } = string.Empty;

    public string Region { get; set; } = "us-east-1";
    public string AccessKey { get; set; } = string.Empty;
    public string SecretKey { get; set; } = string.Empty;
    public string Bucket { get; set; } = string.Empty;
    public bool ForcePathStyle { get; set; } = true;

    /// <summary>Crea el bucket y aplica CORS al arrancar.</summary>
    public bool EnsureBucket { get; set; } = true;

    /// <summary>Orígenes del cliente web permitidos por CORS del bucket (si el proveedor lo soporta).</summary>
    public string[] CorsAllowedOrigins { get; set; } = ["http://localhost:5173"];
}

public sealed class AttachmentOptions
{
    public const string Section = "Attachments";

    public long MaxSizeBytes { get; set; } = 25L * 1024 * 1024;
    /// <summary>
    /// Vida de la URL PUT. Riesgo residual: hasta que caduca, su dueño puede volver a subir otro contenido del
    /// mismo tamaño y tipo sobre el objeto, incluso ya adjuntado. Solo afecta a su propio adjunto; por eso es corta.
    /// </summary>
    public int UploadUrlMinutes { get; set; } = 5;
    public int DownloadUrlMinutes { get; set; } = 5;
    public int PendingTtlHours { get; set; } = 24;
    public int CleanupIntervalSeconds { get; set; } = 300;
}

public sealed class AvatarOptions
{
    public const string Section = "Avatars";

    /// <summary>Tamaño máximo del cuerpo de PUT /api/me/avatar. El cliente recorta a 256 px, así que 512 KB sobra.</summary>
    public long MaxSizeBytes { get; set; } = 512L * 1024;
    public int DownloadUrlMinutes { get; set; } = 60;
}

public sealed class SoundOptions
{
    public const string Section = "Sounds";

    /// <summary>Máximo de sonidos por servidor.</summary>
    public int MaxPerServer { get; set; } = 24;
    public int DownloadUrlMinutes { get; set; } = 5;

    /// <summary>Reproducciones por canal y ventana, contadas entre todas las instancias.</summary>
    public int ChannelPlayPermitLimit { get; set; } = 10;
    public int ChannelPlayWindowSeconds { get; set; } = 10;
}

public sealed class LiveKitOptions
{
    public const string Section = "LiveKit";

    /// <summary>URL interna a la que se conecta la API (en el compose, http://livekit:7880): RoomService.</summary>
    public string Url { get; set; } = string.Empty;

    /// <summary>URL pública que usa el navegador para conectar (WebSocket). Distinta de la interna.</summary>
    public string PublicUrl { get; set; } = string.Empty;

    /// <summary>Clave y secreto de la API de LiveKit. Firman los tokens y verifican los webhooks. El secreto nunca llega al cliente.</summary>
    public string ApiKey { get; set; } = string.Empty;
    public string ApiSecret { get; set; } = string.Empty;

    /// <summary>Vida del token de acceso a la sala. Solo vale para entrar; una conexión ya abierta no caduca con él.</summary>
    public int TokenMinutes { get; set; } = 10;

    /// <summary>Máximo de participantes por sala (lo aplica LiveKit al crearla y la API lo comprueba antes de emitir el token).</summary>
    public int MaxParticipantsPerRoom { get; set; } = 25;

    /// <summary>
    /// Tope de cada llamada a LiveKit dentro de una petición HTTP. Pasado el tiempo la petición sigue y la
    /// reconciliación periódica y la outbox (VoiceCleanups) corrigen lo pendiente.
    /// </summary>
    public int RequestTimeoutSeconds { get; set; } = 3;

    /// <summary>Cada cuánto se reconcilia el estado de voz con LiveKit y se reintenta la outbox.</summary>
    public int ReconcileSeconds { get; set; } = 60;

    /// <summary>Las limpiezas pendientes que siguen fallando pasado este tiempo se descartan (lo cubre la reconciliación).</summary>
    public int CleanupRetentionHours { get; set; } = 24;

    /// <summary>Tamaño máximo del cuerpo de un webhook.</summary>
    public int WebhookMaxBodyBytes { get; set; } = 64 * 1024;
}
