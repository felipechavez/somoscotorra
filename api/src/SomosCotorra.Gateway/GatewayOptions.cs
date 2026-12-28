/// <summary>
/// Cabeceras X-Forwarded-For/Proto del proxy inverso (Caddy en producción). Mismo contrato que en la API:
/// desactivado por defecto (sin proxy, cualquier cliente podría falsear su IP) y, al activarlo, solo se confía
/// en los proxies y redes indicados.
/// </summary>
public sealed class ForwardedHeadersSettings
{
    public const string Section = "ForwardedHeaders";

    public bool Enabled { get; set; }

    /// <summary>IP de proxies de confianza.</summary>
    public string[] KnownProxies { get; set; } = [];

    /// <summary>Redes de confianza en notación CIDR.</summary>
    public string[] KnownNetworks { get; set; } = [];
}

/// <summary>
/// Límite global de peticiones por IP del cliente (ya resuelta por las cabeceras reenviadas): ventana fija y sin
/// cola. Los contadores son por instancia del gateway. Los límites de la API (auth, por usuario) siguen en la API.
/// </summary>
public sealed class GatewayRateLimitingOptions
{
    public const string Section = "RateLimiting";

    public bool Enabled { get; set; } = true;

    public int GlobalPermitLimit { get; set; } = 600;

    public int GlobalWindowSeconds { get; set; } = 60;

    /// <summary>
    /// POST al realm de Keycloak (formularios, token y cualquier otro que acepte credenciales) por IP y ventana, además
    /// del límite global. La API habla con Keycloak por la red interna y no pasa por aquí.
    /// </summary>
    public int IdpLoginPermitLimit { get; set; } = 20;

    public int IdpLoginWindowSeconds { get; set; } = 60;

    /// <summary>
    /// Peticiones a la página de recuperación de contraseña (login-actions/reset-credentials) por IP y ventana, con
    /// cualquier método: repetir su GET reenvía el correo. Aparte del límite de formularios.
    /// </summary>
    public int IdpResetPermitLimit { get; set; } = 10;

    public int IdpResetWindowSeconds { get; set; } = 900;
}

/// <summary>
/// Métricas Prometheus en /metrics. Desactivadas por defecto. Al activarlas, el endpoint solo responde en las
/// conexiones recibidas por <see cref="Port"/> (un puerto interno de Kestrel que no se publica ni se proxifica; hay
/// que añadirlo a ASPNETCORE_HTTP_PORTS). Por el puerto público, /metrics da 404 y no se reenvía.
/// </summary>
public sealed class MetricsOptions
{
    public const string Section = "Metrics";

    public bool Enabled { get; set; }
    public int Port { get; set; } = 9464;

    /// <summary>
    /// Puertos públicos del gateway (los que proxifica Caddy). <see cref="Port"/> no puede coincidir con ninguno:
    /// se rechaza al arrancar para que /metrics no se sirva nunca por un puerto público por un error de configuración.
    /// </summary>
    public int[] PublicPorts { get; set; } = [8080];
}
