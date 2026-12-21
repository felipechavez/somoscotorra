using System.Net;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using SomosCotorra.Api.Auth;
using SomosCotorra.Api.Auth.Idp;
using SomosCotorra.Api.Tests.Support;

namespace SomosCotorra.Api.Tests;

/// <summary>
/// <c>idp-admin</c> (RF-27, T-60 y T-64): <c>mfa-reset</c> y <c>revoke-all-sessions</c> contra la base real y el doble de la
/// Admin API. Las sesiones se comprueban con la API real (refresh y access token).
/// </summary>
[NotInParallel(nameof(IdpAdminCommandTests))]
[ParallelGroup(Tandas.T3)]
public class IdpAdminCommandTests
{
    private const string Cmd = IdpAdminCommand.Name;

    private static async Task<bool> RefreshWorksAsync(CommandEnv env, Session session) =>
        (await Session.RefreshWith(env.Factory.CreateAnonymous(), session.RefreshCookie)).StatusCode == HttpStatusCode.OK;

    private static async Task<bool> TokenWorksAsync(Session session) =>
        (await session.Http.GetAsync("/api/me")).StatusCode == HttpStatusCode.OK;

    /// <summary>Usuario vinculado a Keycloak, con sesión abierta y con los factores indicados.</summary>
    private static async Task<(Session Session, string Sub)> UserWithFactorsAsync(CommandEnv env, params string[] types)
    {
        var session = await env.Factory.CreateUserAsync();
        var sub = Guid.NewGuid().ToString();
        await env.LinkAsync(session.UserId, sub);
        env.Idp.Credentials[sub] = [new IdpCredential("pw", "password", null, null),
            .. types.Select((t, i) => new IdpCredential($"c{i}-{t}", t, null, null, t == "recovery-authn-codes" ? 8 : null))];
        return (session, sub);
    }

    // ---- mfa-reset: 1. camino exitoso -----------------------------------------------------------------------------------

    [Test]
    public async Task Mfa_reset_borra_totp_passkeys_y_codigos_de_recuperacion_y_deja_la_contrasena()
    {
        await using var env = await CommandEnv.CreateAsync();
        var (session, sub) = await UserWithFactorsAsync(env, "otp", "webauthn", "webauthn-passwordless", "recovery-authn-codes");
        await Assert.That(await RefreshWorksAsync(env, session)).IsTrue();
        await Assert.That(await TokenWorksAsync(session)).IsTrue();

        var (code, output) = await env.RunAsync("dual", Cmd, "mfa-reset", session.UserId.ToString());

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(env.Idp.Calls.Where(c => c.Op == "DeleteCredential").Select(c => c.Detail!).ToArray())
            .IsEquivalentTo(new[] { "c0-otp", "c1-webauthn", "c2-webauthn-passwordless", "c3-recovery-authn-codes" });
        await Assert.That(env.Idp.Credentials[sub].Select(c => c.Type).ToArray()).IsEquivalentTo(new[] { "password" });
        await Assert.That(output).Contains("TOTP 1, passkeys 2, códigos de recuperación 1");
        await Assert.That(await env.Factory.WithDbAsync(db => db.RefreshTokens.CountAsync(t => t.UserId == session.UserId && t.RevokedAt == null))).IsEqualTo(0);
        // La sesión del usuario muere: refresh y JWT previo.
        await Assert.That(await RefreshWorksAsync(env, session)).IsFalse();
        await Assert.That(await TokenWorksAsync(session)).IsFalse();
        // Y sus sesiones de Keycloak se cierran (con un SSO vivo no se le pediría dar de alta el segundo factor).
        await Assert.That(env.Idp.Count("LogoutUser", sub)).IsEqualTo(1);
        await Assert.That(output.Contains(session.Email)).IsFalse();
        await Assert.That(env.Logs.Any(l => l.Contains(session.Email))).IsFalse();
    }

