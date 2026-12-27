using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using SomosCotorra.Api.Common;

namespace SomosCotorra.Api.Auth.Idp;

/// <summary>
/// <c>idp-admin recovery</c> (plan 015): recuperación de contraseña por correo en el realm de Cotorra.
/// <list type="bullet">
/// <item><c>--apply</c> configura el flujo y el correo y activa la función (repetible).</item>
/// <item><c>--check</c> no escribe; sale con 1 y dice qué falta o no coincide.</item>
/// <item><c>--off</c> apaga la recuperación (el plazo de entrada sigue en 600 s).</item>
/// </list>
/// Entorno: <c>SMTP_HOST</c>, <c>SMTP_PORT</c>, <c>SMTP_SECURITY</c> (<c>starttls</c>, <c>ssl</c> o <c>none</c>; <c>none</c>
/// solo con Mailpit), <c>SMTP_FROM</c> y, opcional, <c>SMTP_USER</c>. La contraseña SMTP no llega aquí: es un archivo del
/// almacén de Keycloak y <c>Recovery__SmtpPasswordReady</c> solo dice si está. No usa la base de datos.
/// </summary>
public static partial class IdpRecoveryCommand
{
    public const string Usage = "Uso: idp-admin recovery --apply|--check|--off";

    private const string Flow = "cotorra reset credentials";
    private const string SecondFactor = "cotorra reset second factor";
    private const string NoSecondFactor = "cotorra reset no second factor";
    // Solo existe mientras se reconstruye un flujo ya asignado al realm: deniega todo (si algo falla, queda cerrado).
    private const string Closed = "cotorra reset closed";
    private const string Deny = "deny-access-authenticator";
    private const string VaultReference = "${vault.smtp-password}";
    private const string LinkAttribute = "actionTokenGeneratedByUserLifespan.reset-credentials";
    private const string LinkSeconds = "900";
    private const int LoginSeconds = 600;
    private const string DenyMessage =
        "Esta cuenta aún no tiene un segundo factor y no se puede recuperar por correo. Pide ayuda a un administrador.";

    // Pasos del flujo, en orden. Key es el proveedor o el alias del subflujo. La posición en la tabla da la prioridad de cada
    // paso: Keycloak ordena por ella y, con prioridades repetidas, el orden depende de cómo devuelva las filas la base.
    private static readonly (int Level, string Requirement, string Key)[] Expected =
    [
        (0, "REQUIRED", "reset-credentials-choose-user"),
        (0, "REQUIRED", "reset-credential-email"),
        (0, "CONDITIONAL", SecondFactor),
        (1, "REQUIRED", "conditional-user-configured"),
        (1, "ALTERNATIVE", "auth-otp-form"),
        (1, "ALTERNATIVE", "webauthn-authenticator"),
        (1, "ALTERNATIVE", "auth-recovery-authn-code-form"),
        (0, "CONDITIONAL", NoSecondFactor),
        (1, "REQUIRED", "conditional-credential"),
        (1, "REQUIRED", Deny),
        (0, "REQUIRED", "reset-password"),
    ];

    private static (string Name, string Value)[] ConfigOf(string key) => key switch
    {
        "reset-credential-email" => [("force-login", "true")],
        "conditional-credential" => [("credentials", "otp##webauthn##recovery-authn-codes"), ("included", "false")],
        Deny => [("denyErrorMessage", DenyMessage)],
        _ => [],
    };

    private sealed record Smtp(string Host, string Port, string Security, string From, string User, bool PasswordReady);

    private sealed record Step(string Id, int Level, string Requirement, string Key, int? Priority, string? Config);

    [GeneratedRegex(@"^[0-9]{1,5}\z")]
    private static partial Regex PortPattern();

