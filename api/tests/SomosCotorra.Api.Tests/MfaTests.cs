using System.Net;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using SomosCotorra.Api.Auth;
using SomosCotorra.Api.Auth.Idp;
using SomosCotorra.Api.Tests.Support;
using static SomosCotorra.Api.Tests.Support.OidcUsers;

namespace SomosCotorra.Api.Tests;

/// <summary>
/// Gestión del segundo factor desde la API (RF-26): listar y quitar factores por la Admin API, las acciones de Keycloak de
/// <c>start?action=…</c> y su callback. Solo en modo <c>oidc</c>. Una sola API con propietaria; se ejecutan de una en una.
/// </summary>
[ClassDataSource<OidcFixture>(Shared = SharedType.PerClass)]
[NotInParallel(nameof(MfaTests))]
[ParallelGroup(Tandas.T1)]
public class MfaTests
{
    private readonly OidcFixture fx;

    public MfaTests(OidcFixture fx)
    {
        this.fx = fx;
        fx.Factory.IdpAdmin.Reset();
    }

    private ApiFactory Factory => fx.Factory;
    private OidcFlow Flow => fx.Flow;
    private FakeIdpAdmin Idp => Factory.IdpAdmin;

    private static readonly DateTimeOffset T0 = new(2026, 3, 1, 10, 0, 0, TimeSpan.Zero);

    private static IdpCredential Password() => new("cred-password", "password", null, T0);
    private static IdpCredential Totp(string id = "cred-totp") => new(id, "otp", "Móvil", T0.AddDays(1));
    private static IdpCredential Passkey(string id = "cred-passkey") => new(id, "webauthn", "Llave", T0.AddDays(2));
    private static IdpCredential Recovery(string id = "cred-recovery") => new(id, "recovery-authn-codes", null, T0.AddDays(3), RemainingCodes: 8);

    private Task<string?> StampAsync(Guid userId) =>
        Factory.WithDbAsync(db => db.Users.Where(u => u.Id == userId).Select(u => u.SecurityStamp).SingleAsync());

    private async Task<bool> RefreshWorksAsync(string cookie) =>
        (await Session.RefreshWith(Factory.CreateAnonymous(), cookie)).StatusCode == HttpStatusCode.OK;

    private async Task<(JoinedUser User, Session Session)> UserWithAsync(bool reauthenticated, params IdpCredential[] credentials)
    {
        var user = await JoinAsync(fx);
        Idp.Credentials[user.Sub] = [.. credentials];
        return (user, await SessionAsync(fx, user, reauthenticated));
    }

    // ---- 1. Camino exitoso: listar ----

    [Test]
    public async Task Lista_los_factores_con_su_tipo_sin_la_contrasena_y_sin_ningun_campo_secreto()
    {
        var (_, session) = await UserWithAsync(false, Password(), Recovery(), Passkey(), Totp());

        var response = await session.Get("/api/me/mfa");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        var json = await response.Content.ReadAsStringAsync();
        using var doc = JsonDocument.Parse(json);
        var methods = doc.RootElement.GetProperty("methods").EnumerateArray().ToList();
        await Assert.That(methods.Select(m => m.GetProperty("type").GetString()!).ToList())
            .IsEquivalentTo(new[] { "totp", "passkey", "recovery-codes" }, TUnit.Assertions.Enums.CollectionOrdering.Matching);
        await Assert.That(methods[0].GetProperty("id").GetString()).IsEqualTo("cred-totp");
        await Assert.That(methods[0].GetProperty("label").GetString()).IsEqualTo("Móvil");
        await Assert.That(methods[2].GetProperty("remaining").GetInt32()).IsEqualTo(8);
        // Solo estos campos: nunca secretos, valores ni datos internos de la credencial.
        foreach (var method in methods)
            await Assert.That(method.EnumerateObject().Select(p => p.Name).Order().ToList())
                .IsEquivalentTo(new[] { "createdAt", "id", "label", "remaining", "type" }, TUnit.Assertions.Enums.CollectionOrdering.Matching);
        await Assert.That(json.Contains("cred-password")).IsFalse();
        await Assert.That(json.Contains("secret", StringComparison.OrdinalIgnoreCase)).IsFalse();
    }

    [Test]
    public async Task Sin_factores_la_lista_esta_vacia()
    {
        var (_, session) = await UserWithAsync(false, Password());
        var body = await (await session.Get("/api/me/mfa")).Content.ReadAsStringAsync();
        using var doc = JsonDocument.Parse(body);
        await Assert.That(doc.RootElement.GetProperty("methods").GetArrayLength()).IsEqualTo(0);
    }

    // ---- 1. Camino exitoso: quitar ----

