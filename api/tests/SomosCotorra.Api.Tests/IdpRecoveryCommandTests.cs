using System.Net;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using SomosCotorra.Api.Auth.Idp;
using SomosCotorra.Api.Tests.Support;

namespace SomosCotorra.Api.Tests;

/// <summary>
/// <c>idp-admin recovery</c> (plan 015, RF-08) contra un doble HTTP de Keycloak: no necesita Docker ni base de datos. El
/// recorrido contra un Keycloak real está en <see cref="KeycloakRealTests"/>.
/// </summary>
public class IdpRecoveryCommandTests
{
    private const string Flow = "cotorra reset credentials";
    private const string Closed = "cotorra reset closed";
    private const string Missing = "cotorra reset no second factor";
    private const string Link = "actionTokenGeneratedByUserLifespan.reset-credentials";
    private static readonly string AdminPassword = "p" + Guid.NewGuid().ToString("N");
    private static readonly string AdminSecret = "s" + Guid.NewGuid().ToString("N");

    private static readonly string[] Table =
    [
        "0,REQUIRED,reset-credentials-choose-user",
        "0,REQUIRED,reset-credential-email",
        "0,CONDITIONAL,cotorra reset second factor",
        "1,REQUIRED,conditional-user-configured",
        "1,ALTERNATIVE,auth-otp-form",
        "1,ALTERNATIVE,webauthn-authenticator",
        "1,ALTERNATIVE,auth-recovery-authn-code-form",
        "0,CONDITIONAL,cotorra reset no second factor",
        "1,REQUIRED,conditional-credential",
        "1,REQUIRED,deny-access-authenticator",
        "0,REQUIRED,reset-password",
    ];

    // ---- apoyo ----------------------------------------------------------------------------------------------------------

    private static Dictionary<string, string?> Env(params (string Name, string Value)[] changes)
    {
        var env = new Dictionary<string, string?>
        {
            ["IdpAdmin:BaseUrl"] = "http://keycloak.test/idp", ["IdpAdmin:Realm"] = "cotorra",
            ["Recovery:AdminUsername"] = "admin", ["Recovery:AdminPassword"] = AdminPassword,
            ["Recovery:AdminClientId"] = "", ["Recovery:AdminClientSecret"] = "", ["Recovery:SmtpPasswordReady"] = "",
            ["SMTP_HOST"] = "mailpit", ["SMTP_PORT"] = "1025", ["SMTP_SECURITY"] = "none",
            ["SMTP_FROM"] = "cotorra@example.com", ["SMTP_USER"] = "",
        };
        foreach (var (name, value) in changes) env[name] = value;
        return env;
    }

    private static Dictionary<string, string?> Authenticated() => Env(
        ("SMTP_HOST", "smtp.example.com"), ("SMTP_PORT", "587"), ("SMTP_SECURITY", "ssl"),
        ("SMTP_USER", "usuario \"raro\"\\@example.com"), ("Recovery:SmtpPasswordReady", "true"));

    private static async Task<(int Code, string Output)> RunAsync(
        FakeRecoveryKeycloak kc, Dictionary<string, string?>? env, params string[] args)
    {
        env ??= Env();
        var output = new StringWriter();
        var code = await IdpCommandHost.RunAsync(["idp-admin", "recovery", .. args], output, builder =>
        {
            builder.Configuration.AddInMemoryCollection(env);
            builder.Services.AddHttpClient("idp-recovery")
                .ConfigurePrimaryHttpMessageHandler(() => kc)
                .ConfigureHttpClient(client => client.Timeout = TimeSpan.FromSeconds(2));
        });
        // Ningún secreto ni dirección en la salida, sea cual sea el resultado.
        var text = output.ToString();
        foreach (var secret in new[] { AdminPassword, AdminSecret, "@example.com", "smtp.example.com", "keycloak.test", "token-" })
            await Assert.That(text).DoesNotContain(secret);
        return (code, text);
    }

