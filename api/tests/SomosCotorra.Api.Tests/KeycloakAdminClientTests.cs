using System.Collections.Concurrent;
using System.Net;
using System.Text;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Auth.Idp;
using SomosCotorra.Api.Common;

namespace SomosCotorra.Api.Tests;

/// <summary>
/// Cliente de la Admin API de Keycloak (RF-10, RNF-03) con un servidor HTTP simulado: no necesita Docker. Comprueba la caché
/// del token, el tope de tiempo, el tratamiento de errores y que ningún mensaje de error lleva secretos, URL ni cuerpos.
/// </summary>
public class KeycloakAdminClientTests
{
    private static readonly string Secret = "s" + Guid.NewGuid().ToString("N");

    private sealed class ManualTime(DateTimeOffset start) : TimeProvider
    {
        private DateTimeOffset _now = start;
        public void Advance(TimeSpan span) => _now += span;
        public override DateTimeOffset GetUtcNow() => _now;
    }

    private sealed record Seen(HttpMethod Method, string Url, string? Auth, string Body);

    private sealed class StubHandler(Func<HttpRequestMessage, Task<HttpResponseMessage>> respond) : HttpMessageHandler
    {
        public ConcurrentQueue<Seen> Requests { get; } = new();

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var body = request.Content is null ? "" : await request.Content.ReadAsStringAsync(ct);
            Requests.Enqueue(new Seen(request.Method, request.RequestUri!.AbsoluteUri, request.Headers.Authorization?.Parameter, body));
            return await respond(request);
        }

