using System.Security.Cryptography;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using SomosCotorra.Api.Auth;
using SomosCotorra.Api.Auth.Idp;
using SomosCotorra.Api.Tests.Support;

namespace SomosCotorra.Api.Tests;

/// <summary>
/// <c>idp-migrate</c> (RF-16, T-30): migración idempotente, <c>--dry-run</c>, <c>--sync</c>, <c>--verify</c>,
/// <c>--registration</c> y <c>--report-local-gaps</c>, contra la base real y el doble de la Admin API. La comprobación contra
/// Keycloak 26.8.2 real está en <see cref="KeycloakRealTests"/>.
/// </summary>
[NotInParallel(nameof(IdpMigrationCommandTests))]
[ParallelGroup(Tandas.T2)]
public class IdpMigrationCommandTests
{
    private const string Cmd = IdpMigrationCommand.Name;

    private static string[] Args(params string[] a) => [Cmd, .. a];

    private static async Task AssertNoPersonalData(CommandEnv env, string output, params User[] users)
    {
        foreach (var user in users)
        {
            await Assert.That(output.Contains(user.Email!)).IsFalse();
            await Assert.That(env.Logs.Any(l => l.Contains(user.Email!))).IsFalse();
        }
        await Assert.That(output.Contains(env.ClientSecret)).IsFalse();
        await Assert.That(env.Logs.Any(l => l.Contains(env.ClientSecret))).IsFalse();
        await Assert.That(output.Contains("AQAAAA")).IsFalse(); // prefijo base64 de un hash v3
    }

    // ---- 1. Camino exitoso -----------------------------------------------------------------------------------------------

    [Test]
    public async Task Migra_crea_el_usuario_con_su_hash_importado_y_el_vinculo_y_la_salida_solo_lleva_totales_e_ids()
    {
        await using var env = await CommandEnv.CreateAsync();
        var a = await env.AddUserAsync(displayName: "Ana");
        var b = await env.AddUserAsync(displayName: "Beto");

        var (code, output) = await env.RunAsync("dual", Args());

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("Creados: 2");
        await Assert.That(env.Idp.Count("CreateMigratedUser", a.Id.ToString())).IsEqualTo(1);
        var link = (await env.LinksOfAsync(a.Id)).Single();
        await Assert.That(env.Idp.Users[link].DisplayName).IsEqualTo("Ana");
        await Assert.That(env.Idp.ImportedPasswords[link].CredentialData).Contains("pbkdf2-sha512");
        await Assert.That((await env.LinksOfAsync(b.Id)).Count).IsEqualTo(1);
        await AssertNoPersonalData(env, output, a, b);
    }

    [Test]
    public async Task La_segunda_ejecucion_no_crea_nada_y_no_cambia_ningun_vinculo()
    {
        await using var env = await CommandEnv.CreateAsync();
        var a = await env.AddUserAsync();
        await env.RunAsync("dual", Args());
        var before = (await env.LinksOfAsync(a.Id)).Single();

        var (code, output) = await env.RunAsync("dual", Args());

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("Creados: 0");
        await Assert.That(output).Contains("Ya vinculados: 1");
        await Assert.That(env.Idp.Count("CreateMigratedUser")).IsEqualTo(1);
        await Assert.That((await env.LinksOfAsync(a.Id)).Single()).IsEqualTo(before);
        await Assert.That(await env.LinkCountAsync()).IsEqualTo(1);
    }

    [Test]
    public async Task Un_usuario_que_ya_existe_en_keycloak_con_su_id_interno_solo_se_vincula()
    {
        await using var env = await CommandEnv.CreateAsync();
        var a = await env.AddUserAsync();
        var sub = Guid.NewGuid().ToString();
        env.Idp.Users[sub] = new IdpUser(sub, "otro@example.com", "Ana", true);
        env.Idp.ByLocalId[a.Id.ToString()] = sub;

        var (code, output) = await env.RunAsync("dual", Args());

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("(ya existían en Keycloak): 1");
        await Assert.That(env.Idp.Count("CreateMigratedUser")).IsEqualTo(0);
        await Assert.That((await env.LinksOfAsync(a.Id)).Single()).IsEqualTo(sub);
    }

    [Test]
    public async Task Funciona_igual_en_modo_local()
    {
        await using var env = await CommandEnv.CreateAsync();
        await env.AddUserAsync();
        var (code, _) = await env.RunAsync("local", Args());
        await Assert.That(code).IsEqualTo(0);
        await Assert.That(await env.LinkCountAsync()).IsEqualTo(1);
    }

