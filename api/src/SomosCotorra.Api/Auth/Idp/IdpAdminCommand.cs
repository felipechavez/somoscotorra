using System.Globalization;
using System.Text;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using SomosCotorra.Api.Data;

namespace SomosCotorra.Api.Auth.Idp;

/// <summary>
/// <c>idp-admin</c> (RF-27): <c>recovery</c> (plan 015, en <see cref="IdpRecoveryCommand"/>), <c>mfa-reset &lt;userId&gt;</c>, <c>revoke-all-sessions --yes</c> y
/// <c>local-password-reset &lt;userId&gt;</c> (red de seguridad de la vuelta atrás, decisión 21). Como son un proceso aparte no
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
        "     idp-admin revoke-all-sessions --yes\n" +
        "     idp-admin local-password-reset <userId>   (la contraseña nueva se lee de la entrada estándar; nunca por argumento)\n" +
        "     idp-admin recovery --apply|--check|--off";

    public static async Task<int> RunAsync(
        string[] args, IServiceProvider services, TextWriter output, CancellationToken ct,
        TextReader? input = null, bool? interactive = null)
    {
        if (args is ["recovery", .. var recovery])
            return await IdpRecoveryCommand.RunAsync(recovery, services, output, ct);

        if (args is ["local-password-reset", var rawLocalId])
        {
            if (!Guid.TryParse(rawLocalId, out var localId))
            {
                await output.WriteLineAsync("local-password-reset necesita el ID interno (GUID) del usuario.");
                await output.WriteLineAsync(Usage);
                return IdpCommandHost.Usage;
            }
            return await LocalPasswordResetAsync(services, localId, output, ct, input, interactive);
        }

        if (args is ["mfa-reset", var rawId] && Guid.TryParse(rawId, out var userId))
            return await MfaResetAsync(services, userId, output, ct);
        if (args is ["revoke-all-sessions"] or ["revoke-all-sessions", "--yes"])
            return await RevokeAllAsync(services, confirmed: args.Length == 2, output, ct);

        await output.WriteLineAsync(args.Length > 0 && args[0] == "mfa-reset" ? "mfa-reset necesita el ID interno (GUID) del usuario." :
            args.Length > 0 && args[0] == "local-password-reset" ? "local-password-reset necesita solo el ID interno (GUID); la contraseña no se acepta por argumento." : "Orden no reconocida.");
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

    // ---- local-password-reset -------------------------------------------------------------------------------------------

    private const string PolicyRejected =
        "La contraseña no cumple los requisitos (mínimo 10 caracteres, máximo 128, con mayúscula, minúscula, número y símbolo). No se ha cambiado nada.";

    /// <summary>
    /// Fija una contraseña local nueva (red de seguridad de la vuelta atrás a <c>local</c>). No toca Keycloak ni necesita su
    /// configuración. La contraseña llega solo por la entrada estándar y nunca se escribe en la salida ni en los logs.
    /// </summary>
    private static async Task<int> LocalPasswordResetAsync(
        IServiceProvider services, Guid userId, TextWriter output, CancellationToken ct, TextReader? input, bool? interactive)
    {
        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<SomosCotorraDbContext>();
        var users = scope.ServiceProvider.GetRequiredService<UserManager<User>>();

        var state = await db.Users.AsNoTracking().Where(u => u.Id == userId && u.DeletedAt == null)
            .Select(u => new { u.IdpDisabledAt }).FirstOrDefaultAsync(ct);
        if (state is null)
        {
            await output.WriteLineAsync($"El usuario {userId} no existe o está borrado.");
            return IdpCommandHost.Attention;
        }

        var password = await ReadPasswordAsync(output, input, interactive ?? !Console.IsInputRedirected, ct);
        if (password is null) return IdpCommandHost.Usage;
        if (!await MeetsPolicyAsync(users, password))
        {
            await output.WriteLineAsync(PolicyRejected);
            return IdpCommandHost.Usage;
        }

        // El mismo hasher que el login local. Las columnas se escriben con una sentencia: no depende de un stamp leído antes.
        var hash = users.PasswordHasher.HashPassword(new User(), password);
        var changed = await db.Users.Where(u => u.Id == userId && u.DeletedAt == null).ExecuteUpdateAsync(s => s
            .SetProperty(u => u.PasswordHash, hash)
            .SetProperty(u => u.AccessFailedCount, 0)
            .SetProperty(u => u.LockoutEnd, (DateTimeOffset?)null), ct);
        if (changed == 0)
        {
            await output.WriteLineAsync($"El usuario {userId} no existe o está borrado.");
            return IdpCommandHost.Attention;
        }

        // Mismo orden seguro que mfa-reset: refresh, stamp y una última revocación.
        var revoked = await RevokeRefreshAsync(db, [userId], ct);
        await RotateStampsAsync(db, [userId], ct);
        revoked += await RevokeRefreshAsync(db, [userId], ct);

        await output.WriteLineAsync($"Usuario {userId}: contraseña local restablecida y sesiones de la API cerradas ({revoked} refresh). Sus conexiones abiertas caen en la siguiente reconciliación de stamps o con el reinicio de la API.");
        if (state.IdpDisabledAt is not null)
            await output.WriteLineAsync("Aviso: la cuenta sigue deshabilitada por una baja decidida en Keycloak y no podrá entrar hasta que se rehabilite allí.");
        return IdpCommandHost.Ok;
    }

    private static async Task<bool> MeetsPolicyAsync(UserManager<User> users, string password)
    {
        if (password.Length is 0 or > IdentitySetup.MaxPasswordLength) return false;
        var probe = new User();
        foreach (var validator in users.PasswordValidators)
            if (!(await validator.ValidateAsync(users, probe, password)).Succeeded) return false;
        return true;
    }

    /// <summary>
    /// Lee la contraseña de la entrada estándar. Con terminal interactiva la pide dos veces y sin eco; con la entrada
    /// redirigida lee una sola línea. Solo se recorta el salto de línea final. Devuelve <c>null</c> (tras avisar) si no hay
    /// contraseña o las dos no coinciden.
    /// </summary>
    internal static async Task<string?> ReadPasswordAsync(TextWriter output, TextReader? input, bool interactive, CancellationToken ct)
    {
        string? first, second = null;
        if (interactive)
        {
            first = await ReadLineAsync(output, "Contraseña nueva: ", input, ct);
            if (first is not null) second = await ReadLineAsync(output, "Repite la contraseña: ", input, ct);
        }
        else
        {
            first = await (input ?? Console.In).ReadLineAsync(ct);
        }

        if (first is null || (interactive && second is null))
        {
            await output.WriteLineAsync("No se recibió ninguna contraseña por la entrada estándar. No se ha cambiado nada.");
            return null;
        }
        if (interactive && !string.Equals(first, second, StringComparison.Ordinal))
        {
            await output.WriteLineAsync("Las dos contraseñas no coinciden. No se ha cambiado nada.");
            return null;
        }
        return first;
    }

    private static async Task<string?> ReadLineAsync(TextWriter output, string prompt, TextReader? injected, CancellationToken ct)
    {
        await output.WriteAsync(prompt);
        await output.FlushAsync(ct);
        if (injected is not null) return await injected.ReadLineAsync(ct); // pruebas: sin consola real
        var line = new StringBuilder();
        while (true)
        {
            var key = Console.ReadKey(intercept: true); // sin eco
            if (key.Key == ConsoleKey.Enter) break;
            if (key.Key == ConsoleKey.Backspace) { if (line.Length > 0) line.Length--; }
            else if (key.KeyChar != '\0') line.Append(key.KeyChar);
        }
        await output.WriteLineAsync();
        return line.ToString();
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