    [Test]
    public async Task Mfa_reset_no_toca_a_otros_usuarios()
    {
        await using var env = await CommandEnv.CreateAsync();
        var (target, _) = await UserWithFactorsAsync(env, "otp");
        var (bystander, bystanderSub) = await UserWithFactorsAsync(env, "otp", "recovery-authn-codes");

        await env.RunAsync("dual", Cmd, "mfa-reset", target.UserId.ToString());

        await Assert.That(env.Idp.Credentials[bystanderSub].Count).IsEqualTo(3);
        await Assert.That(await RefreshWorksAsync(env, bystander)).IsTrue();
        await Assert.That(await TokenWorksAsync(bystander)).IsTrue();
    }

    // ---- mfa-reset: 2 y 3. validaciones y casos límite ------------------------------------------------------------------

    [Test]
    public async Task Mfa_reset_de_un_usuario_sin_factores_es_idempotente_y_igualmente_cierra_sesiones()
    {
        await using var env = await CommandEnv.CreateAsync();
        var (session, _) = await UserWithFactorsAsync(env);

        var (code, output) = await env.RunAsync("dual", Cmd, "mfa-reset", session.UserId.ToString());
        var (again, _) = await env.RunAsync("dual", Cmd, "mfa-reset", session.UserId.ToString());

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(again).IsEqualTo(0);
        await Assert.That(output).Contains("TOTP 0, passkeys 0, códigos de recuperación 0");
        await Assert.That(env.Idp.Count("DeleteCredential")).IsEqualTo(0);
        await Assert.That(await TokenWorksAsync(session)).IsFalse();
    }

    [Test]
    public async Task Mfa_reset_sin_id_o_con_un_id_no_valido_da_uso_64_y_no_llama_a_keycloak()
    {
        await using var env = await CommandEnv.CreateAsync();
        foreach (var args in new[] { new[] { "mfa-reset" }, ["mfa-reset", "no-es-un-guid"], ["mfa-reset", Guid.NewGuid().ToString(), "extra"], ["otra-cosa"], [] })
        {
            var (code, output) = await env.RunAsync("dual", [Cmd, .. args]);
            await Assert.That(code).IsEqualTo(IdpCommandHost.Usage);
            await Assert.That(output).Contains("Uso:");
        }
        await Assert.That(env.Idp.Calls.Count).IsEqualTo(0);
    }

    [Test]
    public async Task Mfa_reset_de_un_usuario_inexistente_borrado_o_sin_vinculo_sale_con_1_sin_tocar_nada()
    {
        await using var env = await CommandEnv.CreateAsync();
        var unlinked = await env.Factory.CreateUserAsync();
        var deleted = await env.AddUserAsync(deleted: true);
        await env.LinkAsync(deleted.Id, "sub-borrado");

        foreach (var id in new[] { Guid.NewGuid(), unlinked.UserId, deleted.Id })
        {
            var (code, _) = await env.RunAsync("dual", Cmd, "mfa-reset", id.ToString());
            await Assert.That(code).IsEqualTo(IdpCommandHost.Attention);
        }
        await Assert.That(env.Idp.Calls.Count).IsEqualTo(0);
        await Assert.That(await TokenWorksAsync(unlinked)).IsTrue();
    }

    // ---- mfa-reset: 4. errores ----------------------------------------------------------------------------------------------

    [Test]
    public async Task Mfa_reset_con_keycloak_caido_sale_con_2_y_no_cierra_las_sesiones_locales()
    {
        await using var env = await CommandEnv.CreateAsync();
        var (session, _) = await UserWithFactorsAsync(env, "otp");
        env.Idp.FailWith = new IdpAdminException("No se pudo contactar con Keycloak.");

        var (code, _) = await env.RunAsync("dual", Cmd, "mfa-reset", session.UserId.ToString());

        await Assert.That(code).IsEqualTo(IdpCommandHost.Failure);
        await Assert.That(await RefreshWorksAsync(env, session)).IsTrue();
        await Assert.That(await TokenWorksAsync(session)).IsTrue();
    }

