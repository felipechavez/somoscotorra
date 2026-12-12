using System.Net;
using SomosCotorra.Gateway.Tests.Support;

namespace SomosCotorra.Gateway.Tests;

/// <summary>
/// RF-05: IP real del cliente. El cliente de prueba conecta desde 127.0.0.1, así que «proxy de confianza» es
/// 127.0.0.1 y «no de confianza» es otra IP.
/// </summary>
[NotInParallel(nameof(ForwardedHeadersTests))]
public class ForwardedHeadersTests
{
    private const string Client = "203.0.113.7";

    private static async Task<(Seen Seen, HttpResponseMessage Response)> SendAsync(
        GatewayFactory factory, FakeBackend backend, string? forwardedFor = Client, string? proto = "https")
    {
        var request = new HttpRequestMessage(HttpMethod.Get, "/api/x");
        if (forwardedFor is not null) request.Headers.Add("X-Forwarded-For", forwardedFor);
        if (proto is not null) request.Headers.Add("X-Forwarded-Proto", proto);
        var response = await factory.CreateClient().SendAsync(request);
        return (backend.Last!, response);
    }

    private static GatewayFactory Trusting(FakeBackend backend, Action<Dictionary<string, string?>>? more = null)
    {
        var factory = new GatewayFactory(backend);
        factory.Settings["ForwardedHeaders:Enabled"] = "true";
        factory.Settings["ForwardedHeaders:KnownProxies:0"] = "127.0.0.1";
        more?.Invoke(factory.Settings);
        return factory;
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
    public async Task Proxy_de_confianza_por_ip_el_backend_recibe_la_ip_y_el_esquema_del_cliente()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Trusting(backend);

        var (seen, response) = await SendAsync(factory, backend);

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(seen.Headers["X-Forwarded-For"]).IsEqualTo(Client);
        await Assert.That(seen.Headers["X-Forwarded-Proto"]).IsEqualTo("https");
    }

    [Test]
    public async Task Ipv4_mapeado_a_ipv6_llega_normalizado_como_ipv4()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Trusting(backend);

        var (seen, _) = await SendAsync(factory, backend, forwardedFor: $"::ffff:{Client}");

        await Assert.That(seen.Headers["X-Forwarded-For"]).IsEqualTo(Client);
    }

    [Test]
    public async Task Proxy_de_confianza_por_red_funciona_igual()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        factory.Settings["ForwardedHeaders:Enabled"] = "true";
        factory.Settings["ForwardedHeaders:KnownNetworks:0"] = "127.0.0.0/8";

        var (seen, _) = await SendAsync(factory, backend);

        await Assert.That(seen.Headers["X-Forwarded-For"]).IsEqualTo(Client);
    }

    [Test]
    public async Task Cadena_de_dos_valores_solo_se_resuelve_un_salto()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Trusting(backend);

        var (seen, _) = await SendAsync(factory, backend, forwardedFor: $"198.51.100.1, {Client}");

        await Assert.That(seen.Headers["X-Forwarded-For"]).IsEqualTo(Client);
    }

    [Test]
    public async Task Sin_cabecera_de_proxy_el_backend_recibe_la_ip_de_la_conexion()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Trusting(backend);

        var (seen, _) = await SendAsync(factory, backend, forwardedFor: null, proto: null);

        await Assert.That(seen.Headers["X-Forwarded-For"]).IsEqualTo("127.0.0.1");
    }

    [Test]
    public async Task Proxy_que_no_es_de_confianza_se_ignora_la_cabecera()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Trusting(backend, s => s["ForwardedHeaders:KnownProxies:0"] = "198.51.100.99");

        var (seen, _) = await SendAsync(factory, backend);

        await Assert.That(seen.Headers["X-Forwarded-For"]).IsEqualTo("127.0.0.1");
        await Assert.That(seen.Headers["X-Forwarded-For"]).DoesNotContain(Client);
        await Assert.That(seen.Headers["X-Forwarded-Proto"]).IsEqualTo("http");
    }

    [Test]
    public async Task Con_la_opcion_desactivada_se_ignora_la_cabecera()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);

        var (seen, _) = await SendAsync(factory, backend);

        await Assert.That(seen.Headers["X-Forwarded-For"]).IsEqualTo("127.0.0.1");
        await Assert.That(seen.Headers["X-Forwarded-Proto"]).IsEqualTo("http");
    }

    [Test]
    public async Task El_backend_no_recibe_cabeceras_x_original()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Trusting(backend);

        var (seen, _) = await SendAsync(factory, backend);

        await Assert.That(seen.Headers.ContainsKey("X-Original-For")).IsFalse();
        await Assert.That(seen.Headers.ContainsKey("X-Original-Proto")).IsFalse();
    }

    [Test]
    public async Task El_backend_no_recibe_un_x_original_inyectado_por_el_cliente()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Trusting(backend);
        var request = new HttpRequestMessage(HttpMethod.Get, "/api/x");
        request.Headers.Add("X-Original-For", "192.0.2.9");
        request.Headers.Add("X-Original-Proto", "https");

        await factory.CreateClient().SendAsync(request);

        await Assert.That(backend.Last!.Headers.ContainsKey("X-Original-For")).IsFalse();
        await Assert.That(backend.Last.Headers.ContainsKey("X-Original-Proto")).IsFalse();
    }

    [Test]
    public async Task Las_cabeceras_se_aplican_tambien_a_los_hubs()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Trusting(backend);
        var request = new HttpRequestMessage(HttpMethod.Post, "/hubs/chat/negotiate?negotiateVersion=1");
        request.Headers.Add("X-Forwarded-For", Client);

        await factory.CreateClient().SendAsync(request);

        await Assert.That(backend.Last!.Headers["X-Forwarded-For"]).IsEqualTo(Client);
    }

    [Test]
    public async Task Con_enabled_sin_proxies_ni_redes_no_arranca()
    {
        var message = await StartupErrorAsync(s => s["ForwardedHeaders:Enabled"] = "true");

        await Assert.That(message).Contains("ForwardedHeaders");
    }

    [Test]
    [Arguments("ForwardedHeaders:KnownNetworks:0", "no-es-una-red")]
    [Arguments("ForwardedHeaders:KnownNetworks:0", "10.0.0.0/99")]
    [Arguments("ForwardedHeaders:KnownProxies:0", "no-es-una-ip")]
    public async Task Con_un_proxy_o_una_red_no_validos_no_arranca(string key, string value)
    {
        var message = await StartupErrorAsync(s =>
        {
            s["ForwardedHeaders:Enabled"] = "true";
            s[key] = value;
        });

        await Assert.That(message).Contains("ForwardedHeaders");
    }

    [Test]
    public async Task Con_la_opcion_desactivada_unos_proxies_no_validos_no_impiden_arrancar()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        factory.Settings["ForwardedHeaders:KnownProxies:0"] = "no-es-una-ip";

        var response = await factory.CreateClient().GetAsync("/healthz");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }
}
