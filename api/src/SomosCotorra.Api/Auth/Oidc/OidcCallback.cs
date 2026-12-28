using System.Globalization;
using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Auth.Idp;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Data;
using SomosCotorra.Api.Realtime;

namespace SomosCotorra.Api.Auth.Oidc;

/// <summary>
/// Lógica propia del callback OIDC (RF-08, RF-09, RF-25). El manejador ya validó estado, nonce, firma, <c>iss</c>, <c>aud</c>,
/// <c>exp</c> y PKCE. Aquí se decide qué sesión se abre, sin guardar ningún token de Keycloak: solo el <c>sid</c>.
/// Termina siempre con una redirección y <c>HandleResponse()</c>, de modo que no se inicia ninguna sesión de cookie del esquema.
/// </summary>
internal static class OidcCallback
{
    /// <summary>Nivel mínimo de autenticación (<c>acr</c>) que da la contraseña más el segundo factor.</summary>
    public const int RequiredAcrLevel = 2;

    // Keycloak fija auth_time al terminar el flujo, así que en un cambio de contraseña propio dista 0 o 1 s del createdDate
    // (medido en 26.8.2: 59 y 1 de 60). Si dista más, la contraseña la puso otra cosa y la fecha no se da por conocida.
    private const long OwnPasswordChangeSeconds = 2;

    // Margen entre el reloj de la API y el de Keycloak al comparar auth_time con el inicio del flujo.
    private static readonly TimeSpan AuthTimeSkew = TimeSpan.FromSeconds(5);

    public static async Task HandleAsync(TicketReceivedContext context)
    {
        var http = context.HttpContext;
        var destination = await ResolveAsync(context);
        http.Response.Redirect(destination);
        context.HandleResponse();
    }

    /// <summary>Parámetro con el que vuelve a la app quien intentaba reautenticar o cambiar una credencial y no lo logró.</summary>
    public const string ReauthFailedKey = "reauth";
    public const string ReauthFailedValue = "error";
    private const string DefaultReauthReturn = "/settings/account";

    /// <summary>
    /// A dónde ir cuando el flujo falla. Quien ya tiene sesión y pidió una reautenticación o una acción de cuenta vuelve a su
    /// <c>returnTo</c> (siempre pasado por <see cref="ReturnTo.Normalize"/>) con <c>?reauth=error</c>, un valor fijo; el resto va a
    /// <c>/login?error=…</c>. Un estado ilegible o ausente cae en el login.
    /// </summary>
    internal static string FailureDestination(IDictionary<string, string?>? items, string loginError = "oidc")
    {
        if (items is not null && Item(items, OidcEndpoints.PurposeKey) is OidcEndpoints.PurposeReauth or OidcEndpoints.PurposeCredentialChange or OidcEndpoints.PurposeMfaAction)
        {
            // Sin destino válido se vuelve a Mi cuenta: es la página que muestra el aviso y limpia el parámetro (la raíz no lo hace).
            var returnTo = ReturnTo.Normalize(Item(items, OidcEndpoints.ReturnToKey));
            return ReturnTo.WithQuery(returnTo == "/" ? DefaultReauthReturn : returnTo, ReauthFailedKey, ReauthFailedValue);
        }
        return $"/login?error={loginError}";
    }

