using System.Net;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.Extensions.Logging;
using SomosCotorra.Gateway.Tests.Support;

namespace SomosCotorra.Gateway.Tests;

/// <summary>
/// RF-09: los logs del gateway no llevan tokens, URL con query, cabeceras sensibles ni IP de clientes. YARP y el
/// hosting de ASP.NET Core registran la URL completa (con el JWT del hub en la query) a nivel Information.
/// </summary>
[NotInParallel(nameof(LogPrivacyTests))]
public class LogPrivacyTests
{
    // Valores ficticios generados por la prueba.
    private static string Fake(string prefix) => $"{prefix}-{Guid.NewGuid():N}";

    /// <summary>Configuración que intenta bajar todo a Trace, también por proveedor.</summary>
    private static void AllTrace(GatewayFactory factory)
    {
        factory.Settings["Logging:LogLevel:Default"] = "Trace";
        factory.Settings["Logging:LogLevel:Yarp"] = "Trace";
        factory.Settings["Logging:LogLevel:Microsoft.AspNetCore"] = "Trace";
        factory.Settings["Logging:Capture:LogLevel:Yarp.ReverseProxy"] = "Trace";
        factory.Settings["Logging:Capture:LogLevel:Microsoft.AspNetCore.Hosting.Diagnostics"] = "Trace";
        factory.Settings["Logging:Capture:LogLevel:Default"] = "Trace";
    }

    private static async Task<string[]> DrainAsync(GatewayFactory factory)
    {
        await Task.Delay(500); // algunos registros se escriben al cerrar la petición
        return factory.Logs.ToArray();
    }

    private static async Task AssertCleanAsync(string[] logs, params string[] secrets)
    {
        await Assert.That(logs.Length).IsGreaterThan(0);
        foreach (var line in logs)
        {
            await Assert.That(line).DoesNotContain("access_token=");
            foreach (var secret in secrets)
                await Assert.That(line).DoesNotContain(secret);
        }
    }

    [Test]
    public async Task Una_conexion_al_hub_con_access_token_no_deja_el_token_en_ningun_log()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        AllTrace(factory);
        var token = Fake("tok");
        var baseAddress = factory.CreateClient().BaseAddress!;
        await using var connection = new HubConnectionBuilder()
            .WithUrl(new Uri(baseAddress, $"/hubs/chat?access_token={token}"),
                o => o.Transports = HttpTransportType.WebSockets)
            .Build();
        await connection.StartAsync();
        await connection.InvokeAsync<string>("Echo", "x");

        var logs = await DrainAsync(factory);