    // ---- 2. Validaciones y reglas de negocio ------------------------------------------------------------------------------

    [Test]
    public async Task Los_usuarios_borrados_no_se_migran()
    {
        await using var env = await CommandEnv.CreateAsync();
        var alive = await env.AddUserAsync();
        var deleted = await env.AddUserAsync(deleted: true);

        var (code, output) = await env.RunAsync("dual", Args());

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("Usuarios activos: 1");
        await Assert.That(env.Idp.Count("CreateMigratedUser", deleted.Id.ToString())).IsEqualTo(0);
        await Assert.That((await env.LinksOfAsync(deleted.Id)).Count).IsEqualTo(0);
        await Assert.That((await env.LinksOfAsync(alive.Id)).Count).IsEqualTo(1);
    }

    [Test]
    public async Task Un_hash_inutilizable_pasa_a_requiere_alternativa_con_su_motivo_y_el_codigo_de_salida_no_es_cero()
    {
        await using var env = await CommandEnv.CreateAsync();
        var v2 = await env.AddUserAsync(rawHash: Convert.ToBase64String(new byte[49]));
        var none = await env.AddUserAsync(noHash: true);
        var corrupt = await env.AddUserAsync(rawHash: "no-es-base64!!");
        var ok = await env.AddUserAsync();

        var (code, output) = await env.RunAsync("dual", Args());

        await Assert.That(code).IsEqualTo(1);
        await Assert.That(output).Contains("Requieren alternativa: 3");
        await Assert.That(output).Contains($"{v2.Id}: formato-v2");
        await Assert.That(output).Contains($"{none.Id}: sin-hash");
        await Assert.That(output).Contains($"{corrupt.Id}: base64-invalido");
        await Assert.That((await env.LinksOfAsync(v2.Id)).Count).IsEqualTo(0);
        await Assert.That((await env.LinksOfAsync(ok.Id)).Count).IsEqualTo(1);
    }

    [Test]
    public async Task Un_correo_que_Keycloak_rechazaria_es_requiere_alternativa_antes_de_escribir_nada()
    {
        await using var env = await CommandEnv.CreateAsync();
        var bad = await env.AddUserAsync(email: new string('a', 65) + "@example.com");

        var (code, output) = await env.RunAsync("dual", Args("--dry-run"));

        await Assert.That(code).IsEqualTo(1);
        await Assert.That(output).Contains($"{bad.Id}: correo-rechazado");
        await Assert.That(env.Idp.Count("CreateMigratedUser")).IsEqualTo(0);
        await AssertNoPersonalData(env, output, bad);
    }

    [Test]
    public async Task Alguien_con_ese_correo_sin_el_atributo_es_un_conflicto_y_nunca_se_vincula()
    {
        await using var env = await CommandEnv.CreateAsync();
        var a = await env.AddUserAsync();
        var stranger = Guid.NewGuid().ToString();
        env.Idp.Users[stranger] = new IdpUser(stranger, a.Email, "Otra persona", true);
        env.Idp.ByEmail[a.Email!.ToLowerInvariant()] = stranger;

        var (code, output) = await env.RunAsync("dual", Args());

        await Assert.That(code).IsEqualTo(1);
        await Assert.That(output).Contains("Conflictos: 1");
        await Assert.That(output).Contains(a.Id.ToString());
        await Assert.That((await env.LinksOfAsync(a.Id)).Count).IsEqualTo(0);
        await Assert.That(env.Idp.Count("CreateMigratedUser")).IsEqualTo(0);
        await AssertNoPersonalData(env, output, a);
    }

    [Test]
    public async Task Un_usuario_de_keycloak_ya_vinculado_a_otra_cuenta_local_es_un_conflicto()
    {
        await using var env = await CommandEnv.CreateAsync();
        var a = await env.AddUserAsync();
        var other = await env.AddUserAsync();
        var sub = Guid.NewGuid().ToString();
        env.Idp.Users[sub] = new IdpUser(sub, "x@example.com", "X", true);
        env.Idp.ByLocalId[a.Id.ToString()] = sub;
        await env.LinkAsync(other.Id, sub);

        var (code, output) = await env.RunAsync("dual", Args());

        await Assert.That(code).IsEqualTo(1);
        await Assert.That(output).Contains($"  {a.Id}");
        await Assert.That((await env.LinksOfAsync(a.Id)).Count).IsEqualTo(0);
    }

