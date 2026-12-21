using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Common;

namespace SomosCotorra.Api.Auth.Idp;

/// <summary>
/// Admin API de Keycloak por HTTP con <c>client_credentials</c>. El token se cachea hasta poco antes de caducar. Los errores
/// no llevan correos, nombres, contraseñas ni el cuerpo de las respuestas: los fallos son <see cref="IdpAdminException"/> con
/// mensajes fijos y quien llama registra solo IDs.
/// </summary>
public sealed class KeycloakAdminClient(
    IHttpClientFactory httpFactory,
    IOptions<IdpAdminOptions> options,
    TimeProvider time) : IIdpAdminClient
{
    public const string HttpClientName = "idp-admin";

    // Margen para no usar un token a punto de caducar.
    private static readonly TimeSpan TokenMargin = TimeSpan.FromSeconds(30);

    private readonly SemaphoreSlim _tokenLock = new(1, 1);
    private string? _token;
    private DateTimeOffset _tokenExpires;

    private IdpAdminOptions Options => options.Value;

    private string Admin(string path) =>
        $"{Options.BaseUrl.TrimEnd('/')}/admin/realms/{Uri.EscapeDataString(Options.Realm)}{path}";

    public async Task<string> CreateUserAsync(string email, string displayName, string localUserId, CancellationToken ct)
    {
        var body = new JsonObject
        {
            ["username"] = email,
            ["email"] = email,
            ["enabled"] = true,
            ["emailVerified"] = false,
            ["attributes"] = new JsonObject
            {
                ["displayName"] = new JsonArray(displayName),
                ["cotorra_user_id"] = new JsonArray(localUserId),
            },
        };
        using var response = await SendAsync(HttpMethod.Post, Admin("/users"), body, ct);
        var location = response.Headers.Location?.Segments.LastOrDefault()?.Trim('/');
        if (string.IsNullOrEmpty(location)) throw new IdpAdminException("Keycloak no devolvió el id del usuario creado.");
        return location;
    }

    public async Task<string> CreateUserWithPasswordAsync(
        string email, string displayName, string localUserId, string password, CancellationToken ct)
    {
        var body = new JsonObject
        {
            ["username"] = email,
            ["email"] = email,
            ["enabled"] = true,
            // No hay SMTP: el correo se da por verificado porque la invitación ya acreditó a la persona (RF-29).
            ["emailVerified"] = true,
            ["attributes"] = Attributes(displayName, localUserId),
            ["credentials"] = new JsonArray(new JsonObject { ["type"] = "password", ["value"] = password, ["temporary"] = false }),
        };
        using var response = await SendAsync(HttpMethod.Post, Admin("/users"), body, ct);
        var location = response.Headers.Location?.Segments.LastOrDefault()?.Trim('/');
        if (string.IsNullOrEmpty(location)) throw new IdpAdminException("Keycloak no devolvió el id del usuario creado.");
        return location;
    }

    public async Task<string> CreateMigratedUserAsync(
        string email, string displayName, string localUserId, IdpImportedPassword? password, CancellationToken ct)
    {
        var body = new JsonObject
        {
            ["username"] = email,
            ["email"] = email,
            ["enabled"] = true,
            ["emailVerified"] = true,
            ["attributes"] = Attributes(displayName, localUserId),
        };
        if (password is not null) body["credentials"] = new JsonArray(PasswordCredential(password));
        using var response = await SendAsync(HttpMethod.Post, Admin("/users"), body, ct);
        var location = response.Headers.Location?.Segments.LastOrDefault()?.Trim('/');
        if (string.IsNullOrEmpty(location)) throw new IdpAdminException("Keycloak no devolvió el id del usuario creado.");
        return location;
    }

    public async Task SyncMigratedUserAsync(
        string idpUserId, string email, string displayName, string localUserId, IdpImportedPassword? password, CancellationToken ct)
    {
        var body = new JsonObject
        {
            ["username"] = email,
            ["email"] = email,
            ["attributes"] = Attributes(displayName, localUserId),
        };
        if (password is not null) body["credentials"] = new JsonArray(PasswordCredential(password));
        using var _ = await SendAsync(HttpMethod.Put, Admin($"/users/{Uri.EscapeDataString(idpUserId)}"), body, ct);
    }

    private static JsonObject Attributes(string displayName, string localUserId) => new()
    {
        ["displayName"] = new JsonArray(displayName),
        ["cotorra_user_id"] = new JsonArray(localUserId),
    };

    private static JsonObject PasswordCredential(IdpImportedPassword password)
    {
        // Defensa en profundidad: nunca se envía a Keycloak una credencial que no salga de un hash de Identity v3 válido.
        if (!password.IsValid()) throw new InvalidOperationException("La credencial importada no es válida y no se envía a Keycloak.");
        return PasswordBody(password);
    }

    private static JsonObject PasswordBody(IdpImportedPassword password) => new()
    {
        ["type"] = "password",
        ["secretData"] = password.SecretData,
        ["credentialData"] = password.CredentialData,
    };

    public async Task<IdpUser?> FindByAttributeAsync(string name, string value, CancellationToken ct)
    {
        var query = $"?q={Uri.EscapeDataString($"{name}:{value}")}&exact=true&max=2";
        var users = await ReadUsersAsync(Admin("/users" + query), ct);
        return users.Count == 1 ? users[0] : null;
    }

    public async Task<IdpUser?> GetUserAsync(string idpUserId, CancellationToken ct)
    {
        using var response = await SendAsync(HttpMethod.Get, Admin($"/users/{Uri.EscapeDataString(idpUserId)}"), null, ct, ignoreNotFound: true);
        if (response.StatusCode == HttpStatusCode.NotFound) return null;
        var node = await ReadJsonAsync<JsonObject>(response, ct);
        return ToUser(node) ?? throw new IdpAdminException("Keycloak devolvió una respuesta no válida.");
    }

    public async Task<IdpUser?> FindByEmailAsync(string email, CancellationToken ct)
    {
        var users = await ReadUsersAsync(Admin($"/users?email={Uri.EscapeDataString(email)}&exact=true&max=2"), ct);
        return users.Count == 1 ? users[0] : null;
    }

    public async Task UpdateUserAsync(string idpUserId, string? email, string? displayName, CancellationToken ct)
    {
        var path = Admin($"/users/{Uri.EscapeDataString(idpUserId)}");
        var body = new JsonObject();
        if (email is not null) { body["email"] = email; body["username"] = email; }
        if (displayName is not null)
        {
            // Keycloak 26 (perfil de usuario) rechaza con 400 un PUT que lleva «attributes» pero no el correo y, si lleva
            // «attributes», solo conserva los que van en él (comprobado con KeycloakRealTests): se lee el usuario y se reenvían
            // correo, nombre de usuario y todos los atributos con el nombre visible cambiado.
            using var read = await SendAsync(HttpMethod.Get, path, null, ct);
            var current = await ReadJsonAsync<JsonObject>(read, ct);
            var attributes = current["attributes"]?.DeepClone() as JsonObject ?? new JsonObject();
            attributes["displayName"] = new JsonArray(displayName);
            body["attributes"] = attributes;
            body["email"] ??= current["email"]?.DeepClone();
            body["username"] ??= current["username"]?.DeepClone();
        }
        using var _ = await SendAsync(HttpMethod.Put, path, body, ct);
    }

    public async Task SetPasswordCredentialAsync(string idpUserId, string password, CancellationToken ct)
    {
        var body = new JsonObject { ["type"] = "password", ["value"] = password, ["temporary"] = false };
        using var _ = await SendAsync(HttpMethod.Put, Admin($"/users/{Uri.EscapeDataString(idpUserId)}/reset-password"), body, ct);
    }

    public async Task DeleteUserAsync(string idpUserId, CancellationToken ct)
    {
        // Un 404 es «ya no existe»: el borrado es idempotente.
        using var _ = await SendAsync(HttpMethod.Delete, Admin($"/users/{Uri.EscapeDataString(idpUserId)}"), null, ct, ignoreNotFound: true);
    }

    public async Task LogoutSessionAsync(string sessionId, CancellationToken ct)
    {
        using var _ = await SendAsync(HttpMethod.Delete, Admin($"/sessions/{Uri.EscapeDataString(sessionId)}"), null, ct, ignoreNotFound: true);
    }

    public async Task LogoutUserAsync(string idpUserId, CancellationToken ct)
    {
        using var _ = await SendAsync(HttpMethod.Post, Admin($"/users/{Uri.EscapeDataString(idpUserId)}/logout"), null, ct, ignoreNotFound: true);
    }

    public async Task<IReadOnlyList<IdpSession>> ListUserSessionsAsync(string idpUserId, CancellationToken ct)
    {
        using var response = await SendAsync(HttpMethod.Get, Admin($"/users/{Uri.EscapeDataString(idpUserId)}/sessions"), null, ct);
        var nodes = await ReadJsonAsync<JsonArray>(response, ct);
        var sessions = new List<IdpSession>();
        foreach (var node in nodes)
        {
            var id = node?["id"]?.GetValue<string>();
            if (string.IsNullOrEmpty(id)) continue;
            var startMs = node?["start"]?.GetValue<long>() ?? 0;
            sessions.Add(new IdpSession(id, DateTimeOffset.FromUnixTimeMilliseconds(startMs)));
        }
        return sessions;
    }

    public Task<IReadOnlyList<IdpUser>> ListUsersAsync(int first, int max, CancellationToken ct) =>
        ReadUsersAsync(Admin($"/users?first={first}&max={max}"), ct);

    public async Task<IReadOnlyList<IdpCredential>> ListCredentialsAsync(string idpUserId, CancellationToken ct)
    {
        using var response = await SendAsync(HttpMethod.Get, Admin($"/users/{Uri.EscapeDataString(idpUserId)}/credentials"), null, ct);
        var nodes = await ReadJsonAsync<JsonArray>(response, ct);
        var credentials = new List<IdpCredential>();
        foreach (var node in nodes)
        {
            var id = node?["id"]?.GetValue<string>();
            var type = node?["type"]?.GetValue<string>();
            if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(type)) continue;
            // Nunca se lee secretData; de credentialData solo el contador de códigos de recuperación.
            DateTimeOffset? created = node?["createdDate"] is JsonValue date && date.TryGetValue<long>(out var ms) && ms > 0
                ? DateTimeOffset.FromUnixTimeMilliseconds(ms) : null;
            credentials.Add(new IdpCredential(id, type, node?["userLabel"]?.GetValue<string>(), created, RemainingCodes(node)));
        }
        return credentials;
    }

    public async Task DeleteCredentialAsync(string idpUserId, string credentialId, CancellationToken ct)
    {
        using var _ = await SendAsync(
            HttpMethod.Delete, Admin($"/users/{Uri.EscapeDataString(idpUserId)}/credentials/{Uri.EscapeDataString(credentialId)}"),
            null, ct, ignoreNotFound: true);
    }

    // credentialData llega como una cadena JSON; en los códigos de recuperación trae remainingCodes.
    private static int? RemainingCodes(JsonNode? credential)
    {
        if (credential?["type"]?.GetValue<string>() != "recovery-authn-codes") return null;
        try
        {
            var raw = credential["credentialData"]?.GetValue<string>();
            if (string.IsNullOrEmpty(raw)) return null;
            return JsonNode.Parse(raw)?["remainingCodes"]?.GetValue<int>();
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or FormatException)
        {
            return null;
        }
    }

    private async Task<IReadOnlyList<IdpUser>> ReadUsersAsync(string url, CancellationToken ct)
    {
        using var response = await SendAsync(HttpMethod.Get, url, null, ct);
        var nodes = await ReadJsonAsync<JsonArray>(response, ct);
        var users = new List<IdpUser>();
        foreach (var node in nodes)
            if (ToUser(node) is { } user) users.Add(user);
        return users;
    }

    private static IdpUser? ToUser(JsonNode? node)
    {
        var id = node?["id"]?.GetValue<string>();
        if (string.IsNullOrEmpty(id)) return null;
        var name = node?["attributes"]?["displayName"] is JsonArray { Count: > 0 } names ? names[0]?.GetValue<string>() : null;
        DateTimeOffset? created = node?["createdTimestamp"] is JsonValue ts && ts.TryGetValue<long>(out var ms) && ms > 0
            ? DateTimeOffset.FromUnixTimeMilliseconds(ms) : null;
        return new IdpUser(id, node?["email"]?.GetValue<string>(), name, node?["enabled"]?.GetValue<bool>() ?? true, created);
    }

    private async Task<T> ReadJsonAsync<T>(HttpResponseMessage response, CancellationToken ct) where T : JsonNode
    {
        try
        {
            return await response.Content.ReadFromJsonAsync<T>(ct)
                ?? throw new IdpAdminException("Keycloak devolvió una respuesta vacía.");
        }
        catch (JsonException ex)
        {
            throw new IdpAdminException("Keycloak devolvió una respuesta no válida.", ex);
        }
    }

    /// <summary>
    /// Envía la petición con el token de la cuenta de servicio. Convierte los fallos (red, tiempo agotado y estados de error)
    /// en <see cref="IdpAdminException"/>, sin incluir URL ni cuerpo.
    /// </summary>
    private async Task<HttpResponseMessage> SendAsync(
        HttpMethod method, string url, JsonNode? body, CancellationToken ct, bool ignoreNotFound = false)
    {
        var client = httpFactory.CreateClient(HttpClientName);
        for (var attempt = 0; ; attempt++)
        {
            var token = await GetTokenAsync(client, ct);
            using var request = new HttpRequestMessage(method, url);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            if (body is not null) request.Content = JsonContent.Create(body);

            HttpResponseMessage response;
            try
            {
                response = await client.SendAsync(request, ct);
            }
            catch (HttpRequestException ex)
            {
                throw new IdpAdminException("No se pudo contactar con Keycloak.", ex);
            }
            catch (OperationCanceledException ex) when (!ct.IsCancellationRequested)
            {
                throw new IdpAdminException("Keycloak no respondió a tiempo.", ex);
            }

            // Token revocado o caducado antes de tiempo: se descarta y se repite una vez.
            if (response.StatusCode == HttpStatusCode.Unauthorized && attempt == 0)
            {
                response.Dispose();
                InvalidateToken();
                continue;
            }
            if (response.IsSuccessStatusCode || (ignoreNotFound && response.StatusCode == HttpStatusCode.NotFound))
                return response;

            var status = (int)response.StatusCode;
            var (field, reason) = status == 400 ? await ReadValidationErrorAsync(response, ct) : (null, null);
            response.Dispose();
            throw new IdpAdminException($"Keycloak respondió {status}.", status: status, field: field, reason: reason);
        }
    }

    private static readonly System.Text.RegularExpressions.Regex Identifier = new("^[A-Za-z0-9_.-]{1,64}$", System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    /// <summary>
    /// De un 400 solo se conservan <c>field</c> y <c>errorMessage</c> (o <c>error</c>) si son identificadores fijos; el resto del cuerpo (que puede
    /// llevar el correo o el valor rechazado) se descarta.
    /// </summary>
    private static async Task<(string? Field, string? Reason)> ReadValidationErrorAsync(HttpResponseMessage response, CancellationToken ct)
    {
        try
        {
            var node = JsonNode.Parse(await response.Content.ReadAsStringAsync(ct));
            string? Fixed(string name) =>
                node?[name] is JsonValue v && v.TryGetValue<string>(out var text) && Identifier.IsMatch(text) ? text : null;
            var field = Fixed("field");
            var reason = Fixed("errorMessage") ?? Fixed("error");
            // Un rechazo de la política de contraseñas llega sin «field»: {"error":"invalidPasswordMinLengthMessage",…}.
            if (field is null && reason is not null && reason.StartsWith("invalidPassword", StringComparison.Ordinal)) field = "password";
            return (field, reason);
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or HttpRequestException)
        {
            return (null, null);
        }
    }

    private void InvalidateToken()
    {
        _token = null;
        _tokenExpires = DateTimeOffset.MinValue;
    }

    private async Task<string> GetTokenAsync(HttpClient client, CancellationToken ct)
    {
        if (_token is { } cached && time.GetUtcNow() < _tokenExpires) return cached;

        await _tokenLock.WaitAsync(ct);
        try
        {
            if (_token is { } again && time.GetUtcNow() < _tokenExpires) return again;

            var form = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "client_credentials",
                ["client_id"] = Options.ClientId,
                ["client_secret"] = Options.ClientSecret,
            });
            var url = $"{Options.BaseUrl.TrimEnd('/')}/realms/{Uri.EscapeDataString(Options.Realm)}/protocol/openid-connect/token";
            try
            {
                using var response = await client.PostAsync(url, form, ct);
                if (!response.IsSuccessStatusCode)
                    throw new IdpAdminException($"Keycloak rechazó el token de servicio ({(int)response.StatusCode}).");
                using var doc = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(ct), cancellationToken: ct);
                var token = doc.RootElement.TryGetProperty("access_token", out var t) ? t.GetString() : null;
                if (string.IsNullOrEmpty(token)) throw new IdpAdminException("Keycloak no devolvió el token de servicio.");
                var seconds = doc.RootElement.TryGetProperty("expires_in", out var e) && e.TryGetInt32(out var s) ? s : 60;
                _tokenExpires = time.GetUtcNow().AddSeconds(seconds) - TokenMargin;
                _token = token;
                return token;
            }
            catch (HttpRequestException ex)
            {
                throw new IdpAdminException("No se pudo contactar con Keycloak.", ex);
            }
            catch (JsonException ex)
            {
                throw new IdpAdminException("Keycloak devolvió una respuesta no válida.", ex);
            }
            catch (OperationCanceledException ex) when (!ct.IsCancellationRequested)
            {
                throw new IdpAdminException("Keycloak no respondió a tiempo.", ex);
            }
        }
        finally
        {
            _tokenLock.Release();
        }
    }
}