    [Test]
    public async Task Quitar_un_factor_borra_la_credencial_rota_el_stamp_y_cierra_las_demas_sesiones_conservando_la_actual()
    {
        var user = await JoinAsync(fx);
        Idp.Credentials[user.Sub] = [Totp(), Passkey()];
        var otherCookie = await LoginAgainAsync(fx, user, "sid-otra");
        var other = await RefreshSessionAsync(fx, otherCookie);
        var current = await SessionAsync(fx, user, reauthenticated: true);
        Idp.Sessions[user.Sub] = [new IdpSession(user.Sid, DateTimeOffset.UtcNow), new IdpSession("sid-otra", DateTimeOffset.UtcNow)];
        var stampBefore = await StampAsync(user.UserId);

        var response = await current.Delete("/api/me/mfa/cred-passkey");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        await Assert.That(Idp.Calls.Count(c => c.Op == "DeleteCredential" && c.Id == user.Sub && c.Detail == "cred-passkey")).IsEqualTo(1);
        await Assert.That(await StampAsync(user.UserId)).IsNotEqualTo(stampBefore);
        // La otra sesión cae; la actual (la que se reautenticó) sigue viva tras refrescar.
        await Assert.That(await RefreshWorksAsync(other.RefreshCookie)).IsFalse();
        await Assert.That((await other.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        await Assert.That(await RefreshWorksAsync(current.RefreshCookie)).IsTrue();
        await Assert.That(Idp.Count("LogoutSession", "sid-otra")).IsEqualTo(1);
        await Assert.That(Idp.Count("LogoutSession", user.Sid)).IsEqualTo(0);
    }

    [Test]
    public async Task Los_codigos_de_recuperacion_se_pueden_quitar_aunque_haya_un_solo_factor()
    {
        var (user, session) = await UserWithAsync(true, Totp(), Recovery());
        var response = await session.Delete("/api/me/mfa/cred-recovery");
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        await Assert.That(Idp.Count("DeleteCredential", user.Sub)).IsEqualTo(1);
    }

    // ---- 2. Reglas de negocio ----

    [Test]
    public async Task No_se_puede_quitar_el_ultimo_segundo_factor_aunque_queden_codigos_de_recuperacion()
    {
        var (user, session) = await UserWithAsync(true, Password(), Totp(), Recovery());
        var stamp = await StampAsync(user.UserId);

        var response = await session.Delete("/api/me/mfa/cred-totp");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Conflict);
        await Assert.That(Idp.Count("DeleteCredential")).IsEqualTo(0);
        await Assert.That(await StampAsync(user.UserId)).IsEqualTo(stamp);
        await Assert.That(await RefreshWorksAsync(session.RefreshCookie)).IsTrue();
    }

    [Test]
    public async Task Con_una_passkey_y_un_totp_se_puede_quitar_cualquiera_pero_no_los_dos()
    {
        var (_, session) = await UserWithAsync(true, Totp(), Passkey());

        await Assert.That((await session.Delete("/api/me/mfa/cred-totp")).StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        // La sesión sigue siendo la reautenticada (el stamp cambió: hay que refrescar para tener un JWT válido).
        var again = await RefreshSessionAsync(fx, session.RefreshCookie);
        var second = await again.Delete("/api/me/mfa/cred-passkey");
        // El refresh conserva la reautenticación reciente (rat), así que llega a la regla del último factor.
        await Assert.That(second.StatusCode).IsEqualTo(HttpStatusCode.Conflict);
    }

    // ---- 3. Límites ----

    [Test]
    [Arguments("no-existe")]
    [Arguments("cred-password")]
    [Arguments("cred-de-otro")]
    public async Task Una_credencial_ajena_inexistente_o_la_contrasena_da_404_y_no_se_borra_nada(string id)
    {
        var other = await JoinAsync(fx);
        Idp.Credentials[other.Sub] = [Totp("cred-de-otro"), Passkey("cred-de-otro-2")];
        var (_, session) = await UserWithAsync(true, Password(), Totp(), Passkey());

        var response = await session.Delete($"/api/me/mfa/{id}");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That(Idp.Count("DeleteCredential")).IsEqualTo(0);
        await Assert.That(Idp.Credentials[other.Sub].Count).IsEqualTo(2);
    }

    [Test]
    public async Task Un_identificador_de_mas_de_64_caracteres_da_404()
    {
        var (_, session) = await UserWithAsync(true, Totp(), Passkey());
        var response = await session.Delete("/api/me/mfa/" + new string('a', 65));
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That(Idp.Count("DeleteCredential")).IsEqualTo(0);
    }

    // ---- 4. Errores ----

    [Test]
    public async Task Con_keycloak_caido_listar_y_quitar_dan_503_sin_cambiar_nada_ni_loguear_el_correo()
    {
        var (user, session) = await UserWithAsync(true, Totp(), Passkey());
        var stamp = await StampAsync(user.UserId);
        Idp.FailWith = new IdpAdminException($"Keycloak respondió 500 para {user.Email}.");

        await Assert.That((await session.Get("/api/me/mfa")).StatusCode).IsEqualTo(HttpStatusCode.ServiceUnavailable);
        await Assert.That((await session.Delete("/api/me/mfa/cred-totp")).StatusCode).IsEqualTo(HttpStatusCode.ServiceUnavailable);

        await Assert.That(await StampAsync(user.UserId)).IsEqualTo(stamp);
        await Assert.That(Factory.Logs.Any(l => l.Contains(user.UserId.ToString()) && l.Contains("factor"))).IsTrue();
        await Assert.That(Factory.Logs.Any(l => l.Contains(user.Email))).IsFalse();
    }

    [Test]
    public async Task Si_falla_solo_el_borrado_de_la_credencial_da_503_y_no_se_revocan_sesiones()
    {
        var (user, session) = await UserWithAsync(true, Totp(), Passkey());
        var cookieB = await LoginAgainAsync(fx, user, "sid-b");
        var stamp = await StampAsync(user.UserId);
        Idp.FailOps["DeleteCredential"] = new IdpAdminException("Keycloak respondió 500.", status: 500);

        var response = await session.Delete("/api/me/mfa/cred-totp");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.ServiceUnavailable);
        await Assert.That(await StampAsync(user.UserId)).IsEqualTo(stamp);
        await Assert.That(await RefreshWorksAsync(cookieB)).IsTrue();
    }

    [Test]
    public async Task Un_usuario_sin_vinculo_recibe_404_al_listar_y_al_quitar()
    {
        var local = await Factory.CreateUserAsync();
        var session = await ForgeSessionAsync(Factory, local.UserId, DateTimeOffset.UtcNow.ToUnixTimeSeconds());
        await Assert.That((await session.Get("/api/me/mfa")).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That((await session.Delete("/api/me/mfa/cred-totp")).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
    }

    // ---- 5. Negativos ----

    [Test]
    public async Task Quitar_un_factor_sin_reautenticacion_reciente_da_403_con_reauth_y_nunca_401()
    {
        var user = await JoinAsync(fx);
        Idp.Credentials[user.Sub] = [Totp(), Passkey()];
        var sessions = new[]
        {
            await RefreshSessionAsync(fx, user.RefreshCookie),
            await ForgeSessionAsync(Factory, user.UserId, DateTimeOffset.UtcNow.AddMinutes(-6).ToUnixTimeSeconds()),
        };

        foreach (var session in sessions)
        {
            var response = await session.Delete("/api/me/mfa/cred-totp");
            await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Forbidden);
            await Assert.That(await HasReauthTrueAsync(response)).IsTrue();
        }
        await Assert.That(Idp.Count("DeleteCredential")).IsEqualTo(0);
    }

    [Test]
    public async Task Sin_sesion_los_endpoints_dan_401()
    {
        var http = Factory.CreateAnonymous();
        await Assert.That((await http.GetAsync("/api/me/mfa")).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        await Assert.That((await http.DeleteAsync("/api/me/mfa/cred-totp")).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    [Test]
    public async Task En_local_y_en_dual_los_endpoints_de_mfa_no_existen()
    {
        var local = new ApiFactory();
        await local.InitializeAsync();
        await using (local)
        {
            var session = await local.CreateUserAsync();
            await Assert.That((await session.Get("/api/me/mfa")).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
            await Assert.That((await session.Delete("/api/me/mfa/x")).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        }

        await using var idp = await FakeOidcProvider.StartAsync();
        var dual = new ApiFactory();
        idp.Configure(dual, "dual");
        await dual.InitializeAsync();
        await using (dual)
        {
            var session = await dual.CreateUserAsync();
            await Assert.That((await session.Get("/api/me/mfa")).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
            await Assert.That((await session.Delete("/api/me/mfa/x")).StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        }
    }

    // ---- 6. start y callback de las acciones de Keycloak ----

    [Test]
    [Arguments("configure_totp", "CONFIGURE_TOTP")]
    [Arguments("webauthn_register", "webauthn-register")]
    [Arguments("recovery_codes", "CONFIGURE_RECOVERY_AUTHN_CODES")]
    [Arguments("update_password", "UPDATE_PASSWORD")]
    public async Task Cada_accion_se_traduce_a_su_kc_action_con_nivel_2_y_reautenticacion_forzada(string action, string kcAction)
    {
        var user = await JoinAsync(fx);

        var started = await Flow.StartAsync(Flow.CreateClient(), $"action={action}&returnTo=/settings/security", user.RefreshCookie);

        await Assert.That(started.AuthRequest["kc_action"]).IsEqualTo(kcAction);
        await Assert.That(started.AuthRequest["max_age"]).IsEqualTo("0");
        await Assert.That(started.AuthRequest["acr_values"]).IsEqualTo("2");
    }

    [Test]
    public async Task Las_acciones_de_mfa_sin_cookie_de_refresh_van_a_session_y_una_desconocida_da_400()
    {
        var http = Flow.CreateClient();
        foreach (var action in new[] { "configure_totp", "webauthn_register", "recovery_codes" })
        {
            var started = await Flow.StartAsync(http, $"action={action}");
            await Assert.That(Location(started.Response)).IsEqualTo("/login?error=session");
        }
        await Assert.That((await http.GetAsync("/api/auth/oidc/start?action=delete_credential")).StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((await http.GetAsync("/api/auth/oidc/start?action=UPDATE_PASSWORD")).StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
    }

    [Test]
    [Arguments("success", "done")]
    [Arguments("cancelled", "cancelled")]
    [Arguments("error", "error")]
    [Arguments(null, "error")]
    public async Task El_callback_de_una_accion_de_mfa_redirige_con_el_resultado_y_no_revoca_nada(string? status, string expected)
    {
        var user = await JoinAsync(fx);
        var cookieB = await LoginAgainAsync(fx, user, "sid-b");
        var stamp = await StampAsync(user.UserId);

        var started = await Flow.StartAsync(Flow.CreateClient(), "action=configure_totp&returnTo=/settings/security", user.RefreshCookie);
        var callback = await Flow.CallbackAsync(Flow.CreateClient(), started, Spec(user.Sub, user.Email), user.RefreshCookie,
            extraQuery: status is null ? null : $"kc_action_status={status}");

        await Assert.That(Location(callback)).IsEqualTo($"/settings/security?mfa={expected}");
        await Assert.That(await StampAsync(user.UserId)).IsEqualTo(stamp);
        await Assert.That(await RefreshWorksAsync(cookieB)).IsTrue();
        await Assert.That(await RefreshWorksAsync(user.RefreshCookie)).IsTrue();
        await Assert.That(Idp.Count("LogoutSession")).IsEqualTo(0);
        // Añadir un factor no cuenta como reautenticación.
        var hash = TokenService.Hash(user.RefreshCookie);
        var reauth = await Factory.WithDbAsync(db => db.RefreshTokens.Where(t => t.TokenHash == hash).Select(t => t.ReauthenticatedAt).SingleAsync());
        await Assert.That(reauth).IsNull();
    }

    [Test]
    public async Task El_callback_de_una_accion_de_mfa_exige_dueno_y_segundo_factor()
    {
        var user = await JoinAsync(fx);
        var other = await JoinAsync(fx);

        var foreignStart = await Flow.StartAsync(Flow.CreateClient(), "action=recovery_codes&returnTo=/settings/security", user.RefreshCookie);
        var foreign = await Flow.CallbackAsync(Flow.CreateClient(), foreignStart, Spec(other.Sub, other.Email), user.RefreshCookie,
            extraQuery: "kc_action_status=success");
        await Assert.That(Location(foreign)).IsEqualTo("/settings/security?reauth=error");

        var noMfaStart = await Flow.StartAsync(Flow.CreateClient(), "action=recovery_codes", user.RefreshCookie);
        var noMfa = await Flow.CallbackAsync(Flow.CreateClient(), noMfaStart, Spec(user.Sub, user.Email) with { Acr = "1" }, user.RefreshCookie,
            extraQuery: "kc_action_status=success");
        await Assert.That(Location(noMfa)).IsEqualTo("/settings/account?reauth=error");
    }

    [Test]
    public async Task Si_falla_la_rotacion_del_stamp_se_registra_sin_datos_personales_y_las_demas_sesiones_se_revocan_igual()
    {
        var user = await JoinAsync(fx);
        Idp.Credentials[user.Sub] = [Totp(), Passkey()];
        var otherCookie = await LoginAgainAsync(fx, user, "sid-otra");
        var current = await SessionAsync(fx, user, reauthenticated: true);

        fx.Fault.Armed = true;
        HttpResponseMessage response;
        try { response = await current.Delete("/api/me/mfa/cred-passkey"); }
        finally { fx.Fault.Armed = false; }

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        await Assert.That(await RefreshWorksAsync(otherCookie)).IsFalse();
        await Assert.That(Factory.Logs.Any(l => l.Contains(user.UserId.ToString()) && l.Contains("sello de seguridad"))).IsTrue();
        await Assert.That(Factory.Logs.Any(l => l.Contains(user.Email))).IsFalse();
    }
}
