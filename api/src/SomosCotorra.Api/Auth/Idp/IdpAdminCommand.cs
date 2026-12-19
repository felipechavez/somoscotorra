using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using SomosCotorra.Api.Data;

namespace SomosCotorra.Api.Auth.Idp;

/// <summary>
/// <c>idp-admin</c> (RF-27): <c>mfa-reset &lt;userId&gt;</c> y <c>revoke-all-sessions --yes</c>. Como son un proceso aparte no
/// pueden cerrar las conexiones de SignalR: caen en la siguiente reconciliación de stamps o con el reinicio de la API. Las
/// salidas solo llevan IDs internos y totales.
/// </summary>
public static class IdpAdminCommand
{
    public const string Name = "idp-admin";
    private const string Provider = "keycloak";
    private const int BatchSize = 200;

    public const string Usage =
        "Uso: idp-admin mfa-reset <userId>\n" +
        "     idp-admin revoke-all-sessions --yes";

    public static async Task<int> RunAsync(string[] args, IServiceProvider services, TextWriter output, CancellationToken ct)
    {
        if (args is ["mfa-reset", var rawId] && Guid.TryParse(rawId, out var userId))
            return await MfaResetAsync(services, userId, output, ct);
        if (args is ["revoke-all-sessions"] or ["revoke-all-sessions", "--yes"])
            return await RevokeAllAsync(services, confirmed: args.Length == 2, output, ct);

        await output.WriteLineAsync(args.Length > 0 && args[0] == "mfa-reset" ? "mfa-reset necesita el ID interno (GUID) del usuario." : "Orden no reconocida.");
        await output.WriteLineAsync(Usage);
        return IdpCommandHost.Usage;
    }

    // ---- mfa-reset ------------------------------------------------------------------------------------------------------

    private static async Task<int> MfaResetAsync(IServiceProvider services, Guid userId, TextWriter output, CancellationToken ct)
    {
        if (!IdpCommandHost.CheckIdpConfig(services, output)) return IdpCommandHost.Failure;
        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<SomosCotorraDbContext>();
        var idp = scope.ServiceProvider.GetRequiredService<IIdpAdminClient>();

        var exists = await db.Users.AsNoTracking().AnyAsync(u => u.Id == userId && u.DeletedAt == null, ct);
        var sub = exists
            ? await db.UserLogins.AsNoTracking().Where(l => l.UserId == userId && l.LoginProvider == Provider)
                .Select(l => l.ProviderKey).FirstOrDefaultAsync(ct)
            : null;
        if (sub is null)
        {
            await output.WriteLineAsync($"El usuario {userId} no existe, está borrado o no tiene vínculo con Keycloak.");
            return IdpCommandHost.Attention;
        }

        // 1. Borrar los segundos factores. Si esto falla no se toca nada más: el administrador puede repetir la orden.
        int totp = 0, passkeys = 0, codes = 0;
        try
        {
            foreach (var credential in await idp.ListCredentialsAsync(sub, ct))
            {
                if (!IdpCredentialTypes.IsResettable(credential.Type)) continue;
                await idp.DeleteCredentialAsync(sub, credential.Id, ct);
                switch (credential.Type)
                {
                    case IdpCredentialTypes.Totp: totp++; break;
                    case IdpCredentialTypes.RecoveryCodes: codes++; break;
                    default: passkeys++; break;
                }
            }
        }
        catch (IdpAdminException)
        {
            await output.WriteLineAsync($"No se pudieron borrar los segundos factores del usuario {userId}: Keycloak no respondió. Repite la orden.");
            return IdpCommandHost.Failure;
        }

        // 2. Invalidar lo local. Primero los refresh y después el stamp: un refresh en vuelo no puede emitir un JWT con el stamp
        // nuevo. Una segunda revocación recoge la familia que un refresh en vuelo hubiera creado entre medias.
        var revoked = await RevokeRefreshAsync(db, [userId], ct);
        await RotateStampsAsync(db, [userId], ct);
        revoked += await RevokeRefreshAsync(db, [userId], ct);

        // 3. Cerrar sus sesiones en Keycloak: con una sesión de SSO viva (acr 2) no se le pediría dar de alta el segundo factor.
        var closed = true;
        try
        {
            await idp.LogoutUserAsync(sub, ct);
        }
        catch (IdpAdminException)
        {
            closed = false;
        }

        await output.WriteLineAsync($"Usuario {userId}: segundos factores borrados (TOTP {totp}, passkeys {passkeys}, códigos de recuperación {codes}); sesiones de la API revocadas ({revoked} refresh).");
        if (!closed)
        {
            await output.WriteLineAsync($"Atención: no se pudieron cerrar las sesiones de Keycloak del usuario {userId}; ciérralas desde la consola de administración antes de que vuelva a entrar.");
            return IdpCommandHost.Attention;
        }
        await output.WriteLineAsync("En su siguiente entrada Keycloak le pedirá dar de alta un segundo factor. Sus conexiones abiertas caen en la siguiente reconciliación de stamps.");
        return IdpCommandHost.Ok;
    }

    // ---- revoke-all-sessions --------------------------------------------------------------------------------------------

    private static async Task<int> RevokeAllAsync(IServiceProvider services, bool confirmed, TextWriter output, CancellationToken ct)
    {
        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<SomosCotorraDbContext>();
        var ids = await db.Users.AsNoTracking().Where(u => u.DeletedAt == null).Select(u => u.Id).ToListAsync(ct);

        if (!confirmed)
        {
            await output.WriteLineAsync($"No se ha cambiado nada. Esta orden cerraría la sesión de {ids.Count} usuarios activos; repite con --yes para confirmarlo.");
            return IdpCommandHost.Usage;
        }

        var revoked = 0;
        foreach (var batch in ids.Chunk(BatchSize))
        {
            // Refresh primero, stamp después y una última revocación (ver mfa-reset).
            revoked += await RevokeRefreshAsync(db, batch, ct);
            await RotateStampsAsync(db, batch, ct);
            revoked += await RevokeRefreshAsync(db, batch, ct);
        }
        await output.WriteLineAsync($"Sesiones cerradas: {ids.Count} usuarios con el sello de seguridad rotado y {revoked} refresh tokens revocados.");
        await output.WriteLineAsync("Las conexiones del hub caen con el reinicio de la API o, si sigue en marcha, en la siguiente reconciliación de stamps.");
        return IdpCommandHost.Ok;
    }

    // ---- común ----------------------------------------------------------------------------------------------------------

    /// <summary>Un sello nuevo y distinto por usuario, en una sola sentencia (<c>gen_random_uuid</c> se evalúa por fila).</summary>
    private static async Task RotateStampsAsync(SomosCotorraDbContext db, Guid[] ids, CancellationToken ct) =>
        await db.Database.ExecuteSqlAsync(
            $"""
            UPDATE "AspNetUsers"
            SET "SecurityStamp" = replace(gen_random_uuid()::text, '-', ''), "ConcurrencyStamp" = gen_random_uuid()::text
            WHERE "Id" = ANY({ids}) AND "DeletedAt" IS NULL
            """, ct);

    private static async Task<int> RevokeRefreshAsync(SomosCotorraDbContext db, Guid[] ids, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        return await db.RefreshTokens.Where(t => ids.Contains(t.UserId) && t.RevokedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.RevokedAt, (DateTimeOffset?)now), ct);
    }
}
