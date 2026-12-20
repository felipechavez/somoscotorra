using Microsoft.AspNetCore.Authentication;
using Microsoft.EntityFrameworkCore;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Data;
using SomosCotorra.Api.Invites;

namespace SomosCotorra.Api.Auth.Oidc;

/// <summary>
/// Inicio del flujo OIDC (RF-07). El callback lo atiende el manejador de OpenID Connect en el middleware de autenticación,
/// antes del enrutado; el endpoint de <c>/callback</c> existe solo para el mapa de rutas y para dar 404 donde no hay OIDC.
/// </summary>
public static class OidcEndpoints
{
    public const string Scheme = "oidc";
    public const string CallbackPath = "/api/auth/oidc/callback";

    // Claves de AuthenticationProperties.Items: el estado va cifrado por el manejador y nunca en claro en la URL.
    public const string PurposeKey = "cotorra.purpose";
    public const string ReturnToKey = "cotorra.returnTo";
    public const string InviteKey = "cotorra.invite";
    public const string FamilyKey = "cotorra.family";
    public const string StartedKey = "cotorra.started";
    public const string HintKey = "cotorra.hint";
    public const string ActionKey = "cotorra.action";

    public const string PurposeLogin = "login";
    public const string PurposeReauth = "reauth";
    public const string ActionCredentialChange = "update_password";
    public const string PurposeCredentialChange = ActionCredentialChange;

    /// <summary>Alta de un segundo factor o regeneración de los códigos (RF-26): como el cambio de contraseña, pero sin revocar sesiones.</summary>
    public const string PurposeMfaAction = "mfa_action";

    /// <summary>Acción de <c>start?action=</c> a la acción obligatoria de Keycloak (<c>kc_action</c>); null si no es una acción conocida.</summary>
    public static string? KeycloakAction(string? action) => action switch
    {
        ActionCredentialChange => "UPDATE_PASSWORD",
        "configure_totp" => "CONFIGURE_TOTP",
        "webauthn_register" => "webauthn-register",
        "recovery_codes" => "CONFIGURE_RECOVERY_AUTHN_CODES",
        _ => null,
    };

    public static void Map(IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/auth/oidc").AllowAnonymous().RequireRateLimiting("auth")
            .RequireAuthMode(AuthMode.Dual, AuthMode.Oidc);
        group.MapGet("/start", Start);
        group.MapGet("/callback", () => ApiResults.NotFound());
    }

    private static async Task<IResult> Start(
        HttpContext http, SomosCotorraDbContext db, TokenService tokens, TimeProvider time, CancellationToken ct,
        string? returnTo = null, string? intent = null, string? invite = null, string? purpose = null, string? action = null,
        [Microsoft.AspNetCore.Mvc.FromQuery(Name = "login_hint")] string? loginHint = null)
    {
        // «intent=register» se acepta por compatibilidad, pero el registro de Keycloak está cerrado (RF-29): se trata como «login».
        if (intent is not (null or "" or "login" or "register") || purpose is not (null or "" or "reauth")
            || (!string.IsNullOrEmpty(action) && KeycloakAction(action) is null)
            || loginHint is { Length: > 256 } || (loginHint is not null && loginHint.Any(char.IsControl)))
            return ApiResults.BadRequest("Los parámetros del inicio de sesión no son válidos.");

        var now = time.GetUtcNow();
        var props = new AuthenticationProperties { RedirectUri = "/" };
        props.Items[ReturnToKey] = ReturnTo.Normalize(returnTo);
        props.Items[StartedKey] = now.ToUnixTimeSeconds().ToString();
        // Solo rellena el correo en la pantalla de Keycloak (P-02): no autentica nada.
        if (!string.IsNullOrWhiteSpace(loginHint)) props.Items[HintKey] = loginHint.Trim();

        if (!string.IsNullOrEmpty(invite))
        {
            // Se comprueba sin consumir: la invitación solo se gasta al crear el perfil (RF-09).
            if (invite.Length > 64 || !await InviteEndpoints.PeekAsync(db, invite, now, ct))
                return Results.Redirect("/register?error=invite_invalid");
            props.Items[InviteKey] = invite;
        }

        if (!string.IsNullOrEmpty(action) || purpose == "reauth")
        {
            // Hace falta una sesión propia viva: la cookie de refresh viaja a /api/auth/oidc porque cae bajo /api/auth.
            var presented = http.Request.Cookies[AuthEndpoints.CookieName];
            var family = string.IsNullOrEmpty(presented) ? null : await tokens.FindActiveFamilyAsync(presented, ct);
            if (family is null) return Results.Redirect("/login?error=session");
            props.Items[FamilyKey] = family.FamilyId.ToString();
            if (string.IsNullOrEmpty(action))
            {
                props.Items[PurposeKey] = PurposeReauth;
            }
            else
            {
                props.Items[PurposeKey] = action == ActionCredentialChange ? PurposeCredentialChange : PurposeMfaAction;
                props.Items[ActionKey] = action;
            }
        }
        else
        {
            props.Items[PurposeKey] = PurposeLogin;
        }

        return Results.Challenge(props, [Scheme]);
    }
}