    public static async Task<int> RunAsync(string[] args, IServiceProvider services, TextWriter output, CancellationToken ct)
    {
        if (args is not [var action] || action is not ("--apply" or "--check" or "--off"))
        {
            await output.WriteLineAsync(Usage);
            return IdpCommandHost.Usage;
        }

        var idp = services.GetRequiredService<IOptions<IdpAdminOptions>>().Value;
        var credential = services.GetRequiredService<IOptions<RecoveryOptions>>().Value;
        var config = services.GetRequiredService<IConfiguration>();
        var smtp = new Smtp(
            config["SMTP_HOST"] ?? "", config["SMTP_PORT"] ?? "", config["SMTP_SECURITY"] ?? "", config["SMTP_FROM"] ?? "",
            config["SMTP_USER"] ?? "", credential.SmtpPasswordReady == "true");

        // Todo se valida antes de la primera petición.
        var problems = ConnectionProblems(idp, credential);
        if (action != "--off") problems.AddRange(SmtpProblems(smtp));
        if (problems.Count > 0)
        {
            await output.WriteLineAsync($"recovery: no se ha tocado el realm: {string.Join("; ", problems)}");
            return IdpCommandHost.Failure;
        }

        using var http = services.GetRequiredService<IHttpClientFactory>().CreateClient(RecoveryAdminApi.HttpClientName);
        var api = new RecoveryAdminApi(http, idp, credential);
        try
        {
            switch (action)
            {
                case "--apply":
                    await ApplyAsync(api, smtp, output, ct);
                    return IdpCommandHost.Ok;
                case "--check":
                    return await CheckAsync(api, smtp, output, ct);
                default:
                    await SetEnabledAsync(api, false, ct);
                    await output.WriteLineAsync("Recuperación de contraseña por correo apagada.");
                    return IdpCommandHost.Ok;
            }
        }
        catch (RecoveryException ex)
        {
            await output.WriteLineAsync($"recovery: {ex.Message}");
            return IdpCommandHost.Failure;
        }
    }

