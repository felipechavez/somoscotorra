using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Auth;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Data;

namespace SomosCotorra.Api.Auth.Idp;

/// <summary>
/// Subcomandos de administración del ejecutable de la API (<c>idp-migrate</c> e <c>idp-admin</c>, RF-16 y RF-27). Se ejecutan
/// con <c>docker compose run --rm api idp-migrate …</c>: usan la misma configuración y base de datos que la API, pero con un host
/// genérico, sin servidor web, sin servicios en segundo plano y sin ninguna dependencia de Redis, MinIO o LiveKit.
/// </summary>
public static class IdpCommandHost
{
    /// <summary>Todo en orden.</summary>
    public const int Ok = 0;

    /// <summary>La orden se ejecutó, pero queda trabajo manual (huecos, conflictos, usuarios que requieren alternativa).</summary>
    public const int Attention = 1;

    /// <summary>Fallo de ejecución (Keycloak o la base de datos no responden, configuración incompleta).</summary>
    public const int Failure = 2;

    /// <summary>Uso incorrecto o petición rechazada (argumentos, falta de <c>--yes</c>, <c>--sync</c> en modo oidc).</summary>
    public const int Usage = 64;

    public static bool IsCommand(string[] args) =>
        args.Length > 0 && (args[0] == IdpMigrationCommand.Name || args[0] == IdpAdminCommand.Name);

    /// <summary>
    /// Ejecuta el subcomando y devuelve el código de salida. <paramref name="configure"/> permite a las pruebas añadir
    /// configuración y sustituir servicios. Nunca imprime mensajes de excepción: pueden llevar datos de conexión o personales.
    /// </summary>
    public static async Task<int> RunAsync(
        string[] args, TextWriter output, Action<HostApplicationBuilder>? configure = null, CancellationToken ct = default,
        TextReader? input = null, bool? interactive = null)
    {
        try
        {
            using var host = Build(configure);
            var rest = args[1..];
            return args[0] == IdpMigrationCommand.Name
                ? await IdpMigrationCommand.RunAsync(rest, host.Services, output, ct)
                : await IdpAdminCommand.RunAsync(rest, host.Services, output, ct, input, interactive);
        }
        catch (OperationCanceledException)
        {
            await output.WriteLineAsync("Cancelado.");
            return Failure;
        }
        catch (Exception ex)
        {
            await output.WriteLineAsync($"Error inesperado ({ex.GetType().Name}).");
            return Failure;
        }
    }

    private static IHost Build(Action<HostApplicationBuilder>? configure)
    {
        // Sin args: las opciones del subcomando (--dry-run…) no son configuración.
        var builder = Host.CreateApplicationBuilder();
        // Ni las consultas de EF ni las peticiones de HttpClient se registran por debajo de Warning (HttpClient ya oculta la query,
        // donde van los correos, pero las rutas llevan IDs de Keycloak: no hace falta verlas).
        builder.Logging.AddFilter("Microsoft", LogLevel.Warning);
        builder.Logging.AddFilter("System.Net.Http", LogLevel.Warning);
        // Los errores de EF (conexión caída…) llevan el servidor y el nombre de la base y la excepción: el subcomando ya sale con 2
        // y «Error inesperado (<tipo>)», sin esos datos.
        builder.Logging.AddFilter("Microsoft.EntityFrameworkCore", LogLevel.None);

        var services = builder.Services;
        var config = builder.Configuration;
        services.AddOptions<AuthOptions>().Bind(config.GetSection(AuthOptions.Section));
        services.AddOptions<IdpAdminOptions>().Bind(config.GetSection(IdpAdminOptions.Section));
        services.AddOptions<RecoveryOptions>().Bind(config.GetSection(RecoveryOptions.Section));
        services.AddDbContext<SomosCotorraDbContext>(options =>
            options.UseNpgsql(config.GetConnectionString("Default") ?? throw new InvalidOperationException("Falta ConnectionStrings:Default.")));
        // Identity (hasher, validadores y UserManager) con las mismas opciones que la API: lo usa local-password-reset.
        services.AddIdentityCore<User>(IdentitySetup.Configure).AddEntityFrameworkStores<SomosCotorraDbContext>();
        services.AddHttpClient(KeycloakAdminClient.HttpClientName).ConfigureHttpClient((sp, client) =>
            client.Timeout = TimeSpan.FromSeconds(Math.Max(1, sp.GetRequiredService<IOptions<IdpAdminOptions>>().Value.RequestTimeoutSeconds)));
        // idp-admin recovery: se ejecuta a mano y guarda el realm entero, así que admite más que los 3 s de las llamadas normales.
        services.AddHttpClient(RecoveryAdminApi.HttpClientName).ConfigureHttpClient(client => client.Timeout = TimeSpan.FromSeconds(30));
        services.TryAddSingleton(TimeProvider.System);
        services.AddSingleton<IIdpAdminClient, KeycloakAdminClient>();
        configure?.Invoke(builder);
        return builder.Build();
    }

    /// <summary>
    /// Comprueba que la cuenta de servicio está configurada. Fuera del servidor web no corre la validación de opciones y, en modo
    /// <c>local</c>, la API ni la exige: se pide aquí, nombrando solo las claves que faltan.
    /// </summary>
    internal static bool CheckIdpConfig(IServiceProvider services, TextWriter output)
    {
        var o = services.GetRequiredService<IOptions<IdpAdminOptions>>().Value;
        var missing = new List<string>();
        if (!Uri.TryCreate(o.BaseUrl, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https")) missing.Add("IdpAdmin:BaseUrl");
        if (string.IsNullOrWhiteSpace(o.Realm)) missing.Add("IdpAdmin:Realm");
        if (string.IsNullOrWhiteSpace(o.ClientId)) missing.Add("IdpAdmin:ClientId");
        if (string.IsNullOrWhiteSpace(o.ClientSecret)) missing.Add("IdpAdmin:ClientSecret");
        if (o.RequestTimeoutSeconds <= 0) missing.Add("IdpAdmin:RequestTimeoutSeconds");
        if (missing.Count == 0) return true;
        output.WriteLine($"Configuración incompleta o no válida: {string.Join(", ", missing)}.");
        return false;
    }
}
