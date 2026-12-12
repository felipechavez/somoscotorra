using System.Net;
using SomosCotorra.Gateway.Tests.Support;

namespace SomosCotorra.Gateway.Tests;

/// <summary>
/// RF-10: /metrics (Prometheus). Con un solo Kestrel de prueba, <see cref="GatewayFactory.LocalPortOverride"/>
/// simula el puerto de la conexión (9464 = interno; 8080 = el público que proxifica Caddy).
/// </summary>
[NotInParallel(nameof(MetricsTests))]
public class MetricsTests
{
    private const int InternalPort = 9464;

    private static GatewayFactory Create(FakeBackend backend, int localPort, bool enabled)
    {
        var factory = new GatewayFactory(backend) { LocalPortOverride = localPort };
        if (enabled) factory.Settings["Metrics:Enabled"] = "true";
        return factory;
    }

    [Test]
    public async Task Por_defecto_metrics_no_existe()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Create(backend, InternalPort, enabled: false);

        var response = await factory.CreateClient().GetAsync("/metrics");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That(backend.Count).IsEqualTo(0);
    }

    [Test]
    public async Task Activado_por_el_puerto_interno_responde_en_formato_prometheus_con_la_ruta_como_plantilla()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Create(backend, InternalPort, enabled: true);
        var http = factory.CreateClient();
        await http.GetAsync("/api/x");

        var response = await http.GetAsync("/metrics");
        var body = await response.Content.ReadAsStringAsync();

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(body).Contains("# TYPE http_server_request_duration_seconds histogram");
        await Assert.That(body).Contains("http_route=\"/api/{**catch-all}\"");
        // La plantilla, no la URL con valores.
        await Assert.That(body).DoesNotContain("/api/x\"");
    }

    [Test]
    public async Task Activado_por_el_puerto_publico_metrics_da_404_y_no_se_reenvia()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Create(backend, 8080, enabled: true);

        var response = await factory.CreateClient().GetAsync("/metrics");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That(backend.Count).IsEqualTo(0);
    }

    [Test]
    public async Task Metrics_con_otra_ruta_o_metodo_no_es_el_endpoint_de_scraping()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Create(backend, InternalPort, enabled: true);
        var http = factory.CreateClient();

        var other = await http.GetAsync("/metrics/otra");
        var post = await http.PostAsync("/metricsx", null);

        await Assert.That(other.StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That(post.StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That(backend.Count).IsEqualTo(0);
    }

    [Test]
    [Arguments("8080", null)]
    [Arguments("9000", "9000")]
    public async Task Metrics_Port_igual_a_un_puerto_publico_impide_arrancar(string port, string? publicPort)
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        factory.Settings["Metrics:Enabled"] = "true";
        factory.Settings["Metrics:Port"] = port;
        if (publicPort is not null) factory.Settings["Metrics:PublicPorts:0"] = publicPort;

        var error = await Assert.That(() => factory.CreateClient()).Throws<Exception>();

        await Assert.That(error!.ToString()).Contains("Metrics:Port no puede ser un puerto público");
    }

    [Test]
    [Arguments("0")]
    [Arguments("70000")]
    [Arguments("-1")]
    public async Task Un_puerto_de_metricas_fuera_de_rango_impide_arrancar(string port)
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        factory.Settings["Metrics:Enabled"] = "true";
        factory.Settings["Metrics:Port"] = port;

        var error = await Assert.That(() => factory.CreateClient()).Throws<Exception>();

        await Assert.That(error!.ToString()).Contains("Metrics:Port debe ser un puerto válido");
    }

    [Test]
    public async Task Con_metricas_desactivadas_un_puerto_publico_no_impide_arrancar()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        factory.Settings["Metrics:Port"] = "8080";

        var response = await factory.CreateClient().GetAsync("/healthz");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task La_salida_no_contiene_la_ip_de_los_clientes_ni_valores_de_la_url()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Create(backend, InternalPort, enabled: true);
        factory.Settings["ForwardedHeaders:Enabled"] = "true";
        factory.Settings["ForwardedHeaders:KnownProxies:0"] = "127.0.0.1";
        var http = factory.CreateClient();
        var request = new HttpRequestMessage(HttpMethod.Get, "/api/servers/valor-ficticio?access_token=token-ficticio");
        request.Headers.Add("X-Forwarded-For", "203.0.113.7");
        request.Headers.Add("Authorization", "Bearer token-ficticio");
        await http.SendAsync(request);

        var body = await (await http.GetAsync("/metrics")).Content.ReadAsStringAsync();

        await Assert.That(body).Contains("http_server_request_duration_seconds");
        await Assert.That(body).DoesNotContain("203.0.113.");
        await Assert.That(body).DoesNotContain("valor-ficticio");
        await Assert.That(body).DoesNotContain("token-ficticio");
    }

    [Test]
    public async Task El_scraping_no_cuenta_para_el_limite_ni_se_ve_afectado_por_el_429()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Create(backend, InternalPort, enabled: true);
        factory.Settings["RateLimiting:GlobalPermitLimit"] = "1";
        var http = factory.CreateClient();
        await http.GetAsync("/api/x");
        var limited = await http.GetAsync("/api/x");

        var metrics = await http.GetAsync("/metrics");
        var body = await metrics.Content.ReadAsStringAsync();

        await Assert.That(limited.StatusCode).IsEqualTo(HttpStatusCode.TooManyRequests);
        await Assert.That(metrics.StatusCode).IsEqualTo(HttpStatusCode.OK);
        // El meter del limitador está activo.
        await Assert.That(body).Contains("aspnetcore_rate_limiting");
    }

    [Test]
    public async Task Incluye_los_meters_de_kestrel_y_del_runtime()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = Create(backend, InternalPort, enabled: true);
        var http = factory.CreateClient();
        await http.GetAsync("/api/x");

        var body = await (await http.GetAsync("/metrics")).Content.ReadAsStringAsync();

        await Assert.That(body).Contains("kestrel_");
        await Assert.That(body).Contains("dotnet_");
    }
}