    private static async Task<string> ExpectAsync(
        FakeRecoveryKeycloak kc, int code, Dictionary<string, string?>? env, params string[] args)
    {
        var result = await RunAsync(kc, env, args);
        await Assert.That(result.Code).IsEqualTo(code).Because(result.Output);
        return result.Output;
    }

    private static async Task<FakeRecoveryKeycloak> ConfiguredAsync()
    {
        var kc = new FakeRecoveryKeycloak();
        await ExpectAsync(kc, 0, null, "--apply");
        kc.Requests.Clear();
        return kc;
    }

    private static FakeRecoveryKeycloak.Entry Step(FakeRecoveryKeycloak kc, string provider) =>
        FakeRecoveryKeycloak.All(kc.Flows[Flow]).Single(e => e.Provider == provider);

    private static string[] Shape(FakeRecoveryKeycloak kc) =>
        [.. kc.Listing(kc.Flows[Flow]).Select(s => $"{s!["level"]},{s["requirement"]},{s["providerId"] ?? s["displayName"]}")];

    private static async Task AssertPrioritiesAsync(FakeRecoveryKeycloak kc)
    {
        var last = new Dictionary<int, int>();
        foreach (var step in kc.Listing(kc.Flows[Flow]))
        {
            var level = step!["level"]!.GetValue<int>();
            var priority = step["priority"]!.GetValue<int>();
            if (last.TryGetValue(level, out var previous)) await Assert.That(priority).IsGreaterThan(previous);
            foreach (var deeper in last.Keys.Where(k => k > level).ToList()) last.Remove(deeper);
            last[level] = priority;
        }
    }

    private static string Value(JsonNode? node) => node?.ToString() ?? "";

    private static JsonObject Body(FakeRecoveryKeycloak.Seen request) => JsonNode.Parse(request.Body)!.AsObject();

    // ---- 1. Camino exitoso ----------------------------------------------------------------------------------------------

    [Test]
    public async Task Apply_en_un_realm_sin_configurar_deja_el_flujo_el_correo_y_los_plazos_y_activa()
    {
        var kc = new FakeRecoveryKeycloak();

        var before = await ExpectAsync(kc, 1, null, "--check");
        await Assert.That(before).Contains("resetPasswordAllowed");
        await Assert.That(before).Contains("accessCodeLifespanLogin");
        await Assert.That(before).Contains("no existe o no coincide");
        await Assert.That(kc.Writes).IsEmpty();

        await Assert.That(await ExpectAsync(kc, 0, null, "--apply")).Contains("activada");

        await Assert.That(Shape(kc)).IsEquivalentTo(Table);
        await Assert.That(string.Join('\n', Shape(kc))).IsEqualTo(string.Join('\n', Table));
        await AssertPrioritiesAsync(kc);
        await Assert.That(Value(kc.Configs[Step(kc, "reset-credential-email").ConfigId!]["config"]!["force-login"])).IsEqualTo("true");
        var condition = kc.Configs[Step(kc, "conditional-credential").ConfigId!]["config"]!;
        await Assert.That(Value(condition["credentials"])).IsEqualTo("otp##webauthn##recovery-authn-codes");
        await Assert.That(Value(condition["included"])).IsEqualTo("false");
        await Assert.That(Value(kc.Configs[Step(kc, "deny-access-authenticator").ConfigId!]["config"]!["denyErrorMessage"]))
            .IsEqualTo("Esta cuenta aún no tiene un segundo factor y no se puede recuperar por correo. Pide ayuda a un administrador.");
        await Assert.That(kc.Bound).IsEqualTo(Flow);
        await Assert.That(kc.Enabled).IsTrue();
        await Assert.That(Value(kc.Realm["emailTheme"])).IsEqualTo("cotorra");
        await Assert.That(Value(kc.Realm["accessCodeLifespanLogin"])).IsEqualTo("600");
        await Assert.That(Value(kc.Realm["attributes"]![Link])).IsEqualTo("900");
        var smtp = kc.Realm["smtpServer"]!.AsObject();
        await Assert.That(smtp.ToJsonString()).IsEqualTo(new JsonObject
        {
            ["host"] = "mailpit", ["port"] = "1025", ["from"] = "cotorra@example.com", ["fromDisplayName"] = "Cotorra",
            ["ssl"] = "false", ["starttls"] = "false", ["auth"] = "false",
        }.ToJsonString());

        await Assert.That(await ExpectAsync(kc, 0, null, "--check")).Contains("Todo coincide.");
    }

