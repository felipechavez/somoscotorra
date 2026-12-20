using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using SomosCotorra.Api.Auth.Idp;
using SomosCotorra.Api.Auth.Oidc;
using SomosCotorra.Api.Tests.Support;

namespace SomosCotorra.Api.Tests;

/// <summary>
/// Registro cerrado (RF-29, decisión 18): <c>POST /api/auth/oidc/register</c> crea el perfil local y el usuario de Keycloak (con
/// el doble de la Admin API) solo con una invitación válida, sin enumerar correos y sin dejar estados a medias. La comprobación
/// contra un Keycloak real está en <see cref="KeycloakRealTests"/>. Una sola API en modo <c>oidc</c> con propietaria.
/// </summary>
[ClassDataSource<OidcFixture>(Shared = SharedType.PerClass)]
[NotInParallel(nameof(OidcRegisterTests))]
[ParallelGroup(Tandas.T1)]
public class OidcRegisterTests
{
    private const string Pass = ApiFactory.TestPass;
    private const string PolicyText = "La contraseña no cumple los requisitos (mínimo 10 caracteres, con mayúscula, minúscula, número y símbolo).";

    private readonly OidcFixture fx;

    public OidcRegisterTests(OidcFixture fx)
    {
        this.fx = fx;
        fx.Factory.IdpAdmin.Reset();
        fx.Links.Armed = false;
        fx.Links.Cancel = false;
    }

    private ApiFactory Factory => fx.Factory;
    private FakeIdpAdmin Idp => Factory.IdpAdmin;

    private static string NewEmail() => $"{Guid.NewGuid():N}@example.com";

    private static object Body(string? invite, string email, string password = Pass, string? name = "Lola") =>
        new { inviteCode = invite, email, displayName = name, password };

    private static Task<HttpResponseMessage> PostAsync(ApiFactory factory, object body) =>
        factory.CreateAnonymous().PostAsJsonAsync("/api/auth/oidc/register", body);

    private Task<HttpResponseMessage> RegisterAsync(object body) => PostAsync(Factory, body);

    private async Task<string> InviteAsync(object? body = null) => (await fx.World.CreateInviteAsync(body ?? new { maxUses = 1000 })).Code;

    private Task<int> UsesAsync(string code, ApiFactory? factory = null) =>
        (factory ?? Factory).WithDbAsync(db => db.Invites.Where(i => i.Code == code).Select(i => i.Uses).SingleAsync());

    private Task<int> LocalCountAsync(string email) =>
        Factory.WithDbAsync(db => db.Users.Where(u => u.Email == email).CountAsync());

    private Task<int> UserTotalAsync() => Factory.WithDbAsync(db => db.Users.CountAsync());

    /// <summary>Cuerpo del problema sin el <c>traceId</c>, que cambia en cada petición.</summary>
    private static async Task<string> ProblemAsync(HttpResponseMessage response) =>
        System.Text.RegularExpressions.Regex.Replace(await response.Content.ReadAsStringAsync(), "\"traceId\":\"[^\"]*\"", "\"traceId\":\"-\"");

    private static async Task<Dictionary<string, string[]>> ErrorsAsync(HttpResponseMessage response)
    {
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return doc.RootElement.GetProperty("errors").EnumerateObject().ToDictionary(p => p.Name, p => p.Value.EnumerateArray().Select(e => e.GetString()!).ToArray());
    }

    private static async Task<(ApiFactory Factory, FakeOidcProvider Idp)> CreateAsync(string mode, Action<Dictionary<string, string?>>? configure = null)
    {
        var factory = new ApiFactory();
        var idp = await FakeOidcProvider.StartAsync();
        idp.Configure(factory, mode);
        configure?.Invoke(factory.Settings);
        await factory.InitializeAsync();
        return (factory, idp);
    }

    // ================= 1. Camino exitoso =================

    [Test]
    public async Task Con_invitacion_valida_crea_el_perfil_sin_contrasena_el_usuario_de_keycloak_y_el_vinculo_y_gasta_la_invitacion()
    {
        var email = NewEmail();
        var code = await InviteAsync();

        var response = await RegisterAsync(Body(code, email, name: "Nueva Persona"));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Created);
        // Sin sesión: la primera entrada es por Keycloak (con el alta de TOTP).
        await Assert.That(Session.RefreshCookieOf(response)).IsNull();
        await Assert.That(response.Headers.Contains("Authorization")).IsFalse();
        await Assert.That(await response.Content.ReadAsStringAsync()).IsEqualTo("{}");

