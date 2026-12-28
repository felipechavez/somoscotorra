using System.Net;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using SomosCotorra.Gateway.Tests.Support;

namespace SomosCotorra.Gateway.Tests;

/// <summary>RF-11 (destino) y RNF-05: la configuración se valida al arrancar y los tiempos son explícitos.</summary>
[NotInParallel(nameof(ConfigurationTests))]
public class ConfigurationTests
{
    private static string AllMessages(Exception ex)
    {
        var parts = new List<string>();
        for (var e = ex; e is not null; e = e.InnerException!)
        {
            parts.Add(e.Message);
            if (e.InnerException is null) break;
        }
        return string.Join(" | ", parts);
    }

    private static async Task<string> StartupErrorAsync(string? destination)
    {
        await using var factory = new GatewayFactory(destination);
        try
        {
            factory.CreateClient();
        }
        catch (Exception ex)
        {
            return AllMessages(ex);
        }
        throw new InvalidOperationException("El gateway arrancó con un destino no válido.");
    }

    [Test]
    public async Task Con_un_destino_valido_arranca()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);

        var response = await factory.CreateClient().GetAsync("/healthz");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Con_destino_https_arranca()
    {
        await using var factory = new GatewayFactory("https://api.example.com/");

        var response = await factory.CreateClient().GetAsync("/healthz");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    [Arguments("")]
    [Arguments("   ")]
    [Arguments("no-es-una-url")]
    [Arguments("/solo/ruta")]
    public async Task Un_destino_vacio_o_que_no_es_url_impide_arrancar(string destination)
    {
        var message = await StartupErrorAsync(destination);

        await Assert.That(message).Contains(ApiDestinationOptions.AddressKey);
        await Assert.That(message).Contains("URL absoluta http o https");
    }

    [Test]
    public async Task Sin_destino_configurado_impide_arrancar()
    {
        // Se usa el appsettings.json real: su destino vacío es el punto de partida de cada entorno.
        var message = await StartupErrorAsync(null);

        await Assert.That(message).Contains("URL absoluta http o https");
    }

    [Test]
    [Arguments("ftp://api:8080/")]
    [Arguments("ws://api:8080/")]
    [Arguments("file:///tmp/api")]
    public async Task Un_esquema_distinto_de_http_o_https_impide_arrancar(string destination)
    {
        var message = await StartupErrorAsync(destination);

        await Assert.That(message).Contains("URL absoluta http o https");
    }

    [Test]
    public async Task El_error_de_arranque_no_incluye_el_valor_configurado()
    {
        var message = await StartupErrorAsync("ftp://usuario-ficticio@host-interno:8080/");

        await Assert.That(message).DoesNotContain("host-interno");
    }

    [Test]
    public async Task La_ruta_de_recuperacion_tiene_su_politica_propia_para_todos_los_metodos()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        _ = factory.CreateClient();

        var route = factory.Services.GetRequiredService<IConfiguration>().GetSection("ReverseProxy:Routes:idp-reset");

        await Assert.That(route["RateLimiterPolicy"]).IsEqualTo("idp-reset");
        await Assert.That(route["Match:Path"]).IsEqualTo("/idp/realms/cotorra/login-actions/reset-credentials");
        await Assert.That(route.GetSection("Match:Methods").Exists()).IsFalse();
    }

    [Test]
    public async Task El_activity_timeout_es_explicito_y_mayor_que_el_sondeo_de_signalr()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        _ = factory.CreateClient();

        var config = factory.Services.GetRequiredService<IConfiguration>();
        var timeout = TimeSpan.Parse(
            config["ReverseProxy:Clusters:api:HttpRequest:ActivityTimeout"]!);

        // Long polling de SignalR: 90 s; keep-alive: 15 s.
        await Assert.That(timeout).IsGreaterThan(TimeSpan.FromSeconds(90));
    }
}