    [Test]
    public async Task Off_solo_apaga_sin_variables_SMTP_y_deja_el_plazo_de_entrada()
    {
        var kc = await ConfiguredAsync();
        var on = kc.Realm.DeepClone().AsObject();

        await Assert.That(await ExpectAsync(kc, 0,
            Env(("SMTP_HOST", ""), ("SMTP_PORT", ""), ("SMTP_SECURITY", ""), ("SMTP_FROM", "")), "--off")).Contains("apagada");

        on["resetPasswordAllowed"] = false;
        await Assert.That(JsonNode.DeepEquals(kc.Realm, on)).IsTrue();
        await Assert.That(Value(kc.Realm["accessCodeLifespanLogin"])).IsEqualTo("600");
        await Assert.That(kc.Writes.Single().Path).IsEqualTo("/idp/admin/realms/cotorra");
    }

    // ---- 2. Reglas ------------------------------------------------------------------------------------------------------

    [Test]
    public async Task Repetir_apply_no_toca_el_flujo_ni_apaga_la_funcion_ni_duplica_nada()
    {
        var kc = await ConfiguredAsync();
        var realm = kc.Realm.ToJsonString();
        var steps = kc.Listing(kc.Flows[Flow]).ToJsonString();
        var flows = kc.Flows.Keys.Order().ToArray();

        await ExpectAsync(kc, 0, null, "--apply");

        await Assert.That(kc.Writes.All(w => w.Path == "/idp/admin/realms/cotorra")).IsTrue();
        await Assert.That(kc.Writes.All(w => Value(Body(w)["resetPasswordAllowed"]) == "true")).IsTrue();
        await Assert.That(kc.Realm.ToJsonString()).IsEqualTo(realm);
        await Assert.That(kc.Listing(kc.Flows[Flow]).ToJsonString()).IsEqualTo(steps);
        await Assert.That(kc.Flows.Keys.Order()).IsEquivalentTo(flows);
    }

    [Test]
    public async Task Activada_a_mano_con_el_flujo_de_fabrica_apagar_es_la_primera_escritura_y_activar_la_ultima()
    {
        var kc = new FakeRecoveryKeycloak();
        kc.Realm["resetPasswordAllowed"] = true;

        await ExpectAsync(kc, 0, null, "--apply");

        var first = kc.Writes[0];
        await Assert.That(first.Method).IsEqualTo(HttpMethod.Put);
        await Assert.That(first.Path).IsEqualTo("/idp/admin/realms/cotorra");
        await Assert.That(Value(Body(first)["resetPasswordAllowed"])).IsEqualTo("false");
        await Assert.That(Value(Body(first)["resetCredentialsFlow"])).IsEqualTo(FakeRecoveryKeycloak.BuiltInFlow);
        var realmWrites = kc.Writes.Where(w => w.Path == "/idp/admin/realms/cotorra").ToList();
        await Assert.That(realmWrites.Count(w => Value(Body(w)["resetPasswordAllowed"]) == "true")).IsEqualTo(1);
        await Assert.That(Value(Body(kc.Writes[^1])["resetPasswordAllowed"])).IsEqualTo("true");
    }