    [Test]
    public async Task Mfa_reset_con_un_borrado_que_falla_a_medias_sale_con_2_y_se_puede_repetir()
    {
        await using var env = await CommandEnv.CreateAsync();
        var (session, sub) = await UserWithFactorsAsync(env, "otp", "webauthn-passwordless");
        env.Idp.FailOpOnce["DeleteCredential"] = (1, new IdpAdminException("Keycloak respondió 500.", status: 500));

        var (code, _) = await env.RunAsync("dual", Cmd, "mfa-reset", session.UserId.ToString());
        await Assert.That(code).IsEqualTo(IdpCommandHost.Failure);
        await Assert.That(await TokenWorksAsync(session)).IsTrue();

        var (again, _) = await env.RunAsync("dual", Cmd, "mfa-reset", session.UserId.ToString());
        await Assert.That(again).IsEqualTo(0);
        await Assert.That(env.Idp.Credentials[sub].Select(c => c.Type).ToArray()).IsEquivalentTo(new[] { "password" });
        await Assert.That(await TokenWorksAsync(session)).IsFalse();
    }

    [Test]
    public async Task Mfa_reset_si_no_se_pueden_cerrar_las_sesiones_de_keycloak_avisa_con_1_pero_lo_local_queda_cerrado()
    {
        await using var env = await CommandEnv.CreateAsync();
        var (session, _) = await UserWithFactorsAsync(env, "otp");
        env.Idp.FailOps["LogoutUser"] = new IdpAdminException("Keycloak respondió 500.", status: 500);

        var (code, output) = await env.RunAsync("dual", Cmd, "mfa-reset", session.UserId.ToString());

        await Assert.That(code).IsEqualTo(IdpCommandHost.Attention);
        await Assert.That(output).Contains("no se pudieron cerrar las sesiones de Keycloak");
        await Assert.That(await TokenWorksAsync(session)).IsFalse();
    }

    // ---- mfa-reset: 5 y 6. negativos e interacciones ------------------------------------------------------------------------

    [Test]
    public async Task Mfa_reset_nunca_borra_la_contrasena_ni_credenciales_de_tipo_desconocido()
    {
        await using var env = await CommandEnv.CreateAsync();
        var (session, sub) = await UserWithFactorsAsync(env, "otp", "tipo-nuevo-de-keycloak");

        await env.RunAsync("dual", Cmd, "mfa-reset", session.UserId.ToString());

        await Assert.That(env.Idp.Credentials[sub].Select(c => c.Type).Order().ToArray())
            .IsEquivalentTo(new[] { "password", "tipo-nuevo-de-keycloak" });
    }

    [Test]
    public async Task Mfa_reset_sin_configuracion_de_la_cuenta_de_servicio_sale_con_2_sin_tocar_nada()
    {
        await using var env = await CommandEnv.CreateAsync();
        var (session, _) = await UserWithFactorsAsync(env, "otp");
        env.IdpSettings["IdpAdmin:BaseUrl"] = "";

        var (code, output) = await env.RunAsync("dual", Cmd, "mfa-reset", session.UserId.ToString());

        await Assert.That(code).IsEqualTo(IdpCommandHost.Failure);
        await Assert.That(output).Contains("IdpAdmin:BaseUrl");
        await Assert.That(await TokenWorksAsync(session)).IsTrue();
    }

    // ---- revoke-all-sessions ---------------------------------------------------------------------------------------------

    [Test]
    public async Task Revoke_all_sin_yes_no_cambia_nada_y_sale_con_64()
    {
        await using var env = await CommandEnv.CreateAsync();
        var a = await env.Factory.CreateUserAsync();
        var stamp = await env.StampOfAsync(a.UserId);

        var (code, output) = await env.RunAsync("dual", Cmd, "revoke-all-sessions");

        await Assert.That(code).IsEqualTo(IdpCommandHost.Usage);
        await Assert.That(output).Contains("--yes");
        await Assert.That(await env.StampOfAsync(a.UserId)).IsEqualTo(stamp);
        await Assert.That(await RefreshWorksAsync(env, a)).IsTrue();
        await Assert.That(await TokenWorksAsync(a)).IsTrue();
    }