        var local = await Factory.WithDbAsync(db => db.Users.AsNoTracking().SingleAsync(u => u.Email == email));
        await Assert.That(local.DisplayName).IsEqualTo("Nueva Persona");
        await Assert.That(local.PasswordHash).IsNull();
        var sub = await Factory.WithDbAsync(db => db.UserLogins.Where(l => l.UserId == local.Id && l.LoginProvider == "keycloak").Select(l => l.ProviderKey).SingleAsync());
        await Assert.That(Idp.Users.ContainsKey(sub)).IsTrue();
        await Assert.That(Idp.ByLocalId[local.Id.ToString()]).IsEqualTo(sub);
        await Assert.That(Idp.CreatedPasswords[sub]).IsEqualTo(Pass);
        await Assert.That(Idp.Users[sub].DisplayName).IsEqualTo("Nueva Persona");
        await Assert.That(await Factory.WithDbAsync(db => db.Members.AnyAsync(m => m.ServerId == fx.World.ServerId && m.UserId == local.Id))).IsTrue();
        await Assert.That(await UsesAsync(code)).IsEqualTo(1);
        await Assert.That(Idp.Count("CreateUserWithPassword", local.Id.ToString())).IsEqualTo(1);
    }

    [Test]
    public async Task La_primera_entrada_por_keycloak_encuentra_el_vinculo_y_abre_la_sesion_sin_pedir_invitacion()
    {
        var email = NewEmail();
        var response = await RegisterAsync(Body(await InviteAsync(), email));
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Created);
        var userId = await Factory.WithDbAsync(db => db.Users.Where(u => u.Email == email).Select(u => u.Id).SingleAsync());
        var sub = Idp.ByLocalId[userId.ToString()];

        var (_, callback) = await fx.Flow.RunAsync(fx.Flow.CreateClient(), OidcUsers.Spec(sub, email) with { Sid = Guid.NewGuid().ToString() }, "returnTo=/");

        await Assert.That(callback.StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        await Assert.That(OidcUsers.Location(callback)).IsEqualTo("/");
        await Assert.That(Session.RefreshCookieOf(callback)).IsNotNull();
        await Assert.That(await Factory.WithDbAsync(db => db.UserLogins.CountAsync(l => l.UserId == userId))).IsEqualTo(1);
    }

    [Test]
    public async Task El_primer_usuario_se_registra_sin_invitacion_y_sin_membresias()
    {
        var (factory, provider) = await CreateAsync("oidc");
        await using var _f = factory;
        await using var _p = provider;
        var email = NewEmail();

        var response = await PostAsync(factory, Body(null, email));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Created);
        var user = await factory.WithDbAsync(db => db.Users.SingleAsync());
        await Assert.That(user.Email).IsEqualTo(email);
        await Assert.That(await factory.WithDbAsync(db => db.Members.CountAsync())).IsEqualTo(0);
        await Assert.That(factory.IdpAdmin.Count("CreateUserWithPassword")).IsEqualTo(1);

        // Con un usuario ya creado, el segundo sin invitación es rechazado.
        var second = await PostAsync(factory, Body(null, NewEmail()));
        await Assert.That(second.StatusCode).IsEqualTo(HttpStatusCode.Forbidden);
        await Assert.That(factory.IdpAdmin.Count("CreateUserWithPassword")).IsEqualTo(1);
    }

    // ================= 2. Validaciones y reglas de negocio =================

    [Test]
    [Arguments("")]
    [Arguments("   ")]
    [Arguments("sin-arroba")]
    [Arguments("a@@example.com")]
    [Arguments("a b@example.com")]
    [Arguments("Ana <ana@example.com>")]
    [Arguments(".a@example.com")]
    [Arguments("a..b@example.com")]
    [Arguments("a@dom_inio.example.com")]
    public async Task Un_correo_no_valido_da_400_en_email_sin_tocar_keycloak_ni_la_base(string email)
    {
        var code = await InviteAsync();
        var before = await UserTotalAsync();

        var response = await RegisterAsync(Body(code, email));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((await ErrorsAsync(response)).ContainsKey("email")).IsTrue();
        await Assert.That(Idp.Calls).IsEmpty();
        await Assert.That(await UserTotalAsync()).IsEqualTo(before);
        await Assert.That(await UsesAsync(code)).IsEqualTo(0);
    }

    [Test]
    public async Task Un_correo_que_keycloak_rechazaria_se_rechaza_antes_de_llamarle()
    {
        var code = await InviteAsync();

        var response = await RegisterAsync(Body(code, new string('a', 65) + "@example.com"));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((await ErrorsAsync(response)).ContainsKey("email")).IsTrue();
        await Assert.That(Idp.Calls).IsEmpty();
    }

    [Test]
    [Arguments(null)]
    [Arguments("")]
    [Arguments("   ")]
    [Arguments("Este nombre tiene más de treinta y dos caracteres")]
    [Arguments("Con\ncontrol")]
    public async Task Un_nombre_no_valido_da_400_en_displayName(string? name)
    {
        var response = await RegisterAsync(Body(await InviteAsync(), NewEmail(), name: name));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((await ErrorsAsync(response)).ContainsKey("displayName")).IsTrue();
        await Assert.That(Idp.Calls).IsEmpty();
    }

    public static IEnumerable<Func<PasswordPolicyTests.Vector>> Vectors() => PasswordPolicyTests.Vectors();

    [Test]
    [MethodDataSource(nameof(Vectors))]
    public async Task La_tabla_compartida_de_contrasenas_da_el_mismo_resultado_que_el_registro_local(PasswordPolicyTests.Vector vector)
    {
        var email = NewEmail();

        var response = await RegisterAsync(Body(await InviteAsync(), email, vector.Value));

        await Assert.That(response.StatusCode).IsEqualTo(vector.Valid ? HttpStatusCode.Created : HttpStatusCode.BadRequest).Because(vector.Case);
        if (vector.Valid) return;
        var errors = await ErrorsAsync(response);
        await Assert.That(errors.Keys.Single()).IsEqualTo("password");
        await Assert.That(errors["password"][0]).IsEqualTo(PolicyText);
        await Assert.That(Idp.Calls).IsEmpty();
        await Assert.That(await LocalCountAsync(email)).IsEqualTo(0);
    }

    [Test]
    public async Task Sin_contrasena_o_con_mas_de_128_caracteres_da_400_en_password()
    {
        var code = await InviteAsync();
        var missing = await RegisterAsync(new { inviteCode = code, email = NewEmail(), displayName = "Lola" });
        var tooLong = await RegisterAsync(Body(code, NewEmail(), "Aa1-" + new string('x', 125)));

        await Assert.That(missing.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((await ErrorsAsync(missing)).ContainsKey("password")).IsTrue();
        await Assert.That(tooLong.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((await ErrorsAsync(tooLong)).ContainsKey("password")).IsTrue();
        await Assert.That(Idp.Calls).IsEmpty();
    }

    [Test]
    public async Task Un_codigo_de_mas_de_64_caracteres_da_400_en_inviteCode()
    {
        var response = await RegisterAsync(Body(new string('x', 65), NewEmail()));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((await ErrorsAsync(response)).ContainsKey("inviteCode")).IsTrue();
        await Assert.That(Idp.Calls).IsEmpty();
    }

    [Test]
    public async Task Un_cuerpo_ausente_o_vacio_da_400()
    {
        var http = Factory.CreateAnonymous();

        var empty = await http.PostAsync("/api/auth/oidc/register", new StringContent("{}", System.Text.Encoding.UTF8, "application/json"));
        var none = await http.PostAsync("/api/auth/oidc/register", null);

        await Assert.That(empty.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((int)none.StatusCode).IsGreaterThanOrEqualTo(400).And.IsLessThan(500);
        await Assert.That(Idp.Calls).IsEmpty();
    }

    // ================= 3. Casos límite =================

    [Test]
    public async Task Los_limites_exactos_de_nombre_y_contrasena_se_aceptan_y_el_correo_se_recorta()
    {
        var email = NewEmail();
        var longPassword = "Aa1-" + new string('x', 124); // 128

        var response = await RegisterAsync(Body(await InviteAsync(), $"  {email}  ", longPassword, new string('n', 32)));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Created);
        await Assert.That(await LocalCountAsync(email)).IsEqualTo(1);
        await Assert.That(Idp.CreatedPasswords.Values.Single()).IsEqualTo(longPassword);
    }

    [Test]
    public async Task El_nombre_se_guarda_sin_espacios_en_los_extremos_y_con_unicode()
    {
        var email = NewEmail();

        var response = await RegisterAsync(Body(await InviteAsync(), email, name: "  Ñandú ✓  "));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Created);
        await Assert.That(await Factory.WithDbAsync(db => db.Users.Where(u => u.Email == email).Select(u => u.DisplayName).SingleAsync())).IsEqualTo("Ñandú ✓");
    }

    [Test]
    public async Task La_ultima_invitacion_disponible_se_gasta_una_vez_y_la_siguiente_da_403()
    {
        var code = await InviteAsync(new { maxUses = 1 });

        var first = await RegisterAsync(Body(code, NewEmail()));
        var second = await RegisterAsync(Body(code, NewEmail()));

        await Assert.That(first.StatusCode).IsEqualTo(HttpStatusCode.Created);
        await Assert.That(second.StatusCode).IsEqualTo(HttpStatusCode.Forbidden);
        await Assert.That(await UsesAsync(code)).IsEqualTo(1);
        await Assert.That(Idp.Count("CreateUserWithPassword")).IsEqualTo(1);
    }

    // ================= 4. Errores y excepciones =================

    [Test]
    public async Task Si_keycloak_rechaza_la_contrasena_da_400_en_password_y_no_queda_nada_creado()
    {
        var email = NewEmail();
        var code = await InviteAsync();
        Idp.RejectPasswords = true;

        var response = await RegisterAsync(Body(code, email));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        var errors = await ErrorsAsync(response);
        await Assert.That(errors.Keys.Single()).IsEqualTo("password");
        await Assert.That(errors["password"][0]).IsEqualTo(PolicyText);
        await Assert.That(await LocalCountAsync(email)).IsEqualTo(0);
        await Assert.That(await UsesAsync(code)).IsEqualTo(0);
        await Assert.That(Idp.Users).IsEmpty();
        await Assert.That(Idp.Count("DeleteUser")).IsEqualTo(0);
    }

    [Test]
    public async Task Si_keycloak_rechaza_el_correo_da_400_en_email_y_no_queda_nada_creado()
    {
        var email = NewEmail();
        var code = await InviteAsync();
        Idp.RejectedEmails[email] = 0;

        var response = await RegisterAsync(Body(code, email));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((await ErrorsAsync(response)).Keys.Single()).IsEqualTo("email");
        await Assert.That(await LocalCountAsync(email)).IsEqualTo(0);
        await Assert.That(await UsesAsync(code)).IsEqualTo(0);
    }

    [Test]
    public async Task Un_correo_ya_usado_en_keycloak_da_el_mismo_409_generico_sin_perfil_local_y_sin_gastar_la_invitacion()
    {
        var email = NewEmail();
        var code = await InviteAsync();
        Idp.ByEmail[email] = Guid.NewGuid().ToString();

        var response = await RegisterAsync(Body(code, email));
        var localDuplicate = await RegisterAsync(Body(code, fx.World.Member.Email));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Conflict);
        await Assert.That(localDuplicate.StatusCode).IsEqualTo(HttpStatusCode.Conflict);
        var problem = await ProblemAsync(response);
        await Assert.That(problem).Contains(OidcRegisterEndpoint.ConflictMessage);
        await Assert.That(await ProblemAsync(localDuplicate)).IsEqualTo(problem);
        await Assert.That(await LocalCountAsync(email)).IsEqualTo(0);
        await Assert.That(await UsesAsync(code)).IsEqualTo(0);
        await Assert.That(Idp.Count("DeleteUser")).IsEqualTo(0);
    }

    [Test]
    public async Task Un_correo_ya_registrado_en_local_da_409_sin_gastar_la_invitacion_y_sin_llamar_a_keycloak_aunque_cambien_las_mayusculas()
    {
        var code = await InviteAsync();
        var existing = fx.World.Member.Email;

        var exact = await RegisterAsync(Body(code, existing));
        var upper = await RegisterAsync(Body(code, existing.ToUpperInvariant()));

        await Assert.That(exact.StatusCode).IsEqualTo(HttpStatusCode.Conflict);
        await Assert.That(upper.StatusCode).IsEqualTo(HttpStatusCode.Conflict);
        await Assert.That(await UsesAsync(code)).IsEqualTo(0);
        await Assert.That(Idp.Count("CreateUserWithPassword")).IsEqualTo(0);
    }

    [Test]
    public async Task Keycloak_caido_da_503_sin_perfil_local_sin_gastar_la_invitacion_y_sin_enviar_nada_mas()
    {
        var email = NewEmail();
        var code = await InviteAsync();
        Idp.FailWith = new IdpAdminException("No se pudo contactar con Keycloak.");

        var response = await RegisterAsync(Body(code, email));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.ServiceUnavailable);
        await Assert.That(await LocalCountAsync(email)).IsEqualTo(0);
        await Assert.That(await UsesAsync(code)).IsEqualTo(0);
        // Sin respuesta no se sabe si se creó: se busca por el atributo para limpiar (aquí tampoco responde).
        await Assert.That(Idp.Count("FindByAttribute")).IsEqualTo(1);
    }

    [Test]
    public async Task Si_keycloak_crea_el_usuario_pero_la_respuesta_se_pierde_se_borra_por_el_atributo()
    {
        var email = NewEmail();
        var code = await InviteAsync();
        Idp.LoseCreateResponse = true;

        var response = await RegisterAsync(Body(code, email));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.ServiceUnavailable);
        await Assert.That(Idp.Users).IsEmpty();
        await Assert.That(Idp.Count("DeleteUser")).IsEqualTo(1);
        await Assert.That(await LocalCountAsync(email)).IsEqualTo(0);
        await Assert.That(await UsesAsync(code)).IsEqualTo(0);
    }

    [Test]
    public async Task Un_rechazo_de_keycloak_que_no_es_de_datos_da_503_sin_buscar_huerfanos()
    {
        var code = await InviteAsync();
        Idp.FailWith = new IdpAdminException("Keycloak respondió 403.", status: 403);

        var response = await RegisterAsync(Body(code, NewEmail()));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.ServiceUnavailable);
        await Assert.That(Idp.Count("FindByAttribute")).IsEqualTo(0);
        await Assert.That(await UsesAsync(code)).IsEqualTo(0);
    }

    [Test]
    public async Task Si_falla_la_base_despues_de_crear_en_keycloak_se_borra_el_usuario_y_no_queda_nada_local()
    {
        var email = NewEmail();
        var code = await InviteAsync();
        fx.Links.Armed = true;

        var response = await RegisterAsync(Body(code, email));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.InternalServerError);
        await Assert.That(Idp.Count("CreateUserWithPassword")).IsEqualTo(1);
        await Assert.That(Idp.Count("DeleteUser")).IsEqualTo(1);
        await Assert.That(Idp.Users).IsEmpty();
        await Assert.That(await LocalCountAsync(email)).IsEqualTo(0);
        await Assert.That(await UsesAsync(code)).IsEqualTo(0);
    }

    [Test]
    public async Task Si_tampoco_se_puede_borrar_el_usuario_de_keycloak_la_respuesta_sigue_siendo_500_y_el_aviso_solo_lleva_ids()
    {
        var email = NewEmail();
        var code = await InviteAsync();
        fx.Links.Armed = true;
        Idp.FailOps["DeleteUser"] = new IdpAdminException("No se pudo contactar con Keycloak.");

        var response = await RegisterAsync(Body(code, email));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.InternalServerError);
        await Assert.That(Idp.Count("DeleteUser")).IsEqualTo(1);
        await Assert.That(await LocalCountAsync(email)).IsEqualTo(0);
        await Assert.That(Factory.Logs.Any(l => l.Contains("No se pudo borrar de Keycloak la cuenta recién creada"))).IsTrue();
        await Assert.That(Factory.Logs.Any(l => l.Contains(email))).IsFalse();
    }

    // Cancelación de la petición: nunca puede quedar un usuario de Keycloak sin perfil local.

    [Test]
    public async Task Una_cancelacion_antes_de_crear_en_keycloak_no_deja_nada()
    {
        var email = NewEmail();
        var code = await InviteAsync();
        Idp.FailOps["CreateUserWithPassword"] = new OperationCanceledException();

        var response = await RegisterAsync(Body(code, email));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.InternalServerError);
        await Assert.That(Idp.Users).IsEmpty();
        await Assert.That(await LocalCountAsync(email)).IsEqualTo(0);
        await Assert.That(await UsesAsync(code)).IsEqualTo(0);
    }

    [Test]
    public async Task Una_cancelacion_mientras_keycloak_crea_el_usuario_lo_borra_por_el_atributo()
    {
        var email = NewEmail();
        var code = await InviteAsync();
        Idp.CancelAfterCreate = true;

        var response = await RegisterAsync(Body(code, email));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.InternalServerError);
        await Assert.That(Idp.Count("DeleteUser")).IsEqualTo(1);
        await Assert.That(Idp.Users).IsEmpty();
        await Assert.That(await LocalCountAsync(email)).IsEqualTo(0);
        await Assert.That(await UsesAsync(code)).IsEqualTo(0);
        // El reintento con la misma invitación ya no choca con un usuario huérfano.
        Idp.CancelAfterCreate = false;
        await Assert.That((await RegisterAsync(Body(code, email))).StatusCode).IsEqualTo(HttpStatusCode.Created);
    }

    [Test]
    public async Task Una_cancelacion_despues_de_crear_en_keycloak_y_antes_del_commit_lo_borra()
    {
        var email = NewEmail();
        var code = await InviteAsync();
        fx.Links.Armed = true;
        fx.Links.Cancel = true;

        var response = await RegisterAsync(Body(code, email));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.InternalServerError);
        await Assert.That(Idp.Count("CreateUserWithPassword")).IsEqualTo(1);
        await Assert.That(Idp.Count("DeleteUser")).IsEqualTo(1);
        await Assert.That(Idp.Users).IsEmpty();
        await Assert.That(await LocalCountAsync(email)).IsEqualTo(0);
        await Assert.That(await UsesAsync(code)).IsEqualTo(0);
    }

    [Test]
    public async Task Un_cliente_que_cancela_la_peticion_a_mitad_no_deja_usuario_en_keycloak()
    {
        var email = NewEmail();
        var code = await InviteAsync();
        // El retraso ocurre DESPUÉS de crear el usuario: al cancelarse la petición ya existe en Keycloak y la API aún no tiene su id.
        Idp.CreateDelayAfterMs = 2000;
        using var cts = new CancellationTokenSource(TimeSpan.FromMilliseconds(300));

        try { await Factory.CreateAnonymous().PostAsJsonAsync("/api/auth/oidc/register", Body(code, email), cts.Token); }
        catch (OperationCanceledException) { }
        await Task.Delay(2500); // la API termina de abortar y compensar

        await Assert.That(Idp.Count("CreateUserWithPassword")).IsEqualTo(1);
        await Assert.That(Idp.Count("DeleteUser")).IsEqualTo(1);
        await Assert.That(Idp.Users).IsEmpty();
        await Assert.That(await LocalCountAsync(email)).IsEqualTo(0);
        await Assert.That(await UsesAsync(code)).IsEqualTo(0);
    }

    // ================= 5. Comportamientos negativos =================

    [Test]
    public async Task Sin_invitacion_o_con_una_invalida_da_403_identico_para_un_correo_existente_y_uno_nuevo_sin_llamar_a_keycloak()
    {
        var newEmail = NewEmail();
        var existing = fx.World.Member.Email;
        var before = await UserTotalAsync();

        var bodies = new List<string>();
        foreach (var invite in new string?[] { null, "", "no-existe" })
        foreach (var email in new[] { newEmail, existing })
        {
            var response = await RegisterAsync(Body(invite, email));
            await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Forbidden);
            bodies.Add(await ProblemAsync(response));
        }

        await Assert.That(bodies.Distinct().Count()).IsEqualTo(1);
        await Assert.That(bodies[0]).Contains(OidcRegisterEndpoint.ClosedMessage);
        await Assert.That(bodies[0]).DoesNotContain(existing);
        await Assert.That(Idp.Calls).IsEmpty();
        await Assert.That(await LocalCountAsync(newEmail)).IsEqualTo(0);
        await Assert.That(await UserTotalAsync()).IsEqualTo(before);
    }

    [Test]
    public async Task Una_invitacion_caducada_o_agotada_da_403_aunque_el_correo_ya_exista_y_keycloak_este_caido()
    {
        var expired = await InviteAsync(new { maxUses = 5 });
        await Factory.WithDbAsync(db => db.Invites.Where(i => i.Code == expired)
            .ExecuteUpdateAsync(s => s.SetProperty(i => i.ExpiresAt, DateTimeOffset.UtcNow.AddMinutes(-1))));
        var spent = await InviteAsync(new { maxUses = 1 });
        await Factory.WithDbAsync(db => db.Invites.Where(i => i.Code == spent).ExecuteUpdateAsync(s => s.SetProperty(i => i.Uses, 1)));
        Idp.FailWith = new IdpAdminException("No se pudo contactar con Keycloak.");

        foreach (var code in new[] { expired, spent })
        {
            var response = await RegisterAsync(Body(code, fx.World.Member.Email));
            await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Forbidden);
        }

        await Assert.That(Idp.Calls).IsEmpty();
    }

    [Test]
    public async Task La_contrasena_nunca_aparece_en_las_respuestas_ni_el_correo_en_los_errores_de_validacion()
    {
        var email = NewEmail();
        var code = await InviteAsync();
        var secret = "Aa1-" + Guid.NewGuid().ToString("N");

        var ok = await RegisterAsync(Body(code, email, secret));
        var conflict = await RegisterAsync(Body(code, email, secret));
        var weak = await RegisterAsync(Body(code, email, "corta"));
        var forbidden = await RegisterAsync(Body(null, NewEmail(), secret));

        foreach (var response in new[] { ok, conflict, weak, forbidden })
        {
            var text = await response.Content.ReadAsStringAsync();
            await Assert.That(text).DoesNotContain(secret);
            await Assert.That(text).DoesNotContain("corta");
            await Assert.That(text).DoesNotContain(email);
        }
    }

    [Test]
    public async Task Los_logs_no_llevan_el_correo_ni_la_contrasena_en_ningun_camino()
    {
        var email = NewEmail();
        var other = NewEmail();
        var secret = "Aa1-" + Guid.NewGuid().ToString("N");
        var code = await InviteAsync();

        await RegisterAsync(Body(code, email, secret));                       // 201
        await RegisterAsync(Body(code, email, secret));                       // 409 local
        await RegisterAsync(Body(null, other, secret));                       // 403
        await RegisterAsync(Body(code, NewEmail(), "corta"));                 // 400
        Idp.FailWith = new IdpAdminException("No se pudo contactar con Keycloak.");
        await RegisterAsync(Body(code, other, secret));                       // 503
        Idp.FailWith = null;
        fx.Links.Armed = true;
        await RegisterAsync(Body(code, other, secret));                       // 500 con compensación

        var logs = string.Join('\n', Factory.Logs);
        await Assert.That(logs).DoesNotContain(secret);
        await Assert.That(logs).DoesNotContain(email);
        await Assert.That(logs).DoesNotContain(other);
        await Assert.That(logs).DoesNotContain("corta");
    }

    [Test]
    public async Task En_local_y_en_dual_el_endpoint_no_existe_y_da_404()
    {
        foreach (var mode in new[] { "local", "dual" })
        {
            FakeOidcProvider? provider = null;
            ApiFactory factory;
            if (mode == "local")
            {
                factory = new ApiFactory { Settings = { ["Auth:Mode"] = "local" } };
                await factory.InitializeAsync();
            }
            else
            {
                (factory, provider) = await CreateAsync("dual");
            }
            await using var _f = factory;
            await using var _p = provider;

            var response = await PostAsync(factory, Body("x", NewEmail()));

            await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NotFound);
            await Assert.That(response.Content.Headers.ContentType?.MediaType).IsEqualTo("application/problem+json");
            await Assert.That(factory.IdpAdmin.Calls).IsEmpty();
        }
    }

    [Test]
    public async Task El_registro_con_contrasena_propia_sigue_sin_existir_en_oidc()
    {
        var response = await Factory.CreateAnonymous().PostAsJsonAsync("/api/auth/register",
            new { email = NewEmail(), displayName = "Lola", password = Pass, inviteCode = await InviteAsync() });

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NotFound);
    }

    // ================= 6. Interacciones y dependencias =================

    [Test]
    public async Task Cinco_registros_simultaneos_con_una_invitacion_de_un_uso_crean_una_sola_cuenta()
    {
        var code = await InviteAsync(new { maxUses = 1 });
        Idp.CreateDelayMs = 150;
        var emails = Enumerable.Range(0, 5).Select(_ => NewEmail()).ToArray();

        var responses = await Task.WhenAll(emails.Select(email => RegisterAsync(Body(code, email))));

        await Assert.That(responses.Count(r => r.StatusCode == HttpStatusCode.Created)).IsEqualTo(1);
        await Assert.That(responses.Count(r => r.StatusCode == HttpStatusCode.Forbidden)).IsEqualTo(4);
        await Assert.That(await UsesAsync(code)).IsEqualTo(1);
        await Assert.That(Idp.Count("CreateUserWithPassword")).IsEqualTo(1);
        await Assert.That(Idp.Users.Count).IsEqualTo(1);
        var local = await Factory.WithDbAsync(db => db.Users.CountAsync(u => emails.Contains(u.Email!)));
        await Assert.That(local).IsEqualTo(1);
    }

    [Test]
    public async Task Dos_registros_simultaneos_con_el_mismo_correo_crean_una_sola_cuenta_y_la_otra_da_409()
    {
        var code = await InviteAsync();
        var email = NewEmail();
        Idp.CreateDelayMs = 100;

        var responses = await Task.WhenAll(RegisterAsync(Body(code, email)), RegisterAsync(Body(code, email)));

        await Assert.That(responses.Count(r => r.StatusCode == HttpStatusCode.Created)).IsEqualTo(1);
        await Assert.That(responses.Count(r => r.StatusCode == HttpStatusCode.Conflict)).IsEqualTo(1);
        await Assert.That(await LocalCountAsync(email)).IsEqualTo(1);
        await Assert.That(await UsesAsync(code)).IsEqualTo(1);
    }

    [Test]
    public async Task Usa_la_politica_de_limite_auth_y_la_tercera_peticion_da_429()
    {
        var (factory, provider) = await CreateAsync("oidc", s =>
        {
            s["RateLimiting:Enabled"] = "true";
            s["RateLimiting:AuthPermitLimit"] = "2";
        });
        await using var _f = factory;
        await using var _p = provider;

        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i < 3; i++) statuses.Add((await PostAsync(factory, Body("x", NewEmail()))).StatusCode);

        await Assert.That(statuses[0]).IsEqualTo(HttpStatusCode.Created); // primer usuario: sin invitación
        await Assert.That(statuses[1]).IsEqualTo(HttpStatusCode.Forbidden);
        await Assert.That(statuses[2]).IsEqualTo((HttpStatusCode)429);
    }

    [Test]
    public async Task Start_acepta_login_hint_y_lo_pasa_a_keycloak_pero_rechaza_los_excesivos_o_con_control()
    {
        var ok = await fx.Flow.StartAsync(fx.Flow.CreateClient(), "login_hint=ana%40example.com&intent=register");
        var tooLong = await fx.Flow.StartAsync(fx.Flow.CreateClient(), "login_hint=" + new string('a', 257));
        var control = await fx.Flow.StartAsync(fx.Flow.CreateClient(), "login_hint=a%0Ab");
        var none = await fx.Flow.StartAsync(fx.Flow.CreateClient(), "intent=register");

        await Assert.That(ok.Response.StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        await Assert.That(ok.AuthRequest["login_hint"]).IsEqualTo("ana@example.com");
        await Assert.That(ok.AuthRequest.ContainsKey("prompt")).IsFalse();
        await Assert.That(ok.State).DoesNotContain("ana@example.com");
        await Assert.That(tooLong.Response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That(control.Response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That(none.AuthRequest.ContainsKey("login_hint")).IsFalse();
    }
}
