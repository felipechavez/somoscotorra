using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Data;
using SomosCotorra.Api.Realtime;

namespace SomosCotorra.Api.Auth.Idp;

/// <summary>Resultado de una pasada de reconciliación. <c>Aborted</c> indica que la salvaguarda o un fallo impidieron actuar.</summary>
public sealed record ReconciliationResult(bool Aborted, int Disabled, int Reactivated, int Orphans, int OrphansDeleted)
{
    public static ReconciliationResult Abort() => new(true, 0, 0, 0, 0);
}

/// <summary>
/// Reconciliación periódica con Keycloak (RF-15), activa en <c>dual</c> y <c>oidc</c>. Compara los usuarios de Keycloak con los
/// vínculos locales:
/// <list type="bullet">
/// <item>vínculo cuyo usuario no existe o está deshabilitado: marca <see cref="User.IdpDisabledAt"/>, rota el stamp, revoca las
/// familias y desconecta SignalR (una sola vez);</item>
/// <item>usuario reactivado: limpia la marca;</item>
/// <item>usuarios de Keycloak sin vínculo y con más de <c>Oidc:OrphanGraceHours</c>: solo se cuentan y se registran sus IDs de
/// Keycloak, salvo <c>Oidc:DeleteOrphans=true</c>, que los borra;</item>
/// <item>solo en <c>oidc</c>, contraseña cambiada en Keycloak: cierra las sesiones (<see cref="IdpPasswordChanges"/>).</item>
/// </list>
/// Salvaguarda: si el listado falla, llega vacío o faltan más de <c>Oidc:MaxMissingRatio</c> de los vínculos, no hace nada y
/// avisa. Un Keycloak mal arrancado o con otro realm no puede dejar a todos sin sesión. Los logs solo llevan IDs.
/// </summary>
public sealed class IdpReconciliationService(
    IServiceScopeFactory scopes, IIdpAdminClient idp, RealtimeNotifier notifier, TimeProvider time,
    IOptions<AuthOptions> auth, IOptions<OidcOptions> oidc, IdpPasswordChanges passwords,
    ILogger<IdpReconciliationService> logger) : BackgroundService
{
    private const int PageSize = 100;
    private const int MaxPages = 2_000;
    private const int MaxLoggedOrphans = 20;
    private const string Provider = "keycloak";

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (auth.Value.Mode == AuthMode.Local) return;
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(Math.Max(1, oidc.Value.ReconcileMinutes)));
        while (await WaitAsync(timer, stoppingToken))
        {
            try
            {
                await RunOnceAsync(stoppingToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogWarning("Falló la reconciliación con Keycloak ({Kind}).", ex.GetType().Name);
            }
        }
    }

    private static async Task<bool> WaitAsync(PeriodicTimer timer, CancellationToken ct)
    {
        try { return await timer.WaitForNextTickAsync(ct); }
        catch (OperationCanceledException) { return false; }
    }

    public async Task<ReconciliationResult> RunOnceAsync(CancellationToken ct)
    {
        var options = oidc.Value;

        Dictionary<string, IdpUser> idpUsers;
        try
        {
            idpUsers = await ListAllAsync(ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning("No se pudo listar los usuarios de Keycloak; no se reconcilia ({Kind}).", ex.GetType().Name);
            return ReconciliationResult.Abort();
        }

        using var scope = scopes.CreateScope();
        var sp = scope.ServiceProvider;
        var db = sp.GetRequiredService<SomosCotorraDbContext>();
        var now = time.GetUtcNow();

        var links = await (from l in db.UserLogins.AsNoTracking()
                           join u in db.Users.AsNoTracking() on l.UserId equals u.Id
                           where l.LoginProvider == Provider && u.DeletedAt == null
                           select new { l.UserId, Sub = l.ProviderKey, u.IdpDisabledAt }).ToListAsync(ct);

        bool Present(string sub) => idpUsers.TryGetValue(sub, out var u) && u.Enabled;

        // Reactivaciones: no dependen de la salvaguarda (solo limpian una marca de un usuario que Keycloak lista habilitado).
        int disabled = 0, reactivated = 0;
        foreach (var link in links.Where(l => l.IdpDisabledAt is not null && Present(l.Sub)))
        {
            await db.Users.Where(u => u.Id == link.UserId)
                .ExecuteUpdateAsync(s => s.SetProperty(u => u.IdpDisabledAt, (DateTimeOffset?)null), ct);
            logger.LogInformation("Cuenta {UserId} reactivada en Keycloak: se limpia la marca de deshabilitada.", link.UserId);
            reactivated++;
        }

        // Candidatos a deshabilitar: los no marcados. Los ya marcados y ausentes no cuentan en la salvaguarda (si no, tras unas
        // pocas bajas la pasada abortaría para siempre).
        var active = links.Where(l => l.IdpDisabledAt is null || Present(l.Sub)).ToList();
        var missing = active.Count(l => !idpUsers.ContainsKey(l.Sub));

        // Salvaguarda: un listado vacío o con huecos grandes es más probable que sea un fallo que una baja masiva real.
        if (links.Count > 0 && (idpUsers.Count == 0 || missing > Math.Max(options.MinMissingAbsolute, options.MaxMissingRatio * active.Count)))
        {
            logger.LogWarning(
                "Reconciliación con Keycloak abortada: faltan {Missing} de {Links} vínculos en el listado ({Listed} usuarios).",
                missing, active.Count, idpUsers.Count);
            return new ReconciliationResult(true, 0, reactivated, 0, 0);
        }

        foreach (var link in active.Where(l => l.IdpDisabledAt is null && !Present(l.Sub)))
        {
            // Un usuario que el listado no devolvió (paginación inestable) se confirma por id antes de cerrarle la sesión.
            if (!idpUsers.ContainsKey(link.Sub) && !await ConfirmGoneAsync(link.Sub, link.UserId, ct)) continue;
            if (await DisableAsync(sp, link.UserId, now, ct)) disabled++;
        }

        // Huérfanos: usuarios de Keycloak sin vínculo local. Sin vínculos no hay con qué comparar: nunca se borra.
        var linkedSubs = links.Select(l => l.Sub).ToHashSet(StringComparer.Ordinal);
        var pending = (await db.IdpUserDeletions.AsNoTracking().Select(d => d.KeycloakUserId).ToListAsync(ct)).ToHashSet(StringComparer.Ordinal);
        var grace = TimeSpan.FromHours(options.OrphanGraceHours);
        var orphans = idpUsers.Values
            .Where(u => !linkedSubs.Contains(u.Id) && !pending.Contains(u.Id) && u.CreatedAt is { } created && now - created > grace)
            .Select(u => u.Id).Order(StringComparer.Ordinal).ToList();
        var deleted = 0;
        if (orphans.Count > 0)
        {
            logger.LogWarning("Hay {Count} usuarios de Keycloak sin perfil local pasado el plazo de gracia: {Ids}{More}.",
                orphans.Count, string.Join(", ", orphans.Take(MaxLoggedOrphans)), orphans.Count > MaxLoggedOrphans ? ", …" : "");
            if (options.DeleteOrphans && links.Count > 0)
            {
                foreach (var id in orphans)
                {
                    try
                    {
                        await idp.DeleteUserAsync(id, ct);
                        deleted++;
                    }
                    catch (Exception ex) when (ex is not OperationCanceledException)
                    {
                        logger.LogWarning("No se pudo borrar el usuario huérfano de Keycloak {KeycloakUserId} ({Kind}).", id, ex.GetType().Name);
                    }
                }
            }
        }

        if (auth.Value.Mode == AuthMode.Oidc) await CheckPasswordsAsync(db, idpUsers, ct);
        return new ReconciliationResult(false, disabled, reactivated, orphans.Count, deleted);
    }

    /// <summary>
    /// RF-06: una consulta de credenciales por usuario vinculado y activo. El fallo de uno no impide revisar a los demás y
    /// nunca deshabilita a nadie.
    /// </summary>
    private async Task CheckPasswordsAsync(SomosCotorraDbContext db, Dictionary<string, IdpUser> idpUsers, CancellationToken ct)
    {
        var active = await (from l in db.UserLogins.AsNoTracking()
                            join u in db.Users.AsNoTracking() on l.UserId equals u.Id
                            where l.LoginProvider == Provider && u.DeletedAt == null && u.IdpDisabledAt == null
                            select new { l.UserId, Sub = l.ProviderKey }).ToListAsync(ct);

        foreach (var link in active)
        {
            if (idpUsers.TryGetValue(link.Sub, out var listed) && !listed.Enabled) continue;
            try
            {
                if (await passwords.ReadAsync(link.Sub, ct) is { } changedAt)
                    await passwords.ApplyAsync(link.UserId, link.Sub, changedAt, null, ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogWarning("No se pudo comprobar la contraseña del usuario {UserId} en Keycloak ({Kind}).",
                    link.UserId, ex.GetType().Name);
            }
        }
    }

    /// <summary>True si <c>GET /users/{id}</c> da 404 o el usuario está deshabilitado. Ante cualquier otra cosa o un error, false.</summary>
    private async Task<bool> ConfirmGoneAsync(string sub, Guid userId, CancellationToken ct)
    {
        try
        {
            var user = await idp.GetUserAsync(sub, ct);
            return user is null || !user.Enabled;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning("No se pudo confirmar en Keycloak al usuario {UserId}; no se deshabilita en esta pasada ({Kind}).",
                userId, ex.GetType().Name);
            return false;
        }
    }

    /// <summary>True si la cuenta queda marcada. Si no se puede rotar el stamp no se marca nada y se reintenta en la próxima pasada.</summary>
    private async Task<bool> DisableAsync(IServiceProvider sp, Guid userId, DateTimeOffset now, CancellationToken ct)
    {
        var users = sp.GetRequiredService<UserManager<User>>();
        var tokens = sp.GetRequiredService<TokenService>();
        var user = await users.FindByIdAsync(userId.ToString());
        if (user is null || user.IdpDisabledAt is not null) return false;

        var stamp = await users.UpdateSecurityStampAsync(user);
        if (!stamp.Succeeded)
        {
            logger.LogWarning("No se pudo rotar el sello de seguridad del usuario {UserId} ({Error}); se reintenta en la próxima pasada.",
                userId, stamp.Errors.FirstOrDefault()?.Code ?? "desconocido");
            return false;
        }
        await sp.GetRequiredService<SomosCotorraDbContext>().Users.Where(u => u.Id == userId)
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.IdpDisabledAt, (DateTimeOffset?)now), ct);
        await tokens.RevokeAllAsync(userId, null, ct);
        await notifier.DisconnectUserAsync(userId);
        logger.LogWarning("Cuenta {UserId} deshabilitada o ausente en Keycloak: sesiones revocadas.", userId);
        return true;
    }

    private async Task<Dictionary<string, IdpUser>> ListAllAsync(CancellationToken ct)
    {
        var all = new Dictionary<string, IdpUser>(StringComparer.Ordinal);
        for (var page = 0; page < MaxPages; page++)
        {
            var batch = await idp.ListUsersAsync(page * PageSize, PageSize, ct);
            foreach (var user in batch) all[user.Id] = user;
            if (batch.Count < PageSize) return all;
        }
        // Un listado que no termina nunca es un fallo, no una lista completa.
        throw new IdpAdminException("El listado de usuarios de Keycloak no terminó.");
    }
}
