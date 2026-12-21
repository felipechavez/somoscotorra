using System.Net;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using SomosCotorra.Api.Auth;

namespace SomosCotorra.Api.Tests.Support;

/// <summary>Usuario dado de alta por OIDC con el doble de Keycloak: su <c>sub</c>, su <c>sid</c> y su primera cookie de refresh.</summary>
public sealed record JoinedUser(string Sub, string Email, string Sid, Guid UserId, string RefreshCookie);

/// <summary>Altas, reautenticaciones y tokens de prueba sobre una <see cref="OidcFixture"/>, para las pruebas de cuenta, MFA y reconciliación.</summary>
public static class OidcUsers
{
    public static string NewEmail() => $"{Guid.NewGuid():N}@example.com";

    public static IdTokenSpec Spec(string? sub = null, string? email = null, string? name = "Lola") =>
        new() { Sub = sub ?? Guid.NewGuid().ToString(), Email = email ?? NewEmail(), DisplayName = name };

    public static string Location(HttpResponseMessage response) => response.Headers.Location?.OriginalString ?? "";

    /// <summary>Alta de un usuario nuevo por OIDC con una invitación del servidor de la fixture.</summary>
    public static async Task<JoinedUser> JoinAsync(OidcFixture fx, string? displayName = "Lola")
    {
        var invite = (await fx.World.CreateInviteAsync(new { maxUses = 50 })).Code;
        var spec = Spec(name: displayName) with { Sid = Guid.NewGuid().ToString() };
        var (_, callback) = await fx.Flow.RunAsync(fx.Flow.CreateClient(), spec, $"invite={invite}");
        await Assert.That(callback.StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        var cookie = Session.RefreshCookieOf(callback);
        await Assert.That(cookie).IsNotNull();
        var userId = await fx.Factory.WithDbAsync(db => db.UserLogins.Where(l => l.ProviderKey == spec.Sub).Select(l => l.UserId).SingleAsync());
        return new JoinedUser(spec.Sub, spec.Email!, spec.Sid!, userId, cookie!);
    }

    /// <summary>Otra entrada del mismo usuario (otra familia de refresh y otro <c>sid</c>). Devuelve su cookie de refresh.</summary>
    public static async Task<string> LoginAgainAsync(OidcFixture fx, JoinedUser user, string sid)
    {
        var (_, callback) = await fx.Flow.RunAsync(fx.Flow.CreateClient(), Spec(user.Sub, user.Email) with { Sid = sid });
        await Assert.That(callback.StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        return Session.RefreshCookieOf(callback)!;
    }

    /// <summary>Reautenticación con contraseña y segundo factor (<c>purpose=reauth</c>) de la familia de la cookie. Devuelve el destino.</summary>
    public static async Task<string> ReauthenticateAsync(OidcFixture fx, JoinedUser user, string refreshCookie)
    {
        var started = await fx.Flow.StartAsync(fx.Flow.CreateClient(), "purpose=reauth&returnTo=/settings", refreshCookie);
        var callback = await fx.Flow.CallbackAsync(fx.Flow.CreateClient(), started, Spec(user.Sub, user.Email), refreshCookie);
        return Location(callback);
    }

    /// <summary>Refresca la cookie y devuelve la sesión con el access token nuevo (y la cookie rotada).</summary>
    public static async Task<Session> RefreshSessionAsync(OidcFixture fx, string refreshCookie)
    {
        var http = fx.Factory.CreateAnonymous();
        var response = await Session.RefreshWith(http, refreshCookie);
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        return await Session.FromAuthAsync(http, response);
    }

    /// <summary>Sesión del usuario; con <paramref name="reauthenticated"/> pasa antes por la reautenticación y su token lleva <c>rat</c>.</summary>
    public static async Task<Session> SessionAsync(OidcFixture fx, JoinedUser user, bool reauthenticated = false)
    {
        if (reauthenticated) await Assert.That(await ReauthenticateAsync(fx, user, user.RefreshCookie)).IsEqualTo("/settings");
        return await RefreshSessionAsync(fx, user.RefreshCookie);
    }

    /// <summary>
    /// Access token firmado con la clave de la API de prueba y el stamp actual del usuario, con el <c>rat</c> indicado (o sin él).
    /// Sirve para los casos que <see cref="TokenService"/> nunca emitiría: <c>rat</c> antiguo o futuro.
    /// </summary>
    public static async Task<Session> ForgeSessionAsync(ApiFactory factory, Guid userId, long? rat)
    {
        var stamp = await factory.WithDbAsync(db => db.Users.Where(u => u.Id == userId).Select(u => u.SecurityStamp).SingleAsync());
        var claims = new List<Claim>
        {
            new("sub", userId.ToString()),
            new("jti", Guid.NewGuid().ToString()),
            new(SessionValidator.StampClaim, TokenService.Hash(stamp!)),
        };
        if (rat is { } at) claims.Add(new Claim("rat", at.ToString(), ClaimValueTypes.Integer64));
        var token = new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Subject = new ClaimsIdentity(claims),
            Issuer = "somoscotorra",
            Audience = "somoscotorra",
            Expires = DateTime.UtcNow.AddMinutes(10),
            SigningCredentials = new SigningCredentials(
                new SymmetricSecurityKey(System.Text.Encoding.UTF8.GetBytes(factory.Settings["Jwt:SigningKey"]!)), SecurityAlgorithms.HmacSha256),
        });
        var http = factory.CreateAnonymous();
        http.DefaultRequestHeaders.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token);
        return new Session { Http = http, UserId = userId, Email = "", AccessToken = token, RefreshCookie = "" };
    }

    public static async Task<bool> HasReauthTrueAsync(HttpResponseMessage response)
    {
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return doc.RootElement.TryGetProperty("reauth", out var reauth) && reauth.ValueKind == JsonValueKind.True;
    }

    public static long? RatOf(string accessToken)
    {
        var claim = new JsonWebTokenHandler().ReadJsonWebToken(accessToken).Claims.FirstOrDefault(c => c.Type == "rat");
        return claim is null ? null : long.Parse(claim.Value);
    }
}
