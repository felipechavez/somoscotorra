using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace SomosCotorra.Api.Tests.Support;

/// <summary>Lo que el doble pone en el id_token de un código. Los nulos toman el valor correcto por defecto.</summary>
public sealed record IdTokenSpec
{
    public required string Sub { get; init; }
    public string? Email { get; init; }
    public string? DisplayName { get; init; }
    public string? Sid { get; init; } = Guid.NewGuid().ToString();

    /// <summary>Nivel de autenticación. «2» (contraseña y segundo factor) por defecto; null lo omite.</summary>
    public string? Acr { get; init; } = "2";

    /// <summary>Instante de la autenticación. Por defecto, ahora.</summary>
    public DateTimeOffset? AuthTime { get; init; }
    public bool OmitAuthTime { get; init; }

    public string? Issuer { get; init; }
    public string? Audience { get; init; }
    public string? Nonce { get; init; }

    /// <summary>Firma con una clave que no es la publicada en el JWKS.</summary>
    public bool SignWithOtherKey { get; init; }

    /// <summary>El PKCE de la petición de autorización; el doble lo comprueba al canjear el código.</summary>
    public string? CodeChallenge { get; init; }
}

/// <summary>
/// Doble de Keycloak para las pruebas de la API: descubrimiento, JWKS, PAR opcional y canje de códigos en un Kestrel real
/// en un puerto libre. Firma los id_token con una RSA de 2048 bits generada en la prueba. No es un servidor de autorización:
/// solo canjea los códigos que la prueba registra.
/// </summary>
public sealed class FakeOidcProvider : IAsyncDisposable
{
    public const string ClientId = "cotorra-api";
    /// <summary>Secreto de cliente de la prueba: se genera en cada ejecución (nunca un valor escrito en el código).</summary>
    public static readonly string ClientSecret = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
    private static readonly string AdminSecret = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
    public const string RedirectUri = "http://localhost/api/auth/oidc/callback";

    private readonly WebApplication _app;
    private readonly RsaSecurityKey _key = new(RSA.Create(2048)) { KeyId = "fake-key-1" };
    private readonly RsaSecurityKey _otherKey = new(RSA.Create(2048)) { KeyId = "fake-key-1" };
    private readonly ConcurrentDictionary<string, IdTokenSpec> _codes = new();

    /// <summary>Cuerpos de las peticiones PAR recibidas, por <c>request_uri</c>.</summary>
    public ConcurrentDictionary<string, Dictionary<string, string>> ParRequests { get; } = new();

    /// <summary>Peticiones al endpoint de token (campos del formulario).</summary>
    public ConcurrentQueue<Dictionary<string, string>> TokenRequests { get; } = new();

    public bool UsesPar { get; }
    public string BaseUrl { get; }
    public string Issuer => $"{BaseUrl}/realms/cotorra";
    public string MetadataAddress => $"{Issuer}/.well-known/openid-configuration";
    public string AuthorizationEndpoint => $"{Issuer}/protocol/openid-connect/auth";

    private FakeOidcProvider(WebApplication app, string baseUrl, bool usesPar)
    {
        _app = app;
        BaseUrl = baseUrl;
        UsesPar = usesPar;
    }