    [Test]
    public async Task Flujo_correcto_pero_sin_vincular_se_apaga_y_se_vincula_sin_rehacerlo()
    {
        var kc = await ConfiguredAsync();
        var steps = kc.Listing(kc.Flows[Flow]).ToJsonString();
        kc.Realm["resetCredentialsFlow"] = FakeRecoveryKeycloak.BuiltInFlow;

        await ExpectAsync(kc, 0, null, "--apply");

        await Assert.That(Value(Body(kc.Writes[0])["resetPasswordAllowed"])).IsEqualTo("false");
        await Assert.That(kc.Listing(kc.Flows[Flow]).ToJsonString()).IsEqualTo(steps);
        await Assert.That(kc.Bound).IsEqualTo(Flow);
        await Assert.That(kc.Enabled).IsTrue();
    }

    [Test]
    public async Task Rehacer_el_flujo_vinculado_pasa_antes_por_el_flujo_que_deniega_todo_y_lo_borra_al_final()
    {
        var kc = await ConfiguredAsync();
        Step(kc, "auth-otp-form").Requirement = "DISABLED";
        var closedAtDelete = new List<string>();
        kc.Intercept = seen =>
        {
            if (seen.Method == HttpMethod.Delete && kc.Flows.TryGetValue(Flow, out var old) && seen.Path.EndsWith(old.Id, StringComparison.Ordinal))
            {
                var deny = kc.Flows[Closed].Entries.Single();
                closedAtDelete.Add($"{kc.Bound}|{kc.Enabled}|{deny.Provider}|{deny.Requirement}|{deny.Priority}");
            }
            return Task.FromResult<HttpResponseMessage?>(null);
        };

        await Assert.That(await ExpectAsync(kc, 0, null, "--apply")).Contains("se rehace con la función apagada");

        await Assert.That(closedAtDelete).IsEquivalentTo([$"{Closed}|False|deny-access-authenticator|REQUIRED|10"]);
        await Assert.That(kc.Exists(Closed)).IsFalse();
        await Assert.That(kc.Bound).IsEqualTo(Flow);
        await Assert.That(kc.Enabled).IsTrue();
        await Assert.That(string.Join('\n', Shape(kc))).IsEqualTo(string.Join('\n', Table));
    }

    [Test]
    public async Task Con_usuario_SMTP_deja_solo_la_referencia_al_almacen_y_al_quitarlo_no_queda_nada()
    {
        var kc = new FakeRecoveryKeycloak();

        await ExpectAsync(kc, 0, Authenticated(), "--apply");

        var smtp = kc.Realm["smtpServer"]!;
        await Assert.That(Value(smtp["password"])).IsEqualTo("${vault.smtp-password}");
        await Assert.That(Value(smtp["user"])).IsEqualTo("usuario \"raro\"\\@example.com");
        await Assert.That(Value(smtp["auth"])).IsEqualTo("true");
        await Assert.That(Value(smtp["ssl"])).IsEqualTo("true");
        await Assert.That(Value(smtp["starttls"])).IsEqualTo("false");
        await Assert.That(Value(smtp["fromDisplayName"])).IsEqualTo("Cotorra");
        await ExpectAsync(kc, 0, Authenticated(), "--check");

        await ExpectAsync(kc, 0, Env(("SMTP_HOST", "smtp.example.com"), ("SMTP_SECURITY", "starttls")), "--apply");

        var without = kc.Realm["smtpServer"]!.AsObject();
        await Assert.That(Value(without["auth"])).IsEqualTo("false");
        await Assert.That(Value(without["starttls"])).IsEqualTo("true");
        await Assert.That(Value(without["ssl"])).IsEqualTo("false");
        await Assert.That(without.ContainsKey("password")).IsFalse();
        await Assert.That(without.ContainsKey("user")).IsFalse();
    }

    // ---- 3. Límites -----------------------------------------------------------------------------------------------------

