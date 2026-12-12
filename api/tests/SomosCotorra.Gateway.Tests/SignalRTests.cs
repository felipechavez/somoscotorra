using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR.Client;
using SomosCotorra.Gateway.Tests.Support;

namespace SomosCotorra.Gateway.Tests;

/// <summary>
/// RF-03: SignalR a través del gateway, en Kestrel real (YARP no reenvía WebSockets desde TestServer).
/// </summary>
[NotInParallel(nameof(SignalRTests))]
public class SignalRTests
{
    private const string Valor = "token-ficticio";

    private static HubConnection Connect(GatewayFactory factory, HttpTransportType transport, string? token = null,
        bool skipNegotiation = false, string query = "")
    {
        var baseAddress = factory.CreateClient().BaseAddress!;
        return new HubConnectionBuilder()
            .WithUrl(new Uri(baseAddress, "/hubs/chat" + query), options =>
            {
                options.Transports = transport;
                options.SkipNegotiation = skipNegotiation;
                if (token is not null)
                    options.AccessTokenProvider = () => Task.FromResult<string?>(token);
            })
            .Build();
    }

    [Test]
    public async Task Invocacion_por_websockets_recibe_la_respuesta_del_hub()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        await using var connection = Connect(factory, HttpTransportType.WebSockets);
        await connection.StartAsync();

        var result = await connection.InvokeAsync<string>("Echo", "hola");

        await Assert.That(result).IsEqualTo("hola");
        await Assert.That(connection.State).IsEqualTo(HubConnectionState.Connected);
    }

    [Test]
    public async Task Invocacion_por_long_polling_recibe_la_respuesta_del_hub()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        await using var connection = Connect(factory, HttpTransportType.LongPolling);
        await connection.StartAsync();

        var result = await connection.InvokeAsync<string>("Echo", "hola");

        await Assert.That(result).IsEqualTo("hola");
    }

    [Test]
    public async Task El_access_token_de_cabecera_llega_intacto_en_la_negociacion_y_en_el_websocket()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        await using var connection = Connect(factory, HttpTransportType.WebSockets, Valor);
        await connection.StartAsync();
        await connection.InvokeAsync<string>("Echo", "x");

        var negotiate = backend.All.Single(s => s.Path == "/hubs/chat/negotiate");
        var socket = backend.All.Single(s => s.Path == "/hubs/chat");

        // El cliente .NET manda el token por cabecera (el de navegador lo manda por query: ver las pruebas siguientes).
        await Assert.That(negotiate.Headers["Authorization"]).IsEqualTo($"Bearer {Valor}");
        await Assert.That(socket.Headers["Authorization"]).IsEqualTo($"Bearer {Valor}");
    }

    [Test]
    public async Task El_access_token_en_query_llega_intacto_en_la_negociacion_y_en_la_conexion()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        await using var connection = Connect(factory, HttpTransportType.WebSockets, query: $"?access_token={Valor}");
        await connection.StartAsync();

        var negotiate = backend.All.Single(s => s.Path == "/hubs/chat/negotiate");
        var socket = backend.All.Single(s => s.Path == "/hubs/chat");

        await Assert.That(negotiate.Query).Contains($"access_token={Valor}");
        await Assert.That(socket.Query).Contains($"access_token={Valor}");
    }

    [Test]
    public async Task El_access_token_en_query_llega_intacto_cuando_se_salta_la_negociacion_con_websockets()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        await using var connection = Connect(factory, HttpTransportType.WebSockets, skipNegotiation: true,
            query: $"?access_token={Valor}");
        await connection.StartAsync();

        await Assert.That(backend.All.Count).IsEqualTo(1);
        await Assert.That(backend.Last!.Query).Contains($"access_token={Valor}");
    }

    [Test]
    public async Task El_access_token_llega_al_backend_en_cada_peticion_de_long_polling()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        await using var connection = Connect(factory, HttpTransportType.LongPolling, Valor);
        await connection.StartAsync();
        await connection.InvokeAsync<string>("Echo", "x");

        var hubRequests = backend.All.Where(s => s.Path.StartsWith("/hubs/chat")).ToList();

        await Assert.That(hubRequests.Count).IsGreaterThanOrEqualTo(2);
        await Assert.That(hubRequests.All(s => s.Headers.TryGetValue("Authorization", out var a)
                                               && a == $"Bearer {Valor}")).IsTrue();
    }

    [Test]
    public async Task Conexion_websocket_inactiva_20_segundos_sigue_viva()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        await using var connection = Connect(factory, HttpTransportType.WebSockets);
        var closed = false;
        connection.Closed += _ =>
        {
            closed = true;
            return Task.CompletedTask;
        };
        await connection.StartAsync();

        await Task.Delay(TimeSpan.FromSeconds(20));

        await Assert.That(closed).IsFalse();
        await Assert.That(connection.State).IsEqualTo(HubConnectionState.Connected);
        await Assert.That(await connection.InvokeAsync<string>("Echo", "sigue")).IsEqualTo("sigue");
    }

    [Test]
    public async Task Si_el_backend_cierra_la_conexion_el_cliente_ve_el_cierre()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        await using var connection = Connect(factory, HttpTransportType.WebSockets);
        var closed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        connection.Closed += _ =>
        {
            closed.TrySetResult();
            return Task.CompletedTask;
        };
        await connection.StartAsync();

        await connection.SendAsync("Abort");

        await closed.Task.WaitAsync(TimeSpan.FromSeconds(15));
        await Assert.That(connection.State).IsEqualTo(HubConnectionState.Disconnected);
    }

    [Test]
    public async Task Con_el_destino_caido_la_conexion_falla_sin_colgarse()
    {
        await using var factory = new GatewayFactory($"http://127.0.0.1:{Ports.Free()}/");
        await using var connection = Connect(factory, HttpTransportType.WebSockets);

        await Assert.That(async () => await connection.StartAsync().WaitAsync(TimeSpan.FromSeconds(15)))
            .Throws<HttpRequestException>();
        await Assert.That(connection.State).IsEqualTo(HubConnectionState.Disconnected);
    }

    [Test]
    public async Task Una_ruta_de_hub_inexistente_en_el_gateway_no_conecta_y_no_llega_al_backend_como_hub()
    {
        await using var backend = await FakeBackend.StartAsync();
        await using var factory = new GatewayFactory(backend);
        var baseAddress = factory.CreateClient().BaseAddress!;
        await using var connection = new HubConnectionBuilder()
            .WithUrl(new Uri(baseAddress, "/otro/chat"), o => o.Transports = HttpTransportType.WebSockets)
            .Build();

        await Assert.That(async () => await connection.StartAsync()).Throws<HttpRequestException>();
        await Assert.That(backend.Count).IsEqualTo(0);
    }
}
