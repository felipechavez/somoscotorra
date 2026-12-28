using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using DotNet.Testcontainers.Builders;
using DotNet.Testcontainers.Configurations;
using DotNet.Testcontainers.Containers;

namespace SomosCotorra.Api.Tests.Support;

/// <summary>
/// Un único Keycloak 26.8.2 real (la imagen oficial fijada por digest, la misma versión que construye
/// <c>infra/keycloak.Dockerfile</c>) con el realm de Cotorra importado y la contraseña directa habilitada SOLO en este realm de
/// prueba (<see cref="DirectClientId"/>): en el realm real el flujo <c>cotorra direct grant</c> deniega todo. Los secretos se
/// generan en cada ejecución. El tema propio no se carga: las pantallas son las del tema por defecto.
/// </summary>
public sealed class SharedKeycloak
{
    // Debe coincidir con infra/keycloak.Dockerfile.
    private const string Image =
        "quay.io/keycloak/keycloak:26.8.2@sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43";

    public const string Realm = "cotorra";
    public const string DirectClientId = "cotorra-test-direct";
    public const string AdminClientId = "cotorra-admin";
    public const string ApiClientId = "cotorra-api";

    /// <summary>Origen público ficticio de la web: el callback nunca se sigue, solo se lee su Location.</summary>
    public const string WebOrigin = "http://cotorra.test";

    private static readonly Lazy<Task<SharedKeycloak>> Instance = new(StartAsync);

    public static Task<SharedKeycloak> GetAsync() => Instance.Value;

