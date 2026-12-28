using System.Net;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Auth;
using SomosCotorra.Api.Auth.Idp;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Tests.Support;
using static SomosCotorra.Api.Tests.Support.OidcUsers;

namespace SomosCotorra.Api.Tests;

/// <summary>
/// Cuenta en modo <c>oidc</c> (RF-11 cambio de contraseña, RF-12 reautenticación reciente, RF-13 correo, RF-14 borrado con baja
/// en Keycloak) contra el doble de Keycloak y el de la Admin API. Una sola API con propietaria; se ejecutan de una en una.
/// </summary>
[ClassDataSource<OidcFixture>(Shared = SharedType.PerClass)]
[NotInParallel(nameof(OidcAccountTests))]
[ParallelGroup(Tandas.T3)]
public class OidcAccountTests
{
    private readonly OidcFixture fx;

    public OidcAccountTests(OidcFixture fx)
    {
        this.fx = fx;
        fx.Factory.IdpAdmin.Reset();
    }

    private ApiFactory Factory => fx.Factory;
    private OidcFlow Flow => fx.Flow;
    private FakeIdpAdmin Idp => Factory.IdpAdmin;

    private Task<DateTimeOffset?> ReauthOfAsync(string cookie)
    {
        var hash = TokenService.Hash(cookie);
        return Factory.WithDbAsync(async db =>
        {
            var family = await db.RefreshTokens.Where(t => t.TokenHash == hash).Select(t => t.FamilyId).SingleAsync();
            return await db.RefreshTokens.Where(t => t.FamilyId == family).MaxAsync(t => t.ReauthenticatedAt);
        });
    }

    private async Task<HttpResponseMessage> PasswordCallbackAsync(
        JoinedUser user, string cookie, string? status, string? sid = null, IdTokenSpec? spec = null)
    {
        var started = await Flow.StartAsync(Flow.CreateClient(), "action=update_password&returnTo=/settings/account", cookie);
        spec ??= Spec(user.Sub, user.Email) with { Sid = sid ?? user.Sid };
        return await Flow.CallbackAsync(Flow.CreateClient(), started, spec, cookie,
            extraQuery: status is null ? null : $"kc_action_status={status}");
    }

    private Task<string?> StampAsync(Guid userId) =>
        Factory.WithDbAsync(db => db.Users.Where(u => u.Id == userId).Select(u => u.SecurityStamp).SingleAsync());

    private async Task<bool> RefreshWorksAsync(string cookie) =>
        (await Session.RefreshWith(Factory.CreateAnonymous(), cookie)).StatusCode == HttpStatusCode.OK;

    // ================= RF-12: reautenticación reciente (claim rat) =================

    [Test]
    public async Task Tras_reautenticar_y_refrescar_el_access_token_lleva_rat_y_sin_reautenticar_no()
    {
        var user = await JoinAsync(fx);

        var before = await RefreshSessionAsync(fx, user.RefreshCookie);
        await Assert.That(RatOf(before.AccessToken)).IsNull();

        await Assert.That(await ReauthenticateAsync(fx, user, before.RefreshCookie)).IsEqualTo("/settings");
        var after = await RefreshSessionAsync(fx, before.RefreshCookie);
        var rat = RatOf(after.AccessToken);
        await Assert.That(rat).IsNotNull();
        await Assert.That(Math.Abs(DateTimeOffset.UtcNow.ToUnixTimeSeconds() - rat!.Value)).IsLessThan(30);

        // La reautenticación se conserva al rotar de nuevo mientras siga reciente.
        var again = await RefreshSessionAsync(fx, after.RefreshCookie);
        await Assert.That(RatOf(again.AccessToken)).IsEqualTo(rat);
    }

    [Test]
    public async Task La_reautenticacion_de_hace_seis_minutos_no_da_rat_y_la_de_cuatro_si()
    {
        var user = await JoinAsync(fx);
        await ReauthenticateAsync(fx, user, user.RefreshCookie);
        var hash = TokenService.Hash(user.RefreshCookie);
        Task SetReauth(int minutesAgo) => Factory.WithDbAsync(async db =>
        {
            var family = await db.RefreshTokens.Where(t => t.TokenHash == hash).Select(t => t.FamilyId).SingleAsync();
            await db.RefreshTokens.Where(t => t.FamilyId == family)
                .ExecuteUpdateAsync(s => s.SetProperty(t => t.ReauthenticatedAt, DateTimeOffset.UtcNow.AddMinutes(-minutesAgo)));
        });

        await SetReauth(4);
        var recent = await RefreshSessionAsync(fx, user.RefreshCookie);
        await Assert.That(RatOf(recent.AccessToken)).IsNotNull();

        await SetReauth(6);
        var stale = await RefreshSessionAsync(fx, recent.RefreshCookie);
        await Assert.That(RatOf(stale.AccessToken)).IsNull();
    }

