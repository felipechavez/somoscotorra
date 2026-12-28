using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using SomosCotorra.Api.Common;

namespace SomosCotorra.Api.Auth.Idp;

/// <summary>Fallo de <c>idp-admin recovery</c>. El mensaje es fijo: sin URL, cuerpos ni valores de la configuración.</summary>
public sealed class RecoveryException(string message) : Exception(message);

/// <summary>
/// Admin API de Keycloak para <c>idp-admin recovery</c> (plan 015), con el administrador del realm <c>master</c> que se le da
/// por entorno. Aparte de <see cref="KeycloakAdminClient"/> a propósito: la cuenta <c>cotorra-admin</c> no gana permisos.
/// </summary>
internal sealed class RecoveryAdminApi(HttpClient http, IdpAdminOptions idp, RecoveryOptions credential)
{
    public const string HttpClientName = "idp-recovery";

    private string? _token;

    private string Base => idp.BaseUrl.TrimEnd('/');

    /// <summary>GET de una ruta relativa al realm (<c>""</c> es el propio realm).</summary>
    public async Task<T> GetAsync<T>(string path, CancellationToken ct) where T : JsonNode
    {
        using var response = await SendAsync(HttpMethod.Get, path, null, ct);
        return Parse(await ReadAsync(response, ct)) as T ?? throw Unreadable();
    }

    public async Task WriteAsync(HttpMethod method, string path, JsonNode? body, CancellationToken ct)
    {
        using var _ = await SendAsync(method, path, body, ct);
    }

    public static RecoveryException Unreadable() => new("Keycloak devolvió una respuesta no válida.");

    private async Task<HttpResponseMessage> SendAsync(HttpMethod method, string path, JsonNode? body, CancellationToken ct)
    {
        var url = $"{Base}/admin/realms/{Uri.EscapeDataString(idp.Realm)}{path}";
        var renewed = false;
        while (true)
        {
            _token ??= await LoginAsync(ct);
            using var request = new HttpRequestMessage(method, url);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _token);
            if (body is not null) request.Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");
            var response = await CallAsync(request, ct);
            if (response.IsSuccessStatusCode) return response;
            var status = (int)response.StatusCode;
            response.Dispose();
            // El token del realm master dura poco: ante un 401 se pide otro, una vez.
            if (status != (int)HttpStatusCode.Unauthorized || renewed)
                throw new RecoveryException($"Keycloak rechazó la petición (estado {status}).");
            renewed = true;
            _token = null;
        }
    }

    private async Task<string> LoginAsync(CancellationToken ct)
    {
        var form = credential.UsesServiceAccount
            ? new Dictionary<string, string>
            {
                ["grant_type"] = "client_credentials",
                ["client_id"] = credential.AdminClientId,
                ["client_secret"] = credential.AdminClientSecret,
            }
            : new Dictionary<string, string>
            {
                ["grant_type"] = "password",
                ["client_id"] = "admin-cli",
                ["username"] = credential.AdminUsername,
                ["password"] = credential.AdminPassword,
            };
        using var request = new HttpRequestMessage(HttpMethod.Post, $"{Base}/realms/master/protocol/openid-connect/token")
        {
            Content = new FormUrlEncodedContent(form),
        };
        using var response = await CallAsync(request, ct);
        if (!response.IsSuccessStatusCode)
            throw new RecoveryException($"no se pudo entrar en Keycloak (estado {(int)response.StatusCode}).");
        var token = (Parse(await ReadAsync(response, ct)) as JsonObject)?["access_token"];
        return token is JsonValue value && value.TryGetValue<string>(out var text) && text.Length > 0 ? text : throw Unreadable();
    }

    private async Task<HttpResponseMessage> CallAsync(HttpRequestMessage request, CancellationToken ct)
    {
        try
        {
            return await http.SendAsync(request, ct);
        }
        catch (HttpRequestException)
        {
            throw new RecoveryException("no se pudo conectar con Keycloak.");
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new RecoveryException("Keycloak no respondió a tiempo.");
        }
    }

    private static async Task<string> ReadAsync(HttpResponseMessage response, CancellationToken ct) =>
        await response.Content.ReadAsStringAsync(ct);

    private static JsonNode? Parse(string text)
    {
        try
        {
            return JsonNode.Parse(text);
        }
        catch (JsonException)
        {
            throw Unreadable();
        }
    }
}
