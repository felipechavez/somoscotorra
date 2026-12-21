using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using SomosCotorra.Api.Auth.Idp;
using SomosCotorra.Api.Tests.Support;

namespace SomosCotorra.Api.Tests;

/// <summary>
/// <c>idp-admin local-password-reset</c> (T-72, decisión 21): red de seguridad de la vuelta atrás a <c>local</c>. La contraseña
/// se lee de la entrada estándar; se comprueba contra la API real (login, refresh y token) y contra el ejecutable real.
/// </summary>
[NotInParallel(nameof(IdpLocalPasswordResetTests))]
[ParallelGroup(Tandas.T3)]
public class IdpLocalPasswordResetTests
{
    private const string Cmd = IdpAdminCommand.Name;
    private const string Sub = "local-password-reset";
    private const string NewPass = "Nueva-Clave-Local-42!";
    private const string OldPass = ApiFactory.TestPass;

    private static async Task<HttpStatusCode> LoginAsync(CommandEnv env, string email, string password) =>
        (await env.Factory.CreateAnonymous().PostAsJsonAsync("/api/auth/login", new { email, password })).StatusCode;

    private static async Task<bool> RefreshWorksAsync(CommandEnv env, Session session) =>
        (await Session.RefreshWith(env.Factory.CreateAnonymous(), session.RefreshCookie)).StatusCode == HttpStatusCode.OK;

    private static async Task<bool> TokenWorksAsync(Session session) =>
        (await session.Http.GetAsync("/api/me")).StatusCode == HttpStatusCode.OK;

    // ---- 1. camino exitoso ----------------------------------------------------------------------------------------------