    [Test]
    public async Task Sin_rat_o_con_un_rat_antiguo_o_futuro_las_operaciones_sensibles_dan_403_con_reauth_y_nada_cambia()
    {
        var user = await JoinAsync(fx);
        var now = DateTimeOffset.UtcNow;
        var newEmail = NewEmail();
        var sessions = new[]
        {
            await RefreshSessionAsync(fx, user.RefreshCookie),
            await ForgeSessionAsync(Factory, user.UserId, now.AddMinutes(-6).ToUnixTimeSeconds()),
            await ForgeSessionAsync(Factory, user.UserId, now.AddMinutes(10).ToUnixTimeSeconds()),
        };

        foreach (var session in sessions)
        {
            var email = await session.Put("/api/me/email", new { email = newEmail });
            await Assert.That(email.StatusCode).IsEqualTo(HttpStatusCode.Forbidden);
            await Assert.That(await HasReauthTrueAsync(email)).IsTrue();

            var delete = await session.Post("/api/auth/delete-account", new { confirmation = "ELIMINAR" });
            await Assert.That(delete.StatusCode).IsEqualTo(HttpStatusCode.Forbidden);
            await Assert.That(await HasReauthTrueAsync(delete)).IsTrue();
        }

        var stored = await Factory.WithDbAsync(db => db.Users.AsNoTracking().SingleAsync(u => u.Id == user.UserId));
        await Assert.That(stored.Email).IsEqualTo(user.Email);
        await Assert.That(stored.DeletedAt).IsNull();
        await Assert.That(Idp.Count("UpdateUser")).IsEqualTo(0);
        await Assert.That(Idp.Count("DeleteUser")).IsEqualTo(0);
    }

    // ================= RF-11: cambio de contraseña con UPDATE_PASSWORD =================

