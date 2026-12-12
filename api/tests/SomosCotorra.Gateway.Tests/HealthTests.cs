using System.Net;
using SomosCotorra.Gateway.Tests.Support;

namespace SomosCotorra.Gateway.Tests;

/// <summary>RF-08: /healthz es propio del gateway y /health se reenvía a la API.</summary>
[NotInParallel(nameof(HealthTests))]
public class HealthTests
{
    [Test]
    public async Task Healthz_responde_200_sin_consultar_la_api()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);

        var response = await factory.CreateClient().GetAsync("/healthz");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await response.Content.ReadAsStringAsync()).IsEqualTo("{\"status\":\"healthy\"}");
        await Assert.That(backend.Count).IsEqualTo(0);
    }

    [Test]
    public async Task Health_se_reenvia_a_la_api()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);

        var response = await factory.CreateClient().GetAsync("/health");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await response.Content.ReadAsStringAsync()).IsEqualTo("{\"status\":\"healthy\"}");
        await Assert.That(backend.Last!.Path).IsEqualTo("/health");
    }

    [Test]
    public async Task Con_el_destino_caido_healthz_sigue_en_200()
    {
        await using var factory = new GatewayFactory($"http://127.0.0.1:{Ports.Free()}/");

        var response = await factory.CreateClient().GetAsync("/healthz");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Con_el_destino_caido_health_da_502()
    {
        await using var factory = new GatewayFactory($"http://127.0.0.1:{Ports.Free()}/");
        var http = factory.CreateClient();

        var health = await http.GetAsync("/health");
        var healthz = await http.GetAsync("/healthz");

        await Assert.That(health.StatusCode).IsEqualTo(HttpStatusCode.BadGateway);
        await Assert.That(healthz.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Healthz_solo_admite_get()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);

        var response = await factory.CreateClient().PostAsync("/healthz", null);

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.MethodNotAllowed);
        await Assert.That(backend.Count).IsEqualTo(0);
    }

    [Test]
    public async Task Healthz_no_se_reenvia_aunque_el_backend_lo_tenga()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        var http = factory.CreateClient();

        await http.GetAsync("/healthz");
        await http.GetAsync("/healthz/otra");

        await Assert.That(backend.Count).IsEqualTo(0);
    }
}
