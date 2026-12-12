using System.Net;
using SomosCotorra.Gateway.Tests.Support;

namespace SomosCotorra.Gateway.Tests;

/// <summary>RF-07: ProblemDetails ante errores del reenvío, sin tocar las respuestas de la API.</summary>
[NotInParallel(nameof(ForwarderErrorTests))]
public class ForwarderErrorTests
{
    private const string TimeoutKey = "ReverseProxy:Clusters:api:HttpRequest:ActivityTimeout";

    [Test]
    public async Task Destino_caido_da_502_con_problem_details()
    {
        var port = Ports.Free();
        await using var factory = new GatewayFactory($"http://127.0.0.1:{port}/");

        var response = await factory.CreateClient().GetAsync("/api/x");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadGateway);
        await Assert.That(response.Content.Headers.ContentType!.MediaType).IsEqualTo("application/problem+json");
        var body = FakeBackend.Parse(await response.Content.ReadAsStringAsync());
        await Assert.That(body.GetProperty("title").GetString()).IsEqualTo("Servicio no disponible");
        await Assert.That(body.GetProperty("status").GetInt32()).IsEqualTo(502);
    }

    [Test]
    public async Task Backend_lento_con_actividad_agotada_da_504_con_problem_details()
    {
        await using var backend = await FakeBackend.StartAsync();
        backend.SlowDelayMs = 5000;
        await using var factory = new GatewayFactory(backend);
        factory.Settings[TimeoutKey] = "00:00:01";

        var response = await factory.CreateClient().GetAsync("/api/slow");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.GatewayTimeout);
        await Assert.That(response.Content.Headers.ContentType!.MediaType).IsEqualTo("application/problem+json");
        var body = FakeBackend.Parse(await response.Content.ReadAsStringAsync());
        await Assert.That(body.GetProperty("title").GetString()).IsEqualTo("Tiempo de espera agotado");
        await Assert.That(body.GetProperty("status").GetInt32()).IsEqualTo(504);
    }

    [Test]
    public async Task Backend_que_responde_dentro_del_tiempo_no_se_ve_afectado()
    {
        await using var backend = await FakeBackend.StartAsync();
        backend.SlowDelayMs = 100;
        await using var factory = new GatewayFactory(backend);
        factory.Settings[TimeoutKey] = "00:00:05";

        var response = await factory.CreateClient().GetAsync("/api/slow");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Un_500_del_backend_pasa_con_su_propio_cuerpo()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);

        var response = await factory.CreateClient().GetAsync("/api/status/500");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.InternalServerError);
        var body = FakeBackend.Parse(await response.Content.ReadAsStringAsync());
        await Assert.That(body.GetProperty("title").GetString()).IsEqualTo("Error del backend");
    }

    [Test]
    [Arguments("destino")]
    [Arguments("lento")]
    public async Task Ningun_cuerpo_de_error_filtra_url_host_ni_excepcion(string caso)
    {
        FakeBackend? backend = null;
        GatewayFactory factory;
        string path;
        if (caso == "destino")
        {
            factory = new GatewayFactory($"http://127.0.0.1:{Ports.Free()}/");
            path = "/api/x";
        }
        else
        {
            backend = await FakeBackend.StartAsync();
            backend.SlowDelayMs = 5000;
            factory = new GatewayFactory(backend);
            factory.Settings[TimeoutKey] = "00:00:01";
            path = "/api/slow";
        }

        try
        {
            var response = await factory.CreateClient().GetAsync(path);
            var text = await response.Content.ReadAsStringAsync();

            await Assert.That(text).DoesNotContain("http://");
            await Assert.That(text).DoesNotContain("127.0.0.1");
            await Assert.That(text).DoesNotContain("Exception");
            await Assert.That(text).DoesNotContain("   at ");
        }
        finally
        {
            await factory.DisposeAsync();
            if (backend is not null)
                await backend.DisposeAsync();
        }
    }

    [Test]
    public async Task El_error_del_reenvio_no_se_confunde_con_un_502_del_backend()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);

        var response = await factory.CreateClient().GetAsync("/api/status/502");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadGateway);
        var body = FakeBackend.Parse(await response.Content.ReadAsStringAsync());
        await Assert.That(body.GetProperty("title").GetString()).IsEqualTo("Error del backend");
    }

    [Test]
    public async Task Las_rutas_que_el_gateway_rechaza_no_pasan_por_el_manejo_de_errores()
    {
        await using var factory = new GatewayFactory($"http://127.0.0.1:{Ports.Free()}/");

        var response = await factory.CreateClient().GetAsync("/apix");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NotFound);
    }

    [Test]
    public async Task Cuerpo_chunked_invalido_del_cliente_da_400_y_no_un_502()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        var address = factory.CreateClient().BaseAddress!;

        using var tcp = new System.Net.Sockets.TcpClient();
        await tcp.ConnectAsync(address.Host, address.Port);
        var stream = tcp.GetStream();
        var request = "POST /api/x HTTP/1.1\r\nHost: localhost\r\nTransfer-Encoding: chunked\r\n"
                      + "Connection: close\r\n\r\nZZ\r\nabc\r\n0\r\n\r\n";
        await stream.WriteAsync(System.Text.Encoding.ASCII.GetBytes(request));
        using var reader = new StreamReader(stream, System.Text.Encoding.ASCII);
        var text = await reader.ReadToEndAsync().WaitAsync(TimeSpan.FromSeconds(15));

        await Assert.That(text).StartsWith("HTTP/1.1 400");
        await Assert.That(text).DoesNotContain("Servicio no disponible");
    }

    [Test]
    public async Task Si_la_respuesta_ya_empezo_el_gateway_no_escribe_un_problem_details()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        using var http = new HttpClient { BaseAddress = factory.CreateClient().BaseAddress };

        string? body = null;
        try
        {
            using var response = await http.GetAsync("/api/partial", HttpCompletionOption.ResponseHeadersRead);
            await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
            body = await response.Content.ReadAsStringAsync();
        }
        catch (HttpRequestException)
        {
            // Esperado: la conexión se corta a mitad de cuerpo.
        }

        await Assert.That(body ?? "").DoesNotContain("Servicio no disponible");

        // Sin la guarda Response.HasStarted (o con un conjunto de errores demasiado amplio) el middleware
        // intentaría limpiar una respuesta ya empezada y Kestrel registraría una excepción no controlada.
        // El registro llega después de cerrar la petición.
        await Task.Delay(500);
        var logs = factory.Logs.ToArray();
        await Assert.That(logs.Any(l => l.Contains("unhandled exception", StringComparison.OrdinalIgnoreCase)
                                        || l.Contains("already started", StringComparison.OrdinalIgnoreCase)))
            .IsFalse();
    }
}