    [Test]
    public async Task Revoke_all_con_yes_cierra_todas_las_sesiones_con_sellos_distintos_y_una_segunda_ejecucion_no_falla()
    {
        await using var env = await CommandEnv.CreateAsync();
        var sessions = new List<Session>();
        for (var i = 0; i < 4; i++) sessions.Add(await env.Factory.CreateUserAsync());
        var deleted = await env.AddUserAsync(deleted: true);
        var deletedStamp = await env.StampOfAsync(deleted.Id);
        var before = new List<string?>();
        foreach (var s in sessions) before.Add(await env.StampOfAsync(s.UserId));

        var (code, output) = await env.RunAsync("dual", Cmd, "revoke-all-sessions", "--yes");

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("4 usuarios");
        var after = new List<string?>();
        foreach (var s in sessions)
        {
            await Assert.That(await RefreshWorksAsync(env, s)).IsFalse();
            await Assert.That(await TokenWorksAsync(s)).IsFalse();
            after.Add(await env.StampOfAsync(s.UserId));
        }
        // Ninguna familia de refresh queda activa (ni siquiera las creadas entre la revocación y la rotación del stamp).
        await Assert.That(await env.Factory.WithDbAsync(db => db.RefreshTokens.CountAsync(t => t.RevokedAt == null))).IsEqualTo(0);
        await Assert.That(after.Distinct().Count()).IsEqualTo(4);
        await Assert.That(after.Intersect(before).Any()).IsFalse();
        await Assert.That(await env.StampOfAsync(deleted.Id)).IsEqualTo(deletedStamp);

        var (again, _) = await env.RunAsync("dual", Cmd, "revoke-all-sessions", "--yes");
        await Assert.That(again).IsEqualTo(0);
        // Tras cerrar todo, un usuario puede volver a entrar y su sesión nueva vale.
        var fresh = await env.Factory.LoginAsync(sessions[0].Email, ApiFactory.TestPass);
        await Assert.That(await TokenWorksAsync(fresh)).IsTrue();
    }

    [Test]
    public async Task Revoke_all_con_mas_usuarios_que_un_lote_los_cubre_todos()
    {
        await using var env = await CommandEnv.CreateAsync();
        await env.Factory.WithDbAsync(async db =>
        {
            for (var i = 0; i < 450; i++)
            {
                var email = CommandEnv.NewEmail();
                db.Users.Add(new User
                {
                    Id = Guid.NewGuid(), UserName = email, NormalizedUserName = email.ToUpperInvariant(), Email = email,
                    NormalizedEmail = email.ToUpperInvariant(), DisplayName = "U", CreatedAt = DateTimeOffset.UtcNow,
                    SecurityStamp = "viejo",
                });
            }
            await db.SaveChangesAsync();
        });

        var (code, output) = await env.RunAsync("dual", Cmd, "revoke-all-sessions", "--yes");

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("450 usuarios");
        await Assert.That(await env.Factory.WithDbAsync(db => db.Users.CountAsync(u => u.SecurityStamp == "viejo"))).IsEqualTo(0);
        await Assert.That(await env.Factory.WithDbAsync(db => db.Users.Select(u => u.SecurityStamp).Distinct().CountAsync())).IsEqualTo(450);
    }

    [Test]
    public async Task Revoke_all_sin_usuarios_termina_bien()
    {
        await using var env = await CommandEnv.CreateAsync();
        var (code, output) = await env.RunAsync("dual", Cmd, "revoke-all-sessions", "--yes");
        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("0 usuarios");
    }

    [Test]
    public async Task Revoke_all_solo_da_totales_sin_correos_ni_ids_y_no_llama_a_keycloak()
    {
        await using var env = await CommandEnv.CreateAsync();
        var a = await env.Factory.CreateUserAsync();

        var (_, output) = await env.RunAsync("dual", Cmd, "revoke-all-sessions", "--yes");

        await Assert.That(output.Contains(a.Email)).IsFalse();
        await Assert.That(output.Contains(a.UserId.ToString())).IsFalse();
        await Assert.That(env.Logs.Any(l => l.Contains(a.Email))).IsFalse();
        // En el corte Keycloak aún no tiene sesiones: la orden funciona sin la cuenta de servicio.
        await Assert.That(env.Idp.Calls.Count).IsEqualTo(0);
    }