    [Test]
    public async Task Los_argumentos_incorrectos_dan_uso_64_y_no_tocan_nada()
    {
        await using var env = await CommandEnv.CreateAsync();
        await env.AddUserAsync();
        foreach (var args in new[]
        {
            new[] { "--nada" }, new[] { "--registration" }, new[] { "--registration", "quiza" }, new[] { "--verify", "--sync" },
            new[] { "--verify", "--report-local-gaps" }, new[] { "--verify", "--dry-run" }, new[] { "--since", "2026-01-01" },
            new[] { "--report-local-gaps", "--since", "ayer" }, new[] { "--registration", "off", "--sync" },
        })
        {
            var (code, output) = await env.RunAsync("dual", Args(args));
            await Assert.That(code).IsEqualTo(IdpCommandHost.Usage);
            await Assert.That(output).Contains("Uso:");
        }
        await Assert.That(env.Idp.Calls.Count).IsEqualTo(0);
        await Assert.That(await env.LinkCountAsync()).IsEqualTo(0);
    }

    [Test]
    public async Task Sin_configuracion_de_la_cuenta_de_servicio_nombra_las_claves_que_faltan_y_no_hace_nada()
    {
        await using var env = await CommandEnv.CreateAsync();
        await env.AddUserAsync();
        env.IdpSettings["IdpAdmin:BaseUrl"] = "";
        env.IdpSettings["IdpAdmin:ClientId"] = "";

        var (code, output) = await env.RunAsync("dual", Args());

        await Assert.That(code).IsEqualTo(IdpCommandHost.Failure);
        await Assert.That(output).Contains("IdpAdmin:BaseUrl");
        await Assert.That(output).Contains("IdpAdmin:ClientId");
        await Assert.That(output.Contains(env.ClientSecret)).IsFalse();
        await Assert.That(env.Idp.Calls.Count).IsEqualTo(0);
    }

    // ---- 3. Casos límite ---------------------------------------------------------------------------------------------------

    [Test]
    public async Task Sin_usuarios_la_migracion_termina_bien()
    {
        await using var env = await CommandEnv.CreateAsync();
        var (code, output) = await env.RunAsync("dual", Args());
        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("Usuarios activos: 0");
    }

    [Test]
    public async Task Mas_usuarios_que_un_lote_se_migran_todos()
    {
        await using var env = await CommandEnv.CreateAsync();
        var hash = new Microsoft.AspNetCore.Identity.PasswordHasher<User>().HashPassword(new User(), ApiFactory.TestPass);
        await env.Factory.WithDbAsync(async db =>
        {
            for (var i = 0; i < 450; i++)
            {
                var email = CommandEnv.NewEmail();
                db.Users.Add(new User
                {
                    Id = Guid.NewGuid(), UserName = email, NormalizedUserName = email.ToUpperInvariant(), Email = email,
                    NormalizedEmail = email.ToUpperInvariant(), DisplayName = "U", CreatedAt = DateTimeOffset.UtcNow,
                    PasswordHash = hash, SecurityStamp = Guid.NewGuid().ToString("N"),
                });
            }
            await db.SaveChangesAsync();
        });

        var (code, output) = await env.RunAsync("dual", Args());

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("Creados: 450");
        await Assert.That(await env.LinkCountAsync()).IsEqualTo(450);
    }

    [Test]
    public async Task Un_correo_con_mayusculas_se_envia_y_se_busca_sin_alterar_el_vinculo()
    {
        await using var env = await CommandEnv.CreateAsync();
        var a = await env.AddUserAsync(email: $"Mixto.{Guid.NewGuid():N}@Example.COM");

        var (code, _) = await env.RunAsync("dual", Args());

        await Assert.That(code).IsEqualTo(0);
        await Assert.That((await env.LinksOfAsync(a.Id)).Count).IsEqualTo(1);
    }

    // ---- 4. Errores y excepciones ------------------------------------------------------------------------------------------

    [Test]
    public async Task Si_keycloak_no_responde_se_aborta_tras_varios_fallos_seguidos_sin_vincular_nada_y_sale_con_2()
    {
        await using var env = await CommandEnv.CreateAsync();
        var users = new List<User>();
        for (var i = 0; i < 8; i++) users.Add(await env.AddUserAsync());
        env.Idp.FailWith = new IdpAdminException("No se pudo contactar con Keycloak.");

        var (code, output) = await env.RunAsync("dual", Args());

        await Assert.That(code).IsEqualTo(IdpCommandHost.Failure);
        await Assert.That(output).Contains("Abortado");
        await Assert.That(output).Contains("Fallos: 5");
        await Assert.That(await env.LinkCountAsync()).IsEqualTo(0);
        await Assert.That(env.Idp.Count("FindByAttribute")).IsEqualTo(5);
    }

