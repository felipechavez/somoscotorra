using System.Net;
using System.Text;
using SomosCotorra.Gateway.Tests.Support;

namespace SomosCotorra.Gateway.Tests;

/// <summary>RF-02 y RF-04: lo que se reenvía a la API y lo que el gateway rechaza con 404.</summary>
[NotInParallel(nameof(RoutingTests))]
public class RoutingTests
{
    [Test]
    public async Task Post_con_cuerpo_query_y_cabeceras_llega_igual_al_backend()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        var http = factory.CreateClient();
        var request = new HttpRequestMessage(HttpMethod.Post, "/api/eco?x=1")
        {
            Content = new StringContent("{\"a\":1}", Encoding.UTF8, "application/json"),
        };
        request.Headers.Add("Authorization", "Bearer token-ficticio");

        var response = await http.SendAsync(request);

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        var seen = backend.Last!;
        await Assert.That(seen.Method).IsEqualTo("POST");
        await Assert.That(seen.Path).IsEqualTo("/api/eco");
        await Assert.That(seen.Query).IsEqualTo("?x=1");
        await Assert.That(seen.Body).IsEqualTo("{\"a\":1}");
        await Assert.That(seen.Headers["Authorization"]).IsEqualTo("Bearer token-ficticio");
        var echoed = FakeBackend.Parse(await response.Content.ReadAsStringAsync());
        await Assert.That(echoed.GetProperty("path").GetString()).IsEqualTo("/api/eco");
    }

    [Test]
    public async Task Set_cookie_del_backend_llega_intacta()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);

        var response = await factory.CreateClient().GetAsync("/api/cookie");

        await Assert.That(response.Headers.GetValues("Set-Cookie").Single())
            .IsEqualTo("somoscotorra_refresh=valor-ficticio; path=/api/auth; httponly; samesite=strict");
    }

    [Test]
    [Arguments(401)]
    [Arguments(404)]
    [Arguments(409)]
    [Arguments(500)]
    public async Task Errores_del_backend_pasan_con_su_codigo_y_su_cuerpo(int code)
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);

        var response = await factory.CreateClient().GetAsync($"/api/status/{code}");

        await Assert.That((int)response.StatusCode).IsEqualTo(code);
        await Assert.That(response.Content.Headers.ContentType!.MediaType).IsEqualTo("application/problem+json");
        var body = FakeBackend.Parse(await response.Content.ReadAsStringAsync());
        await Assert.That(body.GetProperty("title").GetString()).IsEqualTo("Error del backend");
        await Assert.That(body.GetProperty("status").GetInt32()).IsEqualTo(code);
    }

    [Test]
    public async Task Ruta_con_caracteres_codificados_y_query_repetida_llegan_sin_cambios()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);

        var response = await factory.CreateClient().GetAsync("/api/servers/a%20b/%C3%B1?t=1&t=2&q=%26x");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(backend.Last!.Path).IsEqualTo("/api/servers/a b/ñ");
        await Assert.That(backend.Last.Query).IsEqualTo("?t=1&t=2&q=%26x");
    }

    [Test]
    public async Task Peticion_sin_cuerpo_llega_con_cuerpo_vacio()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);

        await factory.CreateClient().PostAsync("/api/eco", null);

        await Assert.That(backend.Last!.Method).IsEqualTo("POST");
        await Assert.That(backend.Last.Body).IsEqualTo("");
    }

    [Test]
    public async Task El_webhook_de_livekit_con_s_final_si_se_reenvia()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);

        var response = await factory.CreateClient().PostAsync("/api/livekit/webhooks", null);

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(backend.Count).IsEqualTo(1);
    }

    [Test]
    [Arguments("POST", "/api/livekit/webhook")]
    [Arguments("GET", "/api/livekit/webhook")]
    [Arguments("POST", "/api/livekit/webhook/")]
    [Arguments("POST", "/api/livekit/webhook/x")]
    [Arguments("GET", "/")]
    [Arguments("GET", "/desktop/latest.json")]
    [Arguments("GET", "/assets/x.js")]
    [Arguments("GET", "/apix")]
    [Arguments("GET", "/metrics")]
    [Arguments("GET", "/healthx")]
    public async Task Rutas_que_no_se_reenvian_dan_404_sin_tocar_el_backend(string method, string path)
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);

        var response = await factory.CreateClient().SendAsync(new HttpRequestMessage(new HttpMethod(method), path));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That(backend.Count).IsEqualTo(0);
    }

    [Test]
    public async Task La_respuesta_no_lleva_cabecera_server()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        var http = factory.CreateClient();

        // Respuestas generadas por el gateway (las reenviadas llevan lo que ponga la API).
        var own = await http.GetAsync("/healthz");
        var rejected = await http.GetAsync("/");

        await Assert.That(own.Headers.Contains("Server")).IsFalse();
        await Assert.That(rejected.Headers.Contains("Server")).IsFalse();
    }

    [Test]
    public async Task Los_hubs_se_reenvian_al_backend()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);

        var response = await factory.CreateClient().PostAsync("/hubs/chat/negotiate?negotiateVersion=1", null);

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(backend.Last!.Path).IsEqualTo("/hubs/chat/negotiate");
    }
}
