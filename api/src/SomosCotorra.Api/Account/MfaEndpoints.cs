using System.Security.Claims;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Auth;
using SomosCotorra.Api.Auth.Idp;
using SomosCotorra.Api.Auth.Oidc;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Realtime;

namespace SomosCotorra.Api.Account;

/// <summary>Segundo factor tal como lo ve el cliente. Nunca lleva secretos: ni semillas, ni valores, ni los datos de la credencial.</summary>
public sealed record MfaMethod(string Id, string Type, string? Label, DateTimeOffset? CreatedAt, int? Remaining);

public sealed record MfaListResponse(IReadOnlyList<MfaMethod> Methods);

/// <summary>
/// Gestión del segundo factor desde la configuración de usuario (RF-26), solo en modo <c>oidc</c>. Los factores viven en
/// Keycloak: aquí solo se listan y se quitan por la Admin API. Añadir un factor o regenerar los códigos es una acción
/// obligatoria de Keycloak que inicia <c>/api/auth/oidc/start?action=…</c>. La política es «account».
/// </summary>
public static class MfaEndpoints
{
    internal const string TypeTotp = "totp";
    internal const string TypePasskey = "passkey";
    internal const string TypeRecovery = "recovery-codes";

    public static void Map(IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/me/mfa").RequireAuthorization().RequireRateLimiting("account")
            .RequireAuthMode(AuthMode.Oidc);
        group.MapGet("", List);
        group.MapDelete("/{credentialId}", Remove);
    }

    /// <summary>Tipo de Keycloak a tipo de la API; null para lo que no es un segundo factor (la contraseña).</summary>
    internal static string? Classify(string keycloakType) => keycloakType switch
    {
        "otp" => TypeTotp,
        "webauthn" or "webauthn-passwordless" => TypePasskey,
        "recovery-authn-codes" => TypeRecovery,
        _ => null,
    };

    private static IResult Unavailable() => Results.Problem(
        statusCode: StatusCodes.Status503ServiceUnavailable, title: "Servicio no disponible",
        detail: "No se pudo contactar con el proveedor de identidad. Inténtalo más tarde.");

    private static async Task<string?> IdpUserIdAsync(UserManager<User> users, ClaimsPrincipal principal)
    {
        var user = await users.FindByIdAsync(principal.GetUserId().ToString());
        if (user is null) return null;
        return (await users.GetLoginsAsync(user)).FirstOrDefault(l => l.LoginProvider == "keycloak")?.ProviderKey;
    }

    private static async Task<IResult> List(
        ClaimsPrincipal principal, UserManager<User> users, IIdpAdminClient idp, ILoggerFactory loggers, CancellationToken ct)
    {
        var sub = await IdpUserIdAsync(users, principal);
        if (sub is null) return ApiResults.NotFound("Tu cuenta no está vinculada con el proveedor de identidad.");
        try
        {
            var methods = (await idp.ListCredentialsAsync(sub, ct))
                .Select(c => (Credential: c, Type: Classify(c.Type)))
                .Where(x => x.Type is not null)
                .Select(x => new MfaMethod(x.Credential.Id, x.Type!, x.Credential.Label, x.Credential.CreatedAt,
                    x.Type == TypeRecovery ? x.Credential.RemainingCodes : null))
                .OrderBy(m => m.CreatedAt).ThenBy(m => m.Id, StringComparer.Ordinal).ToList();
            return Results.Ok(new MfaListResponse(methods));
        }
        catch (IdpAdminException ex)
        {
            loggers.CreateLogger("SomosCotorra.Api.Account.MfaEndpoints")
                .LogWarning("No se pudieron leer los factores del usuario {UserId} ({Kind}).", principal.GetUserId(), ex.GetType().Name);
            return Unavailable();
        }
    }

    private static async Task<IResult> Remove(
        string credentialId, ClaimsPrincipal principal, UserManager<User> users, TokenService tokens, RealtimeNotifier notifier,
        IIdpAdminClient idp, IOptions<AuthOptions> authOptions, TimeProvider time, ILoggerFactory loggers, CancellationToken ct)
    {
        if (credentialId.Length is 0 or > 64) return ApiResults.NotFound("El factor no existe.");
        if (RecentAuth.Require(principal, authOptions, time) is { } reauth) return reauth;

        var userId = principal.GetUserId();
        var logger = loggers.CreateLogger("SomosCotorra.Api.Account.MfaEndpoints");
        var user = await users.FindByIdAsync(userId.ToString());
        if (user is null) return ApiResults.Unauthorized("Sesión no válida", "El usuario ya no existe.");
        var sub = (await users.GetLoginsAsync(user)).FirstOrDefault(l => l.LoginProvider == "keycloak")?.ProviderKey;
        if (sub is null) return ApiResults.NotFound("El factor no existe.");

        try
        {
            // Solo se pueden quitar factores del propio usuario: lo que no aparece en su lista (otro usuario, la contraseña) es 404.
            var credentials = await idp.ListCredentialsAsync(sub, ct);
            var target = credentials.FirstOrDefault(c => c.Id == credentialId);
            var kind = target is null ? null : Classify(target.Type);
            if (target is null || kind is null) return ApiResults.NotFound("El factor no existe.");

            // La MFA es obligatoria: los códigos de recuperación no valen solos como segundo factor.
            if (kind is TypeTotp or TypePasskey
                && credentials.Count(c => Classify(c.Type) is TypeTotp or TypePasskey) <= 1)
                return ApiResults.Conflict("No puedes quitar tu único segundo factor: añade otro antes.");

            await idp.DeleteCredentialAsync(sub, credentialId, ct);
        }
        catch (IdpAdminException ex)
        {
            logger.LogWarning("No se pudo quitar un factor del usuario {UserId} ({Kind}).", userId, ex.GetType().Name);
            return Unavailable();
        }

        // Quitar un factor invalida las demás sesiones. La cookie de refresh no viaja a /api/me: la sesión actual es la familia
        // que hizo la reautenticación que autoriza esta petición (la del claim rat). Si no se encuentra, no se conserva ninguna.
        var current = RecentAuth.ReadFrom(principal) is { } at ? await tokens.FindActiveFamilyByReauthAsync(userId, at, ct) : null;
        var stamp = await users.UpdateSecurityStampAsync(user);
        if (!stamp.Succeeded)
            logger.LogWarning("No se pudo rotar el sello de seguridad del usuario {UserId} ({Error}); las demás sesiones se revocan igualmente.",
                userId, stamp.Errors.FirstOrDefault()?.Code ?? "desconocido");
        await tokens.RevokeAllAsync(userId, current?.FamilyId, ct);
        await notifier.DisconnectUserAsync(userId);

        var keep = new HashSet<string>(StringComparer.Ordinal);
        if (current?.IdpSessionId is { } sid) keep.Add(sid);
        await OidcCallback.CloseOtherIdpSessionsAsync(idp, userId, sub, keep, logger, ct);

        logger.LogInformation("Factor quitado del usuario {UserId}; demás sesiones revocadas.", userId);
        return Results.NoContent();
    }
}
