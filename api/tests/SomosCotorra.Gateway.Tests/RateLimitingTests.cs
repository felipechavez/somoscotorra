using System.Net;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using SomosCotorra.Gateway.Tests.Support;

namespace SomosCotorra.Gateway.Tests;

/// <summary>RF-06 (y RF-11, opciones del límite): límite global por IP.</summary>
[NotInParallel(nameof(RateLimitingTests))]
public class RateLimitingTests
{
    private static GatewayFactory Limited(FakeBackend backend, int permit, int window = 60)
    {
        var factory = new GatewayFactory(backend);
        factory.Settings["RateLimiting:GlobalPermitLimit"] = permit.ToString();
        factory.Settings["RateLimiting:GlobalWindowSeconds"] = window.ToString();
        return factory;
    }

    private static async Task<HttpStatusCode> GetAsync(HttpClient http, string path = "/api/x", string? forwardedFor = null)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, path);
        if (forwardedFor is not null) request.Headers.Add("X-Forwarded-For", forwardedFor);
        using var response = await http.SendAsync(request);
        return response.StatusCode;
    }

    private static async Task<string> StartupErrorAsync(Action<Dictionary<string, string?>> configure)
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        configure(factory.Settings);
        try
        {
            factory.CreateClient();
        }
        catch (Exception ex)
        {
            var messages = new List<string>();
            for (Exception? e = ex; e is not null; e = e.InnerException) messages.Add(e.Message);
            return string.Join(" | ", messages);
        }
        throw new InvalidOperationException("El gateway arrancó con una configuración no válida.");
    }

    [Test]
    public async Task La_peticion_n_pasa_y_la_n_mas_1_recibe_429_con_el_problem_details_de_la_api()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Limited(backend, 3);
        var http = factory.CreateClient();

        for (var i = 0; i < 3; i++)
            await Assert.That(await GetAsync(http)).IsEqualTo(HttpStatusCode.OK);
        var rejected = await http.GetAsync("/api/x");

        await Assert.That(rejected.StatusCode).IsEqualTo(HttpStatusCode.TooManyRequests);
        await Assert.That(rejected.Content.Headers.ContentType!.MediaType).IsEqualTo("application/problem+json");
        var body = FakeBackend.Parse(await rejected.Content.ReadAsStringAsync());
        await Assert.That(body.GetProperty("title").GetString()).IsEqualTo("Demasiadas peticiones");
        await Assert.That(body.GetProperty("detail").GetString())
            .IsEqualTo("Has superado el límite de intentos. Inténtalo más tarde.");
        await Assert.That(body.GetProperty("status").GetInt32()).IsEqualTo(429);
        await Assert.That(backend.Count).IsEqualTo(3);
    }

    [Test]
    public async Task Las_peticiones_por_debajo_del_limite_llegan_al_backend()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Limited(backend, 10);
        var http = factory.CreateClient();

        for (var i = 0; i < 5; i++) await GetAsync(http);

        await Assert.That(backend.Count).IsEqualTo(5);
    }

    [Test]
    public async Task Los_valores_por_defecto_son_600_peticiones_en_60_segundos_y_activo()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        _ = factory.CreateClient();

        var options = factory.Services.GetRequiredService<IOptions<GatewayRateLimitingOptions>>().Value;

        await Assert.That(options.Enabled).IsTrue();
        await Assert.That(options.GlobalPermitLimit).IsEqualTo(600);
        await Assert.That(options.GlobalWindowSeconds).IsEqualTo(60);
    }

    [Test]
    public async Task Dos_ips_reenviadas_por_un_proxy_de_confianza_tienen_contadores_separados()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Limited(backend, 2);
        factory.Settings["ForwardedHeaders:Enabled"] = "true";
        factory.Settings["ForwardedHeaders:KnownProxies:0"] = "127.0.0.1";
        var http = factory.CreateClient();

        await GetAsync(http, forwardedFor: "203.0.113.1");
        await GetAsync(http, forwardedFor: "203.0.113.1");
        var first = await GetAsync(http, forwardedFor: "203.0.113.1");
        var second = await GetAsync(http, forwardedFor: "203.0.113.2");

        await Assert.That(first).IsEqualTo(HttpStatusCode.TooManyRequests);
        await Assert.That(second).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Sin_proxy_de_confianza_cambiar_x_forwarded_for_no_da_un_contador_nuevo()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Limited(backend, 2);
        var http = factory.CreateClient();

        await GetAsync(http, forwardedFor: "203.0.113.1");
        await GetAsync(http, forwardedFor: "203.0.113.2");
        var third = await GetAsync(http, forwardedFor: "203.0.113.3");

        await Assert.That(third).IsEqualTo(HttpStatusCode.TooManyRequests);
        await Assert.That(backend.Count).IsEqualTo(2);
    }

    [Test]
    public async Task Con_el_limite_desactivado_no_hay_limite()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Limited(backend, 3);
        factory.Settings["RateLimiting:Enabled"] = "false";
        var http = factory.CreateClient();

        for (var i = 0; i < 10; i++)
            await Assert.That(await GetAsync(http)).IsEqualTo(HttpStatusCode.OK);

        await Assert.That(backend.Count).IsEqualTo(10);
    }

    [Test]
    public async Task Healthz_responde_200_con_el_limite_agotado()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Limited(backend, 1);
        var http = factory.CreateClient();
        await GetAsync(http);
        await Assert.That(await GetAsync(http)).IsEqualTo(HttpStatusCode.TooManyRequests);

        for (var i = 0; i < 5; i++)
            await Assert.That(await GetAsync(http, "/healthz")).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Healthz_no_consume_el_contador_de_la_ip()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Limited(backend, 2);
        var http = factory.CreateClient();

        for (var i = 0; i < 5; i++) await GetAsync(http, "/healthz");

        await Assert.That(await GetAsync(http)).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await GetAsync(http)).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await GetAsync(http)).IsEqualTo(HttpStatusCode.TooManyRequests);
    }

    [Test]
    public async Task Los_hubs_tambien_cuentan_para_el_limite()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Limited(backend, 1);
        var http = factory.CreateClient();

        var first = await http.PostAsync("/hubs/chat/negotiate?negotiateVersion=1", null);
        var second = await http.PostAsync("/hubs/chat/negotiate?negotiateVersion=1", null);

        await Assert.That(first.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(second.StatusCode).IsEqualTo(HttpStatusCode.TooManyRequests);
        await Assert.That(backend.Count).IsEqualTo(1);
    }

    [Test]
    public async Task Pasada_la_ventana_el_contador_se_reinicia()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Limited(backend, 1, window: 2);
        var http = factory.CreateClient();
        // Calentamiento sin gastar contador (/healthz está exento): el JIT de la primera petición no cuenta en la ventana.
        await GetAsync(http, "/healthz");
        await GetAsync(http);
        await Assert.That(await GetAsync(http)).IsEqualTo(HttpStatusCode.TooManyRequests);

        // Se reintenta hasta que la ventana se reinicia (2 s) con un tope amplio: no depende de la carga de la máquina.
        var reset = false;
        var deadline = DateTime.UtcNow.AddSeconds(15);
        while (DateTime.UtcNow < deadline)
        {
            await Task.Delay(250);
            if (await GetAsync(http) == HttpStatusCode.OK)
            {
                reset = true;
                break;
            }
        }

        await Assert.That(reset).IsTrue();
    }

    [Test]
    [Arguments("RateLimiting:GlobalPermitLimit", "0")]
    [Arguments("RateLimiting:GlobalPermitLimit", "-5")]
    [Arguments("RateLimiting:GlobalWindowSeconds", "0")]
    [Arguments("RateLimiting:GlobalWindowSeconds", "-1")]
    public async Task Valores_no_positivos_con_el_limite_activo_impiden_arrancar(string key, string value)
    {
        var message = await StartupErrorAsync(s => s[key] = value);

        await Assert.That(message).Contains("RateLimiting");
    }

    [Test]
    public async Task Con_el_limite_desactivado_los_valores_no_positivos_no_impiden_arrancar()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        factory.Settings["RateLimiting:Enabled"] = "false";
        factory.Settings["RateLimiting:GlobalPermitLimit"] = "0";

        var response = await factory.CreateClient().GetAsync("/healthz");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    private const string LoginAction = "/idp/realms/cotorra/login-actions/authenticate";

    private static async Task<HttpStatusCode> PostAsync(HttpClient http, string path = LoginAction, string? forwardedFor = null)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, path);
        if (forwardedFor is not null) request.Headers.Add("X-Forwarded-For", forwardedFor);
        using var response = await http.SendAsync(request);
        return response.StatusCode;
    }

    private static GatewayFactory WithIdp(FakeBackend backend)
    {
        var factory = new GatewayFactory(backend);
        factory.Settings[IdpDestinationOptions.AddressKey] = backend.Address;
        return factory;
    }

    [Test]
    public async Task El_envio_21_de_un_formulario_de_keycloak_en_60_segundos_da_429()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = WithIdp(backend);
        var http = factory.CreateClient();

        for (var i = 0; i < 20; i++)
            await Assert.That(await PostAsync(http)).IsEqualTo(HttpStatusCode.OK);
        var rejected = await http.PostAsync("/idp/realms/cotorra/login-actions/registration", null);

        await Assert.That(rejected.StatusCode).IsEqualTo(HttpStatusCode.TooManyRequests);
        await Assert.That(rejected.Content.Headers.ContentType!.MediaType).IsEqualTo("application/problem+json");
        await Assert.That(backend.Count).IsEqualTo(20);
    }

    [Test]
    public async Task El_limite_de_formularios_no_afecta_a_las_paginas_ni_al_resto()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = WithIdp(backend);
        factory.Settings["RateLimiting:IdpLoginPermitLimit"] = "1";
        var http = factory.CreateClient();
        await PostAsync(http);
        await Assert.That(await PostAsync(http)).IsEqualTo(HttpStatusCode.TooManyRequests);

        for (var i = 0; i < 3; i++)
        {
            await Assert.That(await GetAsync(http, LoginAction)).IsEqualTo(HttpStatusCode.OK);
            await Assert.That(await GetAsync(http, "/idp/realms/cotorra/.well-known/openid-configuration")).IsEqualTo(HttpStatusCode.OK);
            await Assert.That(await PostAsync(http, "/api/x")).IsEqualTo(HttpStatusCode.OK);
        }
    }

    [Test]
    [Arguments("/idp/realms/cotorra/protocol/openid-connect/token")]
    [Arguments("/idp/realms/cotorra/protocol/openid-connect/token;x=1")]
    [Arguments("/IDP/Realms/Cotorra/protocol/openid-connect/token")]
    [Arguments("/idp/realms/cotorra/protocol/openid-connect/auth/device")]
    [Arguments("/idp/realms/cotorra/protocol/openid-connect/token/introspect")]
    [Arguments("/idp/realms/cotorra/clients-registrations/openid-connect")]
    public async Task Los_demas_envios_al_realm_comparten_el_limite_de_los_formularios(string path)
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = WithIdp(backend);
        factory.Settings["RateLimiting:IdpLoginPermitLimit"] = "2";
        var http = factory.CreateClient();

        await Assert.That(await PostAsync(http)).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await PostAsync(http, path)).IsEqualTo(HttpStatusCode.OK);

        await Assert.That(await PostAsync(http, path)).IsEqualTo(HttpStatusCode.TooManyRequests);
        await Assert.That(backend.Count).IsEqualTo(2);
    }

    [Test]
    public async Task El_limite_de_formularios_cuenta_por_ip_reenviada()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = WithIdp(backend);
        factory.Settings["RateLimiting:IdpLoginPermitLimit"] = "1";
        factory.Settings["ForwardedHeaders:Enabled"] = "true";
        factory.Settings["ForwardedHeaders:KnownProxies:0"] = "127.0.0.1";
        var http = factory.CreateClient();

        await PostAsync(http, forwardedFor: "203.0.113.1");

        await Assert.That(await PostAsync(http, forwardedFor: "203.0.113.1")).IsEqualTo(HttpStatusCode.TooManyRequests);
        await Assert.That(await PostAsync(http, forwardedFor: "203.0.113.2")).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Con_el_limite_desactivado_los_formularios_no_tienen_limite()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = WithIdp(backend);
        factory.Settings["RateLimiting:Enabled"] = "false";
        factory.Settings["RateLimiting:IdpLoginPermitLimit"] = "0";
        var http = factory.CreateClient();

        for (var i = 0; i < 25; i++)
            await Assert.That(await PostAsync(http)).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    [Arguments("RateLimiting:IdpLoginPermitLimit", "0")]
    [Arguments("RateLimiting:IdpLoginWindowSeconds", "-1")]
    public async Task Un_limite_de_formularios_no_positivo_impide_arrancar(string key, string value)
    {
        var message = await StartupErrorAsync(s => s[key] = value);

        await Assert.That(message).Contains("IdpLogin");
    }

    // ---- Recuperación de contraseña (plan 015, RNF-02) -----------------------------------------------------------------

    private const string Reset = "/idp/realms/cotorra/login-actions/reset-credentials";

    private static async Task<HttpStatusCode> SendAsync(HttpClient http, HttpMethod method, string path, string? forwardedFor = null)
    {
        var request = new HttpRequestMessage(method, path);
        if (forwardedFor is not null) request.Headers.Add("X-Forwarded-For", forwardedFor);
        using var response = await http.SendAsync(request);
        return response.StatusCode;
    }

    private static async Task SpendResetAsync(HttpClient http, int count = 10)
    {
        for (var i = 0; i < count; i++)
            await Assert.That(await SendAsync(http, i % 2 == 0 ? HttpMethod.Get : HttpMethod.Post, Reset + "?tab_id=x"))
                .IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task La_recuperacion_admite_10_peticiones_en_15_minutos_mezclando_get_y_post()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = WithIdp(backend);
        var http = factory.CreateClient();

        await SpendResetAsync(http);

        await Assert.That(backend.Count).IsEqualTo(10);
        var options = factory.Services.GetRequiredService<IOptions<GatewayRateLimitingOptions>>().Value;
        await Assert.That(options.IdpResetPermitLimit).IsEqualTo(10);
        await Assert.That(options.IdpResetWindowSeconds).IsEqualTo(900);
    }

    [Test]
    [Arguments("GET")]
    [Arguments("POST")]
    [Arguments("HEAD")]
    [Arguments("PUT")]
    [Arguments("DELETE")]
    [Arguments("OPTIONS")]
    public async Task La_peticion_11_a_la_recuperacion_da_429_con_cualquier_metodo_y_no_llega_a_keycloak(string method)
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = WithIdp(backend);
        var http = factory.CreateClient();
        await SpendResetAsync(http);

        await Assert.That(await SendAsync(http, new HttpMethod(method), Reset)).IsEqualTo(HttpStatusCode.TooManyRequests);
        await Assert.That(backend.Count).IsEqualTo(10);
    }

    [Test]
    public async Task Tras_un_post_los_get_repetidos_se_cortan_al_agotar_el_cupo()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = WithIdp(backend);
        var http = factory.CreateClient();
        await SendAsync(http, HttpMethod.Post, Reset);

        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i < 40; i++) statuses.Add(await SendAsync(http, HttpMethod.Get, Reset + "?client_id=x"));

        await Assert.That(statuses.Count(s => s == HttpStatusCode.OK)).IsEqualTo(9);
        await Assert.That(statuses.Count(s => s == HttpStatusCode.TooManyRequests)).IsEqualTo(31);
        await Assert.That(backend.Count).IsEqualTo(10);
    }

    [Test]
    [Arguments(Reset + "/")]
    [Arguments("/idp/realms/cotorra/login-actions/reset%2Dcredentials")]
    [Arguments("/idp/realms/cotorra/login%2Dactions/reset-credentials")]
    [Arguments("/IDP/Realms/Cotorra/LOGIN-ACTIONS/Reset-Credentials")]
    public async Task Las_variantes_de_la_ruta_de_recuperacion_comparten_el_cupo(string path)
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = WithIdp(backend);
        var http = factory.CreateClient();
        await SpendResetAsync(http);

        await Assert.That(await SendAsync(http, HttpMethod.Get, path)).IsEqualTo(HttpStatusCode.TooManyRequests);
        await Assert.That(await SendAsync(http, HttpMethod.Post, path)).IsEqualTo(HttpStatusCode.TooManyRequests);
        await Assert.That(backend.Count).IsEqualTo(10);
    }

    [Test]
    [Arguments(Reset + ";x=1")]
    [Arguments("/idp/realms/cotorra/login-actions//reset-credentials")]
    public async Task Los_post_de_variantes_que_no_son_la_ruta_siguen_bajo_el_limite_de_formularios(string path)
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = WithIdp(backend);
        factory.Settings["RateLimiting:IdpLoginPermitLimit"] = "2";
        var http = factory.CreateClient();

        await Assert.That(await PostAsync(http, path)).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await PostAsync(http, path)).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await PostAsync(http, path)).IsEqualTo(HttpStatusCode.TooManyRequests);
    }

    [Test]
    public async Task El_limite_de_entrada_y_el_de_recuperacion_no_se_gastan_entre_si()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = WithIdp(backend);
        factory.Settings["RateLimiting:IdpLoginPermitLimit"] = "2";
        var http = factory.CreateClient();

        await SpendResetAsync(http);
        await Assert.That(await PostAsync(http)).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await PostAsync(http)).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await PostAsync(http)).IsEqualTo(HttpStatusCode.TooManyRequests);

        await using var other = WithIdp(backend);
        other.Settings["RateLimiting:IdpLoginPermitLimit"] = "1";
        var client = other.CreateClient();
        await PostAsync(client);
        await Assert.That(await PostAsync(client)).IsEqualTo(HttpStatusCode.TooManyRequests);
        await SpendResetAsync(client);
    }

    [Test]
    public async Task Otra_ip_y_las_demas_rutas_no_se_ven_afectadas_por_el_cupo_de_recuperacion()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = WithIdp(backend);
        factory.Settings["ForwardedHeaders:Enabled"] = "true";
        factory.Settings["ForwardedHeaders:KnownProxies:0"] = "127.0.0.1";
        var http = factory.CreateClient();
        for (var i = 0; i < 10; i++) await SendAsync(http, HttpMethod.Get, Reset, "203.0.113.1");

        await Assert.That(await SendAsync(http, HttpMethod.Get, Reset, "203.0.113.1")).IsEqualTo(HttpStatusCode.TooManyRequests);
        await Assert.That(await SendAsync(http, HttpMethod.Get, Reset, "203.0.113.2")).IsEqualTo(HttpStatusCode.OK);
        foreach (var path in new[] { "/idp/realms/cotorra/login-actions/action-token?key=x", "/idp/realms/cotorra/login-actions/required-action", "/api/x" })
            await Assert.That(await SendAsync(http, HttpMethod.Get, path, "203.0.113.1")).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Con_el_limite_desactivado_la_recuperacion_no_tiene_limite()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = WithIdp(backend);
        factory.Settings["RateLimiting:Enabled"] = "false";
        factory.Settings["RateLimiting:IdpResetPermitLimit"] = "0";
        var http = factory.CreateClient();

        for (var i = 0; i < 15; i++)
            await Assert.That(await SendAsync(http, HttpMethod.Get, Reset)).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    [Arguments("RateLimiting:IdpResetPermitLimit", "0")]
    [Arguments("RateLimiting:IdpResetPermitLimit", "-1")]
    [Arguments("RateLimiting:IdpResetWindowSeconds", "0")]
    [Arguments("RateLimiting:IdpResetWindowSeconds", "-5")]
    public async Task Un_limite_de_recuperacion_no_positivo_impide_arrancar(string key, string value)
    {
        var message = await StartupErrorAsync(s => s[key] = value);

        await Assert.That(message).Contains("IdpReset");
    }
}
