using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using SomosCotorra.Api.Auth.Oidc;
using SomosCotorra.Api.Data;
using SomosCotorra.Api.Realtime;

namespace SomosCotorra.Api.Auth.Idp;

/// <summary>
/// Detecta un cambio de contraseña hecho en Keycloak fuera de «Cambiar contraseña» y cierra las sesiones de la app (RF-06).
/// La señal es el <c>createdDate</c> de la credencial de contraseña, comparado con <see cref="User.IdpPasswordChangedAt"/>.
/// La usan la reconciliación y el callback OIDC, a la vez si coinciden: el cambio se reclama con un UPDATE condicional dentro de
/// la transacción que rota el sello y revoca los refresh, así que solo uno cierra y quien llega después espera y no hace nada.
/// Cada llamada usa su propio ámbito, para no arrastrar entidades rastreadas de quien llama. Los logs solo llevan IDs.
/// </summary>
public sealed class IdpPasswordChanges(
    IServiceScopeFactory scopes, IIdpAdminClient idp, RealtimeNotifier notifier, ILogger<IdpPasswordChanges> logger)
{
    /// <summary>Fecha de la credencial de contraseña en Keycloak, o null si no tiene. Lanza si Keycloak falla.</summary>
    public async Task<DateTimeOffset?> ReadAsync(string idpUserId, CancellationToken ct) =>
        (await idp.ListCredentialsAsync(idpUserId, ct)).Where(c => c.Type == "password").Max(c => c.CreatedAt);

    /// <summary>
    /// Guarda la fecha sin cerrar nada: no había ninguna (primera vez) o la sesión que se conserva es la que hizo el cambio.
    /// Nunca la retrasa.
    /// </summary>
    public async Task RememberAsync(Guid userId, DateTimeOffset changedAt, CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<SomosCotorraDbContext>();
        await db.Users.Where(u => u.Id == userId && (u.IdpPasswordChangedAt == null || u.IdpPasswordChangedAt < changedAt))
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.IdpPasswordChangedAt, (DateTimeOffset?)changedAt), ct);
    }

    /// <summary>
    /// Compara con la fecha guardada. Sin fecha guardada, solo la anota; si es posterior, rota el sello, revoca los refresh,
    /// cierra las sesiones de Keycloak (salvo <paramref name="keepSessionId"/> y las iniciadas desde el cambio), desconecta
    /// SignalR y guarda la fecha. True si cerró. Si no se puede rotar el sello no se guarda nada y se reintenta más tarde.
    /// </summary>
    public async Task<bool> ApplyAsync(
        Guid userId, string idpUserId, DateTimeOffset changedAt, string? keepSessionId, CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        var sp = scope.ServiceProvider;
        var db = sp.GetRequiredService<SomosCotorraDbContext>();
        var current = await db.Users.AsNoTracking().Where(u => u.Id == userId && u.DeletedAt == null && u.IdpDisabledAt == null)
            .Select(u => new { u.IdpPasswordChangedAt }).FirstOrDefaultAsync(ct);
        if (current is null) return false;
        if (current.IdpPasswordChangedAt is null)
        {
            await RememberAsync(userId, changedAt, ct);
            return false;
        }
        if (changedAt <= current.IdpPasswordChangedAt) return false;

        await using (var tx = await db.Database.BeginTransactionAsync(ct))
        {
            // El UPDATE bloquea la fila hasta el commit: otra llamada espera aquí y, al ver la fecha ya guardada, no repite.
            var claimed = await db.Users.Where(u => u.Id == userId && u.IdpPasswordChangedAt < changedAt)
                .ExecuteUpdateAsync(s => s.SetProperty(u => u.IdpPasswordChangedAt, (DateTimeOffset?)changedAt), ct);
            if (claimed == 0) return false;

            var users = sp.GetRequiredService<UserManager<User>>();
            var user = await users.FindByIdAsync(userId.ToString());
            if (user is null) return false;
            var stamp = await users.UpdateSecurityStampAsync(user);
            if (!stamp.Succeeded)
            {
                // Al salir sin commit la fecha no queda guardada.
                logger.LogWarning("No se pudo rotar el sello de seguridad del usuario {UserId} ({Error}); el cambio de contraseña se reintentará.",
                    userId, stamp.Errors.FirstOrDefault()?.Code ?? "desconocido");
                return false;
            }
            await sp.GetRequiredService<TokenService>().RevokeAllAsync(userId, null, ct);
            await tx.CommitAsync(ct);
        }

        await notifier.DisconnectUserAsync(userId);
        var keep = new HashSet<string>(StringComparer.Ordinal);
        if (keepSessionId is not null) keep.Add(keepSessionId);
        await OidcCallback.CloseOtherIdpSessionsAsync(idp, userId, idpUserId, keep, logger, ct, keepStartedFrom: changedAt);
        logger.LogWarning("Contraseña del usuario {UserId} cambiada en Keycloak: sesiones revocadas.", userId);
        return true;
    }
}