    [Test]
    public async Task Un_fallo_suelto_no_impide_migrar_a_los_demas_y_se_reintenta_en_la_siguiente_ejecucion()
    {
        await using var env = await CommandEnv.CreateAsync();
        var a = await env.AddUserAsync();
        var b = await env.AddUserAsync();
        env.Idp.FailOpOnce["CreateMigratedUser"] = (1, new IdpAdminException("Keycloak no respondió a tiempo."));
        var (code, output) = await env.RunAsync("dual", Args());

        await Assert.That(code).IsEqualTo(IdpCommandHost.Failure);
        await Assert.That(output).Contains("Fallos: 1");
        var (code2, output2) = await env.RunAsync("dual", Args());
        await Assert.That(code2).IsEqualTo(0);
        await Assert.That(output2).Contains("Creados: 1");
        await Assert.That((await env.LinksOfAsync(a.Id)).Count).IsEqualTo(1);
        await Assert.That((await env.LinksOfAsync(b.Id)).Count).IsEqualTo(1);
    }

    [Test]
    public async Task Si_keycloak_responde_400_al_crear_es_correo_rechazado_y_si_responde_409_es_un_conflicto()
    {
        await using var env = await CommandEnv.CreateAsync();
        var rejected = await env.AddUserAsync();
        env.Idp.RejectedEmails[rejected.Email!.ToLowerInvariant()] = 0;

        var (code, output) = await env.RunAsync("dual", Args());
        await Assert.That(code).IsEqualTo(1);
        await Assert.That(output).Contains($"{rejected.Id}: correo-rechazado");
        await Assert.That((await env.LinksOfAsync(rejected.Id)).Count).IsEqualTo(0);

        env.Idp.RejectedEmails.Clear();
        env.Idp.FailOps["CreateMigratedUser"] = new IdpAdminException("Keycloak respondió 409.", status: 409);
        var (code2, output2) = await env.RunAsync("dual", Args());
        await Assert.That(code2).IsEqualTo(1);
        await Assert.That(output2).Contains("Conflictos: 1");
    }

