using System.Collections.Concurrent;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;

namespace SomosCotorra.Gateway.Tests.Support;

/// <summary>
/// Gateway real en un Kestrel real (WebSockets e IP remota reales: YARP no puede reenviar WebSockets desde
/// TestServer) contra el backend falso.
/// </summary>
public sealed class GatewayFactory : WebApplicationFactory<Program>
{
    public GatewayFactory(string? destination)
    {
        if (destination is not null)
            Settings[ApiDestinationOptions.AddressKey] = destination;
        // Sin puerto: con UseKestrel(0), WebApplicationFactory reescribe las direcciones entre construir y arrancar el
        // host, y falla si el hilo de app.Run() lo ha arrancado antes. La dirección se fija en ConfigureWebHost.
        UseKestrel();
    }

    public GatewayFactory(FakeBackend backend) : this(backend.Address) { }

    /// <summary>Configuración aplicada al arrancar. Se puede modificar antes de la primera petición.</summary>
    public Dictionary<string, string?> Settings { get; } = new();

    /// <summary>
    /// Puerto local que verá el gateway en cada conexión (null = el real). Con un solo Kestrel de prueba permite
    /// simular el puerto interno de las métricas (9464) y el público (8080), como en las pruebas de la API.
    /// </summary>
    public int? LocalPortOverride { get; set; }

    /// <summary>Todo lo que el gateway ha registrado, en cualquier nivel.</summary>
    public ConcurrentQueue<string> Logs { get; } = new();

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Production");
        builder.UseUrls("http://127.0.0.1:0");
        if (LocalPortOverride is { } port)
            builder.ConfigureServices(services => services.AddTransient<IStartupFilter>(_ => new LocalPortFilter(port)));
        builder.ConfigureAppConfiguration((_, config) => config.AddInMemoryCollection(Settings));
        builder.ConfigureLogging(logging =>
        {
            logging.SetMinimumLevel(LogLevel.Trace);
            logging.AddProvider(new CaptureLoggerProvider(Logs));
        });
    }

    private sealed class LocalPortFilter(int port) : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Use((context, nextMiddleware) =>
            {
                context.Connection.LocalPort = port;
                return nextMiddleware(context);
            });
            next(app);
        };
    }
}