    [Test]
    [Arguments("cero")]
    [Arguments("repetida")]
    [Arguments("desordenada")]
    public async Task Prioridades_no_crecientes_dan_1_en_check_y_apply_rehace_el_flujo(string kind)
    {
        var kc = await ConfiguredAsync();
        var entries = kc.Flows[Flow].Entries;
        switch (kind)
        {
            case "cero":
                foreach (var entry in FakeRecoveryKeycloak.All(kc.Flows[Flow])) entry.Priority = 0;
                break;
            case "repetida":
                entries[1].Priority = entries[0].Priority;
                break;
            default:
                // Dentro de un subflujo: con los valores invertidos, el listado sale en otro orden.
                var inner = entries[2].Sub!.Entries;
                (inner[1].Priority, inner[2].Priority) = (inner[2].Priority, inner[1].Priority);
                break;
        }

        await Assert.That(await ExpectAsync(kc, 1, null, "--check")).Contains("no existe o no coincide");
        await Assert.That(kc.Writes).IsEmpty();

        await ExpectAsync(kc, 0, null, "--apply");

        await Assert.That(string.Join('\n', Shape(kc))).IsEqualTo(string.Join('\n', Table));
        await AssertPrioritiesAsync(kc);
        await ExpectAsync(kc, 0, null, "--check");
    }

    [Test]
    public async Task Accion_de_usuario_igual_al_plazo_de_entrada_vale_y_mayor_da_1_en_check_y_aviso_en_apply()
    {
        var kc = await ConfiguredAsync();
        kc.Realm["accessCodeLifespanUserAction"] = 600;
        await ExpectAsync(kc, 0, null, "--check");
        await Assert.That(await ExpectAsync(kc, 0, null, "--apply")).DoesNotContain("AVISO");

        kc.Realm["accessCodeLifespanUserAction"] = 601;

        await Assert.That(await ExpectAsync(kc, 1, null, "--check"))
            .Contains("accessCodeLifespanUserAction (601 s) supera a accessCodeLifespanLogin (600 s)");
        await Assert.That(await ExpectAsync(kc, 0, null, "--apply")).Contains("AVISO: accessCodeLifespanUserAction (601 s)");
        await Assert.That(Value(kc.Realm["accessCodeLifespanUserAction"])).IsEqualTo("601");
        await Assert.That(kc.Enabled).IsTrue();
    }

    [Test]
    [Arguments("force-login", "force-login")]
    [Arguments("plazo", "accessCodeLifespanLogin debe ser '600'")]
    [Arguments("tema", "emailTheme")]
    [Arguments("enlace", Link)]
    [Arguments("flujo", "resetCredentialsFlow")]
    [Arguments("apagada", "resetPasswordAllowed")]
    [Arguments("almacen", "no hay contraseña")]
    [Arguments("remitente", "smtpServer.from no coincide")]
    [Arguments("usuario", "smtpServer tiene usuario o contraseña y no hay SMTP_USER")]
    public async Task Check_dice_cada_desvio_sin_escribir(string drift, string expected)
    {
        var kc = await ConfiguredAsync();
        switch (drift)
        {
            case "force-login": kc.Configs[Step(kc, "reset-credential-email").ConfigId!]["config"]!["force-login"] = "only-federated"; break;
            case "plazo": kc.Realm["accessCodeLifespanLogin"] = 1800; break;
            case "tema": kc.Realm["emailTheme"] = "keycloak"; break;
            case "enlace": kc.Realm["attributes"]![Link] = "3600"; break;
            case "flujo": kc.Realm["resetCredentialsFlow"] = FakeRecoveryKeycloak.BuiltInFlow; break;
            case "apagada": kc.Realm["resetPasswordAllowed"] = false; break;
            case "almacen": kc.Realm["smtpServer"]!["password"] = "${vault.smtp-password}"; break;
            case "remitente": kc.Realm["smtpServer"]!["from"] = "otra@example.com"; break;
            default: kc.Realm["smtpServer"]!["user"] = "otra@example.com"; break;
        }

        await Assert.That(await ExpectAsync(kc, 1, null, "--check")).Contains(expected);

        await Assert.That(kc.Writes).IsEmpty();
    }

    // ---- 4. Errores -----------------------------------------------------------------------------------------------------