    [Test]
    [Arguments("local")]
    [Arguments("dual")]
    public async Task Restablece_la_contrasena_entra_con_la_nueva_y_no_con_la_vieja_y_cierra_las_sesiones(string mode)
    {
        await using var env = await CommandEnv.CreateAsync();
        var session = await env.Factory.CreateUserAsync();
        await Assert.That(await RefreshWorksAsync(env, session)).IsTrue();
        await Assert.That(await TokenWorksAsync(session)).IsTrue();
        var stamp = await env.StampOfAsync(session.UserId);
        env.Stdin = NewPass + "\n";

        var (code, output) = await env.RunAsync(mode, Cmd, Sub, session.UserId.ToString());

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains(session.UserId.ToString());
        await Assert.That(await LoginAsync(env, session.Email, NewPass)).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await LoginAsync(env, session.Email, OldPass)).IsEqualTo(HttpStatusCode.Unauthorized);
        await Assert.That(await env.StampOfAsync(session.UserId)).IsNotEqualTo(stamp);
        await Assert.That(await RefreshWorksAsync(env, session)).IsFalse();
        await Assert.That(await TokenWorksAsync(session)).IsFalse();
        await Assert.That(env.Idp.Calls.Count).IsEqualTo(0); // no toca Keycloak
    }

    [Test]
    public async Task Quita_el_bloqueo_por_intentos_y_no_toca_a_otros_usuarios()
    {
        await using var env = await CommandEnv.CreateAsync();
        var target = await env.Factory.CreateUserAsync();
        var bystander = await env.Factory.CreateUserAsync();
        await env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == target.UserId).ExecuteUpdateAsync(s => s
            .SetProperty(u => u.AccessFailedCount, 5).SetProperty(u => u.LockoutEnd, DateTimeOffset.UtcNow.AddHours(1))));
        await Assert.That(await LoginAsync(env, target.Email, OldPass)).IsEqualTo(HttpStatusCode.Unauthorized);
        env.Stdin = NewPass;

        var (code, _) = await env.RunAsync("local", Cmd, Sub, target.UserId.ToString());

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(await LoginAsync(env, target.Email, NewPass)).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await LoginAsync(env, bystander.Email, OldPass)).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await TokenWorksAsync(bystander)).IsTrue();
    }

    [Test]
    public async Task Con_terminal_interactiva_pide_la_contrasena_dos_veces()
    {
        await using var env = await CommandEnv.CreateAsync();
        var session = await env.Factory.CreateUserAsync();
        env.Interactive = true;
        env.Stdin = $"{NewPass}\n{NewPass}\n";

        var (code, output) = await env.RunAsync("local", Cmd, Sub, session.UserId.ToString());

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("Repite la contraseña");
        await Assert.That(output.Contains(NewPass)).IsFalse();
        await Assert.That(await LoginAsync(env, session.Email, NewPass)).IsEqualTo(HttpStatusCode.OK);
    }

    // ---- 2. validaciones ------------------------------------------------------------------------------------------------

    [Test]
    public async Task La_tabla_compartida_de_contrasenas_da_el_mismo_resultado_que_el_registro()
    {
        await using var env = await CommandEnv.CreateAsync();
        var session = await env.Factory.CreateUserAsync();
        var vectors = PasswordPolicyTests.Vectors().Select(f => f()).ToList();
        await Assert.That(vectors.Count).IsGreaterThan(0);

        foreach (var vector in vectors)
        {
            env.Stdin = vector.Value + "\n";
            var (code, output) = await env.RunAsync("local", Cmd, Sub, session.UserId.ToString());
            await Assert.That(code).IsEqualTo(vector.Valid ? 0 : IdpCommandHost.Usage).Because(vector.Case);
            if (!vector.Valid && vector.Value.Length > 0) await Assert.That(output.Contains(vector.Value)).IsFalse();
        }
    }

    [Test]
    public async Task Una_contrasena_que_no_cumple_la_politica_sale_con_64_sin_cambiar_nada_ni_mostrarla()
    {
        await using var env = await CommandEnv.CreateAsync();
        var session = await env.Factory.CreateUserAsync();
        var stamp = await env.StampOfAsync(session.UserId);

        foreach (var weak in new[] { "corta-1A!", "sin-mayuscula-1!", "SIN-MINUSCULA-1!", "SinNumero-Aqui!", "SinSimbolo123Ab", "", "   " })
        {
            env.Stdin = weak + "\n";
            var (code, output) = await env.RunAsync("local", Cmd, Sub, session.UserId.ToString());
            await Assert.That(code).IsEqualTo(IdpCommandHost.Usage);
            await Assert.That(output).Contains("No se ha cambiado nada");
            if (weak.Trim().Length > 0) await Assert.That(output.Contains(weak)).IsFalse();
        }

        await Assert.That(await LoginAsync(env, session.Email, OldPass)).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await env.StampOfAsync(session.UserId)).IsEqualTo(stamp);
    }

    [Test]
    public async Task La_longitud_maxima_es_128()
    {
        await using var env = await CommandEnv.CreateAsync();
        var session = await env.Factory.CreateUserAsync();
        var at128 = "Aa1!" + new string('x', 124);
        var at129 = at128 + "x";

        env.Stdin = at129;
        var (tooLong, longOutput) = await env.RunAsync("local", Cmd, Sub, session.UserId.ToString());
        await Assert.That(tooLong).IsEqualTo(IdpCommandHost.Usage);
        await Assert.That(longOutput.Contains(at129)).IsFalse();
        await Assert.That(await LoginAsync(env, session.Email, OldPass)).IsEqualTo(HttpStatusCode.OK);

        env.Stdin = at128;
        var (ok, _) = await env.RunAsync("local", Cmd, Sub, session.UserId.ToString());
        await Assert.That(ok).IsEqualTo(0);
        await Assert.That(await LoginAsync(env, session.Email, at128)).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Si_las_dos_contrasenas_interactivas_no_coinciden_sale_con_64_sin_cambiar_nada()
    {
        await using var env = await CommandEnv.CreateAsync();
        var session = await env.Factory.CreateUserAsync();
        env.Interactive = true;
        env.Stdin = $"{NewPass}\n{NewPass}x\n";

        var (code, output) = await env.RunAsync("local", Cmd, Sub, session.UserId.ToString());

        await Assert.That(code).IsEqualTo(IdpCommandHost.Usage);
        await Assert.That(output).Contains("no coinciden");
        await Assert.That(output.Contains(NewPass)).IsFalse();
        await Assert.That(await LoginAsync(env, session.Email, OldPass)).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Sin_contrasena_en_la_entrada_estandar_sale_con_64()
    {
        await using var env = await CommandEnv.CreateAsync();
        var session = await env.Factory.CreateUserAsync();
        foreach (var interactive in new[] { false, true })
        {
            env.Interactive = interactive;
            env.Stdin = null;
            var (code, _) = await env.RunAsync("local", Cmd, Sub, session.UserId.ToString());
            await Assert.That(code).IsEqualTo(IdpCommandHost.Usage);
        }
        await Assert.That(await LoginAsync(env, session.Email, OldPass)).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Un_id_no_guid_o_argumentos_de_mas_dan_uso_64_y_la_contrasena_no_se_acepta_por_argumento()
    {
        await using var env = await CommandEnv.CreateAsync();
        var session = await env.Factory.CreateUserAsync();
        env.Stdin = NewPass;
        foreach (var args in new[]
                 {
                     new[] { Sub }, [Sub, "no-es-un-guid"], [Sub, session.UserId.ToString(), NewPass],
                     [Sub, session.UserId.ToString(), "--password", NewPass], [Sub, NewPass],
                 })
        {
            var (code, output) = await env.RunAsync("local", [Cmd, .. args]);
            await Assert.That(code).IsEqualTo(IdpCommandHost.Usage);
            await Assert.That(output).Contains("Uso:");
            await Assert.That(output.Contains(NewPass)).IsFalse();
        }
        await Assert.That(await LoginAsync(env, session.Email, OldPass)).IsEqualTo(HttpStatusCode.OK);
    }

    // ---- 3. límites -----------------------------------------------------------------------------------------------------

    [Test]
    public async Task Solo_se_recorta_el_salto_de_linea_final()
    {
        await using var env = await CommandEnv.CreateAsync();
        var session = await env.Factory.CreateUserAsync();
        var withSpaces = " Con-Espacios-9! ";

        env.Stdin = withSpaces + "\r\n";
        await Assert.That((await env.RunAsync("local", Cmd, Sub, session.UserId.ToString())).Code).IsEqualTo(0);
        await Assert.That(await LoginAsync(env, session.Email, withSpaces)).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await LoginAsync(env, session.Email, withSpaces.Trim())).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    [Test]
    public async Task Es_idempotente_y_acepta_contrasenas_con_caracteres_no_ascii()
    {
        await using var env = await CommandEnv.CreateAsync();
        var session = await env.Factory.CreateUserAsync();
        var unicode = "Contraseña-Ñandú-7€";
        env.Stdin = unicode + "\n";

        var first = await env.RunAsync("local", Cmd, Sub, session.UserId.ToString());
        var second = await env.RunAsync("local", Cmd, Sub, session.UserId.ToString());

        await Assert.That(first.Code).IsEqualTo(0);
        await Assert.That(second.Code).IsEqualTo(0);
        await Assert.That(await LoginAsync(env, session.Email, unicode)).IsEqualTo(HttpStatusCode.OK);
    }

    // ---- 4. errores -----------------------------------------------------------------------------------------------------

    [Test]
    public async Task Con_la_base_caida_sale_con_2_sin_mensaje_de_excepcion_ni_contrasena()
    {
        await using var env = await CommandEnv.CreateAsync();
        env.Stdin = NewPass;

        var (code, output) = await env.RunAsync("local",
            b => b.Configuration.AddInMemoryCollection(new Dictionary<string, string?> { ["ConnectionStrings:Default"] = "Host=127.0.0.1;Port=1;Database=baseinexistente;Username=u;Timeout=2" }),
            Cmd, Sub, Guid.NewGuid().ToString());

        await Assert.That(code).IsEqualTo(IdpCommandHost.Failure);
        await Assert.That(output).Contains("Error inesperado");
        await Assert.That(output.Contains("baseinexistente")).IsFalse();
        await Assert.That(output.Contains("127.0.0.1")).IsFalse();
        await Assert.That(output.Contains(NewPass)).IsFalse();
        await Assert.That(env.Logs.Any(l => l.Contains(NewPass) || l.Contains("baseinexistente"))).IsFalse();
    }

    // ---- 5. negativos ---------------------------------------------------------------------------------------------------

    [Test]
    public async Task Un_usuario_inexistente_o_borrado_sale_con_1_sin_cambiar_nada()
    {
        await using var env = await CommandEnv.CreateAsync();
        var deleted = await env.AddUserAsync(deleted: true);
        var hash = await env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == deleted.Id).Select(u => u.PasswordHash).SingleAsync());
        env.Stdin = NewPass;

        foreach (var id in new[] { Guid.NewGuid(), deleted.Id })
        {
            var (code, output) = await env.RunAsync("local", Cmd, Sub, id.ToString());
            await Assert.That(code).IsEqualTo(IdpCommandHost.Attention);
            await Assert.That(output.Contains(NewPass)).IsFalse();
        }
        await Assert.That(await env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == deleted.Id).Select(u => u.PasswordHash).SingleAsync()))
            .IsEqualTo(hash);
    }

    [Test]
    public async Task Un_usuario_dado_de_baja_en_keycloak_sigue_deshabilitado_y_la_salida_lo_avisa()
    {
        await using var env = await CommandEnv.CreateAsync();
        var session = await env.Factory.CreateUserAsync();
        await env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == session.UserId)
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.IdpDisabledAt, DateTimeOffset.UtcNow)));
        env.Stdin = NewPass;

        var (code, output) = await env.RunAsync("local", Cmd, Sub, session.UserId.ToString());

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("baja decidida en Keycloak");
        await Assert.That(await env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == session.UserId).Select(u => u.IdpDisabledAt).SingleAsync()))
            .IsNotNull();
        await Assert.That(await LoginAsync(env, session.Email, NewPass)).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    // ---- 6. interacción y seguridad -------------------------------------------------------------------------------------

    [Test]
    public async Task La_contrasena_no_aparece_en_la_salida_ni_en_los_logs_ni_el_correo()
    {
        await using var env = await CommandEnv.CreateAsync();
        var session = await env.Factory.CreateUserAsync();
        env.Stdin = NewPass;

        var (code, output) = await env.RunAsync("local", Cmd, Sub, session.UserId.ToString());

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output.Contains(NewPass)).IsFalse();
        await Assert.That(output.Contains(session.Email)).IsFalse();
        await Assert.That(env.Logs.Any(l => l.Contains(NewPass) || l.Contains(session.Email))).IsFalse();
        var hash = await env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == session.UserId).Select(u => u.PasswordHash).SingleAsync());
        await Assert.That(output.Contains(hash!)).IsFalse();
    }

    [Test]
    public async Task El_ejecutable_real_lee_la_contrasena_de_la_entrada_estandar()
    {
        await using var env = await CommandEnv.CreateAsync();
        var session = await env.Factory.CreateUserAsync();

        var (code, output) = await RunExecutableAsync(env, NewPass + "\n", Cmd, Sub, session.UserId.ToString());
        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output.Contains(NewPass)).IsFalse();
        await Assert.That(await LoginAsync(env, session.Email, NewPass)).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await LoginAsync(env, session.Email, OldPass)).IsEqualTo(HttpStatusCode.Unauthorized);

        // Política incumplida: 64 y la contraseña no se repite.
        var (weakCode, weakOutput) = await RunExecutableAsync(env, "corta\n", Cmd, Sub, session.UserId.ToString());
        await Assert.That(weakCode).IsEqualTo(IdpCommandHost.Usage);
        await Assert.That(weakOutput.Contains("corta")).IsFalse();

        // Sin nada por la entrada estándar: 64, no se queda esperando.
        var (emptyCode, _) = await RunExecutableAsync(env, "", Cmd, Sub, session.UserId.ToString());
        await Assert.That(emptyCode).IsEqualTo(IdpCommandHost.Usage);
        await Assert.That(await LoginAsync(env, session.Email, NewPass)).IsEqualTo(HttpStatusCode.OK);
    }

    private static async Task<(int Code, string Output)> RunExecutableAsync(CommandEnv env, string stdin, params string[] args)
    {
        var dll = Path.Combine(AppContext.BaseDirectory, "SomosCotorra.Api.dll");
        var info = new System.Diagnostics.ProcessStartInfo("dotnet")
        {
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
        };
        info.ArgumentList.Add(dll);
        foreach (var arg in args) info.ArgumentList.Add(arg);
        info.Environment["ConnectionStrings__Default"] = env.Factory.Settings["ConnectionStrings:Default"];
        info.Environment["ASPNETCORE_URLS"] = "http://127.0.0.1:1";
        using var process = System.Diagnostics.Process.Start(info)!;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        await process.StandardInput.WriteAsync(stdin.AsMemory(), timeout.Token);
        process.StandardInput.Close();
        var stdout = process.StandardOutput.ReadToEndAsync(timeout.Token);
        var stderr = process.StandardError.ReadToEndAsync(timeout.Token);
        await process.WaitForExitAsync(timeout.Token);
        return (process.ExitCode, await stdout + await stderr);
    }
}