    private static async Task<string> ResolveAsync(TicketReceivedContext context)
    {
        var http = context.HttpContext;
        var sp = http.RequestServices;
        var ct = http.RequestAborted;
        var logger = sp.GetRequiredService<ILoggerFactory>().CreateLogger("SomosCotorra.Api.Auth.Oidc");
        var db = sp.GetRequiredService<SomosCotorraDbContext>();
        var users = sp.GetRequiredService<UserManager<User>>();
        var tokens = sp.GetRequiredService<TokenService>();
        var time = sp.GetRequiredService<TimeProvider>();

        IDictionary<string, string?> items = context.Properties?.Items ?? new Dictionary<string, string?>();
        var purpose = Item(items, OidcEndpoints.PurposeKey) ?? OidcEndpoints.PurposeLogin;
        var returnTo = ReturnTo.Normalize(Item(items, OidcEndpoints.ReturnToKey));
        var failure = FailureDestination(items);
        var principal = context.Principal;
        var sub = principal?.FindFirstValue("sub");
        if (principal is null || string.IsNullOrEmpty(sub))
        {
            logger.LogInformation("Callback OIDC sin sub; se rechaza.");
            return failure;
        }

        var linked = await LocalProfile.FindLinkedAsync(db, sub, ct);

        // RF-25: sin contraseña más segundo factor (acr de nivel 2) no hay sesión ni cambios, sea cual sea el propósito.
        if (!HasSecondFactor(principal))
        {
            logger.LogInformation("Acceso OIDC sin segundo factor rechazado (usuario {UserId}, propósito {Purpose}).",
                linked?.Id, purpose);
            return FailureDestination(items, "mfa_required");
        }

        Guid? familyId = null;
        string? familySid = null;
        if (purpose is OidcEndpoints.PurposeReauth or OidcEndpoints.PurposeCredentialChange or OidcEndpoints.PurposeMfaAction)
        {
            // El sub debe ser el del dueño de la familia: otro usuario no puede reautenticar la sesión ajena (RF-08, 3).
            if (!Guid.TryParse(Item(items, OidcEndpoints.FamilyKey), out var family)) return failure;
            var active = await tokens.GetActiveFamilyAsync(family, ct);
            var owner = active?.UserId;
            familySid = active?.IdpSessionId;
            if (owner is null || linked is null || linked.Id != owner)
            {
                logger.LogWarning("Reautenticación OIDC de un sub que no es el dueño de la familia {FamilyId}.", family);
                return failure;
            }
            familyId = family;
        }
        else if (purpose != OidcEndpoints.PurposeLogin)
        {
            return failure;
        }

        // RF-06 (solo en oidc): al entrar, la autenticación no puede ser anterior al último cambio de contraseña. Sin esto, una
        // sesión de SSO que siguiera viva recuperaría el acceso. Va antes del alta para no gastar la invitación al rechazar.
        var options = sp.GetRequiredService<IOptions<AuthOptions>>().Value;
        var passwords = sp.GetRequiredService<IdpPasswordChanges>();
        DateTimeOffset? passwordChangedAt = null;
        if (purpose == OidcEndpoints.PurposeLogin && options.Mode == AuthMode.Oidc
            && linked is not { DeletedAt: not null } && linked is not { IdpDisabledAt: not null })
        {
            // Si Keycloak no responde, la entrada sigue (lo corrige la reconciliación), salvo que ya se supiera de un cambio.
            passwordChangedAt = await TryReadPasswordDateAsync(passwords, linked?.Id, sub, logger, ct);
            var latest = linked?.IdpPasswordChangedAt is { } stored && !(passwordChangedAt >= stored) ? stored : passwordChangedAt;
            if (!TryAuthTime(principal, out var authenticatedAt)
                || (latest is { } changed && authenticatedAt.ToUnixTimeSeconds() < changed.ToUnixTimeSeconds()))
            {
                logger.LogInformation("Acceso OIDC anterior al último cambio de contraseña o sin auth_time: rechazado (usuario {UserId}).",
                    linked?.Id);
                await CloseIdpSessionAsync(sp.GetRequiredService<IIdpAdminClient>(), linked?.Id, SessionId(principal), logger, ct);
                return failure;
            }
        }

        User user;
        if (linked is null)
        {
            var profile = await LocalProfile.EnsureAsync(
                db, users, sp.GetRequiredService<RealtimeNotifier>(), time, sub, principal.FindFirstValue("email"),
                principal.FindFirstValue("display_name"), Item(items, OidcEndpoints.InviteKey), ct);
            switch (profile.Outcome)
            {
                case ProfileOutcome.InviteRequired:
                    logger.LogInformation("Alta OIDC rechazada: se necesita una invitación válida.");
                    return "/login?error=invite_required";
                case ProfileOutcome.Conflict:
                    logger.LogWarning("Alta OIDC rechazada: el correo ya pertenece a otro usuario local (sub {Sub}).", sub);
                    return "/login?error=account_conflict";
                case ProfileOutcome.Invalid:
                    logger.LogWarning("Alta OIDC rechazada: los datos de Keycloak no permiten crear el perfil (sub {Sub}).", sub);
                    return failure;
            }
            user = profile.User!;
        }
        else
        {
            user = (await users.FindByIdAsync(linked.Id.ToString()))!;
        }

        // RF-08, 4: borrada o deshabilitada en Keycloak.
        if (user.DeletedAt is not null || user.IdpDisabledAt is not null) return "/login?error=account_unavailable";

        if (linked is not null) await SyncEmailAsync(users, user, principal.FindFirstValue("email"), logger);

        switch (purpose)
        {
            case OidcEndpoints.PurposeReauth:
            {
                // auth_time debe ser posterior al inicio del flujo: una sesión de SSO anterior no cuenta como reautenticación.
                var started = ParseStarted(items);
                if (!TryAuthTime(principal, out var authTime) || started is null || authTime < started.Value - AuthTimeSkew)
                {
                    logger.LogInformation("Reautenticación OIDC rechazada por auth_time (usuario {UserId}).", user.Id);
                    return failure;
                }
                await tokens.MarkReauthenticatedAsync(familyId!.Value, ct);
                return returnTo;
            }
            case OidcEndpoints.PurposeCredentialChange:
                return await ChangePasswordAsync(http, user, users, tokens, principal, familyId!.Value, familySid, returnTo, logger, ct);
            case OidcEndpoints.PurposeMfaAction:
                // Alta de un factor o regeneración de los códigos (RF-26): no revoca sesiones ni marca reautenticación.
                var mfaResult = ActionStatus(http) switch { "success" => "done", "cancelled" => "cancelled", _ => "error" };
                logger.LogInformation("Acción de segundo factor OIDC del usuario {UserId}: {Result}.", user.Id, mfaResult);
                return ReturnTo.WithQuery(returnTo, "mfa", mfaResult);
            default:
                // Primero se cierran las sesiones anteriores al cambio y después se abre la nueva.
                if (passwordChangedAt is { } changedAt) await passwords.ApplyAsync(user.Id, sub, changedAt, SessionId(principal), ct);
                await AuthEndpoints.StartSessionAsync(user, tokens, http, options, ct, SessionId(principal));
                logger.LogInformation("Sesión OIDC abierta para el usuario {UserId}.", user.Id);
                return returnTo;
        }
    }

