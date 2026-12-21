using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace SomosCotorra.Api.Tests.Support;

/// <summary>
/// Navegador mínimo contra las pantallas HTML de Keycloak (tema por defecto): sigue redirecciones a mano, guarda las cookies y
/// envía formularios. Sirve para comprobar el flujo de código con PKCE sin un navegador real (lo que necesita JavaScript, como
/// el registro de una passkey, no se puede completar aquí).
/// </summary>
public sealed partial class KeycloakBrowser : IDisposable
{
    private readonly SharedKeycloak _kc;
    private readonly HttpClient _http;
    // Keycloak marca sus cookies como Secure aunque sea por http (entorno de prueba): el CookieContainer no las enviaría.
    private readonly Dictionary<string, string> _jar = new();
    private readonly string _redirectUri = $"{SharedKeycloak.WebOrigin}/api/auth/oidc/callback";
    private string _verifier = string.Empty;
    private string _state = string.Empty;

    public KeycloakBrowser(SharedKeycloak kc)
    {
        _kc = kc;
        _http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false });
    }

    /// <summary>Resultado de avanzar: una página HTML (<see cref="Html"/>) o el callback final (<see cref="Callback"/>).</summary>
    public sealed record Step(string? Html, Uri? Callback, string Url)
    {
        public string? Query(string name) =>
            Callback is null ? null : System.Web.HttpUtility.ParseQueryString(Callback.Query)[name];
    }

    public Task<Step> StartAsync(string? extraQuery = null, string acrValues = "2", string clientId = SharedKeycloak.ApiClientId)
    {
        _verifier = Base64Url(RandomNumberGenerator.GetBytes(32));
        _state = Base64Url(RandomNumberGenerator.GetBytes(12));
        var challenge = Base64Url(SHA256.HashData(Encoding.ASCII.GetBytes(_verifier)));
        var url = $"{_kc.AuthUrl}?client_id={clientId}&response_type=code&scope=openid&redirect_uri={Uri.EscapeDataString(_redirectUri)}"
            + $"&state={_state}&nonce={Base64Url(RandomNumberGenerator.GetBytes(8))}&code_challenge={challenge}&code_challenge_method=S256"
            + (acrValues.Length > 0 ? $"&acr_values={acrValues}" : "")
            + (extraQuery is null ? "" : "&" + extraQuery);
        return GetAsync(url);
    }

    public Task<Step> GetAsync(string url) => FollowAsync(null, url);

    private async Task<HttpResponseMessage> SendAsync(HttpMethod method, string url, HttpContent? content = null)
    {
        using var request = new HttpRequestMessage(method, url) { Content = content };
        if (_jar.Count > 0) request.Headers.TryAddWithoutValidation("Cookie", string.Join("; ", _jar.Select(c => $"{c.Key}={c.Value}")));
        var response = await _http.SendAsync(request);
        if (response.Headers.TryGetValues("Set-Cookie", out var cookies))
            foreach (var cookie in cookies)
            {
                var parts = cookie.Split(';');
                var pair = parts[0].Split('=', 2);
                var expired = parts.Any(p => p.Trim().Equals("Max-Age=0", StringComparison.OrdinalIgnoreCase));
                if (pair.Length == 2 && pair[1].Length > 0 && !expired) _jar[pair[0].Trim()] = pair[1];
                else _jar.Remove(pair[0].Trim());
            }
        return response;
    }

    /// <summary>Envía el primer formulario de la página cuyo marcado contenga <paramref name="formMarker"/> (o el primero).</summary>
    public async Task<Step> SubmitAsync(Step page, Dictionary<string, string> fields, string? formMarker = null)
    {
        var html = page.Html ?? throw new InvalidOperationException("No hay página que enviar.");
        var form = Forms(html).FirstOrDefault(f => formMarker is null || f.Contains(formMarker, StringComparison.Ordinal))
            ?? throw new InvalidOperationException("No hay formulario.");
        var action = WebUtility.HtmlDecode(ActionRegex().Match(form).Groups[1].Value);
        var values = new Dictionary<string, string>();
        foreach (Match input in InputRegex().Matches(form))
        {
            var tag = input.Value;
            var name = AttrRegex("name").Match(tag).Groups[1].Value;
            if (name.Length == 0) continue;
            var type = AttrRegex("type").Match(tag).Groups[1].Value;
            if (type is "submit" or "button" or "checkbox") continue;
            values[name] = WebUtility.HtmlDecode(AttrRegex("value").Match(tag).Groups[1].Value);
        }
        foreach (var (k, v) in fields) values[k] = v;
        var target = new Uri(new Uri(page.Url), action).AbsoluteUri;
        return await FollowAsync(await SendAsync(HttpMethod.Post, target, new FormUrlEncodedContent(values)), target);
    }

    private async Task<Step> FollowAsync(HttpResponseMessage? response, string url)
    {
        response ??= await SendAsync(HttpMethod.Get, url);
        for (var hops = 0; hops < 15; hops++)
        {
            var status = (int)response.StatusCode;
            if (status is >= 300 and < 400 && response.Headers.Location is { } location)
            {
                var next = new Uri(new Uri(url), location);
                if (next.AbsoluteUri.StartsWith(_redirectUri, StringComparison.Ordinal)) return new Step(null, next, next.AbsoluteUri);
                url = next.AbsoluteUri;
                response.Dispose();
                response = await SendAsync(HttpMethod.Get, url);
                continue;
            }
            var html = await response.Content.ReadAsStringAsync();
            response.Dispose();
            return new Step(html, null, url);
        }
        throw new InvalidOperationException("Demasiadas redirecciones.");
    }

    /// <summary>Canjea el código del callback (con el verificador PKCE) y devuelve el id_token decodificado.</summary>
    public async Task<JsonElement> ExchangeAsync(Step callback)
    {
        var code = callback.Query("code") ?? throw new InvalidOperationException("El callback no trae código.");
        if (callback.Query("state") != _state) throw new InvalidOperationException("state distinto.");
        using var response = await SendAsync(HttpMethod.Post, _kc.TokenUrl, new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "authorization_code", ["code"] = code, ["redirect_uri"] = _redirectUri, ["client_id"] = SharedKeycloak.ApiClientId,
            ["client_secret"] = _kc.ApiSecret, ["code_verifier"] = _verifier,
        }));
        var body = await response.Content.ReadAsStringAsync();
        if (!response.IsSuccessStatusCode) throw new InvalidOperationException($"El intercambio falló ({(int)response.StatusCode}).");
        using var doc = JsonDocument.Parse(body);
        return Decode(doc.RootElement.GetProperty("id_token").GetString()!);
    }

    public static JsonElement Decode(string jwt)
    {
        var payload = jwt.Split('.')[1].Replace('-', '+').Replace('_', '/');
        payload = payload.PadRight(payload.Length + (4 - payload.Length % 4) % 4, '=');
        return JsonDocument.Parse(Convert.FromBase64String(payload)).RootElement.Clone();
    }

    /// <summary>Código TOTP de 6 dígitos (HMAC-SHA1, 30 s) con la clave guardada en Keycloak (los bytes UTF-8 del valor).</summary>
    public static string Totp(string secret, DateTimeOffset? at = null)
    {
        var counter = (at ?? DateTimeOffset.UtcNow).ToUnixTimeSeconds() / 30;
        var message = new byte[8];
        for (var i = 7; i >= 0; i--) { message[i] = (byte)(counter & 0xff); counter >>= 8; }
        var hash = HMACSHA1.HashData(Encoding.UTF8.GetBytes(secret), message);
        var offset = hash[^1] & 0x0f;
        var binary = ((hash[offset] & 0x7f) << 24) | (hash[offset + 1] << 16) | (hash[offset + 2] << 8) | hash[offset + 3];
        return (binary % 1_000_000).ToString("D6");
    }

    public static string Base64Url(byte[] data) => Convert.ToBase64String(data).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static IEnumerable<string> Forms(string html) => FormRegex().Matches(html).Select(m => m.Value);

    [GeneratedRegex("<form\\b.*?</form>", RegexOptions.Singleline | RegexOptions.IgnoreCase)]
    private static partial Regex FormRegex();

    [GeneratedRegex("<form\\b[^>]*\\baction=\"([^\"]*)\"", RegexOptions.IgnoreCase)]
    private static partial Regex ActionRegex();

    [GeneratedRegex("<input\\b[^>]*>", RegexOptions.IgnoreCase)]
    private static partial Regex InputRegex();

    private static Regex AttrRegex(string name) => new($"\\b{name}=\"([^\"]*)\"", RegexOptions.IgnoreCase);

    public void Dispose() => _http.Dispose();
}
