using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Data;

namespace SomosCotorra.Api.Auth.Idp;

/// <summary>
/// Baja de usuarios en Keycloak con outbox (RF-14, en el patrón de <c>VoiceCleanups</c>). El borrado de cuenta encola la baja
/// en la misma transacción que la anonimización; después se intenta en el acto y, si falla, este servicio reintenta con una
/// espera creciente. Un 404 de Keycloak cuenta como hecho. Pasados 7 días deja de reintentar y avisa solo con el ID de Keycloak.
/// </summary>
public sealed class IdpDeletionService(
    IServiceScopeFactory scopes, IIdpAdminClient idp, TimeProvider time, IOptions<AuthOptions> auth,
    ILogger<IdpDeletionService> logger) : BackgroundService
{
    public static readonly TimeSpan GiveUpAfter = TimeSpan.FromDays(7);
    private static readonly TimeSpan Interval = TimeSpan.FromSeconds(60);
    private static readonly TimeSpan MaxBackoff = TimeSpan.FromHours(1);
    private const int BatchSize = 50;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // En modo local no hay Keycloak: las bajas pendientes esperan a que vuelva un modo con Keycloak.
        if (auth.Value.Mode == AuthMode.Local) return;
        using var timer = new PeriodicTimer(Interval);
        while (await WaitAsync(timer, stoppingToken))
        {
            try
            {
                await RunOnceAsync(stoppingToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogWarning("Falló la pasada de bajas pendientes en Keycloak ({Kind}).", ex.GetType().Name);
            }
        }
    }

    private static async Task<bool> WaitAsync(PeriodicTimer timer, CancellationToken ct)
    {
        try { return await timer.WaitForNextTickAsync(ct); }
        catch (OperationCanceledException) { return false; }
    }

    /// <summary>Una pasada sobre las bajas vencidas. Devuelve cuántas filas se han resuelto (hechas o descartadas).</summary>
    public async Task<int> RunOnceAsync(CancellationToken ct)
    {
        if (auth.Value.Mode == AuthMode.Local) return 0;
        using var scope = scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<SomosCotorraDbContext>();
        var now = time.GetUtcNow();
        var due = await db.IdpUserDeletions.Where(d => d.NextAttemptAt <= now)
            .AsNoTracking().OrderBy(d => d.NextAttemptAt).Take(BatchSize).ToListAsync(ct);
        var resolved = 0;
        foreach (var row in due)
            if (await ProcessAsync(db, row, ct)) resolved++;
        return resolved;
    }

    /// <summary>Intento inmediato tras el commit del borrado de cuenta. Nunca lanza: lo pendiente lo reintenta el servicio.</summary>
    public async Task TryNowAsync(Guid rowId, CancellationToken ct)
    {
        if (auth.Value.Mode == AuthMode.Local) return;
        try
        {
            using var scope = scopes.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<SomosCotorraDbContext>();
            var row = await db.IdpUserDeletions.AsNoTracking().FirstOrDefaultAsync(d => d.Id == rowId, ct);
            if (row is not null) await ProcessAsync(db, row, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            logger.LogWarning("No se pudo intentar la baja inmediata en Keycloak ({Kind}).", ex.GetType().Name);
        }
    }

    // Reserva de la fila mientras se procesa: un segundo proceso (el intento inmediato y la pasada periódica, u otra instancia)
    // no la toma a la vez. Si el proceso muere, la fila vuelve a estar disponible al vencer.
    private static readonly TimeSpan Lease = TimeSpan.FromMinutes(2);

    /// <summary>
    /// True si la fila queda resuelta (borrada en Keycloak o descartada por antigüedad). La fila se reclama con una actualización
    /// condicional sobre su <c>NextAttemptAt</c>: quien pierde la carrera no hace nada. Nada de esto sube al host.
    /// </summary>
    private async Task<bool> ProcessAsync(SomosCotorraDbContext db, IdpUserDeletion row, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        try
        {
            var seen = row.NextAttemptAt;
            var claimed = await db.IdpUserDeletions.Where(d => d.Id == row.Id && d.NextAttemptAt == seen)
                .ExecuteUpdateAsync(s => s.SetProperty(d => d.NextAttemptAt, now + Lease), ct);
            if (claimed == 0) return false;

            try
            {
                await idp.DeleteUserAsync(row.KeycloakUserId, ct);
                await db.IdpUserDeletions.Where(d => d.Id == row.Id).ExecuteDeleteAsync(ct);
                return true;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                var attempts = row.Attempts + 1;
                if (now - row.EnqueuedAt >= GiveUpAfter)
                {
                    logger.LogWarning("Se descarta la baja pendiente del usuario de Keycloak {KeycloakUserId} tras {Attempts} intentos.",
                        row.KeycloakUserId, attempts);
                    await db.IdpUserDeletions.Where(d => d.Id == row.Id).ExecuteDeleteAsync(ct);
                    return true;
                }
                var next = now + Backoff(attempts);
                await db.IdpUserDeletions.Where(d => d.Id == row.Id)
                    .ExecuteUpdateAsync(s => s.SetProperty(d => d.Attempts, attempts).SetProperty(d => d.NextAttemptAt, next), ct);
                logger.LogWarning("Falló la baja del usuario de Keycloak {KeycloakUserId} (intento {Attempts}, {Kind}).",
                    row.KeycloakUserId, attempts, ex.GetType().Name);
                return false;
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Fallo de base de datos o de concurrencia: la fila queda para la próxima pasada.
            logger.LogWarning("No se pudo procesar la baja pendiente {RowId} ({Kind}).", row.Id, ex.GetType().Name);
            return false;
        }
    }

    /// <summary>Espera creciente: 1, 2, 4… minutos, con tope de una hora.</summary>
    public static TimeSpan Backoff(int attempts)
    {
        var minutes = Math.Pow(2, Math.Clamp(attempts - 1, 0, 10));
        var wait = TimeSpan.FromMinutes(minutes);
        return wait > MaxBackoff ? MaxBackoff : wait;
    }
}