    /// <summary>
    /// Cambio de contraseña con <c>UPDATE_PASSWORD</c> (RF-11). Con <c>kc_action_status=success</c>: rota el stamp, revoca las
    /// demás familias, cierra en Keycloak las demás sesiones (mejor esfuerzo) y desconecta SignalR. Con <c>cancelled</c> o
    /// cualquier otro valor no cambia nada. El estado viaja en la URL y se puede falsear: por eso la fecha nueva solo se guarda,
    /// y la sesión actual sobrevive a la reconciliación, si la contraseña se puso al terminar este mismo flujo
    /// (<see cref="OwnPasswordChangeSeconds"/>). Queda un residuo: quien cancele y falsee el estado en esos segundos tras un
    /// restablecimiento ajeno conserva su sesión.
    /// </summary>
    private static async Task<string> ChangePasswordAsync(
        HttpContext http, User user, UserManager<User> users, TokenService tokens, ClaimsPrincipal principal, Guid familyId,
        string? familySid, string returnTo, ILogger logger, CancellationToken ct)
    {
        var status = ActionStatus(http);
        if (status != "success")
        {
            logger.LogInformation("Cambio de contraseña OIDC no completado para el usuario {UserId} ({Status}).", user.Id,
                status == "cancelled" ? "cancelled" : "error");
            return ReturnTo.WithQuery(returnTo, "password", status == "cancelled" ? "cancelled" : "error");
        }

        // La fecha de la contraseña nueva se lee antes de revocar, para guardarla justo después: la reconciliación no debe tomarla por externa.
        var passwords = http.RequestServices.GetRequiredService<IdpPasswordChanges>();
        var changedAt = http.RequestServices.GetRequiredService<IOptions<AuthOptions>>().Value.Mode == AuthMode.Oidc
            ? await TryReadPasswordDateAsync(passwords, user.Id, principal.FindFirstValue("sub")!, logger, ct)
            : null;

        // Lo local primero y sin depender de Keycloak: tras esto ninguna otra sesión puede refrescar ni usar su JWT.
        var stamp = await users.UpdateSecurityStampAsync(user);
        if (!stamp.Succeeded)
            logger.LogWarning("No se pudo rotar el sello de seguridad del usuario {UserId} ({Error}); las demás familias se revocan igualmente.",
                user.Id, stamp.Errors.FirstOrDefault()?.Code ?? "desconocido");
        await tokens.RevokeAllAsync(user.Id, familyId, ct);
        // Sin esto la reconciliación cerraría la sesión que se conserva. Solo si el sello se rotó y el cambio es de este flujo:
        // si no, que la cierre ella.
        if (stamp.Succeeded && changedAt is { } at && ChangedInThisFlow(principal, at)) await passwords.RememberAsync(user.Id, at, ct);
        await http.RequestServices.GetRequiredService<RealtimeNotifier>().DisconnectUserAsync(user.Id);

        // Después, las demás sesiones de Keycloak. Se conservan la de esta familia y la del id_token actual.
        var keep = new HashSet<string>(StringComparer.Ordinal);
        if (familySid is not null) keep.Add(familySid);
        if (SessionId(principal) is { } current) keep.Add(current);
        await CloseOtherIdpSessionsAsync(http.RequestServices.GetRequiredService<IIdpAdminClient>(), user.Id, principal.FindFirstValue("sub")!, keep, logger, ct);

        logger.LogInformation("Contraseña cambiada en Keycloak: sesiones del usuario {UserId} revocadas salvo la actual.", user.Id);
        return ReturnTo.WithQuery(returnTo, "password", "changed");
    }