    [Test]
    public async Task Revoke_all_con_la_base_de_datos_caida_sale_con_2_sin_imprimir_la_conexion()
    {
        var output = new StringWriter();
        var secret = Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(8));

        var code = await IdpCommandHost.RunAsync([Cmd, "revoke-all-sessions", "--yes"], output, b =>
            b.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["ConnectionStrings:Default"] = $"Host=127.0.0.1;Port=1;Database=x;Username=u;Password={secret};Timeout=1",
            }));

        await Assert.That(code).IsEqualTo(IdpCommandHost.Failure);
        await Assert.That(output.ToString().Contains(secret)).IsFalse();
    }

    [Test]
    public async Task El_despacho_reconoce_solo_los_dos_subcomandos()
    {
        await Assert.That(IdpCommandHost.IsCommand(["idp-migrate"])).IsTrue();
        await Assert.That(IdpCommandHost.IsCommand(["idp-admin", "mfa-reset", "x"])).IsTrue();
        await Assert.That(IdpCommandHost.IsCommand([])).IsFalse();
        await Assert.That(IdpCommandHost.IsCommand(["--urls", "http://*:8080"])).IsFalse();
        await Assert.That(IdpCommandHost.IsCommand(["x", "idp-migrate"])).IsFalse();
    }

    /// <summary>Ejecuta el ejecutable de la API como lo hace <c>docker compose run --rm api …</c>, sin levantar el servidor web.</summary>
    private static async Task<(int Code, string Output)> RunExecutableAsync(CommandEnv env, params string[] args)
    {
        var dll = Path.Combine(AppContext.BaseDirectory, "SomosCotorra.Api.dll");
        var info = new System.Diagnostics.ProcessStartInfo("dotnet") { RedirectStandardOutput = true, RedirectStandardError = true };
        info.ArgumentList.Add(dll);
        foreach (var arg in args) info.ArgumentList.Add(arg);
        info.Environment["ConnectionStrings__Default"] = env.Factory.Settings["ConnectionStrings:Default"];
        info.Environment["IdpAdmin__BaseUrl"] = "http://keycloak.test/idp";
        info.Environment["IdpAdmin__ClientId"] = "cotorra-admin";
        info.Environment["IdpAdmin__ClientSecret"] = env.ClientSecret;
        info.Environment["ASPNETCORE_URLS"] = "http://127.0.0.1:1"; // si por error arrancara el servidor, fallaría de forma visible
        using var process = System.Diagnostics.Process.Start(info)!;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var output = await process.StandardOutput.ReadToEndAsync(timeout.Token);
        await process.WaitForExitAsync(timeout.Token);
        return (process.ExitCode, output);
    }

    [Test]
    public async Task El_ejecutable_despacha_los_subcomandos_antes_de_levantar_el_servidor_y_devuelve_su_codigo_de_salida()
    {
        await using var env = await CommandEnv.CreateAsync();
        var session = await env.Factory.CreateUserAsync();
        var stamp = await env.StampOfAsync(session.UserId);

        var (refused, refusedOutput) = await RunExecutableAsync(env, "idp-admin", "revoke-all-sessions");
        await Assert.That(refused).IsEqualTo(IdpCommandHost.Usage);
        await Assert.That(refusedOutput).Contains("--yes");
        await Assert.That(await env.StampOfAsync(session.UserId)).IsEqualTo(stamp);

        var (done, doneOutput) = await RunExecutableAsync(env, "idp-admin", "revoke-all-sessions", "--yes");
        await Assert.That(done).IsEqualTo(0);
        await Assert.That(doneOutput).Contains("1 usuarios");
        await Assert.That(await env.StampOfAsync(session.UserId)).IsNotEqualTo(stamp);
        await Assert.That(await RefreshWorksAsync(env, session)).IsFalse();

        var (usage, usageOutput) = await RunExecutableAsync(env, "idp-migrate", "--nada");
        await Assert.That(usage).IsEqualTo(IdpCommandHost.Usage);
        await Assert.That(usageOutput).Contains("Uso:");
    }
}