    private static List<string> ConnectionProblems(IdpAdminOptions idp, RecoveryOptions credential)
    {
        var problems = new List<string>();
        if (!Uri.TryCreate(idp.BaseUrl, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https"))
            problems.Add("IdpAdmin:BaseUrl no es una dirección http");
        if (string.IsNullOrWhiteSpace(idp.Realm)) problems.Add("falta IdpAdmin:Realm");
        if (!credential.UsesServiceAccount && !(credential.AdminUsername.Length > 0 && credential.AdminPassword.Length > 0))
            problems.Add("sin credenciales de administrador: define Recovery__AdminClientId y Recovery__AdminClientSecret " +
                "(en producción, exporta RECOVERY_ADMIN_SECRET)");
        return problems;
    }

    private static List<string> SmtpProblems(Smtp smtp)
    {
        var problems = new List<string>();
        foreach (var (name, value) in new[]
            { ("SMTP_HOST", smtp.Host), ("SMTP_PORT", smtp.Port), ("SMTP_SECURITY", smtp.Security), ("SMTP_FROM", smtp.From) })
            if (value.Length == 0) problems.Add($"falta la variable {name}");
        foreach (var (name, value) in new[] { ("SMTP_HOST", smtp.Host), ("SMTP_FROM", smtp.From), ("SMTP_USER", smtp.User) })
            if (value.Any(char.IsControl)) problems.Add($"{name} tiene caracteres de control");
        if (smtp.Port.Length > 0 && !PortPattern().IsMatch(smtp.Port)) problems.Add("SMTP_PORT no es un puerto");
        if (smtp.Security is not ("" or "starttls" or "ssl" or "none"))
            problems.Add("SMTP_SECURITY debe ser starttls, ssl o none");
        else if (smtp.Security == "none" && smtp.Host != "mailpit")
            problems.Add("SMTP_SECURITY=none solo se admite con el Mailpit local");
        if (smtp.User.Length > 0 && !smtp.PasswordReady) problems.Add("hay SMTP_USER pero no contraseña (SMTP_PASSWORD)");
        if (smtp.User.Length == 0 && smtp.PasswordReady) problems.Add("hay contraseña (SMTP_PASSWORD) pero no SMTP_USER");
        return problems;
    }

    private static JsonObject SmtpServer(Smtp smtp)
    {
        var server = new JsonObject
        {
            ["host"] = smtp.Host,
            ["port"] = smtp.Port,
            ["from"] = smtp.From,
            ["fromDisplayName"] = "Cotorra",
            ["ssl"] = smtp.Security == "ssl" ? "true" : "false",
            ["starttls"] = smtp.Security == "starttls" ? "true" : "false",
            ["auth"] = smtp.User.Length > 0 ? "true" : "false",
        };
        if (smtp.User.Length > 0)
        {
            server["user"] = smtp.User;
            server["password"] = VaultReference;
        }
        return server;
    }

    // ---- --apply --------------------------------------------------------------------------------------------------------

    private static async Task ApplyAsync(RecoveryAdminApi api, Smtp smtp, TextWriter output, CancellationToken ct)
    {
        await EnsureFlowAsync(api, output, ct);

        // El realm se escribe entero (se lee, se cambia lo nuestro y se guarda): una escritura parcial borra atributos.
        // smtpServer se sustituye entero: al quitar SMTP_USER no queda la referencia al almacén.
        var realm = await RealmAsync(api, ct);
        realm["smtpServer"] = SmtpServer(smtp);
        realm["emailTheme"] = "cotorra";
        realm["accessCodeLifespanLogin"] = LoginSeconds;
        if (realm["attributes"] is not JsonObject attributes) realm["attributes"] = attributes = [];
        attributes[LinkAttribute] = LinkSeconds;
        realm["resetCredentialsFlow"] = Flow;
        await api.WriteAsync(HttpMethod.Put, "", realm, ct);

        if (await FlowIdAsync(api, Closed, ct) is { } closed)
            await api.WriteAsync(HttpMethod.Delete, $"/authentication/flows/{closed}", null, ct);

        var userAction = Number(realm, "accessCodeLifespanUserAction");
        if (userAction > LoginSeconds) await output.WriteLineAsync($"AVISO: {UserActionProblem(userAction.Value, LoginSeconds)}");

        // Lo último: si algo falla antes, la función no se enciende.
        await SetEnabledAsync(api, true, ct);
        await output.WriteLineAsync("Recuperación de contraseña por correo activada.");
    }

    // Con una acción de usuario más larga que la entrada, un enlace del correo todavía vigente puede dar error.
    private static string UserActionProblem(long userAction, long login) => string.Create(CultureInfo.InvariantCulture,
        $"accessCodeLifespanUserAction ({userAction} s) supera a accessCodeLifespanLogin ({login} s): baja el primero");

    /// <summary>
    /// Crea el flujo o lo rehace si no coincide. Salvo que el realm ya use el flujo correcto, la función se apaga antes de nada
    /// (activada a mano, seguiría con un flujo sin nuestro segundo factor si algo falla). Uno ya asignado al realm no se borra
    /// sin poner antes otro que deniegue todo: así ningún enlace pendiente cae en un flujo incompleto ni en el de fábrica.
    /// </summary>
    private static async Task EnsureFlowAsync(RecoveryAdminApi api, TextWriter output, CancellationToken ct)
    {
        var matches = await FlowMatchesAsync(api, ct);
        var bound = Text((await RealmAsync(api, ct))["resetCredentialsFlow"]);
        if (matches && bound == Flow) return;
        await SetEnabledAsync(api, false, ct);
        if (matches) return;

        if (await FlowIdAsync(api, Flow, ct) is { } id)
        {
            await output.WriteLineAsync($"El flujo '{Flow}' no coincide: se rehace con la función apagada.");
            if (bound == Flow) await BindClosedFlowAsync(api, ct);
            await api.WriteAsync(HttpMethod.Delete, $"/authentication/flows/{id}", null, ct);
        }
        await CreateFlowAsync(api, ct);
        if (!await FlowMatchesAsync(api, ct)) throw new RecoveryException("el flujo creado no coincide con lo esperado");
    }

    private static async Task BindClosedFlowAsync(RecoveryAdminApi api, CancellationToken ct)
    {
        if (await FlowIdAsync(api, Closed, ct) is null) await NewFlowAsync(api, Closed, ct);
        var deny = (await StepsAsync(api, Closed, ct)).FirstOrDefault(s => s.Key == Deny);
        if (deny is null)
        {
            await AddStepAsync(api, Closed, Deny, ct);
            deny = (await StepsAsync(api, Closed, ct)).FirstOrDefault(s => s.Key == Deny) ?? throw RecoveryAdminApi.Unreadable();
        }
        await SetStepAsync(api, Closed, deny.Id, "REQUIRED", 10, ct);
        var realm = await RealmAsync(api, ct);
        realm["resetCredentialsFlow"] = Closed;
        await api.WriteAsync(HttpMethod.Put, "", realm, ct);
    }

    private static async Task CreateFlowAsync(RecoveryAdminApi api, CancellationToken ct)
    {
        await NewFlowAsync(api, Flow, ct);
        var parent = Flow;
        foreach (var (level, _, key) in Expected)
        {
            if (level == 0) parent = Flow;
            if (key is SecondFactor or NoSecondFactor)
            {
                await api.WriteAsync(HttpMethod.Post, $"{Executions(Flow)}/flow",
                    new JsonObject { ["alias"] = key, ["type"] = "basic-flow" }, ct);
                parent = key;
            }
            else
            {
                await AddStepAsync(api, parent, key, ct);
            }
        }

        // Los pasos nacen DISABLED: se fijan el requisito de la tabla, la prioridad y la configuración.
        foreach (var step in await StepsAsync(api, Flow, ct))
        {
            var position = Array.FindIndex(Expected, e => e.Key == step.Key);
            if (position < 0) throw new RecoveryException("paso inesperado en el flujo");
            await SetStepAsync(api, Flow, step.Id, Expected[position].Requirement, (position + 1) * 10, ct);
            var pairs = ConfigOf(step.Key);
            if (pairs.Length == 0) continue;
            var config = new JsonObject();
            foreach (var (name, value) in pairs) config[name] = value;
            await api.WriteAsync(HttpMethod.Post, $"/authentication/executions/{step.Id}/config",
                new JsonObject { ["alias"] = $"cotorra reset {step.Key}", ["config"] = config }, ct);
        }
    }

    // ---- --check --------------------------------------------------------------------------------------------------------

    private static async Task<int> CheckAsync(RecoveryAdminApi api, Smtp smtp, TextWriter output, CancellationToken ct)
    {
        var failures = new List<string>();
        if (!await FlowMatchesAsync(api, ct))
            failures.Add($"el flujo '{Flow}' no existe o no coincide (pasos, orden, requisitos, force-login=true o su configuración)");
        var realm = await RealmAsync(api, ct);
        if (Text(realm["resetCredentialsFlow"]) != Flow) failures.Add($"resetCredentialsFlow debe ser '{Flow}'");
        if (Text(realm["resetPasswordAllowed"]) != "true") failures.Add("resetPasswordAllowed debe ser 'true'");
        if (Text(realm["emailTheme"]) != "cotorra") failures.Add("emailTheme debe ser 'cotorra'");
        var login = Number(realm, "accessCodeLifespanLogin");
        if (login != LoginSeconds) failures.Add($"accessCodeLifespanLogin debe ser '{LoginSeconds}'");
        var userAction = Number(realm, "accessCodeLifespanUserAction");
        if (userAction > login) failures.Add(UserActionProblem(userAction.Value, login.Value));
        if (Text((realm["attributes"] as JsonObject)?[LinkAttribute]) != LinkSeconds)
            failures.Add($"{LinkAttribute} debe ser {LinkSeconds}");

        var actual = realm["smtpServer"] as JsonObject ?? [];
        if (Text(actual["password"]) == VaultReference && !smtp.PasswordReady)
            failures.Add($"el realm usa {VaultReference} y no hay contraseña (SMTP_PASSWORD)");
        // Solo se nombran las claves: ni direcciones ni valores.
        foreach (var (key, value) in SmtpServer(smtp))
            if (Text(actual[key]) != Text(value)) failures.Add($"smtpServer.{key} no coincide");
        if (smtp.User.Length == 0 && (actual.ContainsKey("user") || actual.ContainsKey("password")))
            failures.Add("smtpServer tiene usuario o contraseña y no hay SMTP_USER");

        foreach (var failure in failures) await output.WriteLineAsync($"FALTA: {failure}");
        if (failures.Count > 0) return IdpCommandHost.Attention;
        await output.WriteLineAsync("Todo coincide.");
        return IdpCommandHost.Ok;
    }

    // ---- Admin API ------------------------------------------------------------------------------------------------------

    private static Task<JsonObject> RealmAsync(RecoveryAdminApi api, CancellationToken ct) => api.GetAsync<JsonObject>("", ct);

    private static async Task SetEnabledAsync(RecoveryAdminApi api, bool enabled, CancellationToken ct)
    {
        var realm = await RealmAsync(api, ct);
        realm["resetPasswordAllowed"] = enabled;
        await api.WriteAsync(HttpMethod.Put, "", realm, ct);
    }

    private static string Executions(string alias) => $"/authentication/flows/{Uri.EscapeDataString(alias)}/executions";

    private static async Task<string?> FlowIdAsync(RecoveryAdminApi api, string alias, CancellationToken ct)
    {
        var flows = await api.GetAsync<JsonArray>("/authentication/flows", ct);
        var flow = flows.OfType<JsonObject>().FirstOrDefault(f => Text(f["alias"]) == alias);
        if (flow is null) return null;
        var id = Text(flow["id"]);
        return id.Length > 0 ? Uri.EscapeDataString(id) : throw RecoveryAdminApi.Unreadable();
    }

    private static async Task<List<Step>> StepsAsync(RecoveryAdminApi api, string alias, CancellationToken ct)
    {
        var steps = new List<Step>();
        foreach (var node in await api.GetAsync<JsonArray>(Executions(alias), ct))
        {
            if (node is not JsonObject step) throw RecoveryAdminApi.Unreadable();
            var id = Text(step["id"]);
            var level = Number(step, "level");
            if (id.Length == 0 || level is not (>= 0 and < 16)) throw RecoveryAdminApi.Unreadable();
            var provider = Text(step["providerId"]);
            var config = Text(step["authenticationConfig"]);
            steps.Add(new Step(id, (int)level.Value, Text(step["requirement"]),
                provider.Length > 0 ? provider : Text(step["displayName"]),
                (int?)Number(step, "priority"), config.Length > 0 ? config : null));
        }
        return steps;
    }

    /// <summary>El flujo existe y coincide con la tabla: pasos, orden, requisitos, prioridades y configuración.</summary>
    private static async Task<bool> FlowMatchesAsync(RecoveryAdminApi api, CancellationToken ct)
    {
        if (await FlowIdAsync(api, Flow, ct) is null) return false;
        var steps = await StepsAsync(api, Flow, ct);
        if (!steps.Select(s => (s.Level, s.Requirement, s.Key)).SequenceEqual(Expected)) return false;

        // Entre los pasos de un mismo (sub)flujo, las prioridades crecen estrictamente en el orden en que se listan.
        var last = new Dictionary<int, int>();
        foreach (var step in steps)
        {
            if (step.Priority is not { } priority || (last.TryGetValue(step.Level, out var previous) && priority <= previous))
                return false;
            foreach (var deeper in last.Keys.Where(k => k > step.Level).ToList()) last.Remove(deeper);
            last[step.Level] = priority;
        }

        foreach (var step in steps)
        {
            var pairs = ConfigOf(step.Key);
            if (pairs.Length == 0) continue;
            if (step.Config is null) return false;
            var current = (await api.GetAsync<JsonObject>($"/authentication/config/{Uri.EscapeDataString(step.Config)}", ct))["config"]
                as JsonObject;
            if (pairs.Any(p => Text(current?[p.Name]) != p.Value)) return false;
        }
        return true;
    }

    private static Task NewFlowAsync(RecoveryAdminApi api, string alias, CancellationToken ct) =>
        api.WriteAsync(HttpMethod.Post, "/authentication/flows",
            new JsonObject { ["alias"] = alias, ["providerId"] = "basic-flow", ["topLevel"] = true, ["builtIn"] = false }, ct);

    private static Task AddStepAsync(RecoveryAdminApi api, string alias, string provider, CancellationToken ct) =>
        api.WriteAsync(HttpMethod.Post, $"{Executions(alias)}/execution", new JsonObject { ["provider"] = provider }, ct);

    // La prioridad va siempre con el requisito: una actualización sin ella la deja en 0.
    private static Task SetStepAsync(RecoveryAdminApi api, string alias, string id, string requirement, int priority, CancellationToken ct) =>
        api.WriteAsync(HttpMethod.Put, Executions(alias),
            new JsonObject { ["id"] = id, ["requirement"] = requirement, ["priority"] = priority }, ct);

    /// <summary>El texto de un valor simple (<c>true</c>, <c>600</c>, una cadena); vacío si falta o no lo es.</summary>
    private static string Text(JsonNode? node) => node is JsonValue value
        ? value.GetValueKind() == JsonValueKind.String ? value.GetValue<string>() : value.ToJsonString()
        : "";

    private static long? Number(JsonObject node, string name) =>
        long.TryParse(Text(node[name]), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var number) ? number : null;
}