    public static async Task<FakeOidcProvider> StartAsync(bool par = true)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        var app = builder.Build();
        FakeOidcProvider? self = null;
        app.Map("/{**path}", (HttpContext http) => self!.HandleAsync(http));
        await app.StartAsync();
        var address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First();
        self = new FakeOidcProvider(app, address.TrimEnd('/'), par);
        return self;
    }

    /// <summary>Configura una <see cref="ApiFactory"/> para hablar con este doble (modo <paramref name="mode"/>).</summary>
    public void Configure(ApiFactory factory, string mode)
    {
        factory.Settings["Auth:Mode"] = mode;
        factory.Settings["Oidc:Authority"] = Issuer;
        factory.Settings["Oidc:MetadataAddress"] = MetadataAddress;
        factory.Settings["Oidc:RedirectUri"] = RedirectUri;
        factory.Settings["Oidc:ClientId"] = ClientId;
        factory.Settings["Oidc:ClientSecret"] = ClientSecret;
        factory.Settings["IdpAdmin:BaseUrl"] = $"{BaseUrl}/idp";
        factory.Settings["IdpAdmin:Realm"] = "cotorra";
        factory.Settings["IdpAdmin:ClientId"] = "cotorra-admin";
        factory.Settings["IdpAdmin:ClientSecret"] = AdminSecret;
        factory.Settings["Auth:CookieSecure"] = "false";
    }

    /// <summary>Registra un código de un solo uso que el endpoint de token canjeará por un id_token con esos datos.</summary>
    public string RegisterCode(IdTokenSpec spec)
    {
        var code = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
        _codes[code] = spec;
        return code;
    }

    private async Task HandleAsync(HttpContext http)
    {
        var path = http.Request.Path.Value ?? "";
        if (path.EndsWith("/.well-known/openid-configuration", StringComparison.Ordinal))
        {
            var doc = new Dictionary<string, object?>
            {
                ["issuer"] = Issuer,
                ["authorization_endpoint"] = AuthorizationEndpoint,
                ["token_endpoint"] = $"{Issuer}/protocol/openid-connect/token",
                ["jwks_uri"] = $"{Issuer}/protocol/openid-connect/certs",
                ["response_types_supported"] = new[] { "code" },
                ["subject_types_supported"] = new[] { "public" },
                ["id_token_signing_alg_values_supported"] = new[] { "RS256" },
                ["code_challenge_methods_supported"] = new[] { "S256" },
                ["token_endpoint_auth_methods_supported"] = new[] { "client_secret_post", "client_secret_basic" },
            };
            if (UsesPar) doc["pushed_authorization_request_endpoint"] = $"{Issuer}/protocol/openid-connect/ext/par/request";
            await Json(http, doc);
        }
        else if (path.EndsWith("/protocol/openid-connect/certs", StringComparison.Ordinal))
        {
            var jwk = JsonWebKeyConverter.ConvertFromRSASecurityKey(_key);
            await Json(http, new { keys = new[] { new { kty = jwk.Kty, use = "sig", alg = "RS256", kid = jwk.Kid, n = jwk.N, e = jwk.E } } });
        }
        else if (path.EndsWith("/ext/par/request", StringComparison.Ordinal) && http.Request.Method == "POST")
        {
            var form = await ReadForm(http);
            var requestUri = $"urn:ietf:params:oauth:request_uri:{Guid.NewGuid():N}";
            ParRequests[requestUri] = form;
            http.Response.StatusCode = StatusCodes.Status201Created;
            await Json(http, new { request_uri = requestUri, expires_in = 60 });
        }
        else if (path.EndsWith("/protocol/openid-connect/token", StringComparison.Ordinal) && http.Request.Method == "POST")
        {
            await TokenAsync(http);
        }
        else
        {
            http.Response.StatusCode = StatusCodes.Status404NotFound;
        }
    }

    private async Task TokenAsync(HttpContext http)
    {
        var form = await ReadForm(http);
        TokenRequests.Enqueue(form);
        var secret = form.GetValueOrDefault("client_secret");
        if (secret != ClientSecret || form.GetValueOrDefault("client_id") != ClientId
            || form.GetValueOrDefault("grant_type") != "authorization_code"
            || !_codes.TryRemove(form.GetValueOrDefault("code") ?? "", out var spec))
        {
            http.Response.StatusCode = StatusCodes.Status400BadRequest;
            await Json(http, new { error = "invalid_grant" });
            return;
        }
        if (spec.CodeChallenge is { } challenge && Challenge(form.GetValueOrDefault("code_verifier")) != challenge)
        {
            http.Response.StatusCode = StatusCodes.Status400BadRequest;
            await Json(http, new { error = "invalid_grant", error_description = "PKCE" });
            return;
        }
        await Json(http, new
        {
            access_token = Guid.NewGuid().ToString("N"),
            token_type = "Bearer",
            expires_in = 300,
            id_token = IdToken(spec),
        });
    }

    private static string Challenge(string? verifier) =>
        Base64Url(SHA256.HashData(Encoding.ASCII.GetBytes(verifier ?? "")));

    private static string Base64Url(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private string IdToken(IdTokenSpec spec)
    {
        var now = DateTimeOffset.UtcNow;
        var claims = new Dictionary<string, object>
        {
            ["sub"] = spec.Sub,
            ["azp"] = ClientId,
            ["iat"] = now.ToUnixTimeSeconds(),
        };
        if (spec.Nonce is not null) claims["nonce"] = spec.Nonce;
        if (spec.Email is not null) claims["email"] = spec.Email;
        if (spec.DisplayName is not null) claims["display_name"] = spec.DisplayName;
        if (spec.Sid is not null) claims["sid"] = spec.Sid;
        if (spec.Acr is not null) claims["acr"] = spec.Acr;
        if (!spec.OmitAuthTime) claims["auth_time"] = (spec.AuthTime ?? now).ToUnixTimeSeconds();
        var descriptor = new SecurityTokenDescriptor
        {
            Issuer = spec.Issuer ?? Issuer,
            Audience = spec.Audience ?? ClientId,
            Expires = now.AddMinutes(5).UtcDateTime,
            NotBefore = now.AddSeconds(-1).UtcDateTime,
            Claims = claims,
            SigningCredentials = new SigningCredentials(spec.SignWithOtherKey ? _otherKey : _key, SecurityAlgorithms.RsaSha256),
        };
        return new JsonWebTokenHandler().CreateToken(descriptor);
    }

    private static async Task<Dictionary<string, string>> ReadForm(HttpContext http)
    {
        var form = await http.Request.ReadFormAsync();
        return form.ToDictionary(kv => kv.Key, kv => kv.Value.ToString());
    }

    private static Task Json(HttpContext http, object value)
    {
        http.Response.ContentType = "application/json";
        return http.Response.WriteAsync(JsonSerializer.Serialize(value));
    }

    public async ValueTask DisposeAsync()
    {
        await _app.StopAsync();
        await _app.DisposeAsync();
        _key.Rsa.Dispose();
        _otherKey.Rsa.Dispose();
    }
}