        public int TokenRequests => Requests.Count(r => r.Url.EndsWith("/protocol/openid-connect/token", StringComparison.Ordinal));
        public List<Seen> Admin => [.. Requests.Where(r => r.Url.Contains("/admin/realms/", StringComparison.Ordinal))];
    }

    private sealed class StubFactory(HttpMessageHandler handler, TimeSpan timeout) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(handler, disposeHandler: false) { Timeout = timeout };
    }

    private static HttpResponseMessage Json(HttpStatusCode status, string json) =>
        new(status) { Content = new StringContent(json, Encoding.UTF8, "application/json") };

    private static HttpResponseMessage Token(int n, int expiresIn = 300) =>
        Json(HttpStatusCode.OK, $"{{\"access_token\":\"token-{n}\",\"expires_in\":{expiresIn}}}");

    private static (KeycloakAdminClient Client, StubHandler Handler, ManualTime Time) Create(
        Func<HttpRequestMessage, int, HttpResponseMessage>? admin = null, int expiresIn = 300, TimeSpan? timeout = null,
        Func<HttpRequestMessage, Task<HttpResponseMessage>>? asyncAdmin = null)
    {
        var tokens = 0;
        var handler = new StubHandler(async request =>
        {
            if (request.RequestUri!.AbsolutePath.EndsWith("/protocol/openid-connect/token", StringComparison.Ordinal))
                return Token(Interlocked.Increment(ref tokens), expiresIn);
            if (asyncAdmin is not null) return await asyncAdmin(request);
            return admin?.Invoke(request, tokens) ?? new HttpResponseMessage(HttpStatusCode.NoContent);
        });
        var time = new ManualTime(new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero));
        var options = Microsoft.Extensions.Options.Options.Create(new IdpAdminOptions
        {
            BaseUrl = "http://keycloak:8080/idp/", Realm = "cotorra", ClientId = "cotorra-admin", ClientSecret = Secret,
        });
        var client = new KeycloakAdminClient(new StubFactory(handler, timeout ?? TimeSpan.FromSeconds(5)), options, time);
        return (client, handler, time);
    }

    // ---- 1. Camino exitoso ----

    [Test]
    public async Task Cierra_la_sesion_por_sid_con_el_token_de_servicio_y_la_url_esperada()
    {
        var (client, handler, _) = Create();
        await client.LogoutSessionAsync("sid con/espacio", CancellationToken.None);

        var token = handler.Requests.First();
        await Assert.That(token.Method).IsEqualTo(HttpMethod.Post);
        await Assert.That(token.Url).IsEqualTo("http://keycloak:8080/idp/realms/cotorra/protocol/openid-connect/token");
        await Assert.That(token.Body).Contains("grant_type=client_credentials");
        await Assert.That(token.Body).Contains("client_id=cotorra-admin");

        var call = handler.Admin.Single();
        await Assert.That(call.Method).IsEqualTo(HttpMethod.Delete);
        await Assert.That(call.Url).IsEqualTo("http://keycloak:8080/idp/admin/realms/cotorra/sessions/sid%20con%2Fespacio");
        await Assert.That(call.Auth).IsEqualTo("token-1");
    }

    [Test]
    public async Task Cierra_todas_las_sesiones_de_un_usuario_y_lista_sus_sesiones()
    {
        var (client, handler, _) = Create((request, _) =>
            request.Method == HttpMethod.Get
                ? Json(HttpStatusCode.OK, "[{\"id\":\"s1\",\"start\":1700000000000},{\"nombre\":\"sin id\"}]")
                : new HttpResponseMessage(HttpStatusCode.NoContent));

        await client.LogoutUserAsync("user-1", CancellationToken.None);
        var sessions = await client.ListUserSessionsAsync("user-1", CancellationToken.None);

        await Assert.That(handler.Admin[0].Method).IsEqualTo(HttpMethod.Post);
        await Assert.That(handler.Admin[0].Url).EndsWith("/admin/realms/cotorra/users/user-1/logout");
        var session = await Assert.That(sessions).HasSingleItem();
        await Assert.That(session.Id).IsEqualTo("s1");
        await Assert.That(session.Start).IsEqualTo(DateTimeOffset.FromUnixTimeMilliseconds(1700000000000));
    }

    [Test]
    public async Task Crea_un_usuario_y_devuelve_el_id_de_la_cabecera_location()
    {
        var (client, handler, _) = Create((_, _) =>
        {
            var response = new HttpResponseMessage(HttpStatusCode.Created);
            response.Headers.Location = new Uri("http://keycloak:8080/idp/admin/realms/cotorra/users/abc-123");
            return response;
        });

        var id = await client.CreateUserAsync("usuario@example.com", "Lola", "local-1", CancellationToken.None);

        await Assert.That(id).IsEqualTo("abc-123");
        var body = handler.Admin.Single().Body;
        await Assert.That(body).Contains("\"cotorra_user_id\":[\"local-1\"]");
        await Assert.That(body).Contains("\"displayName\":[\"Lola\"]");
    }

    private static readonly string PlainPassword = "Aa1-" + Guid.NewGuid().ToString("N");

    [Test]
    public async Task Crea_con_contrasena_con_el_cuerpo_esperado_y_la_contrasena_solo_va_en_la_credencial()
    {
        var (client, handler, _) = Create((_, _) =>
        {
            var response = new HttpResponseMessage(HttpStatusCode.Created);
            response.Headers.Location = new Uri("http://keycloak:8080/idp/admin/realms/cotorra/users/nuevo-1");
            return response;
        });

        var id = await client.CreateUserWithPasswordAsync("usuario@example.com", "Lola", "local-1", PlainPassword, CancellationToken.None);

        await Assert.That(id).IsEqualTo("nuevo-1");
        var call = handler.Admin.Single();
        await Assert.That(call.Method).IsEqualTo(HttpMethod.Post);
        await Assert.That(call.Url).EndsWith("/admin/realms/cotorra/users");
        using var body = System.Text.Json.JsonDocument.Parse(call.Body);
        var root = body.RootElement;
        await Assert.That(root.GetProperty("emailVerified").GetBoolean()).IsTrue();
        await Assert.That(root.GetProperty("enabled").GetBoolean()).IsTrue();
        await Assert.That(root.GetProperty("attributes").GetProperty("cotorra_user_id")[0].GetString()).IsEqualTo("local-1");
        var credential = root.GetProperty("credentials").EnumerateArray().Single();
        await Assert.That(credential.GetProperty("type").GetString()).IsEqualTo("password");
        await Assert.That(credential.GetProperty("value").GetString()).IsEqualTo(PlainPassword);
        await Assert.That(credential.GetProperty("temporary").GetBoolean()).IsFalse();
        // En ninguna otra parte de las peticiones (ni en la URL ni en la del token) aparece la contraseña.
        await Assert.That(handler.Requests.Count(r => r.Body.Contains(PlainPassword) || r.Url.Contains(PlainPassword))).IsEqualTo(1);
    }

    [Test]
    public async Task Crear_con_contrasena_traduce_el_400_de_politica_a_password_y_el_de_correo_a_email_sin_filtrar_nada()
    {
        var (client, _, _) = Create((_, _) => Json(HttpStatusCode.BadRequest,
            "{\"error\":\"invalidPasswordMinLengthMessage\",\"error_description\":\"" + PlainPassword + " usuario@example.com\"}"));
        var policy = await Assert.ThrowsAsync<IdpAdminException>(
            () => client.CreateUserWithPasswordAsync("usuario@example.com", "Lola", "local-1", PlainPassword, CancellationToken.None));

        var (mailClient, _, _) = Create((_, _) => Json(HttpStatusCode.BadRequest,
            "{\"field\":\"email\",\"errorMessage\":\"error-invalid-email\",\"params\":[\"email\",\"usuario@example.com\"]}"));
        var mail = await Assert.ThrowsAsync<IdpAdminException>(
            () => mailClient.CreateUserWithPasswordAsync("usuario@example.com", "Lola", "local-1", PlainPassword, CancellationToken.None));

        await Assert.That(policy!.Status).IsEqualTo(400);
        await Assert.That(policy.Field).IsEqualTo("password");
        await Assert.That(mail!.Status).IsEqualTo(400);
        await Assert.That(mail.Field).IsEqualTo("email");
        foreach (var exception in new[] { policy, mail })
        {
            var text = exception.ToString();
            await Assert.That(text).DoesNotContain(PlainPassword);
            await Assert.That(text).DoesNotContain("usuario@example.com");
            await Assert.That(text).DoesNotContain(Secret);
        }
    }

    [Test]
    public async Task Crear_con_contrasena_da_409_y_5xx_como_excepciones_tipadas_sin_la_contrasena()
    {
        var (conflictClient, _, _) = Create((_, _) => Json(HttpStatusCode.Conflict, "{\"errorMessage\":\"User exists with same email\"}"));
        var conflict = await Assert.ThrowsAsync<IdpAdminException>(
            () => conflictClient.CreateUserWithPasswordAsync("usuario@example.com", "Lola", "local-1", PlainPassword, CancellationToken.None));
        var (failingClient, _, _) = Create((_, _) => Json(HttpStatusCode.InternalServerError, "{\"error\":\"x\"}"));
        var failure = await Assert.ThrowsAsync<IdpAdminException>(
            () => failingClient.CreateUserWithPasswordAsync("usuario@example.com", "Lola", "local-1", PlainPassword, CancellationToken.None));

        await Assert.That(conflict!.Status).IsEqualTo(409);
        await Assert.That(failure!.Status).IsEqualTo(500);
        await Assert.That(failure.Field).IsNull();
        foreach (var exception in new[] { conflict, failure })
        {
            await Assert.That(exception.ToString()).DoesNotContain(PlainPassword);
            await Assert.That(exception.ToString()).DoesNotContain("usuario@example.com");
        }
    }

    [Test]
    public async Task Busca_por_atributo_y_por_correo_y_lista_usuarios()
    {
        var (client, handler, _) = Create((request, _) =>
            request.Method == HttpMethod.Get
                ? Json(HttpStatusCode.OK, "[{\"id\":\"u1\",\"email\":\"usuario@example.com\",\"enabled\":false,\"attributes\":{\"displayName\":[\"Lola\"]}}]")
                : new HttpResponseMessage(HttpStatusCode.NoContent));

        var byAttribute = await client.FindByAttributeAsync("cotorra_user_id", "local-1", CancellationToken.None);
        var byEmail = await client.FindByEmailAsync("usuario@example.com", CancellationToken.None);
        var all = await client.ListUsersAsync(0, 100, CancellationToken.None);

        await Assert.That(byAttribute!.Id).IsEqualTo("u1");
        await Assert.That(byAttribute.Enabled).IsFalse();
        await Assert.That(byAttribute.DisplayName).IsEqualTo("Lola");
        await Assert.That(byEmail!.Email).IsEqualTo("usuario@example.com");
        await Assert.That(all.Count).IsEqualTo(1);
        await Assert.That(handler.Admin[0].Url).Contains("q=cotorra_user_id%3Alocal-1");
        await Assert.That(handler.Admin[1].Url).Contains("email=usuario%40example.com");
        await Assert.That(handler.Admin[2].Url).EndsWith("/users?first=0&max=100");
    }

    // ---- 2. Validaciones: caché del token ----

    [Test]
    public async Task El_token_se_cachea_hasta_poco_antes_de_caducar_y_despues_se_pide_otro()
    {
        var (client, handler, time) = Create(expiresIn: 300);
        await client.LogoutSessionAsync("a", CancellationToken.None);
        await client.LogoutSessionAsync("b", CancellationToken.None);
        await Assert.That(handler.TokenRequests).IsEqualTo(1);

        time.Advance(TimeSpan.FromSeconds(269)); // 300 s menos el margen de 30 s: todavía vale
        await client.LogoutSessionAsync("c", CancellationToken.None);
        await Assert.That(handler.TokenRequests).IsEqualTo(1);

        time.Advance(TimeSpan.FromSeconds(2));
        await client.LogoutSessionAsync("d", CancellationToken.None);
        await Assert.That(handler.TokenRequests).IsEqualTo(2);
        await Assert.That(handler.Admin.Last().Auth).IsEqualTo("token-2");
    }

    [Test]
    public async Task Llamadas_simultaneas_comparten_una_sola_peticion_de_token()
    {
        var (client, handler, _) = Create();
        await Task.WhenAll(Enumerable.Range(0, 12).Select(i => client.LogoutSessionAsync($"s{i}", CancellationToken.None)));
        await Assert.That(handler.TokenRequests).IsEqualTo(1);
        await Assert.That(handler.Admin.Count).IsEqualTo(12);
    }

    // ---- 3. Casos límite ----

    [Test]
    public async Task Un_404_al_cerrar_sesiones_o_borrar_el_usuario_se_trata_como_ya_hecho()
    {
        var (client, _, _) = Create((_, _) => new HttpResponseMessage(HttpStatusCode.NotFound));
        await client.LogoutSessionAsync("sid", CancellationToken.None);
        await client.LogoutUserAsync("user", CancellationToken.None);
        await client.DeleteUserAsync("user", CancellationToken.None);
    }

    [Test]
    public async Task La_busqueda_devuelve_null_si_no_hay_resultado_o_es_ambiguo()
    {
        var empty = Create((_, _) => Json(HttpStatusCode.OK, "[]")).Client;
        var two = Create((_, _) => Json(HttpStatusCode.OK, "[{\"id\":\"a\"},{\"id\":\"b\"}]")).Client;
        await Assert.That(await empty.FindByEmailAsync("x@example.com", CancellationToken.None)).IsNull();
        await Assert.That(await two.FindByEmailAsync("x@example.com", CancellationToken.None)).IsNull();
    }

    [Test]
    public async Task Un_401_descarta_el_token_y_se_repite_una_sola_vez()
    {
        var calls = 0;
        var (client, handler, _) = Create((request, _) =>
            Interlocked.Increment(ref calls) == 1 ? new HttpResponseMessage(HttpStatusCode.Unauthorized) : new HttpResponseMessage(HttpStatusCode.NoContent));

        await client.LogoutSessionAsync("sid", CancellationToken.None);

        await Assert.That(handler.TokenRequests).IsEqualTo(2);
        await Assert.That(handler.Admin.Count).IsEqualTo(2);
        await Assert.That(handler.Admin[1].Auth).IsEqualTo("token-2");

        var (stubborn, stubbornHandler, _) = Create((_, _) => new HttpResponseMessage(HttpStatusCode.Unauthorized));
        await Assert.ThrowsAsync<IdpAdminException>(() => stubborn.LogoutSessionAsync("sid", CancellationToken.None));
        await Assert.That(stubbornHandler.Admin.Count).IsEqualTo(2); // un reintento, no un bucle
    }

    // ---- 4. Errores ----

    [Test]
    public async Task Un_error_del_servidor_lanza_una_excepcion_sin_url_cuerpo_ni_secretos()
    {
        var (client, _, _) = Create((_, _) => Json(HttpStatusCode.InternalServerError,
            "{\"error\":\"fallo con usuario@example.com y client_secret=abc\"}"));

        var ex = (await Assert.ThrowsAsync<IdpAdminException>(() => client.LogoutUserAsync("u-123", CancellationToken.None)))!;

        await Assert.That(ex.Message).IsEqualTo("Keycloak respondió 500.");
        await Assert.That(ex.ToString()).DoesNotContain("usuario@example.com");
        await Assert.That(ex.ToString()).DoesNotContain(Secret);
        await Assert.That(ex.ToString()).DoesNotContain("u-123");
    }

    [Test]
    public async Task Si_el_token_de_servicio_se_rechaza_el_error_no_lleva_el_secreto()
    {
        var handler = new StubHandler(_ => Task.FromResult(Json(HttpStatusCode.Unauthorized, "{\"error\":\"invalid_client\"}")));
        var options = Microsoft.Extensions.Options.Options.Create(new IdpAdminOptions
        {
            BaseUrl = "http://keycloak:8080/idp", Realm = "cotorra", ClientId = "cotorra-admin", ClientSecret = Secret,
        });
        var client = new KeycloakAdminClient(new StubFactory(handler, TimeSpan.FromSeconds(5)), options, TimeProvider.System);

        var ex = (await Assert.ThrowsAsync<IdpAdminException>(() => client.LogoutSessionAsync("sid", CancellationToken.None)))!;

        await Assert.That(ex.Message).Contains("401");
        await Assert.That(ex.ToString()).DoesNotContain(Secret);
        await Assert.That(handler.Admin.Count).IsEqualTo(0);
    }

    [Test]
    public async Task Una_respuesta_sin_token_o_con_json_roto_es_un_error_controlado()
    {
        var noToken = new StubHandler(_ => Task.FromResult(Json(HttpStatusCode.OK, "{\"expires_in\":60}")));
        var broken = new StubHandler(_ => Task.FromResult(Json(HttpStatusCode.OK, "no es json")));
        foreach (var handler in new[] { noToken, broken })
        {
            var options = Microsoft.Extensions.Options.Options.Create(new IdpAdminOptions { BaseUrl = "http://k/idp", Realm = "r", ClientId = "c", ClientSecret = Secret });
            var client = new KeycloakAdminClient(new StubFactory(handler, TimeSpan.FromSeconds(5)), options, TimeProvider.System);
            await Assert.ThrowsAsync<IdpAdminException>(() => client.LogoutUserAsync("u", CancellationToken.None));
        }
    }

    [Test]
    public async Task Un_fallo_de_red_o_el_tiempo_agotado_son_idpadminexception_y_la_cancelacion_del_llamante_se_respeta()
    {
        var (network, _, _) = Create((_, _) => throw new HttpRequestException($"conexión rechazada {Secret}"));
        var net = (await Assert.ThrowsAsync<IdpAdminException>(() => network.LogoutSessionAsync("sid", CancellationToken.None)))!;
        await Assert.That(net.Message).DoesNotContain(Secret);

        var (slow, _, _) = Create(timeout: TimeSpan.FromMilliseconds(150), asyncAdmin: async _ =>
        {
            await Task.Delay(TimeSpan.FromSeconds(5));
            return new HttpResponseMessage(HttpStatusCode.NoContent);
        });
        var timeout = (await Assert.ThrowsAsync<IdpAdminException>(() => slow.LogoutSessionAsync("sid", CancellationToken.None)))!;
        await Assert.That(timeout.Message).Contains("a tiempo");

        using var cts = new CancellationTokenSource();
        await cts.CancelAsync();
        var (cancelled, _, _) = Create();
        await Assert.ThrowsAsync<OperationCanceledException>(() => cancelled.LogoutSessionAsync("sid", cts.Token));
    }

    // ---- 5. Comportamientos negativos ----

    [Test]
    public async Task Crear_un_usuario_sin_location_o_con_error_no_devuelve_un_id()
    {
        var (noLocation, _, _) = Create((_, _) => new HttpResponseMessage(HttpStatusCode.Created));
        await Assert.ThrowsAsync<IdpAdminException>(() => noLocation.CreateUserAsync("usuario@example.com", "Lola", "l", CancellationToken.None));

        var (conflict, _, _) = Create((_, _) => new HttpResponseMessage(HttpStatusCode.Conflict));
        var ex = (await Assert.ThrowsAsync<IdpAdminException>(() => conflict.CreateUserAsync("usuario@example.com", "Lola", "l", CancellationToken.None)))!;
        await Assert.That(ex.Message).DoesNotContain("usuario@example.com");
    }

    [Test]
    public async Task Un_404_en_listados_o_busquedas_no_se_oculta()
    {
        var (client, _, _) = Create((_, _) => new HttpResponseMessage(HttpStatusCode.NotFound));
        await Assert.ThrowsAsync<IdpAdminException>(() => client.ListUserSessionsAsync("u", CancellationToken.None));
        await Assert.ThrowsAsync<IdpAdminException>(() => client.ListUsersAsync(0, 10, CancellationToken.None));
        await Assert.ThrowsAsync<IdpAdminException>(() => client.SetPasswordCredentialAsync("u", "una-clave", CancellationToken.None));
    }

    [Test]
    public async Task Cambiar_solo_el_nombre_visible_lee_el_usuario_y_reenvia_correo_nombre_de_usuario_y_todos_los_atributos()
    {
        var (client, handler, _) = Create((request, _) => request.Method == HttpMethod.Get
            ? Json(HttpStatusCode.OK, "{\"id\":\"u1\",\"username\":\"usuario@example.com\",\"email\":\"usuario@example.com\",\"attributes\":{\"displayName\":[\"Lola\"],\"cotorra_user_id\":[\"local-1\"]}}")
            : new HttpResponseMessage(HttpStatusCode.NoContent));

        await client.UpdateUserAsync("u1", null, "Lola Mento", CancellationToken.None);

        var put = handler.Admin.Single(r => r.Method == HttpMethod.Put);
        using var body = System.Text.Json.JsonDocument.Parse(put.Body);
        await Assert.That(body.RootElement.GetProperty("email").GetString()).IsEqualTo("usuario@example.com");
        await Assert.That(body.RootElement.GetProperty("username").GetString()).IsEqualTo("usuario@example.com");
        await Assert.That(body.RootElement.GetProperty("attributes").GetProperty("displayName")[0].GetString()).IsEqualTo("Lola Mento");
        await Assert.That(body.RootElement.GetProperty("attributes").GetProperty("cotorra_user_id")[0].GetString()).IsEqualTo("local-1");
    }

    [Test]
    public async Task Cambiar_solo_el_correo_sigue_siendo_un_put_parcial_sin_leer_antes()
    {
        var (client, handler, _) = Create();

        await client.UpdateUserAsync("u1", "nuevo@example.com", null, CancellationToken.None);

        await Assert.That(handler.Admin.Count).IsEqualTo(1);
        await Assert.That(handler.Admin[0].Method).IsEqualTo(HttpMethod.Put);
        await Assert.That(handler.Admin[0].Body).DoesNotContain("attributes");
    }

    // ---- Migración (RF-16): usuario con contraseña importada ----

    // Credencial válida: sale de un hash de Identity v3 (sal y clave de 16 bytes o más), como en producción.
    private static readonly IdpImportedPassword Imported = Valid();

    private static IdpImportedPassword Valid(uint prf = 2, uint iterations = 100_000)
    {
        var data = new byte[13 + 16 + 32];
        data[0] = 1;
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(data.AsSpan(1), prf);
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(data.AsSpan(5), iterations);
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(data.AsSpan(9), 16);
        System.Security.Cryptography.RandomNumberGenerator.Fill(data.AsSpan(13));
        IdentityV3Hash.TryParse(Convert.ToBase64String(data), out var hash, out _);
        return hash!.ToKeycloakCredential();
    }

    [Test]
    public async Task Crea_el_usuario_migrado_con_correo_verificado_atributos_y_credencial_importada_como_cadenas_json()
    {
        var (client, handler, _) = Create((_, _) =>
        {
            var response = new HttpResponseMessage(HttpStatusCode.Created);
            response.Headers.Location = new Uri("http://keycloak:8080/idp/admin/realms/cotorra/users/nuevo-1");
            return response;
        });

        var id = await client.CreateMigratedUserAsync("usuario@example.com", "Lola", "local-1", Imported, CancellationToken.None);

        await Assert.That(id).IsEqualTo("nuevo-1");
        using var body = System.Text.Json.JsonDocument.Parse(handler.Admin.Single().Body);
        var root = body.RootElement;
        await Assert.That(root.GetProperty("emailVerified").GetBoolean()).IsTrue();
        await Assert.That(root.GetProperty("enabled").GetBoolean()).IsTrue();
        await Assert.That(root.GetProperty("username").GetString()).IsEqualTo("usuario@example.com");
        await Assert.That(root.GetProperty("attributes").GetProperty("cotorra_user_id")[0].GetString()).IsEqualTo("local-1");
        var credential = root.GetProperty("credentials")[0];
        await Assert.That(credential.GetProperty("type").GetString()).IsEqualTo("password");
        await Assert.That(credential.GetProperty("secretData").GetString()).IsEqualTo(Imported.SecretData);
        await Assert.That(credential.GetProperty("credentialData").GetString()).IsEqualTo(Imported.CredentialData);
        // Nunca viaja una contraseña en claro.
        await Assert.That(credential.TryGetProperty("value", out _)).IsFalse();
    }

    [Test]
    public async Task Crea_el_usuario_migrado_sin_contrasena_sin_enviar_credenciales()
    {
        var (client, handler, _) = Create((_, _) =>
        {
            var response = new HttpResponseMessage(HttpStatusCode.Created);
            response.Headers.Location = new Uri("http://keycloak:8080/idp/admin/realms/cotorra/users/nuevo-2");
            return response;
        });

        await client.CreateMigratedUserAsync("usuario@example.com", "Lola", "local-1", null, CancellationToken.None);

        await Assert.That(handler.Admin.Single().Body).DoesNotContain("credentials");
    }

    [Test]
    public async Task Sincroniza_con_PUT_enviando_correo_nombre_y_atributo_de_enlace_y_la_credencial_si_la_hay()
    {
        var (client, handler, _) = Create();

        await client.SyncMigratedUserAsync("u-1", "usuario@example.com", "Lola", "local-1", Imported, CancellationToken.None);
        await client.SyncMigratedUserAsync("u-1", "usuario@example.com", "Lola", "local-1", null, CancellationToken.None);

        var calls = handler.Admin;
        await Assert.That(calls[0].Method).IsEqualTo(HttpMethod.Put);
        await Assert.That(calls[0].Url).EndsWith("/admin/realms/cotorra/users/u-1");
        await Assert.That(calls[0].Body).Contains("\"cotorra_user_id\":[\"local-1\"]");
        await Assert.That(calls[0].Body).Contains("\"credentials\"");
        await Assert.That(calls[1].Body).DoesNotContain("credentials");
    }

    [Test]
    [Arguments(400)]
    [Arguments(409)]
    public async Task Un_rechazo_al_crear_el_usuario_migrado_lleva_el_codigo_y_no_el_correo_ni_el_hash(int status)
    {
        var (client, _, _) = Create((_, _) => Json((HttpStatusCode)status, "{\"errorMessage\":\"usuario@example.com no válido\"}"));

        var ex = (await Assert.ThrowsAsync<IdpAdminException>(
            () => client.CreateMigratedUserAsync("usuario@example.com", "Lola", "l", Imported, CancellationToken.None)))!;

        await Assert.That(ex.Status).IsEqualTo(status);
        await Assert.That(ex.Message).DoesNotContain("usuario@example.com");
        using var secretJson = System.Text.Json.JsonDocument.Parse(Imported.SecretData);
        await Assert.That(ex.Message).DoesNotContain(secretJson.RootElement.GetProperty("value").GetString()!);
        await Assert.That(ex.Message).DoesNotContain(secretJson.RootElement.GetProperty("salt").GetString()!);
    }

    [Test]
    public async Task Un_400_conserva_solo_el_campo_y_el_codigo_si_son_identificadores_fijos_y_nunca_el_texto()
    {
        var (fixedId, _, _) = Create((_, _) => Json(HttpStatusCode.BadRequest,
            "{\"field\":\"email\",\"errorMessage\":\"error-invalid-email\",\"params\":[\"usuario@example.com\"]}"));
        var ex = (await Assert.ThrowsAsync<IdpAdminException>(
            () => fixedId.CreateMigratedUserAsync("usuario@example.com", "Lola", "l", null, CancellationToken.None)))!;
        await Assert.That(ex.Field).IsEqualTo("email");
        await Assert.That(ex.Reason).IsEqualTo("error-invalid-email");
        await Assert.That(ex.Message).DoesNotContain("usuario@example.com");

        var (free, _, _) = Create((_, _) => Json(HttpStatusCode.BadRequest,
            "{\"field\":\"usuario@example.com\",\"errorMessage\":\"El correo usuario@example.com no es válido\"}"));
        var other = (await Assert.ThrowsAsync<IdpAdminException>(
            () => free.CreateMigratedUserAsync("usuario@example.com", "Lola", "l", null, CancellationToken.None)))!;
        await Assert.That(other.Field).IsNull();
        await Assert.That(other.Reason).IsNull();

        var (garbage, _, _) = Create((_, _) => Json(HttpStatusCode.BadRequest, "no es json"));
        var third = (await Assert.ThrowsAsync<IdpAdminException>(
            () => garbage.CreateMigratedUserAsync("usuario@example.com", "Lola", "l", null, CancellationToken.None)))!;
        await Assert.That(third.Status).IsEqualTo(400);
        await Assert.That(third.Field).IsNull();
    }

    private static string B64(int bytes) => Convert.ToBase64String(new byte[bytes].Select((_, i) => (byte)(i + 1)).ToArray());

    public static IEnumerable<Func<(string Name, IdpImportedPassword Credential)>> DegenerateCredentials()
    {
        string Secret(string value, string salt) => $"{{\"value\":\"{value}\",\"salt\":\"{salt}\"}}";
        string Data(string algorithm, string iterations) => $"{{\"hashIterations\":{iterations},\"algorithm\":\"{algorithm}\"}}";
        var good = Secret(B64(32), B64(16));
        var cases = new (string, IdpImportedPassword)[]
        {
            ("vacía", new("", "")), ("llaves vacías", new("{}", "{}")), ("no es JSON", new("no es json", "tampoco")),
            ("secreto vacío", new("", Data("pbkdf2-sha512", "1"))), ("datos vacíos", new(good, "")),
            ("algoritmo inventado", new(good, Data("no-existe", "1000"))), ("algoritmo de otra familia", new(good, Data("argon2", "1000"))),
            ("sin algoritmo", new(good, "{\"hashIterations\":1000}")),
            ("iteraciones 0", new(good, Data("pbkdf2-sha512", "0"))), ("iteraciones negativas", new(good, Data("pbkdf2-sha512", "-5"))),
            ("iteraciones como texto", new(good, Data("pbkdf2-sha512", "\"1000\""))), ("iteraciones por encima de int", new(good, Data("pbkdf2-sha512", "3000000000"))),
            ("sin iteraciones", new(good, "{\"algorithm\":\"pbkdf2\"}")),
            ("sal corta", new(Secret(B64(32), B64(15)), Data("pbkdf2", "1000"))), ("sal vacía", new(Secret(B64(32), ""), Data("pbkdf2", "1000"))),
            ("valor corto", new(Secret(B64(15), B64(16)), Data("pbkdf2", "1000"))),
            ("sal en base64 inválido", new(Secret(B64(32), "esto no es base64!"), Data("pbkdf2", "1000"))),
            ("valor en base64 inválido", new(Secret("%%%", B64(16)), Data("pbkdf2", "1000"))),
            ("sin sal", new("{\"value\":\"" + B64(32) + "\"}", Data("pbkdf2", "1000"))),
            ("datos que son un array", new(good, "[]")),
        };
        foreach (var (name, credential) in cases)
        {
            var captured = (name, credential);
            yield return () => captured;
        }
    }

    [Test]
    [MethodDataSource(nameof(DegenerateCredentials))]
    public async Task Una_credencial_importada_degenerada_nunca_llega_a_keycloak_ni_al_crear_ni_al_sincronizar(string name, IdpImportedPassword credential)
    {
        var (client, handler, _) = Create();
        await Assert.That(credential.IsValid()).IsFalse();

        var create = await Assert.ThrowsAsync<InvalidOperationException>(
            () => client.CreateMigratedUserAsync("usuario@example.com", "Lola", "l", credential, CancellationToken.None));
        var sync = await Assert.ThrowsAsync<InvalidOperationException>(
            () => client.SyncMigratedUserAsync("u", "usuario@example.com", "Lola", "l", credential, CancellationToken.None));

        await Assert.That(handler.Admin.Count).IsEqualTo(0);
        await Assert.That(create!.Message).DoesNotContain(B64(32));
        await Assert.That(sync!.Message).DoesNotContain("usuario@example.com");
        _ = name;
    }

    [Test]
    public async Task Las_credenciales_que_salen_de_un_hash_valido_pasan_la_guarda_con_cada_algoritmo()
    {
        foreach (var prf in new uint[] { 0, 1, 2 })
        {
            var credential = Valid(prf, 1);
            await Assert.That(credential.IsValid()).IsTrue();
            var (client, handler, _) = Create((_, _) =>
            {
                var response = new HttpResponseMessage(HttpStatusCode.Created);
                response.Headers.Location = new Uri("http://keycloak:8080/idp/admin/realms/cotorra/users/n");
                return response;
            });
            await client.CreateMigratedUserAsync("usuario@example.com", "Lola", "l", credential, CancellationToken.None);
            await Assert.That(handler.Admin.Single().Body).Contains("credentials");
        }
    }

    [Test]
    public async Task Sincronizar_un_usuario_que_ya_no_existe_falla_con_404()
    {
        var (client, _, _) = Create((_, _) => new HttpResponseMessage(HttpStatusCode.NotFound));
        var ex = (await Assert.ThrowsAsync<IdpAdminException>(
            () => client.SyncMigratedUserAsync("u", "usuario@example.com", "Lola", "l", null, CancellationToken.None)))!;
        await Assert.That(ex.Status).IsEqualTo(404);
    }

    // ---- Credenciales (RF-26) y datos del listado (RF-15) ----

    private const string CredentialsJson = """
        [
          {"id":"c-pass","type":"password","createdDate":1700000000000,"secretData":"{\"value\":\"no-se-lee\"}","credentialData":"{}"},
          {"id":"c-otp","type":"otp","userLabel":"Móvil","createdDate":1700000001000,"secretData":"{\"value\":\"semilla-secreta\"}","credentialData":"{\"digits\":6}"},
          {"id":"c-rec","type":"recovery-authn-codes","createdDate":1700000002000,"secretData":"{}","credentialData":"{\"totalCodes\":12,\"remainingCodes\":7}"},
          {"id":"c-rec-roto","type":"recovery-authn-codes","credentialData":"esto no es json"},
          {"type":"otp","userLabel":"sin id"},
          {"id":"c-sin-tipo"}
        ]
        """;

    [Test]
    public async Task Lista_las_credenciales_sin_leer_nunca_los_datos_secretos()
    {
        var (client, handler, _) = Create((_, _) => Json(HttpStatusCode.OK, CredentialsJson));

        var credentials = await client.ListCredentialsAsync("user 1", CancellationToken.None);

        await Assert.That(handler.Admin.Single().Url).IsEqualTo("http://keycloak:8080/idp/admin/realms/cotorra/users/user%201/credentials");
        await Assert.That(credentials.Select(c => c.Id).ToList()).IsEquivalentTo(new[] { "c-pass", "c-otp", "c-rec", "c-rec-roto" });
        var otp = credentials.Single(c => c.Id == "c-otp");
        await Assert.That(otp.Type).IsEqualTo("otp");
        await Assert.That(otp.Label).IsEqualTo("Móvil");
        await Assert.That(otp.CreatedAt).IsEqualTo(DateTimeOffset.FromUnixTimeMilliseconds(1700000001000));
        await Assert.That(otp.RemainingCodes).IsNull();
        await Assert.That(credentials.Single(c => c.Id == "c-rec").RemainingCodes).IsEqualTo(7);
        // credentialData ilegible: sin contador, pero la credencial se lista.
        await Assert.That(credentials.Single(c => c.Id == "c-rec-roto").RemainingCodes).IsNull();
        // El tipo no tiene ningún miembro que pueda llevar un secreto.
        await Assert.That(typeof(IdpCredential).GetProperties().Select(p => p.Name).Order().ToList())
            .IsEquivalentTo(new[] { "CreatedAt", "Id", "Label", "RemainingCodes", "Type" });
    }

    [Test]
    public async Task Borra_una_credencial_con_la_url_esperada_y_un_404_cuenta_como_hecho()
    {
        var (client, handler, _) = Create((_, _) => new HttpResponseMessage(HttpStatusCode.NoContent));
        await client.DeleteCredentialAsync("u/1", "c 1", CancellationToken.None);
        var call = handler.Admin.Single();
        await Assert.That(call.Method).IsEqualTo(HttpMethod.Delete);
        await Assert.That(call.Url).IsEqualTo("http://keycloak:8080/idp/admin/realms/cotorra/users/u%2F1/credentials/c%201");

        var (gone, _, _) = Create((_, _) => new HttpResponseMessage(HttpStatusCode.NotFound));
        await gone.DeleteCredentialAsync("u", "c", CancellationToken.None);
    }

    [Test]
    public async Task Un_error_al_listar_o_borrar_credenciales_lleva_el_estado_y_ningun_dato()
    {
        var (client, _, _) = Create((_, _) => new HttpResponseMessage(HttpStatusCode.InternalServerError));
        var list = (await Assert.ThrowsAsync<IdpAdminException>(() => client.ListCredentialsAsync("u-secreto", CancellationToken.None)))!;
        var delete = (await Assert.ThrowsAsync<IdpAdminException>(() => client.DeleteCredentialAsync("u-secreto", "c-secreta", CancellationToken.None)))!;
        await Assert.That(list.Status).IsEqualTo(500);
        await Assert.That(delete.Status).IsEqualTo(500);
        await Assert.That(list.Message + delete.Message).DoesNotContain("secret");

        var (bad, _, _) = Create((_, _) => Json(HttpStatusCode.OK, "no es json"));
        await Assert.ThrowsAsync<IdpAdminException>(() => bad.ListCredentialsAsync("u", CancellationToken.None));
    }

    [Test]
    public async Task Un_409_al_cambiar_el_correo_se_distingue_por_su_estado()
    {
        var (client, _, _) = Create((_, _) => new HttpResponseMessage(HttpStatusCode.Conflict));
        var ex = (await Assert.ThrowsAsync<IdpAdminException>(() => client.UpdateUserAsync("u", "usuario@example.com", null, CancellationToken.None)))!;
        await Assert.That(ex.Status).IsEqualTo(409);
        await Assert.That(ex.Message).DoesNotContain("usuario@example.com");
    }

    [Test]
    public async Task El_listado_de_usuarios_lleva_la_fecha_de_alta_si_keycloak_la_informa()
    {
        var (client, _, _) = Create((_, _) => Json(HttpStatusCode.OK,
            "[{\"id\":\"a\",\"createdTimestamp\":1700000000000,\"enabled\":true},{\"id\":\"b\",\"enabled\":false},{\"id\":\"c\",\"createdTimestamp\":0}]"));

        var users = await client.ListUsersAsync(0, 10, CancellationToken.None);

        await Assert.That(users.Single(u => u.Id == "a").CreatedAt).IsEqualTo(DateTimeOffset.FromUnixTimeMilliseconds(1700000000000));
        await Assert.That(users.Single(u => u.Id == "b").CreatedAt).IsNull();
        await Assert.That(users.Single(u => u.Id == "c").CreatedAt).IsNull();
    }

    [Test]
    public async Task Obtiene_un_usuario_por_id_y_un_404_es_null_pero_otro_error_lanza()
    {
        var (client, handler, _) = Create((_, _) => Json(HttpStatusCode.OK, "{\"id\":\"u 1\",\"enabled\":false,\"createdTimestamp\":1700000000000}"));
        var user = await client.GetUserAsync("u 1", CancellationToken.None);
        await Assert.That(handler.Admin.Single().Url).IsEqualTo("http://keycloak:8080/idp/admin/realms/cotorra/users/u%201");
        await Assert.That(user!.Enabled).IsFalse();
        await Assert.That(user.CreatedAt).IsEqualTo(DateTimeOffset.FromUnixTimeMilliseconds(1700000000000));

        var (gone, _, _) = Create((_, _) => new HttpResponseMessage(HttpStatusCode.NotFound));
        await Assert.That(await gone.GetUserAsync("u", CancellationToken.None)).IsNull();

        var (broken, _, _) = Create((_, _) => new HttpResponseMessage(HttpStatusCode.InternalServerError));
        await Assert.ThrowsAsync<IdpAdminException>(() => broken.GetUserAsync("u", CancellationToken.None));
        var (noId, _, _) = Create((_, _) => Json(HttpStatusCode.OK, "{\"enabled\":true}"));
        await Assert.ThrowsAsync<IdpAdminException>(() => noId.GetUserAsync("u", CancellationToken.None));
    }
}