    [Test]
    public async Task Cambiar_la_contrasena_cierra_las_otras_sesiones_y_conserva_la_actual()
    {
        var user = await JoinAsync(fx);
        var cookieB = await LoginAgainAsync(fx, user, "sid-b");
        var sessionB = await RefreshSessionAsync(fx, cookieB);
        await using var hubB = await HubProbe.ConnectAsync(Factory, sessionB);
        var closed = new TaskCompletionSource();
        hubB.Connection.Closed += _ => { closed.TrySetResult(); return Task.CompletedTask; };
        Idp.Sessions[user.Sub] = [new IdpSession(user.Sid, DateTimeOffset.UtcNow), new IdpSession("sid-b", DateTimeOffset.UtcNow), new IdpSession("sid-c", DateTimeOffset.UtcNow)];
        var stampBefore = await StampAsync(user.UserId);

        var callback = await PasswordCallbackAsync(user, user.RefreshCookie, "success");

        await Assert.That(Location(callback)).IsEqualTo("/settings/account?password=changed");
        await Assert.That(await StampAsync(user.UserId)).IsNotEqualTo(stampBefore);
        // La otra sesión: refresh fallido, JWT con 401 y hub cerrado.
        await Assert.That(await RefreshWorksAsync(sessionB.RefreshCookie)).IsFalse();
        await Assert.That((await sessionB.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        await Assert.That(await Task.WhenAny(closed.Task, Task.Delay(10_000))).IsEqualTo(closed.Task);
        // La que cambió la contraseña sigue activa tras refrescar.
        var current = await RefreshSessionAsync(fx, user.RefreshCookie);
        await Assert.That((await current.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.OK);
        // Keycloak: se cierran las demás sesiones y no la actual.
        await Assert.That(Idp.Count("LogoutSession", "sid-b")).IsEqualTo(1);
        await Assert.That(Idp.Count("LogoutSession", "sid-c")).IsEqualTo(1);
        await Assert.That(Idp.Count("LogoutSession", user.Sid)).IsEqualTo(0);
    }

    [Test]
    [Arguments("cancelled", "cancelled")]
    [Arguments("error", "error")]
    [Arguments("loquesea", "error")]
    [Arguments("", "error")]
    [Arguments(null, "error")]
    public async Task Sin_exito_declarado_por_keycloak_no_se_revoca_nada(string? status, string expected)
    {
        var user = await JoinAsync(fx);
        var cookieB = await LoginAgainAsync(fx, user, "sid-otra");
        var stampBefore = await StampAsync(user.UserId);
        Idp.Sessions[user.Sub] = [new IdpSession("sid-otra", DateTimeOffset.UtcNow)];

        var callback = await PasswordCallbackAsync(user, user.RefreshCookie, status);

        await Assert.That(Location(callback)).IsEqualTo($"/settings/account?password={expected}");
        await Assert.That(await StampAsync(user.UserId)).IsEqualTo(stampBefore);
        await Assert.That(await RefreshWorksAsync(cookieB)).IsTrue();
        await Assert.That(await RefreshWorksAsync(user.RefreshCookie)).IsTrue();
        await Assert.That(Idp.Count("LogoutSession")).IsEqualTo(0);
        await Assert.That(Idp.Count("ListUserSessions")).IsEqualTo(0);
    }

    [Test]
    public async Task El_estado_de_la_accion_no_distingue_mayusculas()
    {
        var user = await JoinAsync(fx);
        var callback = await PasswordCallbackAsync(user, user.RefreshCookie, "SUCCESS");
        await Assert.That(Location(callback)).IsEqualTo("/settings/account?password=changed");
    }

    [Test]
    public async Task Un_sub_ajeno_no_cambia_nada_ni_con_estado_success()
    {
        var user = await JoinAsync(fx);
        var other = await JoinAsync(fx);
        var cookieB = await LoginAgainAsync(fx, user, "sid-b");
        var stamp = await StampAsync(user.UserId);
        var otherStamp = await StampAsync(other.UserId);

        // El otro usuario completa la acción sobre la familia del primero.
        var callback = await PasswordCallbackAsync(user, user.RefreshCookie, "success", spec: Spec(other.Sub, other.Email));

        await Assert.That(Location(callback)).IsEqualTo("/settings/account?reauth=error");
        await Assert.That(await StampAsync(user.UserId)).IsEqualTo(stamp);
        await Assert.That(await StampAsync(other.UserId)).IsEqualTo(otherStamp);
        await Assert.That(await RefreshWorksAsync(cookieB)).IsTrue();
        await Assert.That(Idp.Count("LogoutSession")).IsEqualTo(0);
    }

    [Test]
    public async Task Sin_segundo_factor_no_cambia_nada_aunque_el_estado_sea_success()
    {
        var user = await JoinAsync(fx);
        var stamp = await StampAsync(user.UserId);

        var callback = await PasswordCallbackAsync(user, user.RefreshCookie, "success", spec: Spec(user.Sub, user.Email) with { Acr = "1" });

        await Assert.That(Location(callback)).IsEqualTo("/settings/account?reauth=error");
        await Assert.That(await StampAsync(user.UserId)).IsEqualTo(stamp);
    }

    [Test]
    public async Task Con_keycloak_caido_el_cambio_se_aplica_localmente_y_se_avisa_sin_datos_personales()
    {
        var user = await JoinAsync(fx);
        var cookieB = await LoginAgainAsync(fx, user, "sid-b");
        Idp.FailWith = new IdpAdminException($"Keycloak respondió 500 para {user.Email}.");

        var callback = await PasswordCallbackAsync(user, user.RefreshCookie, "success");

        await Assert.That(Location(callback)).IsEqualTo("/settings/account?password=changed");
        await Assert.That(await RefreshWorksAsync(cookieB)).IsFalse();
        await Assert.That(Factory.Logs.Any(l => l.Contains(user.UserId.ToString()) && l.Contains("Keycloak"))).IsTrue();
        await Assert.That(Factory.Logs.Any(l => l.Contains(user.Email))).IsFalse();
    }

    // ================= RF-13: cambio de correo =================

    [Test]
    public async Task Cambiar_el_correo_con_reautenticacion_actualiza_keycloak_y_la_copia_local_sin_pedir_contrasena()
    {
        var user = await JoinAsync(fx);
        var session = await SessionAsync(fx, user, reauthenticated: true);
        var newEmail = NewEmail();

        // La contraseña es irrelevante en oidc: aunque llegue una errónea, no se usa.
        var response = await session.Put("/api/me/email", new { email = $"  {newEmail}  ".Trim(), currentPassword = Guid.NewGuid().ToString("N") });

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        var me = await (await session.Get("/api/me")).ReadAsync<AuthUser>();
        await Assert.That(me.Email).IsEqualTo(newEmail);
        var update = Idp.Calls.Single(c => c.Op == "UpdateUser");
        await Assert.That(update.Id).IsEqualTo(user.Sub);
        await Assert.That(update.Detail).IsEqualTo(newEmail);
        await Assert.That(Factory.Logs.Any(l => l.Contains(newEmail) || l.Contains(user.Email))).IsFalse();
    }

    [Test]
    [Arguments("")]
    [Arguments("no-es-un-correo")]
    public async Task Un_correo_invalido_da_400_y_no_llama_a_keycloak(string email)
    {
        var user = await JoinAsync(fx);
        var session = await SessionAsync(fx, user, reauthenticated: true);

        var response = await session.Put("/api/me/email", new { email });

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That(Idp.Count("UpdateUser")).IsEqualTo(0);
    }

    [Test]
    public async Task Un_correo_de_mas_de_256_caracteres_da_400()
    {
        var user = await JoinAsync(fx);
        var session = await SessionAsync(fx, user, reauthenticated: true);
        var response = await session.Put("/api/me/email", new { email = new string('a', 250) + "@example.com" });
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That(Idp.Count("UpdateUser")).IsEqualTo(0);
    }

    [Test]
    public async Task Un_correo_ya_usado_localmente_da_409_generico_sin_llamar_a_keycloak()
    {
        var user = await JoinAsync(fx);
        var other = await JoinAsync(fx);
        var session = await SessionAsync(fx, user, reauthenticated: true);

        var response = await session.Put("/api/me/email", new { email = other.Email });

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Conflict);
        await Assert.That(await response.Content.ReadAsStringAsync()).DoesNotContain(other.Email);
        await Assert.That(Idp.Count("UpdateUser")).IsEqualTo(0);
    }

    [Test]
    public async Task Un_correo_ya_usado_en_keycloak_da_409_y_la_copia_local_no_cambia()
    {
        var user = await JoinAsync(fx);
        var session = await SessionAsync(fx, user, reauthenticated: true);
        Idp.FailOps["UpdateUser"] = new IdpAdminException("Keycloak respondió 409.", status: 409);

        var response = await session.Put("/api/me/email", new { email = NewEmail() });

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Conflict);
        var stored = await Factory.WithDbAsync(db => db.Users.AsNoTracking().SingleAsync(u => u.Id == user.UserId));
        await Assert.That(stored.Email).IsEqualTo(user.Email);
    }

    [Test]
    public async Task Con_keycloak_caido_el_cambio_de_correo_da_503_y_no_cambia_nada()
    {
        var user = await JoinAsync(fx);
        var session = await SessionAsync(fx, user, reauthenticated: true);
        var newEmail = NewEmail();
        Idp.FailWith = new IdpAdminException("No se pudo contactar con Keycloak.");

        var response = await session.Put("/api/me/email", new { email = newEmail });

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.ServiceUnavailable);
        var stored = await Factory.WithDbAsync(db => db.Users.AsNoTracking().SingleAsync(u => u.Id == user.UserId));
        await Assert.That(stored.Email).IsEqualTo(user.Email);
        await Assert.That(Factory.Logs.Any(l => l.Contains(newEmail))).IsFalse();
    }

