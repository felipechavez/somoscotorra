using System.Buffers.Binary;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using SomosCotorra.Api.Auth;
using SomosCotorra.Api.Auth.Idp;
using SomosCotorra.Api.Tests.Support;

namespace SomosCotorra.Api.Tests;

/// <summary>
/// Contra un Keycloak 26.8.2 real (T-31, RF-05, RF-16): importación de los hashes de Identity v3, <c>idp-migrate</c> e
/// <c>idp-admin</c> con el cliente de producción, la Admin API con los permisos mínimos de la cuenta de servicio, el flujo de
/// código con <c>acr</c>, <c>sid</c>, <c>auth_time</c>, <c>max_age=0</c> y <c>kc_action</c>, y los vectores de la política de
/// contraseñas. Necesita Docker; solo usa el Keycloak que arranca la propia prueba. La contraseña directa solo existe en el
/// realm de prueba (ver <see cref="SharedKeycloak"/>).
/// </summary>
[NotInParallel(nameof(KeycloakRealTests))]
public class KeycloakRealTests
{
    private static string Secret() => Convert.ToHexString(RandomNumberGenerator.GetBytes(8));

    /// <summary>Contraseña válida según la política del realm, generada en cada ejecución.</summary>
    private static string NewPassword() => "Aa1-" + Secret();

    private static string NewEmail() => $"{Guid.NewGuid():N}@example.com";

    private static byte[] BuildV3(uint prf, uint iterations, byte[] salt, byte[] subkey)
    {
        var data = new byte[13 + salt.Length + subkey.Length];
        data[0] = 0x01;
        BinaryPrimitives.WriteUInt32BigEndian(data.AsSpan(1), prf);
        BinaryPrimitives.WriteUInt32BigEndian(data.AsSpan(5), iterations);
        BinaryPrimitives.WriteUInt32BigEndian(data.AsSpan(9), (uint)salt.Length);
        salt.CopyTo(data, 13);
        subkey.CopyTo(data, 13 + salt.Length);
        return data;
    }