    [Test]
    public async Task Un_401_renueva_el_token_una_vez_y_completa()
    {
        var kc = new FakeRecoveryKeycloak();
        var rejected = false;
        kc.Intercept = seen =>
        {
            if (rejected || seen.Method != HttpMethod.Post || !seen.Path.StartsWith("/idp/admin/", StringComparison.Ordinal))
                return Task.FromResult<HttpResponseMessage?>(null);
            rejected = true;
            return Task.FromResult<HttpResponseMessage?>(FakeRecoveryKeycloak.Status(HttpStatusCode.Unauthorized));
        };

        await ExpectAsync(kc, 0, null, "--apply");

        await Assert.That(kc.Tokens).Count().IsEqualTo(2);
        await Assert.That(kc.Admin[^1].Bearer).IsEqualTo("token-2");
        await Assert.That(kc.Enabled).IsTrue();
    }

    [Test]
    [Arguments(401, 2)]
    [Arguments(403, 1)]
    [Arguments(500, 1)]
    public async Task Un_rechazo_de_la_Admin_API_sale_con_2_sin_el_cuerpo(int status, int attempts)
    {
        var kc = new FakeRecoveryKeycloak();
        kc.Intercept = seen => Task.FromResult<HttpResponseMessage?>(seen.Path.StartsWith("/idp/admin/", StringComparison.Ordinal)
            ? FakeRecoveryKeycloak.Status((HttpStatusCode)status, "{\"errorMessage\":\"usuario@example.com\"}")
            : null);

        var output = await ExpectAsync(kc, 2, null, "--off");

        await Assert.That(output).Contains($"estado {status}");
        await Assert.That(kc.Admin).Count().IsEqualTo(attempts);
        await Assert.That(kc.Tokens).Count().IsEqualTo(attempts);
    }

    [Test]
    [Arguments("secreto", "no se pudo entrar en Keycloak (estado 401)")]
    [Arguments("sin conexion", "no se pudo conectar con Keycloak")]
    [Arguments("lento", "no respondió a tiempo")]
    [Arguments("ilegible", "respuesta no válida")]
    [Arguments("sin token", "respuesta no válida")]
    [Arguments("realm como lista", "respuesta no válida")]
    public async Task Un_fallo_de_Keycloak_sale_con_2_y_un_mensaje_fijo(string kind, string expected)
    {
        var kc = new FakeRecoveryKeycloak();
        kc.Intercept = async seen =>
        {
            var token = seen.Path.EndsWith("/token", StringComparison.Ordinal);
            switch (kind)
            {
                case "secreto" when token:
                    return FakeRecoveryKeycloak.Status(HttpStatusCode.Unauthorized, "{\"error\":\"invalid_grant\"}");
                case "sin conexion":
                    throw new HttpRequestException("http://keycloak.test/idp " + AdminPassword);
                case "lento":
                    await Task.Delay(TimeSpan.FromSeconds(30));
                    return null;
                case "ilegible" when !token:
                    return FakeRecoveryKeycloak.Status(HttpStatusCode.OK, "<html>usuario@example.com</html>");
                case "sin token" when token:
                    return FakeRecoveryKeycloak.Status(HttpStatusCode.OK, "{}");
                case "realm como lista" when !token:
                    return FakeRecoveryKeycloak.Status(HttpStatusCode.OK, "[]");
                default:
                    return null;
            }
        };

        await Assert.That(await ExpectAsync(kc, 2, null, "--off")).Contains(expected);

        await Assert.That(kc.Enabled).IsFalse();
    }

