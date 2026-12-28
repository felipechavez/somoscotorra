using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Auth;
using SomosCotorra.Api.Auth.Idp;
using SomosCotorra.Api.Common;
using SomosCotorra.Api.Realtime;
using SomosCotorra.Api.Tests.Support;

namespace SomosCotorra.Api.Tests;

/// <summary>
/// Reconciliación con Keycloak (RF-15): deshabilitados, ausentes, reactivados, huérfanos y la salvaguarda. Cada prueba tiene su
/// propia API (los vínculos de unas contarían en la salvaguarda de otras) y un reloj fijo para los plazos.
/// </summary>
[NotInParallel(nameof(IdpReconciliationTests))]
[ParallelGroup(Tandas.T2)]
public class IdpReconciliationTests
{
    private static readonly DateTimeOffset Now = new(2026, 6, 1, 12, 0, 0, TimeSpan.Zero);

    private sealed class Env(ApiFactory factory, FakeOidcProvider? idp, UserUpdateFault fault) : IAsyncDisposable
    {
        public UserUpdateFault Fault { get; } = fault;
        public OidcFlow Flow => new(Factory, idp!);
        public IdpPasswordChanges Passwords => Factory.Services.GetRequiredService<IdpPasswordChanges>();

        /// <summary>Hace coincidir las lecturas de la fecha guardada de dos cierres simultáneos.</summary>
        public ArrivalBarrierInterceptor DateReads { get; init; } = null!;
        public int DateReadCount;
        public ApiFactory Factory { get; } = factory;
        public FakeIdpAdmin Idp => Factory.IdpAdmin;

        public IdpReconciliationService Service(DateTimeOffset? now = null) => new(
            Factory.Services.GetRequiredService<IServiceScopeFactory>(), Idp, Factory.Services.GetRequiredService<RealtimeNotifier>(),
            new FixedTime(now ?? Now), Factory.Services.GetRequiredService<IOptions<AuthOptions>>(),
            Factory.Services.GetRequiredService<IOptions<OidcOptions>>(), Passwords,
            Factory.Services.GetRequiredService<ILogger<IdpReconciliationService>>());

        public async ValueTask DisposeAsync()
        {
            await Factory.DisposeAsync();
            if (idp is not null) await idp.DisposeAsync();
        }
    }

    private static async Task<Env> CreateAsync(string mode = "oidc", Action<Dictionary<string, string?>>? configure = null)
    {
        var factory = new ApiFactory();
        FakeOidcProvider? idp = null;
        if (mode != "local")
        {
            idp = await FakeOidcProvider.StartAsync();
            idp.Configure(factory, mode);
        }
        configure?.Invoke(factory.Settings);
        var fault = new UserUpdateFault();
        Env? env = null;
        var dateReads = new ArrivalBarrierInterceptor(sql =>
        {
            if (!sql.StartsWith("SELECT a.\"IdpPasswordChangedAt\"", StringComparison.Ordinal)) return false;
            Interlocked.Increment(ref env!.DateReadCount);
            return true;
        });
        factory.ConfigureTestServices = services =>
        {
            services.AddSingleton<Microsoft.EntityFrameworkCore.Diagnostics.IInterceptor>(fault);
            services.AddSingleton<Microsoft.EntityFrameworkCore.Diagnostics.IInterceptor>(dateReads);
        };
        await factory.InitializeAsync();
        return env = new Env(factory, idp, fault) { DateReads = dateReads };
    }

    private sealed record Linked(Session Session, string Sub);

    /// <summary>Usuario local vinculado a Keycloak (con sesión abierta). Por defecto existe y está habilitado en Keycloak.</summary>
    private static async Task<Linked> LinkAsync(Env env, bool inIdp = true, bool enabled = true)
    {
        var session = await env.Factory.CreateUserAsync();
        var sub = Guid.NewGuid().ToString();
        await env.Factory.WithDbAsync(async db =>
        {
            db.UserLogins.Add(new IdentityUserLogin<Guid> { LoginProvider = "keycloak", ProviderKey = sub, UserId = session.UserId });
            await db.SaveChangesAsync();
        });
        if (inIdp) env.Idp.Users[sub] = new IdpUser(sub, session.Email, "Lola", enabled, Now.AddDays(-30));
        return new Linked(session, sub);
    }

    private static async Task<bool> AliveAsync(Env env, Linked user) =>
        (await Session.RefreshWith(env.Factory.CreateAnonymous(), user.Session.RefreshCookie)).StatusCode == HttpStatusCode.OK;