    /// <summary>Hash de Identity v3 con el PRF dado, como lo escribirían las versiones de Identity que lo usaron.</summary>
    private static string HashV3(string password, uint prf, int iterations)
    {
        var name = prf switch { 0 => HashAlgorithmName.SHA1, 1 => HashAlgorithmName.SHA256, _ => HashAlgorithmName.SHA512 };
        var salt = RandomNumberGenerator.GetBytes(16);
        var key = Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(password), salt, iterations, name, 32);
        return Convert.ToBase64String(BuildV3(prf, (uint)iterations, salt, key));
    }

    private static string IdentityHash(string password) => new PasswordHasher<User>().HashPassword(new User(), password);

    private static string Type(JsonNode credential) => credential["type"]!.GetValue<string>();

    private static async Task<(string Id, string OtpKey)> CreateOtpUserAsync(SharedKeycloak kc, string email, string password)
    {
        var otpSecret = Convert.ToHexString(RandomNumberGenerator.GetBytes(20));
        var body = JsonNode.Parse(JsonSerializer.Serialize(new
        {
            username = email, email, enabled = true, emailVerified = true,
            attributes = new Dictionary<string, string[]> { ["displayName"] = ["Ana"], ["cotorra_user_id"] = [Guid.NewGuid().ToString()] },
            credentials = new object[]
            {
                new { type = "password", value = password, temporary = false },
                new
                {
                    type = "otp", secretData = JsonSerializer.Serialize(new { value = otpSecret }),
                    credentialData = JsonSerializer.Serialize(new { subType = "totp", digits = 6, counter = 0, period = 30, algorithm = "HmacSHA1" }),
                },
            },
        }))!;
        var (status, _, response) = await kc.AdminAsync(HttpMethod.Post, "/users", body);
        await Assert.That(status).IsEqualTo(201);
        return (response.Headers.Location!.Segments.Last(), otpSecret);
    }

    private static async Task<JsonArray> CredentialsAsync(SharedKeycloak kc, string id)
    {
        var (status, body, _) = await kc.AdminAsync(HttpMethod.Get, $"/users/{id}/credentials");
        await Assert.That(status).IsEqualTo(200);
        return JsonNode.Parse(body)!.AsArray();
    }

    private static string PageId(KeycloakBrowser.Step step) =>
        step.Html is null ? "(callback)" : System.Text.RegularExpressions.Regex.Match(step.Html, "data-page-id=\"([^\"]*)\"").Groups[1].Value;

    /// <summary>Inicio de sesión completo con contraseña y TOTP. Cada código solo vale una vez: <paramref name="stepOffset"/> distinto en cada uso.</summary>
    private static async Task<JsonElement> LoginAsync(
        KeycloakBrowser browser, string email, string password, string otpSecret, int stepOffset)
    {
        var page = await browser.StartAsync();
        await Assert.That(PageId(page)).IsEqualTo("login-login");
        page = await browser.SubmitAsync(page, new() { ["username"] = email, ["password"] = password });
        await Assert.That(PageId(page)).IsEqualTo("login-login-otp");
        page = await browser.SubmitAsync(page, new() { ["otp"] = KeycloakBrowser.Totp(otpSecret, DateTimeOffset.UtcNow.AddSeconds(30 * stepOffset)) });
        await Assert.That(page.Callback).IsNotNull();
        return await browser.ExchangeAsync(page);
    }

    [Test]
    public async Task El_realm_del_repositorio_deniega_la_contrasena_directa_y_ningun_cliente_la_habilita()
    {
        var repo = JsonNode.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "realm-cotorra.json")))!;
        await Assert.That(repo["directGrantFlow"]!.GetValue<string>()).IsEqualTo("cotorra direct grant");
        var flow = repo["authenticationFlows"]!.AsArray().Single(f => f!["alias"]!.GetValue<string>() == "cotorra direct grant")!;
        await Assert.That(flow["authenticationExecutions"]!.AsArray().Single()!["authenticator"]!.GetValue<string>()).IsEqualTo("deny-access-authenticator");
        await Assert.That(repo["clients"]!.AsArray().Any(c => c!["directAccessGrantsEnabled"]?.GetValue<bool>() == true)).IsFalse();

    }

    // ================= RF-16: importación de hashes e idp-migrate =================

    [Test]
    public async Task Migracion_real_importa_los_hashes_SHA512_SHA256_y_SHA1_y_la_contrasena_original_entra_y_otra_no()
    {
        var kc = await SharedKeycloak.GetAsync();
        await using var env = await CommandEnv.CreateAsync(kc);
        var cases = new List<(User User, string Password, string Algorithm)>();
        async Task Add(string password, string hash, string algorithm) =>
            cases.Add((await env.AddUserAsync(rawHash: hash, displayName: "Ana"), password, algorithm));
        var ascii = NewPassword();
        await Add(ascii, IdentityHash(ascii), "pbkdf2-sha512");            // PasswordHasher<User> actual (SHA-512)
        var unicode = "Aa1-ñ€😀" + Secret();
        await Add(unicode, IdentityHash(unicode), "pbkdf2-sha512");        // con ñ, € y un emoji (UTF-8)
        var long128 = "Aa1-" + new string('x', 124);
        await Add(long128, IdentityHash(long128), "pbkdf2-sha512");        // 128 caracteres
        var p256 = NewPassword();
        await Add(p256, HashV3(p256, 1, 100_000), "pbkdf2-sha256");        // SHA-256, 100 000 iteraciones
        var p256b = NewPassword();
        await Add(p256b, HashV3(p256b, 1, 10_000), "pbkdf2-sha256");       // SHA-256, 10 000 iteraciones
        var p1 = NewPassword();
        await Add(p1, HashV3(p1, 0, 1_000), "pbkdf2");                     // SHA-1 (PRF 0)

        var (code, output) = await env.RunAsync("dual", IdpMigrationCommand.Name);

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains($"Creados: {cases.Count}");
        var credentialIds = new Dictionary<Guid, string>();
        foreach (var (user, password, algorithm) in cases)
        {
            var sub = (await env.LinksOfAsync(user.Id)).Single();
            var before = (await CredentialsAsync(kc, sub)).Single(c => Type(c!) == "password")!;
            // La credencial importada conserva su algoritmo hasta el primer inicio de sesión.
            await Assert.That(before["credentialData"]!.GetValue<string>()).Contains($"\"algorithm\":\"{algorithm}\"");

            await Assert.That((await kc.DirectLoginAsync(user.Email!, password + "x")).Status).IsEqualTo(400);
            await Assert.That((await kc.DirectLoginAsync(user.Email!, password)).Status).IsEqualTo(200);

            // Keycloak lo vuelve a hashear con Argon2, sin cambiar createdDate (referencia de --report-local-gaps).
            var after = (await CredentialsAsync(kc, sub)).Single(c => Type(c!) == "password")!;
            await Assert.That(after["credentialData"]!.GetValue<string>()).Contains("\"algorithm\":\"argon2\"");
            await Assert.That(after["createdDate"]!.GetValue<long>()).IsEqualTo(before["createdDate"]!.GetValue<long>());
            await Assert.That((await kc.DirectLoginAsync(user.Email!, password)).Status).IsEqualTo(200);
            credentialIds[user.Id] = after["id"]!.GetValue<string>();

            // Atributos, correo verificado y nombre visible, tal como pide RF-16.
            var (_, userJson, _) = await kc.AdminAsync(HttpMethod.Get, $"/users/{sub}");
            var node = JsonNode.Parse(userJson)!;
            await Assert.That(node["emailVerified"]!.GetValue<bool>()).IsTrue();
            await Assert.That(node["enabled"]!.GetValue<bool>()).IsTrue();
            await Assert.That(node["attributes"]!["cotorra_user_id"]![0]!.GetValue<string>()).IsEqualTo(user.Id.ToString());
            await Assert.That(node["attributes"]!["displayName"]![0]!.GetValue<string>()).IsEqualTo("Ana");
        }

        // Segunda ejecución: no crea nada, no cambia vínculos ni credenciales.
        var links = new Dictionary<Guid, string>();
        foreach (var (user, _, _) in cases) links[user.Id] = (await env.LinksOfAsync(user.Id)).Single();
        var (code2, output2) = await env.RunAsync("dual", IdpMigrationCommand.Name);
        await Assert.That(code2).IsEqualTo(0);
        await Assert.That(output2).Contains("Creados: 0");
        await Assert.That(output2).Contains($"Ya vinculados: {cases.Count}");
        foreach (var (user, _, _) in cases)
        {
            await Assert.That((await env.LinksOfAsync(user.Id)).Single()).IsEqualTo(links[user.Id]);
            var credential = (await CredentialsAsync(kc, links[user.Id])).Single(c => Type(c!) == "password")!;
            await Assert.That(credential["id"]!.GetValue<string>()).IsEqualTo(credentialIds[user.Id]);
        }

        // --verify: sin huecos; no tener segundo factor no es un hueco.
        var (verifyCode, verify) = await env.RunAsync("dual", IdpMigrationCommand.Name, "--verify");
        await Assert.That(verifyCode).IsEqualTo(0);
        await Assert.That(verify).Contains("Huecos: 0");
        await Assert.That(verify).Contains($"Con segundo factor: 0; sin segundo factor: {cases.Count}");

        // Ni la salida ni los logs de los comandos llevan correos, contraseñas ni el secreto de la cuenta de servicio.
        foreach (var (user, password, _) in cases)
        {
            await Assert.That((output + output2 + verify).Contains(user.Email!)).IsFalse();
            await Assert.That(env.Logs.Any(l => l.Contains(user.Email!) || l.Contains(password))).IsFalse();
        }
        await Assert.That(env.Logs.Any(l => l.Contains(kc.AdminSecret))).IsFalse();
    }

    [Test]
    public async Task Cambiar_la_contrasena_en_keycloak_cambia_createdDate_y_report_local_gaps_lo_lista()
    {
        // El rehash a Argon2 no cambia createdDate (prueba anterior) y un cambio de contraseña sí: es la base de --report-local-gaps.
        var kc = await SharedKeycloak.GetAsync();
        await using var env = await CommandEnv.CreateAsync(kc);
        var password = NewPassword();
        var user = await env.AddUserAsync(rawHash: IdentityHash(password));
        var untouched = await env.AddUserAsync(rawHash: IdentityHash(password));
        await env.RunAsync("dual", IdpMigrationCommand.Name);
        var sub = (await env.LinksOfAsync(user.Id)).Single();
        var before = (await CredentialsAsync(kc, sub)).Single(c => Type(c!) == "password")!["createdDate"]!.GetValue<long>();
        await kc.DirectLoginAsync(user.Email!, password); // rehash
        var since = DateTimeOffset.UtcNow;
        await Task.Delay(1200);

        var (status, _, _) = await kc.AdminAsync(HttpMethod.Put, $"/users/{sub}/reset-password",
            JsonNode.Parse(JsonSerializer.Serialize(new { type = "password", value = NewPassword(), temporary = false })));

        await Assert.That(status).IsEqualTo(204);
        var after = (await CredentialsAsync(kc, sub)).Single(c => Type(c!) == "password")!["createdDate"]!.GetValue<long>();
        await Assert.That(after).IsGreaterThan(before);
        var (code, output) = await env.RunAsync("dual", IdpMigrationCommand.Name, "--report-local-gaps", "--since", since.ToString("o"));
        await Assert.That(code).IsEqualTo(1);
        await Assert.That(output).Contains($"{user.Id}: contrasena-cambiada-en-keycloak");
        await Assert.That(output.Contains(untouched.Id.ToString())).IsFalse();
    }

    [Test]
    public async Task Dry_run_real_no_crea_ningun_usuario_ni_vinculo_y_detecta_el_correo_que_keycloak_rechaza()
    {
        var kc = await SharedKeycloak.GetAsync();
        await using var env = await CommandEnv.CreateAsync(kc);
        var good = await env.AddUserAsync();
        var bad = await env.AddUserAsync(email: new string('a', 65) + "@example.com");
        var (_, before, _) = await kc.AdminAsync(HttpMethod.Get, "/users/count");

        var (code, output) = await env.RunAsync("dual", IdpMigrationCommand.Name, "--dry-run");

        await Assert.That(code).IsEqualTo(1);
        await Assert.That(output).Contains("Se crearían: 1");
        await Assert.That(output).Contains($"{bad.Id}: correo-rechazado");
        var (_, after, _) = await kc.AdminAsync(HttpMethod.Get, "/users/count");
        await Assert.That(after).IsEqualTo(before);
        await Assert.That(await env.LinkCountAsync()).IsEqualTo(0);
        await Assert.That(output.Contains(good.Email!)).IsFalse();

        // La migración real coincide con la simulación.
        var (realCode, realOutput) = await env.RunAsync("dual", IdpMigrationCommand.Name);
        await Assert.That(realCode).IsEqualTo(1);
        await Assert.That(realOutput).Contains($"{bad.Id}: correo-rechazado");
        await Assert.That((await env.LinksOfAsync(good.Id)).Count).IsEqualTo(1);
        await Assert.That((await env.LinksOfAsync(bad.Id)).Count).IsEqualTo(0);
    }

    [Test]
    public async Task Un_correo_ya_usado_en_keycloak_sin_el_atributo_es_un_conflicto_aunque_cambien_las_mayusculas_y_no_se_toca()
    {
        var kc = await SharedKeycloak.GetAsync();
        await using var env = await CommandEnv.CreateAsync(kc);
        var local = await env.AddUserAsync(email: $"Mixto.{Guid.NewGuid():N}@Example.COM");
        var (existing, _) = await CreateOtpUserAsync(kc, local.Email!.ToLowerInvariant(), NewPassword());
        var (_, original, _) = await kc.AdminAsync(HttpMethod.Get, $"/users/{existing}");

        var (code, output) = await env.RunAsync("dual", IdpMigrationCommand.Name);

        await Assert.That(code).IsEqualTo(1);
        await Assert.That(output).Contains("Conflictos: 1");
        await Assert.That((await env.LinksOfAsync(local.Id)).Count).IsEqualTo(0);
        var (_, now, _) = await kc.AdminAsync(HttpMethod.Get, $"/users/{existing}");
        await Assert.That(now).IsEqualTo(original);
    }

    [Test]
    public async Task Sync_real_sobrescribe_contrasena_correo_y_nombre_sin_perder_el_atributo_ni_los_segundos_factores()
    {
        var kc = await SharedKeycloak.GetAsync();
        await using var env = await CommandEnv.CreateAsync(kc);
        var oldPassword = NewPassword();
        var user = await env.AddUserAsync(rawHash: IdentityHash(oldPassword), displayName: "Ana");
        await env.RunAsync("dual", IdpMigrationCommand.Name);
        var sub = (await env.LinksOfAsync(user.Id)).Single();
        // Un segundo factor dado de alta en Keycloak después de migrar (PUT con la credencial: no quita la contraseña).
        var (_, userJson, _) = await kc.AdminAsync(HttpMethod.Get, $"/users/{sub}");
        var full = JsonNode.Parse(userJson)!.AsObject();
        full["credentials"] = JsonNode.Parse(JsonSerializer.Serialize(new object[]
        {
            new
            {
                type = "otp", secretData = JsonSerializer.Serialize(new { value = "JBSWY3DPEHPK3PXP" + Secret() }),
                credentialData = JsonSerializer.Serialize(new { subType = "totp", digits = 6, counter = 0, period = 30, algorithm = "HmacSHA1" }),
            },
        }));
        await Assert.That((await kc.AdminAsync(HttpMethod.Put, $"/users/{sub}", full)).Status).IsEqualTo(204);
        var seeded = await CredentialsAsync(kc, sub);
        await Assert.That(seeded.Any(c => Type(c!) == "otp")).IsTrue();
        await Assert.That(seeded.Any(c => Type(c!) == "password")).IsTrue();

        // Lo local cambia: otra contraseña, otro correo, otro nombre.
        var newPassword = NewPassword();
        var newEmail = NewEmail();
        await env.Factory.WithDbAsync(db => db.Users.Where(u => u.Id == user.Id).ExecuteUpdateAsync(s => s
            .SetProperty(u => u.PasswordHash, IdentityHash(newPassword)).SetProperty(u => u.Email, newEmail)
            .SetProperty(u => u.NormalizedEmail, newEmail.ToUpperInvariant()).SetProperty(u => u.DisplayName, "Ana María")));

        var (code, output) = await env.RunAsync("dual", IdpMigrationCommand.Name, "--sync");

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("Sincronizados: 1");
        await Assert.That((await kc.DirectLoginAsync(user.Email!, oldPassword)).Status).IsEqualTo(400);
        await Assert.That((await kc.DirectLoginAsync(newEmail, oldPassword)).Status).IsEqualTo(400);
        await Assert.That((await kc.DirectLoginAsync(newEmail, newPassword)).Status).IsEqualTo(200);
        var (_, after, _) = await kc.AdminAsync(HttpMethod.Get, $"/users/{sub}");
        var node = JsonNode.Parse(after)!;
        await Assert.That(node["email"]!.GetValue<string>()).IsEqualTo(newEmail);
        await Assert.That(node["username"]!.GetValue<string>()).IsEqualTo(newEmail);
        await Assert.That(node["attributes"]!["displayName"]![0]!.GetValue<string>()).IsEqualTo("Ana María");
        await Assert.That(node["attributes"]!["cotorra_user_id"]![0]!.GetValue<string>()).IsEqualTo(user.Id.ToString());
        var creds = await CredentialsAsync(kc, sub);
        await Assert.That(creds.Count(c => Type(c!) == "password")).IsEqualTo(1);
        await Assert.That(creds.Any(c => Type(c!) == "otp")).IsTrue();
        await Assert.That(env.Logs.Any(l => l.Contains(newEmail) || l.Contains(newPassword))).IsFalse();
    }

    [Test]
    public async Task Verify_real_detecta_usuario_borrado_deshabilitado_o_sin_contrasena()
    {
        var kc = await SharedKeycloak.GetAsync();
        await using var env = await CommandEnv.CreateAsync(kc);
        var users = new List<User>();
        for (var i = 0; i < 4; i++) users.Add(await env.AddUserAsync());
        await env.RunAsync("dual", IdpMigrationCommand.Name);
        var subs = new List<string>();
        foreach (var user in users) subs.Add((await env.LinksOfAsync(user.Id)).Single());

        await kc.AdminAsync(HttpMethod.Delete, $"/users/{subs[0]}");
        await kc.AdminAsync(HttpMethod.Put, $"/users/{subs[1]}", JsonNode.Parse("{\"enabled\":false}"));
        var password = (await CredentialsAsync(kc, subs[2])).Single(c => Type(c!) == "password")!;
        await Assert.That((await kc.AdminAsync(HttpMethod.Delete, $"/users/{subs[2]}/credentials/{password["id"]!.GetValue<string>()}")).Status).IsEqualTo(204);

        var (code, output) = await env.RunAsync("dual", IdpMigrationCommand.Name, "--verify");

        await Assert.That(code).IsEqualTo(1);
        await Assert.That(output).Contains($"{users[0].Id}: no-existe-en-keycloak");
        await Assert.That(output).Contains($"{users[1].Id}: deshabilitado-en-keycloak");
        await Assert.That(output).Contains($"{users[2].Id}: sin-contrasena-en-keycloak");
        await Assert.That(output.Contains($"{users[3].Id}: ")).IsFalse();
    }

    [Test]
    public async Task Un_usuario_de_keycloak_con_el_atributo_se_vincula_y_verify_cuenta_su_segundo_factor_sin_tratarlo_como_hueco()
    {
        var kc = await SharedKeycloak.GetAsync();
        await using var env = await CommandEnv.CreateAsync(kc);
        var local = await env.AddUserAsync();
        var (sub, _) = await CreateOtpUserAsync(kc, local.Email!, NewPassword());
        var (_, json, _) = await kc.AdminAsync(HttpMethod.Get, $"/users/{sub}");
        var full = JsonNode.Parse(json)!.AsObject();
        full["attributes"]!["cotorra_user_id"] = new JsonArray(local.Id.ToString());
        await Assert.That((await kc.AdminAsync(HttpMethod.Put, $"/users/{sub}", full)).Status).IsEqualTo(204);

        var (code, output) = await env.RunAsync("dual", IdpMigrationCommand.Name);
        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("(ya existían en Keycloak): 1");
        var (verifyCode, verify) = await env.RunAsync("dual", IdpMigrationCommand.Name, "--verify");

        await Assert.That(verifyCode).IsEqualTo(0);
        await Assert.That(verify).Contains("Con segundo factor: 1; sin segundo factor: 0");
        await Assert.That((await env.LinksOfAsync(local.Id)).Single()).IsEqualTo(sub);
    }

    // ================= RF-27: idp-admin con Keycloak real =================

    [Test]
    public async Task Mfa_reset_real_borra_totp_y_codigos_de_recuperacion_cierra_las_sesiones_de_keycloak_y_pide_dar_de_alta_otro_factor()
    {
        var kc = await SharedKeycloak.GetAsync();
        await using var env = await CommandEnv.CreateAsync(kc);
        var local = await env.AddUserAsync(email: NewEmail());
        var password = NewPassword();
        var (sub, otpSecret) = await CreateOtpUserAsync(kc, local.Email!, password);
        await env.LinkAsync(local.Id, sub);

        // Códigos de recuperación dados de alta por la propia pantalla de Keycloak (kc_action).
        using var browser = new KeycloakBrowser(kc);
        await LoginAsync(browser, local.Email!, password, otpSecret, 0);
        await Task.Delay(1200);
        var page = await browser.StartAsync("max_age=0&kc_action=CONFIGURE_RECOVERY_AUTHN_CODES");
        page = await browser.SubmitAsync(page, new() { ["username"] = local.Email!, ["password"] = password });
        page = await browser.SubmitAsync(page, new() { ["otp"] = KeycloakBrowser.Totp(otpSecret, DateTimeOffset.UtcNow.AddSeconds(30)) });
        await Assert.That(PageId(page)).IsEqualTo("login-login-recovery-authn-code-config");
        page = await browser.SubmitAsync(page, new() { ["kcRecoveryCodesConfirmationCheck"] = "on" });
        await Assert.That(page.Query("kc_action_status")).IsEqualTo("success");
        var types = (await CredentialsAsync(kc, sub)).Select(c => Type(c!)).Order().ToArray();
        await Assert.That(types).IsEquivalentTo(new[] { "otp", "password", "recovery-authn-codes" });
        await Assert.That((await kc.AdminAsync(HttpMethod.Get, $"/users/{sub}/sessions")).Body).Contains("\"id\"");

        var (code, output) = await env.RunAsync("dual", IdpAdminCommand.Name, "mfa-reset", local.Id.ToString());

        await Assert.That(code).IsEqualTo(0);
        await Assert.That(output).Contains("TOTP 1, passkeys 0, códigos de recuperación 1");
        var after = (await CredentialsAsync(kc, sub)).Select(c => Type(c!)).ToArray();
        await Assert.That(after).IsEquivalentTo(new[] { "password" });
        await Assert.That((await kc.AdminAsync(HttpMethod.Get, $"/users/{sub}/sessions")).Body).IsEqualTo("[]");
        await Assert.That(output.Contains(local.Email!)).IsFalse();
        await Assert.That(env.Logs.Any(l => l.Contains(local.Email!))).IsFalse();

        // Tras el restablecimiento, la siguiente entrada pide dar de alta un segundo factor (acr 2 exige MFA).
        using var fresh = new KeycloakBrowser(kc);
        var next = await fresh.StartAsync();
        next = await fresh.SubmitAsync(next, new() { ["username"] = local.Email!, ["password"] = password });
        await Assert.That(PageId(next)).IsEqualTo("login-login-config-totp");
    }

    // ================= Admin API: formas y permisos que asumía el código =================

    [Test]
    public async Task Admin_api_lista_con_createdTimestamp_pagina_sin_repetir_busca_sin_distinguir_mayusculas_y_conserva_atributos()
    {
        var kc = await SharedKeycloak.GetAsync();
        var client = kc.CreateAdminClient();
        // Nombres de usuario en orden alfabético INVERSO al de creación: así se distingue el orden de la paginación.
        var created = new List<(string Id, string Email, string Local)>();
        var stamp = Guid.NewGuid().ToString("N")[..8];
        for (var i = 0; i < 7; i++)
        {
            var email = $"pag-{stamp}-{(char)('z' - i)}@example.com";
            var local = Guid.NewGuid().ToString();
            created.Add((await client.CreateMigratedUserAsync(email, $"N{i}", local, null, CancellationToken.None), email, local));
        }

        var paged = new List<IdpUser>();
        for (var first = 0; ; first += 3)
        {
            var page = await client.ListUsersAsync(first, 3, CancellationToken.None);
            if (page.Count == 0) break;
            paged.AddRange(page);
        }
        var ids = paged.Select(u => u.Id).ToList();
        await Assert.That(ids.Count).IsEqualTo(ids.Distinct().Count());
        await Assert.That(created.All(c => ids.Contains(c.Id))).IsTrue();
        await Assert.That(paged.All(u => u.CreatedAt is not null)).IsTrue();
        // El orden del listado es el del nombre de usuario, no el de creación: salen en orden alfabético.
        var mine = paged.Where(u => created.Any(c => c.Id == u.Id)).Select(u => created.FindIndex(c => c.Id == u.Id)).ToArray();
        await Assert.That(mine).IsEquivalentTo(new[] { 6, 5, 4, 3, 2, 1, 0 }, TUnit.Assertions.Enums.CollectionOrdering.Matching);
        // La cuenta de servicio no sale en el listado.
        await Assert.That(paged.Any(u => u.Email is null)).IsFalse();

        var (id, email0, local0) = created[0];
        await Assert.That((await client.FindByAttributeAsync("cotorra_user_id", local0, CancellationToken.None))?.Id).IsEqualTo(id);
        await Assert.That((await client.FindByEmailAsync(email0.ToUpperInvariant(), CancellationToken.None))?.Id).IsEqualTo(id);
        await Assert.That(await client.FindByAttributeAsync("cotorra_user_id", Guid.NewGuid().ToString(), CancellationToken.None)).IsNull();
        await Assert.That(await client.GetUserAsync(Guid.NewGuid().ToString(), CancellationToken.None)).IsNull();

        // PUT parcial del correo: conserva atributos y el correo sigue verificado; el nombre de usuario sigue al correo.
        var newEmail = NewEmail();
        await client.UpdateUserAsync(id, newEmail, null, CancellationToken.None);
        var (_, json, _) = await kc.AdminAsync(HttpMethod.Get, $"/users/{id}");
        var user = JsonNode.Parse(json)!;
        await Assert.That(user["email"]!.GetValue<string>()).IsEqualTo(newEmail);
        await Assert.That(user["username"]!.GetValue<string>()).IsEqualTo(newEmail);
        await Assert.That(user["emailVerified"]!.GetValue<bool>()).IsTrue();
        await Assert.That(user["attributes"]!["cotorra_user_id"]![0]!.GetValue<string>()).IsEqualTo(local0);
        await Assert.That(user["attributes"]!["displayName"]![0]!.GetValue<string>()).IsEqualTo("N0");

        // Un PUT de solo atributos fallaba con 400 (falta el correo): UpdateUserAsync(displayName) lee y reenvía el usuario.
        await client.UpdateUserAsync(id, null, "Otro nombre", CancellationToken.None);
        var (_, json2, _) = await kc.AdminAsync(HttpMethod.Get, $"/users/{id}");
        var renamed = JsonNode.Parse(json2)!;
        await Assert.That(renamed["attributes"]!["displayName"]![0]!.GetValue<string>()).IsEqualTo("Otro nombre");
        await Assert.That(renamed["attributes"]!["cotorra_user_id"]![0]!.GetValue<string>()).IsEqualTo(local0);
        await Assert.That(renamed["email"]!.GetValue<string>()).IsEqualTo(newEmail);

        // Un correo duplicado da 409.
        var duplicate = await Assert.ThrowsAsync<IdpAdminException>(
            () => client.UpdateUserAsync(created[1].Id, newEmail, null, CancellationToken.None));
        await Assert.That(duplicate!.Status).IsEqualTo(409);
    }

    [Test]
    public async Task Admin_api_sesiones_credenciales_y_permisos_minimos_de_la_cuenta_de_servicio()
    {
        var kc = await SharedKeycloak.GetAsync();
        var client = kc.CreateAdminClient();
        var email = NewEmail();
        var password = NewPassword();
        var (id, otpSecret) = await CreateOtpUserAsync(kc, email, password);

        // Dos sesiones de SSO (flujo de código, con MFA): se listan, se cierra una por sid y luego todas.
        using var first = new KeycloakBrowser(kc);
        using var second = new KeycloakBrowser(kc);
        var idToken1 = await LoginAsync(first, email, password, otpSecret, 0);
        var idToken2 = await LoginAsync(second, email, password, otpSecret, 1);
        var sid1 = idToken1.GetProperty("sid").GetString()!;
        var sid2 = idToken2.GetProperty("sid").GetString()!;
        await Assert.That(sid1).IsNotEqualTo(sid2);
        var sessions = await client.ListUserSessionsAsync(id, CancellationToken.None);
        await Assert.That(sessions.Select(s => s.Id).Order().ToArray()).IsEquivalentTo(new[] { sid1, sid2 }.Order().ToArray());
        await Assert.That(sessions.All(s => s.Start > DateTimeOffset.UtcNow.AddMinutes(-5))).IsTrue();

        await client.LogoutSessionAsync(sid1, CancellationToken.None);
        await Assert.That((await client.ListUserSessionsAsync(id, CancellationToken.None)).Select(s => s.Id).ToArray()).IsEquivalentTo(new[] { sid2 });
        await client.LogoutSessionAsync(sid1, CancellationToken.None); // un sid inexistente (404) no falla
        await client.LogoutUserAsync(id, CancellationToken.None);
        await Assert.That((await client.ListUserSessionsAsync(id, CancellationToken.None)).Count).IsEqualTo(0);
        await client.LogoutUserAsync(Guid.NewGuid().ToString(), CancellationToken.None); // usuario inexistente (404): idempotente

        // Credenciales: forma del listado y borrado idempotente.
        var credentials = await client.ListCredentialsAsync(id, CancellationToken.None);
        await Assert.That(credentials.Select(c => c.Type).Order().ToArray()).IsEquivalentTo(new[] { "otp", "password" });
        await Assert.That(credentials.All(c => c.CreatedAt is not null)).IsTrue();
        var otp = credentials.Single(c => c.Type == "otp");
        await client.DeleteCredentialAsync(id, otp.Id, CancellationToken.None);
        await client.DeleteCredentialAsync(id, otp.Id, CancellationToken.None);
        await client.DeleteCredentialAsync(Guid.NewGuid().ToString(), Guid.NewGuid().ToString(), CancellationToken.None);
        await Assert.That((await client.ListCredentialsAsync(id, CancellationToken.None)).Select(c => c.Type).ToArray()).IsEquivalentTo(new[] { "password" });

        // Permisos: lo mínimo funciona (view-users, manage-users) y lo demás no.
        await Assert.That((await kc.AdminAsync(HttpMethod.Get, "/users?max=1")).Status).IsEqualTo(200);
        await Assert.That((await kc.AdminAsync(HttpMethod.Put, "", JsonNode.Parse("{\"registrationAllowed\":false}"))).Status).IsEqualTo(403);
        foreach (var path in new[] { "/clients", "/roles", "/events", "/authentication/flows", "/client-scopes" })
            await Assert.That((await kc.AdminAsync(HttpMethod.Get, path)).Status).IsEqualTo(403);
        await client.DeleteUserAsync(id, CancellationToken.None);
        await client.DeleteUserAsync(id, CancellationToken.None); // ya no existe: idempotente
        await Assert.That(await client.GetUserAsync(id, CancellationToken.None)).IsNull();
    }

    [Test]
    public async Task El_cliente_de_produccion_de_la_admin_api_no_escribe_correos_en_los_logs_de_la_api()
    {
        var kc = await SharedKeycloak.GetAsync();
        await using var factory = new ApiFactory();
        // El HttpClient «idp-admin» lo registra Program.cs, con su configuración de logs: aquí solo se usa el cliente real.
        factory.ConfigureTestServices = services =>
        {
            services.RemoveAll<IIdpAdminClient>();
            services.AddSingleton<IIdpAdminClient, KeycloakAdminClient>();
        };
        factory.Settings["IdpAdmin:BaseUrl"] = kc.BaseUrl;
        factory.Settings["IdpAdmin:Realm"] = SharedKeycloak.Realm;
        factory.Settings["IdpAdmin:ClientId"] = SharedKeycloak.AdminClientId;
        factory.Settings["IdpAdmin:ClientSecret"] = kc.AdminSecret;
        factory.Settings["IdpAdmin:RequestTimeoutSeconds"] = "20";
        await factory.InitializeAsync();
        var idp = factory.Services.GetRequiredService<IIdpAdminClient>();
        var email = NewEmail();
        var local = Guid.NewGuid().ToString();
        var id = await idp.CreateMigratedUserAsync(email, "Ana", local, null, CancellationToken.None);

        await idp.FindByEmailAsync(email, CancellationToken.None);
        await idp.FindByAttributeAsync("cotorra_user_id", local, CancellationToken.None);
        await idp.UpdateUserAsync(id, NewEmail(), null, CancellationToken.None);

        await Assert.That(factory.Logs.Any(l => l.Contains(email) || l.Contains(local) || l.Contains("example.com"))).IsFalse();
        await Assert.That(factory.Logs.Any(l => l.Contains(kc.AdminSecret))).IsFalse();
    }

    // ================= RF-05: correos y vectores de la política =================

    /// <summary>Correos probados contra Keycloak 26.8.2: el veredicto de <see cref="KeycloakEmailRules"/> debe coincidir con el suyo.</summary>
    public static IEnumerable<Func<(string Email, bool Accepted)>> EmailCases()
    {
        var domain63 = new string('d', 63);
        string Total(int length)
        {
            var tail = "@" + domain63 + "." + domain63 + "." + domain63 + ".";
            return new string('a', 60) + tail + new string('c', length - 60 - tail.Length);
        }
        var cases = new (string, bool)[]
        {
            ("usuario@example.com", true), ("a@b", true), ("a@b.c", true), ("A@EXAMPLE.COM", true), ("a.b.c@example.com", true),
            ("a+b@example.com", true), ("a_b@example.com", true), ("a'b@example.com", true), ("a%b@example.com", true),
            ("a/b@example.com", true), ("a?b@example.com", true), ("a&b@example.com", true), ("a=b@example.com", true),
            ("a`b@example.com", true), ("{a}@example.com", true), ("a|b@example.com", true), ("~a@example.com", true),
            ("a^b@example.com", true), ("a!b@example.com", true), ("a#b@example.com", true), ("a$b@example.com", true),
            ("a*b@example.com", true), ("-a@example.com", true), ("a-@example.com", true),
            ("\"q\"@example.com", true), ("\"a b\"@example.com", true), ("\"a..b\"@example.com", true), ("\"@\"@example.com", true),
            ("añ@example.com", true), ("Ñ@EJEMPLO.COM", true), ("a@ñandú.example.com", true), ("a@例え.jp", true), ("例え@例え.jp", true),
            ("a@xn--and-6ma2c.example.com", true), ("a@exa--mple.example.com", true), ("a@1.2.3.4", true), ("a@[1.2.3.4]", true), ("a@123", true),
            ("a@localhost", true), ("a@example.c0m", true), ("a\u00A0b@example.com", true), ("a\u2028b@example.com", true),
            (new string('a', 64) + "@example.com", true), (new string('a', 65) + "@example.com", false),
            ("a@" + new string('d', 63) + ".com", true), ("a@" + new string('d', 64) + ".com", false),
            (Total(254), true), (Total(255), false),
            ("a@dom_inio.example.com", false), ("a@exa_mple.example.com", false), ("a@exa mple.example.com", false), ("a@exam\tple.example.com", false),
            ("a@@example.com", false), ("a@b@example.com", false), (".a@example.com", false), ("a.@example.com", false),
            ("a..b@example.com", false), ("a@example.com.", false), ("a@.example.com", false), ("a@e..example.com", false), ("a@-x.example.com", false),
            ("a@x-.example.com", false), ("a<b@example.com", false), ("a\\b@example.com", false), ("a:b@example.com", false),
            ("a;b@example.com", false), ("a,b@example.com", false), ("a(b)@example.com", false), ("a b@example.com", false),
            (" a@example.com", false), ("a@example.com ", false), ("😀@example.com", false), ("a@😀.example.com", false), ("a@[::1]", false),
            ("@example.com", false), ("a@", false), ("a", false),
        };
        foreach (var (email, accepted) in cases)
        {
            var captured = (email, accepted);
            yield return () => captured;
        }
    }

    [Test]
    [MethodDataSource(nameof(EmailCases))]
    public async Task La_regla_local_de_correos_da_el_mismo_veredicto_que_keycloak(string email, bool accepted)
    {
        var kc = await SharedKeycloak.GetAsync();
        var client = kc.CreateAdminClient();
        bool kcAccepts;
        try
        {
            var id = await client.CreateMigratedUserAsync(email, "X", Guid.NewGuid().ToString(), null, CancellationToken.None);
            kcAccepts = true;
            await client.DeleteUserAsync(id, CancellationToken.None);
        }
        catch (IdpAdminException ex) when (ex.Status == 400)
        {
            kcAccepts = false;
        }

        await Assert.That(kcAccepts).IsEqualTo(accepted);
        await Assert.That(KeycloakEmailRules.IsAcceptable(email)).IsEqualTo(accepted);
    }

    [Test]
    public async Task Un_400_por_correo_invalido_lleva_el_campo_email_y_una_credencial_rota_no_se_confunde_con_el_correo()
    {
        var kc = await SharedKeycloak.GetAsync();
        var client = kc.CreateAdminClient();

        var badEmail = await Assert.ThrowsAsync<IdpAdminException>(
            () => client.CreateMigratedUserAsync(new string('a', 65) + "@example.com", "X", Guid.NewGuid().ToString(), null, CancellationToken.None));
        await Assert.That(badEmail!.Status).IsEqualTo(400);
        await Assert.That(badEmail.Field).IsEqualTo("email");
        await Assert.That(badEmail.Reason).IsEqualTo("error-invalid-email");
        await Assert.That(badEmail.Message).DoesNotContain("example.com");

        // Keycloak 26.8.2 no valida la credencial importada: un algoritmo desconocido o vacía se acepta (la migración ya la valida
        // antes) y un JSON roto da 500, nunca un 400 con campo de correo.
        var degenerate = new IdpImportedPassword("no es json", "tampoco");
        await Assert.ThrowsAsync<InvalidOperationException>(() => client.CreateMigratedUserAsync(
            NewEmail(), "X", Guid.NewGuid().ToString(), degenerate, CancellationToken.None)); // la guarda del cliente lo impide
        var email = NewEmail();
        var (status, _, _) = await kc.AdminAsync(HttpMethod.Post, "/users", JsonNode.Parse(JsonSerializer.Serialize(new
        {
            username = email, email, enabled = true,
            attributes = new Dictionary<string, string[]> { ["displayName"] = ["X"], ["cotorra_user_id"] = [Guid.NewGuid().ToString()] },
            credentials = new object[] { new { type = "password", secretData = "no es json", credentialData = "tampoco" } },
        })));
        await Assert.That(status).IsEqualTo(500);
    }

    public sealed record Vector(string Case, string Value, bool Valid);

    public static IEnumerable<Func<Vector>> Vectors() =>
        JsonSerializer.Deserialize<Vector[]>(
                File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "passwordPolicy.vectors.json")), JsonSerializerOptions.Web)!
            .Select(v => (Func<Vector>)(() => v));

    [Test]
    [MethodDataSource(nameof(Vectors))]
    public async Task Los_vectores_de_la_politica_de_contrasenas_dan_en_keycloak_el_mismo_resultado_que_en_la_web_y_en_identity(Vector vector)
    {
        var kc = await SharedKeycloak.GetAsync();
        var client = kc.CreateAdminClient();
        var email = NewEmail();
        var id = await client.CreateMigratedUserAsync(email, "V", Guid.NewGuid().ToString(), null, CancellationToken.None);
        try
        {
            var (status, _, _) = await kc.AdminAsync(HttpMethod.Put, $"/users/{id}/reset-password",
                JsonNode.Parse(JsonSerializer.Serialize(new { type = "password", value = vector.Value, temporary = false })));
            await Assert.That(status).IsEqualTo(vector.Valid ? 204 : 400);
            // La que entra es la misma que se fijó (UTF-8 completo).
            if (vector.Valid) await Assert.That((await kc.DirectLoginAsync(email, vector.Value)).Status).IsEqualTo(200);
        }
        finally { await client.DeleteUserAsync(id, CancellationToken.None); }
    }

    // ================= Flujo de código: acr, sid, auth_time, max_age y kc_action =================

    [Test]
    public async Task El_id_token_trae_acr_2_sid_auth_time_y_los_claims_propios_y_max_age_0_con_kc_action_fuerza_la_reautenticacion_y_conserva_el_sid()
    {
        var kc = await SharedKeycloak.GetAsync();
        var email = NewEmail();
        var password = NewPassword();
        var (id, otpSecret) = await CreateOtpUserAsync(kc, email, password);
        using var browser = new KeycloakBrowser(kc);

        var first = await LoginAsync(browser, email, password, otpSecret, 0);

        await Assert.That(first.GetProperty("acr").GetString()).IsEqualTo("2");
        await Assert.That(first.GetProperty("sub").GetString()).IsEqualTo(id);
        var sid = first.GetProperty("sid").GetString()!;
        await Assert.That(sid.Length).IsGreaterThan(8);
        var authTime = first.GetProperty("auth_time").GetInt64();
        await Assert.That(Math.Abs(DateTimeOffset.UtcNow.ToUnixTimeSeconds() - authTime)).IsLessThan(30);
        await Assert.That(first.GetProperty("display_name").GetString()).IsEqualTo("Ana");
        await Assert.That(first.TryGetProperty("cotorra_user_id", out _)).IsTrue();
        await Assert.That(first.GetProperty("email_verified").GetBoolean()).IsTrue();

        // Con la sesión de SSO viva y sin max_age, entra sin pedir nada y el sid es el mismo.
        var silent = await browser.StartAsync();
        await Assert.That(silent.Callback).IsNotNull();
        await Assert.That((await browser.ExchangeAsync(silent)).GetProperty("sid").GetString()).IsEqualTo(sid);

        // max_age=0 con kc_action: pide contraseña y TOTP otra vez, cambia la contraseña y vuelve con kc_action_status=success.
        await Task.Delay(1200); // max_age=0 se compara en segundos: dentro del mismo segundo no se pediría reautenticar
        var page = await browser.StartAsync("max_age=0&kc_action=UPDATE_PASSWORD");
        await Assert.That(PageId(page)).IsEqualTo("login-login");
        page = await browser.SubmitAsync(page, new() { ["username"] = email, ["password"] = password });
        await Assert.That(PageId(page)).IsEqualTo("login-login-otp");
        page = await browser.SubmitAsync(page, new() { ["otp"] = KeycloakBrowser.Totp(otpSecret, DateTimeOffset.UtcNow.AddSeconds(30)) });
        await Assert.That(PageId(page)).IsEqualTo("login-login-update-password");
        var newPassword = NewPassword();
        page = await browser.SubmitAsync(page, new() { ["password-new"] = newPassword, ["password-confirm"] = newPassword });
        await Assert.That(page.Callback).IsNotNull();
        await Assert.That(page.Query("kc_action")).IsEqualTo("UPDATE_PASSWORD");
        await Assert.That(page.Query("kc_action_status")).IsEqualTo("success");
        var reauthenticated = await browser.ExchangeAsync(page);
        await Assert.That(reauthenticated.GetProperty("sid").GetString()).IsEqualTo(sid);
        await Assert.That(reauthenticated.GetProperty("auth_time").GetInt64()).IsGreaterThan(authTime);
        await Assert.That(reauthenticated.GetProperty("acr").GetString()).IsEqualTo("2");
        await Assert.That((await kc.DirectLoginAsync(email, newPassword)).Status).IsEqualTo(200);
        await Assert.That((await kc.DirectLoginAsync(email, password)).Status).IsEqualTo(400);
    }

    [Test]
    public async Task Cancelar_la_accion_vuelve_con_kc_action_status_cancelled_y_sin_cambiar_la_contrasena()
    {
        var kc = await SharedKeycloak.GetAsync();
        var email = NewEmail();
        var password = NewPassword();
        var (_, otpSecret) = await CreateOtpUserAsync(kc, email, password);
        using var browser = new KeycloakBrowser(kc);
        await LoginAsync(browser, email, password, otpSecret, 0);
        await Task.Delay(1200);

        var page = await browser.StartAsync("max_age=0&kc_action=UPDATE_PASSWORD");
        page = await browser.SubmitAsync(page, new() { ["username"] = email, ["password"] = password });
        page = await browser.SubmitAsync(page, new() { ["otp"] = KeycloakBrowser.Totp(otpSecret, DateTimeOffset.UtcNow.AddSeconds(30)) });
        await Assert.That(PageId(page)).IsEqualTo("login-login-update-password");
        page = await browser.SubmitAsync(page, new() { ["cancel-aia"] = "true" });

        await Assert.That(page.Callback).IsNotNull();
        await Assert.That(page.Query("kc_action_status")).IsEqualTo("cancelled");
        await Assert.That((await kc.DirectLoginAsync(email, password)).Status).IsEqualTo(200);
    }

    [Test]
    public async Task Kc_action_webauthn_register_abre_el_registro_de_passkey()
    {
        var kc = await SharedKeycloak.GetAsync();
        var email = NewEmail();
        var password = NewPassword();
        var (_, otpSecret) = await CreateOtpUserAsync(kc, email, password);
        using var browser = new KeycloakBrowser(kc);
        await LoginAsync(browser, email, password, otpSecret, 0);
        await Task.Delay(1200);

        var page = await browser.StartAsync("max_age=0&kc_action=webauthn-register");
        page = await browser.SubmitAsync(page, new() { ["username"] = email, ["password"] = password });
        page = await browser.SubmitAsync(page, new() { ["otp"] = KeycloakBrowser.Totp(otpSecret, DateTimeOffset.UtcNow.AddSeconds(30)) });

        // La pantalla pide la creación de la passkey por JavaScript (no se puede completar sin un autenticador).
        await Assert.That(PageId(page)).IsEqualTo("login-webauthn-register");
        await Assert.That(page.Html!).Contains("registerByWebAuthn");
    }

    [Test]
    public async Task Kc_action_de_codigos_de_recuperacion_los_crea_con_remainingCodes_y_el_cliente_los_lee_y_los_borra()
    {
        var kc = await SharedKeycloak.GetAsync();
        var client = kc.CreateAdminClient();
        var email = NewEmail();
        var password = NewPassword();
        var (id, otpSecret) = await CreateOtpUserAsync(kc, email, password);
        using var browser = new KeycloakBrowser(kc);
        await LoginAsync(browser, email, password, otpSecret, 0);
        await Task.Delay(1200);

        var page = await browser.StartAsync("max_age=0&kc_action=CONFIGURE_RECOVERY_AUTHN_CODES");
        page = await browser.SubmitAsync(page, new() { ["username"] = email, ["password"] = password });
        page = await browser.SubmitAsync(page, new() { ["otp"] = KeycloakBrowser.Totp(otpSecret, DateTimeOffset.UtcNow.AddSeconds(30)) });
        await Assert.That(PageId(page)).IsEqualTo("login-login-recovery-authn-code-config");
        page = await browser.SubmitAsync(page, new() { ["kcRecoveryCodesConfirmationCheck"] = "on" });
        await Assert.That(page.Query("kc_action_status")).IsEqualTo("success");

        var credentials = await client.ListCredentialsAsync(id, CancellationToken.None);
        var codes = credentials.Single(c => c.Type == "recovery-authn-codes");
        await Assert.That(codes.RemainingCodes).IsEqualTo(12);
        await Assert.That(codes.CreatedAt).IsNotNull();
        // El listado de Keycloak no trae secretos (los códigos van en secretData, que el cliente nunca lee).
        var (_, raw, _) = await kc.AdminAsync(HttpMethod.Get, $"/users/{id}/credentials");
        await Assert.That(raw).DoesNotContain("secretData");
        await Assert.That(credentials.Single(c => c.Type == "otp").RemainingCodes).IsNull();

        await client.DeleteCredentialAsync(id, codes.Id, CancellationToken.None);
        await Assert.That((await client.ListCredentialsAsync(id, CancellationToken.None)).Any(c => c.Type == "recovery-authn-codes")).IsFalse();
    }

    [Test]
    public async Task Un_codigo_totp_ya_usado_no_vale_otra_vez()
    {
        // Comportamiento de Keycloak del que dependen las pruebas de este archivo: cada código se usa una sola vez.
        var kc = await SharedKeycloak.GetAsync();
        var email = NewEmail();
        var password = NewPassword();
        var (_, otpSecret) = await CreateOtpUserAsync(kc, email, password);
        using var first = new KeycloakBrowser(kc);
        await LoginAsync(first, email, password, otpSecret, 0);
        using var second = new KeycloakBrowser(kc);

        var page = await second.StartAsync();
        page = await second.SubmitAsync(page, new() { ["username"] = email, ["password"] = password });
        page = await second.SubmitAsync(page, new() { ["otp"] = KeycloakBrowser.Totp(otpSecret) });

        await Assert.That(PageId(page)).IsEqualTo("login-login-otp");
    }

    // ================= RF-29: registro cerrado, alta por la Admin API =================

    [Test]
    public async Task El_realm_del_repositorio_tiene_el_registro_cerrado_y_keycloak_no_sirve_su_pagina_de_registro()
    {
        var repo = JsonNode.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "realm-cotorra.json")))!;
        await Assert.That(repo["registrationAllowed"]!.GetValue<bool>()).IsFalse();
        var kc = await SharedKeycloak.GetAsync();

        // La página de registro de Keycloak (el enlace «Regístrate» del tema por defecto y la ruta directa) no se sirve.
        using var browser = new KeycloakBrowser(kc);
        var query = $"client_id={SharedKeycloak.ApiClientId}&response_type=code&scope=openid&redirect_uri={Uri.EscapeDataString(SharedKeycloak.WebOrigin + "/api/auth/oidc/callback")}";
        var direct = await browser.GetAsync($"{kc.RealmUrl}/protocol/openid-connect/registrations?{query}");
        await Assert.That(direct.Html is null || !direct.Html.Contains("password-confirm")).IsTrue();
        await Assert.That(PageId(direct)).IsNotEqualTo("login-register");

        var login = await browser.StartAsync();
        await Assert.That(PageId(login)).IsEqualTo("login-login");
        await Assert.That(login.Html!).DoesNotContain("/login-actions/registration");
        await Assert.That(login.Html!).DoesNotContain("password-confirm");
    }

    [Test]
    public async Task Crear_con_contrasena_deja_la_cuenta_verificada_con_atributos_entra_con_la_contrasena_y_pide_dar_de_alta_el_totp()
    {
        var kc = await SharedKeycloak.GetAsync();
        var client = kc.CreateAdminClient();
        var email = NewEmail();
        var password = NewPassword();
        var local = Guid.NewGuid().ToString();

        var id = await client.CreateUserWithPasswordAsync(email, "Ana", local, password, CancellationToken.None);

        var (status, body, _) = await kc.AdminAsync(HttpMethod.Get, $"/users/{id}");
        await Assert.That(status).IsEqualTo(200);
        var user = JsonNode.Parse(body)!;
        await Assert.That(user["email"]!.GetValue<string>()).IsEqualTo(email);
        await Assert.That(user["username"]!.GetValue<string>()).IsEqualTo(email);
        await Assert.That(user["emailVerified"]!.GetValue<bool>()).IsTrue();
        await Assert.That(user["enabled"]!.GetValue<bool>()).IsTrue();
        await Assert.That(user["attributes"]!["cotorra_user_id"]![0]!.GetValue<string>()).IsEqualTo(local);
        await Assert.That(user["attributes"]!["displayName"]![0]!.GetValue<string>()).IsEqualTo("Ana");
        await Assert.That((await client.FindByAttributeAsync("cotorra_user_id", local, CancellationToken.None))!.Id).IsEqualTo(id);
        // Solo hay contraseña (no temporal): ninguna acción obligatoria de cambio y ningún segundo factor todavía.
        await Assert.That((await CredentialsAsync(kc, id)).Select(c => Type(c!)).ToArray()).IsEquivalentTo(new[] { "password" });
        await Assert.That(user["requiredActions"]!.AsArray().Count).IsEqualTo(0);
        await Assert.That((await kc.DirectLoginAsync(email, password)).Status).IsEqualTo(200);
        await Assert.That((await kc.DirectLoginAsync(email, password + "x")).Status).IsEqualTo(400);

        // Primera entrada por el flujo de código con login_hint: el correo llega rellenado y, tras la contraseña, pide dar de alta el TOTP.
        using var browser = new KeycloakBrowser(kc);
        var page = await browser.StartAsync($"login_hint={Uri.EscapeDataString(email)}");
        await Assert.That(PageId(page)).IsEqualTo("login-login");
        await Assert.That(page.Html!).Contains(email);
        page = await browser.SubmitAsync(page, new() { ["username"] = email, ["password"] = password });
        await Assert.That(PageId(page)).IsEqualTo("login-login-config-totp");

        // Alta del TOTP con el secreto de la propia pantalla (como haría la app de autenticación) y entrada con sesión.
        var secret = System.Text.RegularExpressions.Regex.Match(page.Html!, "name=\"totpSecret\"[^>]*value=\"([^\"]*)\"").Groups[1].Value;
        if (secret.Length == 0)
            secret = System.Text.RegularExpressions.Regex.Match(page.Html!, "value=\"([^\"]*)\"[^>]*name=\"totpSecret\"").Groups[1].Value;
        await Assert.That(secret.Length).IsGreaterThan(0);
        var counter = DateTimeOffset.UtcNow.ToUnixTimeSeconds() / 30;
        var message = new byte[8];
        for (var i = 7; i >= 0; i--) { message[i] = (byte)(counter & 0xff); counter >>= 8; }
        var hash = HMACSHA1.HashData(Encoding.UTF8.GetBytes(secret), message);
        var offset = hash[^1] & 0x0f;
        var code = (((hash[offset] & 0x7f) << 24) | (hash[offset + 1] << 16) | (hash[offset + 2] << 8) | hash[offset + 3]) % 1_000_000;
        page = await browser.SubmitAsync(page, new() { ["totp"] = code.ToString("D6"), ["userLabel"] = "Móvil" });
        if (PageId(page) == "login-login-recovery-authn-code-config")
            page = await browser.SubmitAsync(page, new() { ["kcRecoveryCodesConfirmationCheck"] = "on" });
        await Assert.That(page.Callback).IsNotNull();
        var idToken = await browser.ExchangeAsync(page);
        await Assert.That(idToken.GetProperty("sub").GetString()).IsEqualTo(id);
        await Assert.That(idToken.GetProperty("acr").GetString()).IsEqualTo("2");
        await Assert.That(idToken.GetProperty("cotorra_user_id").GetString()).IsEqualTo(local);
    }

    [Test]
    public async Task Crear_con_contrasena_traduce_el_correo_repetido_la_contrasena_floja_y_el_correo_invalido_sin_filtrar_datos()
    {
        var kc = await SharedKeycloak.GetAsync();
        var client = kc.CreateAdminClient();
        var email = NewEmail();
        var password = NewPassword();
        var id = await client.CreateUserWithPasswordAsync(email, "Ana", Guid.NewGuid().ToString(), password, CancellationToken.None);

        var duplicate = await Assert.ThrowsAsync<IdpAdminException>(
            () => client.CreateUserWithPasswordAsync(email.ToUpperInvariant(), "Otra", Guid.NewGuid().ToString(), NewPassword(), CancellationToken.None));
        var weakEmail = NewEmail();
        var weak = await Assert.ThrowsAsync<IdpAdminException>(
            () => client.CreateUserWithPasswordAsync(weakEmail, "Floja", Guid.NewGuid().ToString(), "corta", CancellationToken.None));
        var badEmail = new string('a', 65) + "@example.com";
        var rejected = await Assert.ThrowsAsync<IdpAdminException>(
            () => client.CreateUserWithPasswordAsync(badEmail, "Mala", Guid.NewGuid().ToString(), NewPassword(), CancellationToken.None));

        await Assert.That(duplicate!.Status).IsEqualTo(409);
        await Assert.That(weak!.Status).IsEqualTo(400);
        await Assert.That(weak.Field).IsEqualTo("password");
        await Assert.That(rejected!.Status).IsEqualTo(400);
        await Assert.That(rejected.Field).IsEqualTo("email");
        // Nada a medias: la contraseña rechazada no deja usuario y el duplicado no toca al original.
        await Assert.That(await client.FindByEmailAsync(weakEmail, CancellationToken.None)).IsNull();
        await Assert.That((await kc.DirectLoginAsync(email, password)).Status).IsEqualTo(200);
        foreach (var exception in new[] { duplicate, weak, rejected })
        {
            var text = exception.ToString();
            await Assert.That(text).DoesNotContain("corta");
            await Assert.That(text).DoesNotContain(password);
            await Assert.That(text).DoesNotContain("example.com");
        }
        await client.DeleteUserAsync(id, CancellationToken.None);
    }

    [Test]
    [MethodDataSource(nameof(Vectors))]
    public async Task Los_vectores_de_la_politica_dan_el_mismo_resultado_al_crear_con_contrasena_que_al_cambiarla(Vector vector)
    {
        var kc = await SharedKeycloak.GetAsync();
        var client = kc.CreateAdminClient();
        var email = NewEmail();

        if (!vector.Valid)
        {
            var rejected = await Assert.ThrowsAsync<IdpAdminException>(
                () => client.CreateUserWithPasswordAsync(email, "V", Guid.NewGuid().ToString(), vector.Value, CancellationToken.None));
            await Assert.That(rejected!.Status).IsEqualTo(400).Because(vector.Case);
            await Assert.That(rejected.Field).IsEqualTo("password").Because(vector.Case);
            await Assert.That(await client.FindByEmailAsync(email, CancellationToken.None)).IsNull().Because(vector.Case);
            return;
        }
        var id = await client.CreateUserWithPasswordAsync(email, "V", Guid.NewGuid().ToString(), vector.Value, CancellationToken.None);
        try { await Assert.That((await kc.DirectLoginAsync(email, vector.Value)).Status).IsEqualTo(200).Because(vector.Case); }
        finally { await client.DeleteUserAsync(id, CancellationToken.None); }
    }

    [Test]
    public async Task El_endpoint_de_registro_con_keycloak_real_crea_la_cuenta_y_si_falla_la_base_borra_el_usuario_de_keycloak()
    {
        var kc = await SharedKeycloak.GetAsync();
        var links = new LinkFault();
        var provider = await FakeOidcProvider.StartAsync();
        await using var _p = provider;
        await using var factory = new ApiFactory();
        // La API habla con el Keycloak real solo para la Admin API; el flujo de código lo cubre otra prueba.
        provider.Configure(factory, "oidc");
        factory.Settings["IdpAdmin:BaseUrl"] = kc.BaseUrl;
        factory.Settings["IdpAdmin:Realm"] = SharedKeycloak.Realm;
        factory.Settings["IdpAdmin:ClientId"] = SharedKeycloak.AdminClientId;
        factory.Settings["IdpAdmin:ClientSecret"] = kc.AdminSecret;
        factory.Settings["IdpAdmin:RequestTimeoutSeconds"] = "20";
        factory.ConfigureTestServices = services =>
        {
            services.RemoveAll<IIdpAdminClient>();
            services.AddSingleton<IIdpAdminClient, KeycloakAdminClient>();
            services.AddSingleton<Microsoft.EntityFrameworkCore.Diagnostics.IInterceptor>(links);
        };
        await factory.InitializeAsync();
        var world = await World.CreateAsync(factory);
        var invite = (await world.CreateInviteAsync(new { maxUses = 5 })).Code;
        var admin = kc.CreateAdminClient();
        var email = NewEmail();
        var password = NewPassword();
        var http = factory.CreateAnonymous();

        var created = await http.PostAsJsonAsync("/api/auth/oidc/register", new { inviteCode = invite, email, displayName = "Ana", password });

        await Assert.That(created.StatusCode).IsEqualTo(System.Net.HttpStatusCode.Created);
        var local = await factory.WithDbAsync(db => db.Users.AsNoTracking().SingleAsync(u => u.Email == email));
        var sub = await factory.WithDbAsync(db => db.UserLogins.Where(l => l.UserId == local.Id).Select(l => l.ProviderKey).SingleAsync());
        await Assert.That((await admin.FindByAttributeAsync("cotorra_user_id", local.Id.ToString(), CancellationToken.None))!.Id).IsEqualTo(sub);
        await Assert.That((await kc.DirectLoginAsync(email, password)).Status).IsEqualTo(200);

        // El mismo correo otra vez: 409 genérico, uno solo en Keycloak.
        var again = await http.PostAsJsonAsync("/api/auth/oidc/register", new { inviteCode = invite, email, displayName = "Otra", password });
        await Assert.That(again.StatusCode).IsEqualTo(System.Net.HttpStatusCode.Conflict);
        await Assert.That(await factory.WithDbAsync(db => db.Invites.Where(i => i.Code == invite).Select(i => i.Uses).SingleAsync())).IsEqualTo(1);

        // Contraseña que Keycloak (y la política local) rechazan: 400 y nada creado.
        var weakEmail = NewEmail();
        var weak = await http.PostAsJsonAsync("/api/auth/oidc/register", new { inviteCode = invite, email = weakEmail, displayName = "Floja", password = "corta" });
        await Assert.That(weak.StatusCode).IsEqualTo(System.Net.HttpStatusCode.BadRequest);
        await Assert.That(await admin.FindByEmailAsync(weakEmail, CancellationToken.None)).IsNull();

        // Falla la base tras crear en Keycloak: compensación real.
        var failedEmail = NewEmail();
        links.Armed = true;
        var failed = await http.PostAsJsonAsync("/api/auth/oidc/register", new { inviteCode = invite, email = failedEmail, displayName = "Falla", password = NewPassword() });
        links.Armed = false;
        await Assert.That(failed.StatusCode).IsEqualTo(System.Net.HttpStatusCode.InternalServerError);
        await Assert.That(await admin.FindByEmailAsync(failedEmail, CancellationToken.None)).IsNull();
        await Assert.That(await factory.WithDbAsync(db => db.Users.CountAsync(u => u.Email == failedEmail))).IsEqualTo(0);
        await Assert.That(await factory.WithDbAsync(db => db.Invites.Where(i => i.Code == invite).Select(i => i.Uses).SingleAsync())).IsEqualTo(1);
        await Assert.That(factory.Logs.Any(l => l.Contains(email) || l.Contains(failedEmail) || l.Contains(password))).IsFalse();
        await admin.DeleteUserAsync(sub, CancellationToken.None);
    }

    // ================= RF-06: la señal del cambio de contraseña =================

    private static async Task<long> PasswordCreatedMsAsync(SharedKeycloak kc, string id) =>
        (await CredentialsAsync(kc, id)).Single(c => Type(c!) == "password")!["createdDate"]!.GetValue<long>();

    [Test]
    public async Task La_reconciliacion_con_keycloak_real_no_ve_cambios_donde_no_los_hay_y_cierra_tras_un_reset_por_la_admin_api()
    {
        var kc = await SharedKeycloak.GetAsync();
        await using var provider = await FakeOidcProvider.StartAsync();
        await using var factory = new ApiFactory();
        provider.Configure(factory, "oidc");
        factory.ConfigureTestServices = services =>
        {
            services.RemoveAll<IIdpAdminClient>();
            services.AddSingleton<IIdpAdminClient, KeycloakAdminClient>();
        };
        factory.Settings["IdpAdmin:BaseUrl"] = kc.BaseUrl;
        factory.Settings["IdpAdmin:Realm"] = SharedKeycloak.Realm;
        factory.Settings["IdpAdmin:ClientId"] = SharedKeycloak.AdminClientId;
        factory.Settings["IdpAdmin:ClientSecret"] = kc.AdminSecret;
        factory.Settings["IdpAdmin:RequestTimeoutSeconds"] = "20";
        await factory.InitializeAsync();

        var email = NewEmail();
        var password = NewPassword();
        var (sub, otpSecret) = await CreateOtpUserAsync(kc, email, password);
        var session = await factory.CreateUserAsync();
        await factory.WithDbAsync(async db =>
        {
            db.UserLogins.Add(new IdentityUserLogin<Guid> { LoginProvider = "keycloak", ProviderKey = sub, UserId = session.UserId });
            await db.SaveChangesAsync();
        });
        using var browser = new KeycloakBrowser(kc);
        await LoginAsync(browser, email, password, otpSecret, 0);
        var reconciliation = factory.Services.GetRequiredService<IdpReconciliationService>();
        Task<(DateTimeOffset? Date, string? Stamp)> StateAsync() => factory.WithDbAsync(async db =>
        {
            var user = await db.Users.AsNoTracking().SingleAsync(u => u.Id == session.UserId);
            return (user.IdpPasswordChangedAt, user.SecurityStamp);
        });
        var original = await StateAsync();

        await reconciliation.RunOnceAsync(CancellationToken.None);
        var recorded = await StateAsync();
        // Lo guardado en PostgreSQL es exactamente el milisegundo de Keycloak: ninguna pasada posterior ve un «cambio».
        await Assert.That(recorded.Date).IsEqualTo(DateTimeOffset.FromUnixTimeMilliseconds(await PasswordCreatedMsAsync(kc, sub)));
        await reconciliation.RunOnceAsync(CancellationToken.None);
        await Assert.That(await StateAsync()).IsEqualTo(recorded);
        await Assert.That(recorded.Stamp).IsEqualTo(original.Stamp);
        await Assert.That((await session.Get("/api/me")).StatusCode).IsEqualTo(System.Net.HttpStatusCode.OK);

        await Task.Delay(1200);
        var (status, _, _) = await kc.AdminAsync(HttpMethod.Put, $"/users/{sub}/reset-password",
            JsonNode.Parse(JsonSerializer.Serialize(new { type = "password", value = NewPassword(), temporary = false })));
        await Assert.That(status).IsEqualTo(204);
        await reconciliation.RunOnceAsync(CancellationToken.None);

        var closed = await StateAsync();
        await Assert.That(closed.Date).IsEqualTo(DateTimeOffset.FromUnixTimeMilliseconds(await PasswordCreatedMsAsync(kc, sub)));
        await Assert.That(closed.Stamp).IsNotEqualTo(recorded.Stamp);
        await Assert.That((await session.Get("/api/me")).StatusCode).IsEqualTo(System.Net.HttpStatusCode.Unauthorized);
        await Assert.That((await kc.AdminAsync(HttpMethod.Get, $"/users/{sub}/sessions")).Body).IsEqualTo("[]");
        await reconciliation.RunOnceAsync(CancellationToken.None);
        await Assert.That(await StateAsync()).IsEqualTo(closed);
        await Assert.That(factory.Logs.Any(l => l.Contains(email))).IsFalse();
    }

    /// <summary>La regla del callback: la autenticación, en segundos, no puede ser anterior a la contraseña.</summary>
    private static async Task AssertAuthTimeCoversPasswordAsync(SharedKeycloak kc, string id, JsonElement token) =>
        await Assert.That(token.GetProperty("auth_time").GetInt64())
            .IsGreaterThanOrEqualTo(await PasswordCreatedMsAsync(kc, id) / 1000);

    [Test]
    [Arguments("temporal")]
    [Arguments("accion")]
    public async Task Cambiar_la_contrasena_durante_la_entrada_da_un_auth_time_que_no_es_anterior_a_ella(string how)
    {
        var kc = await SharedKeycloak.GetAsync();
        var email = NewEmail();
        var password = NewPassword();
        var (id, otpSecret) = await CreateOtpUserAsync(kc, email, password);
        if (how == "temporal")
        {
            password = NewPassword();
            await Assert.That((await kc.AdminAsync(HttpMethod.Put, $"/users/{id}/reset-password",
                JsonNode.Parse(JsonSerializer.Serialize(new { type = "password", value = password, temporary = true })))).Status).IsEqualTo(204);
        }
        else
        {
            var (_, json, _) = await kc.AdminAsync(HttpMethod.Get, $"/users/{id}");
            var user = JsonNode.Parse(json)!.AsObject();
            user["requiredActions"] = new JsonArray("UPDATE_PASSWORD");
            await Assert.That((await kc.AdminAsync(HttpMethod.Put, $"/users/{id}", user)).Status).IsEqualTo(204);
        }

        using var browser = new KeycloakBrowser(kc);
        var page = await browser.StartAsync();
        page = await browser.SubmitAsync(page, new() { ["username"] = email, ["password"] = password });
        page = await browser.SubmitAsync(page, new() { ["otp"] = KeycloakBrowser.Totp(otpSecret) });
        await Assert.That(PageId(page)).IsEqualTo("login-login-update-password");
        await Task.Delay(2100); // así la contraseña nueva queda en un segundo posterior al del segundo factor
        var newPassword = NewPassword();
        page = await browser.SubmitAsync(page, new() { ["password-new"] = newPassword, ["password-confirm"] = newPassword });

        await AssertAuthTimeCoversPasswordAsync(kc, id, await browser.ExchangeAsync(page));
        // La sesión de SSO que queda tampoco se rechaza al volver a entrar.
        await Task.Delay(1100);
        var silent = await browser.StartAsync();
        await Assert.That(silent.Callback).IsNotNull();
        await AssertAuthTimeCoversPasswordAsync(kc, id, await browser.ExchangeAsync(silent));
    }

    [Test]
    public async Task Tras_update_password_la_sesion_de_sso_conservada_tiene_un_auth_time_que_no_es_anterior_al_cambio()
    {
        var kc = await SharedKeycloak.GetAsync();
        var email = NewEmail();
        var password = NewPassword();
        var (id, otpSecret) = await CreateOtpUserAsync(kc, email, password);
        using var browser = new KeycloakBrowser(kc);
        var first = await LoginAsync(browser, email, password, otpSecret, 0);
        await Task.Delay(1200);
        var page = await browser.StartAsync("max_age=0&kc_action=UPDATE_PASSWORD");
        page = await browser.SubmitAsync(page, new() { ["username"] = email, ["password"] = password });
        page = await browser.SubmitAsync(page, new() { ["otp"] = KeycloakBrowser.Totp(otpSecret, DateTimeOffset.UtcNow.AddSeconds(30)) });
        await Task.Delay(2100);
        var newPassword = NewPassword();
        page = await browser.SubmitAsync(page, new() { ["password-new"] = newPassword, ["password-confirm"] = newPassword });
        await AssertAuthTimeCoversPasswordAsync(kc, id, await browser.ExchangeAsync(page));

        await Task.Delay(1100);
        var silent = await browser.StartAsync();
        await Assert.That(silent.Callback).IsNotNull();
        var token = await browser.ExchangeAsync(silent);

        await Assert.That(token.GetProperty("sid").GetString()).IsEqualTo(first.GetProperty("sid").GetString());
        await AssertAuthTimeCoversPasswordAsync(kc, id, token);
    }

    [Test]
    public async Task Una_sesion_de_sso_anterior_a_un_reset_conserva_el_auth_time_antiguo_y_al_cerrarla_se_vuelven_a_pedir_credenciales()
    {
        var kc = await SharedKeycloak.GetAsync();
        var client = kc.CreateAdminClient();
        var email = NewEmail();
        var password = NewPassword();
        var (id, otpSecret) = await CreateOtpUserAsync(kc, email, password);
        using var browser = new KeycloakBrowser(kc);
        var sid = (await LoginAsync(browser, email, password, otpSecret, 0)).GetProperty("sid").GetString()!;
        await Task.Delay(2100);
        var newPassword = NewPassword();
        await client.SetPasswordCredentialAsync(id, newPassword, CancellationToken.None);

        // La sesión sigue viva y entra sin pedir nada, con el auth_time de antes: es lo que rechaza el callback.
        var silent = await browser.StartAsync();
        await Assert.That(silent.Callback).IsNotNull();
        var stale = await browser.ExchangeAsync(silent);
        await Assert.That(stale.GetProperty("auth_time").GetInt64()).IsLessThan(await PasswordCreatedMsAsync(kc, id) / 1000);

        // Completar una acción en esa sesión, sin volver a dar la contraseña, tampoco refresca auth_time.
        var action = await browser.StartAsync("kc_action=CONFIGURE_RECOVERY_AUTHN_CODES");
        action = await browser.SubmitAsync(action, new() { ["kcRecoveryCodesConfirmationCheck"] = "on" });
        await Assert.That(action.Query("kc_action_status")).IsEqualTo("success");
        await Assert.That((await browser.ExchangeAsync(action)).GetProperty("auth_time").GetInt64())
            .IsEqualTo(stale.GetProperty("auth_time").GetInt64());

        await client.LogoutSessionAsync(sid, CancellationToken.None);
        var again = await browser.StartAsync();
        await Assert.That(PageId(again)).IsEqualTo("login-login");
        again = await browser.SubmitAsync(again, new() { ["username"] = email, ["password"] = newPassword });
        again = await browser.SubmitAsync(again, new() { ["otp"] = KeycloakBrowser.Totp(otpSecret, DateTimeOffset.UtcNow.AddSeconds(30)) });
        await AssertAuthTimeCoversPasswordAsync(kc, id, await browser.ExchangeAsync(again));
    }

    /// <summary>La API en modo <c>oidc</c> contra este Keycloak de verdad: inicio de sesión, canje del código y Admin API.</summary>
    private static async Task<ApiFactory> CreateRealOidcApiAsync(SharedKeycloak kc)
    {
        var factory = new ApiFactory();
        factory.ConfigureTestServices = services =>
        {
            services.RemoveAll<IIdpAdminClient>();
            services.AddSingleton<IIdpAdminClient, KeycloakAdminClient>();
        };
        factory.Settings["Auth:Mode"] = "oidc";
        factory.Settings["Auth:CookieSecure"] = "false";
        factory.Settings["Oidc:Authority"] = kc.RealmUrl;
        factory.Settings["Oidc:MetadataAddress"] = $"{kc.RealmUrl}/.well-known/openid-configuration";
        factory.Settings["Oidc:RedirectUri"] = $"{SharedKeycloak.WebOrigin}/api/auth/oidc/callback";
        factory.Settings["Oidc:ClientId"] = SharedKeycloak.ApiClientId;
        factory.Settings["Oidc:ClientSecret"] = kc.ApiSecret;
        factory.Settings["IdpAdmin:BaseUrl"] = kc.BaseUrl;
        factory.Settings["IdpAdmin:Realm"] = SharedKeycloak.Realm;
        factory.Settings["IdpAdmin:ClientId"] = SharedKeycloak.AdminClientId;
        factory.Settings["IdpAdmin:ClientSecret"] = kc.AdminSecret;
        factory.Settings["IdpAdmin:RequestTimeoutSeconds"] = "20";
        await factory.InitializeAsync();
        return factory;
    }

    [Test]
    [Arguments("propio")]
    [Arguments("con-otra-accion")]
    [Arguments("falseado")]
    public async Task Cambiar_la_contrasena_desde_la_app_solo_conserva_la_sesion_si_el_cambio_fue_propio(string how)
    {
        var kc = await SharedKeycloak.GetAsync();
        await using var factory = await CreateRealOidcApiAsync(kc);
        var email = NewEmail();
        var password = NewPassword();
        var (sub, otpSecret) = await CreateOtpUserAsync(kc, email, password);
        var session = await factory.CreateUserAsync();
        await factory.WithDbAsync(async db =>
        {
            db.UserLogins.Add(new IdentityUserLogin<Guid> { LoginProvider = "keycloak", ProviderKey = sub, UserId = session.UserId });
            await db.SaveChangesAsync();
        });
        var reconciliation = factory.Services.GetRequiredService<IdpReconciliationService>();
        Task<DateTimeOffset?> StoredAsync() => factory.WithDbAsync(db =>
            db.Users.Where(u => u.Id == session.UserId).Select(u => u.IdpPasswordChangedAt).SingleAsync());
        async Task<DateTimeOffset> InKeycloakAsync() => DateTimeOffset.FromUnixTimeMilliseconds(await PasswordCreatedMsAsync(kc, sub));
        await reconciliation.RunOnceAsync(CancellationToken.None);
        var original = await InKeycloakAsync();
        await Assert.That(await StoredAsync()).IsEqualTo(original);
        if (how == "con-otra-accion")
        {
            var (_, json, _) = await kc.AdminAsync(HttpMethod.Get, $"/users/{sub}");
            var user = JsonNode.Parse(json)!.AsObject();
            user["requiredActions"] = new JsonArray("CONFIGURE_RECOVERY_AUTHN_CODES");
            await Assert.That((await kc.AdminAsync(HttpMethod.Put, $"/users/{sub}", user)).Status).IsEqualTo(204);
        }

        // Inicio real desde la app: la API pide a Keycloak la acción y se guarda sus cookies de correlación.
        using var http = factory.CreateClient(new Microsoft.AspNetCore.Mvc.Testing.WebApplicationFactoryClientOptions
        {
            HandleCookies = false, AllowAutoRedirect = false,
        });
        var refreshCookie = $"{AuthEndpoints.CookieName}={session.RefreshCookie}";
        var start = new HttpRequestMessage(HttpMethod.Get, "/api/auth/oidc/start?action=update_password&returnTo=/settings/account");
        start.Headers.Add("Cookie", refreshCookie);
        var started = await http.SendAsync(start);
        using var browser = new KeycloakBrowser(kc);
        var page = await browser.GetAsync(started.Headers.Location!.AbsoluteUri);
        page = await browser.SubmitAsync(page, new() { ["username"] = email, ["password"] = password });
        page = await browser.SubmitAsync(page, new() { ["otp"] = KeycloakBrowser.Totp(otpSecret) });
        if (how == "con-otra-accion")
        {
            await Assert.That(PageId(page)).IsEqualTo("login-login-recovery-authn-code-config");
            await Task.Delay(3100);
            page = await browser.SubmitAsync(page, new() { ["kcRecoveryCodesConfirmationCheck"] = "on" });
        }
        await Assert.That(PageId(page)).IsEqualTo("login-login-update-password");
        string callback;
        if (how == "falseado")
        {
            // Restablecimiento ajeno con la página abierta; después se cancela y se cambia el estado en la URL.
            await kc.CreateAdminClient().SetPasswordCredentialAsync(sub, NewPassword(), CancellationToken.None);
            await Task.Delay(4100);
            page = await browser.SubmitAsync(page, new() { ["cancel-aia"] = "true" });
            await Assert.That(page.Query("kc_action_status")).IsEqualTo("cancelled");
            callback = page.Callback!.PathAndQuery.Replace("kc_action_status=cancelled", "kc_action_status=success");
        }
        else
        {
            await Task.Delay(3100); // lo que tarde la persona no cuenta: auth_time se fija al terminar
            var newPassword = NewPassword();
            page = await browser.SubmitAsync(page, new() { ["password-new"] = newPassword, ["password-confirm"] = newPassword });
            await Assert.That(page.Query("kc_action_status")).IsEqualTo("success");
            callback = page.Callback!.PathAndQuery;
        }
        var request = new HttpRequestMessage(HttpMethod.Get, callback);
        request.Headers.Add("Cookie", $"{OidcFlow.CookiesOf(started)}; {refreshCookie}");
        var response = await http.SendAsync(request);

        await Assert.That(response.Headers.Location?.OriginalString).IsEqualTo("/settings/account?password=changed");
        var changed = await InKeycloakAsync();
        await Assert.That(changed).IsGreaterThan(original);
        await Assert.That(await StoredAsync()).IsEqualTo(how == "falseado" ? original : changed);

        await reconciliation.RunOnceAsync(CancellationToken.None);

        await Assert.That(await StoredAsync()).IsEqualTo(changed);
        var refresh = await Session.RefreshWith(factory.CreateAnonymous(), session.RefreshCookie);
        await Assert.That(refresh.StatusCode)
            .IsEqualTo(how == "falseado" ? System.Net.HttpStatusCode.Unauthorized : System.Net.HttpStatusCode.OK);
    }
}