    /// <summary>Contraseña del administrador inicial del contenedor (generada en cada ejecución).</summary>
    public string BootstrapPassword { get; } = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));

    /// <summary>Base de la Admin API y del realm, p. ej. <c>http://127.0.0.1:49152/idp</c>.</summary>
    public string BaseUrl { get; private set; } = string.Empty;
    public string AdminSecret { get; } = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));
    public string ApiSecret { get; } = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));
    private IContainer Container { get; set; } = null!;

    public string RealmUrl => $"{BaseUrl}/realms/{Realm}";
    public string TokenUrl => $"{RealmUrl}/protocol/openid-connect/token";
    public string AuthUrl => $"{RealmUrl}/protocol/openid-connect/auth";
    public string AdminUrl => $"{BaseUrl}/admin/realms/{Realm}";

    private static async Task<SharedKeycloak> StartAsync()
    {
        var kc = new SharedKeycloak();
        var realm = BuildRealm(kc);
        // Carpeta propia y nueva para el realm generado (contiene secretos de prueba): se borra al terminar el proceso.
        var dir = Directory.CreateDirectory(Path.Combine(Path.GetTempPath(), "cotorra-kc-" + Guid.NewGuid().ToString("N")));
        var realmFile = Path.Combine(dir.FullName, "realm-cotorra.json");
        await File.WriteAllTextAsync(realmFile, realm.ToJsonString());
        AppDomain.CurrentDomain.ProcessExit += (_, _) => { try { dir.Delete(true); } catch (IOException) { } };
        var container = new ContainerBuilder(Image)
            .WithEnvironment("KC_BOOTSTRAP_ADMIN_USERNAME", "bootstrap")
            .WithEnvironment("KC_BOOTSTRAP_ADMIN_PASSWORD", kc.BootstrapPassword)
            .WithEnvironment("KC_HTTP_RELATIVE_PATH", "/idp")
            .WithEnvironment("KC_HEALTH_ENABLED", "true")
            .WithEnvironment("KC_HOSTNAME_STRICT", "false")
            .WithBindMount(dir.FullName, "/opt/keycloak/data/import", AccessMode.ReadOnly)
            .WithPortBinding(8080, true)
            .WithPortBinding(9000, true)
            .WithCommand("start-dev", "--import-realm")
            .WithWaitStrategy(Wait.ForUnixContainer().UntilHttpRequestIsSucceeded(r => r.ForPort(9000).ForPath("/idp/health/ready")))
            .Build();
        await container.StartAsync();
        kc.Container = container;
        kc.BaseUrl = $"http://{container.Hostname}:{container.GetMappedPublicPort(8080)}/idp";
        return kc;
    }

    /// <summary>El realm del repositorio con los secretos sustituidos, sin tema propio y con la contraseña directa solo para pruebas.</summary>
    private static JsonNode BuildRealm(SharedKeycloak kc)
    {
        var text = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "realm-cotorra.json"))
            .Replace("${WEB_ORIGIN}", WebOrigin)
            .Replace("${OIDC_CLIENT_SECRET}", kc.ApiSecret)
            .Replace("${IDP_ADMIN_CLIENT_SECRET}", kc.AdminSecret)
            .Replace("${WEBAUTHN_RP_ID}", "localhost");
        var realm = JsonNode.Parse(text)!.AsObject();
        realm.Remove("loginTheme");
        realm["sslRequired"] = "none";
        // Sin límites de fuerza bruta en las pruebas (se comprueban en las e2e): cada prueba entra varias veces.
        realm["bruteForceProtected"] = false;

        // Flujo de contraseña directa SOLO en el realm de prueba, para un cliente propio.
        realm["authenticationFlows"]!.AsArray().Add(JsonNode.Parse("""
            {"alias":"test direct grant","providerId":"basic-flow","topLevel":true,"builtIn":false,"authenticationExecutions":[
              {"authenticator":"direct-grant-validate-username","requirement":"REQUIRED","priority":10,"authenticatorFlow":false,"userSetupAllowed":false},
              {"authenticator":"direct-grant-validate-password","requirement":"REQUIRED","priority":20,"authenticatorFlow":false,"userSetupAllowed":false}]}
            """));
        realm["directGrantFlow"] = "test direct grant";
        realm["clients"]!.AsArray().Add(JsonNode.Parse($$"""
            {"clientId":"{{DirectClientId}}","enabled":true,"protocol":"openid-connect","publicClient":true,
             "standardFlowEnabled":false,"directAccessGrantsEnabled":true,"fullScopeAllowed":false}
            """));
        return realm;
    }

    // ---- Admin API en bruto, con el token de la cuenta de servicio de la API (los mismos permisos mínimos) ----------------

    private readonly SemaphoreSlim _lock = new(1, 1);
    private string? _token;
    private DateTimeOffset _tokenExpires;

    public HttpClient NewHttp() => new(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false });

    public async Task<string> ServiceTokenAsync()
    {
        await _lock.WaitAsync();
        try
        {
            if (_token is not null && DateTimeOffset.UtcNow < _tokenExpires) return _token;
            using var http = NewHttp();
            using var response = await http.PostAsync(TokenUrl, new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "client_credentials", ["client_id"] = AdminClientId, ["client_secret"] = AdminSecret,
            }));
            response.EnsureSuccessStatusCode();
            using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            _token = doc.RootElement.GetProperty("access_token").GetString()!;
            _tokenExpires = DateTimeOffset.UtcNow.AddSeconds(doc.RootElement.GetProperty("expires_in").GetInt32() - 20);
            return _token;
        }
        finally { _lock.Release(); }
    }

    /// <summary>Petición a la Admin API (ruta relativa a <c>/admin/realms/cotorra</c>). Devuelve estado y cuerpo.</summary>
    public async Task<(int Status, string Body, HttpResponseMessage Response)> AdminAsync(HttpMethod method, string path, JsonNode? body = null)
    {
        using var http = NewHttp();
        using var request = new HttpRequestMessage(method, AdminUrl + path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", await ServiceTokenAsync());
        if (body is not null) request.Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");
        var response = await http.SendAsync(request);
        return ((int)response.StatusCode, await response.Content.ReadAsStringAsync(), response);
    }

    /// <summary>Contraseña directa (solo del realm de prueba): token de acceso o null si Keycloak la rechaza.</summary>
    public async Task<(int Status, string? AccessToken)> DirectLoginAsync(string email, string password)
    {
        using var http = NewHttp();
        using var response = await http.PostAsync(TokenUrl, new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "password", ["client_id"] = DirectClientId, ["username"] = email, ["password"] = password, ["scope"] = "openid",
        }));
        var status = (int)response.StatusCode;
        if (status != 200) return (status, null);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return (status, doc.RootElement.GetProperty("access_token").GetString());
    }

    private sealed class PlainHttpFactory : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new() { Timeout = TimeSpan.FromSeconds(20) };
    }

    /// <summary>El cliente de producción de la Admin API (<c>KeycloakAdminClient</c>) apuntando a este Keycloak, con la cuenta de servicio real.</summary>
    public SomosCotorra.Api.Auth.Idp.KeycloakAdminClient CreateAdminClient() =>
        new(new PlainHttpFactory(), Microsoft.Extensions.Options.Options.Create(new SomosCotorra.Api.Common.IdpAdminOptions
        {
            BaseUrl = BaseUrl, Realm = Realm, ClientId = AdminClientId, ClientSecret = AdminSecret, RequestTimeoutSeconds = 20,
        }), TimeProvider.System);

    // ---- Admin API como administrador del realm master (idp-admin recovery) -------------------------------------------------

    /// <summary>Petición a la Admin API (ruta relativa a <c>/admin/realms</c>) con el administrador inicial.</summary>
    public async Task<(int Status, JsonNode? Body)> MasterAsync(HttpMethod method, string path, JsonNode? body = null)
    {
        using var http = NewHttp();
        using var login = await http.PostAsync($"{BaseUrl}/realms/master/protocol/openid-connect/token",
            new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "password", ["client_id"] = "admin-cli", ["username"] = "bootstrap", ["password"] = BootstrapPassword,
            }));
        login.EnsureSuccessStatusCode();
        var token = JsonNode.Parse(await login.Content.ReadAsStringAsync())!["access_token"]!.GetValue<string>();
        using var request = new HttpRequestMessage(method, $"{BaseUrl}/admin/realms{path}");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        if (body is not null) request.Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");
        using var response = await http.SendAsync(request);
        var text = await response.Content.ReadAsStringAsync();
        return ((int)response.StatusCode, text.Length > 0 && text[0] is '{' or '[' ? JsonNode.Parse(text) : null);
    }

    /// <summary>Importa el realm de prueba con otro nombre, para cambiarlo sin tocar el que comparten las demás pruebas.</summary>
    public async Task ImportRealmAsync(string name)
    {
        var realm = BuildRealm(this);
        realm["realm"] = name;
        var (status, _) = await MasterAsync(HttpMethod.Post, "", realm);
        if (status != 201) throw new InvalidOperationException($"No se pudo importar el realm: {status}");
    }

    public async Task<string> LogsAsync() { var (o, e) = await Container.GetLogsAsync(); return o + e; }

    public async ValueTask DisposeAsync() => await Container.DisposeAsync();
}
