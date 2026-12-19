using System.Net;
using System.Web;
using Microsoft.AspNetCore.Mvc.Testing;

namespace SomosCotorra.Api.Tests.Support;

/// <summary>Resultado de <c>GET /api/auth/oidc/start</c>: la respuesta, la petición de autorización y las cookies de correlación.</summary>
public sealed record StartedFlow(HttpResponseMessage Response, Dictionary<string, string> AuthRequest, string Cookies)
{
    public string State => AuthRequest.GetValueOrDefault("state") ?? "";
}

/// <summary>
/// Ejecuta el flujo OIDC completo contra la API y el <see cref="FakeOidcProvider"/>, sin Keycloak: <c>start</c>, lectura de la
/// petición de autorización (en el cuerpo PAR o en la URL), registro del código con los claims de la prueba y callback con las
/// cookies de correlación. Los clientes no siguen redirecciones ni guardan cookies: lo ve todo la prueba.
/// </summary>
public sealed class OidcFlow(ApiFactory factory, FakeOidcProvider idp)
{
    public HttpClient CreateClient() => factory.CreateClient(new WebApplicationFactoryClientOptions
    {
        HandleCookies = false,
        AllowAutoRedirect = false,
    });

    public async Task<StartedFlow> StartAsync(HttpClient http, string query = "", string? refreshCookie = null)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, "/api/auth/oidc/start" + (query.Length > 0 ? "?" + query : ""));
        if (refreshCookie is not null) request.Headers.Add("Cookie", $"somoscotorra_refresh={refreshCookie}");
        var response = await http.SendAsync(request);
        var authRequest = new Dictionary<string, string>();
        if (response.StatusCode == HttpStatusCode.Redirect && response.Headers.Location is { } location
            && location.ToString().StartsWith(idp.AuthorizationEndpoint, StringComparison.Ordinal))
        {
            foreach (var key in HttpUtility.ParseQueryString(location.Query).AllKeys.OfType<string>())
                authRequest[key] = HttpUtility.ParseQueryString(location.Query)[key]!;
            // Con PAR la URL solo lleva client_id y request_uri; el resto va en el cuerpo de la petición PAR.
            if (authRequest.TryGetValue("request_uri", out var requestUri) && idp.ParRequests.TryGetValue(requestUri, out var par))
                foreach (var (key, value) in par) authRequest[key] = value;
        }
        return new StartedFlow(response, authRequest, CookiesOf(response));
    }

    /// <summary>Registra el código con el nonce y el PKCE de la petición y llama al callback.</summary>
    public Task<HttpResponseMessage> CallbackAsync(
        HttpClient http, StartedFlow started, IdTokenSpec spec, string? refreshCookie = null, string? state = null,
        string? extraQuery = null)
    {
        spec = spec with
        {
            Nonce = spec.Nonce ?? started.AuthRequest.GetValueOrDefault("nonce"),
            CodeChallenge = spec.CodeChallenge ?? started.AuthRequest.GetValueOrDefault("code_challenge"),
        };
        var code = idp.RegisterCode(spec);
        return CallbackWithCodeAsync(http, started, code, refreshCookie, state, extraQuery);
    }

    public async Task<HttpResponseMessage> CallbackWithCodeAsync(
        HttpClient http, StartedFlow started, string code, string? refreshCookie = null, string? state = null,
        string? extraQuery = null)
    {
        var url = $"/api/auth/oidc/callback?code={Uri.EscapeDataString(code)}&state={Uri.EscapeDataString(state ?? started.State)}"
            + (string.IsNullOrEmpty(extraQuery) ? "" : "&" + extraQuery);
        var request = new HttpRequestMessage(HttpMethod.Get, url);
        var cookies = started.Cookies;
        if (refreshCookie is not null) cookies += $"; somoscotorra_refresh={refreshCookie}";
        if (cookies.Length > 0) request.Headers.Add("Cookie", cookies);
        return await http.SendAsync(request);
    }

    /// <summary>Flujo completo en una llamada: <c>start</c> y callback con un id_token válido salvo lo que cambie <paramref name="spec"/>.</summary>
    public async Task<(StartedFlow Started, HttpResponseMessage Callback)> RunAsync(
        HttpClient http, IdTokenSpec spec, string query = "", string? refreshCookie = null)
    {
        var started = await StartAsync(http, query, refreshCookie);
        var callback = await CallbackAsync(http, started, spec, refreshCookie);
        return (started, callback);
    }

    /// <summary>Cookies «nombre=valor» que establece una respuesta, sin las que borra (caducadas).</summary>
    public static string CookiesOf(HttpResponseMessage response) =>
        response.Headers.TryGetValues("Set-Cookie", out var values)
            ? string.Join("; ", values.Where(v => !IsDeletion(v)).Select(v => v.Split(';')[0]))
            : "";

    public static bool IsDeletion(string setCookie) =>
        setCookie.Contains("expires=Thu, 01 Jan 1970", StringComparison.OrdinalIgnoreCase)
        || setCookie.Split(';')[0].EndsWith('=');
}