    private static bool ChangedInThisFlow(ClaimsPrincipal principal, DateTimeOffset changedAt) =>
        TryAuthTime(principal, out var authTime)
        && authTime.ToUnixTimeSeconds() - changedAt.ToUnixTimeSeconds() is >= 0 and <= OwnPasswordChangeSeconds;

    /// <summary>Fecha de la contraseña en Keycloak, o null si no tiene o no se puede leer.</summary>
    private static async Task<DateTimeOffset?> TryReadPasswordDateAsync(
        IdpPasswordChanges passwords, Guid? userId, string idpUserId, ILogger logger, CancellationToken ct)
    {
        try
        {
            return await passwords.ReadAsync(idpUserId, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning("No se pudo leer la fecha de la contraseña del usuario {UserId} en Keycloak ({Kind}).", userId, ex.GetType().Name);
            return null;
        }
    }

    /// <summary>Cierra en Keycloak una sesión concreta. Mejor esfuerzo, solo IDs en el log.</summary>
    private static async Task CloseIdpSessionAsync(
        IIdpAdminClient idp, Guid? userId, string? sessionId, ILogger logger, CancellationToken ct)
    {
        if (sessionId is null) return;
        try
        {
            await idp.LogoutSessionAsync(sessionId, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning("No se pudo cerrar una sesión de Keycloak del usuario {UserId} ({Kind}).", userId, ex.GetType().Name);
        }
    }

    /// <summary>
    /// Cierra en Keycloak todas las sesiones del usuario salvo las de <paramref name="keep"/> y, si se indica
    /// <paramref name="keepStartedFrom"/>, las iniciadas desde ese segundo. Mejor esfuerzo, solo IDs en el log.
    /// </summary>
    internal static async Task CloseOtherIdpSessionsAsync(
        IIdpAdminClient idp, Guid userId, string idpUserId, ISet<string> keep, ILogger logger, CancellationToken ct,
        DateTimeOffset? keepStartedFrom = null)
    {
        try
        {
            foreach (var session in await idp.ListUserSessionsAsync(idpUserId, ct))
            {
                if (keep.Contains(session.Id)) continue;
                if (keepStartedFrom is { } since && session.Start.ToUnixTimeSeconds() >= since.ToUnixTimeSeconds()) continue;
                try
                {
                    await idp.LogoutSessionAsync(session.Id, ct);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    logger.LogWarning("No se pudo cerrar una sesión de Keycloak del usuario {UserId} ({Kind}).", userId, ex.GetType().Name);
                }
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning("No se pudieron listar las sesiones de Keycloak del usuario {UserId} ({Kind}).", userId, ex.GetType().Name);
        }
    }

    /// <summary><c>kc_action_status</c> del callback en minúsculas («success», «cancelled»…), o cadena vacía si falta.</summary>
    private static string ActionStatus(HttpContext http) =>
        http.Request.Query["kc_action_status"].ToString().Trim().ToLowerInvariant();

    /// <summary><c>acr</c> numérico de nivel 2 o superior. Cualquier otra cosa (ausente, «1», texto) no vale.</summary>
    internal static bool HasSecondFactor(ClaimsPrincipal principal) =>
        int.TryParse(principal.FindFirstValue("acr"), NumberStyles.None, CultureInfo.InvariantCulture, out var level)
        && level >= RequiredAcrLevel;

    private static string? Item(IDictionary<string, string?> items, string key) =>
        items.TryGetValue(key, out var value) ? value : null;

    private static string? SessionId(ClaimsPrincipal principal)
    {
        var sid = principal.FindFirstValue("sid");
        // La columna admite 64 caracteres; un sid más largo no es el de Keycloak.
        return string.IsNullOrEmpty(sid) || sid.Length > 64 ? null : sid;
    }

    private static DateTimeOffset? ParseStarted(IDictionary<string, string?> items) =>
        long.TryParse(Item(items, OidcEndpoints.StartedKey), out var seconds)
            ? DateTimeOffset.FromUnixTimeSeconds(seconds) : null;

    private static bool TryAuthTime(ClaimsPrincipal principal, out DateTimeOffset authTime)
    {
        authTime = default;
        if (!long.TryParse(principal.FindFirstValue("auth_time"), NumberStyles.None, CultureInfo.InvariantCulture, out var seconds))
            return false;
        authTime = DateTimeOffset.FromUnixTimeSeconds(seconds);
        return true;
    }

    /// <summary>Sincroniza el correo local con el de Keycloak. Si choca con otro usuario, no lo cambia y avisa solo con IDs.</summary>
    private static async Task SyncEmailAsync(UserManager<User> users, User user, string? email, ILogger logger)
    {
        var address = email?.Trim();
        if (string.IsNullOrEmpty(address) || address.Length > 256
            || string.Equals(address, user.Email, StringComparison.OrdinalIgnoreCase)) return;

        var other = await users.FindByEmailAsync(address);
        if (other is not null && other.Id != user.Id)
        {
            logger.LogWarning("El correo de Keycloak del usuario {UserId} coincide con el del usuario {OtherUserId}; no se sincroniza.",
                user.Id, other.Id);
            return;
        }
        var (oldEmail, oldUserName) = (user.Email, user.UserName);
        user.Email = address;
        user.UserName = address;
        var updated = await users.UpdateAsync(user);
        if (!updated.Succeeded)
        {
            // Se deshace en memoria: la entidad sigue rastreada y un SaveChanges posterior no debe guardar un correo sin validar.
            user.Email = oldEmail;
            user.UserName = oldUserName;
            logger.LogWarning("No se pudo sincronizar el correo del usuario {UserId} con Keycloak.", user.Id);
        }
    }
}