    /// <summary>
    /// Un fallo en cada escritura, una por una: en un realm activado a mano con el flujo de fábrica y en uno con nuestro flujo
    /// vinculado y roto. La función queda apagada (salvo que falle la propia escritura que la apaga) y repetir completa.
    /// </summary>
    [Test]
    [Arguments("fabrica")]
    [Arguments("vinculado")]
    public async Task Un_fallo_en_cualquier_escritura_deja_la_funcion_apagada_y_repetir_la_completa(string start)
    {
        async Task<FakeRecoveryKeycloak> StartAsync()
        {
            if (start == "fabrica")
            {
                var fresh = new FakeRecoveryKeycloak();
                fresh.Realm["resetPasswordAllowed"] = true;
                return fresh;
            }
            var configured = await ConfiguredAsync();
            Step(configured, "auth-otp-form").Requirement = "DISABLED";
            return configured;
        }

        var complete = await StartAsync();
        await ExpectAsync(complete, 0, null, "--apply");
        var total = complete.Writes.Count;
        await Assert.That(total).IsGreaterThan(20);

        for (var failing = 0; failing < total; failing++)
        {
            var kc = await StartAsync();
            var write = 0;
            kc.Intercept = seen => Task.FromResult<HttpResponseMessage?>(
                seen.Method != HttpMethod.Get && seen.Path.StartsWith("/idp/admin/", StringComparison.Ordinal) && write++ == failing
                    ? FakeRecoveryKeycloak.Status(HttpStatusCode.InternalServerError)
                    : null);

            await ExpectAsync(kc, 2, null, "--apply");

            await Assert.That(kc.Enabled).IsEqualTo(failing == 0).Because($"escritura {failing}");
            // Lo vinculado es el de fábrica, el nuestro anterior, el nuestro completo o el que deniega todo: nunca uno a medias.
            if (failing > 0 && kc.Bound == Flow && start == "fabrica")
                await Assert.That(string.Join('\n', Shape(kc))).IsEqualTo(string.Join('\n', Table)).Because($"escritura {failing}");

            kc.Intercept = null;
            await ExpectAsync(kc, 0, null, "--apply");
            await ExpectAsync(kc, 0, null, "--check");
            await Assert.That(kc.Exists(Closed)).IsFalse();
        }
    }

    [Test]
    public async Task Un_flujo_ajeno_con_el_alias_de_un_subflujo_deja_la_funcion_apagada_y_denegando_todo()
    {
        var kc = await ConfiguredAsync();
        kc.Flows[Flow].Entries.RemoveAll(e => e.Sub?.Alias == Missing);
        kc.CreateForeignFlow(Missing);

        await Assert.That(await ExpectAsync(kc, 2, null, "--apply")).Contains("estado 409");

        await Assert.That(kc.Enabled).IsFalse();
        await Assert.That(kc.Bound).IsEqualTo(Closed);
        await Assert.That(kc.Flows[Closed].Entries.Single().Requirement).IsEqualTo("REQUIRED");

        kc.Flows.Remove(Missing);
        await ExpectAsync(kc, 0, null, "--apply");
        await ExpectAsync(kc, 0, null, "--check");
        await Assert.That(kc.Exists(Closed)).IsFalse();
    }

    // ---- 5. Negativos ---------------------------------------------------------------------------------------------------

