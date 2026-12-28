using System.Net;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Options;
using OpenTelemetry.Metrics;

var builder = WebApplication.CreateBuilder(args);

// El gateway no añade su propia cabecera Server (RNF-04); las respuestas reenviadas conservan la de la API.
builder.WebHost.ConfigureKestrel(options => options.AddServerHeader = false);

// Sin URL con query ni tokens en los logs: se fija en Warning DESPUÉS de leer la configuración y para todos los
// proveedores (ver LogPrivacy). El gateway no añade logs propios con URL, cabeceras ni cuerpos.
builder.Services.PostConfigure<LoggerFilterOptions>(LogPrivacy.Apply);

builder.Services.AddReverseProxy()
    .LoadFromConfig(builder.Configuration.GetSection("ReverseProxy"));

// IP real del cliente. Solo se aplica si se activa y solo desde los proxies/redes indicados (Caddy): confiar en
// cualquiera permitiría falsear la IP y esquivar el límite. Con Enabled hace falta al menos un proxy o red válidos.
builder.Services.AddOptions<ForwardedHeadersSettings>()
    .Bind(builder.Configuration.GetSection(ForwardedHeadersSettings.Section))
    .Validate(o => !o.Enabled || ((o.KnownProxies.Length > 0 || o.KnownNetworks.Length > 0)
            && o.KnownProxies.All(p => IPAddress.TryParse(p, out _))
            && o.KnownNetworks.All(n => System.Net.IPNetwork.TryParse(n, out _))),
        "ForwardedHeaders: con Enabled hace falta al menos un proxy (KnownProxies) o red (KnownNetworks) válidos.")
    .ValidateOnStart();
builder.Services.AddOptions<ForwardedHeadersOptions>().Configure<IOptions<ForwardedHeadersSettings>>((forwarded, settings) =>
{
    forwarded.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    forwarded.ForwardLimit = 1;
    // Se descartan los valores por defecto (loopback): solo cuenta lo configurado.
    forwarded.KnownProxies.Clear();
    forwarded.KnownIPNetworks.Clear();
    foreach (var proxy in settings.Value.KnownProxies) forwarded.KnownProxies.Add(IPAddress.Parse(proxy));
    foreach (var network in settings.Value.KnownNetworks) forwarded.KnownIPNetworks.Add(System.Net.IPNetwork.Parse(network));
});

// Límite global por IP (ventana fija, sin cola). Se valida al arrancar solo si está activo.
builder.Services.AddOptions<GatewayRateLimitingOptions>()
    .Bind(builder.Configuration.GetSection(GatewayRateLimitingOptions.Section))
    .Validate(o => !o.Enabled || (o.GlobalPermitLimit > 0 && o.GlobalWindowSeconds > 0),
        "RateLimiting: GlobalPermitLimit y GlobalWindowSeconds deben ser mayores que 0.")
    .Validate(o => !o.Enabled || (o.IdpLoginPermitLimit > 0 && o.IdpLoginWindowSeconds > 0),
        "RateLimiting: IdpLoginPermitLimit y IdpLoginWindowSeconds deben ser mayores que 0.")
    .Validate(o => !o.Enabled || (o.IdpResetPermitLimit > 0 && o.IdpResetWindowSeconds > 0),
        "RateLimiting: IdpResetPermitLimit y IdpResetWindowSeconds deben ser mayores que 0.")
    .ValidateOnStart();
builder.Services.AddRateLimiter(limiter =>
{
    limiter.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    limiter.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(context =>
    {
        var options = context.RequestServices.GetRequiredService<IOptions<GatewayRateLimitingOptions>>().Value;
        if (!options.Enabled) return RateLimitPartition.GetNoLimiter("off");
        return RateLimitPartition.GetFixedWindowLimiter(
            context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = options.GlobalPermitLimit,
                Window = TimeSpan.FromSeconds(options.GlobalWindowSeconds),
                QueueLimit = 0,
            });
    });
    // Fuerza bruta contra Keycloak (POST al realm, ruta "idp-login"): Caddy no tiene limitador.
    limiter.AddPolicy("idp-login", context =>
    {
        var options = context.RequestServices.GetRequiredService<IOptions<GatewayRateLimitingOptions>>().Value;
        if (!options.Enabled) return RateLimitPartition.GetNoLimiter("off");
        return RateLimitPartition.GetFixedWindowLimiter(
            context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = options.IdpLoginPermitLimit,
                Window = TimeSpan.FromSeconds(options.IdpLoginWindowSeconds),
                QueueLimit = 0,
            });
    });
    // Recuperación de contraseña (ruta "idp-reset", todos los métodos): cada petición puede enviar un correo.
    limiter.AddPolicy("idp-reset", context =>
    {
        var options = context.RequestServices.GetRequiredService<IOptions<GatewayRateLimitingOptions>>().Value;
        if (!options.Enabled) return RateLimitPartition.GetNoLimiter("off");
        return RateLimitPartition.GetFixedWindowLimiter(
            context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = options.IdpResetPermitLimit,
                Window = TimeSpan.FromSeconds(options.IdpResetWindowSeconds),
                QueueLimit = 0,
            });
    });
    // El mismo 429 que la API, para que el cliente no distinga quién lo ha emitido.
    limiter.OnRejected = async (context, ct) =>
    {
        context.HttpContext.Response.StatusCode = StatusCodes.Status429TooManyRequests;
        await Results.Problem(
            statusCode: StatusCodes.Status429TooManyRequests,
            title: "Demasiadas peticiones",
            detail: "Has superado el límite de intentos. Inténtalo más tarde.")
            .ExecuteAsync(context.HttpContext);
    };
});