    [Test]
    public async Task Un_fallo_inesperado_de_la_base_de_datos_no_imprime_el_mensaje_de_la_excepcion()
    {
        await using var env = await CommandEnv.CreateAsync();
        var secret = Convert.ToHexString(RandomNumberGenerator.GetBytes(8));
        var output = new StringWriter();

        var code = await IdpCommandHost.RunAsync(Args(), output, b =>
        {
            b.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["ConnectionStrings:Default"] = $"Host=127.0.0.1;Port=1;Database=x;Username=u;Password={secret};Timeout=1",
                ["IdpAdmin:BaseUrl"] = "http://keycloak.test/idp", ["IdpAdmin:ClientId"] = "c", ["IdpAdmin:ClientSecret"] = secret,
            });
        });

        await Assert.That(code).IsEqualTo(IdpCommandHost.Failure);
        await Assert.That(output.ToString().Contains(secret)).IsFalse();
        await Assert.That(output.ToString()).Contains("Error inesperado");
    }

    [Test]
    public async Task Un_400_de_keycloak_que_no_es_del_correo_es_creacion_rechazada_y_el_del_correo_es_correo_rechazado()
    {
        await using var env = await CommandEnv.CreateAsync();
        var a = await env.AddUserAsync();
        env.Idp.FailOpOnce["CreateMigratedUser"] = (1, new IdpAdminException("Keycloak respondió 400.", status: 400, reason: "error-user-attribute-required"));

        var (code, output) = await env.RunAsync("dual", Args());

        await Assert.That(code).IsEqualTo(1);
        await Assert.That(output).Contains($"{a.Id}: creacion-rechazada");
        await Assert.That(output.Contains("correo-rechazado")).IsFalse();
        await Assert.That((await env.LinksOfAsync(a.Id)).Count).IsEqualTo(0);

        await using var env2 = await CommandEnv.CreateAsync();
        var b = await env2.AddUserAsync();
        env2.Idp.FailOpOnce["CreateMigratedUser"] = (1, new IdpAdminException("Keycloak respondió 400.", status: 400, field: "email", reason: "error-invalid-email"));
        var (_, output2) = await env2.RunAsync("dual", Args());
        await Assert.That(output2).Contains($"{b.Id}: correo-rechazado");
    }

    [Test]
    public async Task Si_falla_la_base_al_vincular_sale_con_2_con_los_totales_y_los_ids_creados_sin_vincular_y_reejecutar_los_vincula()
    {
        await using var env = await CommandEnv.CreateAsync();
        var first = await env.AddUserAsync();
        var second = await env.AddUserAsync();
        var fault = new LinkFault { Armed = true };

        var (code, output) = await env.RunAsync("dual", b => b.Services.AddDbContext<SomosCotorra.Api.Data.SomosCotorraDbContext>(
            o => o.AddInterceptors(fault)), Cmd);

        await Assert.That(code).IsEqualTo(IdpCommandHost.Failure);
        await Assert.That(output).Contains("Abortado: falló la base de datos (DbUpdateException)");
        await Assert.That(output).Contains("Creados: 0");
        await Assert.That(output).Contains("Creados en Keycloak sin vincular");
        var unlinked = env.Idp.ByLocalId.ToDictionary(kv => kv.Key, kv => kv.Value);
        await Assert.That(unlinked.Count).IsEqualTo(1);
        var (localId, sub) = unlinked.Single();
        await Assert.That(output).Contains($"{localId}: {sub}");
        await Assert.That(output.Contains("fallo simulado")).IsFalse();
        await Assert.That(env.Logs.Any(l => l.Contains("fallo simulado"))).IsFalse();
        await AssertNoPersonalData(env, output, first, second);
        await Assert.That(await env.LinkCountAsync()).IsEqualTo(0);

        // Reejecutar los vincula (los encuentra por cotorra_user_id) y migra al otro.
        var (again, againOutput) = await env.RunAsync("dual", Args());
        await Assert.That(again).IsEqualTo(0);
        await Assert.That(againOutput).Contains("(ya existían en Keycloak): 1");
        await Assert.That(againOutput).Contains("Creados: 1");
        await Assert.That(await env.LinkCountAsync()).IsEqualTo(2);
        await Assert.That(env.Idp.Count("CreateMigratedUser")).IsEqualTo(2);
    }

    [Test]
    public async Task Todo_lo_que_recibe_keycloak_al_crear_y_sincronizar_es_reanalizable_con_las_reglas_de_IdentityV3Hash()
    {
        await using var env = await CommandEnv.CreateAsync();
        var users = new List<User>();
        for (var i = 0; i < 3; i++) users.Add(await env.AddUserAsync());
        await env.RunAsync("dual", Args());
        await env.RunAsync("dual", Args("--sync"));

        await Assert.That(env.Idp.ImportedPasswords.Count).IsEqualTo(3);
        foreach (var (_, password) in env.Idp.ImportedPasswords)
        {
            await Assert.That(password.IsValid()).IsTrue();
            using var secret = System.Text.Json.JsonDocument.Parse(password.SecretData);
            using var data = System.Text.Json.JsonDocument.Parse(password.CredentialData);
            // Se reconstruye el hash v3 con lo enviado y debe analizarse con los mismos resultados.
            var salt = Convert.FromBase64String(secret.RootElement.GetProperty("salt").GetString()!);
            var key = Convert.FromBase64String(secret.RootElement.GetProperty("value").GetString()!);
            var prf = data.RootElement.GetProperty("algorithm").GetString() switch { "pbkdf2" => 0u, "pbkdf2-sha256" => 1u, _ => 2u };
            var raw = new byte[13 + salt.Length + key.Length];
            raw[0] = 1;
            System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(raw.AsSpan(1), prf);
            System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(raw.AsSpan(5), (uint)data.RootElement.GetProperty("hashIterations").GetInt32());
            System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(raw.AsSpan(9), (uint)salt.Length);
            salt.CopyTo(raw, 13);
            key.CopyTo(raw, 13 + salt.Length);
            await Assert.That(IdentityV3Hash.TryParse(Convert.ToBase64String(raw), out var parsed, out _)).IsTrue();
            await Assert.That(parsed!.Subkey.SequenceEqual(key)).IsTrue();
        }
    }

    private static readonly Action<Microsoft.Extensions.Hosting.HostApplicationBuilder> BrokenCredential = b =>
        b.Services.AddSingleton<Func<IdentityV3Hash, IdpImportedPassword>>(_ => new IdpImportedPassword("", ""));

    [Test]
    public async Task Una_credencial_que_no_supera_la_guarda_deja_al_usuario_en_requiere_alternativa_sin_crearlo()
    {
        await using var env = await CommandEnv.CreateAsync();
        var bad = await env.AddUserAsync();

        var (code, output) = await env.RunAsync("dual", BrokenCredential, Cmd);

        await Assert.That(code).IsEqualTo(1);
        await Assert.That(output).Contains($"{bad.Id}: credencial-invalida");
        await Assert.That(output).Contains("Requieren alternativa: 1");
        await Assert.That(env.Idp.Count("CreateMigratedUser")).IsEqualTo(0);
        await Assert.That((await env.LinksOfAsync(bad.Id)).Count).IsEqualTo(0);
        await AssertNoPersonalData(env, output, bad);
    }

    [Test]
    public async Task Sync_con_una_credencial_que_no_supera_la_guarda_sincroniza_correo_y_nombre_pero_no_la_credencial()
    {
        await using var env = await CommandEnv.CreateAsync();
        var user = await env.AddUserAsync(displayName: "Nuevo nombre");
        var sub = Guid.NewGuid().ToString();
        env.Idp.Users[sub] = new IdpUser(sub, "viejo@example.com", "Viejo", true);
        await env.LinkAsync(user.Id, sub);

        var (code, output) = await env.RunAsync("dual", BrokenCredential, Cmd, "--sync");

        await Assert.That(code).IsEqualTo(1);
        await Assert.That(output).Contains($"{user.Id}: credencial-invalida");
        await Assert.That(output).Contains("Sincronizados: 1");
        await Assert.That(env.Idp.Count("SyncMigratedUser", sub)).IsEqualTo(1);
        await Assert.That(env.Idp.Users[sub].DisplayName).IsEqualTo("Nuevo nombre");
        await Assert.That(env.Idp.Users[sub].Email).IsEqualTo(user.Email!.ToLowerInvariant());
        await Assert.That(env.Idp.ImportedPasswords.ContainsKey(sub)).IsFalse();
        await AssertNoPersonalData(env, output, user);
    }

    // ---- 5. Comportamientos negativos ----------------------------------------------------------------------------------------

    [Test]
    public async Task Dry_run_no_escribe_nada_ni_en_keycloak_ni_en_la_base_de_datos()
    {
        await using var env = await CommandEnv.CreateAsync();
        var a = await env.AddUserAsync();
        var linked = await env.AddUserAsync();
        await env.LinkAsync(linked.Id, "sub-previo");

        var (code, output) = await env.RunAsync("dual", Args("--dry-run", "--sync"));

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("Simulación");
        await Assert.That(output).Contains("Se crearían: 1");
        await Assert.That(env.Idp.Calls.Any(c => c.Op is "CreateMigratedUser" or "SyncMigratedUser" or "SetRegistration" or "UpdateUser")).IsFalse();
        await Assert.That(await env.LinkCountAsync()).IsEqualTo(1);
        await Assert.That((await env.LinksOfAsync(a.Id)).Count).IsEqualTo(0);
    }

    [Test]
    public async Task Sync_se_rechaza_en_modo_oidc_sin_tocar_nada()
    {
        await using var env = await CommandEnv.CreateAsync();
        var a = await env.AddUserAsync();
        await env.LinkAsync(a.Id, "sub-previo");

        var (code, output) = await env.RunAsync("oidc", Args("--sync"));

        await Assert.That(code).IsEqualTo(IdpCommandHost.Usage);
        await Assert.That(output).Contains("oidc");
        await Assert.That(env.Idp.Calls.Count).IsEqualTo(0);
    }

    [Test]
    public async Task Un_usuario_vinculado_no_se_vuelve_a_crear_ni_se_toca_sin_sync()
    {
        await using var env = await CommandEnv.CreateAsync();
        var a = await env.AddUserAsync();
        await env.LinkAsync(a.Id, "sub-previo");

        var (code, _) = await env.RunAsync("dual", Args());

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(env.Idp.Calls.Count).IsEqualTo(0);
        await Assert.That((await env.LinksOfAsync(a.Id)).Single()).IsEqualTo("sub-previo");
    }

    [Test]
    public async Task Ni_la_salida_ni_los_logs_llevan_correos_hashes_ni_el_secreto_aunque_todo_falle()
    {
        await using var env = await CommandEnv.CreateAsync();
        var users = new[] { await env.AddUserAsync(), await env.AddUserAsync(rawHash: "no-es-base64!!"), await env.AddUserAsync(email: "a" + Guid.NewGuid().ToString("N") + "@dom_inio.example.com") };
        env.Idp.FailOps["FindByEmail"] = new IdpAdminException("Keycloak respondió 500.", status: 500);

        var (_, output) = await env.RunAsync("dual", Args());
        var (_, verify) = await env.RunAsync("dual", Args("--verify"));
        var (_, gaps) = await env.RunAsync("dual", Args("--report-local-gaps"));

        await AssertNoPersonalData(env, output + verify + gaps, users);
    }

    // ---- 6. --sync, --verify, --registration y --report-local-gaps --------------------------------------------------------

    [Test]
    public async Task Sync_sobrescribe_en_keycloak_correo_nombre_y_credencial_con_los_locales()
    {
        await using var env = await CommandEnv.CreateAsync();
        var a = await env.AddUserAsync(displayName: "Nuevo nombre");
        var sub = Guid.NewGuid().ToString();
        env.Idp.Users[sub] = new IdpUser(sub, "viejo@example.com", "Viejo", true);
        await env.LinkAsync(a.Id, sub);

        var (code, output) = await env.RunAsync("dual", Args("--sync"));

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("Sincronizados: 1");
        await Assert.That(env.Idp.Count("SyncMigratedUser", sub)).IsEqualTo(1);
        await Assert.That(env.Idp.Users[sub].DisplayName).IsEqualTo("Nuevo nombre");
        await Assert.That(env.Idp.Users[sub].Email).IsEqualTo(a.Email!.ToLowerInvariant());
        await Assert.That(env.Idp.ImportedPasswords.ContainsKey(sub)).IsTrue();
    }

    [Test]
    public async Task Sync_de_una_cuenta_nacida_en_keycloak_sin_hash_local_no_envia_credencial()
    {
        await using var env = await CommandEnv.CreateAsync();
        var a = await env.AddUserAsync(noHash: true);
        var sub = Guid.NewGuid().ToString();
        env.Idp.Users[sub] = new IdpUser(sub, a.Email, "X", true);
        await env.LinkAsync(a.Id, sub);

        var (code, _) = await env.RunAsync("dual", Args("--sync"));

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(env.Idp.ImportedPasswords.ContainsKey(sub)).IsFalse();
    }

    private async Task<(CommandEnv Env, User User, string Sub)> LinkedAsync(bool enabled = true, bool exists = true, bool password = true)
    {
        var env = await CommandEnv.CreateAsync();
        var user = await env.AddUserAsync();
        var sub = Guid.NewGuid().ToString();
        if (exists) env.Idp.Users[sub] = new IdpUser(sub, user.Email, "U", enabled, DateTimeOffset.UtcNow.AddDays(-1));
        env.Idp.Credentials[sub] = password ? [new IdpCredential("c1", "password", null, DateTimeOffset.UtcNow.AddDays(-1))] : [];
        await env.LinkAsync(user.Id, sub);
        return (env, user, sub);
    }

    [Test]
    public async Task Verify_sin_huecos_sale_con_0_e_informa_de_la_mfa_sin_fallar_por_su_ausencia()
    {
        var (env, user, sub) = await LinkedAsync();
        await using var _ = env;
        var other = await env.AddUserAsync();
        env.Idp.Users["s2"] = new IdpUser("s2", other.Email, "O", true);
        env.Idp.Credentials["s2"] = [new IdpCredential("p", "password", null, null), new IdpCredential("t", "otp", null, null)];
        await env.LinkAsync(other.Id, "s2");

        var (code, output) = await env.RunAsync("dual", Args("--verify"));

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("Huecos: 0");
        await Assert.That(output).Contains("Con segundo factor: 1; sin segundo factor: 1");
        await Assert.That(output).Contains($"  {user.Id}");
        await Assert.That(output.Contains(sub)).IsFalse();
    }

    [Test]
    public async Task Verify_con_un_usuario_sin_vinculo_sale_distinto_de_0_y_muestra_su_id()
    {
        await using var env = await CommandEnv.CreateAsync();
        var orphan = await env.AddUserAsync();
        var broken = await env.AddUserAsync(rawHash: "no-es-base64!!");

        var (code, output) = await env.RunAsync("dual", Args("--verify"));

        await Assert.That(code).IsEqualTo(1);
        await Assert.That(output).Contains($"{orphan.Id}: sin-vinculo");
        await Assert.That(output).Contains($"{broken.Id}: sin-vinculo/base64-invalido");
    }

    [Test]
    [Arguments(false, true, true, "deshabilitado-en-keycloak")]
    [Arguments(true, false, true, "no-existe-en-keycloak")]
    [Arguments(true, true, false, "sin-contrasena-en-keycloak")]
    public async Task Verify_detecta_deshabilitado_ausente_y_sin_contrasena(bool enabled, bool exists, bool password, string reason)
    {
        var (env, user, _) = await LinkedAsync(enabled, exists, password);
        await using var _env = env;

        var (code, output) = await env.RunAsync("dual", Args("--verify"));

        await Assert.That(code).IsEqualTo(1);
        await Assert.That(output).Contains($"{user.Id}: {reason}");
    }

    [Test]
    public async Task Verify_con_keycloak_caido_sale_con_2_y_no_da_por_buenos_a_los_usuarios()
    {
        var (env, user, _) = await LinkedAsync();
        await using var _env = env;
        env.Idp.FailWith = new IdpAdminException("No se pudo contactar con Keycloak.");

        var (code, output) = await env.RunAsync("dual", Args("--verify"));

        await Assert.That(code).IsEqualTo(IdpCommandHost.Failure);
        await Assert.That(output).Contains($"  {user.Id}");
    }

    [Test]
    public async Task Registration_llama_a_la_admin_api_y_dry_run_no()
    {
        await using var env = await CommandEnv.CreateAsync();

        var (off, _) = await env.RunAsync("dual", Args("--registration", "off"));
        var (on, _) = await env.RunAsync("dual", Args("--registration", "on"));
        var (dry, output) = await env.RunAsync("dual", Args("--registration", "off", "--dry-run"));

        await Assert.That(off + on + dry).IsEqualTo(0);
        await Assert.That(env.Idp.Calls.Where(c => c.Op == "SetRegistration").Select(c => c.Id!).ToArray())
            .IsEquivalentTo(new[] { "False", "True" });
        await Assert.That(output).Contains("No se ha escrito nada");
    }

    [Test]
    public async Task Registration_con_403_explica_que_falta_manage_realm_y_sale_con_2()
    {
        await using var env = await CommandEnv.CreateAsync();
        env.Idp.FailOps["SetRegistration"] = new IdpAdminException("Keycloak respondió 403.", status: 403);

        var (code, output) = await env.RunAsync("dual", Args("--registration", "off"));

        await Assert.That(code).IsEqualTo(IdpCommandHost.Failure);
        await Assert.That(output).Contains("manage-realm");
    }

    [Test]
    public async Task Report_local_gaps_lista_cuentas_sin_hash_local_y_contrasenas_cambiadas_en_keycloak()
    {
        await using var env = await CommandEnv.CreateAsync();
        var born = await env.AddUserAsync(noHash: true);
        var changed = await env.AddUserAsync();
        var intact = await env.AddUserAsync();
        var start = DateTimeOffset.UtcNow.AddDays(-10);
        foreach (var (user, sub, credentialAt) in new[]
        {
            (born, "s-born", start), (changed, "s-changed", start.AddDays(3)), (intact, "s-intact", start.AddSeconds(2)),
        })
        {
            env.Idp.Users[sub] = new IdpUser(sub, user.Email, "U", true, start);
            env.Idp.Credentials[sub] = [new IdpCredential("c", "password", null, credentialAt)];
            await env.LinkAsync(user.Id, sub);
        }

        var (code, output) = await env.RunAsync("dual", Args("--report-local-gaps"));

        await Assert.That(code).IsEqualTo(1);
        await Assert.That(output).Contains($"{born.Id}: sin-hash-local");
        await Assert.That(output).Contains($"{changed.Id}: contrasena-cambiada-en-keycloak");
        await Assert.That(output.Contains(intact.Id.ToString())).IsFalse();

        // Con --since la referencia es esa fecha, no la del usuario de Keycloak.
        var (code2, output2) = await env.RunAsync("dual", Args("--report-local-gaps", "--since", start.AddDays(5).ToString("o")));
        await Assert.That(code2).IsEqualTo(1);
        await Assert.That(output2.Contains(changed.Id.ToString())).IsFalse();
        await Assert.That(output2).Contains($"{born.Id}: sin-hash-local");
    }

    [Test]
    public async Task Report_local_gaps_sin_huecos_sale_con_0()
    {
        var (env, _, _) = await LinkedAsync();
        await using var _env = env;
        var (code, output) = await env.RunAsync("dual", Args("--report-local-gaps"));
        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("Huecos: 0");
    }
}
