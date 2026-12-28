using System.Net;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.JsonWebTokens;
using SomosCotorra.Api.Auth;
using SomosCotorra.Api.Realtime;
using SomosCotorra.Api.Tests.Support;
using TUnit.Assertions.Enums;

namespace SomosCotorra.Api.Tests;

/// <summary>
/// Flujo OIDC contra el doble de Keycloak (RF-07, RF-08, RF-09, RF-10, RF-25, RNF-01, RNF-03). Una sola API en modo
/// <c>oidc</c> con propietaria: el alta de usuarios nuevos exige invitación. Se ejecutan de una en una porque comparten el
/// doble de la Admin API y el de Keycloak.
/// </summary>
[ClassDataSource<OidcFixture>(Shared = SharedType.PerClass)]
[NotInParallel(nameof(OidcTests))]
[ParallelGroup(Tandas.T1)]
public class OidcTests(OidcFixture fx)
{
    private ApiFactory Factory => fx.Factory;
    private OidcFlow Flow => fx.Flow;

    private static string NewEmail() => $"{Guid.NewGuid():N}@example.com";

    private static IdTokenSpec Spec(string? sub = null, string? email = null, string? name = "Lola") =>
        new() { Sub = sub ?? Guid.NewGuid().ToString(), Email = email ?? NewEmail(), DisplayName = name };

    private static string Location(HttpResponseMessage response) => response.Headers.Location?.OriginalString ?? "";

    private async Task<string> InviteAsync(object? body = null) => (await fx.World.CreateInviteAsync(body ?? new { maxUses = 20 })).Code;

    private sealed record Joined(string Sub, string Email, string Sid, Guid UserId, string RefreshCookie);

