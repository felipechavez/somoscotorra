using System.Collections.Concurrent;
using System.Data.Common;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using SomosCotorra.Api.Attachments;
using SomosCotorra.Api.Sounds;

namespace SomosCotorra.Api.Tests.Support;

/// <summary>Almacenamiento real (MinIO) con fallos y pausas a demanda. Anota las claves escritas.</summary>
public sealed class FlakyStorage(IObjectStorage inner) : IObjectStorage
{
    public volatile bool FailPut;
    public volatile bool FailDelete;

    /// <summary>Se ejecuta después de escribir el objeto y antes de volver: permite pausar una subida.</summary>
    public Func<Task>? AfterPut;

    /// <summary>Se ejecuta antes de borrar un objeto.</summary>
    public Func<Task>? BeforeDelete;

    public ConcurrentQueue<string> Written { get; } = new();

    public static void Install(IServiceCollection services, Action<FlakyStorage> created)
    {
        services.RemoveAll<IObjectStorage>();
        services.AddSingleton<S3ObjectStorage>();
        services.AddSingleton<IObjectStorage>(sp =>
        {
            var storage = new FlakyStorage(sp.GetRequiredService<S3ObjectStorage>());
            created(storage);
            return storage;
        });
    }

    public async Task PutAsync(string key, string contentType, byte[] content, CancellationToken ct)
    {
        if (FailPut) throw new InvalidOperationException("fallo simulado de almacenamiento");
        await inner.PutAsync(key, contentType, content, ct);
        Written.Enqueue(key);
        if (AfterPut is { } hook) await hook();
    }

    public async Task DeleteAsync(string key, CancellationToken ct)
    {
        if (BeforeDelete is { } hook) await hook();
        if (FailDelete) throw new InvalidOperationException("fallo simulado de almacenamiento");
        await inner.DeleteAsync(key, ct);
    }

    public Task EnsureReadyAsync(CancellationToken ct) => inner.EnsureReadyAsync(ct);
    public UploadTarget CreateUploadUrl(string key, string contentType, long size, TimeSpan lifetime) =>
        inner.CreateUploadUrl(key, contentType, size, lifetime);
    public string CreateDownloadUrl(string key, string contentType, string fileName, bool inline, TimeSpan lifetime) =>
        inner.CreateDownloadUrl(key, contentType, fileName, inline, lifetime);
    public Task<long?> GetSizeAsync(string key, CancellationToken ct) => inner.GetSizeAsync(key, ct);
}

/// <summary>Falla o pausa el guardado de un sonido. La pausa es tras el INSERT y antes de confirmar la transacción.</summary>
public sealed class SoundSaveFault : SaveChangesInterceptor
{
    public volatile bool Fail;
    public volatile bool Pause;
    public SemaphoreSlim Entered { get; } = new(0);
    public SemaphoreSlim Release { get; } = new(0);

    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
        DbContextEventData eventData, InterceptionResult<int> result, CancellationToken ct = default)
    {
        if (Fail && eventData.Context!.ChangeTracker.Entries<ServerSound>().Any())
            throw new InvalidOperationException("fallo simulado de base de datos");
        return ValueTask.FromResult(result);
    }

    public override async ValueTask<int> SavedChangesAsync(SaveChangesCompletedEventData eventData, int result, CancellationToken ct = default)
    {
        if (Pause && eventData.Context!.ChangeTracker.Entries<ServerSound>().Any())
        {
            Pause = false;
            Entered.Release();
            await Release.WaitAsync(ct);
        }
        return result;
    }
}

/// <summary>Pausa el borrado de un sonido: tras el DELETE de su fila y antes de encolar la clave, sin confirmar.</summary>
public sealed class SoundDeletePause : DbCommandInterceptor
{
    public volatile bool Pause;
    public SemaphoreSlim Entered { get; } = new(0);
    public SemaphoreSlim Release { get; } = new(0);

    public override async ValueTask<int> NonQueryExecutedAsync(
        DbCommand command, CommandExecutedEventData eventData, int result, CancellationToken ct = default)
    {
        if (Pause && command.CommandText.StartsWith("DELETE FROM \"ServerSounds\"", StringComparison.Ordinal))
        {
            Pause = false;
            Entered.Release();
            await Release.WaitAsync(ct);
        }
        return result;
    }
}
