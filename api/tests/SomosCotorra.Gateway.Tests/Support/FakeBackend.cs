using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.DependencyInjection;

namespace SomosCotorra.Gateway.Tests.Support;

/// <summary>Lo que el backend falso recibió en una petición.</summary>
public sealed record Seen(
    string Method, string Path, string Query, string Body, IReadOnlyDictionary<string, string> Headers, string? RemoteIp);

/// <summary>
/// Doble de la API: un Kestrel real en 127.0.0.1 con puerto libre que devuelve en JSON lo que recibe
/// (eco), cuenta las peticiones y recuerda la última. Las respuestas con código y cookie permiten comprobar
/// que el gateway no las reescribe.
/// </summary>
public sealed class FakeBackend : IAsyncDisposable
{
    private readonly WebApplication _app;
    private int _count;
    private Seen? _last;

    /// <summary>Espera, en milisegundos, de /api/slow.</summary>
    public int SlowDelayMs { get; set; } = 2000;

    public string Address { get; }
    public int Count => Volatile.Read(ref _count);
    public Seen? Last => Volatile.Read(ref _last);

    /// <summary>Todas las peticiones recibidas, en orden (la negociación y la conexión de SignalR son dos).</summary>
    public IReadOnlyCollection<Seen> All => _all.ToArray();
    private readonly System.Collections.Concurrent.ConcurrentQueue<Seen> _all = new();

    private FakeBackend(WebApplication app, string address)
    {
        _app = app;
        Address = address;
    }

    public static async Task<FakeBackend> StartAsync()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        builder.Services.AddSignalR();
        var app = builder.Build();
        var backend = new BackendHolder();

        app.Use(async (context, next) =>
        {
            var seen = await backend.Owner!.RecordAsync(context);
            context.Items["seen"] = seen;
            await next();
        });

        app.MapGet("/health", () => Results.Json(new { status = "healthy" }));
        app.MapMethods("/api/status/{code:int}", ["GET", "POST"], (int code) =>
            Results.Json(new { type = "about:blank", title = "Error del backend", status = code },
                statusCode: code, contentType: "application/problem+json"));
        app.MapGet("/api/cookie", (HttpContext context) =>
        {
            context.Response.Headers.Append("Set-Cookie",
                "somoscotorra_refresh=valor-ficticio; path=/api/auth; httponly; samesite=strict");
            return Results.Ok(new { ok = true });
        });
        app.MapGet("/api/slow", async (HttpContext context) =>
        {
            await Task.Delay(backend.Owner!.SlowDelayMs, context.RequestAborted);
            return Results.Ok(new { slow = true });
        });
        // Empieza la respuesta y corta la conexión a mitad de cuerpo.
        app.MapGet("/api/partial", async (HttpContext context) =>
        {
            context.Response.ContentLength = 1000;
            await context.Response.WriteAsync("parcial");
            await context.Response.Body.FlushAsync();
            await Task.Delay(300); // las cabeceras y el primer trozo ya han salido
            context.Abort();
        });
        app.MapHub<EchoHub>("/hubs/chat");
        app.Map("/{**path}", async (HttpContext context) =>
        {
            var seen = (Seen)context.Items["seen"]!;
            await context.Response.WriteAsJsonAsync(new
            {
                seen.Method, seen.Path, seen.Query, seen.Body, seen.Headers, seen.RemoteIp,
            });
        });

        await app.StartAsync();
        var address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!
            .Addresses.First();
        var result = new FakeBackend(app, address);
        backend.Owner = result;
        return result;
    }

    private async Task<Seen> RecordAsync(HttpContext context)
    {
        Interlocked.Increment(ref _count);
        // Con búfer y rebobinado: el hub de SignalR (long polling) lee después el cuerpo con su mensaje.
        context.Request.EnableBuffering();
        string body;
        using (var reader = new StreamReader(context.Request.Body, leaveOpen: true))
            body = await reader.ReadToEndAsync();
        context.Request.Body.Position = 0;
        var headers = context.Request.Headers.ToDictionary(h => h.Key, h => h.Value.ToString(),
            StringComparer.OrdinalIgnoreCase);
        var seen = new Seen(context.Request.Method, context.Request.Path.Value ?? "",
            context.Request.QueryString.Value ?? "", body, headers, context.Connection.RemoteIpAddress?.ToString());
        Volatile.Write(ref _last, seen);
        _all.Enqueue(seen);
        return seen;
    }

    public ValueTask DisposeAsync() => _app.DisposeAsync();

    private sealed class BackendHolder
    {
        public FakeBackend? Owner;
    }

    private sealed class EchoHub : Hub
    {
        public string Echo(string text) => text;

        /// <summary>Cierra la conexión desde el servidor.</summary>
        public void Abort() => Context.Abort();
    }

    public static JsonElement Parse(string json) => JsonDocument.Parse(json).RootElement.Clone();
}