    /// <summary>Alta de un usuario nuevo por OIDC con una invitación; devuelve su sesión (cookie de refresh).</summary>
    private async Task<Joined> JoinAsync(string? displayName = "Lola")
    {
        var invite = await InviteAsync();
        var spec = Spec(name: displayName) with { Sid = Guid.NewGuid().ToString() };
        var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), spec, $"invite={invite}");
        await Assert.That(callback.StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        var cookie = Session.RefreshCookieOf(callback);
        await Assert.That(cookie).IsNotNull();
        var userId = await Factory.WithDbAsync(db => db.UserLogins.Where(l => l.ProviderKey == spec.Sub).Select(l => l.UserId).SingleAsync());
        return new Joined(spec.Sub, spec.Email!, spec.Sid!, userId, cookie!);
    }

    private Task<int> FamiliesAsync(Guid userId) =>
        Factory.WithDbAsync(db => db.RefreshTokens.Where(t => t.UserId == userId).Select(t => t.FamilyId).Distinct().CountAsync());

    private Task<DateTimeOffset?> ReauthAsync(string refreshCookie)
    {
        var hash = TokenService.Hash(refreshCookie);
        return Factory.WithDbAsync(async db =>
        {
            var familyId = await db.RefreshTokens.Where(t => t.TokenHash == hash).Select(t => t.FamilyId).SingleAsync();
            return await db.RefreshTokens.Where(t => t.FamilyId == familyId).MaxAsync(t => t.ReauthenticatedAt);
        });
    }

    private static HttpRequestMessage Callback(string query, string? cookies)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, "/api/auth/oidc/callback?" + query);
        if (!string.IsNullOrEmpty(cookies)) request.Headers.Add("Cookie", cookies);
        return request;
    }

    private static HttpRequestMessage Logout(string refreshCookie)
    {
        var logout = new HttpRequestMessage(HttpMethod.Post, "/api/auth/logout");
        logout.Headers.Add("Cookie", $"{AuthEndpoints.CookieName}={refreshCookie}");
        return logout;
    }

    // ---- 1. Camino exitoso ----

    [Test]
    public async Task Alta_con_invitacion_abre_sesion_propia_con_sub_local_y_une_al_servidor()
    {
        var invite = await InviteAsync(new { maxUses = 5 });
        await using var owner = await HubProbe.ConnectAsync(Factory, fx.World.Owner);
        var spec = Spec(name: "Recién llegada") with { Sid = Guid.NewGuid().ToString() };
        var http = Flow.CreateClient();

        var (_, callback) = await Flow.RunAsync(http, spec, $"invite={invite}&returnTo=/servers%3Ftab%3D1");

        await Assert.That(callback.StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        await Assert.That(Location(callback)).IsEqualTo("/servers?tab=1");
        var cookie = Session.RefreshCookieOf(callback);
        await Assert.That(cookie).IsNotNull();

        // La cookie de refresh es la de siempre y devuelve un access token con el Guid local como sub.
        var refresh = await Session.RefreshWith(Factory.CreateAnonymous(), cookie);
        await Assert.That(refresh.StatusCode).IsEqualTo(HttpStatusCode.OK);
        var body = await refresh.ReadAsync<AuthBody>();
        var jwt = new JsonWebTokenHandler().ReadJsonWebToken(body.AccessToken);
        var localId = await Factory.WithDbAsync(db => db.UserLogins
            .Where(l => l.LoginProvider == "keycloak" && l.ProviderKey == spec.Sub).Select(l => l.UserId).SingleAsync());
        await Assert.That(jwt.Subject).IsEqualTo(localId.ToString());
        await Assert.That(jwt.Subject).IsNotEqualTo(spec.Sub);
        await Assert.That(jwt.Claims.Any(c => c.Type == "sst")).IsTrue();
        await Assert.That(body.User.DisplayName).IsEqualTo("Recién llegada");

        var user = await Factory.WithDbAsync(db => db.Users.AsNoTracking().SingleAsync(u => u.Id == localId));
        await Assert.That(user.PasswordHash).IsNull();
        await Assert.That(user.Email).IsEqualTo(spec.Email);

        // Miembro del servidor de la invitación y los demás reciben MemberJoined.
        var joined = await owner.WaitForAsync(ChatEvents.MemberJoined,
            p => p.GetProperty("member").GetProperty("displayName").GetString() == "Recién llegada");
        await Assert.That(joined.GetProperty("serverId").GetGuid()).IsEqualTo(fx.World.ServerId);
        var isMember = await Factory.WithDbAsync(db => db.Members.AnyAsync(m => m.ServerId == fx.World.ServerId && m.UserId == localId));
        await Assert.That(isMember).IsTrue();
    }

    [Test]
    public async Task Un_usuario_vinculado_vuelve_a_entrar_con_el_mismo_perfil_y_se_guarda_el_sid()
    {
        var first = await JoinAsync();
        var users = await Factory.WithDbAsync(db => db.Users.CountAsync());

        var spec = Spec(first.Sub, first.Email) with { Sid = "sid-segunda-entrada" };
        var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), spec);

        await Assert.That(callback.StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        await Assert.That(Location(callback)).IsEqualTo("/");
        await Assert.That(await Factory.WithDbAsync(db => db.Users.CountAsync())).IsEqualTo(users);
        await Assert.That(await FamiliesAsync(first.UserId)).IsEqualTo(2);
        var withSid = await Factory.WithDbAsync(db => db.RefreshTokens.CountAsync(t => t.UserId == first.UserId && t.IdpSessionId == "sid-segunda-entrada"));
        await Assert.That(withSid).IsEqualTo(1);
    }

    [Test]
    public async Task El_primer_usuario_entra_sin_invitacion()
    {
        await using var idp = await FakeOidcProvider.StartAsync();
        await using var factory = new ApiFactory();
        idp.Configure(factory, "oidc");
        await factory.InitializeAsync();
        var flow = new OidcFlow(factory, idp);

        var (_, callback) = await flow.RunAsync(flow.CreateClient(), Spec(name: "Fundadora"));

        await Assert.That(callback.StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        await Assert.That(Location(callback)).IsEqualTo("/");
        await Assert.That(Session.RefreshCookieOf(callback)).IsNotNull();
        await Assert.That(await factory.WithDbAsync(db => db.Users.CountAsync())).IsEqualTo(1);
    }

    [Test]
    public async Task El_correo_de_keycloak_se_sincroniza_con_el_perfil_local()
    {
        var joined = await JoinAsync();
        var newEmail = NewEmail();
        var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), Spec(joined.Sub, newEmail));
        await Assert.That(callback.StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        var refresh = await Session.RefreshWith(Factory.CreateAnonymous(), Session.RefreshCookieOf(callback));
        var body = await refresh.ReadAsync<AuthBody>();
        await Assert.That(body.User.Email).IsEqualTo(newEmail);
    }

    [Test]
    public async Task La_rotacion_del_refresh_conserva_el_sid_y_la_reautenticacion()
    {
        var joined = await JoinAsync();
        var started = await Flow.StartAsync(Flow.CreateClient(), "purpose=reauth&returnTo=/settings", joined.RefreshCookie);
        var callback = await Flow.CallbackAsync(Flow.CreateClient(), started, Spec(joined.Sub, joined.Email), joined.RefreshCookie);
        await Assert.That(Location(callback)).IsEqualTo("/settings");
        await Assert.That(await ReauthAsync(joined.RefreshCookie)).IsNotNull();

        var refreshed = await Session.RefreshWith(Factory.CreateAnonymous(), joined.RefreshCookie);
        await Assert.That(refreshed.StatusCode).IsEqualTo(HttpStatusCode.OK);
        var newCookie = Session.RefreshCookieOf(refreshed)!;
        var hash = TokenService.Hash(newCookie);
        var row = await Factory.WithDbAsync(db => db.RefreshTokens.AsNoTracking().SingleAsync(t => t.TokenHash == hash));
        await Assert.That(row.IdpSessionId).IsEqualTo(joined.Sid);
        await Assert.That(row.ReauthenticatedAt).IsNotNull();
    }

    // ---- 2. Validaciones y reglas de negocio ----

    [Test]
    [Arguments("//example.com")]
    [Arguments("https://example.com")]
    [Arguments("/\\example.com")]
    [Arguments("javascript:alert(1)")]
    [Arguments("example.com/x")]
    [Arguments("/ok\r\nSet-Cookie:x=1")]
    public async Task El_destino_no_relativo_o_inseguro_se_sustituye_por_la_raiz(string returnTo)
    {
        var invite = await InviteAsync();
        var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), Spec(), $"invite={invite}&returnTo={Uri.EscapeDataString(returnTo)}");
        await Assert.That(callback.StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        await Assert.That(Location(callback)).IsEqualTo("/");
    }

    [Test]
    public async Task Un_destino_de_mas_de_512_caracteres_se_sustituye_por_la_raiz_y_uno_de_512_se_respeta()
    {
        var ok = "/" + new string('a', 511);
        var tooLong = "/" + new string('a', 512);
        var (_, accepted) = await Flow.RunAsync(Flow.CreateClient(), Spec(), $"invite={await InviteAsync()}&returnTo={Uri.EscapeDataString(ok)}");
        var (_, rejected) = await Flow.RunAsync(Flow.CreateClient(), Spec(), $"invite={await InviteAsync()}&returnTo={Uri.EscapeDataString(tooLong)}");
        await Assert.That(Location(accepted)).IsEqualTo(ok);
        await Assert.That(Location(rejected)).IsEqualTo("/");
    }

    [Test]
    public async Task Una_invitacion_caducada_agotada_o_inexistente_redirige_sin_consumirse()
    {
        var exhausted = await InviteAsync(new { maxUses = 1 });
        var first = await Flow.RunAsync(Flow.CreateClient(), Spec(), $"invite={exhausted}");
        await Assert.That(first.Callback.StatusCode).IsEqualTo(HttpStatusCode.Redirect);

        var expired = await InviteAsync(new { expiresAt = DateTimeOffset.UtcNow.AddDays(1) });
        await Factory.WithDbAsync(db => db.Invites.Where(i => i.Code == expired)
            .ExecuteUpdateAsync(s => s.SetProperty(i => i.ExpiresAt, DateTimeOffset.UtcNow.AddMinutes(-1))));

        foreach (var code in new[] { exhausted, expired, "no-existe", new string('x', 65) })
        {
            var started = await Flow.StartAsync(Flow.CreateClient(), $"invite={code}");
            await Assert.That(started.Response.StatusCode).IsEqualTo(HttpStatusCode.Redirect);
            await Assert.That(Location(started.Response)).IsEqualTo("/register?error=invite_invalid");
            await Assert.That(started.AuthRequest.Count).IsEqualTo(0); // no se llegó a Keycloak
        }
        var uses = await Factory.WithDbAsync(db => db.Invites.Where(i => i.Code == exhausted).Select(i => i.Uses).SingleAsync());
        await Assert.That(uses).IsEqualTo(1);
    }

    [Test]
    public async Task Los_parametros_desconocidos_del_inicio_dan_400()
    {
        var http = Flow.CreateClient();
        foreach (var query in new[] { "intent=admin", "purpose=delete", "action=drop" })
            await Assert.That((await http.GetAsync("/api/auth/oidc/start?" + query)).StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
    }

    [Test]
    public async Task Un_usuario_nuevo_sin_invitacion_no_obtiene_perfil_ni_vinculo()
    {
        var spec = Spec();
        var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), spec);

        await Assert.That(Location(callback)).IsEqualTo("/login?error=invite_required");
        await Assert.That(Session.RefreshCookieOf(callback)).IsNull();
        await Assert.That(await Factory.WithDbAsync(db => db.Users.AnyAsync(u => u.Email == spec.Email))).IsFalse();
        await Assert.That(await Factory.WithDbAsync(db => db.UserLogins.AnyAsync(l => l.ProviderKey == spec.Sub))).IsFalse();
    }

    [Test]
    public async Task Un_correo_de_un_usuario_local_sin_vinculo_da_account_conflict_y_no_consume_la_invitacion()
    {
        var local = await Factory.CreateUserAsync();
        var invite = await InviteAsync(new { maxUses = 3 });
        var spec = Spec(email: local.Email);

        var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), spec, $"invite={invite}");

        await Assert.That(Location(callback)).IsEqualTo("/login?error=account_conflict");
        await Assert.That(Session.RefreshCookieOf(callback)).IsNull();
        await Assert.That(await Factory.WithDbAsync(db => db.UserLogins.AnyAsync(l => l.ProviderKey == spec.Sub))).IsFalse();
        var uses = await Factory.WithDbAsync(db => db.Invites.Where(i => i.Code == invite).Select(i => i.Uses).SingleAsync());
        await Assert.That(uses).IsEqualTo(0);
    }

    [Test]
    [Arguments(null)]
    [Arguments("")]
    [Arguments("   ")]
    [Arguments("Nombre\u0007con control")]
    [Arguments("Un nombre visible que supera de largo los treinta y dos caracteres")]
    public async Task Un_nombre_visible_no_valido_de_keycloak_se_sustituye_por_Usuario(string? displayName)
    {
        var joined = await JoinAsync(displayName);
        var name = await Factory.WithDbAsync(db => db.Users.Where(u => u.Id == joined.UserId).Select(u => u.DisplayName).SingleAsync());
        await Assert.That(name).IsEqualTo("Usuario");
    }

    [Test]
    public async Task Sin_correo_en_el_id_token_no_se_crea_perfil_ni_se_consume_la_invitacion()
    {
        var invite = await InviteAsync();
        var spec = new IdTokenSpec { Sub = Guid.NewGuid().ToString(), DisplayName = "Sin correo" };
        var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), spec, $"invite={invite}");
        await Assert.That(Location(callback)).IsEqualTo("/login?error=oidc");
        await Assert.That(await Factory.WithDbAsync(db => db.UserLogins.AnyAsync(l => l.ProviderKey == spec.Sub))).IsFalse();
        var uses = await Factory.WithDbAsync(db => db.Invites.Where(i => i.Code == invite).Select(i => i.Uses).SingleAsync());
        await Assert.That(uses).IsEqualTo(0);
    }

    // ---- 3. Casos límite ----

    [Test]
    public async Task Un_sid_de_mas_de_64_caracteres_no_se_guarda()
    {
        var invite = await InviteAsync();
        var spec = Spec() with { Sid = new string('s', 65) };
        var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), spec, $"invite={invite}");
        await Assert.That(callback.StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        var hash = TokenService.Hash(Session.RefreshCookieOf(callback)!);
        var sid = await Factory.WithDbAsync(db => db.RefreshTokens.Where(t => t.TokenHash == hash).Select(t => t.IdpSessionId).SingleAsync());
        await Assert.That(sid).IsNull();
    }

    [Test]
    public async Task Dos_callbacks_simultaneos_del_mismo_sub_nuevo_crean_un_solo_perfil()
    {
        var invite = await InviteAsync(new { maxUses = 5 });
        var spec = Spec();
        var a = await Flow.StartAsync(Flow.CreateClient(), $"invite={invite}");
        var b = await Flow.StartAsync(Flow.CreateClient(), $"invite={invite}");

        var results = await Task.WhenAll(
            Flow.CallbackAsync(Flow.CreateClient(), a, spec), Flow.CallbackAsync(Flow.CreateClient(), b, spec));

        await Assert.That(results.All(r => r.StatusCode == HttpStatusCode.Redirect && Session.RefreshCookieOf(r) is not null)).IsTrue();
        await Assert.That(await Factory.WithDbAsync(db => db.UserLogins.CountAsync(l => l.ProviderKey == spec.Sub))).IsEqualTo(1);
        await Assert.That(await Factory.WithDbAsync(db => db.Users.CountAsync(u => u.Email == spec.Email))).IsEqualTo(1);
    }

    [Test]
    public async Task Una_invitacion_de_un_uso_con_dos_callbacks_de_subs_distintos_da_perfil_a_uno_solo()
    {
        var invite = await InviteAsync(new { maxUses = 1 });
        var specA = Spec();
        var specB = Spec();
        var a = await Flow.StartAsync(Flow.CreateClient(), $"invite={invite}");
        var b = await Flow.StartAsync(Flow.CreateClient(), $"invite={invite}");

        var results = await Task.WhenAll(
            Flow.CallbackAsync(Flow.CreateClient(), a, specA), Flow.CallbackAsync(Flow.CreateClient(), b, specB));

        var locations = results.Select(Location).Order().ToList();
        await Assert.That(locations).IsEquivalentTo(new[] { "/", "/login?error=invite_required" }.Order().ToList(), CollectionOrdering.Matching);
        var profiles = await Factory.WithDbAsync(db => db.UserLogins.CountAsync(l => l.ProviderKey == specA.Sub || l.ProviderKey == specB.Sub));
        await Assert.That(profiles).IsEqualTo(1);
    }

    [Test]
    public async Task Repetir_el_callback_con_el_mismo_codigo_no_abre_otra_sesion()
    {
        var joined = await JoinAsync();
        var started = await Flow.StartAsync(Flow.CreateClient());
        var code = fx.Idp.RegisterCode(Spec(joined.Sub, joined.Email) with
        {
            Nonce = started.AuthRequest["nonce"], CodeChallenge = started.AuthRequest["code_challenge"],
        });

        var first = await Flow.CallbackWithCodeAsync(Flow.CreateClient(), started, code);
        var families = await FamiliesAsync(joined.UserId);
        var second = await Flow.CallbackWithCodeAsync(Flow.CreateClient(), started, code);

        await Assert.That(Session.RefreshCookieOf(first)).IsNotNull();
        await Assert.That(Location(second)).IsEqualTo("/login?error=oidc");
        await Assert.That(Session.RefreshCookieOf(second)).IsNull();
        await Assert.That(await FamiliesAsync(joined.UserId)).IsEqualTo(families);
    }

    // ---- 4. Errores ----

    [Test]
    public async Task Un_id_token_con_otro_aud_iss_nonce_o_firma_no_abre_sesion()
    {
        var joined = await JoinAsync();
        var cases = new Func<IdTokenSpec, IdTokenSpec>[]
        {
            s => s with { Audience = "otro-cliente" },
            s => s with { Issuer = "https://otro.example/realms/x" },
            s => s with { Nonce = "nonce-ajeno" },
            s => s with { SignWithOtherKey = true },
        };
        var families = await FamiliesAsync(joined.UserId);
        foreach (var change in cases)
        {
            var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), change(Spec(joined.Sub, joined.Email)));
            await Assert.That(Location(callback)).IsEqualTo("/login?error=oidc");
            await Assert.That(Session.RefreshCookieOf(callback)).IsNull();
            await Assert.That(await FamiliesAsync(joined.UserId)).IsEqualTo(families);
        }
    }

    [Test]
    public async Task Un_fallo_remoto_en_una_reautenticacion_vuelve_a_la_app_con_un_parametro_fijo()
    {
        var joined = await JoinAsync();
        var http = Flow.CreateClient();
        var started = await Flow.StartAsync(http, "purpose=reauth&returnTo=/settings/security", joined.RefreshCookie);

        var denied = await http.SendAsync(Callback($"error=access_denied&state={Uri.EscapeDataString(started.State)}", started.Cookies));

        await Assert.That(denied.StatusCode).IsEqualTo(HttpStatusCode.Redirect);
        await Assert.That(Location(denied)).IsEqualTo("/settings/security?reauth=error");
        await Assert.That(Session.RefreshCookieOf(denied)).IsNull();
    }

    [Test]
    public async Task Un_fallo_de_reautenticacion_con_destino_ajeno_o_con_consulta_conserva_solo_rutas_propias()
    {
        var joined = await JoinAsync();
        foreach (var (returnTo, expected) in new[]
        {
            ("//evil.example/x", "/settings/account?reauth=error"),
            ("https://evil.example", "/settings/account?reauth=error"),
            ("/settings/account?x=1", "/settings/account?x=1&reauth=error"),
        })
        {
            var started = await Flow.StartAsync(Flow.CreateClient(), $"purpose=reauth&returnTo={Uri.EscapeDataString(returnTo)}", joined.RefreshCookie);
            var callback = await Flow.CallbackAsync(Flow.CreateClient(), started, Spec(Guid.NewGuid().ToString("N"), "otro@example.com"), joined.RefreshCookie);
            await Assert.That(Location(callback)).IsEqualTo(expected);
        }
    }

    [Test]
    public async Task Un_fallo_al_entrar_sigue_yendo_a_login_aunque_el_destino_sea_una_ruta_de_ajustes()
    {
        var http = Flow.CreateClient();
        var started = await Flow.StartAsync(http, "returnTo=/settings/account");
        var denied = await http.SendAsync(Callback($"error=access_denied&state={Uri.EscapeDataString(started.State)}", started.Cookies));
        await Assert.That(Location(denied)).IsEqualTo("/login?error=oidc");
    }

    [Test]
    public async Task Un_error_de_keycloak_un_estado_manipulado_o_sin_cookie_van_a_error_oidc()
    {
        var http = Flow.CreateClient();
        var started = await Flow.StartAsync(http);

        var denied = await http.SendAsync(Callback($"error=access_denied&state={Uri.EscapeDataString(started.State)}", started.Cookies));
        var tampered = await Flow.CallbackAsync(http, started, Spec(), state: started.State + "x");
        var noCookie = await http.SendAsync(Callback($"code=abc&state={Uri.EscapeDataString(started.State)}", null));
        var unknownCode = await Flow.CallbackWithCodeAsync(http, started, "codigo-que-no-existe");

        foreach (var response in new[] { denied, tampered, noCookie, unknownCode })
        {
            await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Redirect);
            await Assert.That(Location(response)).IsEqualTo("/login?error=oidc");
            await Assert.That(Session.RefreshCookieOf(response)).IsNull();
        }
    }

    // ---- 5. Comportamientos negativos ----

    [Test]
    [Arguments(null)]
    [Arguments("1")]
    [Arguments("0")]
    [Arguments("-2")]
    [Arguments("dos")]
    [Arguments("")]
    public async Task Sin_acr_de_nivel_2_no_hay_sesion_ni_perfil_ni_se_consume_la_invitacion(string? acr)
    {
        var invite = await InviteAsync(new { maxUses = 2 });
        var spec = Spec() with { Acr = acr };
        var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), spec, $"invite={invite}");

        await Assert.That(Location(callback)).IsEqualTo("/login?error=mfa_required");
        await Assert.That(Session.RefreshCookieOf(callback)).IsNull();
        await Assert.That(await Factory.WithDbAsync(db => db.UserLogins.AnyAsync(l => l.ProviderKey == spec.Sub))).IsFalse();
        var uses = await Factory.WithDbAsync(db => db.Invites.Where(i => i.Code == invite).Select(i => i.Uses).SingleAsync());
        await Assert.That(uses).IsEqualTo(0);
    }

    [Test]
    [Arguments("2")]
    [Arguments("3")]
    public async Task Con_acr_de_nivel_2_o_superior_la_sesion_se_abre(string acr)
    {
        var invite = await InviteAsync();
        var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), Spec() with { Acr = acr }, $"invite={invite}");
        await Assert.That(Location(callback)).IsEqualTo("/");
        await Assert.That(Session.RefreshCookieOf(callback)).IsNotNull();
    }

    [Test]
    public async Task Un_usuario_vinculado_sin_segundo_factor_no_obtiene_una_sesion_nueva()
    {
        var joined = await JoinAsync();
        var families = await FamiliesAsync(joined.UserId);
        var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), Spec(joined.Sub, joined.Email) with { Acr = null });
        await Assert.That(Location(callback)).IsEqualTo("/login?error=mfa_required");
        await Assert.That(await FamiliesAsync(joined.UserId)).IsEqualTo(families);
    }

    [Test]
    public async Task Una_cuenta_borrada_o_deshabilitada_va_a_account_unavailable_sin_sesion()
    {
        var deleted = await JoinAsync();
        var disabled = await JoinAsync();
        await Factory.WithDbAsync(async db =>
        {
            await db.Users.Where(u => u.Id == deleted.UserId).ExecuteUpdateAsync(s => s.SetProperty(u => u.DeletedAt, DateTimeOffset.UtcNow));
            await db.Users.Where(u => u.Id == disabled.UserId).ExecuteUpdateAsync(s => s.SetProperty(u => u.IdpDisabledAt, DateTimeOffset.UtcNow));
        });

        foreach (var user in new[] { deleted, disabled })
        {
            var families = await FamiliesAsync(user.UserId);
            var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), Spec(user.Sub, user.Email));
            await Assert.That(Location(callback)).IsEqualTo("/login?error=account_unavailable");
            await Assert.That(Session.RefreshCookieOf(callback)).IsNull();
            await Assert.That(await FamiliesAsync(user.UserId)).IsEqualTo(families);
        }
    }

    [Test]
    public async Task Reautenticar_sin_cookie_de_refresh_o_con_una_revocada_va_a_session()
    {
        var joined = await JoinAsync();
        var anonymous = await Flow.StartAsync(Flow.CreateClient(), "purpose=reauth");
        var password = await Flow.StartAsync(Flow.CreateClient(), "action=update_password");
        await Assert.That(Location(anonymous.Response)).IsEqualTo("/login?error=session");
        await Assert.That(Location(password.Response)).IsEqualTo("/login?error=session");

        await Factory.CreateAnonymous().SendAsync(Logout(joined.RefreshCookie));
        var revoked = await Flow.StartAsync(Flow.CreateClient(), "purpose=reauth", joined.RefreshCookie);
        await Assert.That(Location(revoked.Response)).IsEqualTo("/login?error=session");
    }

    [Test]
    public async Task La_reautenticacion_de_otro_sub_sin_nivel_2_o_con_auth_time_antiguo_no_marca_nada()
    {
        var joined = await JoinAsync();
        var other = await JoinAsync();

        async Task<HttpResponseMessage> Reauth(IdTokenSpec spec)
        {
            var started = await Flow.StartAsync(Flow.CreateClient(), "purpose=reauth&returnTo=/settings", joined.RefreshCookie);
            return await Flow.CallbackAsync(Flow.CreateClient(), started, spec, joined.RefreshCookie);
        }

        await Assert.That(Location(await Reauth(Spec(other.Sub, other.Email)))).IsEqualTo("/settings?reauth=error");
        await Assert.That(Location(await Reauth(Spec(joined.Sub, joined.Email) with { Acr = "1" }))).IsEqualTo("/settings?reauth=error");
        await Assert.That(Location(await Reauth(Spec(joined.Sub, joined.Email) with { AuthTime = DateTimeOffset.UtcNow.AddMinutes(-10) })))
            .IsEqualTo("/settings?reauth=error");
        await Assert.That(Location(await Reauth(Spec(joined.Sub, joined.Email) with { OmitAuthTime = true }))).IsEqualTo("/settings?reauth=error");

        await Assert.That(await ReauthAsync(joined.RefreshCookie)).IsNull();
        await Assert.That(await ReauthAsync(other.RefreshCookie)).IsNull();

        await Assert.That(Location(await Reauth(Spec(joined.Sub, joined.Email)))).IsEqualTo("/settings");
        await Assert.That(await ReauthAsync(joined.RefreshCookie)).IsNotNull();
        await Assert.That(await ReauthAsync(other.RefreshCookie)).IsNull();
    }

    [Test]
    public async Task update_password_exige_dueno_y_segundo_factor_y_sin_estado_de_exito_no_cambia_nada()
    {
        var joined = await JoinAsync();
        var cookie = joined.RefreshCookie;

        var foreignStart = await Flow.StartAsync(Flow.CreateClient(), "action=update_password&returnTo=/settings/account", cookie);
        var foreign = await Flow.CallbackAsync(Flow.CreateClient(), foreignStart, Spec(), cookie);
        await Assert.That(Location(foreign)).IsEqualTo("/settings/account?reauth=error");

        var noMfaStart = await Flow.StartAsync(Flow.CreateClient(), "action=update_password", cookie);
        var noMfa = await Flow.CallbackAsync(Flow.CreateClient(), noMfaStart, Spec(joined.Sub, joined.Email) with { Acr = null }, cookie);
        await Assert.That(Location(noMfa)).IsEqualTo("/settings/account?reauth=error");

        var stampBefore = await Factory.WithDbAsync(db => db.Users.Where(u => u.Id == joined.UserId).Select(u => u.SecurityStamp).SingleAsync());
        var okStart = await Flow.StartAsync(Flow.CreateClient(), "action=update_password&returnTo=/settings/account", cookie);
        var ok = await Flow.CallbackAsync(Flow.CreateClient(), okStart, Spec(joined.Sub, joined.Email), cookie);
        await Assert.That(Location(ok)).StartsWith("/settings/account?password=");
        await Assert.That(await Factory.WithDbAsync(db => db.Users.Where(u => u.Id == joined.UserId).Select(u => u.SecurityStamp).SingleAsync()))
            .IsEqualTo(stampBefore);
        await Assert.That(await ReauthAsync(cookie)).IsNull();
        await Assert.That((await Session.RefreshWith(Factory.CreateAnonymous(), cookie)).StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    // ---- 6. Interacciones y dependencias ----

    [Test]
    public async Task La_peticion_de_autorizacion_lleva_pkce_s256_acr_y_redirect_uri_fijos_y_nada_sensible_en_la_url()
    {
        var invite = await InviteAsync();
        var started = await Flow.StartAsync(Flow.CreateClient(), $"invite={invite}&returnTo=/privado");
        var url = Location(started.Response);

        // Con PAR (por defecto en .NET 10) la URL solo lleva client_id y request_uri; el resto va en la petición PAR.
        await Assert.That(url).StartsWith(fx.Idp.AuthorizationEndpoint);
        await Assert.That(url).Contains("request_uri=");
        await Assert.That(url).DoesNotContain("code_challenge");
        await Assert.That(url).DoesNotContain(invite);
        var request = started.AuthRequest;
        await Assert.That(request["code_challenge_method"]).IsEqualTo("S256");
        await Assert.That(request["code_challenge"].Length).IsGreaterThan(20);
        await Assert.That(request["response_type"]).IsEqualTo("code");
        await Assert.That(request["scope"]).IsEqualTo("openid email profile");
        await Assert.That(request["ui_locales"]).IsEqualTo("es");
        await Assert.That(request["acr_values"]).IsEqualTo("2");
        await Assert.That(request["redirect_uri"]).IsEqualTo(FakeOidcProvider.RedirectUri);
        await Assert.That(request["client_id"]).IsEqualTo(FakeOidcProvider.ClientId);
        await Assert.That(request.ContainsKey("nonce")).IsTrue();
        await Assert.That(request.ContainsKey("prompt")).IsFalse();
        await Assert.That(request.ContainsKey("max_age")).IsFalse();
        // El estado va cifrado: ni la invitación ni el destino aparecen en claro.
        await Assert.That(request["state"]).DoesNotContain(invite);
        await Assert.That(request["state"]).DoesNotContain("privado");
        await Assert.That(request.Values.Any(v => v.Contains(invite))).IsFalse();
    }

    [Test]
    public async Task La_reautenticacion_y_el_cambio_de_contrasena_piden_max_age_y_el_registro_ya_no_pide_prompt()
    {
        var joined = await JoinAsync();
        // El registro de Keycloak está cerrado (RF-29): «intent=register» se trata como una entrada normal, sin prompt=create.
        var register = await Flow.StartAsync(Flow.CreateClient(), "intent=register");
        await Assert.That(register.AuthRequest.ContainsKey("prompt")).IsFalse();

        var reauth = await Flow.StartAsync(Flow.CreateClient(), "purpose=reauth", joined.RefreshCookie);
        await Assert.That(reauth.AuthRequest["max_age"]).IsEqualTo("0");
        await Assert.That(reauth.AuthRequest.ContainsKey("kc_action")).IsFalse();

        var password = await Flow.StartAsync(Flow.CreateClient(), "action=update_password", joined.RefreshCookie);
        await Assert.That(password.AuthRequest["max_age"]).IsEqualTo("0");
        await Assert.That(password.AuthRequest["kc_action"]).IsEqualTo("UPDATE_PASSWORD");
        await Assert.That(password.AuthRequest["acr_values"]).IsEqualTo("2");
    }

    [Test]
    public async Task Las_cookies_de_correlacion_y_nonce_son_lax_httponly_y_solo_bajo_oidc()
    {
        var started = await Flow.StartAsync(Flow.CreateClient());
        var cookies = started.Response.Headers.GetValues("Set-Cookie").Select(c => c.ToLowerInvariant()).ToList();
        await Assert.That(cookies.Count).IsGreaterThanOrEqualTo(2);
        foreach (var cookie in cookies)
        {
            await Assert.That(cookie).Contains("samesite=lax");
            await Assert.That(cookie).Contains("httponly");
            await Assert.That(cookie).Contains("path=/api/auth/oidc");
        }
    }

    [Test]
    public async Task El_callback_solo_deja_viva_la_cookie_de_refresh()
    {
        var invite = await InviteAsync();
        var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), Spec(), $"invite={invite}");
        // Las de correlación y nonce se borran y el esquema OIDC no abre ninguna sesión de cookie propia.
        var live = callback.Headers.GetValues("Set-Cookie").Where(c => !OidcFlow.IsDeletion(c)).Select(c => c.Split('=')[0]).ToList();
        await Assert.That(live).IsEquivalentTo(new[] { "somoscotorra_refresh" }, CollectionOrdering.Matching);
    }

    [Test]
    public async Task Cerrar_sesion_cierra_la_sesion_de_keycloak_con_su_sid_y_el_refresh_falla()
    {
        var joined = await JoinAsync();
        var http = Factory.CreateAnonymous();

        var response = await http.SendAsync(Logout(joined.RefreshCookie));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        await Assert.That(Factory.IdpAdmin.Count("LogoutSession", joined.Sid)).IsEqualTo(1);
        await Assert.That((await Session.RefreshWith(http, joined.RefreshCookie)).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    [Test]
    public async Task Cerrar_sesion_con_keycloak_caido_responde_204_cierra_localmente_y_avisa_sin_datos_personales()
    {
        var joined = await JoinAsync();
        Factory.IdpAdmin.FailWith = new HttpRequestException($"fallo de red para {joined.Email}");
        try
        {
            var response = await Factory.CreateAnonymous().SendAsync(Logout(joined.RefreshCookie));

            await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NoContent);
            await Assert.That(Factory.IdpAdmin.Count("LogoutSession", joined.Sid)).IsEqualTo(1);
            await Assert.That((await Session.RefreshWith(Factory.CreateAnonymous(), joined.RefreshCookie)).StatusCode)
                .IsEqualTo(HttpStatusCode.Unauthorized);
            var warnings = Factory.Logs.Where(l => l.Contains(joined.UserId.ToString()) && l.Contains("sesión de Keycloak")).ToList();
            await Assert.That(warnings.Count).IsEqualTo(1);
            await Assert.That(Factory.Logs.Any(l => l.Contains(joined.Email))).IsFalse();
        }
        finally
        {
            Factory.IdpAdmin.FailWith = null;
        }
    }

    [Test]
    public async Task Cerrar_sesion_de_una_sesion_sin_sid_no_llama_a_keycloak()
    {
        var local = await Factory.CreateUserAsync();
        var before = Factory.IdpAdmin.Calls.Count(c => c.Op == "LogoutSession");
        await Assert.That((await Factory.CreateAnonymous().SendAsync(Logout(local.RefreshCookie))).StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        await Assert.That(Factory.IdpAdmin.Calls.Count(c => c.Op == "LogoutSession")).IsEqualTo(before);
    }

    [Test]
    public async Task Cerrar_todas_las_sesiones_cierra_las_del_usuario_en_keycloak_y_con_keycloak_caido_responde_204()
    {
        var joined = await JoinAsync();
        var session = await Factory.SignInAsync(await Factory.WithDbAsync(db => db.Users.AsNoTracking().SingleAsync(u => u.Id == joined.UserId)));

        var response = await session.Post("/api/auth/logout-all");
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        await Assert.That(Factory.IdpAdmin.Count("LogoutUser", joined.Sub)).IsEqualTo(1);
        await Assert.That((await Session.RefreshWith(Factory.CreateAnonymous(), joined.RefreshCookie)).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);

        var again = await JoinAsync();
        var other = await Factory.SignInAsync(await Factory.WithDbAsync(db => db.Users.AsNoTracking().SingleAsync(u => u.Id == again.UserId)));
        Factory.IdpAdmin.FailWith = new TimeoutException();
        try
        {
            await Assert.That((await other.Post("/api/auth/logout-all")).StatusCode).IsEqualTo(HttpStatusCode.NoContent);
            await Assert.That(Factory.IdpAdmin.Count("LogoutUser", again.Sub)).IsEqualTo(1);
            await Assert.That((await Session.RefreshWith(Factory.CreateAnonymous(), again.RefreshCookie)).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        }
        finally
        {
            Factory.IdpAdmin.FailWith = null;
        }
    }

    [Test]
    public async Task Cerrar_todas_las_sesiones_de_un_usuario_sin_vinculo_no_llama_a_keycloak()
    {
        var local = await Factory.CreateUserAsync();
        var before = Factory.IdpAdmin.Calls.Count(c => c.Op == "LogoutUser");
        await Assert.That((await local.Post("/api/auth/logout-all")).StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        await Assert.That(Factory.IdpAdmin.Calls.Count(c => c.Op == "LogoutUser")).IsEqualTo(before);
    }

    [Test]
    public async Task Los_logs_no_contienen_correo_codigo_invitacion_secreto_ni_id_token()
    {
        var invite = await InviteAsync();
        var spec = Spec();
        var started = await Flow.StartAsync(Flow.CreateClient(), $"invite={invite}");
        var code = fx.Idp.RegisterCode(spec with { Nonce = started.AuthRequest["nonce"], CodeChallenge = started.AuthRequest["code_challenge"] });
        var callback = await Flow.CallbackWithCodeAsync(Flow.CreateClient(), started, code);
        var cookie = Session.RefreshCookieOf(callback)!;
        // Un intento fallido (código desconocido) y el cierre de sesión también pasan por los logs.
        var failed = await Flow.StartAsync(Flow.CreateClient());
        await Flow.CallbackWithCodeAsync(Flow.CreateClient(), failed, "codigo-secreto-desconocido");
        await Factory.CreateAnonymous().SendAsync(Logout(cookie));

        var logs = string.Join("\n", Factory.Logs);
        await Assert.That(logs).DoesNotContain(spec.Email!);
        await Assert.That(logs).DoesNotContain(code);
        await Assert.That(logs).DoesNotContain("codigo-secreto-desconocido");
        await Assert.That(logs).DoesNotContain(invite);
        await Assert.That(logs).DoesNotContain(FakeOidcProvider.ClientSecret);
        await Assert.That(logs).DoesNotContain("eyJ"); // cabecera de cualquier JWT, entre ellos el id_token
        await Assert.That(logs).DoesNotContain(cookie);
    }

    [Test]
    public async Task Sin_par_la_url_lleva_los_parametros_y_el_estado_sigue_cifrado()
    {
        await using var idp = await FakeOidcProvider.StartAsync(par: false);
        await using var factory = new ApiFactory();
        idp.Configure(factory, "oidc");
        await factory.InitializeAsync();
        var flow = new OidcFlow(factory, idp);

        var started = await flow.StartAsync(flow.CreateClient(), "returnTo=/privado");
        var url = Location(started.Response);
        await Assert.That(url).Contains("code_challenge_method=S256");
        await Assert.That(idp.ParRequests.Count).IsEqualTo(0);
        await Assert.That(url).DoesNotContain("privado");
        var callback = await flow.CallbackAsync(flow.CreateClient(), started, Spec());
        await Assert.That(Location(callback)).IsEqualTo("/privado");
    }

    // ================= RF-06: la entrada frente al último cambio de contraseña =================

    // Fecha ficticia del cambio, con milisegundos como el createdDate de Keycloak.
    private static readonly DateTimeOffset PasswordChanged = new(2026, 5, 20, 8, 0, 10, 700, TimeSpan.Zero);

    private void SetPassword(string sub, DateTimeOffset at) =>
        Factory.IdpAdmin.Credentials[sub] = [new SomosCotorra.Api.Auth.Idp.IdpCredential("cred", "password", null, at)];

    private Task<DateTimeOffset?> StoredDateAsync(Guid userId) =>
        Factory.WithDbAsync(db => db.Users.Where(u => u.Id == userId).Select(u => u.IdpPasswordChangedAt).SingleAsync());

    private async Task<HttpResponseMessage> EnterAsync(Joined user, string sid, DateTimeOffset? authTime, bool omit = false) =>
        (await Flow.RunAsync(Flow.CreateClient(),
            Spec(user.Sub, user.Email) with { Sid = sid, AuthTime = authTime, OmitAuthTime = omit })).Callback;

    private async Task<bool> RefreshWorksAsync(string cookie) =>
        (await Session.RefreshWith(Factory.CreateAnonymous(), cookie)).StatusCode == HttpStatusCode.OK;

    [Test]
    [Arguments(false)]
    [Arguments(true)]
    public async Task Una_autenticacion_anterior_al_cambio_o_sin_auth_time_no_abre_sesion_y_cierra_esa_sesion_de_keycloak(bool omit)
    {
        var user = await JoinAsync();
        SetPassword(user.Sub, PasswordChanged);
        var families = await FamiliesAsync(user.UserId);
        var sid = Guid.NewGuid().ToString();

        var callback = await EnterAsync(user, sid, PasswordChanged.AddMinutes(-3), omit);

        await Assert.That(Location(callback)).IsEqualTo("/login?error=oidc");
        await Assert.That(Session.RefreshCookieOf(callback)).IsNull();
        await Assert.That(await FamiliesAsync(user.UserId)).IsEqualTo(families);
        await Assert.That(Factory.IdpAdmin.Count("LogoutSession", sid)).IsEqualTo(1);
    }

    [Test]
    public async Task El_mismo_segundo_del_cambio_se_admite_y_el_anterior_se_rechaza()
    {
        var user = await JoinAsync();
        SetPassword(user.Sub, PasswordChanged);
        var sameSecond = DateTimeOffset.FromUnixTimeSeconds(PasswordChanged.ToUnixTimeSeconds());

        var before = await EnterAsync(user, "sid-antes", sameSecond.AddSeconds(-1));
        var same = await EnterAsync(user, "sid-mismo", sameSecond);

        await Assert.That(Location(before)).IsEqualTo("/login?error=oidc");
        await Assert.That(Session.RefreshCookieOf(before)).IsNull();
        await Assert.That(Location(same)).IsEqualTo("/");
        await Assert.That(Session.RefreshCookieOf(same)).IsNotNull();
    }

    [Test]
    public async Task Sin_fecha_guardada_la_entrada_la_anota_y_no_cierra_nada()
    {
        var user = await JoinAsync();
        await Assert.That(await StoredDateAsync(user.UserId)).IsNull();
        SetPassword(user.Sub, PasswordChanged);

        var callback = await EnterAsync(user, "sid-2", DateTimeOffset.UtcNow);

        await Assert.That(Session.RefreshCookieOf(callback)).IsNotNull();
        await Assert.That(await StoredDateAsync(user.UserId)).IsEqualTo(PasswordChanged);
        await Assert.That(await RefreshWorksAsync(user.RefreshCookie)).IsTrue();
    }

    [Test]
    public async Task Si_keycloak_no_responde_la_entrada_sigue_salvo_que_ya_se_supiera_de_un_cambio_posterior()
    {
        var user = await JoinAsync();
        Factory.IdpAdmin.FailOps["ListCredentials"] = new SomosCotorra.Api.Auth.Idp.IdpAdminException($"Keycloak respondió 500 para {user.Email}.");
        try
        {
            var unknown = await EnterAsync(user, "sid-caido", DateTimeOffset.UtcNow);
            await Assert.That(Session.RefreshCookieOf(unknown)).IsNotNull();
            await Assert.That(await StoredDateAsync(user.UserId)).IsNull();
            await Assert.That(await RefreshWorksAsync(user.RefreshCookie)).IsTrue();
            await Assert.That(Factory.Logs.Any(l => l.Contains("No se pudo leer la fecha de la contraseña"))).IsTrue();
            await Assert.That(Factory.Logs.Any(l => l.Contains(user.Email))).IsFalse();

            // La fecha ya la anotó la reconciliación: una sesión de SSO anterior no entra aunque ahora no se pueda leer.
            await Factory.WithDbAsync(db => db.Users.Where(u => u.Id == user.UserId)
                .ExecuteUpdateAsync(s => s.SetProperty(u => u.IdpPasswordChangedAt, PasswordChanged)));
            var old = await EnterAsync(user, "sid-vieja", PasswordChanged.AddMinutes(-3));
            await Assert.That(Location(old)).IsEqualTo("/login?error=oidc");
        }
        finally { Factory.IdpAdmin.FailOps.TryRemove("ListCredentials", out _); }
    }

    [Test]
    public async Task Si_no_se_puede_rotar_el_sello_al_entrar_la_sesion_se_abre_y_la_fecha_queda_pendiente()
    {
        var user = await JoinAsync();
        SetPassword(user.Sub, PasswordChanged);
        await EnterAsync(user, "sid-anota", DateTimeOffset.UtcNow);
        SetPassword(user.Sub, PasswordChanged.AddDays(1));

        fx.Fault.Armed = true;
        HttpResponseMessage callback;
        try { callback = await EnterAsync(user, "sid-nueva", DateTimeOffset.UtcNow); }
        finally { fx.Fault.Armed = false; }

        await Assert.That(Session.RefreshCookieOf(callback)).IsNotNull();
        await Assert.That(await StoredDateAsync(user.UserId)).IsEqualTo(PasswordChanged);
        await Assert.That(await RefreshWorksAsync(user.RefreshCookie)).IsTrue();
    }

    [Test]
    public async Task Un_alta_rechazada_por_auth_time_no_crea_perfil_ni_gasta_la_invitacion()
    {
        var invite = await InviteAsync(new { maxUses = 1 });
        var spec = Spec() with { AuthTime = PasswordChanged.AddMinutes(-3) };
        SetPassword(spec.Sub, PasswordChanged);

        var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), spec, $"invite={invite}");

        await Assert.That(Location(callback)).IsEqualTo("/login?error=oidc");
        await Assert.That(await Factory.WithDbAsync(db => db.UserLogins.AnyAsync(l => l.ProviderKey == spec.Sub))).IsFalse();
        var uses = await Factory.WithDbAsync(db => db.Invites.Where(i => i.Code == invite).Select(i => i.Uses).SingleAsync());
        await Assert.That(uses).IsEqualTo(0);
    }

    [Test]
    public async Task La_entrada_de_una_cuenta_borrada_o_deshabilitada_no_consulta_su_credencial()
    {
        var deleted = await JoinAsync();
        var disabled = await JoinAsync();
        await Factory.WithDbAsync(async db =>
        {
            await db.Users.Where(u => u.Id == deleted.UserId).ExecuteUpdateAsync(s => s.SetProperty(u => u.DeletedAt, DateTimeOffset.UtcNow));
            await db.Users.Where(u => u.Id == disabled.UserId).ExecuteUpdateAsync(s => s.SetProperty(u => u.IdpDisabledAt, DateTimeOffset.UtcNow));
        });

        foreach (var user in new[] { deleted, disabled })
        {
            var before = Factory.IdpAdmin.Count("ListCredentials", user.Sub);
            var callback = await EnterAsync(user, "sid", DateTimeOffset.UtcNow);
            await Assert.That(Location(callback)).IsEqualTo("/login?error=account_unavailable");
            await Assert.That(Factory.IdpAdmin.Count("ListCredentials", user.Sub)).IsEqualTo(before);
        }
    }
}
