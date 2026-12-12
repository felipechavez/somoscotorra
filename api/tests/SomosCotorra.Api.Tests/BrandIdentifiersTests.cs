using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using SomosCotorra.Api.Auth;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Tests.Support;

namespace SomosCotorra.Api.Tests;

/// <summary>Identificadores de ejecución de la marca: cookie, emisor, audiencia y prefijo de Redis (RF-05, RNF-05).</summary>
[ClassDataSource<ApiFactory>(Shared = SharedType.PerClass)]
[NotInParallel(nameof(BrandIdentifiersTests))]
[ParallelGroup(Tandas.T2)]
public class BrandIdentifiersTests(ApiFactory factory)
{
    private const string Brand = "somoscotorra";

    private async Task<string> TokenAsync(Guid userId, string issuer, string audience)
    {
        var key = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(factory.Settings["Jwt:SigningKey"]!));
        var stamp = TokenService.Hash(
            await factory.WithDbAsync(db => db.Users.Where(u => u.Id == userId).Select(u => u.SecurityStamp!).SingleAsync()));
        return new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Subject = new ClaimsIdentity([new Claim("sub", userId.ToString()), new Claim("sst", stamp)]),
            Issuer = issuer, Audience = audience,
            NotBefore = DateTime.UtcNow.AddSeconds(-1),
            Expires = DateTime.UtcNow.AddMinutes(5),
            SigningCredentials = new SigningCredentials(key, SecurityAlgorithms.HmacSha256),
        });
    }

    private async Task<HttpStatusCode> MeWithAsync(string token)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, "/api/me");
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token);
        return (await factory.CreateAnonymous().SendAsync(request)).StatusCode;
    }

    // ---- 1. Camino exitoso ----

    [Test]
    public async Task La_cookie_de_refresh_se_llama_somoscotorra_refresh()
    {
        await Assert.That(AuthEndpoints.CookieName).IsEqualTo($"{Brand}_refresh");

        var session = await factory.CreateUserAsync();
        var http = factory.CreateAnonymous();
        var response = await http.PostAsJsonAsync("/api/auth/login", new { email = session.Email, password = ApiFactory.TestPass });
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);

        var setCookie = Session.SetCookieOf(response);
        await Assert.That(setCookie).IsNotNull();
        await Assert.That(setCookie!.StartsWith($"{Brand}_refresh=", StringComparison.Ordinal)).IsTrue();
    }

    [Test]
    public async Task El_emisor_y_la_audiencia_por_defecto_son_somoscotorra()
    {
        var jwt = factory.Services.GetRequiredService<IOptions<JwtOptions>>().Value;
        await Assert.That(jwt.Issuer).IsEqualTo(Brand);
        await Assert.That(jwt.Audience).IsEqualTo(Brand);
        await Assert.That(new JwtOptions().Issuer).IsEqualTo(Brand);
        await Assert.That(new JwtOptions().Audience).IsEqualTo(Brand);
    }

    [Test]
    public async Task El_prefijo_de_redis_por_defecto_es_somoscotorra()
    {
        await Assert.That(new RedisOptions().Prefix).IsEqualTo(Brand);
    }

    [Test]
    public async Task El_token_emitido_por_la_api_lleva_el_emisor_y_la_audiencia_nuevos()
    {
        var session = await factory.CreateUserAsync();
        var token = new JsonWebTokenHandler().ReadJsonWebToken(session.AccessToken);
        await Assert.That(token.Issuer).IsEqualTo(Brand);
        await Assert.That(token.Audiences.Single()).IsEqualTo(Brand);
    }

    [Test]
    public async Task Un_token_con_el_emisor_y_la_audiencia_nuevos_se_acepta()
    {
        var session = await factory.CreateUserAsync();
        await Assert.That(await MeWithAsync(await TokenAsync(session.UserId, Brand, Brand))).IsEqualTo(HttpStatusCode.OK);
    }

    // ---- 5. Comportamientos negativos ----

    [Test]
    public async Task Un_token_de_otro_emisor_se_rechaza()
    {
        var session = await factory.CreateUserAsync();
        await Assert.That(await MeWithAsync(await TokenAsync(session.UserId, "otro-emisor", Brand))).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    [Test]
    public async Task Un_token_de_otra_audiencia_se_rechaza()
    {
        var session = await factory.CreateUserAsync();
        await Assert.That(await MeWithAsync(await TokenAsync(session.UserId, Brand, "otra-audiencia"))).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    [Test]
    public async Task La_cookie_antigua_no_sirve_para_renovar_la_sesion()
    {
        var session = await factory.CreateUserAsync();
        var http = factory.CreateAnonymous();
        var request = new HttpRequestMessage(HttpMethod.Post, "/api/auth/refresh");
        request.Headers.Add("Cookie", $"cookie_antigua_refresh={session.RefreshCookie}");
        await Assert.That((await http.SendAsync(request)).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);

        // Con el nombre vigente, el mismo valor sí renueva: lo que falla es el nombre.
        var ok = await Session.RefreshWith(factory.CreateAnonymous(), session.RefreshCookie);
        await Assert.That(ok.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    // ---- 3. Casos límite ----

    [Test]
    public async Task Sin_cookie_la_renovacion_se_rechaza()
    {
        var response = await Session.RefreshWith(factory.CreateAnonymous(), null);
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    // ---- 2. Validaciones ----

    [Test]
    public async Task El_emisor_y_la_audiencia_distinguen_mayusculas()
    {
        var session = await factory.CreateUserAsync();
        await Assert.That(await MeWithAsync(await TokenAsync(session.UserId, "SomosCotorra", Brand))).IsEqualTo(HttpStatusCode.Unauthorized);
        await Assert.That(await MeWithAsync(await TokenAsync(session.UserId, Brand, "SomosCotorra"))).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    // ---- 4. Errores ----

    [Test]
    public async Task Un_token_sin_emisor_ni_audiencia_se_rechaza()
    {
        var session = await factory.CreateUserAsync();
        await Assert.That(await MeWithAsync(await TokenAsync(session.UserId, "", ""))).IsEqualTo(HttpStatusCode.Unauthorized);
    }
}
