using System.Globalization;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Data;

namespace SomosCotorra.Api.Auth.Idp;

/// <summary>
/// <c>idp-migrate</c> (RF-16): copia los usuarios activos de la base de la API a Keycloak conservando el ID interno
/// (atributo <c>cotorra_user_id</c>) y la contraseña (el hash de Identity v3 se importa tal cual). Es idempotente. La salida solo
/// lleva totales e IDs internos, nunca correos, nombres ni hashes.
/// </summary>
public static class IdpMigrationCommand
{
    public const string Name = "idp-migrate";
    private const string Provider = "keycloak";

    // Motivos fijos de la lista «requiere alternativa» y de los huecos.
    public const string EmailRejected = "correo-rechazado";
    public const string NoEmail = "sin-correo";
    public const string UnusableImport = "credencial-invalida";
    public const string CreationRejected = "creacion-rechazada";
    private const string Unlinked = "sin-vinculo";
    private const string MissingInIdp = "no-existe-en-keycloak";
    private const string Disabled = "deshabilitado-en-keycloak";
    private const string NoLoginInIdp = "sin-contrasena-en-keycloak";
    private const string NoLocalHash = "sin-hash-local";
    private const string PasswordChanged = "contrasena-cambiada-en-keycloak";

    // Tras tantos fallos seguidos se asume que Keycloak no responde y se aborta, en lugar de esperar el tope de cada usuario.
    private const int MaxConsecutiveFailures = 5;
    private const int BatchSize = 200;

    // Margen entre la creación del usuario y la de su credencial importada, para el informe de huecos locales.
    private static readonly TimeSpan CredentialSlack = TimeSpan.FromMinutes(1);

    private sealed record Options(bool DryRun, bool Sync, bool Verify, bool ReportGaps, bool? Registration, DateTimeOffset? Since)
    {
        /// <summary>Cómo se obtiene la credencial de un hash. Las pruebas la sustituyen (por DI) para provocar la guarda.</summary>
        public Func<IdentityV3Hash, IdpImportedPassword> Credential { get; init; } = hash => hash.ToKeycloakCredential();
    }

    private sealed record LocalUser(Guid Id, string? Email, string DisplayName, string? PasswordHash, string? Sub);

    private sealed class Totals
    {
        public int Active, Created, Linked, AlreadyLinked, Synced;
        public readonly List<(Guid Id, string Reason)> NeedsAlternative = [];
        public readonly List<Guid> Conflicts = [];
        public readonly List<Guid> Failed = [];
        // Creados en Keycloak cuyo vínculo no se pudo guardar: (ID local, ID de Keycloak). Reejecutar los vincula.
        public readonly List<(Guid Id, string Sub)> Unlinked = [];
        public bool DbFailed;
        public string DbFailureKind = string.Empty;
        public bool Aborted;
    }

    public static async Task<int> RunAsync(string[] args, IServiceProvider services, TextWriter output, CancellationToken ct)
    {
        if (!TryParse(args, out var options, out var error))
        {
            await output.WriteLineAsync(error);
            await output.WriteLineAsync(Usage);
            return IdpCommandHost.Usage;
        }
        var auth = services.GetRequiredService<IOptions<AuthOptions>>().Value;
        if (options.Sync && auth.Mode == AuthMode.Oidc)
        {
            await output.WriteLineAsync("--sync no se puede usar con Auth:Mode=oidc: Keycloak ya es la fuente de verdad y se perderían los cambios hechos allí.");
            return IdpCommandHost.Usage;
        }
        if (!IdpCommandHost.CheckIdpConfig(services, output)) return IdpCommandHost.Failure;

        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<SomosCotorraDbContext>();
        var idp = scope.ServiceProvider.GetRequiredService<IIdpAdminClient>();

        if (options.Registration is { } registration) return await RegistrationAsync(idp, registration, options.DryRun, output, ct);
        if (options.Verify) return await VerifyAsync(db, idp, output, ct);
        if (options.ReportGaps) return await ReportLocalGapsAsync(db, idp, options.Since, output, ct);
        var factory = scope.ServiceProvider.GetService<Func<IdentityV3Hash, IdpImportedPassword>>();
        if (factory is not null) options = options with { Credential = factory };
        return await MigrateAsync(db, idp, options, output, ct);
    }