// Métricas (opcionales). Solo meters integrados de .NET/ASP.NET Core: sin etiquetas por usuario ni IP, y la ruta es la
// plantilla de YARP (http.route), no la URL con valores. La activación se lee al resolver el proveedor (no aquí): así
// también vale la configuración añadida por las pruebas. Con Metrics:Enabled en false no hay meters ni exportador.
builder.Services.AddOptions<MetricsOptions>().Bind(builder.Configuration.GetSection(MetricsOptions.Section))
    .Validate(o => !o.Enabled || o.Port is > 0 and <= 65535, "Metrics:Port debe ser un puerto válido (1-65535).")
    .Validate(o => !o.Enabled || !o.PublicPorts.Contains(o.Port),
        "Metrics:Port no puede ser un puerto público del gateway (Metrics:PublicPorts, por defecto 8080): /metrics debe servirse solo por un puerto interno.")
    .ValidateOnStart();
builder.Services.AddOpenTelemetry().WithMetrics(_ => { });
builder.Services.ConfigureOpenTelemetryMeterProvider((sp, m) =>
{
    if (!sp.GetRequiredService<IOptions<MetricsOptions>>().Value.Enabled) return;
    m.AddMeter("Microsoft.AspNetCore.Hosting", "Microsoft.AspNetCore.Server.Kestrel",
            "Microsoft.AspNetCore.RateLimiting", "System.Net.Http", "System.Runtime")
        .AddPrometheusExporter();
});

var app = builder.Build();

// El destino es obligatorio y debe ser una URL absoluta http o https. Se comprueba antes de que YARP
// cargue la configuración (con la configuración ya definitiva, también la de las pruebas) para dar un
// error claro; el mensaje no incluye el valor configurado.
var address = app.Configuration[ApiDestinationOptions.AddressKey];
if (!Uri.TryCreate(address, UriKind.Absolute, out var destination)
    || (destination.Scheme != Uri.UriSchemeHttp && destination.Scheme != Uri.UriSchemeHttps))
{
    throw new InvalidOperationException(
        $"{ApiDestinationOptions.AddressKey} es obligatorio y debe ser una URL absoluta http o https.");
}

// Keycloak es opcional (solo las rutas /idp): sin destino, esas rutas responden 503 y el resto funciona igual.
var idpAddress = app.Configuration[IdpDestinationOptions.AddressKey];
if (!string.IsNullOrEmpty(idpAddress) && (!Uri.TryCreate(idpAddress, UriKind.Absolute, out var idp)
    || (idp.Scheme != Uri.UriSchemeHttp && idp.Scheme != Uri.UriSchemeHttps)))
{
    throw new InvalidOperationException(
        $"{IdpDestinationOptions.AddressKey} debe ser una URL absoluta http o https.");
}

// Orden: IP real, enrutado y límite (el límite va después del enrutado para respetar DisableRateLimiting).
if (app.Configuration.GetValue<bool>($"{ForwardedHeadersSettings.Section}:Enabled"))
    app.UseForwardedHeaders();
// /metrics: solo en el puerto interno (Metrics:Port). Por el puerto público no existe: 404 y no se reenvía.
// Va antes del limitador, que no debe aplicarse al scraping.
var metrics = app.Services.GetRequiredService<IOptions<MetricsOptions>>().Value;
if (metrics.Enabled)
    app.UseOpenTelemetryPrometheusScrapingEndpoint(context =>
        context.Request.Path == "/metrics" && context.Connection.LocalPort == metrics.Port);

app.UseRouting();
app.UseRateLimiter();

// Salud propia del gateway: no consulta la API (el healthcheck de Docker no debe caer con ella) y queda fuera del límite.
app.MapGet("/healthz", () => Results.Json(new { status = "healthy" })).DisableRateLimiting();

// El webhook de LiveKit llega por la red interna directamente a la API: desde fuera, 404.
// Las rutas literales ganan a /api/{**catch-all} por precedencia; /api/livekit/webhooks sí se reenvía.
app.Map("/api/livekit/webhook", () => Results.NotFound());
app.Map("/api/livekit/webhook/{**rest}", () => Results.NotFound());

// Al personalizar el pipeline hay que repetir los pasos por defecto de YARP.
app.MapReverseProxy(pipeline =>
{
    pipeline.Use(ForwarderErrors.Handle);
    pipeline.UseSessionAffinity();
    pipeline.UseLoadBalancing();
    pipeline.UsePassiveHealthChecks();
});

app.Run();

public static class ApiDestinationOptions
{
    public const string AddressKey = "ReverseProxy:Clusters:api:Destinations:primary:Address";
}

public static class IdpDestinationOptions
{
    public const string AddressKey = "ReverseProxy:Clusters:keycloak:Destinations:primary:Address";
}

public partial class Program;