        await AssertCleanAsync(logs, token);
        // El token sí llegó al backend (la prueba no vale si no se envió).
        await Assert.That(backend.All.Any(s => s.Query.Contains(token))).IsTrue();
    }

    [Test]
    public async Task Una_peticion_con_authorization_no_deja_la_cabecera_en_ningun_log()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        AllTrace(factory);
        var bearer = Fake("bearer");
        var cookie = Fake("cookie");
        var request = new HttpRequestMessage(HttpMethod.Post, "/api/eco?x=1")
        {
            Content = new StringContent("contenido-ficticio-del-mensaje"),
        };
        request.Headers.Add("Authorization", $"Bearer {bearer}");
        request.Headers.Add("Cookie", $"somoscotorra_refresh={cookie}");
        await factory.CreateClient().SendAsync(request);

        var logs = await DrainAsync(factory);

        await AssertCleanAsync(logs, bearer, cookie, "contenido-ficticio-del-mensaje");
        await Assert.That(backend.Last!.Headers["Authorization"]).IsEqualTo($"Bearer {bearer}");
    }

    [Test]
    public async Task Un_destino_caido_no_deja_la_url_con_query_ni_el_token_en_ningun_log()
    {
        await using var factory = new GatewayFactory($"http://127.0.0.1:{Ports.Free()}/");
        AllTrace(factory);
        var token = Fake("tok");
        var bearer = Fake("bearer");
        var request = new HttpRequestMessage(HttpMethod.Get, $"/hubs/chat?access_token={token}&otro=valor-ficticio");
        request.Headers.Add("Authorization", $"Bearer {bearer}");
        var response = await factory.CreateClient().SendAsync(request);

        var logs = await DrainAsync(factory);

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadGateway);
        await AssertCleanAsync(logs, token, bearer, "valor-ficticio");
        // El error del reenvío sigue registrándose (Warning): se pierde la URL, no la señal.
        await Assert.That(logs.Any(l => l.StartsWith("[Warning] Yarp.ReverseProxy"))).IsTrue();
    }

    [Test]
    public async Task La_ip_reenviada_del_cliente_no_aparece_en_los_logs()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        AllTrace(factory);
        factory.Settings["ForwardedHeaders:Enabled"] = "true";
        factory.Settings["ForwardedHeaders:KnownProxies:0"] = "127.0.0.1";
        var request = new HttpRequestMessage(HttpMethod.Get, "/api/x");
        request.Headers.Add("X-Forwarded-For", "203.0.113.77");
        await factory.CreateClient().SendAsync(request);

        var logs = await DrainAsync(factory);

        await AssertCleanAsync(logs, "203.0.113.77");
    }

    [Test]
    public async Task Una_peticion_rechazada_por_el_limite_o_por_ruta_tampoco_deja_la_query_en_el_log()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        AllTrace(factory);
        factory.Settings["RateLimiting:GlobalPermitLimit"] = "1";
        var token = Fake("tok");
        var http = factory.CreateClient();
        await http.GetAsync($"/api/x?access_token={token}");
        var limited = await http.GetAsync($"/api/x?access_token={token}");
        await http.GetAsync($"/otra-ruta?access_token={token}");

        var logs = await DrainAsync(factory);

        await Assert.That(limited.StatusCode).IsEqualTo(HttpStatusCode.TooManyRequests);
        await AssertCleanAsync(logs, token);
    }

    [Test]
    public async Task Un_destino_lento_con_504_no_deja_la_query_en_el_log()
    {
        await using var backend = await FakeBackend.StartAsync();
        backend.SlowDelayMs = 5000;
        await using var factory = new GatewayFactory(backend);
        AllTrace(factory);
        factory.Settings["ReverseProxy:Clusters:api:HttpRequest:ActivityTimeout"] = "00:00:01";
        var token = Fake("tok");

        var response = await factory.CreateClient().GetAsync($"/api/slow?access_token={token}");

        var logs = await DrainAsync(factory);
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.GatewayTimeout);
        await AssertCleanAsync(logs, token);
    }

    [Test]
    public async Task Las_categorias_protegidas_quedan_en_warning_aunque_la_configuracion_diga_trace()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        AllTrace(factory);
        await factory.CreateClient().GetAsync("/api/x");

        var logs = await DrainAsync(factory);

        await Assert.That(logs.Any(l => l.StartsWith("[Information] Yarp.ReverseProxy")
                                        || l.StartsWith("[Debug] Yarp.ReverseProxy")
                                        || l.StartsWith("[Trace] Yarp.ReverseProxy"))).IsFalse();
        await Assert.That(logs.Any(l => l.Contains("Microsoft.AspNetCore.Hosting.Diagnostics: Request starting")))
            .IsFalse();
    }

    [Test]
    public async Task El_valor_de_key_y_la_query_de_la_recuperacion_no_aparecen_en_ningun_log_ni_con_keycloak_caido()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        factory.Settings[IdpDestinationOptions.AddressKey] = $"http://127.0.0.1:{Ports.Free()}/";
        AllTrace(factory);
        factory.Settings["RateLimiting:IdpResetPermitLimit"] = "1";
        var key = Fake("key");
        var code = Fake("code");
        var http = factory.CreateClient();

        var link = await http.GetAsync($"/idp/realms/cotorra/login-actions/action-token?key={key}");
        var down = await http.GetAsync($"/idp/realms/cotorra/login-actions/reset-credentials?session_code={code}&key={key}");
        var limited = await http.GetAsync($"/idp/realms/cotorra/login-actions/reset-credentials?session_code={code}&key={key}");

        var logs = await DrainAsync(factory);
        await Assert.That(link.StatusCode).IsEqualTo(HttpStatusCode.BadGateway);
        await Assert.That(down.StatusCode).IsEqualTo(HttpStatusCode.BadGateway);
        await Assert.That(limited.StatusCode).IsEqualTo(HttpStatusCode.TooManyRequests);
        await AssertCleanAsync(logs, key, code);
    }

    // Unitarias de LogPrivacy.Apply (categoría 3: reglas por proveedor, sin sección Logging).

    [Test]
    public async Task Apply_sustituye_las_reglas_especificas_de_proveedor_por_warning()
    {
        var filter = new LoggerFilterOptions();
        filter.Rules.Add(new LoggerFilterRule("Console", "Yarp.ReverseProxy", LogLevel.Trace, null));
        filter.Rules.Add(new LoggerFilterRule("Console", "Yarp.ReverseProxy.Forwarder.HttpForwarder", LogLevel.Debug, null));
        filter.Rules.Add(new LoggerFilterRule("Debug", "Microsoft.AspNetCore.Hosting.Diagnostics", LogLevel.Trace, null));
        filter.Rules.Add(new LoggerFilterRule(null, "Microsoft.AspNetCore", LogLevel.Trace, null));

        LogPrivacy.Apply(filter);

        foreach (var category in LogPrivacy.Categories)
        {
            var rules = filter.Rules.Where(r => r.CategoryName == category).ToList();
            await Assert.That(rules.Count).IsGreaterThan(0);
            await Assert.That(rules.All(r => r.LogLevel == LogLevel.Warning)).IsTrue();
            await Assert.That(rules.Any(r => r.ProviderName is null)).IsTrue();
            await Assert.That(rules.Any(r => r.ProviderName == "Console")).IsTrue();
            await Assert.That(rules.Any(r => r.ProviderName == "Debug")).IsTrue();
        }
        // Las subcategorías de YARP se eliminan y las ajenas se respetan.
        await Assert.That(filter.Rules.Any(r => r.CategoryName == "Yarp.ReverseProxy.Forwarder.HttpForwarder")).IsFalse();
        await Assert.That(filter.Rules.Any(r => r.CategoryName == "Microsoft.AspNetCore"
                                                && r.LogLevel == LogLevel.Trace)).IsTrue();
    }

    [Test]
    public async Task Apply_sin_reglas_previas_anade_solo_las_generales()
    {
        var filter = new LoggerFilterOptions();

        LogPrivacy.Apply(filter);

        await Assert.That(filter.Rules.Count).IsEqualTo(LogPrivacy.Categories.Length);
        await Assert.That(filter.Rules.All(r => r.ProviderName is null && r.LogLevel == LogLevel.Warning)).IsTrue();
    }

    [Test]
    public async Task Apply_es_idempotente()
    {
        var filter = new LoggerFilterOptions();
        filter.Rules.Add(new LoggerFilterRule("Console", "Yarp.ReverseProxy", LogLevel.Trace, null));

        LogPrivacy.Apply(filter);
        var once = filter.Rules.Count;
        LogPrivacy.Apply(filter);

        await Assert.That(filter.Rules.Count).IsEqualTo(once);
    }
}