    [Test]
    public async Task Un_usuario_sin_vinculo_no_puede_cambiar_el_correo_en_oidc()
    {
        var local = await Factory.CreateUserAsync();
        var session = await ForgeSessionAsync(Factory, local.UserId, DateTimeOffset.UtcNow.ToUnixTimeSeconds());

        var response = await session.Put("/api/me/email", new { email = NewEmail() });

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Conflict);
        await Assert.That(Idp.Count("UpdateUser")).IsEqualTo(0);
    }

    // ================= RF-14: borrado de cuenta con baja en Keycloak =================

    private IdpDeletionService DeletionService(TimeProvider time) =>
        new(Factory.Services.GetRequiredService<IServiceScopeFactory>(), Idp, time,
            Factory.Services.GetRequiredService<IOptions<AuthOptions>>(), Factory.Services.GetRequiredService<ILogger<IdpDeletionService>>());

    private Task<List<IdpUserDeletion>> OutboxAsync() =>
        Factory.WithDbAsync(db => db.IdpUserDeletions.AsNoTracking().ToListAsync());

    [Test]
    public async Task Borrar_la_cuenta_la_anonimiza_quita_el_vinculo_y_da_de_baja_al_usuario_en_keycloak()
    {
        var user = await JoinAsync(fx);
        var session = await SessionAsync(fx, user, reauthenticated: true);

        var response = await session.Post("/api/auth/delete-account", new { confirmation = "ELIMINAR" });

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        var stored = await Factory.WithDbAsync(db => db.Users.AsNoTracking().SingleAsync(u => u.Id == user.UserId));
        await Assert.That(stored.DeletedAt).IsNotNull();
        await Assert.That(stored.Email).IsNull();
        await Assert.That(stored.PasswordHash).IsNull();
        await Assert.That(await Factory.WithDbAsync(db => db.UserLogins.CountAsync(l => l.ProviderKey == user.Sub))).IsEqualTo(0);
        await Assert.That(Idp.Count("DeleteUser", user.Sub)).IsEqualTo(1);
        await Assert.That((await OutboxAsync()).Any(d => d.KeycloakUserId == user.Sub)).IsFalse();
        await Assert.That(await RefreshWorksAsync(user.RefreshCookie)).IsFalse();
        await Assert.That(Factory.Logs.Any(l => l.Contains(user.Email))).IsFalse();
    }

    [Test]
    public async Task Con_keycloak_caido_el_borrado_da_204_deja_la_baja_pendiente_y_se_completa_al_volver()
    {
        var user = await JoinAsync(fx);
        var session = await SessionAsync(fx, user, reauthenticated: true);
        Idp.FailWith = new IdpAdminException("No se pudo contactar con Keycloak.");

        var response = await session.Post("/api/auth/delete-account", new { confirmation = "ELIMINAR" });

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.NoContent);
        var pending = (await OutboxAsync()).Single(d => d.KeycloakUserId == user.Sub);
        await Assert.That(pending.Attempts).IsEqualTo(1);
        await Assert.That(pending.NextAttemptAt).IsGreaterThan(DateTimeOffset.UtcNow);
        await Assert.That(Factory.Logs.Any(l => l.Contains(user.Email))).IsFalse();

        // Antes de que venza la espera no se reintenta; vencida y con Keycloak de vuelta, se completa.
        Idp.FailWith = null;
        var early = DeletionService(new FixedTime(DateTimeOffset.UtcNow));
        await Assert.That(await early.RunOnceAsync(CancellationToken.None)).IsEqualTo(0);
        var later = DeletionService(new FixedTime(DateTimeOffset.UtcNow.AddHours(2)));
        await Assert.That(await later.RunOnceAsync(CancellationToken.None)).IsGreaterThanOrEqualTo(1);
        await Assert.That((await OutboxAsync()).Any(d => d.KeycloakUserId == user.Sub)).IsFalse();
        await Assert.That(Idp.Count("DeleteUser", user.Sub)).IsEqualTo(2);
    }

    [Test]
    public async Task Un_propietario_no_puede_borrar_la_cuenta_y_no_se_encola_nada()
    {
        var user = await JoinAsync(fx);
        var session = await SessionAsync(fx, user, reauthenticated: true);
        var created = await session.Post("/api/servers", new { name = "Mi comunidad" });
        await Assert.That(created.StatusCode).IsEqualTo(HttpStatusCode.Created);

        var response = await session.Post("/api/auth/delete-account", new { confirmation = "ELIMINAR" });

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Conflict);
        await Assert.That((await OutboxAsync()).Any(d => d.KeycloakUserId == user.Sub)).IsFalse();
        await Assert.That(await Factory.WithDbAsync(db => db.UserLogins.CountAsync(l => l.ProviderKey == user.Sub))).IsEqualTo(1);
        await Assert.That(Idp.Count("DeleteUser")).IsEqualTo(0);
    }

    [Test]
    [Arguments(null)]
    [Arguments("")]
    [Arguments("eliminar")]
    public async Task Sin_la_confirmacion_exacta_da_400_y_no_cambia_nada(string? confirmation)
    {
        var user = await JoinAsync(fx);
        var session = await SessionAsync(fx, user, reauthenticated: true);

        var response = await session.Post("/api/auth/delete-account", new { confirmation });

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        var stored = await Factory.WithDbAsync(db => db.Users.AsNoTracking().SingleAsync(u => u.Id == user.UserId));
        await Assert.That(stored.DeletedAt).IsNull();
        await Assert.That(Idp.Count("DeleteUser")).IsEqualTo(0);
    }

    [Test]
    public async Task Tras_la_baja_el_mismo_correo_se_registra_de_nuevo_con_un_guid_nuevo()
    {
        var user = await JoinAsync(fx);
        var session = await SessionAsync(fx, user, reauthenticated: true);
        await Assert.That((await session.Post("/api/auth/delete-account", new { confirmation = "ELIMINAR" })).StatusCode)
            .IsEqualTo(HttpStatusCode.NoContent);

        var invite = (await fx.World.CreateInviteAsync(new { maxUses = 5 })).Code;
        var spec = Spec(email: user.Email) with { Sid = Guid.NewGuid().ToString() };
        var (_, callback) = await Flow.RunAsync(Flow.CreateClient(), spec, $"invite={invite}");

        await Assert.That(Location(callback)).IsEqualTo("/");
        var newId = await Factory.WithDbAsync(db => db.UserLogins.Where(l => l.ProviderKey == spec.Sub).Select(l => l.UserId).SingleAsync());
        await Assert.That(newId).IsNotEqualTo(user.UserId);
    }

    [Test]
    public async Task Pasados_siete_dias_la_baja_pendiente_se_descarta_con_un_aviso_y_antes_se_reintenta_con_espera()
    {
        var now = DateTimeOffset.UtcNow;
        var young = Guid.NewGuid().ToString();
        var old = Guid.NewGuid().ToString();
        await Factory.WithDbAsync(db => db.IdpUserDeletions.ExecuteDeleteAsync());
        await Factory.WithDbAsync(async db =>
        {
            db.IdpUserDeletions.Add(new IdpUserDeletion { Id = Guid.NewGuid(), KeycloakUserId = young, EnqueuedAt = now.AddDays(-6), NextAttemptAt = now.AddDays(-1) });
            db.IdpUserDeletions.Add(new IdpUserDeletion { Id = Guid.NewGuid(), KeycloakUserId = old, EnqueuedAt = now.AddDays(-8), NextAttemptAt = now.AddDays(-1) });
            await db.SaveChangesAsync();
        });
        Idp.FailWith = new IdpAdminException("No se pudo contactar con Keycloak.");

        var resolved = await DeletionService(new FixedTime(now)).RunOnceAsync(CancellationToken.None);

        await Assert.That(resolved).IsEqualTo(1);
        var rows = await OutboxAsync();
        await Assert.That(rows.Any(d => d.KeycloakUserId == old)).IsFalse();
        var kept = rows.Single(d => d.KeycloakUserId == young);
        await Assert.That(kept.Attempts).IsEqualTo(1);
        await Assert.That(kept.NextAttemptAt).IsGreaterThan(now);
        await Assert.That(Factory.Logs.Any(l => l.Contains(old) && l.Contains("descarta"))).IsTrue();
    }

    [Test]
    public async Task La_espera_entre_reintentos_crece_y_tiene_tope_de_una_hora()
    {
        await Assert.That(IdpDeletionService.Backoff(1)).IsEqualTo(TimeSpan.FromMinutes(1));
        await Assert.That(IdpDeletionService.Backoff(2)).IsEqualTo(TimeSpan.FromMinutes(2));
        await Assert.That(IdpDeletionService.Backoff(4)).IsEqualTo(TimeSpan.FromMinutes(8));
        await Assert.That(IdpDeletionService.Backoff(50)).IsEqualTo(TimeSpan.FromHours(1));
        await Assert.That(IdpDeletionService.Backoff(0)).IsEqualTo(TimeSpan.FromMinutes(1));
    }

    [Test]
    public async Task Sin_filas_vencidas_la_pasada_no_llama_a_keycloak()
    {
        await Factory.WithDbAsync(db => db.IdpUserDeletions.ExecuteDeleteAsync());
        await Assert.That(await DeletionService(new FixedTime(DateTimeOffset.UtcNow)).RunOnceAsync(CancellationToken.None)).IsEqualTo(0);
        await Assert.That(Idp.Count("DeleteUser")).IsEqualTo(0);
    }

    [Test]
    public async Task Si_falla_la_rotacion_del_stamp_al_cambiar_la_contrasena_se_registra_sin_datos_y_las_otras_familias_se_revocan()
    {
        var user = await JoinAsync(fx);
        var cookieB = await LoginAgainAsync(fx, user, "sid-b");

        fx.Fault.Armed = true;
        HttpResponseMessage callback;
        try { callback = await PasswordCallbackAsync(user, user.RefreshCookie, "success"); }
        finally { fx.Fault.Armed = false; }

        await Assert.That(Location(callback)).IsEqualTo("/settings/account?password=changed");
        await Assert.That(await RefreshWorksAsync(cookieB)).IsFalse();
        await Assert.That(Factory.Logs.Any(l => l.Contains(user.UserId.ToString()) && l.Contains("sello de seguridad"))).IsTrue();
        await Assert.That(Factory.Logs.Any(l => l.Contains(user.Email))).IsFalse();
    }

    [Test]
    public async Task Dos_procesos_sobre_la_misma_baja_pendiente_solo_la_ejecutan_una_vez()
    {
        var sub = Guid.NewGuid().ToString();
        await Factory.WithDbAsync(async db =>
        {
            db.IdpUserDeletions.Add(new IdpUserDeletion
            {
                Id = Guid.NewGuid(), KeycloakUserId = sub, EnqueuedAt = DateTimeOffset.UtcNow, NextAttemptAt = DateTimeOffset.UtcNow.AddSeconds(-5),
            });
            await db.SaveChangesAsync();
        });
        var first = DeletionService(new FixedTime(DateTimeOffset.UtcNow));
        var second = DeletionService(new FixedTime(DateTimeOffset.UtcNow));

        // Determinista: los dos leen la fila vencida antes de que ninguno la reclame. Sin la reclamación condicional (o sin
        // comprobar que ganó), los dos borrarían en Keycloak.
        fx.DeletionReads.Arm(2);
        int[] results;
        try { results = await Task.WhenAll(first.RunOnceAsync(CancellationToken.None), second.RunOnceAsync(CancellationToken.None)); }
        finally { fx.DeletionReads.Disarm(); }

        await Assert.That(results.Sum()).IsEqualTo(1);
        await Assert.That(Idp.Count("DeleteUser", sub)).IsEqualTo(1);
        await Assert.That((await OutboxAsync()).Any(d => d.KeycloakUserId == sub)).IsFalse();
    }

    [Test]
    public async Task Una_fila_reservada_por_otro_proceso_no_se_toca_hasta_que_vence_la_reserva()
    {
        var sub = Guid.NewGuid().ToString();
        var now = DateTimeOffset.UtcNow;
        // Hermética: otras pruebas de la clase dejan bajas con espera de 1 min que, 2 min después, contarían como vencidas.
        await Factory.WithDbAsync(db => db.IdpUserDeletions.ExecuteDeleteAsync());
        await Factory.WithDbAsync(async db =>
        {
            db.IdpUserDeletions.Add(new IdpUserDeletion { Id = Guid.NewGuid(), KeycloakUserId = sub, EnqueuedAt = now, NextAttemptAt = now.AddMinutes(1) });
            await db.SaveChangesAsync();
        });

        await Assert.That(await DeletionService(new FixedTime(now)).RunOnceAsync(CancellationToken.None)).IsEqualTo(0);
        await Assert.That(Idp.Count("DeleteUser", sub)).IsEqualTo(0);
        await Assert.That(await DeletionService(new FixedTime(now.AddMinutes(2))).RunOnceAsync(CancellationToken.None)).IsEqualTo(1);
        await Assert.That(Idp.Count("DeleteUser", sub)).IsEqualTo(1);
    }

    // ================= RF-06: el cambio desde la app conserva la sesión actual =================

    private static readonly DateTimeOffset OldPassword = new(2026, 5, 1, 8, 0, 0, 123, TimeSpan.Zero);

    private void SetPassword(string sub, DateTimeOffset at) => Idp.Credentials[sub] = [new IdpCredential("cred", "password", null, at)];

    private Task<DateTimeOffset?> StoredDateAsync(Guid userId) =>
        Factory.WithDbAsync(db => db.Users.Where(u => u.Id == userId).Select(u => u.IdpPasswordChangedAt).SingleAsync());

    /// <summary>Una pasada de reconciliación en la que Keycloak lista a todos los vinculados de la fixture.</summary>
    private async Task ReconcileAsync()
    {
        var subs = await Factory.WithDbAsync(db => db.UserLogins.Select(l => l.ProviderKey).ToListAsync());
        foreach (var sub in subs) Idp.Users[sub] = new IdpUser(sub, null, null, true);
        await Factory.Services.GetRequiredService<IdpReconciliationService>().RunOnceAsync(CancellationToken.None);
    }

    /// <summary>Usuario con la fecha de su contraseña ya anotada y, después, una contraseña nueva en Keycloak.</summary>
    private async Task<(JoinedUser User, DateTimeOffset Changed)> ChangedInKeycloakAsync()
    {
        var user = await JoinAsync(fx);
        SetPassword(user.Sub, OldPassword);
        await ReconcileAsync();
        await Assert.That(await StoredDateAsync(user.UserId)).IsEqualTo(OldPassword);
        var changed = OldPassword.AddDays(3).AddMilliseconds(864); // .987: se compara en segundos enteros
        SetPassword(user.Sub, changed);
        return (user, changed);
    }

    /// <summary>id_token de la sesión actual con un <c>auth_time</c> a tantos segundos del de la contraseña (null: sin él).</summary>
    private static IdTokenSpec ChangeSpec(JoinedUser user, DateTimeOffset changed, int? seconds) =>
        Spec(user.Sub, user.Email) with
        {
            Sid = user.Sid,
            AuthTime = DateTimeOffset.FromUnixTimeSeconds(changed.ToUnixTimeSeconds() + (seconds ?? 0)),
            OmitAuthTime = seconds is null,
        };

    [Test]
    [Arguments(0, true)]
    [Arguments(2, true)]     // justo dentro del margen
    [Arguments(3, false)]    // justo fuera
    [Arguments(60, false)]   // «success» falseado tras un restablecimiento anterior
    [Arguments(-1, false)]   // autenticación anterior a la contraseña
    [Arguments(null, false)] // sin auth_time
    public async Task Con_success_la_fecha_solo_se_guarda_si_la_contrasena_es_de_este_flujo(int? seconds, bool own)
    {
        var (user, changed) = await ChangedInKeycloakAsync();

        var callback = await PasswordCallbackAsync(user, user.RefreshCookie, "success", spec: ChangeSpec(user, changed, seconds));

        await Assert.That(Location(callback)).IsEqualTo("/settings/account?password=changed");
        await Assert.That(await StoredDateAsync(user.UserId)).IsEqualTo(own ? changed : OldPassword);
        var session = own ? null : await RefreshSessionAsync(fx, user.RefreshCookie);
        await ReconcileAsync();
        await Assert.That(await StoredDateAsync(user.UserId)).IsEqualTo(changed);
        if (session is null)
        {
            await Assert.That(await RefreshWorksAsync(user.RefreshCookie)).IsTrue();
        }
        else
        {
            await Assert.That((await session.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
            await Assert.That(await RefreshWorksAsync(session.RefreshCookie)).IsFalse();
        }
    }

    [Test]
    public async Task Cambiar_la_contrasena_desde_la_app_guarda_la_fecha_y_la_siguiente_pasada_conserva_la_sesion()
    {
        var (user, changed) = await ChangedInKeycloakAsync();

        var callback = await PasswordCallbackAsync(user, user.RefreshCookie, "success", spec: ChangeSpec(user, changed, 0));

        await Assert.That(Location(callback)).IsEqualTo("/settings/account?password=changed");
        await Assert.That(await StoredDateAsync(user.UserId)).IsEqualTo(changed);
        var stamp = await StampAsync(user.UserId);
        await ReconcileAsync();
        await Assert.That(await StampAsync(user.UserId)).IsEqualTo(stamp);
        await Assert.That(await RefreshWorksAsync(user.RefreshCookie)).IsTrue();
    }

    [Test]
    public async Task Si_al_cambiarla_desde_la_app_no_se_puede_leer_la_fecha_la_siguiente_pasada_cierra_la_sesion()
    {
        var (user, _) = await ChangedInKeycloakAsync();
        Idp.FailOps["ListCredentials"] = new IdpAdminException("Keycloak respondió 500.");

        var callback = await PasswordCallbackAsync(user, user.RefreshCookie, "success");

        await Assert.That(Location(callback)).IsEqualTo("/settings/account?password=changed");
        await Assert.That(await StoredDateAsync(user.UserId)).IsEqualTo(OldPassword);
        Idp.FailOps.Clear();
        await ReconcileAsync();
        await Assert.That(await RefreshWorksAsync(user.RefreshCookie)).IsFalse();
    }

    [Test]
    public async Task Si_al_cambiarla_desde_la_app_no_se_rota_el_sello_no_se_guarda_la_fecha()
    {
        var (user, changed) = await ChangedInKeycloakAsync();

        fx.Fault.Armed = true;
        try { await PasswordCallbackAsync(user, user.RefreshCookie, "success", spec: ChangeSpec(user, changed, 0)); }
        finally { fx.Fault.Armed = false; }

        await Assert.That(await StoredDateAsync(user.UserId)).IsEqualTo(OldPassword);
    }
}