    private static Task<DateTimeOffset?> DisabledAtAsync(Env env, Linked user) =>
        env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == user.Session.UserId).Select(u => u.IdpDisabledAt).SingleAsync());

    // ---- 1. Camino exitoso ----

    [Test]
    public async Task Un_usuario_deshabilitado_en_keycloak_pierde_el_refresh_el_jwt_y_el_hub_y_los_demas_no()
    {
        await using var env = await CreateAsync();
        var disabled = await LinkAsync(env, enabled: false);
        var healthy = await LinkAsync(env);
        await using var hub = await HubProbe.ConnectAsync(env.Factory, disabled.Session);
        var closed = new TaskCompletionSource();
        hub.Connection.Closed += _ => { closed.TrySetResult(); return Task.CompletedTask; };

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Aborted).IsFalse();
        await Assert.That(result.Disabled).IsEqualTo(1);
        await Assert.That(await DisabledAtAsync(env, disabled)).IsEqualTo(Now);
        await Assert.That((await disabled.Session.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        await Assert.That(await AliveAsync(env, disabled)).IsFalse();
        await Assert.That(await Task.WhenAny(closed.Task, Task.Delay(10_000))).IsEqualTo(closed.Task);
        await Assert.That((await healthy.Session.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await AliveAsync(env, healthy)).IsTrue();
        await Assert.That(await DisabledAtAsync(env, healthy)).IsNull();
    }

    [Test]
    public async Task Un_vinculo_cuyo_usuario_ya_no_existe_en_keycloak_se_deshabilita()
    {
        // Con un 30 % de tolerancia, uno de cuatro ausente (25 %) se aplica.
        await using var env = await CreateAsync(configure: s => s["Oidc:MaxMissingRatio"] = "0.3");
        var gone = await LinkAsync(env, inIdp: false);
        var others = new[] { await LinkAsync(env), await LinkAsync(env), await LinkAsync(env) };

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Disabled).IsEqualTo(1);
        await Assert.That(await DisabledAtAsync(env, gone)).IsNotNull();
        await Assert.That((await gone.Session.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        foreach (var user in others) await Assert.That(await AliveAsync(env, user)).IsTrue();
    }

    [Test]
    public async Task Un_usuario_reactivado_en_keycloak_recupera_el_acceso_con_una_sesion_nueva()
    {
        await using var env = await CreateAsync();
        var user = await LinkAsync(env, enabled: false);
        await env.Service().RunOnceAsync(CancellationToken.None);
        await Assert.That(await DisabledAtAsync(env, user)).IsNotNull();

        env.Idp.Users[user.Sub] = env.Idp.Users[user.Sub] with { Enabled = true };
        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Reactivated).IsEqualTo(1);
        await Assert.That(await DisabledAtAsync(env, user)).IsNull();
        // Las sesiones antiguas siguen revocadas: la persona vuelve a entrar.
        await Assert.That(await AliveAsync(env, user)).IsFalse();
        using var scope = env.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<SomosCotorra.Api.Data.SomosCotorraDbContext>();
        var entity = await db.Users.SingleAsync(u => u.Id == user.Session.UserId);
        var fresh = await env.Factory.SignInAsync(entity);
        await Assert.That((await fresh.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    // ---- 2. Reglas: una sola vez ----

    [Test]
    public async Task Una_segunda_pasada_no_repite_el_cierre_de_un_usuario_ya_marcado()
    {
        await using var env = await CreateAsync();
        var user = await LinkAsync(env, enabled: false);
        await env.Service().RunOnceAsync(CancellationToken.None);
        var stamp = await env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == user.Session.UserId).Select(u => u.SecurityStamp).SingleAsync());
        var marked = await DisabledAtAsync(env, user);

        var second = await env.Service(Now.AddMinutes(5)).RunOnceAsync(CancellationToken.None);

        await Assert.That(second.Disabled).IsEqualTo(0);
        await Assert.That(await DisabledAtAsync(env, user)).IsEqualTo(marked);
        await Assert.That(await env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == user.Session.UserId).Select(u => u.SecurityStamp).SingleAsync()))
            .IsEqualTo(stamp);
    }

    // ---- 3. Límites: salvaguarda y paginación ----

    [Test]
    public async Task Un_listado_vacio_no_deja_a_nadie_sin_sesion_y_avisa()
    {
        await using var env = await CreateAsync();
        var users = new[] { await LinkAsync(env, inIdp: false), await LinkAsync(env, inIdp: false), await LinkAsync(env, inIdp: false) };

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Aborted).IsTrue();
        foreach (var user in users)
        {
            await Assert.That(await DisabledAtAsync(env, user)).IsNull();
            await Assert.That(await AliveAsync(env, user)).IsTrue();
        }
        await Assert.That(env.Factory.Logs.Any(l => l.Contains("abortada"))).IsTrue();
    }

    [Test]
    public async Task Si_falta_la_mitad_de_los_vinculos_no_se_actua()
    {
        await using var env = await CreateAsync();
        var users = new[]
        {
            await LinkAsync(env, inIdp: false), await LinkAsync(env, inIdp: false), await LinkAsync(env, inIdp: false),
            await LinkAsync(env), await LinkAsync(env), await LinkAsync(env),
        };

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Aborted).IsTrue();
        foreach (var user in users) await Assert.That(await AliveAsync(env, user)).IsTrue();
        await Assert.That(env.Factory.Logs.Any(l => l.Contains("abortada") && l.Contains("3 de 6"))).IsTrue();
    }

    [Test]
    public async Task En_el_limite_exacto_de_la_tolerancia_si_se_actua()
    {
        await using var env = await CreateAsync(); // MaxMissingRatio por defecto: 0,1
        var gone = await LinkAsync(env, inIdp: false);
        for (var i = 0; i < 9; i++) await LinkAsync(env);

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Aborted).IsFalse();
        await Assert.That(result.Disabled).IsEqualTo(1);
        await Assert.That(await DisabledAtAsync(env, gone)).IsNotNull();
    }

    [Test]
    public async Task El_listado_se_pide_por_paginas_hasta_agotarlo()
    {
        await using var env = await CreateAsync();
        for (var i = 0; i < 250; i++)
        {
            var id = $"idp-{i:D4}";
            env.Idp.Users[id] = new IdpUser(id, null, null, true, Now);
        }

        await env.Service().RunOnceAsync(CancellationToken.None);

        var pages = env.Idp.Calls.Where(c => c.Op == "ListUsers").Select(c => c.Detail).ToList();
        await Assert.That(pages).IsEquivalentTo(new string?[] { "0/100", "100/100", "200/100" }, TUnit.Assertions.Enums.CollectionOrdering.Matching);
    }

    // ---- 4. Errores ----

    [Test]
    public async Task Si_el_listado_falla_no_se_actua_y_el_aviso_no_lleva_datos_personales()
    {
        await using var env = await CreateAsync();
        var user = await LinkAsync(env, enabled: false);
        env.Idp.FailOps["ListUsers"] = new IdpAdminException($"Keycloak respondió 500 para {user.Session.Email}.");

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Aborted).IsTrue();
        await Assert.That(await DisabledAtAsync(env, user)).IsNull();
        await Assert.That(await AliveAsync(env, user)).IsTrue();
        await Assert.That(env.Factory.Logs.Any(l => l.Contains(user.Session.Email))).IsFalse();
    }

    // ---- 5. Negativos: huérfanos ----

    private static async Task<(string Old, string Young, string Unknown)> SeedOrphansAsync(Env env)
    {
        string old = "huerfano-viejo", young = "huerfano-joven", unknown = "huerfano-sin-fecha";
        env.Idp.Users[old] = new IdpUser(old, null, null, true, Now.AddHours(-25));
        env.Idp.Users[young] = new IdpUser(young, null, null, true, Now.AddHours(-23));
        env.Idp.Users[unknown] = new IdpUser(unknown, null, null, true, null);
        await Task.CompletedTask;
        return (old, young, unknown);
    }

    [Test]
    public async Task Con_DeleteOrphans_desactivado_solo_se_cuentan_y_se_registran_los_huerfanos_pasado_el_plazo()
    {
        await using var env = await CreateAsync();
        await LinkAsync(env);
        var (old, young, unknown) = await SeedOrphansAsync(env);

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Orphans).IsEqualTo(1);
        await Assert.That(result.OrphansDeleted).IsEqualTo(0);
        await Assert.That(env.Idp.Count("DeleteUser")).IsEqualTo(0);
        await Assert.That(env.Factory.Logs.Any(l => l.Contains(old))).IsTrue();
        await Assert.That(env.Factory.Logs.Any(l => l.Contains(young) || l.Contains(unknown))).IsFalse();
    }

    [Test]
    public async Task Con_DeleteOrphans_activado_se_borra_solo_el_huerfano_pasado_el_plazo_y_un_fallo_no_para_el_resto()
    {
        await using var env = await CreateAsync(configure: s => s["Oidc:DeleteOrphans"] = "true");
        await LinkAsync(env);
        await SeedOrphansAsync(env);
        env.Idp.Users["otro-viejo"] = new IdpUser("otro-viejo", null, null, true, Now.AddDays(-3));
        env.Idp.FailOps["DeleteUser"] = new IdpAdminException("Keycloak respondió 500.");

        var failing = await env.Service().RunOnceAsync(CancellationToken.None);
        await Assert.That(failing.Orphans).IsEqualTo(2);
        await Assert.That(failing.OrphansDeleted).IsEqualTo(0);
        await Assert.That(env.Idp.Count("DeleteUser")).IsEqualTo(2); // los dos se intentaron

        env.Idp.FailOps.Clear();
        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.OrphansDeleted).IsEqualTo(2);
        await Assert.That(env.Idp.Users.ContainsKey("huerfano-viejo")).IsFalse();
        await Assert.That(env.Idp.Users.ContainsKey("otro-viejo")).IsFalse();
        await Assert.That(env.Idp.Users.ContainsKey("huerfano-joven")).IsTrue();
        await Assert.That(env.Idp.Users.ContainsKey("huerfano-sin-fecha")).IsTrue();
    }

    [Test]
    public async Task Sin_ningun_vinculo_local_no_se_borra_nunca_ningun_huerfano()
    {
        await using var env = await CreateAsync(configure: s => s["Oidc:DeleteOrphans"] = "true");
        await SeedOrphansAsync(env);

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Orphans).IsEqualTo(1);
        await Assert.That(result.OrphansDeleted).IsEqualTo(0);
        await Assert.That(env.Idp.Count("DeleteUser")).IsEqualTo(0);
    }

    [Test]
    public async Task Un_usuario_con_la_baja_pendiente_en_la_outbox_no_cuenta_como_huerfano()
    {
        await using var env = await CreateAsync();
        await LinkAsync(env);
        await SeedOrphansAsync(env);
        await env.Factory.WithDbAsync(async db =>
        {
            db.IdpUserDeletions.Add(new IdpUserDeletion
            {
                Id = Guid.NewGuid(), KeycloakUserId = "huerfano-viejo", EnqueuedAt = Now, NextAttemptAt = Now,
            });
            await db.SaveChangesAsync();
        });

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Orphans).IsEqualTo(0);
    }

    [Test]
    public async Task Los_vinculos_de_cuentas_borradas_no_cuentan_ni_se_tocan()
    {
        await using var env = await CreateAsync();
        var deleted = await LinkAsync(env, inIdp: false);
        var live = await LinkAsync(env);
        await env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == deleted.Session.UserId)
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.DeletedAt, Now)));

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Aborted).IsFalse();
        await Assert.That(result.Disabled).IsEqualTo(0);
        await Assert.That(await AliveAsync(env, live)).IsTrue();
    }

    // ---- 5. Negativos: IdpDisabledAt bloquea toda emisión de sesión ----

    [Test]
    public async Task Una_cuenta_marcada_no_refresca_ni_valida_su_jwt_aunque_el_stamp_no_haya_cambiado()
    {
        await using var env = await CreateAsync();
        var user = await LinkAsync(env);
        await env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == user.Session.UserId)
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.IdpDisabledAt, Now)));

        // RotateAsync y SessionValidator comprueban la marca por sí mismos.
        await Assert.That(await AliveAsync(env, user)).IsFalse();
        await Assert.That((await user.Session.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    [Test]
    public async Task En_dual_una_cuenta_marcada_no_entra_con_la_contrasena_local_y_la_respuesta_es_la_de_credenciales_erroneas()
    {
        await using var env = await CreateAsync("dual");
        var http = env.Factory.CreateAnonymous();
        var email = $"{Guid.NewGuid():N}@example.com";
        var register = await http.PostAsJsonAsync("/api/auth/register", new { email, displayName = "Dual", password = ApiFactory.TestPass });
        await Assert.That(register.StatusCode).IsEqualTo(HttpStatusCode.Created);
        var wrong = await http.PostAsJsonAsync("/api/auth/login", new { email, password = ApiFactory.OtherPass });
        var wrongDetail = (await wrong.Content.ReadFromJsonAsync<System.Text.Json.JsonElement>()).GetProperty("detail").GetString();
        await env.Factory.WithDbAsync(db => db.Users.Where(u => u.Email == email)
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.IdpDisabledAt, Now)));

        var login = await http.PostAsJsonAsync("/api/auth/login", new { email, password = ApiFactory.TestPass });

        await Assert.That(login.StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        await Assert.That((await login.Content.ReadFromJsonAsync<System.Text.Json.JsonElement>()).GetProperty("detail").GetString())
            .IsEqualTo(wrongDetail);
    }

    // ---- 6. Interacciones y dependencias ----

    [Test]
    public async Task En_dual_y_oidc_corren_los_servicios_y_en_local_no_llaman_a_keycloak()
    {
        await using (var oidc = await CreateAsync())
        {
            var hosted = oidc.Factory.Services.GetServices<IHostedService>().Select(h => h.GetType()).ToList();
            await Assert.That(hosted).Contains(typeof(IdpReconciliationService));
            await Assert.That(hosted).Contains(typeof(IdpDeletionService));
        }

        await using var local = await CreateAsync("local");
        _ = local.Factory.CreateAnonymous();
        await Task.Delay(300);
        await Assert.That(local.Idp.Calls.Count).IsEqualTo(0);
        // Aunque alguien lo invoque a mano, en local no hace nada.
        await Assert.That(await new IdpDeletionService(
            local.Factory.Services.GetRequiredService<IServiceScopeFactory>(), local.Idp, new FixedTime(Now),
            local.Factory.Services.GetRequiredService<IOptions<AuthOptions>>(),
            local.Factory.Services.GetRequiredService<ILogger<IdpDeletionService>>()).RunOnceAsync(CancellationToken.None)).IsEqualTo(0);
    }

    [Test]
    public async Task Los_logs_de_la_reconciliacion_llevan_ids_y_nunca_correos()
    {
        await using var env = await CreateAsync(configure: s => s["Oidc:DeleteOrphans"] = "true");
        var gone = await LinkAsync(env, enabled: false);
        await LinkAsync(env);
        env.Idp.Users["huerfano"] = new IdpUser("huerfano", $"{Guid.NewGuid():N}@example.com", "Ana", true, Now.AddDays(-5));

        await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(env.Factory.Logs.Any(l => l.Contains(gone.Session.UserId.ToString()))).IsTrue();
        await Assert.That(env.Factory.Logs.Any(l => l.Contains("@example.com"))).IsFalse();
    }

    // ---- Revisión del incremento 3: salvaguarda, confirmación por id y fallo del stamp ----

    private static Task MarkDisabledAsync(Env env, Linked user) =>
        env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == user.Session.UserId)
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.IdpDisabledAt, Now.AddDays(-1))));

    [Test]
    public async Task Los_vinculos_ya_marcados_y_ausentes_no_cuentan_en_la_salvaguarda_y_una_baja_nueva_se_aplica()
    {
        await using var env = await CreateAsync();
        var oldGone = new List<Linked>();
        for (var i = 0; i < 3; i++)
        {
            var gone = await LinkAsync(env, inIdp: false);
            await MarkDisabledAsync(env, gone);
            oldGone.Add(gone);
        }
        var fresh = await LinkAsync(env, inIdp: false);
        for (var i = 0; i < 16; i++) await LinkAsync(env);

        // 20 vínculos: con las 3 bajas antiguas contadas serían 4/20 = 20 % (aborto); sin ellas, 1/17.
        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Aborted).IsFalse();
        await Assert.That(result.Disabled).IsEqualTo(1);
        await Assert.That(await DisabledAtAsync(env, fresh)).IsNotNull();
        // Las ya marcadas siguen igual (no se repite el cierre).
        foreach (var user in oldGone) await Assert.That(await DisabledAtAsync(env, user)).IsEqualTo(Now.AddDays(-1));
    }

    [Test]
    public async Task Una_reactivacion_se_limpia_aunque_haya_ausencias_previas_e_incluso_si_la_pasada_aborta()
    {
        await using var env = await CreateAsync();
        var back = await LinkAsync(env);
        await MarkDisabledAsync(env, back);
        for (var i = 0; i < 3; i++) await MarkDisabledAsync(env, await LinkAsync(env, inIdp: false));
        // Cinco ausentes nuevos de 11 activos: la salvaguarda aborta, pero la reactivación ya está hecha.
        var notYet = new List<Linked>();
        for (var i = 0; i < 5; i++) notYet.Add(await LinkAsync(env, inIdp: false));
        for (var i = 0; i < 5; i++) await LinkAsync(env);

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Aborted).IsTrue();
        await Assert.That(result.Reactivated).IsEqualTo(1);
        await Assert.That(await DisabledAtAsync(env, back)).IsNull();
        foreach (var user in notYet) await Assert.That(await DisabledAtAsync(env, user)).IsNull();
    }

    [Test]
    public async Task Un_usuario_que_el_listado_no_devolvio_pero_existe_no_se_deshabilita()
    {
        await using var env = await CreateAsync();
        var hidden = await LinkAsync(env);
        env.Idp.HiddenFromList[hidden.Sub] = 0;
        for (var i = 0; i < 9; i++) await LinkAsync(env);

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Disabled).IsEqualTo(0);
        await Assert.That(env.Idp.Count("GetUser", hidden.Sub)).IsEqualTo(1);
        await Assert.That(await DisabledAtAsync(env, hidden)).IsNull();
        await Assert.That(await AliveAsync(env, hidden)).IsTrue();
    }

    [Test]
    public async Task Un_ausente_confirmado_deshabilitado_si_se_cierra_y_si_la_confirmacion_falla_se_espera()
    {
        await using var env = await CreateAsync();
        var disabledInIdp = await LinkAsync(env, enabled: false);
        env.Idp.HiddenFromList[disabledInIdp.Sub] = 0;
        var unknown = await LinkAsync(env);
        env.Idp.HiddenFromList[unknown.Sub] = 0;
        for (var i = 0; i < 18; i++) await LinkAsync(env);
        env.Idp.FailOps["GetUser"] = new IdpAdminException($"Keycloak respondió 500 para {unknown.Session.Email}.", status: 500);

        var failed = await env.Service().RunOnceAsync(CancellationToken.None);
        await Assert.That(failed.Disabled).IsEqualTo(0);
        await Assert.That(await DisabledAtAsync(env, unknown)).IsNull();
        await Assert.That(env.Factory.Logs.Any(l => l.Contains(unknown.Session.Email))).IsFalse();

        env.Idp.FailOps.Clear();
        var ok = await env.Service().RunOnceAsync(CancellationToken.None);
        await Assert.That(ok.Disabled).IsEqualTo(1);
        await Assert.That(await DisabledAtAsync(env, disabledInIdp)).IsNotNull();
        await Assert.That(await DisabledAtAsync(env, unknown)).IsNull();
    }

    [Test]
    public async Task Si_no_se_puede_rotar_el_stamp_no_se_marca_la_cuenta_y_se_reintenta_en_la_siguiente_pasada()
    {
        await using var env = await CreateAsync();
        var user = await LinkAsync(env, enabled: false);

        env.Fault.Armed = true;
        var failed = await env.Service().RunOnceAsync(CancellationToken.None);
        env.Fault.Armed = false;

        await Assert.That(failed.Disabled).IsEqualTo(0);
        await Assert.That(await DisabledAtAsync(env, user)).IsNull();
        await Assert.That(await AliveAsync(env, user)).IsTrue();
        await Assert.That(env.Factory.Logs.Any(l => l.Contains(user.Session.UserId.ToString()) && l.Contains("sello de seguridad"))).IsTrue();
        await Assert.That(env.Factory.Logs.Any(l => l.Contains(user.Session.Email))).IsFalse();

        var retry = await env.Service().RunOnceAsync(CancellationToken.None);
        await Assert.That(retry.Disabled).IsEqualTo(1);
        await Assert.That(await DisabledAtAsync(env, user)).IsNotNull();
        await Assert.That(await AliveAsync(env, user)).IsFalse();
    }

    [Test]
    [Arguments(0, false)]
    [Arguments(1, false)]
    [Arguments(2, false)]
    [Arguments(3, true)]
    [Arguments(4, true)]
    public async Task Con_siete_cuentas_se_toleran_hasta_dos_ausencias_y_tres_abortan(int absent, bool aborts)
    {
        await using var env = await CreateAsync();
        var users = new List<Linked>();
        for (var i = 0; i < 7; i++) users.Add(await LinkAsync(env, inIdp: i >= absent));

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Aborted).IsEqualTo(aborts);
        await Assert.That(result.Disabled).IsEqualTo(aborts ? 0 : absent);
        foreach (var user in users.Take(absent))
            await Assert.That(await DisabledAtAsync(env, user) is null).IsEqualTo(aborts);
    }

    [Test]
    public async Task Con_cien_cuentas_manda_el_diez_por_ciento_y_no_el_minimo_absoluto()
    {
        await using var env = await CreateAsync();
        var users = new List<Linked>();
        for (var i = 0; i < 100; i++) users.Add(await LinkAsync(env, inIdp: i >= 11));

        var over = await env.Service().RunOnceAsync(CancellationToken.None);
        await Assert.That(over.Aborted).IsTrue();   // 11 de 100 > 10 %

        env.Idp.Users[users[0].Sub] = new IdpUser(users[0].Sub, null, null, true, Now.AddDays(-30));
        var exact = await env.Service().RunOnceAsync(CancellationToken.None);
        await Assert.That(exact.Aborted).IsFalse(); // 10 de 100 = 10 %
        await Assert.That(exact.Disabled).IsEqualTo(10);
    }

    [Test]
    public async Task El_minimo_absoluto_es_configurable_y_no_puede_ser_negativo()
    {
        await using (var strict = await CreateAsync(configure: s => s["Oidc:MinMissingAbsolute"] = "0"))
        {
            var gone = await LinkAsync(strict, inIdp: false);
            for (var i = 0; i < 6; i++) await LinkAsync(strict);
            await Assert.That((await strict.Service().RunOnceAsync(CancellationToken.None)).Aborted).IsTrue();
            await Assert.That(await DisabledAtAsync(strict, gone)).IsNull();
        }

        var (factory, idp) = (new ApiFactory(), await FakeOidcProvider.StartAsync());
        await using (idp)
        await using (factory)
        {
            idp.Configure(factory, "oidc");
            factory.Settings["Oidc:MinMissingAbsolute"] = "-1";
            await factory.InitializeAsync();
            string? error = null;
            try { _ = factory.CreateAnonymous(); }
            catch (Exception ex) { error = ex.ToString(); }
            await Assert.That(error).IsNotNull();
            await Assert.That(error!).Contains("MinMissingAbsolute");
        }
    }

    [Test]
    public async Task Un_poco_por_encima_de_la_tolerancia_no_se_actua()
    {
        await using var env = await CreateAsync();
        var gone = new[] { await LinkAsync(env, inIdp: false), await LinkAsync(env, inIdp: false), await LinkAsync(env, inIdp: false) };
        for (var i = 0; i < 17; i++) await LinkAsync(env); // 3 de 20: por encima de max(2; 2)

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Aborted).IsTrue();
        foreach (var user in gone) await Assert.That(await DisabledAtAsync(env, user)).IsNull();
    }

    // ================= RF-06: contraseña cambiada en Keycloak =================

    // Con milisegundos, como el createdDate de Keycloak: la fecha guardada y la leída deben comparar iguales.
    private static readonly DateTimeOffset FirstPassword = new(2026, 5, 1, 8, 0, 0, 123, TimeSpan.Zero);
    private static readonly DateTimeOffset NewPassword = new(2026, 5, 20, 8, 0, 0, 987, TimeSpan.Zero);

    private static void SetPassword(Env env, Linked user, DateTimeOffset at) =>
        env.Idp.Credentials[user.Sub] = [new IdpCredential("cred", "password", null, at)];

    private static Task<DateTimeOffset?> StoredAsync(Env env, Linked user) =>
        env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == user.Session.UserId).Select(u => u.IdpPasswordChangedAt).SingleAsync());

    private static Task<string?> StampAsync(Env env, Linked user) =>
        env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == user.Session.UserId).Select(u => u.SecurityStamp).SingleAsync());

    /// <summary>Usuario vinculado cuya fecha de contraseña ya se anotó en una pasada anterior.</summary>
    private static async Task<Linked> KnownAsync(Env env)
    {
        var user = await LinkAsync(env);
        SetPassword(env, user, FirstPassword);
        await env.Passwords.ApplyAsync(user.Session.UserId, user.Sub, FirstPassword, null, CancellationToken.None);
        return user;
    }

    private static async Task<bool> UntouchedAsync(Env env, Linked user) =>
        await AliveAsync(env, user) && await DisabledAtAsync(env, user) is null;

    [Test]
    public async Task Un_cambio_de_contrasena_cierra_jwt_refresh_hub_y_sesiones_de_keycloak_y_guarda_la_fecha()
    {
        await using var env = await CreateAsync();
        var changed = await KnownAsync(env);
        var other = await KnownAsync(env);
        env.Idp.Sessions[changed.Sub] =
            [new IdpSession("sid-antigua", NewPassword.AddMinutes(-5)), new IdpSession("sid-posterior", NewPassword.AddSeconds(3))];
        await using var hub = await HubProbe.ConnectAsync(env.Factory, changed.Session);
        var closed = new TaskCompletionSource();
        hub.Connection.Closed += _ => { closed.TrySetResult(); return Task.CompletedTask; };
        var stamp = await StampAsync(env, changed);
        SetPassword(env, changed, NewPassword);

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Disabled).IsEqualTo(0);
        await Assert.That(await StampAsync(env, changed)).IsNotEqualTo(stamp);
        await Assert.That((await changed.Session.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        await Assert.That(await AliveAsync(env, changed)).IsFalse();
        await Assert.That(await Task.WhenAny(closed.Task, Task.Delay(10_000))).IsEqualTo(closed.Task);
        await Assert.That(await StoredAsync(env, changed)).IsEqualTo(NewPassword);
        await Assert.That(await DisabledAtAsync(env, changed)).IsNull();
        // En Keycloak se cierra lo anterior al cambio, no una sesión iniciada después.
        await Assert.That(env.Idp.Count("LogoutSession", "sid-antigua")).IsEqualTo(1);
        await Assert.That(env.Idp.Count("LogoutSession", "sid-posterior")).IsEqualTo(0);
        await Assert.That((await other.Session.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await UntouchedAsync(env, other)).IsTrue();
        await Assert.That(env.Factory.Logs.Any(l => l.Contains(changed.Session.UserId.ToString()) && l.Contains("sesiones revocadas"))).IsTrue();
        await Assert.That(env.Factory.Logs.Any(l => l.Contains("@example.com"))).IsFalse();
    }

    [Test]
    public async Task La_primera_pasada_solo_anota_la_fecha_y_la_segunda_no_hace_nada()
    {
        await using var env = await CreateAsync();
        var user = await LinkAsync(env);
        SetPassword(env, user, NewPassword);
        var stamp = await StampAsync(env, user);

        await env.Service().RunOnceAsync(CancellationToken.None);
        await Assert.That(await StoredAsync(env, user)).IsEqualTo(NewPassword);
        await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(await StampAsync(env, user)).IsEqualTo(stamp);
        await Assert.That(await UntouchedAsync(env, user)).IsTrue();
        await Assert.That(env.Idp.Count("ListUserSessions")).IsEqualTo(0);
        await Assert.That(env.Idp.Count("ListCredentials", user.Sub)).IsEqualTo(2);
    }

    [Test]
    public async Task Una_fecha_mas_antigua_o_un_usuario_sin_credencial_de_contrasena_no_cambian_nada()
    {
        await using var env = await CreateAsync();
        var restored = await KnownAsync(env);
        var passwordless = await KnownAsync(env);
        var never = await LinkAsync(env);
        SetPassword(env, restored, FirstPassword.AddDays(-30));
        env.Idp.Credentials[passwordless.Sub] = [new IdpCredential("otp", "otp", null, NewPassword)];

        await env.Service().RunOnceAsync(CancellationToken.None);

        foreach (var user in new[] { restored, passwordless, never }) await Assert.That(await UntouchedAsync(env, user)).IsTrue();
        await Assert.That(await StoredAsync(env, restored)).IsEqualTo(FirstPassword);
        await Assert.That(await StoredAsync(env, passwordless)).IsEqualTo(FirstPassword);
        await Assert.That(await StoredAsync(env, never)).IsNull();
    }

    [Test]
    public async Task Fuera_de_oidc_no_se_consultan_las_credenciales()
    {
        await using var env = await CreateAsync("dual");
        var user = await LinkAsync(env);
        SetPassword(env, user, NewPassword);

        await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(env.Idp.Count("ListCredentials")).IsEqualTo(0);
        await Assert.That(await StoredAsync(env, user)).IsNull();
        await Assert.That(await AliveAsync(env, user)).IsTrue();
    }

    [Test]
    public async Task Las_cuentas_borradas_o_deshabilitadas_no_se_consultan()
    {
        await using var env = await CreateAsync();
        var deleted = await LinkAsync(env);
        var disabled = await LinkAsync(env, enabled: false);
        var live = await LinkAsync(env);
        await env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == deleted.Session.UserId)
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.DeletedAt, Now)));

        await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(env.Idp.Count("ListCredentials", deleted.Sub)).IsEqualTo(0);
        await Assert.That(env.Idp.Count("ListCredentials", disabled.Sub)).IsEqualTo(0);
        await Assert.That(env.Idp.Count("ListCredentials", live.Sub)).IsEqualTo(1);
    }

    [Test]
    public async Task El_fallo_al_leer_a_un_usuario_no_impide_revisar_a_los_demas_ni_deshabilita_a_nadie()
    {
        await using var env = await CreateAsync();
        var users = new[] { await KnownAsync(env), await KnownAsync(env), await KnownAsync(env) };
        foreach (var user in users) SetPassword(env, user, NewPassword);
        env.Idp.FailOpOnce["ListCredentials"] = (1, new IdpAdminException($"Keycloak respondió 500 para {users[0].Session.Email}."));

        await env.Service().RunOnceAsync(CancellationToken.None);

        var stored = new List<DateTimeOffset?>();
        foreach (var user in users)
        {
            stored.Add(await StoredAsync(env, user));
            await Assert.That(await DisabledAtAsync(env, user)).IsNull();
        }
        await Assert.That(stored.Count(d => d == NewPassword)).IsEqualTo(2);
        await Assert.That(stored.Count(d => d == FirstPassword)).IsEqualTo(1);
        await Assert.That(await AliveAsync(env, users[stored.IndexOf(FirstPassword)])).IsTrue();
        await Assert.That(env.Factory.Logs.Any(l => l.Contains("No se pudo comprobar la contraseña"))).IsTrue();
        await Assert.That(env.Factory.Logs.Any(l => l.Contains("@example.com"))).IsFalse();

        // En la pasada siguiente se corrige.
        await env.Service().RunOnceAsync(CancellationToken.None);
        foreach (var user in users) await Assert.That(await StoredAsync(env, user)).IsEqualTo(NewPassword);
    }

    [Test]
    public async Task Con_keycloak_caido_tras_el_listado_no_se_cierra_ni_se_deshabilita_a_nadie()
    {
        await using var env = await CreateAsync();
        var users = new List<Linked>();
        for (var i = 0; i < 25; i++) users.Add(await KnownAsync(env));
        foreach (var user in users) SetPassword(env, user, NewPassword);
        env.Idp.FailOps["ListCredentials"] = new IdpAdminException("No se pudo contactar con Keycloak.");

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Disabled).IsEqualTo(0);
        foreach (var user in users)
        {
            await Assert.That(await UntouchedAsync(env, user)).IsTrue();
            await Assert.That(await StoredAsync(env, user)).IsEqualTo(FirstPassword);
        }
        await Assert.That(env.Idp.Count("LogoutSession") + env.Idp.Count("LogoutUser")).IsEqualTo(0);
    }

    [Test]
    public async Task Si_no_se_rota_el_sello_no_se_guarda_la_fecha_y_la_siguiente_pasada_lo_reintenta()
    {
        await using var env = await CreateAsync();
        var user = await KnownAsync(env);
        SetPassword(env, user, NewPassword);

        env.Fault.Armed = true;
        await env.Service().RunOnceAsync(CancellationToken.None);
        env.Fault.Armed = false;

        await Assert.That(await StoredAsync(env, user)).IsEqualTo(FirstPassword);
        await Assert.That(await AliveAsync(env, user)).IsTrue();
        await Assert.That(env.Idp.Count("ListUserSessions")).IsEqualTo(0);
        await Assert.That(env.Factory.Logs.Any(l => l.Contains(user.Session.UserId.ToString()) && l.Contains("sello de seguridad"))).IsTrue();

        await env.Service().RunOnceAsync(CancellationToken.None);
        await Assert.That(await StoredAsync(env, user)).IsEqualTo(NewPassword);
        await Assert.That((await user.Session.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    [Test]
    public async Task Una_pasada_abortada_no_consulta_credenciales_ni_cierra_sesiones()
    {
        await using var env = await CreateAsync();
        var user = await KnownAsync(env);
        SetPassword(env, user, NewPassword);
        env.Idp.Users.Clear();

        var result = await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(result.Aborted).IsTrue();
        await Assert.That(env.Idp.Count("ListCredentials")).IsEqualTo(0);
        await Assert.That(await AliveAsync(env, user)).IsTrue();
        await Assert.That(await StoredAsync(env, user)).IsEqualTo(FirstPassword);
    }

    [Test]
    public async Task Dos_cierres_simultaneos_del_mismo_cambio_solo_actuan_una_vez()
    {
        await using var env = await CreateAsync();
        var user = await KnownAsync(env);
        env.Idp.Sessions[user.Sub] = [new IdpSession("sid-antigua", NewPassword.AddMinutes(-5))];
        env.DateReadCount = 0;
        env.DateReads.Arm(2);

        var results = await Task.WhenAll(
            env.Passwords.ApplyAsync(user.Session.UserId, user.Sub, NewPassword, null, CancellationToken.None),
            env.Passwords.ApplyAsync(user.Session.UserId, user.Sub, NewPassword, null, CancellationToken.None));
        env.DateReads.Disarm();

        await Assert.That(env.DateReadCount).IsEqualTo(2); // los dos leyeron la fecha antigua antes de escribir
        await Assert.That(results.Count(closed => closed)).IsEqualTo(1);
        await Assert.That(env.Idp.Count("LogoutSession", "sid-antigua")).IsEqualTo(1);
        await Assert.That(await StoredAsync(env, user)).IsEqualTo(NewPassword);
    }

    private static async Task<HttpResponseMessage> EnterAsync(Env env, Linked user, DateTimeOffset authTime, string sid)
    {
        var flow = env.Flow;
        var spec = new IdTokenSpec { Sub = user.Sub, Email = user.Session.Email, DisplayName = "Lola", AuthTime = authTime, Sid = sid };
        return (await flow.RunAsync(flow.CreateClient(), spec)).Callback;
    }

    [Test]
    public async Task Entrar_tras_el_cambio_cierra_lo_antiguo_y_la_sesion_nueva_sobrevive_a_la_siguiente_pasada()
    {
        await using var env = await CreateAsync();
        var user = await KnownAsync(env);
        SetPassword(env, user, NewPassword);
        env.Idp.Sessions[user.Sub] =
            [new IdpSession("sid-antigua", NewPassword.AddMinutes(-5)), new IdpSession("sid-actual", NewPassword.AddMinutes(-5))];

        var callback = await EnterAsync(env, user, NewPassword.AddSeconds(20), "sid-actual");

        var cookie = Session.RefreshCookieOf(callback);
        await Assert.That(cookie).IsNotNull();
        await Assert.That((await user.Session.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        await Assert.That(await AliveAsync(env, user)).IsFalse();
        await Assert.That(env.Idp.Count("LogoutSession", "sid-antigua")).IsEqualTo(1);
        await Assert.That(env.Idp.Count("LogoutSession", "sid-actual")).IsEqualTo(0);
        await Assert.That(await StoredAsync(env, user)).IsEqualTo(NewPassword);
        var stamp = await StampAsync(env, user);

        await env.Service().RunOnceAsync(CancellationToken.None);

        await Assert.That(await StampAsync(env, user)).IsEqualTo(stamp);
        await Assert.That((await Session.RefreshWith(env.Factory.CreateAnonymous(), cookie)).StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Una_entrada_y_la_reconciliacion_a_la_vez_no_cierran_la_sesion_recien_abierta()
    {
        await using var env = await CreateAsync();
        var user = await KnownAsync(env);
        SetPassword(env, user, NewPassword);
        env.DateReadCount = 0;
        env.DateReads.Arm(2);

        var entering = EnterAsync(env, user, NewPassword.AddSeconds(20), "sid-nueva");
        var reconciling = env.Service().RunOnceAsync(CancellationToken.None);
        await Task.WhenAll(entering, reconciling);
        env.DateReads.Disarm();

        await Assert.That(env.DateReadCount).IsEqualTo(2);
        var cookie = Session.RefreshCookieOf(await entering);
        await Assert.That((await Session.RefreshWith(env.Factory.CreateAnonymous(), cookie)).StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That((await user.Session.Get("/api/me")).StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        await Assert.That(await StoredAsync(env, user)).IsEqualTo(NewPassword);
    }

    [Test]
    public async Task En_dual_la_entrada_no_consulta_la_credencial_ni_rechaza_por_auth_time()
    {
        await using var env = await CreateAsync("dual");
        var user = await LinkAsync(env);
        SetPassword(env, user, NewPassword);

        var callback = await EnterAsync(env, user, NewPassword.AddDays(-1), "sid");

        await Assert.That(Session.RefreshCookieOf(callback)).IsNotNull();
        await Assert.That(env.Idp.Count("ListCredentials")).IsEqualTo(0);
        await Assert.That(await AliveAsync(env, user)).IsTrue();
    }

    [Test]
    public async Task En_dual_cambiar_la_contrasena_desde_la_app_no_lee_la_credencial_ni_guarda_la_fecha()
    {
        await using var env = await CreateAsync("dual");
        var user = await LinkAsync(env);
        SetPassword(env, user, NewPassword);
        var flow = env.Flow;
        var cookie = user.Session.RefreshCookie;
        var started = await flow.StartAsync(flow.CreateClient(), "action=update_password&returnTo=/settings/account", cookie);
        var spec = new IdTokenSpec { Sub = user.Sub, Email = user.Session.Email, DisplayName = "Lola", AuthTime = NewPassword };

        var callback = await flow.CallbackAsync(flow.CreateClient(), started, spec, cookie, extraQuery: "kc_action_status=success");

        await Assert.That(callback.Headers.Location?.OriginalString).IsEqualTo("/settings/account?password=changed");
        await Assert.That(env.Idp.Count("ListCredentials")).IsEqualTo(0);
        await Assert.That(await StoredAsync(env, user)).IsNull();
    }
}