    public const string Usage =
        "Uso: idp-migrate [--dry-run] [--sync]\n" +
        "     idp-migrate --verify\n" +
        "     idp-migrate --registration on|off [--dry-run]\n" +
        "     idp-migrate --report-local-gaps [--since <fecha ISO 8601>]";

    private static bool TryParse(string[] args, out Options options, out string error)
    {
        options = new Options(false, false, false, false, null, null);
        error = string.Empty;
        bool dryRun = false, sync = false, verify = false, gaps = false;
        bool? registration = null;
        DateTimeOffset? since = null;
        for (var i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--dry-run": dryRun = true; break;
                case "--sync": sync = true; break;
                case "--verify": verify = true; break;
                case "--report-local-gaps": gaps = true; break;
                case "--registration":
                    if (i + 1 >= args.Length || args[i + 1] is not ("on" or "off")) { error = "--registration necesita on u off."; return false; }
                    registration = args[++i] == "on";
                    break;
                case "--since":
                    if (i + 1 >= args.Length
                        || !DateTimeOffset.TryParse(args[++i], CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var parsed))
                    { error = "--since necesita una fecha ISO 8601."; return false; }
                    since = parsed;
                    break;
                default:
                    error = "Argumento no reconocido.";
                    return false;
            }
        }
        var actions = (verify ? 1 : 0) + (gaps ? 1 : 0) + (registration is not null ? 1 : 0);
        if (actions > 1) { error = "--verify, --report-local-gaps y --registration no se combinan."; return false; }
        if (actions == 1 && sync) { error = "--sync solo vale al migrar."; return false; }
        if (dryRun && (verify || gaps)) { error = "--dry-run solo vale al migrar o con --registration: --verify y --report-local-gaps ya no escriben nada."; return false; }
        if (since is not null && !gaps) { error = "--since solo vale con --report-local-gaps."; return false; }
        options = new Options(dryRun, sync, verify, gaps, registration, since);
        return true;
    }

    // ---- --registration -------------------------------------------------------------------------------------------------

    private static async Task<int> RegistrationAsync(IIdpAdminClient idp, bool allowed, bool dryRun, TextWriter output, CancellationToken ct)
    {
        var word = allowed ? "activar" : "desactivar";
        if (dryRun)
        {
            await output.WriteLineAsync($"Simulación: se pediría {word} el registro del realm. No se ha escrito nada.");
            return IdpCommandHost.Ok;
        }
        try
        {
            await idp.SetRegistrationAllowedAsync(allowed, ct);
        }
        catch (IdpAdminException ex)
        {
            await output.WriteLineAsync($"No se pudo {word} el registro (Keycloak respondió {ex.Status?.ToString(CultureInfo.InvariantCulture) ?? "sin respuesta"}).");
            if (ex.Status == 403)
                await output.WriteLineAsync("La cuenta de servicio no tiene permiso sobre el realm (manage-realm). Cámbialo a mano en la consola de administración.");
            return IdpCommandHost.Failure;
        }
        await output.WriteLineAsync(allowed ? "Registro del realm activado." : "Registro del realm desactivado.");
        return IdpCommandHost.Ok;
    }

    // ---- migración ------------------------------------------------------------------------------------------------------

    private static async Task<List<Guid>> ActiveIdsAsync(SomosCotorraDbContext db, CancellationToken ct) =>
        await db.Users.AsNoTracking().Where(u => u.DeletedAt == null).OrderBy(u => u.CreatedAt).ThenBy(u => u.Id).Select(u => u.Id).ToListAsync(ct);

    private static async Task<List<LocalUser>> LoadAsync(SomosCotorraDbContext db, List<Guid> ids, CancellationToken ct)
    {
        var users = await db.Users.AsNoTracking().Where(u => ids.Contains(u.Id))
            .Select(u => new { u.Id, u.Email, u.DisplayName, u.PasswordHash }).ToListAsync(ct);
        var links = await db.UserLogins.AsNoTracking().Where(l => l.LoginProvider == Provider && ids.Contains(l.UserId))
            .Select(l => new { l.UserId, l.ProviderKey }).ToListAsync(ct);
        var byUser = links.GroupBy(l => l.UserId).ToDictionary(g => g.Key, g => g.First().ProviderKey);
        return [.. ids.Select(id => users.FirstOrDefault(u => u.Id == id)).Where(u => u is not null)
            .Select(u => new LocalUser(u!.Id, u.Email, u.DisplayName, u.PasswordHash, byUser.GetValueOrDefault(u.Id)))];
    }

    private static async Task<int> MigrateAsync(
        SomosCotorraDbContext db, IIdpAdminClient idp, Options options, TextWriter output, CancellationToken ct)
    {
        var totals = new Totals();
        var ids = await ActiveIdsAsync(db, ct);
        totals.Active = ids.Count;
        var consecutive = 0;

        foreach (var chunk in ids.Chunk(BatchSize))
        {
            foreach (var user in await LoadAsync(db, [.. chunk], ct))
            {
                try
                {
                    await MigrateOneAsync(db, idp, user, options, totals, ct);
                    consecutive = 0;
                }
                catch (IdpAdminException)
                {
                    totals.Failed.Add(user.Id);
                    if (++consecutive >= MaxConsecutiveFailures) { totals.Aborted = true; break; }
                }
                catch (Exception ex) when (ex is not OperationCanceledException and not IdpAdminException)
                {
                    // La base de datos falló (al vincular o al leer): se para con los totales hasta aquí. Sin mensaje de la excepción.
                    totals.DbFailed = true;
                    totals.DbFailureKind = ex.GetType().Name;
                    totals.Failed.Add(user.Id);
                    break;
                }
            }
            if (totals.Aborted || totals.DbFailed) break;
        }

        await output.WriteLineAsync(options.DryRun
            ? "Simulación (--dry-run): no se ha escrito nada en Keycloak ni en la base de datos."
            : options.Sync ? "Migración con --sync." : "Migración.");
        await output.WriteLineAsync($"Usuarios activos: {totals.Active}");
        await output.WriteLineAsync($"{(options.DryRun ? "Se crearían" : "Creados")}: {totals.Created}");
        await output.WriteLineAsync($"{(options.DryRun ? "Se vincularían" : "Vinculados")} (ya existían en Keycloak): {totals.Linked}");
        await output.WriteLineAsync($"Ya vinculados: {totals.AlreadyLinked}");
        if (options.Sync) await output.WriteLineAsync($"{(options.DryRun ? "Se sincronizarían" : "Sincronizados")}: {totals.Synced}");
        await output.WriteLineAsync($"Conflictos: {totals.Conflicts.Count}");
        await output.WriteLineAsync($"Requieren alternativa: {totals.NeedsAlternative.Count}");
        await output.WriteLineAsync($"Fallos: {totals.Failed.Count}");
        if (totals.Aborted) await output.WriteLineAsync("Abortado: Keycloak no responde.");
        if (totals.DbFailed)
            await output.WriteLineAsync($"Abortado: falló la base de datos ({totals.DbFailureKind}). Los usuarios creados en Keycloak sin vincular se vinculan al reejecutar el comando.");
        await WriteIds(output, "Creados en Keycloak sin vincular (ID local: ID de Keycloak)", totals.Unlinked.Select(u => $"{u.Id}: {u.Sub}"));
        await WriteIds(output, "Requieren alternativa (ID: motivo)", totals.NeedsAlternative.Select(n => $"{n.Id}: {n.Reason}"));
        await WriteIds(output, "Conflictos (correo ya usado en Keycloak por otra cuenta; ID)", totals.Conflicts.Select(c => c.ToString()));
        await WriteIds(output, "Fallos (ID)", totals.Failed.Select(f => f.ToString()));

        var failed = totals.Failed.Count > 0 || totals.Aborted || totals.DbFailed;
        return failed ? IdpCommandHost.Failure
            : totals.Conflicts.Count + totals.NeedsAlternative.Count > 0 ? IdpCommandHost.Attention : IdpCommandHost.Ok;
    }

    private static async Task WriteIds(TextWriter output, string title, IEnumerable<string> lines)
    {
        var list = lines.ToList();
        if (list.Count == 0) return;
        await output.WriteLineAsync($"{title}:");
        foreach (var line in list) await output.WriteLineAsync($"  {line}");
    }

    private static async Task MigrateOneAsync(
        SomosCotorraDbContext db, IIdpAdminClient idp, LocalUser user, Options options, Totals totals, CancellationToken ct)
    {
        var localId = user.Id.ToString();

        if (user.Sub is not null)
        {
            totals.AlreadyLinked++;
            if (!options.Sync) return;
            // --sync: lo local manda. Sin hash local no hay credencial que enviar (cuenta nacida en Keycloak); un hash que no
            // se puede analizar sí requiere atención, pero el correo y el nombre se sincronizan igualmente.
            if (!HasEmail(user, totals)) return;
            IdpImportedPassword? password = null;
            if (user.PasswordHash is not null)
            {
                if (IdentityV3Hash.TryParse(user.PasswordHash, out var parsed, out var reason))
                {
                    password = options.Credential(parsed!);
                    if (!password.IsValid()) { password = null; totals.NeedsAlternative.Add((user.Id, UnusableImport)); }
                }
                else totals.NeedsAlternative.Add((user.Id, reason));
            }
            if (!options.DryRun) await idp.SyncMigratedUserAsync(user.Sub, user.Email!, user.DisplayName, localId, password, ct);
            totals.Synced++;
            return;
        }

        // 1. ¿Ya existe en Keycloak con su ID interno? Solo falta el vínculo.
        var byAttribute = await idp.FindByAttributeAsync("cotorra_user_id", localId, ct);
        if (byAttribute is not null)
        {
            if (await LinkedToAnotherAsync(db, byAttribute.Id, user.Id, ct)) { totals.Conflicts.Add(user.Id); return; }
            if (!options.DryRun) await LinkAsync(db, user.Id, byAttribute.Id, ct);
            totals.Linked++;
            return;
        }

        // 2. Hay que crearlo: necesita un hash utilizable y un correo que Keycloak acepte.
        if (!IdentityV3Hash.TryParse(user.PasswordHash, out var hash, out var hashReason))
        {
            totals.NeedsAlternative.Add((user.Id, hashReason));
            return;
        }
        var credential = options.Credential(hash!);
        if (!credential.IsValid()) { totals.NeedsAlternative.Add((user.Id, UnusableImport)); return; }
        if (string.IsNullOrWhiteSpace(user.Email)) { totals.NeedsAlternative.Add((user.Id, NoEmail)); return; }
        if (!KeycloakEmailRules.IsAcceptable(user.Email)) { totals.NeedsAlternative.Add((user.Id, EmailRejected)); return; }

        // 3. Alguien con ese correo y sin el atributo no es necesariamente la misma persona: nunca se vincula por correo.
        var byEmail = await idp.FindByEmailAsync(user.Email, ct);
        if (byEmail is not null) { totals.Conflicts.Add(user.Id); return; }

        if (options.DryRun) { totals.Created++; return; }
        string sub;
        try
        {
            sub = await idp.CreateMigratedUserAsync(user.Email, user.DisplayName, localId, credential, ct);
        }
        catch (IdpAdminException ex) when (ex.Status == 400)
        {
            // Solo el correo es «correo-rechazado»; cualquier otro 400 (credencial, atributos…) lleva otro motivo.
            totals.NeedsAlternative.Add((user.Id, ex.Field is "email" or "username" ? EmailRejected : CreationRejected));
            return;
        }
        catch (IdpAdminException ex) when (ex.Status == 409)
        {
            totals.Conflicts.Add(user.Id);
            return;
        }
        try
        {
            await LinkAsync(db, user.Id, sub, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            totals.Unlinked.Add((user.Id, sub));
            throw;
        }
        totals.Created++;
    }

    private static bool HasEmail(LocalUser user, Totals totals)
    {
        if (!string.IsNullOrWhiteSpace(user.Email) && KeycloakEmailRules.IsAcceptable(user.Email)) return true;
        totals.NeedsAlternative.Add((user.Id, string.IsNullOrWhiteSpace(user.Email) ? NoEmail : EmailRejected));
        return false;
    }

    private static Task<bool> LinkedToAnotherAsync(SomosCotorraDbContext db, string sub, Guid userId, CancellationToken ct) =>
        db.UserLogins.AsNoTracking().AnyAsync(l => l.LoginProvider == Provider && l.ProviderKey == sub && l.UserId != userId, ct);

    /// <summary>Añade el vínculo. Si otra ejecución lo creó entre tanto, queda como está (idempotente).</summary>
    private static async Task LinkAsync(SomosCotorraDbContext db, Guid userId, string sub, CancellationToken ct)
    {
        db.UserLogins.Add(new IdentityUserLogin<Guid> { LoginProvider = Provider, ProviderKey = sub, ProviderDisplayName = Provider, UserId = userId });
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException)
        {
            db.ChangeTracker.Clear();
            if (!await db.UserLogins.AsNoTracking().AnyAsync(l => l.LoginProvider == Provider && l.ProviderKey == sub && l.UserId == userId, ct)) throw;
        }
        db.ChangeTracker.Clear();
    }

    // ---- --verify -------------------------------------------------------------------------------------------------------

    private static async Task<int> VerifyAsync(SomosCotorraDbContext db, IIdpAdminClient idp, TextWriter output, CancellationToken ct)
    {
        var gaps = new List<(Guid Id, string Reason)>();
        var failures = new List<Guid>();
        var withMfa = 0;
        var withoutMfa = new List<Guid>();
        var ids = await ActiveIdsAsync(db, ct);
        var consecutive = 0;
        var aborted = false;

        foreach (var chunk in ids.Chunk(BatchSize))
        {
            foreach (var user in await LoadAsync(db, [.. chunk], ct))
            {
                if (user.Sub is null)
                {
                    // Sin vínculo no hay nada en Keycloak: si además el hash no sirve, el usuario sigue en «requiere alternativa».
                    gaps.Add((user.Id, IdentityV3Hash.TryParse(user.PasswordHash, out _, out var reason) ? Unlinked : $"{Unlinked}/{reason}"));
                    continue;
                }
                try
                {
                    var idpUser = await idp.GetUserAsync(user.Sub, ct);
                    if (idpUser is null) { gaps.Add((user.Id, MissingInIdp)); consecutive = 0; continue; }
                    if (!idpUser.Enabled) gaps.Add((user.Id, Disabled));
                    var credentials = await idp.ListCredentialsAsync(user.Sub, ct);
                    if (!credentials.Any(c => c.Type == "password")) gaps.Add((user.Id, NoLoginInIdp));
                    if (credentials.Any(c => IdpCredentialTypes.IsSecondFactor(c.Type))) withMfa++;
                    else withoutMfa.Add(user.Id);
                    consecutive = 0;
                }
                catch (IdpAdminException)
                {
                    failures.Add(user.Id);
                    if (++consecutive >= MaxConsecutiveFailures) { aborted = true; break; }
                }
            }
            if (aborted) break;
        }

        await output.WriteLineAsync("Verificación (--verify).");
        await output.WriteLineAsync($"Usuarios activos: {ids.Count}");
        await output.WriteLineAsync($"Huecos: {gaps.Count}");
        await output.WriteLineAsync($"Fallos al consultar Keycloak: {failures.Count}");
        if (aborted) await output.WriteLineAsync("Abortado: Keycloak no responde.");
        await output.WriteLineAsync($"Con segundo factor: {withMfa}; sin segundo factor: {withoutMfa.Count} (las cuentas migradas lo dan de alta en su primera entrada; no cuenta como hueco).");
        await WriteIds(output, "Huecos (ID: motivo)", gaps.Select(g => $"{g.Id}: {g.Reason}"));
        await WriteIds(output, "Fallos (ID)", failures.Select(f => f.ToString()));
        await WriteIds(output, "Sin segundo factor (ID)", withoutMfa.Select(w => w.ToString()));

        return failures.Count > 0 || aborted ? IdpCommandHost.Failure : gaps.Count > 0 ? IdpCommandHost.Attention : IdpCommandHost.Ok;
    }

    // ---- --report-local-gaps --------------------------------------------------------------------------------------------

    /// <summary>
    /// Usuarios que la base local no puede atender si se vuelve a <c>local</c> (reversión): los vinculados sin hash local (nacidos
    /// en Keycloak) y los que cambiaron su contraseña en Keycloak después del corte. Para lo segundo se compara la fecha de
    /// creación de la credencial de contraseña con <paramref name="since"/> o, si no se da, con la del propio usuario de Keycloak
    /// (la contraseña importada nace con él; el rehash a Argon2 no cambia <c>createdDate</c>).
    /// </summary>
    private static async Task<int> ReportLocalGapsAsync(
        SomosCotorraDbContext db, IIdpAdminClient idp, DateTimeOffset? since, TextWriter output, CancellationToken ct)
    {
        var gaps = new List<(Guid Id, string Reason)>();
        var failures = new List<Guid>();
        var ids = await ActiveIdsAsync(db, ct);
        var consecutive = 0;
        var aborted = false;

        foreach (var chunk in ids.Chunk(BatchSize))
        {
            foreach (var user in await LoadAsync(db, [.. chunk], ct))
            {
                if (user.Sub is null) continue;
                if (string.IsNullOrEmpty(user.PasswordHash)) { gaps.Add((user.Id, NoLocalHash)); continue; }
                try
                {
                    var idpUser = await idp.GetUserAsync(user.Sub, ct);
                    var password = (await idp.ListCredentialsAsync(user.Sub, ct)).FirstOrDefault(c => c.Type == "password");
                    consecutive = 0;
                    if (idpUser is null || password?.CreatedAt is not { } created) continue;
                    var reference = since ?? (idpUser.CreatedAt is { } at ? at + CredentialSlack : (DateTimeOffset?)null);
                    if (reference is { } limit && created > limit) gaps.Add((user.Id, PasswordChanged));
                }
                catch (IdpAdminException)
                {
                    failures.Add(user.Id);
                    if (++consecutive >= MaxConsecutiveFailures) { aborted = true; break; }
                }
            }
            if (aborted) break;
        }

        await output.WriteLineAsync("Huecos locales (--report-local-gaps): cuentas que la base local no puede atender si se vuelve al modo local.");
        await output.WriteLineAsync($"Usuarios activos: {ids.Count}");
        await output.WriteLineAsync($"Huecos: {gaps.Count}");
        await output.WriteLineAsync($"Fallos al consultar Keycloak: {failures.Count}");
        if (aborted) await output.WriteLineAsync("Abortado: Keycloak no responde.");
        await WriteIds(output, "Huecos (ID: motivo)", gaps.Select(g => $"{g.Id}: {g.Reason}"));
        await WriteIds(output, "Fallos (ID)", failures.Select(f => f.ToString()));
        return failures.Count > 0 || aborted ? IdpCommandHost.Failure : gaps.Count > 0 ? IdpCommandHost.Attention : IdpCommandHost.Ok;
    }
}

/// <summary>Tipos de credencial de Keycloak que cuentan como segundo factor.</summary>
public static class IdpCredentialTypes
{
    public const string Totp = "otp";
    public const string WebAuthn = "webauthn";
    public const string Passkey = "webauthn-passwordless";
    public const string RecoveryCodes = "recovery-authn-codes";

    /// <summary>TOTP o passkey. Los códigos de recuperación no valen solos como segundo factor.</summary>
    public static bool IsSecondFactor(string type) => type is Totp or WebAuthn or Passkey;

    /// <summary>Todo lo que borra <c>idp-admin mfa-reset</c>.</summary>
    public static bool IsResettable(string type) => IsSecondFactor(type) || type == RecoveryCodes;
}
