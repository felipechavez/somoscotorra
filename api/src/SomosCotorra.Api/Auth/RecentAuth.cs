using System.Globalization;
using System.Security.Claims;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Common;

namespace SomosCotorra.Api.Auth;

/// <summary>
/// Reautenticación reciente (RF-12): el access token lleva <c>rat</c> (segundos Unix) solo si la familia se reautenticó con
/// contraseña y segundo factor dentro de <see cref="AuthOptions.ReauthMinutes"/>. Las operaciones sensibles en modo <c>oidc</c>
/// lo exigen. Si falta o es antiguo, la respuesta es 403 con <c>reauth: true</c> y nunca 401: el cliente lo tomaría por una
/// sesión caducada y la cerraría.
/// </summary>
public static class RecentAuth
{
    public const string Claim = "rat";

    /// <summary>Instante de la reautenticación del token, o null si no lo lleva o no es un número.</summary>
    public static DateTimeOffset? ReadFrom(ClaimsPrincipal principal) =>
        long.TryParse(principal.FindFirstValue(Claim), NumberStyles.None, CultureInfo.InvariantCulture, out var seconds)
        && seconds is > 0 and < 253_402_300_799
            ? DateTimeOffset.FromUnixTimeSeconds(seconds) : null;

    public static bool IsRecent(ClaimsPrincipal principal, AuthOptions options, TimeProvider time)
    {
        if (ReadFrom(principal) is not { } at) return false;
        var now = time.GetUtcNow();
        // Un instante futuro no es una reautenticación válida (reloj o token manipulado).
        return at <= now.AddSeconds(30) && at > now.AddMinutes(-options.ReauthMinutes);
    }

    /// <summary>Null si la reautenticación es reciente; si no, el 403 con <c>reauth: true</c>.</summary>
    public static IResult? Require(ClaimsPrincipal principal, IOptions<AuthOptions> options, TimeProvider time) =>
        IsRecent(principal, options.Value, time)
            ? null
            : ApiResults.Forbidden(
                "Confirma tu identidad con tu contraseña y tu segundo factor para continuar.",
                new Dictionary<string, object?> { ["reauth"] = true });
}