    [Test]
    [Arguments("SMTP_HOST", "", "falta la variable SMTP_HOST")]
    [Arguments("SMTP_PORT", "", "falta la variable SMTP_PORT")]
    [Arguments("SMTP_SECURITY", "", "falta la variable SMTP_SECURITY")]
    [Arguments("SMTP_FROM", "", "falta la variable SMTP_FROM")]
    [Arguments("SMTP_PORT", "25; x", "SMTP_PORT no es un puerto")]
    [Arguments("SMTP_PORT", "123456", "SMTP_PORT no es un puerto")]
    [Arguments("SMTP_PORT", "25\n", "SMTP_PORT no es un puerto")]
    [Arguments("SMTP_SECURITY", "tls", "SMTP_SECURITY debe ser")]
    [Arguments("SMTP_HOST", "smtp.example.com", "SMTP_SECURITY=none")]
    [Arguments("SMTP_HOST", "mailpit\r", "SMTP_HOST tiene caracteres de control")]
    [Arguments("SMTP_FROM", "cotorra@example.com\nBcc: otra@example.com", "SMTP_FROM tiene caracteres de control")]
    [Arguments("SMTP_USER", "a\u0000b", "SMTP_USER tiene caracteres de control")]
    [Arguments("SMTP_USER", "cotorra@example.com", "hay SMTP_USER pero no contraseña (SMTP_PASSWORD)")]
    [Arguments("Recovery:SmtpPasswordReady", "true", "hay contraseña (SMTP_PASSWORD) pero no SMTP_USER")]
    [Arguments("Recovery:AdminPassword", "", "sin credenciales de administrador")]
    [Arguments("Recovery:AdminUsername", "", "sin credenciales de administrador")]
    [Arguments("IdpAdmin:BaseUrl", "", "IdpAdmin:BaseUrl")]
    [Arguments("IdpAdmin:BaseUrl", "file:///etc/hosts", "IdpAdmin:BaseUrl")]
    [Arguments("IdpAdmin:Realm", "", "IdpAdmin:Realm")]
    public async Task Una_configuracion_no_valida_sale_con_2_sin_enviar_ninguna_peticion(string name, string value, string expected)
    {
        foreach (var action in new[] { "--apply", "--check" })
        {
            var kc = new FakeRecoveryKeycloak();

            var output = await ExpectAsync(kc, 2, Env((name, value)), action);

            await Assert.That(output).Contains(expected);
            await Assert.That(output).Contains("no se ha tocado el realm");
            await Assert.That(kc.Requests).IsEmpty();
        }
    }

    [Test]
    [Arguments()]
    [Arguments("--chek")]
    [Arguments("apply")]
    [Arguments("--apply", "--off")]
    [Arguments("--check", "--check")]
    public async Task Sin_accion_con_dos_o_con_otra_sale_con_64_sin_enviar_nada(params string[] args)
    {
        var kc = new FakeRecoveryKeycloak();

        await Assert.That(await ExpectAsync(kc, 64, null, args)).Contains("Uso: idp-admin recovery --apply|--check|--off");

        await Assert.That(kc.Requests).IsEmpty();
    }

    // ---- 6. Interacciones -----------------------------------------------------------------------------------------------

    [Test]
    public async Task El_token_se_pide_en_master_y_el_realm_se_guarda_entero_conservando_lo_ajeno()
    {
        var kc = new FakeRecoveryKeycloak();

        await ExpectAsync(kc, 0, null, "--apply");

        var token = kc.Tokens.Single();
        await Assert.That(token.Path).IsEqualTo("/idp/realms/master/protocol/openid-connect/token");
        await Assert.That(token.Body).Contains("grant_type=password");
        await Assert.That(token.Body).Contains("client_id=admin-cli");
        await Assert.That(token.Body).Contains("username=admin");
        await Assert.That(kc.Admin.All(r => r.Bearer == "token-1")).IsTrue();
        // Solo el realm y sus flujos: ni usuarios, ni clientes, ni sus credenciales.
        await Assert.That(kc.Admin.All(r => r.Path == "/idp/admin/realms/cotorra"
            || r.Path.StartsWith("/idp/admin/realms/cotorra/authentication/", StringComparison.Ordinal))).IsTrue();
        foreach (var write in kc.Writes.Where(w => w.Path == "/idp/admin/realms/cotorra"))
        {
            await Assert.That(Value(Body(write)["bruteForceProtected"])).IsEqualTo("true");
            await Assert.That(Value(Body(write)["attributes"]!["cotorra.prueba"])).IsEqualTo("se conserva");
        }
    }

    [Test]
    public async Task Con_cuenta_de_servicio_usa_client_credentials()
    {
        var kc = new FakeRecoveryKeycloak();

        await ExpectAsync(kc, 0, Env(("Recovery:AdminClientId", "cotorra-recovery-tmp"), ("Recovery:AdminClientSecret", AdminSecret),
            ("Recovery:AdminUsername", ""), ("Recovery:AdminPassword", "")), "--off");

        var token = kc.Tokens.Single();
        await Assert.That(token.Body).Contains("grant_type=client_credentials");
        await Assert.That(token.Body).Contains("client_id=cotorra-recovery-tmp");
    }
}
