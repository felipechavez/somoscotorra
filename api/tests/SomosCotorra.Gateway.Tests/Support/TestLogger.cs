using System.Collections.Concurrent;
using Microsoft.Extensions.Logging;

namespace SomosCotorra.Gateway.Tests.Support;

/// <summary>Proveedor de log de prueba: guarda en una cola todo lo que se registra, en cualquier nivel.</summary>
[ProviderAlias("Capture")]
public sealed class CaptureLoggerProvider(ConcurrentQueue<string> sink) : ILoggerProvider
{
    public ILogger CreateLogger(string categoryName) => new CaptureLogger(categoryName, sink);

    public void Dispose() { }

    private sealed class CaptureLogger(string category, ConcurrentQueue<string> sink) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => logLevel != LogLevel.None;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter) =>
            sink.Enqueue($"[{logLevel}] {category}: {formatter(state, exception)} {exception}");
    }
}
